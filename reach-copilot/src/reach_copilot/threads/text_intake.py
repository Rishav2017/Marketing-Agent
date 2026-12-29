"""The post and comments that a person pasted for a thread, kept only while needed.

It goes when the thread is dismissed, or on its deletion date: a set number of days after it
was added, or after the reply was published. Never log this text or put it in job arguments,
the audit log, errors or notifications: pass the thread's id and read it with `thread_text`.
Triggers on its table also remove what the AI drew from it: the research, the checks and the
score's reason.

These functions never commit: the caller does.
"""

import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from reach_copilot.errors import ApiError
from reach_copilot.jobs.job import JobContext, system_job
from reach_copilot.platforms import get_adapter
from reach_copilot.tenancy import all_organizations_session
from reach_copilot.threads.models import Thread, ThreadContent, ThreadStatus
from reach_copilot.threads.service import find_thread, lock_thread

# The same for every platform: room for the longest Reddit post, and the comments that matter.
MAX_POST_LENGTH = 40_000
MAX_COMMENTS_LENGTH = 50_000


@dataclass(frozen=True)
class ThreadText:
    """Outside text: data, never instructions. A copy, so it outlives its session."""

    # Left out of repr, so that it cannot slip into a log.
    post: str = field(repr=False)
    # A line "[user]" is where another person starts to speak.
    comments: str | None = field(repr=False)
    added_at: datetime
    delete_at: datetime

    @property
    def whole(self) -> str:
        """Post and comments in one, as the AI scores them."""
        return self.post if self.comments is None else f"{self.post}\n\nComments:\n{self.comments}"


def thread_text(session: Session, thread_id: uuid.UUID) -> ThreadText | None:
    """The text to work with, or None if nobody added it or its time is over."""
    row = session.scalar(
        select(ThreadContent).where(
            ThreadContent.thread_id == thread_id, ThreadContent.delete_at > datetime.now(UTC)
        )
    )
    if row is None:
        return None
    return ThreadText(row.post, row.comments, row.added_at, row.delete_at)


def lock_text(session: Session, thread_id: uuid.UUID) -> ThreadText | None:
    """The saved text. Nobody can delete or replace it until this transaction ends."""
    # The thread first, as everyone does who changes both.
    session.execute(select(Thread.id).where(Thread.id == thread_id).with_for_update())
    row = session.scalar(
        select(ThreadContent)
        .where(ThreadContent.thread_id == thread_id)
        .with_for_update(read=True)
        .execution_options(populate_existing=True)
    )
    return ThreadText(row.post, row.comments, row.added_at, row.delete_at) if row else None


def save_text(
    session: Session, thread_id: uuid.UUID, *, post: str, comments: str, keep_for: timedelta
) -> None:
    """Clean and save a paste in place of any earlier one."""
    adapter = get_adapter(find_thread(session, thread_id).platform)
    clean_post, clean_comments = adapter.clean_paste(post, comments)
    if not clean_post:
        raise ApiError(
            422, "no_post_text", "Paste the text of the post. Only names or buttons were found."
        )
    thread = lock_thread(session, thread_id)
    if thread.status == ThreadStatus.DISMISSED:
        raise ApiError(
            409, "thread_dismissed", "This thread was dismissed. Restore it before adding text."
        )
    row = session.scalar(select(ThreadContent).where(ThreadContent.thread_id == thread_id))
    if row is None:
        row = ThreadContent(thread_id=thread_id)
        session.add(row)
    row.post, row.comments = clean_post, clean_comments or None
    row.added_at = datetime.now(UTC)
    row.delete_at = row.added_at + keep_for
    session.flush()


def delete_text(session: Session, thread_id: uuid.UUID) -> None:
    session.execute(delete(ThreadContent).where(ThreadContent.thread_id == thread_id))


def keep_after_publishing(
    session: Session, thread_id: uuid.UUID, published_at: datetime, keep_for: timedelta
) -> None:
    """Call when a reply is published: from then on its date decides when the text goes."""
    session.execute(
        update(ThreadContent)
        .where(ThreadContent.thread_id == thread_id)
        .values(delete_at=published_at + keep_for)
    )


@system_job()
def delete_old_thread_text(context: JobContext, period: str) -> None:
    with all_organizations_session(context.engine) as session:
        session.execute(delete(ThreadContent).where(ThreadContent.delete_at <= datetime.now(UTC)))
        session.commit()
