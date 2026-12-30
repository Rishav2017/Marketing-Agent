"""Everything about one thread's reply that needs the database. The caller commits.

AI work always takes the same steps: read a `Desk`, commit so that no connection is held, wait
for the AI, then save after `require_same_text` has checked that the thread's text is still there.
"""

import enum
import hashlib
import json
import uuid
from collections.abc import Sequence
from dataclasses import dataclass, field, replace
from datetime import datetime

from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from reach_copilot.errors import ApiError
from reach_copilot.jobs.runs import RunFailed
from reach_copilot.knowledge.models import (
    KnowledgeChunk,
    KnowledgeSource,
    KnowledgeVersion,
)
from reach_copilot.knowledge.models import Status as IndexStatus
from reach_copilot.notifications.outages import tell_service_is_down
from reach_copilot.platforms import get_adapter
from reach_copilot.platforms.base import Platform
from reach_copilot.policies import ConfirmedPolicy, ReplyMode, ReplyTerms
from reach_copilot.policies.service import thread_policy
from reach_copilot.posters.service import PostingIdentity, employer_name, usable_identities
from reach_copilot.profile.facts import ProductFacts
from reach_copilot.profile.service import get_product
from reach_copilot.providers.llm import LLM, TokenUsage
from reach_copilot.providers.services import Service
from reach_copilot.replies.approval_models import EndReason
from reach_copilot.replies.approvals import end_request, past_replies
from reach_copilot.replies.checks import ReplyContext
from reach_copilot.replies.judge import ThreadContent
from reach_copilot.replies.models import (
    Change,
    DraftKind,
    ReplyDraft,
    ReplyPassage,
    ReplyProject,
    ReplyRevision,
    ReplyVerification,
    ThreadResearch,
)
from reach_copilot.replies.research import Findings, GivenFact
from reach_copilot.replies.style_examples import examples_for
from reach_copilot.replies.verification import (
    NOT_CHECKED,
    Verification,
    VerificationInput,
    policy_allowance,
    verify_reply,
)
from reach_copilot.replies.writing import Assignment, Problem, Source, repeats
from reach_copilot.threads.service import find_thread, lock_thread
from reach_copilot.threads.text_intake import ThreadText, thread_text

# The newest passages of a thread's project count as its facts. One search adds at most 8.
MAX_FACTS = 24
VERIFICATION_SECONDS = 60


class Missing(enum.StrEnum):
    """Why something cannot be done yet."""

    THREAD_TEXT = "thread_text"
    COMMUNITY = "community"
    POLICY = "policy"
    # Drafts only. The research is still made.
    SKIP = "skip"
    HUMAN_WRITTEN_ONLY = "human_written_only"
    POSTER = "poster"


class MissingItem(BaseModel):
    code: Missing
    message: str
    # True if even the research has to wait for it.
    stops_research: bool
    # True if a person may not write a reply here either.
    stops_writing: bool


class MentionDecision(BaseModel):
    """Whether the AI may name the product in a draft, and why."""

    allowed: bool
    reason: str


@dataclass(frozen=True)
class Desk:
    """Everything a reply depends on, read at one moment. It outlives its session."""

    project_id: uuid.UUID
    thread_id: uuid.UUID
    platform: Platform
    title: str = field(repr=False)
    community: str | None
    text: ThreadText | None
    policy: ConfirmedPolicy | None
    in_promotional_thread: bool
    terms: ReplyTerms
    identity: PostingIdentity | None
    product: str | None
    # With what the policy allows a person to write.
    context: ReplyContext
    # Passages that are still in the knowledge base as they were given.
    facts: tuple[GivenFact, ...] = field(repr=False)

    @property
    def conditions(self) -> list[str]:
        """What the community asks of replies, in words. No code can judge these."""
        return policy_conditions(self.policy) if self.policy else []


def policy_conditions(confirmed: ConfirmedPolicy) -> list[str]:
    policy = confirmed.policy
    statements = [
        *policy.mention_conditions,
        *policy.self_promotion_limits,
        *policy.disclosure_details,
        *policy.link_conditions,
    ]
    return list(dict.fromkeys(statement.text for statement in statements))


def find_project(session: Session, thread_id: uuid.UUID) -> ReplyProject | None:
    return session.scalar(select(ReplyProject).where(ReplyProject.thread_id == thread_id))


def get_or_add_project(session: Session, thread_id: uuid.UUID) -> ReplyProject:
    """Requests for one thread take turns until they commit."""
    lock_thread(session, thread_id)
    project = find_project(session, thread_id)
    if project is None:
        project = ReplyProject(thread_id=thread_id, in_promotional_thread=False)
        session.add(project)
        session.flush()
    return project


