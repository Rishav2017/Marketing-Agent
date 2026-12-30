"""Searches with an organization's research tools, in order, until one answers."""

import uuid
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime
from functools import partial
from typing import Any

import structlog
from sqlalchemy import select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from reach_copilot.db import database_url
from reach_copilot.providers.calls import ProviderError
from reach_copilot.providers.search import Freshness, SearchResult
from reach_copilot.research import signin, web
from reach_copilot.research.access import ToolAccess, open_sealed, seal
from reach_copilot.research.matching import (
    FoundText,
    SearchCall,
    choose_search,
    failure,
    read_results,
    read_text,
    thread_arguments,
)
from reach_copilot.research.mcp import McpClient, SignInNeeded
from reach_copilot.research.models import ResearchTool
from reach_copilot.settings import Settings
from reach_copilot.tenancy import ORGANIZATION
from reach_copilot.usage.connection import usage_session

# More than Google's ten: these tools give no second page.
RESULTS = 25
SIGN_IN_AGAIN = "The sign-in has ended. Sign in again."
NO_SEARCH = "It has no search that we can use."

log = structlog.get_logger(__name__)

type SessionFor = Callable[[], Session]


@dataclass
class ConnectedTool:
    """One tool during one scan or check. Opens the database only between requests."""

    id: uuid.UUID
    address: str
    access: ToolAccess | None = field(repr=False)
    settings: Settings = field(repr=False)
    _client: McpClient | None = field(default=None, repr=False)
    _call: SearchCall | None = None

    def search(
        self, session_for: Callable[[], Session], query: str, freshness: Freshness, timeout: float
    ) -> list[SearchResult]:
        return self.signed_in(session_for, lambda: self._search(query, freshness, timeout))

    def read_thread(
        self, session_for: Callable[[], Session], external_id: str, timeout: float
    ) -> FoundText | None:
        return self.signed_in(session_for, lambda: self._read_thread(external_id, timeout))

    def signed_in[T](self, session_for: Callable[[], Session], work: Callable[[], T]) -> T:
        self.stay_signed_in(session_for)
        try:
            return work()
        except SignInNeeded:
            if self.access is None or self.access.refresh_token is None:
                raise
        self.renew(session_for)
        return work()

    def connect(self, timeout: float) -> tuple[McpClient, SearchCall]:
        if self._client and self._call:
            return self._client, self._call
        client = McpClient(self.address, lambda: self.access.token if self.access else None)
        client.start(timeout)
        call = choose_search(client.tools(timeout))
        if call is None:
            raise ProviderError(web.NAME, NO_SEARCH)
        self._client, self._call = client, call
        return client, call

    def _search(self, query: str, freshness: Freshness, timeout: float) -> list[SearchResult]:
        client, call = self.connect(timeout)
        answer = self._ask(client, call.tool, call.arguments(query, freshness, RESULTS), timeout)
        return read_results(answer, freshness, RESULTS)

    def _read_thread(self, external_id: str, timeout: float) -> FoundText | None:
        client, call = self.connect(timeout)
        arguments = thread_arguments(call.tool, external_id)
        if arguments is None:
            raise ProviderError(web.NAME, "It cannot read whole threads.")
        return read_text(self._ask(client, call.tool, arguments, timeout), external_id)

    def _ask(
        self, client: McpClient, tool: str, arguments: dict[str, Any], timeout: float
    ) -> list[Any]:
        try:
            answer = client.call(tool, arguments, timeout)
        except ProviderError:
            self._client = None  # Its session may have ended, so the next try says hello again.
            raise
        if reason := failure(answer):
            log.warning("research_tool_refused", tool_id=str(self.id), reason=reason[:200])
            # What is private or gone has nothing for us. The tool still works.
            if any(word in reason.lower() for word in ("not found", "forbidden", "redirect")):
                return []
            raise ProviderError(web.NAME, "It could not search just now.", retryable=True)
        return answer

    def stay_signed_in(self, session_for: Callable[[], Session]) -> None:
        if self.access and self.access.refresh_token and signin.is_ending(self.access):
            self.renew(session_for)

    def renew(self, session_for: Callable[[], Session]) -> None:
        """One at a time: many services accept each refresh token only once."""
        with session_for() as session:
            try:
                row = session.scalar(
                    select(ResearchTool).where(ResearchTool.id == self.id).with_for_update()
                )
            except OperationalError:  # Another job is still renewing it.
                reason = "Its sign-in is being renewed. Try again."
                raise ProviderError(web.NAME, reason, retryable=True) from None
            saved = open_sealed(self.settings, ToolAccess, row.access_encrypted) if row else None
            if row is None or saved is None:
                raise SignInNeeded
            if self.access and saved.token != self.access.token:
                self.access = saved  # Another job was faster.
                return
            try:
                self.access = signin.refresh(saved)
            except signin.SignInFailed:
                raise SignInNeeded from None
            row.access_encrypted = seal(self.settings, self.access)
            session.commit()


