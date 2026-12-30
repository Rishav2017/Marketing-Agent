"""Reading a website into a suggested profile, in the background.

The person's 120 seconds start with their click, so time spent waiting in the queue counts.
The job normally stops itself well before that. If a worker dies, the row still says
"running", and everything here treats it as failed once the time is up.
"""

import time
import uuid
from datetime import UTC, datetime, timedelta

import structlog
from dramatiq import Broker
from dramatiq.middleware import TimeLimitExceeded
from pydantic import BaseModel
from redis.exceptions import RedisError
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from reach_copilot.errors import ApiError
from reach_copilot.jobs.job import JobContext, organization_job, system_job
from reach_copilot.notifications.outages import tell_if_down
from reach_copilot.profile.extraction import SuggestedProfile, extract_profile
from reach_copilot.profile.models import ProfileSuggestion, SuggestionStatus
from reach_copilot.profile.service import lock_profile
from reach_copilot.providers.build import build_llm
from reach_copilot.providers.calls import ProviderError
from reach_copilot.providers.llm import LLM
from reach_copilot.providers.services import Service
from reach_copilot.settings import Settings
from reach_copilot.tenancy import all_organizations_session
from reach_copilot.usage.limits import check_limit
from reach_copilot.usage.metered import metered_llm
from reach_copilot.usage.meters import Meter
from reach_copilot.website import Limits, Network, Reason, read_website
from reach_copilot.website.reader import start_urls
from reach_copilot.website.results import MESSAGES, FetchError

log = structlog.get_logger(__name__)

TIME_ALLOWED = timedelta(seconds=120)
# Kept free for checking and saving the result.
RESERVE_SECONDS = 10.0
WEBSITE_SECONDS = 45.0
# With less than this left, asking the AI would only waste money.
MIN_AI_SECONDS = 10.0
KEEP_FOR = timedelta(days=30)

TOO_SLOW = "took_too_long"
AI_FAILED = "ai_failed"
NOTHING_FOUND = "nothing_found"
UNEXPECTED = "unexpected"

ERROR_MESSAGES: dict[str, str] = {reason.value: text for reason, text in MESSAGES.items()} | {
    TOO_SLOW: "Reading the website took too long.",
    AI_FAILED: "The website was read, but the AI could not prepare a profile from it.",
    NOTHING_FOUND: "The website was read, but no company details were found on it.",
    UNEXPECTED: "Something went wrong on our side.",
}


class SuggestionResult(BaseModel):
    profile: SuggestedProfile
    pages_read: list[str]
    # True when time ran out before every page was read, so facts may be missing.
    incomplete: bool


class SuggestionFailed(Exception):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def get_suggestion(session: Session) -> ProfileSuggestion | None:
    return session.scalar(select(ProfileSuggestion))


def out_of_time(suggestion: ProfileSuggestion) -> bool:
    return datetime.now(UTC) - suggestion.created_at >= TIME_ALLOWED


def is_running(suggestion: ProfileSuggestion) -> bool:
    return suggestion.status == SuggestionStatus.RUNNING and not out_of_time(suggestion)


def start_suggestion(
    session: Session, broker: Broker, organization_id: uuid.UUID, website_url: str
) -> ProfileSuggestion:
    """Replace the organization's suggestion and send the job. Commits.

    A second click while a job runs for the same address returns the running one.
    """
    website_url = website_url.strip()
    try:
        start_urls(website_url)
    except FetchError as error:
        raise ApiError(422, error.reason, error.message) from error

    lock_profile(session)
    current = get_suggestion(session)
    if current and is_running(current):
        if current.website_url == website_url:
            return current
        raise ApiError(
            409, "suggestion_running", "Another website is being read. Wait, or discard it first."
        )
    check_limit(session, Meter.AI_ANALYSES)
    if current:
        session.delete(current)
        session.flush()
    # Our clock, as in out_of_time(): the database's can differ, for example after a sleep.
    suggestion = ProfileSuggestion(website_url=website_url, created_at=datetime.now(UTC))
    session.add(suggestion)
    session.commit()
    try:
        suggest_profile.send(broker, organization_id, str(suggestion.id))
    except RedisError as error:
        discard_suggestion(session)
        session.commit()
        raise ApiError(503, "redis_unavailable", "Redis unavailable") from error
    return suggestion