def read_desk(session: Session, project: ReplyProject) -> Desk:
    thread = find_thread(session, project.thread_id)
    adapter = get_adapter(thread.platform)
    policy = thread_policy(session, thread)
    terms = adapter.reply_terms(policy, in_promotional_thread=project.in_promotional_thread)
    identities = usable_identities(session)
    identity = identities.get(project.poster_id) if project.poster_id else None
    saved = get_product(session)
    name = ProductFacts.model_validate(saved.facts).product_name if saved else None
    return Desk(
        project_id=project.id,
        thread_id=thread.id,
        platform=Platform(thread.platform),
        title=thread.title or "",
        community=thread.community,
        text=thread_text(session, thread.id),
        policy=policy,
        in_promotional_thread=project.in_promotional_thread,
        terms=terms,
        identity=identity,
        product=name.text if name else None,
        context=ReplyContext(
            limits=adapter.draft_limits,
            policy=policy_allowance(terms),
            product_names=[name.text] if name else [],
            product_aliases=[],
            company_name=employer_name(session),
            disclosure=identity.disclosure if identity else None,
        ),
        facts=tuple(
            GivenFact(passage.id, passage.text)
            for passage, _, is_current in passages_of(session, project.id)
            if is_current
        ),
    )


def what_is_missing(desk: Desk) -> list[MissingItem]:
    items = []

    def add(code: Missing, message: str, *, research: bool = False, writing: bool = False) -> None:
        items.append(
            MissingItem(code=code, message=message, stops_research=research, stops_writing=writing)
        )

    if desk.text is None:
        message = "Add the text of the post first. The title alone does not say enough."
        add(Missing.THREAD_TEXT, message, research=True, writing=True)
    if desk.community is None and desk.terms.mode is ReplyMode.NOT_CONFIRMED:
        message = "We do not know which community this thread is in, so no policy applies yet."
        add(Missing.COMMUNITY, message, research=True, writing=True)
    elif desk.terms.mode is ReplyMode.NOT_CONFIRMED:
        add(Missing.POLICY, desk.terms.reason, research=True, writing=True)
    elif desk.terms.mode is ReplyMode.SKIP:
        add(Missing.SKIP, desk.terms.reason, writing=True)
    elif desk.terms.mode is ReplyMode.HUMAN_WRITTEN_ONLY:
        add(Missing.HUMAN_WRITTEN_ONLY, desk.terms.reason)
    elif desk.terms.always_disclose and desk.identity is None:
        message = (
            "Replies here must always say who you work for. Choose who will post, so that their "
            "disclosure statement can be used."
        )
        add(Missing.POSTER, message)
    return items


def product_mention(desk: Desk, findings: Findings | None) -> MentionDecision:
    """Every condition must hold. The reasons go from the strictest to the mildest."""

    def no(reason: str) -> MentionDecision:
        return MentionDecision(allowed=False, reason=reason)

    if not desk.terms.may_mention_product:
        if desk.terms.mention_needs_promotional_thread:
            thread = desk.terms.promotional_thread
            return no(f'This community allows it only in its promotional thread: "{thread}".')
        return no("This community's policy does not allow it.")
    if desk.product is None:
        return no("Your profile does not name a product yet.")
    if desk.identity is None:
        return no("Nobody is chosen to post, so there is no disclosure statement to go with it.")
    if findings is None:
        return no("The research is not done yet.")
    given = {fact.passage_id for fact in desk.facts}
    if not any(fact.passage_id in given for fact in findings.relevant_facts):
        return no("Your knowledge base has no fact that helps to answer this question.")
    if not findings.product_fits:
        return no(f"It does not fit the question. {findings.product_fit_reason}")
    return MentionDecision(allowed=True, reason=findings.product_fit_reason)


def assignment_for(session: Session, desk: Desk, findings: Findings) -> Assignment:
    """A draft that repeats an example or another past reply goes back to the AI."""
    if desk.text is None:
        raise ValueError("Drafts need the thread's text")
    return Assignment(
        title=desk.title,
        text=desk.text,
        findings=findings,
        facts=desk.facts,
        conditions=desk.conditions,
        context=replace(desk.context, past_replies=past_replies(session, desk.project_id)),
        may_mention=product_mention(desk, findings).allowed,
        always_disclose=desk.terms.always_disclose,
        writing_rules=get_adapter(desk.platform).writing_rules,
        style_examples=examples_for(session, desk.thread_id),
    )


# Passages


