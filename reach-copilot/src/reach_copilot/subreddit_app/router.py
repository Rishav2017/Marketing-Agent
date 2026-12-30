"""Setting up the own-subreddit app, and writing and approving its answers."""

import uuid
from datetime import UTC, datetime
from typing import Annotated

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from reach_copilot.audit.actions import (
    Action,
    SubredditAnswersExported,
    SubredditAppChanged,
    SubredditFaqChanged,
    Target,
    TargetType,
)
from reach_copilot.audit.record import record
from reach_copilot.errors import ApiError
from reach_copilot.organizations.access import Access, allow, organization_router
from reach_copilot.organizations.permissions import Permission
from reach_copilot.posters.service import employer_name
from reach_copilot.profile.service import lock_profile
from reach_copilot.profile.text import make_key, subreddit_name
from reach_copilot.subreddit_app.answers import (
    answers_file,
    build_answers,
    clean_answer,
    clean_phrasings,
    clean_question,
    hash_answers,
)
from reach_copilot.subreddit_app.models import SubredditApp, SubredditFaq
from reach_copilot.team.members import PageSize, PageStart

# The app refuses more, so that a moderator can read all of them before accepting.
MAX_FAQS = 50
MAX_PHRASINGS = 10

router = organization_router("/subreddit-app", tags=["own-subreddit app"])

CanManage = Annotated[Access, allow(Permission.MANAGE_INTEGRATIONS)]
Question = Annotated[str, AfterValidator(clean_question)]
Version = Annotated[int, Field(strict=True, ge=1)]


class AppSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool
    subreddit: Annotated[str, AfterValidator(subreddit_name)] | None = None
    # The person states that the organization moderates the subreddit. Needed to turn it on.
    we_moderate_it: bool = False

    @model_validator(mode="after")
    def check_ready(self) -> "AppSettings":
        if self.enabled and self.subreddit is None:
            raise ValueError("Enter your subreddit first.")
        if self.enabled and not self.we_moderate_it:
            raise ValueError("Confirm that your organization moderates this subreddit.")
        return self


class AppView(BaseModel):
    enabled: bool
    subreddit: str | None
    # The company that every reply names.
    operator: str
    faqs: int
    approved_faqs: int
    exported_at: datetime | None
    # The app has other answers than the ones approved now, or stays without any.
    changed_since_export: bool


