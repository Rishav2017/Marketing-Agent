"""The reference agents: researching a thread and writing its replies. Copy their shape.

They only declare and connect. The instructions and the checks on each answer are in
research.py and writing.py, and jobs.py reads the data and saves the results.
"""

import uuid
from collections.abc import Sequence
from dataclasses import replace

from pydantic import BaseModel, ConfigDict, InstanceOf

from reach_copilot.agents.contract import (
    Agent,
    AgentResult,
    Budget,
    Config,
    Fact,
    Gate,
    Scope,
    Task,
)
from reach_copilot.agents.toolbox import Toolbox
from reach_copilot.organizations.permissions import Permission
from reach_copilot.providers.llm import Purpose
from reach_copilot.replies.models import DraftKind
from reach_copilot.replies.research import (
    RESEARCH_PROMPT_VERSION,
    Findings,
    GivenFact,
    ask_for_research,
    check_research,
)
from reach_copilot.replies.writing import (
    DRAFTING_PROMPT_VERSION,
    Assignment,
    Present,
    Rewrite,
    Tone,
    Written,
    rewrite,
    write_two,
)
from reach_copilot.threads.text_intake import ThreadText


class _Input(BaseModel):
    model_config = ConfigDict(frozen=True)


def given(facts: Sequence[GivenFact]) -> list[Fact]:
    return [Fact(id=fact.passage_id, text=fact.text) for fact in facts]


def as_given(facts: Sequence[Fact]) -> list[GivenFact]:
    return [GivenFact(fact.id, fact.text) for fact in facts]


# Research


class ResearchThread(_Input):
    title: str
    text: InstanceOf[ThreadText]


class ResearchContext(_Input):
    product: str | None
    conditions: list[str]


class ResearchConfig(Config):
    seconds: int = 120


class ThreadNotes(AgentResult):
    findings: Findings
    model: str

    def cited(self) -> set[uuid.UUID]:
        return {fact.passage_id for fact in self.findings.relevant_facts}


def research(
    task: Task[ResearchThread, ResearchContext, ResearchConfig], toolbox: Toolbox
) -> ThreadNotes:
    facts = as_given(task.facts)
    answer = ask_for_research(
        toolbox.llm,
        title=task.objective.title,
        text=task.objective.text,
        facts=facts,
        product=task.context.product,
        conditions=task.context.conditions,
        total_timeout=task.config.seconds,
    )
    findings = check_research(answer.output, task.objective.text, facts)
    return ThreadNotes(findings=findings, model=answer.model)


THREAD_RESEARCHER = Agent(
    name="thread_researcher",
    version=RESEARCH_PROMPT_VERSION,
    about="Finds out what a thread asks, and which of our facts help to answer it.",
    objective=ResearchThread,
    context=ResearchContext,
    config=ResearchConfig,
    result=ThreadNotes,
    purpose=Purpose.DRAFTING,
    permission=Permission.EDIT_DRAFTS,
    budget=Budget(ai_calls=1, seconds=125),
    gate=Gate.NOTES,
    scopes=frozenset({Scope.KNOWLEDGE}),
    work=research,
)


# Writing


class RewriteOrder(_Input):
    kind: DraftKind
    action: Rewrite
    tone: Tone | None = None


class WriteReply(_Input):
    """Two new drafts, or one draft rewritten."""

    rewrite: RewriteOrder | None = None


class ReplyBrief(_Input):
    assignment: InstanceOf[Assignment]
    # Both only for rewriting.
    present: InstanceOf[Present] | None = None
    other_draft: str | None = None


class WritingConfig(Config):
    # For each of the two calls: the second one corrects a draft that broke a rule.
    seconds: int = 120


class WrittenReplies(AgentResult):
    written: list[InstanceOf[Written]]
    model: str

    def cited(self) -> set[uuid.UUID]:
        return {
            passage for one in self.written for source in one.sources for passage in source.passages
        }


def write_reply(
    task: Task[WriteReply, ReplyBrief, WritingConfig], toolbox: Toolbox
) -> WrittenReplies:
    brief, order = task.context, task.objective.rewrite
    # The facts the harness knows about are the only ones the AI sees.
    assignment = replace(brief.assignment, facts=as_given(task.facts))
    if order is None:
        *both, model = write_two(toolbox.llm, assignment, timeout=task.config.seconds)
        return WrittenReplies(written=both, model=model)
    if brief.present is None:
        raise ValueError("Rewriting needs the present draft")
    written, model = rewrite(
        toolbox.llm,
        assignment,
        brief.present,
        kind=order.kind,
        action=order.action,
        tone=order.tone,
        other_draft=brief.other_draft,
        timeout=task.config.seconds,
    )
    return WrittenReplies(written=[written], model=model)


REPLY_WRITER = Agent(
    name="reply_writer",
    version=DRAFTING_PROMPT_VERSION,
    about="Writes two replies to a thread, or rewrites one.",
    objective=WriteReply,
    context=ReplyBrief,
    config=WritingConfig,
    result=WrittenReplies,
    purpose=Purpose.DRAFTING,
    permission=Permission.EDIT_DRAFTS,
    budget=Budget(ai_calls=2, seconds=245),
    gate=Gate.REPLIES,
    scopes=frozenset({Scope.KNOWLEDGE}),
    work=write_reply,
)
