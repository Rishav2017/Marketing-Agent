"""The only way an agent reaches anything outside itself. It gives what the agent declared,
as long as its budget lasts. An agent cannot catch its way past the budget: a used up budget
stays used up."""

import time
import uuid
from collections.abc import Callable, Sequence
from typing import Any

from pydantic import BaseModel

from reach_copilot.agents.contract import Agent, Fact, Tool
from reach_copilot.jobs.runs import RunFailed
from reach_copilot.providers.llm import LLM, LLMResult, Purpose
from reach_copilot.providers.services import Service
from reach_copilot.providers.uses import Report

type Search = Callable[[str], Sequence[Fact]]


class NotDeclared(RuntimeError):
    """A mistake in the agent: it used something its declaration does not name."""


def budget_used() -> RunFailed:
    return RunFailed("budget_used", "This needed more work than it is allowed, so it was stopped.")


class Toolbox:
    def __init__(
        self,
        agent: Agent[Any, Any, Any, Any],
        *,
        llm: LLM | None,
        search: Search | None = None,
        given: Sequence[Fact] = (),
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._agent = agent
        self._llm = _BudgetedLLM(llm, self) if llm else None
        self._search = search
        self._clock = clock
        self._ends_at = clock() + agent.budget.seconds
        self._used = dict.fromkeys(Tool, 0)
        self._facts = {fact.id: fact for fact in given}
        self.last_service = Service.AI

    @property
    def llm(self) -> LLM:
        """Counts every call. Give text that people or websites wrote as `untrusted_content`."""
        if Tool.ASK_AI not in self._agent.tools or self._llm is None:
            raise NotDeclared(f"{self._agent.name} does not declare {Tool.ASK_AI}")
        return self._llm

    def search_knowledge(self, question: str) -> list[Fact]:
        if Tool.SEARCH_KNOWLEDGE not in self._agent.tools or self._search is None:
            raise NotDeclared(f"{self._agent.name} does not declare {Tool.SEARCH_KNOWLEDGE}")
        self.spend(Tool.SEARCH_KNOWLEDGE)
        self.last_service = Service.EMBEDDINGS
        found = list(self._search(question))
        self._facts |= {fact.id: fact for fact in found}
        return found

    @property
    def given(self) -> dict[uuid.UUID, Fact]:
        """Every fact the agent has seen, and so may cite."""
        return dict(self._facts)

    def spend(self, tool: Tool) -> float:
        """Count one use and return the seconds that are left."""
        budget = self._agent.budget
        most = budget.ai_calls if tool is Tool.ASK_AI else budget.searches
        self._used[tool] += 1
        if self._used[tool] > most:
            raise budget_used()
        return self.seconds_left()

    def seconds_left(self) -> float:
        left = self._ends_at - self._clock()
        if left <= 0:
            raise budget_used()
        return left

    def require_within_budget(self) -> None:
        """Called after the work, in case the agent caught the refusal and went on."""
        budget = self._agent.budget
        if (
            self._used[Tool.ASK_AI] > budget.ai_calls
            or self._used[Tool.SEARCH_KNOWLEDGE] > budget.searches
        ):
            raise budget_used()

    def require_purpose(self, purpose: Purpose) -> None:
        if purpose is not self._agent.purpose:
            raise NotDeclared(f"{self._agent.name} declares {self._agent.purpose}, not {purpose}")


class _BudgetedLLM(LLM):
    """Passes each question on to the real, metered model, within the budget."""

    def __init__(self, llm: LLM, toolbox: Toolbox) -> None:
        self._inner = llm
        self._toolbox = toolbox

    def reporting_to(self, report: Report) -> "_BudgetedLLM":
        raise NotDeclared("The harness meters the AI")

    def model_for(self, purpose: Purpose) -> str:
        return self._inner.model_for(purpose)

    def generate[T: BaseModel](
        self,
        *,
        purpose: Purpose,
        instructions: str,
        untrusted_content: str,
        output_type: type[T],
        total_timeout: float = float("inf"),
    ) -> LLMResult[T]:
        self._toolbox.require_purpose(purpose)
        left = self._toolbox.spend(Tool.ASK_AI)
        self._toolbox.last_service = Service.AI
        return self._inner.generate(
            purpose=purpose,
            instructions=instructions,
            untrusted_content=untrusted_content,
            output_type=output_type,
            total_timeout=min(total_timeout, left),
        )
