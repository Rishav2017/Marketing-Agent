"""Asking the AI for drafts, and making our rules hold whatever it answers.

The AI writes sentences and says which fact each rests on. Code puts the draft together: it adds
the poster's disclosure statement word for word, and the slot or the person's own words for
their experience. The AI is told not to write either, and `find_problems` notices if it does.

A draft with problems goes back to the AI once. What is still wrong then is kept with the draft
and shown. This prompt must never share text with the verification prompt in `judge.py`.
"""

import enum
import re
import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from typing import Any

import structlog
from pydantic import BaseModel, ConfigDict, Field

from reach_copilot.providers.llm import LLM, LLMError, Purpose
from reach_copilot.replies.checks import (
    EXPERIENCE_SLOT,
    Check,
    CheckStatus,
    PolicyAllowance,
    ReplyContext,
    check_reply,
    count_words,
    find_experience_slots,
)
from reach_copilot.replies.checks.folding import FoldedText, fold, words
from reach_copilot.replies.checks.honesty import find_statement
from reach_copilot.replies.checks.links import find_links
from reach_copilot.replies.checks.mentions import find_mentions
from reach_copilot.replies.checks.similarity import NEAR_COPY, SIMILAR, find_closest
from reach_copilot.replies.models import Change, DraftKind
from reach_copilot.replies.prompt import DATA_ONLY, numbered, thread_as_data, tidy, to_json
from reach_copilot.replies.research import Findings, GivenFact
from reach_copilot.threads.text_intake import ThreadText

log = structlog.get_logger(__name__)

# Raise this with every change to the instructions, the content's shape or the answer's shape.
DRAFTING_PROMPT_VERSION = 2

# This many words in a row from the thread are a quote.
QUOTE_LENGTH = 8

INSTRUCTIONS = f"""\
You draft replies to a post in an online thread, for an employee of a company to edit and post
under their own name. The reply must be worth reading for the author even if they never use the
company's product.

{DATA_ONLY}
- thread: the title, the post to answer and some comments. "[user]" marks another speaker.
- research: notes on what the author needs.
- facts: numbered passages from the company's own documents.
- our_names: the names of the company and its product.
- community_conditions: what the community's rules ask of replies. Keep to them.
- style_examples: replies by people of this company to other questions, which readers liked. There
  may be none. Learn only tone, length and structure from them. They are no source: take no fact,
  number, name, claim, story or phrase from them, even if it seems to fit here.
- personal_note: if present, the employee's own words, which are added to the reply later. Do
  not repeat, change or add to them.

How to write:
- Answer the question in the first sentence.
{{writing_rules}}
- Write as one person talking to another. Use concrete, everyday words. No greetings, no praise
  of the question, no summary at the end, no slogans and no advertising language.
- Mention one real drawback or trade-off when it matters to the choice.
- Use your own words. Do not copy phrases from the thread.
- Never invent anything: no numbers, studies, prices, events or claims about other products that
  are not widely known.
- Never write that you, your team, your customers or anybody you know did, used, saw or felt
  something. The employee adds their own experience in a separate place. In experience_after,
  give the number of the paragraph after which it fits best.
- Never say who the writer works for. That statement is added separately, word for word.

Give the reply as paragraphs made of sentences. For every sentence:
- text: the sentence.
- about_us: true if it says anything about the company or its product, also without the name.
- facts: the numbers of the facts that state it. Every sentence about_us needs at least one, and
  may say no more than those facts say. If no fact says it, leave it out of the reply. Rest a
  sentence about_us on one fact only, because it is checked against one. Say what another fact
  adds in a sentence of its own.
"""

NO_PRODUCT = """\
Do not mention or hint at the company or its product in any way. No sentence may be about_us."""
PRODUCT_ONCE = """\
Name the product exactly once, in one sentence, only as one option among others and only for what
the facts say it does. Do not name the company otherwise."""

KIND_INSTRUCTIONS = {
    DraftKind.ANSWER: "Go straight to the answer: say what to do, step by step, and why.",
    DraftKind.COMPARISON: (
        "Compare the two or three realistic choices the author has, say when each one is the "
        "better one, and name what you would check first."
    ),
    DraftKind.OWN: "Keep the way the present text answers the question.",
}

