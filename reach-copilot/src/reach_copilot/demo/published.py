"""Replies the demo publisher posted, with what they saw when they looked again.

Each has the draft and the approval it came from. Those lie in the past, so they are saved with
their dates here instead of taking the app's steps, which all happen now. The text is still held
to every rule. None is marked removed: that would send notifications, which have their own part.
"""

import uuid
from dataclasses import dataclass, field
from datetime import timedelta

from sqlalchemy import update
from sqlalchemy.orm import Session

from reach_copilot.demo.base import Demo
from reach_copilot.demo.team import WEBSITE
from reach_copilot.demo.threads import sample_threads
from reach_copilot.demo.writing import ASSIGNMENTS, add_post, demo_poster, give_fact, verify
from reach_copilot.models import Poster, Role
from reach_copilot.replies.approval_models import ReplyApproval, RequestStatus
from reach_copilot.replies.models import (
    Change,
    DraftKind,
    ReplyDraft,
    ReplyProject,
    ReplyRevision,
)
from reach_copilot.replies.published_models import PublishedReply, PublishedStatus
from reach_copilot.replies.publishing_router import find_comment, published_copy
from reach_copilot.replies.service import read_desk
from reach_copilot.replies.status_checks import record_check
from reach_copilot.replies.style_examples import switch_example
from reach_copilot.replies.verification import Verification, fingerprint
from reach_copilot.replies.workflow import names_product
from reach_copilot.replies.writing import repeats
from reach_copilot.results.links import campaign_tag, tagged_link, why_no_link
from reach_copilot.settings import Settings
from reach_copilot.threads.models import Thread, ThreadContent
from reach_copilot.threads.text_intake import keep_after_publishing, thread_text


@dataclass(frozen=True)
class Look:
    days_ago: int
    status: PublishedStatus
    upvotes: int | None


@dataclass(frozen=True)
class Sample:
    thread: int
    days_ago: int
    post: str
    # {disclosure} and {link} are filled in.
    text: str
    names_product: bool = False
    looks: list[Look] = field(default_factory=list)


LIVE, LOCKED = PublishedStatus.LIVE, PublishedStatus.LOCKED
REPLIES = (
    Sample(
        1,
        12,
        "We are five people and keep answering the same customer twice. What do you use?",
        "Demo reply. Agree on one rule first: whoever opens an email answers it, and nobody else"
        " touches it. For five people that does more than any program, because it ends the question"
        " of who is on what.\n\n"
        "Where the rule alone fails, look at a shared inbox. {disclosure}\n\n"
        "Example Desk ({link}) shows who is writing an answer, so nobody answers twice.\n\n"
        "Try whatever you choose with a week of real mail before you move everything. The weak"
        " spot of every tool is the one person who keeps answering from their own mailbox. If you"
        " need detailed reports, a full help desk is the better choice.",
        names_product=True,
        looks=[Look(11, LIVE, 3), Look(5, LIVE, 14), Look(1, LIVE, 17)],
    ),
    Sample(
        4,
        8,
        "Has anyone used both Demo Rival One and Demo Rival Two? Reporting matters less than"
        " speed.",
        "Demo reply. Time both with your ten most common emails. The one that gets you through them"
        " with fewer clicks is the right one for a small team, whatever the feature lists say.\n\n"
        "Let the two people who answer the most do the test, each on their own, and compare notes"
        " afterwards. Look at the boring parts too: how fast the search finds an old conversation,"
        " and whether you can leave again with all your data.\n\n"
        "The catch is that a handful of emails says little about a busy Monday. Run the winner next"
        " to your present tool for a week before you cancel anything.\n\n{disclosure}",
        looks=[Look(7, LIVE, 2), Look(1, LOCKED, 4)],
    ),
    Sample(
        3,
        2,
        "How did you set up support email for your first customers? Right now everything lands in"
        " my own mailbox.",
        "Demo reply. A shared address from day one saves you from moving everything later. Set up a"
        " support address on your own domain, forward it to yourself, and answer from it even while"
        " you are alone.\n\n"
        "Keep every answer that you write twice in one document. After a month it shows you what to"
        " explain on your website, and it is ready for the first person who helps you.\n\n"
        "The drawback of a forwarded address is that it hides who answered what once there are two"
        " of you. That is the moment to look for something shared, and not before.\n\n{disclosure}",
    ),
)
# The reply that did well enough to be an example of style.
EXAMPLE = 1


