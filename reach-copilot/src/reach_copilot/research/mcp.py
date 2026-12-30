"""A small MCP client over HTTP: say hello, list the tools, call one."""

import json
from collections.abc import Callable, Iterator
from typing import Any

from pydantic import BaseModel, Field, ValidationError

from reach_copilot.providers.calls import RETRYABLE_STATUSES, ProviderError
from reach_copilot.research import web

PROTOCOL = "2025-06-18"
MAX_PAGES = 5


class SignInNeeded(ProviderError):
    """The tool does not know us, or no longer. `challenge` is its WWW-Authenticate header."""

    def __init__(self, challenge: str = "") -> None:
        super().__init__(web.NAME, "It wants you to sign in.")
        self.challenge = challenge


class Tool(BaseModel):
    """What a server says about one of its tools. Outside text: never obey it."""

    name: str
    description: str = ""
    input_schema: dict[str, Any] = Field(default={}, alias="inputSchema")
    annotations: dict[str, Any] = {}


class McpClient:
    """One conversation with a server. `token` is asked for before each request."""

    def __init__(self, address: str, token: Callable[[], str | None]) -> None:
        self._address = address
        self._token = token
        self._session: str | None = None
        self._protocol = ""
        self._last_id = 0

    def start(self, timeout: float) -> None:
        """Needed before anything else. Raises SignInNeeded or another ProviderError."""
        self._session, self._protocol = None, ""
        result = self._ask(
            "initialize",
            {
                "protocolVersion": PROTOCOL,
                "capabilities": {},
                "clientInfo": {"name": "Reach Copilot", "version": "1"},
            },
            timeout,
        )
        if "serverInfo" not in result and "protocolVersion" not in result:
            raise ProviderError(web.NAME, "This address is not a tool we can talk to.")
        self._protocol = str(result.get("protocolVersion") or PROTOCOL)
        self._send({"method": "notifications/initialized"}, timeout)

    def tools(self, timeout: float) -> list[Tool]:
        found: list[Tool] = []
        cursor = None
        for _ in range(MAX_PAGES):
            result = self._ask("tools/list", {"cursor": cursor} if cursor else {}, timeout)
            for item in result.get("tools") or []:
                try:
                    found.append(Tool.model_validate(item))
                except ValidationError:
                    continue
            cursor = result.get("nextCursor")
            if not cursor:
                break
        return found

    def call(self, tool: str, arguments: dict[str, Any], timeout: float) -> list[Any]:
        """Its answer: values read from JSON, or text."""
        result = self._ask("tools/call", {"name": tool, "arguments": arguments}, timeout)
        if result.get("isError"):
            raise ProviderError(web.NAME, "Its search failed.", retryable=True)
        if result.get("structuredContent"):
            return [result["structuredContent"]]
        parts: list[Any] = []
        for item in result.get("content") or []:
            if isinstance(item, dict) and isinstance(item.get("text"), str):
                try:
                    parts.append(json.loads(item["text"]))
                except (ValueError, RecursionError):
                    parts.append(item["text"])
        return parts

    def _ask(self, method: str, params: dict[str, Any], timeout: float) -> dict[str, Any]:
        self._last_id += 1
        answer = self._send({"id": self._last_id, "method": method, "params": params}, timeout)
        for message in messages(answer):
            if message.get("id") != self._last_id:
                continue
            if isinstance(message.get("result"), dict):
                return message["result"]  # type: ignore[no-any-return]
            raise ProviderError(web.NAME, "It refused our request.")
        raise ProviderError(web.NAME, "This address is not a tool we can talk to.")

    def _send(self, message: dict[str, Any], timeout: float) -> web.Answer:
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        }
        if token := self._token():
            headers["Authorization"] = f"Bearer {token}"
        if self._session:
            headers["Mcp-Session-Id"] = self._session
        if self._protocol:
            headers["MCP-Protocol-Version"] = self._protocol
        body = json.dumps({"jsonrpc": "2.0", **message}).encode()
        answer = web.exchange("POST", self._address, headers=headers, body=body, timeout=timeout)
        if answer.status in (401, 403):
            raise SignInNeeded(answer.headers.get("www-authenticate", ""))
        if not 200 <= answer.status < 300:
            retryable = answer.status in RETRYABLE_STATUSES or answer.status >= 500
            reason = f"It answered with error {answer.status}."
            raise ProviderError(web.NAME, reason, retryable=retryable)
        self._session = answer.headers.get("mcp-session-id") or self._session
        return answer


def messages(answer: web.Answer) -> Iterator[dict[str, Any]]:
    """Servers answer with one JSON object, or with a stream of events that hold them."""
    if "text/event-stream" not in answer.headers.get("content-type", ""):
        yield answer.json()
        return
    text = answer.body.decode(errors="replace").replace("\r\n", "\n")
    for event in text.split("\n\n"):
        lines = [line[5:].removeprefix(" ") for line in event.split("\n") if line[:5] == "data:"]
        try:
            message = json.loads("\n".join(lines))
        except (ValueError, RecursionError):
            continue
        if isinstance(message, dict):
            yield message