def discard_suggestion(session: Session) -> None:
    """A job still running for it finds its row gone and saves nothing. The caller commits."""
    lock_profile(session)
    if suggestion := get_suggestion(session):
        session.delete(suggestion)
        session.flush()


# No retries: they would outlast the 120 seconds. The person can start again.
@organization_job(max_retries=0, time_limit_seconds=110)
def suggest_profile(session: Session, suggestion_id: str) -> None:
    started = time.monotonic()
    key = uuid.UUID(suggestion_id)
    suggestion = session.scalar(
        select(ProfileSuggestion).where(
            ProfileSuggestion.id == key, ProfileSuggestion.status == SuggestionStatus.RUNNING
        )
    )
    if suggestion is None:
        return
    age = datetime.now(UTC) - suggestion.created_at
    deadline = started + (TIME_ALLOWED - age).total_seconds() - RESERVE_SECONDS
    website_url = suggestion.website_url
    session.commit()  # do not hold a database connection during the slow work

    llm = metered_llm(session, build_llm(Settings()))
    outcome: SuggestionResult | str
    try:
        outcome = read_and_extract(website_url, deadline, llm)
    except SuggestionFailed as failure:
        outcome = failure.code
        if isinstance(failure.__cause__, ProviderError):
            tell_if_down(session, Service.AI, failure.__cause__)
            session.commit()
    except TimeLimitExceeded:
        outcome = TOO_SLOW
    except Exception:
        save_outcome(session, key, UNEXPECTED)
        raise
    save_outcome(session, key, outcome)
    log.info(
        "profile_suggestion_finished",
        error_code=outcome if isinstance(outcome, str) else None,
        seconds=round(time.monotonic() - started, 1),
    )


def read_and_extract(website_url: str, deadline: float, llm: LLM) -> SuggestionResult:
    """`deadline` is on the monotonic clock. Raises SuggestionFailed with a safe code."""
    for_website = min(WEBSITE_SECONDS, deadline - time.monotonic() - MIN_AI_SECONDS)
    if for_website <= 0:
        raise SuggestionFailed(TOO_SLOW)
    website = read_website(website_url, limits=Limits(total_timeout=for_website), network=Network())
    if not website.pages:
        # The first problem is about the address the person typed.
        raise SuggestionFailed(website.problems[0].reason)

    for_ai = deadline - time.monotonic()
    if for_ai < MIN_AI_SECONDS:
        raise SuggestionFailed(TOO_SLOW)
    try:
        profile = extract_profile(llm, website.pages, total_timeout=for_ai)
    except ProviderError as error:
        log.warning("profile_extraction_failed", reason=str(error))
        raise SuggestionFailed(AI_FAILED) from error
    if profile == SuggestedProfile():
        raise SuggestionFailed(NOTHING_FOUND)
    return SuggestionResult(
        profile=profile,
        pages_read=[page.url for page in website.pages],
        incomplete=any(problem.reason is Reason.OUT_OF_TIME for problem in website.problems),
    )


def save_outcome(
    session: Session, suggestion_id: uuid.UUID, outcome: SuggestionResult | str
) -> None:
    """Commits. Does nothing if the suggestion was discarded or replaced meanwhile."""
    suggestion = session.scalar(
        select(ProfileSuggestion).where(ProfileSuggestion.id == suggestion_id).with_for_update()
    )
    if suggestion is None or suggestion.status != SuggestionStatus.RUNNING:
        return
    if out_of_time(suggestion):
        outcome = TOO_SLOW  # what the person was already told
    if isinstance(outcome, str):
        suggestion.status = SuggestionStatus.FAILED
        suggestion.error_code = outcome
    else:
        suggestion.status = SuggestionStatus.READY
        suggestion.result = outcome.model_dump(mode="json")
    session.commit()


@system_job()
def delete_old_suggestions(context: JobContext, _period: str) -> None:
    """Runs daily, for suggestions nobody confirmed or discarded."""
    with all_organizations_session(context.engine) as session:
        session.execute(
            delete(ProfileSuggestion).where(
                ProfileSuggestion.updated_at < datetime.now(UTC) - KEEP_FOR
            )
        )
        session.commit()