def add(demo: Demo) -> None:
    session = demo.session
    publisher, reviewer = demo.access(Role.PUBLISHER).user, demo.access(Role.REVIEWER).user
    poster = demo_poster(session, publisher.id)
    threads = sample_threads(session)
    for sample in REPLIES:
        thread = threads[sample.thread]
        approval = approved_before(demo, sample, thread, poster)
        link = find_comment(thread, f"{thread.url}_/demo/")
        reply = published_copy(thread, approval, link, publisher.id)
        session.add(reply)
        session.flush()
        keep_for = timedelta(days=Settings().thread_text_days)
        keep_after_publishing(session, thread.id, reply.published_at, keep_for)
        look_again(demo, sample, reply, publisher.id)
        if sample.thread == EXAMPLE:
            switch_example(session, reply.id, on=True, user_id=reviewer.id)


def look_again(demo: Demo, sample: Sample, reply: PublishedReply, user_id: uuid.UUID) -> None:
    for look in sample.looks:
        record_check(
            demo.session,
            reply.id,
            status=look.status,
            upvotes=look.upvotes,
            user_id=user_id,
            checked_at=demo.now - timedelta(days=look.days_ago),
        )


def approved_before(demo: Demo, sample: Sample, thread: Thread, poster: Poster) -> ReplyApproval:
    """The project, the draft that a reviewer wrote, its verification and the owner's approval."""
    session = demo.session
    reviewer, owner = demo.access(Role.REVIEWER).user, demo.access(Role.OWNER).user
    published_at = demo.now - timedelta(days=sample.days_ago)
    written_at = published_at - timedelta(hours=5)
    then = {"created_at": written_at, "updated_at": written_at}

    add_post(session, thread.id, sample.post)
    session.execute(
        update(ThreadContent)
        .where(ThreadContent.thread_id == thread.id)
        .values(added_at=written_at, updated_at=written_at)
    )
    project = ReplyProject(id=uuid.uuid4(), thread_id=thread.id, poster_id=poster.id, **then)
    session.add(project)
    session.flush()
    own = ReplyDraft(id=uuid.uuid4(), project_id=project.id, kind=DraftKind.OWN, **then)
    session.add(own)
    session.flush()
    if sample.names_product:
        give_fact(session, project.id, ASSIGNMENTS, written_at)
    text = sample.text.format(
        disclosure=poster.disclosure,
        link=link_for(session, thread) if "{link}" in sample.text else "",
    )
    post = thread_text(session, thread.id)
    assert post is not None  # saved just now
    revision = ReplyRevision(
        id=uuid.uuid4(),
        draft_id=own.id,
        number=1,
        change=Change.WRITTEN,
        text=text,
        repeats_thread=repeats(text, post),
        sources=[],
        problems=[],
        created_by_user_id=reviewer.id,
        created_at=written_at,
    )
    session.add(revision)
    session.flush()
    saved = verify(session, revision)
    saved.created_at = written_at
    assert Verification.model_validate(saved.result).allows_approval_of(text)

    desk = read_desk(session, project)
    approval = ReplyApproval(
        id=uuid.uuid4(),
        project_id=project.id,
        draft_id=own.id,
        revision_id=revision.id,
        status=RequestStatus.TRACKED,
        submitted_by_user_id=reviewer.id,
        approved_at=published_at - timedelta(hours=3),
        approved_by_user_id=owner.id,
        text=text,
        fingerprint=fingerprint(text),
        outcome=saved.outcome,
        poster_id=poster.id,
        poster_name=poster.name,
        reddit_username=poster.reddit_username,
        disclosure=poster.disclosure,
        mentions_product=names_product(text, desk.context),
        opened_at=published_at - timedelta(minutes=10),
        published_at=published_at,
        created_at=written_at,
        updated_at=published_at,
    )
    session.add(approval)
    session.flush()
    return approval


def link_for(session: Session, thread: Thread) -> str:
    """Lets the website's own statistics count the visits from this reply."""
    assert why_no_link(session, thread) is None  # the policy allows it
    tag = campaign_tag(thread.platform, thread.external_id)
    link = tagged_link(WEBSITE, WEBSITE.removeprefix("https://"), thread.platform, tag)
    assert link is not None
    return link
