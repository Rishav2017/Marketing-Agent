"""The Reply Studio: research, drafts and their versions for one thread.

Work with the AI runs as jobs that `/job-runs/{id}` can follow. Every change names the version
it was based on (`based_on`) and gets 409 `draft_changed` if somebody saved a newer one.
"""

import uuid
from collections.abc import Sequence
from datetime import datetime
from typing import Annotated, Any, Self

from fastapi import Query, Request
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from reach_copilot.errors import ApiError
from reach_copilot.jobs.models import UNFINISHED, JobRun
from reach_copilot.jobs.router import JobRunView, load_run
from reach_copilot.models import Poster, User
from reach_copilot.organizations.access import Access, allow, organization_router, paid_limit
from reach_copilot.organizations.permissions import Permission
from reach_copilot.policies import AiContent, Outcome, ReplyMode, Strictness
from reach_copilot.posters.service import PostingIdentity, usable_identities
from reach_copilot.profile.text import paragraphs
from reach_copilot.replies.approval_models import EndReason
from reach_copilot.replies.approvals import (
    current_request,
    end_request,
    refuse_if_being_posted,
)
from reach_copilot.replies.checks import (
    MAX_CHARACTERS,
    ReplyCheck,
    check_reply,
    find_experience_slots,
)
from reach_copilot.replies.jobs import check_revision, prepare_reply, rewrite_draft
from reach_copilot.replies.models import (
    Change,
    DraftKind,
    ReplyDraft,
    ReplyProject,
    ReplyRevision,
)
from reach_copilot.replies.research import Findings
from reach_copilot.replies.service import (
    Desk,
    MentionDecision,
    MissingItem,
    NewText,
    add_revision,
    basis_of,
    drafts_of,
    find_draft,
    find_findings,
    find_project,
    get_or_add_project,
    newest_revision,
    newest_verification,
    passages_of,
    product_mention,
    read_desk,
    sources_still_in,
    what_is_missing,
)
from reach_copilot.replies.verification import Verification
from reach_copilot.replies.writing import Problem, Rewrite, Source, Tone
from reach_copilot.threads.service import find_thread, lock_thread
from reach_copilot.threads.text_intake import ThreadText
from reach_copilot.usage.limits import check_limit
from reach_copilot.usage.meters import Meter

router = organization_router("/threads/{thread_id}/reply", tags=["replies"])

CanView = Annotated[Access, allow(Permission.VIEW_WORK)]
CanEdit = Annotated[Access, allow(Permission.EDIT_DRAFTS)]
PREPARE_LIMIT = paid_limit("reply_prepare", 30, Permission.EDIT_DRAFTS)
REWRITE_LIMIT = paid_limit("reply_rewrite", 100, Permission.EDIT_DRAFTS)
# Shared by everything that saves a person's text, because each version is verified.
VERIFY_LIMIT = paid_limit("reply_verify", 200, Permission.EDIT_DRAFTS)

MAX_EXPERIENCE = 1_500

ReplyText = Annotated[str, AfterValidator(paragraphs(MAX_CHARACTERS))]
ExperienceText = Annotated[str, AfterValidator(paragraphs(MAX_EXPERIENCE))]
Version = Annotated[int, Field(strict=True, ge=1)]