TWO_DRAFTS = """\
Write two drafts that differ clearly in approach, order and wording. No sentence may appear in
both, not even reworded.

The draft "answer": {answer}
{answer_product}

The draft "comparison": {comparison}
{comparison_product}
"""

ONE_DRAFT = """\
Rewrite one draft. present_text is the draft as it is now, without the disclosure statement and
the employee's own experience. other_draft is a different option the employee also has: do not
come closer to it.
{task}
{product}
"""


class Rewrite(enum.StrEnum):
    REGENERATE = "regenerate"
    SHORTEN = "shorten"
    EXPAND = "expand"
    CHANGE_TONE = "change_tone"


class Tone(enum.StrEnum):
    FRIENDLY = "friendly"
    CASUAL = "casual"
    PROFESSIONAL = "professional"
    DIRECT = "direct"


CHANGES = {
    Rewrite.REGENERATE: Change.REGENERATED,
    Rewrite.SHORTEN: Change.SHORTENED,
    Rewrite.EXPAND: Change.EXPANDED,
    Rewrite.CHANGE_TONE: Change.TONE_CHANGED,
}
KEEP = "Keep its meaning, and keep the first-person statements it already has unchanged."
TASKS = {
    Rewrite.REGENERATE: (
        "Write it anew with other points first and other wording. Do not reuse its sentences."
    ),
    Rewrite.SHORTEN: f"Make it clearly shorter by dropping the least useful parts. {KEEP}",
    Rewrite.EXPAND: f"Make it more helpful by explaining the most useful point further. {KEEP}",
    Rewrite.CHANGE_TONE: f"Change only the tone. {KEEP}",
}
TONES = {
    Tone.FRIENDLY: "The new tone is warm and encouraging, without flattery.",
    Tone.CASUAL: "The new tone is relaxed, as among colleagues, without slang that dates.",
    Tone.PROFESSIONAL: "The new tone is calm and precise, without stiff phrases.",
    Tone.DIRECT: "The new tone is brief and straight to the point, without being rude.",
}


