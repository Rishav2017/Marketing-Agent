"""Any model behind an API in the form of OpenAI's chat completions, which many services share.

The model must support structured outputs. The chosen service gets the same texts as Claude would.
"""

from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

import anthropic
import httpx2
from pydantic import BaseModel, SecretStr, ValidationError

from reach_copilot.providers.calls import NEVER_SENT, as_provider_error
from reach_copilot.providers.claude import DATA_RULE, MAX_OUTPUT_TOKENS
from reach_copilot.providers.llm import LLMError, LLMReply, LLMRequest, TokenUsage

LIMIT = {"max_completion_tokens": MAX_OUTPUT_TOKENS}


@dataclass(frozen=True)
class ChatService:
    url: str
    # Added to every request. Only what the service's own documentation names.
    options: Mapping[str, Any] = field(default_factory=dict)


SERVICES = {
    # https://developers.openai.com/api/docs/guides/structured-outputs
    "openai": ChatService("https://api.openai.com/v1", LIMIT | {"store": False}),
    # https://ai.google.dev/gemini-api/docs/openai
    "gemini": ChatService("https://generativelanguage.googleapis.com/v1beta/openai"),
    # https://openrouter.ai/docs/features/provider-routing: only companies that keep to the output
    # type and do not collect what we send.
    "openrouter": ChatService(
        "https://openrouter.ai/api/v1",
        LIMIT | {"provider": {"require_parameters": True, "data_collection": "deny"}},
    ),
}


class Message(BaseModel):
    content: str | None = None
    refusal: str | None = None


class Choice(BaseModel):
    message: Message
    finish_reason: str | None = None


class Usage(BaseModel):
    prompt_tokens: int = 0
    completion_tokens: int = 0


class Completion(BaseModel):
    choices: list[Choice]
    usage: Usage | None = None


class ChatCompletionsClient:
    def __init__(
        self,
        service: ChatService,
        api_key: SecretStr | None,
        *,
        transport: httpx2.BaseTransport | None = None,
    ) -> None:
        self._url = f"{service.url.rstrip('/')}/chat/completions"
        self._options = dict(service.options)
        headers = {"Authorization": f"Bearer {api_key.get_secret_value()}"} if api_key else {}
        # Safe to share between threads. It does not follow redirects, which could leak the key.
        self._client = httpx2.Client(headers=headers, transport=transport)

    def complete(self, request: LLMRequest, *, timeout: float) -> LLMReply:
        content = f"<outside_text>\n{request.untrusted_content}\n</outside_text>"
        body = self._options | {
            "model": request.model,
            "messages": [
                {"role": "system", "content": f"{request.instructions}\n{DATA_RULE}"},
                {"role": "user", "content": content},
            ],
            "response_format": {
                "type": "json_schema",
                "json_schema": {
                    "name": request.output_type.__name__,
                    "strict": True,
                    "schema": strict(anthropic.transform_schema(request.output_type)),
                },
            },
        }
        try:
            response = self._client.post(self._url, json=body, timeout=timeout)
            response.raise_for_status()
        except httpx2.HTTPError as error:
            failure = as_provider_error("llm", error)
            # The model may have answered, but we did not hear it.
            failure.cost_unknown = isinstance(error, httpx2.TransportError) and not isinstance(
                error, NEVER_SENT
            )
        else:
            return read(response.content, request.model)
        # Raised out here so that the original error, which holds the request, is not attached.
        raise failure


def read(content: bytes, model: str) -> LLMReply:
    """Costs are kept under the name that was asked for: services answer with names of their own."""
    try:
        answer = Completion.model_validate_json(content)
    except ValidationError:
        answer = None
    if answer is None or not answer.choices:
        raise LLMError("the service answered in an unexpected shape", model=model, retryable=True)
    usage = answer.usage or Usage()
    used = TokenUsage(usage.prompt_tokens, usage.completion_tokens)
    choice = answer.choices[0]
    if choice.message.refusal or choice.finish_reason == "content_filter":
        raise LLMError("the model refused to answer", model=model, usage=used)
    if choice.finish_reason == "length":
        raise LLMError("the answer was cut off", model=model, usage=used)
    if choice.finish_reason not in ("stop", None):
        reason = "the model stopped early"
        raise LLMError(reason, model=model, usage=used, retryable=choice.finish_reason == "error")
    return LLMReply(choice.message.content or "", model, used)


def strict(schema: Any) -> Any:
    """In strict mode every property is required. One that may be left out can still be null."""
    if isinstance(schema, list):
        return [strict(part) for part in schema]
    if not isinstance(schema, dict):
        return schema
    schema = {key: strict(value) for key, value in schema.items()}
    if isinstance(properties := schema.get("properties"), dict) and schema.get("type") == "object":
        schema["required"] = list(properties)
    return schema