class FaqTexts(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: Question
    phrasings: Annotated[list[Question], Field(max_length=MAX_PHRASINGS)] = []
    answer: Annotated[str, AfterValidator(clean_answer)]


class FaqChanges(FaqTexts):
    # The version the person started from.
    version: Version


class Approval(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # The version the person read.
    version: Version


class FaqView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    question: str
    phrasings: list[str]
    answer: str
    version: int
    approved_at: datetime | None
    updated_at: datetime


class FaqPage(BaseModel):
    items: list[FaqView]
    total: int


class AnswersFile(BaseModel):
    # What the moderator pastes into the app.
    text: str
    faqs: int


@router.get("")
def show_app(access: CanManage) -> AppView:
    return app_view(access.session)


@router.put("")
def change_app(body: AppSettings, access: CanManage) -> AppView:
    """Turning it off here cannot stop an installed app. Only a moderator can, in the app."""
    session = access.session
    lock_profile(session)
    app = find_app(session)
    if app is None:
        app = SubredditApp(enabled=False)
        session.add(app)
    changed = (app.enabled, app.subreddit) != (body.enabled, body.subreddit)
    if app.subreddit != body.subreddit:
        app.confirmed_at = None
    if body.enabled:
        app.confirmed_at = datetime.now(UTC)
    app.enabled = body.enabled
    app.subreddit = body.subreddit
    session.flush()
    if changed:
        record(
            access,
            Action.SUBREDDIT_APP_CHANGED,
            Target(TargetType.SUBREDDIT_APP, app.id),
            SubredditAppChanged(enabled=app.enabled, subreddit=app.subreddit),
        )
    view = app_view(session)
    session.commit()
    return view


@router.get("/faqs")
def list_faqs(access: CanManage, limit: PageSize = 50, offset: PageStart = 0) -> FaqPage:
    """In alphabetical order."""
    rows = access.session.scalars(
        select(SubredditFaq).order_by(SubredditFaq.key).limit(limit).offset(offset)
    )
    return FaqPage(
        items=[FaqView.model_validate(faq) for faq in rows], total=count_faqs(access.session)
    )


@router.post("/faqs", status_code=201)
def add_faq(body: FaqTexts, access: CanManage) -> FaqView:
    """A new answer is not approved: that is a separate step, after reading it."""
    session = access.session
    lock_profile(session)
    if count_faqs(session) >= MAX_FAQS:
        raise ApiError(409, "limit_reached", f"You can have at most {MAX_FAQS} questions")
    check_unique(session, body.question)
    faq = SubredditFaq(
        question=body.question,
        phrasings=clean_phrasings(body.question, body.phrasings),
        answer=body.answer,
        version=1,
    )
    session.add(faq)
    return commit_and_view(session, faq)


@router.put("/faqs/{faq_id}")
def edit_faq(faq_id: uuid.UUID, body: FaqChanges, access: CanManage) -> FaqView:
    """Any change of the words needs a new approval."""
    session = access.session
    faq = lock_faq(session, faq_id, body.version)
    check_unique(session, body.question, besides=faq_id)
    phrasings = clean_phrasings(body.question, body.phrasings)
    if (faq.question, faq.phrasings, faq.answer) != (body.question, phrasings, body.answer):
        faq.question = body.question
        faq.phrasings = phrasings
        faq.answer = body.answer
        faq.version += 1
        faq.approved_at = faq.approved_by = None
    return commit_and_view(session, faq)


@router.post("/faqs/{faq_id}/approve")
def approve_faq(faq_id: uuid.UUID, body: Approval, access: CanManage) -> FaqView:
    faq = lock_faq(access.session, faq_id, body.version)
    if faq.approved_at is None:
        faq.approved_at = datetime.now(UTC)
        faq.approved_by = access.user.id
        record_faq(access, Action.SUBREDDIT_FAQ_APPROVED, faq)
    return commit_and_view(access.session, faq)


@router.delete("/faqs/{faq_id}", status_code=204)
def remove_faq(faq_id: uuid.UUID, access: CanManage) -> None:
    faq = lock_faq(access.session, faq_id)
    record_faq(access, Action.SUBREDDIT_FAQ_REMOVED, faq)
    access.session.delete(faq)
    access.session.commit()


@router.post("/export")
def export_answers(access: CanManage) -> AnswersFile:
    """The approved answers, for a moderator to paste into the app."""
    session = access.session
    lock_profile(session)
    app = find_app(session)
    if app is None or not app.enabled or app.subreddit is None:
        raise ApiError(409, "module_off", "Turn on the subreddit app first")
    faqs = approved_faqs(session)
    if not faqs:
        raise ApiError(409, "nothing_approved", "Approve at least one answer first")
    answers = build_answers(app.subreddit, employer_name(session), faqs)
    app.exported_at = datetime.now(UTC)
    app.exported_hash = hash_answers(answers)
    text = answers_file(answers, app.exported_at)
    record(
        access,
        Action.SUBREDDIT_ANSWERS_EXPORTED,
        Target(TargetType.SUBREDDIT_APP, app.id),
        SubredditAnswersExported(
            subreddit=app.subreddit, faqs={str(faq.id): faq.version for faq in faqs}
        ),
    )
    session.commit()
    return AnswersFile(text=text, faqs=len(faqs))


def find_app(session: Session) -> SubredditApp | None:
    return session.scalar(select(SubredditApp))


def app_view(session: Session) -> AppView:
    app = find_app(session)
    operator = employer_name(session)
    faqs = approved_faqs(session)
    changed = False
    if app and app.exported_hash:
        # Without a subreddit nothing can be exported, which also differs from the last time.
        answers = build_answers(app.subreddit or "", operator, faqs)
        changed = hash_answers(answers) != app.exported_hash
    return AppView(
        enabled=app.enabled if app else False,
        subreddit=app.subreddit if app else None,
        operator=operator,
        faqs=count_faqs(session),
        approved_faqs=len(faqs),
        exported_at=app.exported_at if app else None,
        changed_since_export=changed,
    )


def approved_faqs(session: Session) -> list[SubredditFaq]:
    query = select(SubredditFaq).where(SubredditFaq.approved_at.is_not(None))
    return list(session.scalars(query.order_by(SubredditFaq.key)))


def count_faqs(session: Session) -> int:
    return session.scalar(select(func.count(SubredditFaq.id))) or 0


def lock_faq(session: Session, faq_id: uuid.UUID, version: int | None = None) -> SubredditFaq:
    """Changes take turns, and a change based on an older version is refused."""
    lock_profile(session)
    faq = session.scalar(select(SubredditFaq).where(SubredditFaq.id == faq_id))
    if faq is None:
        raise ApiError(404, "faq_not_found", "This question was not found")
    if version is not None and faq.version != version:
        raise ApiError(
            409, "changed_meanwhile", "Someone changed this answer. Read the new version first"
        )
    return faq


def check_unique(session: Session, question: str, besides: uuid.UUID | None = None) -> None:
    query = select(SubredditFaq.id).where(SubredditFaq.key == make_key(question))
    found = session.scalar(query)
    if found is not None and found != besides:
        raise ApiError(409, "already_exists", "You already have this question")


def record_faq(access: Access, action: Action, faq: SubredditFaq) -> None:
    record(
        access,
        action,
        Target(TargetType.SUBREDDIT_FAQ, faq.id),
        SubredditFaqChanged(version=faq.version),
    )


def commit_and_view(session: Session, faq: SubredditFaq) -> FaqView:
    session.flush()
    session.refresh(faq)
    view = FaqView.model_validate(faq)
    session.commit()
    return view