def passages_of(
    session: Session, project_id: uuid.UUID
) -> list[tuple[ReplyPassage, KnowledgeSource, bool]]:
    """The newest passages, and whether the knowledge base still says exactly this."""
    is_current = (
        select(KnowledgeChunk.id)
        .join(KnowledgeVersion, KnowledgeVersion.id == KnowledgeChunk.version_id)
        .where(
            KnowledgeVersion.source_id == ReplyPassage.source_id,
            KnowledgeVersion.status == IndexStatus.READY,
            KnowledgeChunk.text == ReplyPassage.text,
        )
        .exists()
    )
    rows = session.execute(
        select(ReplyPassage, KnowledgeSource, is_current)
        .join(KnowledgeSource, KnowledgeSource.id == ReplyPassage.source_id)
        .where(ReplyPassage.project_id == project_id)
        .order_by(ReplyPassage.given_at.desc(), ReplyPassage.id)
        .limit(MAX_FACTS)
    )
    return [(passage, source, current) for passage, source, current in rows]


# Research


def find_research(session: Session, project_id: uuid.UUID) -> ThreadResearch | None:
    return session.scalar(select(ThreadResearch).where(ThreadResearch.project_id == project_id))


def find_findings(session: Session, project_id: uuid.UUID) -> Findings | None:
    research = find_research(session, project_id)
    return Findings.model_validate(research.findings) if research else None


def require_same_text(session: Session, desk: Desk) -> None:
    """Call before saving anything drawn from the thread's text, in the same transaction.

    Deleting and replacing the text also lock the thread, so what is saved here is either
    removed with the text or never saved.
    """
    lock_thread(session, desk.thread_id)
    now = thread_text(session, desk.thread_id)
    if (
        now is None
        or desk.text is None
        or (now.post, now.comments) != (desk.text.post, desk.text.comments)
    ):
        raise RunFailed(
            "thread_text_changed",
            "The thread's text was changed or deleted meanwhile. Start again.",
        )


# Drafts and revisions


@dataclass(frozen=True)
class NewText:
    """What becomes a revision."""

    text: str = field(repr=False)
    change: Change
    user_id: uuid.UUID | None
    sources: Sequence[Source] = ()
    problems: Sequence[Problem] = ()
    experience: str | None = field(default=None, repr=False)
    # Both only for text the AI wrote.
    model: str | None = None
    prompt_version: int | None = None


def drafts_of(session: Session, project_id: uuid.UUID) -> dict[DraftKind, ReplyDraft]:
    rows = session.scalars(select(ReplyDraft).where(ReplyDraft.project_id == project_id))
    drafts = {DraftKind(draft.kind): draft for draft in rows}
    return {kind: drafts[kind] for kind in DraftKind if kind in drafts}


def newest_revisions(
    session: Session, drafts: Sequence[ReplyDraft]
) -> dict[uuid.UUID, ReplyRevision]:
    rows = session.scalars(
        select(ReplyRevision)
        .where(ReplyRevision.draft_id.in_([draft.id for draft in drafts]))
        .distinct(ReplyRevision.draft_id)
        .order_by(ReplyRevision.draft_id, ReplyRevision.number.desc())
    )
    return {revision.draft_id: revision for revision in rows}


def newest_revision(session: Session, draft: ReplyDraft) -> ReplyRevision:
    return newest_revisions(session, [draft])[draft.id]


def newest_numbers(session: Session, project_id: uuid.UUID) -> dict[uuid.UUID, int]:
    rows = session.execute(
        select(ReplyRevision.draft_id, func.max(ReplyRevision.number))
        .join(ReplyDraft, ReplyDraft.id == ReplyRevision.draft_id)
        .where(ReplyDraft.project_id == project_id)
        .group_by(ReplyRevision.draft_id)
    )
    return {draft_id: number for draft_id, number in rows}


def add_revision(
    session: Session, draft: ReplyDraft, new: NewText, *, after: int, text: ThreadText
) -> ReplyRevision:
    """Save the next version. Lock the thread first: it makes changes to its drafts take turns.

    Ends the approval of the version before it.
    """
    end_request(session, draft.project_id, EndReason.EDITED, new.user_id, draft_id=draft.id)
    revision = ReplyRevision(
        id=uuid.uuid4(),
        draft_id=draft.id,
        number=after + 1,
        change=new.change,
        text=new.text,
        repeats_thread=repeats(new.text, text),
        experience=new.experience,
        sources=[source.model_dump(mode="json") for source in new.sources],
        problems=[problem.model_dump(mode="json") for problem in new.problems],
        created_by_user_id=new.user_id,
        model=new.model,
        prompt_version=new.prompt_version,
    )
    session.add(revision)
    session.flush()
    return revision


