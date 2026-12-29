"""The test kit for agents. It needs no database, no network and no keys.

    check_contract(AGENT)
    trial = try_agent(AGENT, Objective(...), answers=[...], facts=[...])

`try_agent` runs the agent through the harness's own checks and budget, with a stand-in AI that
gives your answers in order.
"""

import ast
import inspect
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from pydantic import BaseModel

from reach_copilot.agents.contract import Agent, CompanyContext, Config, Drafts, Fact, Task
from reach_copilot.agents.grounding import DraftProblem, check_draft
from reach_copilot.agents.harness import work
from reach_copilot.agents.toolbox import Toolbox
from reach_copilot.providers.fakes import FakeLLMClient
from reach_copilot.providers.llm import LLM, LLMRequest

# What an agent's file may import from outside this package: ways to think, not to act.
HARMLESS = {
    "collections",
    "dataclasses",
    "datetime",
    "enum",
    "json",
    "math",
    "pydantic",
    "re",
    "textwrap",
    "typing",
    "uuid",
}
# What it may import from our own code.
OWN = (
    "reach_copilot.agents.contract",
    "reach_copilot.agents.toolbox",
    "reach_copilot.organizations.permissions",
    "reach_copilot.providers.llm",
    "reach_copilot.providers.untrusted",
    "reach_copilot.replies.models",
    "reach_copilot.replies.research",
    "reach_copilot.replies.writing",
    "reach_copilot.threads.text_intake",
)
SHORTCUTS = {"__import__", "eval", "exec", "compile", "open"}


@dataclass(frozen=True)
class Trial[R]:
    result: R
    # What the agent sent to the AI, in order.
    requests: list[LLMRequest]
    # What the approval gate would say, for each draft.
    problems: list[list[DraftProblem]]


def check_contract(agent: Agent[Any, Any, Any, Any]) -> None:
    """Catches mistakes, not bad intentions: reviewing an agent's code is still needed."""
    file = inspect.getsourcefile(agent.work)
    if file is None:
        raise AssertionError(f"{agent.name}: its work must be a function in a file")
    if found := forbidden_in(Path(file).read_text()):
        raise AssertionError(
            f"{agent.name} uses {', '.join(found)}. An agent reaches the outside only through "
            "its toolbox. See docs/agents.md."
        )


def forbidden_in(source: str) -> list[str]:
    found = set()
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Import):
            modules = [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom):
            modules = ["." * node.level + (node.module or "")]
        elif isinstance(node, ast.Name) and node.id in SHORTCUTS:
            found.add(node.id)
            continue
        else:
            continue
        found |= {
            module
            for module in modules
            if module.split(".")[0] not in HARMLESS and module not in OWN
        }
    return sorted(found)


def try_agent(
    agent: Agent[Any, Any, Any, Any],
    objective: BaseModel,
    *,
    answers: Iterable[BaseModel | str | Exception] = (),
    facts: Sequence[Fact] = (),
    # What a search of the knowledge base finds.
    found: Sequence[Fact] = (),
    context: BaseModel | None = None,
    config: Config | None = None,
) -> Trial[Any]:
    client = FakeLLMClient(answers)
    llm = LLM(client, default_model="stand-in")
    toolbox = Toolbox(agent, llm=llm, search=lambda question: found, given=facts)
    context = agent.context() if context is None else context
    task = Task(objective, context, config or agent.config(), tuple(facts))
    result = work(agent, task, toolbox)
    problems = []
    if isinstance(result, Drafts) and isinstance(context, CompanyContext):
        told = [str(value) for value in objective.model_dump().values()]
        problems = [check_draft(draft, toolbox.given, context, told) for draft in result.drafts]
    return Trial(result, client.requests, problems)