class _Body(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ReplySettings(_Body):
    """Only the fields that are sent change."""

    # Who will post the reply: one of `posters`. Null for nobody yet.
    poster_id: uuid.UUID | None = None
    # A person's word that this thread is the community's promotional thread.
    in_promotional_thread: bool = False


class OwnText(_Body):
    text: ReplyText = Field(repr=False)


class EditedText(OwnText):
    based_on: Version


class Experience(_Body):
    # Goes into the reply word for word. No AI rewrites it, now or later.
    text: ExperienceText = Field(repr=False)
    based_on: Version


class RewriteRequest(_Body):
    action: Rewrite
    tone: Tone | None = None
    based_on: Version

    @model_validator(mode="after")
    def require_tone_only_for_its_action(self) -> Self:
        if (self.action is Rewrite.CHANGE_TONE) != (self.tone is not None):
            raise ValueError("Give a tone exactly when changing the tone.")
        return self


class PolicyView(BaseModel):
    mode: ReplyMode
    reason: str
    # Empty while no policy is confirmed.
    outcome: Outcome | None
    strictness: Strictness | None
    ai_content: AiContent | None
    last_reviewed_at: datetime | None
    may_mention_product: bool
    links_allowed: bool
    always_disclose: bool
    promotional_thread: str | None
    # What the community asks for in words, such as "only if asked". No check judges these, so
    # show them to the person.
    conditions: list[str]


class PosterChoice(BaseModel):
    id: uuid.UUID
    name: str
    reddit_username: str
    disclosure: str


class LimitsView(BaseModel):
    min_words: int
    max_words: int
    max_product_mentions: int


class PassageView(BaseModel):
    id: uuid.UUID
    source_id: uuid.UUID
    source_name: str
    url: str | None
    heading: str | None
    page: int | None
    text: str
    # False if the source changed since. It then no longer supports anything.
    is_current: bool


class VerificationView(BaseModel):
    result: Verification
    # False if the policy, poster, thread, names or facts changed since. Then verify again.
    is_current: bool
    checked_at: datetime


class RevisionView(BaseModel):
    id: uuid.UUID
    number: int
    change: Change
    # Null once the thread's text, which it repeated, was deleted.
    text: str | None
    sources: list[Source]
    # What our rules still found wrong when the AI wrote it, after one attempt to correct it.
    problems: list[Problem]
    # The person who wrote it or asked the AI for it. Null after their account was deleted.
    created_by_email: str | None
    # The AI model that wrote it. Null for a person's text.
    model: str | None
    prompt_version: int | None
    created_at: datetime


class NewestRevisionView(RevisionView):
    # Our own rules, under the policy and poster of this moment.
    check: ReplyCheck | None
    verification: VerificationView | None


class DraftView(BaseModel):
    id: uuid.UUID
    kind: DraftKind
    revision: NewestRevisionView
    # The newest job that rewrites or verifies it.
    run_id: uuid.UUID | None


class ReplyView(BaseModel):
    thread_id: uuid.UUID
    # Empty when drafts can be written.
    missing: list[MissingItem]
    policy: PolicyView
    limits: LimitsView
    in_promotional_thread: bool
    poster: PosterChoice | None
    # Everyone who can post right now.
    posters: list[PosterChoice]
    product_mention: MentionDecision
    findings: Findings | None
    # The newest knowledge base passages the AI was given.
    passages: list[PassageView]
    drafts: list[DraftView]
    # The newest job that prepares research and drafts.
    run_id: uuid.UUID | None


class SavedRevision(BaseModel):
    draft_id: uuid.UUID
    revision: NewestRevisionView
    # The job that verifies it.
    run: JobRunView


class RevisionPage(BaseModel):
    items: list[RevisionView]
    total: int
    page: int
    page_size: int


@router.get("")
def read_reply(thread_id: uuid.UUID, access: CanView) -> ReplyView:
    """Everything the Studio shows, also before anything was prepared."""
    find_thread(access.session, thread_id)
    return reply_view(access.session, thread_id)


@router.patch("")
def change_settings(thread_id: uuid.UUID, body: ReplySettings, access: CanEdit) -> ReplyView:
    project = get_or_add_project(access.session, thread_id)
    if "poster_id" in body.model_fields_set:
        if body.poster_id and body.poster_id not in usable_identities(access.session):
            raise ApiError(409, "cannot_post", "Nobody can post with this identity right now.")
        if body.poster_id != project.poster_id:
            reason = EndReason.POSTER_CHANGED
            end_request(access.session, project.id, reason, access.user.id, only_approved=True)
        project.poster_id = body.poster_id
    if "in_promotional_thread" in body.model_fields_set:
        project.in_promotional_thread = body.in_promotional_thread
    access.session.flush()
    view = reply_view(access.session, thread_id)
    access.session.commit()
    return view


@router.post("/prepare", status_code=202, dependencies=[PREPARE_LIMIT])
def prepare(thread_id: uuid.UUID, access: CanEdit, request: Request) -> JobRunView:
    """Research the thread and write two drafts. Again adds new versions to the same drafts.

    While this already runs, the same run is returned.
    """
    session = access.session
    find_thread(session, thread_id)
    known = find_project(session, thread_id)
    if known and (running := running_job(session, known.run_id)):
        return running
    project = get_or_add_project(session, thread_id)
    if project.poster_id is None:
        project.poster_id = likely_poster(access)
        session.flush()
    refuse_if_missing(read_desk(session, project), research_only=True)
    refuse_while_writing(session, project)
    current = current_request(session, project.id)
    # New versions go only to the AI's two drafts.
    if current and session.get_one(ReplyDraft, current.draft_id).kind != DraftKind.OWN:
        refuse_if_being_posted(current)
    check_limit(session, Meter.DRAFTS, 2)  # The research, and both drafts in one answer.
    run = prepare_reply.start(request.app.state.broker, session, access.user.id, str(project.id))
    project.run_id = run.id
    session.commit()
    return load_run(session, run.id)


@router.post("/drafts", status_code=201, dependencies=[VERIFY_LIMIT])
def write_own(
    thread_id: uuid.UUID, body: OwnText, access: CanEdit, request: Request
) -> SavedRevision:
    """Start a third draft with a person's own text, also where AI-written text is banned."""
    session = access.session
    project = get_or_add_project(session, thread_id)
    text = refuse_writing(read_desk(session, project))
    if DraftKind.OWN in drafts_of(session, project.id):
        raise ApiError(409, "already_started", "There already is a draft of your own. Edit it.")
    draft = ReplyDraft(id=uuid.uuid4(), project_id=project.id, kind=DraftKind.OWN)
    session.add(draft)
    session.flush()
    new = NewText(text=body.text, change=Change.WRITTEN, user_id=access.user.id)
    return save_and_verify(access, request, project, draft, new, after=0, text=text)


@router.post("/drafts/{draft_id}/revisions", status_code=201, dependencies=[VERIFY_LIMIT])
def edit_draft(
    thread_id: uuid.UUID,
    draft_id: uuid.UUID,
    body: EditedText,
    access: CanEdit,
    request: Request,
) -> SavedRevision:
    """Save a person's edit as the next version."""
    project, draft, latest, text = lock_draft(access.session, thread_id, draft_id, body.based_on)
    experience = latest.experience if latest.experience and latest.experience in body.text else None
    new = NewText(
        text=body.text,
        change=Change.EDITED,
        user_id=access.user.id,
        sources=sources_still_in(latest, body.text),
        experience=experience,
    )
    return save_and_verify(access, request, project, draft, new, after=latest.number, text=text)


@router.post("/drafts/{draft_id}/experience", status_code=201, dependencies=[VERIFY_LIMIT])
def add_experience(
    thread_id: uuid.UUID,
    draft_id: uuid.UUID,
    body: Experience,
    access: CanEdit,
    request: Request,
) -> SavedRevision:
    """Put a person's experience in the slot, or at the end if there is no slot."""
    project, draft, latest, text = lock_draft(access.session, thread_id, draft_id, body.based_on)
    before = latest.text or ""
    if slots := find_experience_slots(before):
        reply = f"{before[: slots[0].start]}{body.text}{before[slots[0].end :]}"
    elif latest.experience and latest.experience in before:
        reply = before.replace(latest.experience, body.text, 1)
    else:
        reply = f"{before}\n\n{body.text}"
    new = NewText(
        text=reply,
        change=Change.EXPERIENCE_ADDED,
        user_id=access.user.id,
        sources=sources_still_in(latest, reply),
        experience=body.text,
    )
    return save_and_verify(access, request, project, draft, new, after=latest.number, text=text)


@router.post("/drafts/{draft_id}/rewrite", status_code=202, dependencies=[REWRITE_LIMIT])
def rewrite_with_ai(
    thread_id: uuid.UUID,
    draft_id: uuid.UUID,
    body: RewriteRequest,
    access: CanEdit,
    request: Request,
) -> JobRunView:
    """Regenerate, shorten, expand or change the tone. The result is a new version."""
    session = access.session
    project, draft, latest, _ = lock_draft(session, thread_id, draft_id, body.based_on)
    refuse_if_missing(read_desk(session, project))
    if find_findings(session, project.id) is None:
        raise ApiError(409, "no_research", "Prepare the research first.")
    refuse_while_writing(session, project)
    current = current_request(session, project.id)
    if current and current.draft_id == draft.id:
        refuse_if_being_posted(current)
    check_limit(session, Meter.DRAFTS)
    run = rewrite_draft.start(
        request.app.state.broker,
        session,
        access.user.id,
        str(draft.id),
        latest.number,
        body.action.value,
        body.tone.value if body.tone else None,
    )
    draft.run_id = run.id
    session.commit()
    return load_run(session, run.id)


@router.post("/drafts/{draft_id}/verify", status_code=202, dependencies=[VERIFY_LIMIT])
def verify_again(
    thread_id: uuid.UUID, draft_id: uuid.UUID, access: CanEdit, request: Request
) -> JobRunView:
    """For a check that did not finish, or after the policy, poster or knowledge changed."""
    session = access.session
    draft = find_draft(session, thread_id, draft_id)
    project = session.get_one(ReplyProject, draft.project_id)
    if read_desk(session, project).text is None or newest_revision(session, draft).text is None:
        raise ApiError(409, "missing_thread_text", "The thread's text is needed for this check.")
    return start_check(access, request, draft, newest_revision(session, draft))


@router.get("/drafts/{draft_id}/revisions")
def list_revisions(
    thread_id: uuid.UUID,
    draft_id: uuid.UUID,
    access: CanView,
    page: Annotated[int, Query(ge=1, le=10_000)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
) -> RevisionPage:
    """Every version, newest first."""
    session = access.session
    draft = find_draft(session, thread_id, draft_id)
    of_draft = ReplyRevision.draft_id == draft.id
    rows = session.scalars(
        select(ReplyRevision)
        .where(of_draft)
        .order_by(ReplyRevision.number.desc())
        .limit(page_size)
        .offset((page - 1) * page_size)
    ).all()
    emails = emails_of(session, rows)
    return RevisionPage(
        items=[RevisionView(**revision_fields(row, emails)) for row in rows],
        total=session.scalar(select(func.count(ReplyRevision.id)).where(of_draft)) or 0,
        page=page,
        page_size=page_size,
    )


# Conditions


def refuse_if_missing(desk: Desk, *, research_only: bool = False) -> None:
    for item in what_is_missing(desk):
        if item.stops_research or not research_only:
            raise ApiError(409, f"missing_{item.code}", item.message)


def refuse_writing(desk: Desk) -> ThreadText:
    """A person may write where the AI may not, but not where nobody should reply."""
    for item in what_is_missing(desk):
        if item.stops_writing:
            raise ApiError(409, f"missing_{item.code}", item.message)
    if desk.text is None:
        raise ValueError("what_is_missing reports missing text")
    return desk.text


def running_job(session: Session, run_id: uuid.UUID | None) -> JobRunView | None:
    if run_id is None:
        return None
    run = session.get(JobRun, run_id, populate_existing=True)
    if run is None or run.status not in UNFINISHED:
        return None
    view = load_run(session, run_id)  # closes a lost run
    return view if view.finished_at is None else None


def refuse_while_writing(session: Session, project: ReplyProject) -> None:
    """One AI job at a time writes for a thread. The jobs check again before they save."""
    run_ids = [project.run_id, *(draft.run_id for draft in drafts_of(session, project.id).values())]
    writing = session.scalar(
        select(JobRun.id).where(
            JobRun.id.in_([run_id for run_id in run_ids if run_id]),
            JobRun.kind.in_([prepare_reply.name, rewrite_draft.name]),
            JobRun.status.in_(UNFINISHED),
            JobRun.deadline_at > func.clock_timestamp(),
        )
    )
    if writing:
        raise ApiError(409, "already_writing", "The AI is still writing for this thread.")


def lock_draft(
    session: Session, thread_id: uuid.UUID, draft_id: uuid.UUID, based_on: int
) -> tuple[ReplyProject, ReplyDraft, ReplyRevision, ThreadText]:
    """Changes to one thread's drafts take turns until they commit."""
    lock_thread(session, thread_id)
    draft = find_draft(session, thread_id, draft_id)
    project = session.get_one(ReplyProject, draft.project_id)
    text = refuse_writing(read_desk(session, project))
    latest = newest_revision(session, draft)
    if latest.number != based_on:
        raise ApiError(
            409, "draft_changed", "Someone saved a newer version. Load it and try again."
        )
    if latest.text is None:
        raise ApiError(409, "text_deleted", "This draft was deleted with the thread's text.")
    return project, draft, latest, text


def likely_poster(access: Access) -> uuid.UUID | None:
    """The signed-in person, or the only one who can post."""
    identities = usable_identities(access.session)
    own = access.session.scalar(select(Poster.id).where(Poster.user_id == access.user.id))
    if own in identities:
        return own
    return next(iter(identities)) if len(identities) == 1 else None


# Saving


def save_and_verify(
    access: Access,
    request: Request,
    project: ReplyProject,
    draft: ReplyDraft,
    new: NewText,
    *,
    after: int,
    text: ThreadText,
) -> SavedRevision:
    session = access.session
    revision = add_revision(session, draft, new, after=after, text=text)
    run = start_check(access, request, draft, revision)
    desk = read_desk(session, project)
    return SavedRevision(
        draft_id=draft.id, revision=newest_revision_view(session, revision, desk), run=run
    )


def start_check(
    access: Access, request: Request, draft: ReplyDraft, revision: ReplyRevision
) -> JobRunView:
    session = access.session
    run = check_revision.start(request.app.state.broker, session, access.user.id, str(revision.id))
    draft.run_id = run.id
    session.commit()
    return load_run(session, run.id)


# Showing


def reply_view(session: Session, thread_id: uuid.UUID) -> ReplyView:
    # Before the first change there is no row yet. This one is never saved.
    project = find_project(session, thread_id)
    is_new = project is None
    if project is None:
        project = ReplyProject(id=uuid.uuid4(), thread_id=thread_id, in_promotional_thread=False)
    desk = read_desk(session, project)
    findings = None if is_new else find_findings(session, project.id)
    policy = desk.policy.policy if desk.policy else None
    return ReplyView(
        thread_id=thread_id,
        missing=what_is_missing(desk),
        policy=PolicyView(
            mode=desk.terms.mode,
            reason=desk.terms.reason,
            outcome=policy.outcome.value if policy else None,
            strictness=policy.strictness.value if policy else None,
            ai_content=policy.ai_content.value if policy else None,
            last_reviewed_at=desk.policy.last_reviewed_at if desk.policy else None,
            may_mention_product=desk.terms.may_mention_product,
            links_allowed=desk.terms.links_allowed,
            always_disclose=desk.terms.always_disclose,
            promotional_thread=desk.terms.promotional_thread,
            conditions=desk.conditions,
        ),
        limits=LimitsView(
            min_words=desk.context.limits.min_words,
            max_words=desk.context.limits.max_words,
            max_product_mentions=desk.context.limits.max_product_mentions,
        ),
        in_promotional_thread=project.in_promotional_thread,
        poster=poster_choice(desk.identity) if desk.identity else None,
        posters=[poster_choice(one) for one in usable_identities(session).values()],
        product_mention=product_mention(desk, findings),
        findings=findings,
        passages=[
            PassageView(
                id=passage.id,
                source_id=source.id,
                source_name=source.name,
                url=source.url,
                heading=passage.heading,
                page=passage.page,
                text=passage.text,
                is_current=is_current,
            )
            for passage, source, is_current in passages_of(session, project.id)
        ],
        drafts=[
            DraftView(
                id=draft.id,
                kind=kind,
                revision=newest_revision_view(session, newest_revision(session, draft), desk),
                run_id=draft.run_id,
            )
            for kind, draft in drafts_of(session, project.id).items()
        ],
        run_id=project.run_id,
    )


def poster_choice(identity: PostingIdentity) -> PosterChoice:
    return PosterChoice(
        id=identity.poster_id,
        name=identity.name,
        reddit_username=identity.reddit_username,
        disclosure=identity.disclosure,
    )


def newest_revision_view(
    session: Session, revision: ReplyRevision, desk: Desk
) -> NewestRevisionView:
    saved = newest_verification(session, revision, basis_of(desk))
    return NewestRevisionView(
        **revision_fields(revision, emails_of(session, [revision])),
        check=None if revision.text is None else check_reply(revision.text, desk.context),
        verification=VerificationView(
            result=saved.verification, is_current=saved.is_current, checked_at=saved.checked_at
        )
        if saved
        else None,
    )


def emails_of(session: Session, revisions: Sequence[ReplyRevision]) -> dict[uuid.UUID, str]:
    ids = {row.created_by_user_id for row in revisions if row.created_by_user_id}
    # The login library's types do not know that these are columns.
    query = select(User.id, User.email).where(User.id.in_(ids))  # type: ignore
    people = session.execute(query)
    return {user_id: email for user_id, email in people}


def revision_fields(row: ReplyRevision, emails: dict[uuid.UUID, str]) -> dict[str, Any]:
    author = row.created_by_user_id
    return {
        "id": row.id,
        "number": row.number,
        "change": row.change,
        "text": row.text,
        "sources": row.sources,
        "problems": row.problems,
        "created_by_email": emails.get(author) if author else None,
        "model": row.model,
        "prompt_version": row.prompt_version,
        "created_at": row.created_at,
    }