def sources_still_in(revision: ReplyRevision, text: str) -> list[Source]:
    """After an edit, only sentences that stand there unchanged keep their sources."""
    sources = [Source.model_validate(source) for source in revision.sources]
    return [source for source in sources if source.sentence in text]


def find_draft(session: Session, thread_id: uuid.UUID, draft_id: uuid.UUID) -> ReplyDraft:
    draft = session.scalar(
        select(ReplyDraft)
        .join(ReplyProject, ReplyProject.id == ReplyDraft.project_id)
        .where(ReplyDraft.id == draft_id, ReplyProject.thread_id == thread_id)
    )
    if draft is None:
        raise ApiError(404, "not_found", "This draft was not found.")
    return draft


# Verification


def verify_revision(session: Session, llm: LLM, revision_id: uuid.UUID) -> Verification:
    """The one way a revision is verified. Saves and returns the result.

    Commits before it waits for the AI, and leaves the last commit to the caller. Raises
    RunFailed if the thread's text is gone or changed.
    """
    revision = session.get_one(ReplyRevision, revision_id)
    desk, checked = what_to_verify(session, revision)
    session.commit()  # Hold no database connection while waiting for the AI.

    verification = verify_reply(llm, checked, total_timeout=VERIFICATION_SECONDS)
    if NOT_CHECKED in verification.failed_checks and verification.usage == TokenUsage():
        tell_service_is_down(session, Service.AI)  # It did not use a single token.
        session.commit()
    require_same_text(session, desk)
    save_verification(session, revision_id, desk, verification)
    return verification


def what_to_verify(session: Session, revision: ReplyRevision) -> tuple[Desk, VerificationInput]:
    draft = session.get_one(ReplyDraft, revision.draft_id)
    desk = read_desk(session, session.get_one(ReplyProject, draft.project_id))
    if desk.text is None or revision.text is None:
        raise RunFailed(
            "no_thread_text", "The thread's text was deleted, so nothing can be checked."
        )
    checked = VerificationInput(
        reply=revision.text,
        thread=ThreadContent(
            title=desk.title,
            post=desk.text.post,
            comments=[desk.text.comments] if desk.text.comments else [],
        ),
        facts=[fact.text for fact in desk.facts],
        platform=desk.platform,
        policy=desk.policy,
        in_promotional_thread=desk.in_promotional_thread,
        ai_written=is_ai_written(session, revision),
        context=replace(desk.context, past_replies=past_replies(session, desk.project_id)),
    )
    return desk, checked


def save_verification(
    session: Session, revision_id: uuid.UUID, desk: Desk, verification: Verification
) -> ReplyVerification:
    saved = ReplyVerification(
        revision_id=revision_id,
        outcome=verification.outcome,
        fingerprint=verification.fingerprint,
        basis=basis_of(desk),
        result=verification.model_dump(mode="json"),
    )
    session.add(saved)
    session.flush()
    return saved


def is_ai_written(session: Session, revision: ReplyRevision) -> bool:
    """True if an AI wrote this or any earlier version, even if a person edited it since."""
    by_ai = select(ReplyRevision.id).where(
        ReplyRevision.draft_id == revision.draft_id,
        ReplyRevision.number <= revision.number,
        ReplyRevision.model.is_not(None),
    )
    return session.scalar(by_ai.limit(1)) is not None


def basis_of(desk: Desk) -> str:
    """Changes when anything changes that a verification rests on, apart from the reply."""
    basis = {
        "thread": [desk.title, desk.text.post, desk.text.comments] if desk.text else None,
        "policy": desk.policy.policy.model_dump(mode="json") if desk.policy else None,
        "in_promotional_thread": desk.in_promotional_thread,
        "names": [*desk.context.product_names, desk.context.company_name],
        "disclosure": desk.context.disclosure,
        "facts": sorted(fact.text for fact in desk.facts),
    }
    return hashlib.sha256(json.dumps(basis, sort_keys=True).encode()).hexdigest()


@dataclass(frozen=True)
class SavedVerification:
    verification: Verification
    # False if the policy, poster, thread, names or facts changed since. Then check again.
    is_current: bool
    checked_at: datetime


def newest_verification(
    session: Session, revision: ReplyRevision, basis: str
) -> SavedVerification | None:
    """Approve only if it is current and its `allows_approval_of(revision.text)` holds."""
    row = session.scalar(
        select(ReplyVerification)
        .where(ReplyVerification.revision_id == revision.id)
        .order_by(ReplyVerification.created_at.desc())
        .limit(1)
    )
    if row is None:
        return None
    verification = Verification.model_validate(row.result)
    return SavedVerification(verification, row.basis == basis, row.created_at)
