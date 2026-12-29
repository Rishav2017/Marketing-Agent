"""What code can tell about whether a draft is supported by its facts.

It finds numbers no source contains, and sentences about us, or any others, without a source.
It does not understand meaning: a person who approves a draft still has to read it. Replies get
an AI check of every sentence as well, see replies/verification.py.
"""

import enum
import uuid
from collections.abc import Iterable, Mapping

from pydantic import BaseModel

from reach_copilot.agents.contract import CompanyContext, Draft, Fact
from reach_copilot.replies.checks.folding import FoldedText
from reach_copilot.replies.checks.links import find_links
from reach_copilot.replies.checks.mentions import find_mentions
from reach_copilot.replies.checks.results import Span
from reach_copilot.replies.sentences import split_sentences
from reach_copilot.replies.writing import numbers_in


class DraftProblemCode(enum.StrEnum):
    NUMBER_WITHOUT_SOURCE = "number_without_source"
    CLAIM_ABOUT_US = "claim_about_us"
    NO_SOURCE = "no_source"


class DraftProblem(BaseModel):
    """The message is ours and can be shown to the user."""

    code: DraftProblemCode
    message: str
    sentence: str
    # A draft with one of these cannot be approved.
    blocks: bool


def check_draft(
    draft: Draft, facts: Mapping[uuid.UUID, Fact], context: CompanyContext, told: Iterable[str] = ()
) -> list[DraftProblem]:
    """`told` is what the person who started it wrote. Its numbers may be repeated."""
    cited: dict[str, set[uuid.UUID]] = {}
    for citation in draft.citations:
        cited.setdefault(citation.sentence.strip(), set()).update(citation.facts)
    from_person = numbers_in(" ".join(told))
    problems = []
    for sentence in split_sentences(draft.text):
        named = cited.get(sentence.text.strip(), set())
        sources = [facts[fact].text for fact in named & facts.keys()]
        rest, names_us = read(sentence.text, context)
        unknown = numbers_in(rest) - from_person - numbers_in(" ".join(sources))
        if unknown:
            code, blocks = DraftProblemCode.NUMBER_WITHOUT_SOURCE, True
            message = f"No source contains the number {min(unknown)}."
        elif sources:
            continue
        elif names_us:
            code, blocks = DraftProblemCode.CLAIM_ABOUT_US, False
            message = "This says something about your company without a source. Check it."
        else:
            code, blocks = DraftProblemCode.NO_SOURCE, False
            message = "This has no source. Check it if it states a fact."
        problems.append(
            DraftProblem(code=code, message=message, sentence=sentence.text, blocks=blocks)
        )
    return problems


def read(sentence: str, context: CompanyContext) -> tuple[str, bool]:
    """The sentence without names and web addresses, whose digits are no claims, and whether it
    names us."""
    folded = FoldedText(sentence)
    product = context.product.product_name if context.product else None
    links = find_links(folded, [])
    mentions = find_mentions(
        folded,
        products=[product.text] if product else [],
        company=context.company_name,
        everyday_names=(),
        links=links.all,
    )
    names = [mention.span for mention in mentions]
    return without(sentence, [*names, *links.certain]), bool(names)


def without(text: str, spans: Iterable[Span]) -> str:
    pieces, start = [], 0
    for span in sorted(spans, key=lambda span: span.start):
        pieces.append(text[start : span.start])
        start = max(start, span.end)
    return " ".join([*pieces, text[start:]])