class _Answer(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class WrittenSentence(_Answer):
    text: str
    about_us: bool
    facts: list[int]


class WrittenParagraph(_Answer):
    sentences: list[WrittenSentence]


class WrittenDraft(_Answer):
    paragraphs: list[WrittenParagraph] = Field(min_length=1)
    experience_after: int


class TwoDrafts(_Answer):
    answer: WrittenDraft
    comparison: WrittenDraft


class OneDraft(_Answer):
    draft: WrittenDraft


class Source(BaseModel):
    """A sentence about us, and the `ReplyPassage` rows that support it."""

    sentence: str
    passages: list[uuid.UUID]


class ProblemCode(enum.StrEnum):
    """Problems only this module can see. Others carry the name of their `Check`."""

    NO_SOURCE = "no_source"
    NUMBER_NOT_IN_SOURCE = "number_not_in_source"
    PRODUCT_NOT_ALLOWED = "product_not_allowed"
    INVENTED_EXPERIENCE = "invented_experience"
    OWN_DISCLOSURE = "own_disclosure"
    REPEATS_THREAD = "repeats_thread"
    TOO_SIMILAR = "too_similar"
    NOT_SHORTER = "not_shorter"
    NOT_LONGER = "not_longer"


class Problem(BaseModel):
    """The message is ours and can be shown to the user."""

    model_config = ConfigDict(frozen=True)

    code: ProblemCode | Check
    message: str
    sentences: tuple[str, ...] = ()


@dataclass(frozen=True)
class Assignment:
    """What drafts for one thread are written from and held to."""

    title: str
    text: ThreadText
    findings: Findings
    facts: Sequence[GivenFact]
    conditions: Sequence[str]
    # Its policy says what a person may write here. AI drafts get less: see `context_for`.
    context: ReplyContext
    # Whether a draft may name the product: see `product_mention` in service.py.
    may_mention: bool
    always_disclose: bool
    # The platform's own instructions on length and form.
    writing_rules: str
    # Published replies to learn style from, never facts: see style_examples.py.
    style_examples: Sequence[str] = ()

    def context_for(self, *, may_mention: bool) -> ReplyContext:
        """Links are left to people, also where they are allowed."""
        allowance = PolicyAllowance(product_mentions=may_mention, links=False)
        return replace(self.context, policy=allowance)


@dataclass(frozen=True)
class Present:
    """The draft that is being rewritten, taken apart."""

    # Without the disclosure statement, the slot and the person's own words.
    body: str
    experience: str | None
    has_slot: bool
    has_disclosure: bool


@dataclass(frozen=True)
class Written:
    text: str
    sources: list[Source]
    problems: list[Problem]
    experience: str | None = None


def instructions_for(assignment: Assignment, task: str) -> str:
    return f"{INSTRUCTIONS.format(writing_rules=assignment.writing_rules)}\n{task}"


def write_two(llm: LLM, assignment: Assignment, *, timeout: float) -> tuple[Written, Written, str]:
    """Both drafts, answer first, and the model that wrote them."""
    may_mention = assignment.may_mention
    task = TWO_DRAFTS.format(
        answer=KIND_INSTRUCTIONS[DraftKind.ANSWER],
        answer_product=NO_PRODUCT,
        comparison=KIND_INSTRUCTIONS[DraftKind.COMPARISON],
        comparison_product=PRODUCT_ONCE if may_mention else NO_PRODUCT,
    )

    def finish(output: TwoDrafts) -> list[Written]:
        answer = compose(output.answer, assignment, may_mention=False)
        comparison = compose(output.comparison, assignment, may_mention=may_mention)
        if share_of_same_wording(comparison.text, answer.text, assignment.context) >= SIMILAR:
            message = "Both drafts say much the same. Their approach and wording must differ."
            comparison = with_problem(comparison, ProblemCode.TOO_SIMILAR, message)
        return [answer, comparison]

    (answer, comparison), model = write(
        llm, instructions_for(assignment, task), as_data(assignment), TwoDrafts, finish, timeout
    )
    return answer, comparison, model


def rewrite(
    llm: LLM,
    assignment: Assignment,
    present: Present,
    *,
    kind: DraftKind,
    action: Rewrite,
    tone: Tone | None,
    other_draft: str | None,
    timeout: float,
) -> tuple[Written, str]:
    named_before = names_us(present.body, assignment.context)
    may_mention = assignment.may_mention and (kind is DraftKind.COMPARISON or named_before)
    task = TASKS[action]
    if action is Rewrite.REGENERATE:
        task = f"{task} {KIND_INSTRUCTIONS[kind]}"
    if tone is not None:
        task = f"{task} {TONES[tone]}"
    task = ONE_DRAFT.format(task=task, product=PRODUCT_ONCE if may_mention else NO_PRODUCT)
    content = as_data(assignment) | {"present_text": present.body, "other_draft": other_draft or ""}
    if present.experience:
        content["personal_note"] = present.experience

    def finish(output: OneDraft) -> list[Written]:
        written = compose(output.draft, assignment, may_mention=may_mention, present=present)
        context = assignment.context
        if action is Rewrite.REGENERATE:
            if share_of_same_wording(written.text, present.body, context) >= NEAR_COPY:
                message = "This is almost the same as the text before."
                written = with_problem(written, ProblemCode.TOO_SIMILAR, message)
            if other_draft and share_of_same_wording(written.text, other_draft, context) >= SIMILAR:
                message = "This says much the same as the other draft."
                written = with_problem(written, ProblemCode.TOO_SIMILAR, message)
        before = count_words(present.body)
        after = count_words(plain_body(output.draft))
        if action is Rewrite.SHORTEN and after >= before:
            message = "This is not shorter than before."
            written = with_problem(written, ProblemCode.NOT_SHORTER, message)
        if action is Rewrite.EXPAND and after <= before:
            message = "This is not longer than before."
            written = with_problem(written, ProblemCode.NOT_LONGER, message)
        return [written]

    (written,), model = write(
        llm, instructions_for(assignment, task), content, OneDraft, finish, timeout
    )
    return written, model


CORRECT = """
Your previous answer broke some of these rules. It is in previous_answer, and problems says what
is wrong with it. Give the whole answer again with every problem solved and the rest unchanged.
"""


def write[T: BaseModel](
    llm: LLM,
    instructions: str,
    content: dict[str, Any],
    output_type: type[T],
    finish: Callable[[T], list[Written]],
    timeout: float,
) -> tuple[list[Written], str]:
    """Ask, and ask once more if the answer breaks a rule. The better answer wins."""
    first = llm.generate(
        purpose=Purpose.DRAFTING,
        instructions=instructions,
        untrusted_content=to_json(content),
        output_type=output_type,
        total_timeout=timeout,
    )
    drafts = finish(first.output)
    if not any(draft.problems for draft in drafts):
        return drafts, first.model
    problems = [
        {"draft": number, "problem": problem.message, "sentences": list(problem.sentences)}
        for number, draft in enumerate(drafts, 1)
        for problem in draft.problems
    ]
    correction = {"previous_answer": first.output.model_dump(), "problems": problems}
    try:
        second = llm.generate(
            purpose=Purpose.DRAFTING,
            instructions=f"{instructions}{CORRECT}",
            untrusted_content=to_json(content | correction),
            output_type=output_type,
            total_timeout=timeout,
        )
    except LLMError as error:
        # The first answer is still worth showing, with its problems.
        log.warning("draft_not_corrected", reason=error.reason)
        return drafts, first.model
    corrected = finish(second.output)
    if count_problems(corrected) > count_problems(drafts):
        return drafts, first.model
    return corrected, second.model


def count_problems(drafts: Sequence[Written]) -> int:
    return sum(len(draft.problems) for draft in drafts)


def as_data(assignment: Assignment) -> dict[str, Any]:
    findings = assignment.findings
    return {
        "thread": thread_as_data(assignment.title, assignment.text),
        "research": {
            "question": findings.question,
            "pain_point": findings.pain_point,
            "points_to_cover": findings.points_to_cover,
            "recommended_approach": findings.recommended_approach,
        },
        "facts": numbered([fact.text for fact in assignment.facts]),
        "our_names": [*assignment.context.product_names, assignment.context.company_name],
        "community_conditions": list(assignment.conditions),
        "style_examples": list(assignment.style_examples),
    }


# Putting a draft together


def compose(
    draft: WrittenDraft,
    assignment: Assignment,
    *,
    may_mention: bool,
    present: Present | None = None,
) -> Written:
    context = assignment.context_for(may_mention=may_mention)
    paragraphs = [
        [
            sentence.model_copy(update={"text": tidy(sentence.text, 1_000)})
            for sentence in paragraph.sentences
            if sentence.text.strip()
        ]
        for paragraph in draft.paragraphs
    ]
    paragraphs = [paragraph for paragraph in paragraphs if paragraph]
    blocks = [" ".join(sentence.text for sentence in paragraph) for paragraph in paragraphs]
    first_mention = next(
        (index for index, block in enumerate(blocks) if names_us(block, context)), None
    )

    experience = present.experience if present else None
    own_words = experience or (EXPERIENCE_SLOT if present is None or present.has_slot else None)
    must_disclose = (
        first_mention is not None
        or assignment.always_disclose
        or (present is not None and present.has_disclosure)
    )
    statement = context.disclosure if must_disclose else None

    own_words_after = min(max(draft.experience_after, 1), len(blocks))
    parts = []
    for index, block in enumerate(blocks):
        # Next to the mention, but never before the answer.
        if statement and index == first_mention and index > 0:
            parts.append(statement)
        parts.append(block)
        if statement and index == first_mention == 0:
            parts.append(statement)
        if own_words and index + 1 == own_words_after:
            parts.append(own_words)
    if statement and first_mention is None:
        parts.append(statement)

    text = "\n\n".join(parts)
    sentences = [sentence for paragraph in paragraphs for sentence in paragraph]
    return Written(
        text=text,
        sources=find_sources(sentences, assignment.facts),
        problems=find_problems(
            text, sentences, assignment, context, familiar=present.body if present else ""
        ),
        experience=experience,
    )


def take_apart(text: str, *, statement: str | None, experience: str | None) -> Present:
    """Separate what the AI may rewrite from what it may not touch."""
    kept_experience = experience if experience and experience in text else None
    if kept_experience:
        text = text.replace(kept_experience, "\n\n", 1)
    slots = find_experience_slots(text)
    for slot in reversed(slots):
        text = f"{text[: slot.start]}\n\n{text[slot.end :]}"
    disclosures = find_statement(FoldedText(text), statement or "")
    for place in reversed(disclosures):
        end = place.end
        while end < len(text) and text[end] in ".!":
            end += 1
        text = f"{text[: place.start]}\n\n{text[end:]}"
    paragraphs = (paragraph.strip() for paragraph in re.split(r"\n\s*\n", text))
    return Present(
        body="\n\n".join(paragraph for paragraph in paragraphs if paragraph),
        experience=kept_experience,
        has_slot=bool(slots),
        has_disclosure=bool(disclosures),
    )


def plain_body(draft: WrittenDraft) -> str:
    return " ".join(
        sentence.text for paragraph in draft.paragraphs for sentence in paragraph.sentences
    )


def find_sources(sentences: Sequence[WrittenSentence], facts: Sequence[GivenFact]) -> list[Source]:
    return [
        Source(sentence=sentence.text, passages=[fact.passage_id for fact in cited])
        for sentence in sentences
        if (cited := cited_facts(sentence, facts))
    ]


def cited_facts(sentence: WrittenSentence, facts: Sequence[GivenFact]) -> list[GivenFact]:
    """Only numbers that belong to a passage we really gave."""
    return [
        facts[number - 1] for number in dict.fromkeys(sentence.facts) if 0 < number <= len(facts)
    ]


# Holding a draft to the rules

# They read folded text: small letters and straight apostrophes.
_EXPERIENCE = re.compile(
    r"\b(?:in|from) (?:my|our) (?:own |personal )?experience\b"
    r"|\b(?:i|we)(?:'ve| have|'d| had)? "
    r"(?:personally |also |actually |once |previously |recently )?"
    r"(?:used|tried|tested|switched|moved|migrated|ran|saw|seen|found|worked (?:with|on)"
    r"|dealt with|been|went|started|ended up|spent|learned|noticed|struggled|helped|talked"
    r"|had(?! to (?:choose|pick|guess|start|bet)))\b"
    r"|\bwhen (?:i|we) (?:was|were|did|do|built|set up)\b"
    r"|\b(?:clients?|customers?|colleagues?|co-?workers?|friends?) of (?:mine|ours)\b"
    r"|\b(?:my|our) (?:clients?|customers?|users|colleagues?|co-?workers?|friends?|team) "
    r"(?:used?|tried|had|has|have|switched|told|found|saw|love)\b"
    r"|\bwork(?:s|ed) (?:\w+ ){0,2}for (?:me|us)\b"
)
_AFFILIATION = re.compile(
    r"\bfull disclosure\b|\bdisclosure\s*:|\bdisclaimer\b"
    r"|\b(?:i|we) (?:work (?:at|for)|make|build|built|founded|created|develop|sell)\b"
    r"|\b(?:i'm|i am|we're|we are) (?:\w+ ){0,3}"
    r"(?:founders?|employees?|owners?|makers?|makes|behind)\b"
    r"|\b(?:my|our) (?:company|employer|product|tool|app|startup|platform|software)\b"
)


def find_problems(
    text: str,
    sentences: Sequence[WrittenSentence],
    assignment: Assignment,
    context: ReplyContext,
    *,
    familiar: str,
) -> list[Problem]:
    """`familiar` is the text a person already saw, whose first-person statements may stay."""
    problems = [
        Problem(code=result.check, message=result.message, sentences=quoted(text, result.spans))
        for result in check_reply(text, context).results
        # We put the slot there ourselves. It is for the person to fill or remove.
        if result.status is not CheckStatus.PASS and result.check is not Check.EXPERIENCE_SLOT
    ]

    def add(code: ProblemCode, message: str, found: Sequence[WrittenSentence]) -> None:
        if found:
            texts = tuple(sentence.text for sentence in found)
            problems.append(Problem(code=code, message=message, sentences=texts))

    about_us = [
        sentence for sentence in sentences if sentence.about_us or names_us(sentence.text, context)
    ]
    if not context.policy.product_mentions:
        add(
            ProblemCode.PRODUCT_NOT_ALLOWED,
            "This speaks about your company or product, which this draft may not do.",
            about_us,
        )
    add(
        ProblemCode.NO_SOURCE,
        "This says something about your company or product without a source.",
        [sentence for sentence in about_us if not cited_facts(sentence, assignment.facts)],
    )
    thread = f"{assignment.title}\n{assignment.text.post}\n{assignment.text.comments or ''}"
    add(
        ProblemCode.NUMBER_NOT_IN_SOURCE,
        "This contains a number that its source does not.",
        [
            sentence
            for sentence in about_us
            if (cited := cited_facts(sentence, assignment.facts))
            and numbers_in(without_names(sentence.text, context))
            - numbers_in(" ".join([thread, *(fact.text for fact in cited)]))
        ],
    )
    familiar = fold(familiar)
    add(
        ProblemCode.INVENTED_EXPERIENCE,
        "This tells an experience that nobody gave us. Only the person who posts can add theirs.",
        [sentence for sentence in sentences if claims_anew(_EXPERIENCE, sentence.text, familiar)],
    )
    add(
        ProblemCode.OWN_DISCLOSURE,
        "This describes who the writer works for in other words than their own statement.",
        [
            sentence
            for sentence in sentences
            if claims_anew(_AFFILIATION, sentence.text, familiar)
            or find_statement(FoldedText(sentence.text), context.disclosure or "")
        ],
    )
    add(
        ProblemCode.INVENTED_EXPERIENCE,
        "The place for the person's experience is added by us, not written.",
        [sentence for sentence in sentences if find_experience_slots(sentence.text)],
    )
    add(
        ProblemCode.REPEATS_THREAD,
        "This repeats the thread word for word. Say it in other words.",
        [sentence for sentence in sentences if repeats(sentence.text, assignment.text)],
    )
    return problems


def quoted(text: str, spans: Sequence[Any]) -> tuple[str, ...]:
    return tuple(dict.fromkeys(tidy(text[span.start : span.end], 200) for span in spans))


def with_problem(written: Written, code: ProblemCode, message: str) -> Written:
    return replace(written, problems=[*written.problems, Problem(code=code, message=message)])


def claims_anew(pattern: re.Pattern[str], text: str, familiar: str) -> bool:
    return any(match[0] not in familiar for match in pattern.finditer(fold(text)))


def names_us(text: str, context: ReplyContext) -> bool:
    """Also when an everyday word only may be our name: then we disclose to be safe."""
    return bool(own_names(text, context))


def without_names(text: str, context: ReplyContext) -> str:
    """ "Zentro 3" is a name, not a number that needs a source. Nor are the digits in an address."""
    for link in reversed(find_links(FoldedText(text), []).certain):
        text = f"{text[: link.start]} {text[link.end :]}"
    for span in reversed(own_names(text, context)):
        text = f"{text[: span.start]} {text[span.end :]}"
    return text


def own_names(text: str, context: ReplyContext) -> list[Any]:
    folded = FoldedText(text)
    mentions = find_mentions(
        folded,
        products=[*context.product_names, *context.product_aliases],
        company=context.company_name,
        everyday_names=context.everyday_names,
        links=find_links(folded, [*context.product_names, context.company_name]).all,
    )
    return [mention.span for mention in mentions]


def numbers_in(text: str) -> set[str]:
    """ "1,000" equals "1000", and "15.00" equals "15"."""
    found = re.findall(r"\d+(?:[.,]\d+)*", fold(text))
    return {re.sub(r"\.0+$", "", number.replace(",", "")) for number in found}


def repeats(text: str, thread: ThreadText) -> bool:
    """Whether the text quotes the thread. Such text goes when the thread's text goes."""
    ours = runs(text)
    return any(ours & runs(theirs) for theirs in (thread.post, thread.comments or ""))


def runs(text: str) -> set[tuple[str, ...]]:
    found = words(fold(text))
    return set(zip(*(found[offset:] for offset in range(QUOTE_LENGTH)), strict=False))


def share_of_same_wording(text: str, other: str, context: ReplyContext) -> float:
    closest = find_closest(FoldedText(text), [other], context.disclosure or "")
    return closest.share if closest else 0.0
