"""Claude through the Claude Code program on this computer, on its owner's own plan.

For one person trying the app on their own machine, without an API key. Production refuses it:
that plan is personal and must not serve other people.

Outside text reaches a program that could run commands, so every tool, MCP server, skill and
settings file is switched off. It starts in an empty folder and gets none of our settings.
"""

import json
import os
import subprocess
import tempfile
from typing import Any

import anthropic

from reach_copilot.providers.calls import RETRYABLE_STATUSES, ProviderError
from reach_copilot.providers.claude import DATA_RULE
from reach_copilot.providers.llm import LLMError, LLMReply, LLMRequest, TokenUsage

# All that the program needs to find itself and its owner's login.
PASSED_ON = ("HOME", "PATH", "USER", "TMPDIR")


class ClaudeCodeClient:
    def __init__(self, program: str = "claude") -> None:
        self._program = program

    def complete(self, request: LLMRequest, *, timeout: float) -> LLMReply:
        with tempfile.TemporaryDirectory() as empty:
            try:
                done = subprocess.run(
                    self.command(request),
                    input=f"<outside_text>\n{request.untrusted_content}\n</outside_text>",
                    capture_output=True,
                    text=True,
                    timeout=timeout,
                    cwd=empty,
                    env={name: os.environ[name] for name in PASSED_ON if name in os.environ},
                )
            except subprocess.TimeoutExpired:
                failure = ProviderError("llm", "timed out", retryable=True, cost_unknown=True)
            except OSError as error:
                reason = f"Claude Code could not be started ({type(error).__name__})"
                failure = ProviderError("llm", reason)
            else:
                return read(done.stdout, request.model)
        # Raised out here so that the original error, which holds the request, is not attached.
        raise failure

    def command(self, request: LLMRequest) -> list[str]:
        schema = anthropic.transform_schema(request.output_type)
        return [
            self._program,
            "--print",
            *("--model", request.model),
            *("--tools", ""),
            "--strict-mcp-config",
            *("--setting-sources", ""),
            "--disable-slash-commands",
            "--no-session-persistence",
            *("--output-format", "json"),
            *("--system-prompt", f"{request.instructions}\n{DATA_RULE}"),
            *("--json-schema", json.dumps(schema)),
        ]


def read(output: str, model: str) -> LLMReply:
    """The program's own messages are left out of errors, because they can repeat what we sent."""
    try:
        answer = json.loads(output)
    except ValueError:
        answer = None
    if not isinstance(answer, dict):
        raise LLMError("Claude Code gave no answer. Is it signed in?", model=model)
    usage = tokens(answer.get("usage") or {})
    status = answer.get("api_error_status")
    if status == 429:
        raise LLMError("the Claude plan's limit is reached for now", model=model, usage=usage)
    if answer.get("is_error") or answer.get("structured_output") is None:
        retryable = isinstance(status, int) and (status in RETRYABLE_STATUSES or status >= 500)
        reason = f"Claude Code did not answer (status {status})"
        raise LLMError(reason, model=model, usage=usage, retryable=retryable)
    return LLMReply(json.dumps(answer["structured_output"]), model, usage)


def tokens(usage: dict[str, Any]) -> TokenUsage:
    sent = ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens")
    return TokenUsage(sum(usage.get(name) or 0 for name in sent), usage.get("output_tokens") or 0)
