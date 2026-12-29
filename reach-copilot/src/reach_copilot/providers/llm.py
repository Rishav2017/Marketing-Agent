"""Asking a language model for structured output."""

import copy
import enum
import math
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Protocol, Self

from pydantic import BaseModel, ValidationError

from reach_copilot.providers.calls import ProviderError, call_provider
from reach_copilot.providers.uses import Attempt, Report, reported
from reach_copilot.providers.uses import TokenUsage as TokenUsage

TIMEOUT_SECONDS = 90.0


class Purpose(enum.StrEnum):
    PROFILE = "profile"
    CLASSIFICATION = "classification"
    SCORING = "scoring"
    POLICY = "policy"
    DRAFTING = "drafting"
    VERIFICATION = "verification"
    VISIBILITY = "visibility"


@dataclass(frozen=True)
class LLMRequest:
    model: str
    instructions: str
    # Website, Reddit or file text. Clients must send it apart from the instructions.
    untrusted_content: str
    # Use fields with fixed names: a dict field with free keys comes back empty from Claude.
    output_type: type[BaseModel]


@dataclass(frozen=True)
class LLMReply:
    """A model's raw answer, not yet checked."""

    text: str
    model: str
    usage: TokenUsage


@dataclass(frozen=True)
class LLMResult[T: BaseModel]:
    output: T
    model: str
    usage: TokenUsage  # includes attempts whose output was rejected


class LLMError(ProviderError):
    """No usable answer. `usage` holds the tokens that were spent anyway."""

    def __init__(
        self, reason: str, *, model: str, usage: TokenUsage | None = None, retryable: bool = False
    ) -> None:
        super().__init__("llm", reason, retryable=retryable)
        self.model = model
        self.usage = usage or TokenUsage()


class InvalidOutputError(LLMError):
    """The model kept answering in the wrong shape."""

    def __init__(self, output_type: type[BaseModel], model: str, usage: TokenUsage) -> None:
        # The output itself is left out: it can repeat customer or Reddit text.
        reason = f"output is not a valid {output_type.__name__}"
        super().__init__(reason, model=model, usage=usage, retryable=True)


class LLMClient(Protocol):
    """One vendor's API. App code uses `LLM`, which checks the output."""

    def complete(self, request: LLMRequest, *, timeout: float) -> LLMReply:
        """Ask once, without retrying. An unusable answer raises LLMError with its usage."""
        ...


class LLM:
    def __init__(
        self, client: LLMClient, *, default_model: str, models: Mapping[Purpose, str] | None = None
    ) -> None:
        self._client = client
        self._default_model = default_model
        self._models = models or {}
        self._report: Report | None = None

    def reporting_to(self, report: Report) -> Self:
        """The same model, telling `report` what each `generate` used up."""
        llm = copy.copy(self)
        llm._report = report
        return llm

    def model_for(self, purpose: Purpose) -> str:
        return self._models.get(purpose, self._default_model)

    def generate[T: BaseModel](
        self,
        *,
        purpose: Purpose,
        instructions: str,
        untrusted_content: str,
        output_type: type[T],
        total_timeout: float = math.inf,
    ) -> LLMResult[T]:
        """Return output that matches `output_type`, or raise LLMError.

        `total_timeout` is the seconds allowed for all attempts together.
        """
        request = LLMRequest(
            model=self.model_for(purpose),
            instructions=instructions,
            untrusted_content=untrusted_content,
            output_type=output_type,
        )
        usage = TokenUsage()

        def attempt(timeout: float) -> LLMResult[T]:
            nonlocal usage
            attempts.append(Attempt(request.model))  # until its usage is known
            try:
                reply = self._client.complete(request, timeout=timeout)
            except LLMError as error:
                usage += error.usage
                attempts[-1] = Attempt(error.model, error.usage)
                raise
            except ProviderError as error:
                if not error.cost_unknown:
                    attempts[-1] = Attempt(request.model, TokenUsage())
                raise
            usage += reply.usage
            attempts[-1] = Attempt(reply.model, reply.usage)
            try:
                output = output_type.model_validate_json(reply.text)
            except ValidationError:
                raise InvalidOutputError(output_type, reply.model, usage) from None
            return LLMResult(output, reply.model, usage)

        with reported(self._report, purpose.value) as attempts:
            try:
                return call_provider(
                    "llm", attempt, timeout=TIMEOUT_SECONDS, total_timeout=total_timeout
                )
            except LLMError as error:
                failure = error
            except ProviderError as error:
                failure = LLMError(error.reason, model=request.model, retryable=error.retryable)
            failure.usage = usage  # all attempts together
            raise failure