class ResearchSearch:
    """A SearchProvider. `name` is also what the usage records say."""

    name = web.NAME

    def __init__(
        self,
        tools: list[ConnectedTool],
        session_for: Callable[[], Session],
        organization_id: uuid.UUID,
    ) -> None:
        """`session_for` opens the organization that owns the tools, not the one searching."""
        self._tools = tools
        self._session_for = session_for
        # Two organizations, or two sets of tools, must not share remembered answers.
        self.cache_scope = ":".join(str(part) for part in [organization_id, *(t.id for t in tools)])

    def search(
        self,
        query: str,
        *,
        freshness: Freshness = Freshness.ANY,
        page: int = 1,
        limit: int = RESULTS,
        timeout: float = 15,
    ) -> list[SearchResult]:
        if page > 1:
            return []
        error = ProviderError(self.name, "no research tool is connected")
        for tool in self._tools:
            try:
                results = tool.search(self._session_for, query, freshness, timeout)
            except ProviderError as failed:
                error = failed
                log.warning("research_tool_failed", tool_id=str(tool.id), reason=failed.reason)
                note(self._session_for, tool.id, failed)
                continue
            note(self._session_for, tool.id, None)
            return results[:limit]
        raise error

    def read_thread(self, external_id: str, timeout: float = 30) -> FoundText | None:
        """The text of a thread, from the first tool that can read it. None if it has none."""
        error = ProviderError(self.name, "no research tool is connected")
        for tool in self._tools:
            try:
                return tool.read_thread(self._session_for, external_id, timeout)
            except ProviderError as failed:  # Not noted: searching may still work.
                error = failed
        raise error


def note(
    session_for: Callable[[], Session], tool_id: uuid.UUID, error: ProviderError | None
) -> None:
    """Remember how the last search went, for the Integrations page."""
    try:
        with session_for() as session:
            tool = session.get(ResearchTool, tool_id)
            if tool is None:
                return
            if error is None:
                tool.last_worked_at, tool.problem = datetime.now(UTC), None
            elif isinstance(error, SignInNeeded):
                tool.needs_sign_in, tool.problem = True, SIGN_IN_AGAIN
            else:
                tool.problem = error.reason
            session.commit()
    except OperationalError:  # Only a note, so it must not cost anyone their search.
        log.warning("research_tool_not_noted", tool_id=str(tool_id))


def ready_tools(session: Session) -> list[ResearchTool]:
    """Those that scans may ask, first one first."""
    return list(
        session.scalars(
            select(ResearchTool)
            .where(ResearchTool.needs_sign_in.is_(False))
            .order_by(ResearchTool.position, ResearchTool.id)
        )
    )


def tools_owner(settings: Settings, organization_id: uuid.UUID) -> uuid.UUID:
    """Whose tools this organization searches with: the installation's, or else its own."""
    return settings.research_organization_id or organization_id


@contextmanager
def tools_session(settings: Settings, session: Session) -> Iterator[Session]:
    """A session that sees the tools this session's organization searches with, and only those."""
    owner = tools_owner(settings, session.info[ORGANIZATION])
    if owner == session.info[ORGANIZATION]:
        yield session
        return
    with usage_session(database_url(settings), owner) as shared:
        yield shared


def has_tools(settings: Settings, session: Session) -> bool:
    with tools_session(settings, session) as owning:
        return bool(ready_tools(owning))


def connected(settings: Settings, tool: ResearchTool) -> ConnectedTool:
    access = open_sealed(settings, ToolAccess, tool.access_encrypted)
    return ConnectedTool(tool.id, tool.address, access, settings)


def build_research(
    settings: Settings, session: Session, organization_id: uuid.UUID
) -> ResearchSearch | None:
    """None if there is no tool that is ready."""
    with tools_session(settings, session) as owning:
        tools = [connected(settings, tool) for tool in ready_tools(owning)]
    if not tools:
        return None
    owner = tools_owner(settings, organization_id)
    session_for = partial(usage_session, database_url(settings), owner)
    return ResearchSearch(tools, session_for, organization_id)
