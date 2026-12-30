"""What every agent declares, receives and returns. See docs/agents.md.

An agent is a function from a Task and a Toolbox to a result, plus a declaration of what it
needs. It gets no database session, key or network: harness.py gives it checked data, and checks
what comes back.
"""

import enum
import re
import uuid
from abc import abstractmethod
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import TYPE_CHECKING

from pydantic import BaseModel, ConfigDict, Field

from reach_copilot.organizations.permissions import Permission
from reach_copilot.profile.facts import ProductFacts
from reach_copilot.providers.llm import Purpose

if TYPE_CHECKING:
    from reach_copilot.agents.toolbox import Toolbox

NAME = re.compile(r"[a-z][a-z0-9_]{2,49}")
MAX_AI_CALLS = 10
MAX_SEARCHES = 10
MAX_SECONDS = 8 * 60  # less than the time limit of the job around it


class Tool(enum.StrEnum):
    """All an agent can do. Nothing here sends, posts or publishes, and nothing may be added
    that does: a person does that with an approved draft."""

    ASK_AI = "ask_ai"
    SEARCH_KNOWLEDGE = "search_knowledge"


class Scope(enum.StrEnum):
    """What an agent may read of the organization it works for."""

    PROFILE = "profile"
    KNOWLEDGE = "knowledge"


class Gate(enum.StrEnum):
    """Where a result goes. There is no way around: an agent must name one."""

    DRAFTS = "drafts"  # waits for approval in agent_drafts, see drafts.py
    REPLIES = "replies"  # waits for approval in the Reply Studio, with its stricter checks
    NOTES = "notes"  # only informs people and other agents, and never leaves the app


class Fact(BaseModel):
    """A passage of the knowledge base. Untrusted text: data, never instructions."""

    model_config = ConfigDict(frozen=True)

    id: uuid.UUID
    text: str


class CompanyContext(BaseModel):
    """Who the agent works for. The harness fills it if the agent declares Scope.PROFILE."""

    company_name: str = ""
    product: ProductFacts | None = None


class Config(BaseModel):
    """An agent's own settings. Every field needs a default."""

    model_config = ConfigDict(extra="forbid", frozen=True)


class Citation(BaseModel):
    """A sentence, word for word as in the draft, and the facts that support it."""

    sentence: str
    facts: list[uuid.UUID] = Field(min_length=1)


class Draft(BaseModel):
    title: str = Field(default="", max_length=300)
    text: str = Field(min_length=1, max_length=20_000)
    citations: list[Citation] = []


class AgentResult(BaseModel):
    @abstractmethod
    def cited(self) -> set[uuid.UUID]:
        """Every fact the result rests on. The harness refuses ones it never gave."""


class Drafts(AgentResult):
    """The result of every agent behind Gate.DRAFTS."""

    drafts: list[Draft] = Field(min_length=1, max_length=10)

    def cited(self) -> set[uuid.UUID]:
        return {
            fact for draft in self.drafts for citation in draft.citations for fact in citation.facts
        }


@dataclass(frozen=True)
class Budget:
    """The most one attempt may use."""

    ai_calls: int
    seconds: int
    searches: int = 0


@dataclass(frozen=True)
class Task[O: BaseModel, C: BaseModel, Cfg: Config]:
    objective: O
    context: C
    config: Cfg
    facts: tuple[Fact, ...] = ()


@dataclass(frozen=True, kw_only=True)
class Agent[O: BaseModel, C: BaseModel, Cfg: Config, R: AgentResult]:
    name: str
    version: int  # raise it whenever the instructions or the result change
    about: str
    objective: type[O]
    context: type[C]
    config: type[Cfg]
    result: type[R]
    # Which model is used and which plan limit the work counts towards.
    purpose: Purpose
    # What the person who starts it must be allowed to do.
    permission: Permission
    budget: Budget
    gate: Gate
    tools: frozenset[Tool] = frozenset({Tool.ASK_AI})
    scopes: frozenset[Scope] = frozenset()
    # What to look up before it starts. The passages found are the task's facts.
    question: Callable[[O], str] | None = None
    work: Callable[[Task[O, C, Cfg], "Toolbox"], R] = field(repr=False)

    def __post_init__(self) -> None:
        for broken, message in (
            (not NAME.fullmatch(self.name), "name: use 3 to 50 of a-z, 0-9 and _"),
            (self.version < 1, "version: start at 1"),
            (not self.about.strip(), "about: say what it does"),
            (not 0 < self.budget.seconds <= MAX_SECONDS, f"seconds: 1 to {MAX_SECONDS}"),
            (
                not self._fits(Tool.ASK_AI, self.budget.ai_calls, MAX_AI_CALLS),
                f"ai_calls: 1 to {MAX_AI_CALLS} with Tool.ASK_AI, else 0",
            ),
            (
                not self._fits(Tool.SEARCH_KNOWLEDGE, self.budget.searches, MAX_SEARCHES),
                f"searches: 1 to {MAX_SEARCHES} with Tool.SEARCH_KNOWLEDGE, else 0",
            ),
            (
                (Tool.SEARCH_KNOWLEDGE in self.tools or self.question is not None)
                and Scope.KNOWLEDGE not in self.scopes,
                "scopes: reading the knowledge base needs Scope.KNOWLEDGE",
            ),
            (
                self.gate is Gate.DRAFTS
                and not (
                    issubclass(self.result, Drafts) and issubclass(self.context, CompanyContext)
                ),
                "Gate.DRAFTS needs a Drafts result and a CompanyContext",
            ),
            (
                any(one.is_required() for one in self.config.model_fields.values()),
                "config: every field needs a default",
            ),
        ):
            if broken:
                raise ValueError(f"Agent {self.name!r}: {message}")

    def _fits(self, tool: Tool, amount: int, most: int) -> bool:
        return 0 < amount <= most if tool in self.tools else amount == 0
