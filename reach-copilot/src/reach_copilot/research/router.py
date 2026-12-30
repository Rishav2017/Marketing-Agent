"""Connecting research tools: adding, signing in, trying, ordering and removing them."""

import hmac
import re
import uuid
from datetime import UTC, datetime
from functools import partial
from typing import Annotated
from urllib.parse import urlsplit

from fastapi import Depends, Request
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, SecretStr
from sqlalchemy import select
from sqlalchemy.orm import Session

from reach_copilot.audit.actions import Action, ResearchToolChanged, Target, TargetType
from reach_copilot.audit.record import record
from reach_copilot.db import database_url
from reach_copilot.errors import ApiError
from reach_copilot.organizations.access import Access, allow, organization_router, paid_limit
from reach_copilot.organizations.permissions import Permission
from reach_copilot.profile.service import lock_profile
from reach_copilot.profile.text import one_line
from reach_copilot.providers.calls import ProviderError
from reach_copilot.providers.search import Freshness
from reach_copilot.research import signin, web
from reach_copilot.research.access import PendingSignIn, ToolAccess, open_sealed, seal
from reach_copilot.research.mcp import SignInNeeded
from reach_copilot.research.models import MAX_ADDRESS_LENGTH, MAX_NAME_LENGTH, ResearchTool
from reach_copilot.research.search import ConnectedTool, connected, has_tools, note, tools_owner
from reach_copilot.settings import Settings
from reach_copilot.usage.connection import usage_session
from reach_copilot.website.results import FetchError

MAX_TOOLS = 5
TIMEOUT_SECONDS = 20.0
# Only to see that a tool answers. Common words, so that an empty answer means something.
TRIAL_SEARCH = "best software reddit"
SHOWN_TITLES = 3

router = organization_router("/research-tools", tags=["research tools"])
CanManage = Annotated[Access, allow(Permission.MANAGE_INTEGRATIONS)]


def manage_own_tools(access: CanManage, request: Request) -> Access:
    if uses_provided_tools(request.app.state.settings, access):
        raise ApiError(403, "tools_provided", "The research tools are already provided for you.")
    return access


CanChange = Annotated[Access, Depends(manage_own_tools)]
tool_limit = paid_limit("research-tools", 60, Permission.MANAGE_INTEGRATIONS)


def tool_address(address: str) -> str:
    address = address.strip()
    if len(address) > MAX_ADDRESS_LENGTH:
        raise ValueError("This address is too long.")
    if re.search(r"[?#]", address):
        raise ValueError("Leave out everything from the ? on. A key goes in its own field.")
    try:
        return str(web.check_address(address))
    except FetchError as error:
        raise ValueError(error.message) from None


def clean_key(key: SecretStr) -> SecretStr:
    value = key.get_secret_value().strip().removeprefix("Bearer ")
    if not all("!" <= character <= "~" for character in value):
        raise ValueError("A key has only plain letters, digits and symbols, without spaces.")
    return SecretStr(value)


