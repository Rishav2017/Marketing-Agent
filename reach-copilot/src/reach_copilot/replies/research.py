"""Asking the AI what a thread is about and what a helpful answer covers.

The answer is untrusted. `check_research` keeps a quote only if it is in the thread, and a fact
only if its number belongs to a passage that was really given.
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass

from pydantic import BaseModel, ConfigDict, Field

from reach_copilot.providers.llm import LLM, LLMResult, Purpose
from reach_copilot.replies.checks.folding import fold, words
from reach_copilot.replies.prompt import DATA_ONLY, numbered, thread_as_data, tidy, to_json
from reach_copilot.threads.text_intake import ThreadText

# Raise this with every change to the instructions, the content's shape or the answer's shape.
RESEARCH_PROMPT_VERSION = 1

MAX_LENGTH = 600
MAX_POINTS = 8

INSTRUCTIONS = f"""\
You prepare an employee of a company to answer somebody's question in an online thread. You
write notes for the employee, not the reply.

{DATA_ONLY}
- thread: the title, the post to answer and some comments. "[user]" marks another speaker.
- facts: numbered passages from the company's own documents.
- our_product: the name of the company's product, or null.
- community_conditions: what the community's rules ask of replies.

Take everything about the thread from the thread only, and everything about the product from the
facts only. If something is not said, leave it out. Never guess.

Give, in plain and short English:
- question: what the author asks for.
- question_quote: the words of the post that show it, copied word for word.
- pain_point: the main problem behind the question, or null if the post does not show one.
- pain_point_quote: the words of the post that show it, copied word for word, or null.
- points_to_cover: what a helpful answer covers, most important first. Include a real drawback
  or trade-off where there is one. Do not repeat what the comments already settled.
- facts: the facts that help to answer this question, by number, each with one sentence on why.
  Leave the list empty if none does.
- product_fits: true only if the facts show that our_product does what the author asks for.
- product_fit_reason: why, in one sentence.
- recommended_approach: how to answer, in two or three sentences, within the
  community_conditions.
"""


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class UsefulFact(_Model):
    number: int
    why: str


class ResearchAnswer(_Model):
    question: str = Field(min_length=1)
    question_quote: str
    pain_point: str | None
    pain_point_quote: str | None
    points_to_cover: list[str] = Field(min_length=1)
    facts: list[UsefulFact]
    product_fits: bool
    product_fit_reason: str
    recommended_approach: str = Field(min_length=1)


class RelevantFact(_Model):
    passage_id: uuid.UUID
    why: str


class Findings(_Model):
    """The checked answer, as it is stored."""

    question: str
    # Quotes are empty when the AI's quote is not in the thread.
    question_quote: str | None
    pain_point: str | None
    pain_point_quote: str | None
    points_to_cover: list[str]
    relevant_facts: list[RelevantFact]
    product_fits: bool
    product_fit_reason: str
    recommended_approach: str


@dataclass(frozen=True)
class GivenFact:
    """A knowledge base passage given to the AI. Its number is its place in the list."""

    passage_id: uuid.UUID
    text: str


def ask_for_research(
    llm: LLM,
    *,
    title: str,
    text: ThreadText,
    facts: Sequence[GivenFact],
    product: str | None,
    conditions: Sequence[str],
    total_timeout: float,
) -> LLMResult[ResearchAnswer]:
    return llm.generate(
        purpose=Purpose.DRAFTING,
        instructions=INSTRUCTIONS,
        untrusted_content=to_json(
            {
                "thread": thread_as_data(title, text),
                "facts": numbered([fact.text for fact in facts]),
                "our_product": product,
                "community_conditions": list(conditions),
            }
        ),
        output_type=ResearchAnswer,
        total_timeout=total_timeout,
    )


def check_research(
    answer: ResearchAnswer, text: ThreadText, facts: Sequence[GivenFact]
) -> Findings:
    relevant: dict[uuid.UUID, RelevantFact] = {}
    for useful in answer.facts:
        if 0 < useful.number <= len(facts):
            passage_id = facts[useful.number - 1].passage_id
            relevant.setdefault(
                passage_id, RelevantFact(passage_id=passage_id, why=tidy(useful.why, MAX_LENGTH))
            )
    points = [tidy(point, MAX_LENGTH) for point in answer.points_to_cover]
    return Findings(
        question=tidy(answer.question, MAX_LENGTH),
        question_quote=real_quote(answer.question_quote, text),
        pain_point=tidy(answer.pain_point or "", MAX_LENGTH) or None,
        pain_point_quote=real_quote(answer.pain_point_quote, text),
        points_to_cover=[point for point in points if point][:MAX_POINTS],
        relevant_facts=list(relevant.values()),
        # A product no fact speaks for cannot fit, whatever the AI says.
        product_fits=answer.product_fits and bool(relevant),
        product_fit_reason=tidy(answer.product_fit_reason, MAX_LENGTH),
        recommended_approach=tidy(answer.recommended_approach, MAX_LENGTH),
    )


def real_quote(quote: str | None, text: ThreadText) -> str | None:
    wanted = " ".join(words(fold(quote or "")))
    written = " ".join(words(fold(f"{text.post}\n{text.comments or ''}")))
    if not wanted or f" {wanted} " not in f" {written} ":
        return None
    return tidy(quote or "", MAX_LENGTH)
