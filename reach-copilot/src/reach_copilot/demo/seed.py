"""Adds each part of the demo data that is still missing.

A part is one file with an `add(demo)` that uses the area's own services. If those commit
early, what is committed must be usable, because the part does not run again.
To add one, write the file and list it in PARTS.
"""

from collections.abc import Callable
from datetime import UTC, datetime

from sqlalchemy import Engine, select

from reach_copilot.db import database_url
from reach_copilot.demo import (
    knowledge,
    notifications,
    policies,
    posters,
    profile,
    published,
    replies,
    results,
    scores,
    threads,
    visibility,
)
from reach_copilot.demo.base import ORGANIZATION_ID, Demo, DemoRefusedError, Part
from reach_copilot.demo.team import add_team
from reach_copilot.errors import ApiError
from reach_copilot.knowledge.models import KnowledgeSource
from reach_copilot.models import Poster
from reach_copilot.notifications.models import Notification
from reach_copilot.policies.models import SavedProposal
from reach_copilot.profile.models import Product
from reach_copilot.replies.models import ReplyProject
from reach_copilot.replies.published_models import PublishedReply
from reach_copilot.results.models import ReplyResult
from reach_copilot.scoring.models import ThreadScore
from reach_copilot.settings import LOCAL_HOSTS, Settings
from reach_copilot.tenancy import organization_session
from reach_copilot.threads.models import Thread
from reach_copilot.visibility.models import VisibilityRun

# In this order: later parts use what earlier ones added.
PARTS = (
    Part(Product, profile.add),
    Part(Poster, posters.add),
    Part(KnowledgeSource, knowledge.add),
    Part(SavedProposal, policies.add),
    Part(Thread, threads.add),
    Part(ThreadScore, scores.add),
    Part(VisibilityRun, visibility.add),
    Part(Notification, notifications.add),
    # These two tell people things, so they come after the notifications. They also start
    # reply projects, so the one that is known by them comes first.
    Part(ReplyProject, replies.add),
    Part(PublishedReply, published.add),
    Part(ReplyResult, results.add),
)


def add_demo(
    engine: Engine,
    settings: Settings,
    password: str | None = None,
    *,
    show: Callable[[str | None], None] = lambda password: None,
) -> None:
    """Add what is missing. `show` gets the new password, or None if it did not change."""
    refuse_unsafe_place(settings)
    show(add_team(engine, password))
    now = datetime.now(UTC)
    for part in PARTS:
        with organization_session(engine, ORGANIZATION_ID) as session:
            if session.scalars(select(part.table).limit(1)).first() is not None:
                continue
            try:
                part.add(Demo(session, now))
            except ApiError as error:
                # For example because someone took a demo person out of the team.
                raise DemoRefusedError(f"{part.table.__tablename__}: {error.message}") from error
            session.commit()


def refuse_unsafe_place(settings: Settings) -> None:
    if settings.environment == "production":
        raise DemoRefusedError("demo data is never added in production.")
    # REACH_ENVIRONMENT is easy to forget, so a production database is recognized this way too.
    url = database_url(settings)
    if url.host not in LOCAL_HOSTS or {"host", "hostaddr"} & url.query.keys():
        raise DemoRefusedError("demo data is only added to a database on this machine.")