class NewTool(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    name: Annotated[str, AfterValidator(one_line(MAX_NAME_LENGTH))]
    address: Annotated[str, AfterValidator(tool_address)]
    access_key: Annotated[SecretStr, AfterValidator(clean_key), Field(max_length=4000)] = SecretStr(
        ""
    )


class ToolView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    address: str
    needs_sign_in: bool
    last_worked_at: datetime | None
    problem: str | None


class ToolList(BaseModel):
    # In the order in which they are asked.
    items: list[ToolView]
    # Null if the organization connects its own. Otherwise whether those that the installation
    # provides are ready. They are not listed, because they belong to another organization.
    provided: bool | None


class SignInPage(BaseModel):
    # The tool's own page. It sends the person back to our Integrations page.
    url: str


class SignInAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    code: str = Field(min_length=1, max_length=4000, repr=False)
    state: str = Field(min_length=1, max_length=200, repr=False)


class Trial(BaseModel):
    tool: ToolView
    # How many threads one trial search found, and the first titles. Outside text.
    found: int
    titles: list[str]


@router.get("")
def list_tools(access: CanManage, request: Request) -> ToolList:
    settings: Settings = request.app.state.settings
    if uses_provided_tools(settings, access):
        return ToolList(items=[], provided=has_tools(settings, access.session))
    items = [ToolView.model_validate(tool) for tool in all_tools(access.session)]
    return ToolList(items=items, provided=None)


@router.post("", status_code=201, dependencies=[tool_limit])
def add_tool(body: NewTool, access: CanChange, request: Request) -> ToolView:
    """Refused with 422 `tool_not_usable` if it does not answer or has no search.

    One that wants a sign-in is saved with `needs_sign_in`, and not used until then.
    """
    settings: Settings = request.app.state.settings
    check_room(access.session, body.address)
    access.session.commit()  # Hold nothing while the tool answers.
    key = body.access_key.get_secret_value()
    tool = ResearchTool(
        id=uuid.uuid4(),
        name=body.name,
        address=body.address,
        needs_sign_in=False,
        access_encrypted=seal(settings, ToolAccess(token=key)) if key else None,
    )
    try:
        connected(settings, tool).connect(TIMEOUT_SECONDS)
    except SignInNeeded:
        if key:
            raise not_usable("It did not accept this key.") from None
        tool.needs_sign_in = True
    except ProviderError as error:
        raise not_usable(error.reason) from None

    lock_profile(access.session)
    tool.position = 1 + max(check_room(access.session, body.address), default=0)
    access.session.add(tool)
    save(access, Action.RESEARCH_TOOL_ADDED, tool)
    return ToolView.model_validate(tool)


@router.post("/{tool_id}/sign-in", dependencies=[tool_limit])
def start_sign_in(tool_id: uuid.UUID, access: CanChange, request: Request) -> SignInPage:
    settings: Settings = request.app.state.settings
    tool = find_tool(access.session, tool_id)
    address = tool.address
    access.session.commit()
    back = f"{settings.web_url}organizations/{access.organization_id}/integrations/signed-in"
    try:
        challenge = ask_for_challenge(settings, tool_id, address)
        url, pending = signin.begin(address, challenge, back, access.user.id)
    except ProviderError as error:
        raise not_usable(error.reason) from None
    find_tool(access.session, tool_id).sign_in_encrypted = seal(settings, pending)
    access.session.commit()
    return SignInPage(url=url)


@router.post("/sign-in", dependencies=[tool_limit])
def finish_sign_in(body: SignInAnswer, access: CanChange, request: Request) -> ToolView:
    """What the tool's sign-in page sent the person back with. Works once."""
    settings: Settings = request.app.state.settings
    for tool in all_tools(access.session):
        pending = open_sealed(settings, PendingSignIn, tool.sign_in_encrypted)
        if pending and hmac.compare_digest(pending.state.encode(), body.state.encode()):
            break
    else:
        raise sign_in_failed()
    tool.sign_in_encrypted = None
    access.session.commit()
    if pending.user_id != access.user.id or pending.expires_at <= datetime.now(UTC):
        raise sign_in_failed()
    try:
        given = signin.finish(pending, body.code)
    except ProviderError:
        raise sign_in_failed() from None
    tool = find_tool(access.session, tool.id)
    tool.access_encrypted = seal(settings, given)
    tool.needs_sign_in, tool.problem = False, None
    save(access, Action.RESEARCH_TOOL_SIGNED_IN, tool)
    return ToolView.model_validate(tool)


@router.post("/{tool_id}/try", dependencies=[tool_limit])
def try_tool(tool_id: uuid.UUID, access: CanChange, request: Request) -> Trial:
    """One real search, so that people see whether it works before a scan needs it."""
    settings: Settings = request.app.state.settings
    tool = connected(settings, find_tool(access.session, tool_id))
    access.session.commit()
    session_for = partial(usage_session, database_url(settings), access.organization_id)
    try:
        results = tool.search(session_for, TRIAL_SEARCH, Freshness.WEEK, TIMEOUT_SECONDS)
    except ProviderError as error:
        note(session_for, tool_id, error)
        raise not_usable(error.reason) from None
    note(session_for, tool_id, None)
    return Trial(
        tool=ToolView.model_validate(find_tool(access.session, tool_id)),
        found=len(results),
        titles=[result.title for result in results[:SHOWN_TITLES]],
    )


@router.post("/{tool_id}/first")
def ask_first(tool_id: uuid.UUID, access: CanChange, request: Request) -> ToolList:
    lock_profile(access.session)
    first = find_tool(access.session, tool_id)
    others = [tool for tool in all_tools(access.session) if tool.id != tool_id]
    for position, tool in enumerate([first, *others], start=1):
        tool.position = position
    save(access, Action.RESEARCH_TOOL_PUT_FIRST, first)
    return list_tools(access, request)


@router.delete("/{tool_id}", status_code=204)
def remove_tool(tool_id: uuid.UUID, access: CanChange) -> None:
    """Its key and sign-in are deleted with it."""
    tool = find_tool(access.session, tool_id)
    access.session.delete(tool)
    save(access, Action.RESEARCH_TOOL_REMOVED, tool)


def uses_provided_tools(settings: Settings, access: Access) -> bool:
    return tools_owner(settings, access.organization_id) != access.organization_id


def all_tools(session: Session) -> list[ResearchTool]:
    order = (ResearchTool.position, ResearchTool.id)
    return list(session.scalars(select(ResearchTool).order_by(*order)))


def find_tool(session: Session, tool_id: uuid.UUID) -> ResearchTool:
    tool = session.scalar(
        select(ResearchTool)
        .where(ResearchTool.id == tool_id)
        .execution_options(populate_existing=True)
    )
    if tool is None:
        raise ApiError(404, "research_tool_not_found", "This research tool was removed.")
    return tool


def check_room(session: Session, address: str) -> list[int]:
    """The positions that are taken."""
    tools = all_tools(session)
    if any(tool.address == address for tool in tools):
        raise ApiError(409, "already_added", "This research tool is already in the list.")
    if len(tools) >= MAX_TOOLS:
        raise ApiError(409, "too_many_tools", f"Remove one first. {MAX_TOOLS} is the most.")
    return [tool.position for tool in tools]


def ask_for_challenge(settings: Settings, tool_id: uuid.UUID, address: str) -> str:
    """What the tool says to a stranger, which names its sign-in service."""
    try:
        ConnectedTool(tool_id, address, None, settings).connect(TIMEOUT_SECONDS)
    except SignInNeeded as stranger:
        return stranger.challenge
    raise signin.SignInFailed("It does not need a sign-in.")


def save(access: Access, action: Action, tool: ResearchTool) -> None:
    host = urlsplit(tool.address).hostname or ""
    details = ResearchToolChanged(name=tool.name, host=host)
    record(access, action, Target(TargetType.RESEARCH_TOOL, tool.id), details)
    access.session.commit()


def not_usable(reason: str) -> ApiError:
    return ApiError(422, "tool_not_usable", reason)


def sign_in_failed() -> ApiError:
    return ApiError(409, "sign_in_failed", "The sign-in did not work or took too long. Try again.")
