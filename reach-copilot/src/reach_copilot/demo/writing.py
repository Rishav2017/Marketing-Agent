"""What the demo replies share: a thread's text, its facts, and a stand-in for the AI."""

import json
import uuid
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from reach_copilot.demo.base import DemoRefusedError
from reach_copilot.knowledge.models import (
    KnowledgeChunk,
    KnowledgeSource,
    KnowledgeVersion,
    Status,
)
from reach_copilot.models import Poster
from reach_copilot.notifications.models import Notification
from reach_copilot.providers.llm import LLM, LLMReply, LLMRequest
from reach_copilot.providers.uses import TokenUsage
from reach_copilot.replies.judge import Judgement, Relevance, SentenceJudgement, Verdict
from reach_copilot.replies.models import ReplyPassage, ReplyRevision, ReplyVerification
from reach_copilot.replies.research import GivenFact
from reach_copilot.replies.service import save_verification, what_to_verify
from reach_copilot.replies.verification import verify_reply
from reach_copilot.replies.writing import TwoDrafts
from reach_copilot.settings import Settings
from reach_copilot.threads.text_intake import save_text

MODEL = "demo-model"
PRODUCT = "Example Desk"

ASSIGNMENTS = "[Demo] How assignments work"
PRICING = "[Demo] Pricing and trial"
# The words of each source that the demo replies rest on.
QUOTES = {ASSIGNMENTS: "so nobody answers twice", PRICING: "costs $12 per person per month"}


class PreparedAnswers:
    """Stands in for the AI. It gives the drafts written in this folder, and no service is asked.

    Our own rules still check every text. Only the judgement of single sentences is prepared:
    one that names the product rests on a quoted fact, and the others claim nothing.
    """

    def __init__(self, drafts: TwoDrafts | None = None) -> None:
        self.drafts = drafts

    def complete(self, request: LLMRequest, *, timeout: float) -> LLMReply:
        answer: TwoDrafts | Judgement | None = self.drafts
        if request.output_type is Judgement:
            answer = judge(json.loads(request.untrusted_content))
        if answer is None or type(answer) is not request.output_type:
            raise AssertionError(f"No {request.output_type.__name__} was prepared")
        return LLMReply(answer.model_dump_json(), MODEL, TokenUsage())


def judge(content: dict[str, Any]) -> Judgement:
    facts = {fact["number"]: fact["text"] for fact in content["facts"]}
    quoted = [
        (number, quote)
        for number, text in facts.items()
        for quote in QUOTES.values()
        if quote in text
    ]
    judged = []
    for sentence in content["reply"]:
        fact, quote = quoted[0] if quoted and PRODUCT in sentence["text"] else (None, "")
        judged.append(
            SentenceJudgement(
                number=sentence["number"],
                verdict=Verdict.SUPPORTED_BY_FACT if fact else Verdict.NO_CLAIM,
                fact=fact,
                quote=quote,
                sounds_like_an_advert=False,
                reason="",
            )
        )
    return Judgement(sentences=judged, relevance=Relevance.ANSWERS, relevance_reason="")


def prepared_llm(drafts: TwoDrafts | None = None) -> LLM:
    return LLM(PreparedAnswers(drafts), default_model=MODEL)


def verify(session: Session, revision: ReplyRevision) -> ReplyVerification:
    """As `verify_revision` does, but without a commit, so each part is added whole or not."""
    desk, checked = what_to_verify(session, revision)
    return save_verification(session, revision.id, desk, verify_reply(prepared_llm(), checked))


def add_post(session: Session, thread_id: uuid.UUID, post: str) -> None:
    keep_for = timedelta(days=Settings().thread_text_days)
    text = f"Demo data, not a real post. {post}"
    save_text(session, thread_id, post=text, comments="", keep_for=keep_for)


def give_fact(
    session: Session, project_id: uuid.UUID, source_name: str, given_at: datetime
) -> GivenFact:
    """The passage of one source, as the research gives it to the AI."""
    row = session.execute(
        select(KnowledgeChunk, KnowledgeVersion.source_id)
        .join(KnowledgeVersion, KnowledgeVersion.id == KnowledgeChunk.version_id)
        .join(KnowledgeSource, KnowledgeSource.id == KnowledgeVersion.source_id)
        .where(
            KnowledgeSource.name == source_name,
            KnowledgeVersion.status == Status.READY,
            KnowledgeChunk.text.contains(QUOTES[source_name], autoescape=True),
        )
        .order_by(KnowledgeChunk.position)
        .limit(1)
    ).one_or_none()
    if row is None:
        raise DemoRefusedError(
            f'"{source_name}" is not in the knowledge base. Index it in the app, then try again.'
        )
    chunk, source_id = row
    passage = ReplyPassage(
        id=uuid.uuid4(),
        project_id=project_id,
        source_id=source_id,
        chunk_id=chunk.id,
        heading=chunk.heading,
        page=chunk.page,
        text=chunk.text,
        given_at=given_at,
    )
    session.add(passage)
    session.flush()
    return GivenFact(passage.id, passage.text)


def demo_poster(session: Session, user_id: uuid.UUID) -> Poster:
    return session.scalars(select(Poster).where(Poster.user_id == user_id)).one()


def send_no_emails(session: Session) -> None:
    """Call before the commit that saves new notifications."""
    session.execute(update(Notification).values(email_due_at=None))
