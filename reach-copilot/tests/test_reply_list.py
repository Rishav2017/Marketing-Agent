"""The list of reply work. All threads and texts here are made up."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest

from reach_copilot.models import Role
from reach_copilot.replies.approval_models import ReplyApproval
from reach_copilot.replies.models import (
    ReplyDraft,
    ReplyProject,
    ReplyRevision,
    ReplyVerification,
    ThreadResearch,
)
from reach_copilot.threads.models import Thread, ThreadContent, ThreadStatus

NOW = datetime.now(UTC)


def get(client, organization, **params):
    return client.get(f"/api/v1/organizations/{organization.id}/replies", params=params)


def titles(client, organization, **params):
    response = get(client, organization, **params)
    assert response.status_code == 200, response.text
    return [item["title"] for item in response.json()["items"]]


@pytest.fixture
def first(organizations):
    return organizations[0]


@pytest.fixture
def add(session):
    """A thread with reply work. Each draft is a list of its versions' last outcomes."""

    def add_work(
        organization,
        title,
        *,
        days_ago=0,
        text=False,
        project=True,
        research=False,
        drafts=(),
        request=None,
        status=ThreadStatus.NEW,
    ):
        at = NOW - timedelta(days=days_ago)
        own = {"organization_id": organization.id}
        thread = Thread(
            id=uuid.uuid4(),
            platform="reddit",
            external_id=uuid.uuid4().hex[:8],
            url="https://www.reddit.com/comments/abc1/",
            title=title,
            community="saas",
            status=status,
            first_seen_at=at,
            last_seen_at=at,
            **own,
        )
        session.add(thread)
        session.flush()
        if text:
            session.add(
                ThreadContent(
                    thread_id=thread.id,
                    post="Which one?",
                    added_at=at,
                    delete_at=at + timedelta(days=30),
                    **own,
                )
            )
        if project:
            work = ReplyProject(id=uuid.uuid4(), thread_id=thread.id, updated_at=at, **own)
            session.add(work)
            session.flush()
        if research:
            session.add(
                ThreadResearch(
                    project_id=work.id,
                    findings={},
                    model="fake",
                    prompt_version=1,
                    updated_at=at,
                    **own,
                )
            )
        for kind, outcomes in zip(("answer", "comparison", "own"), drafts, strict=False):
            draft = ReplyDraft(id=uuid.uuid4(), project_id=work.id, kind=kind, **own)
            session.add(draft)
            session.flush()
            for number, outcome in enumerate(outcomes, 1):
                revision = ReplyRevision(
                    id=uuid.uuid4(),
                    draft_id=draft.id,
                    number=number,
                    change="written",
                    text=None if outcome == "deleted" else "Some advice.",
                    repeats_thread=outcome == "deleted",
                    sources=[],
                    problems=[],
                    created_at=at,
                    **own,
                )
                session.add(revision)
                session.flush()
                if outcome not in (None, "deleted"):
                    session.add(
                        ReplyVerification(
                            revision_id=revision.id,
                            outcome=outcome,
                            fingerprint="f" * 64,
                            basis="b" * 64,
                            result={},
                            **own,
                        )
                    )
        if request:
            closed = {"closed_at": at, "comment": "Too long."} if request == "sent_back" else {}
            session.add(
                ReplyApproval(
                    project_id=work.id,
                    draft_id=draft.id,
                    revision_id=revision.id,
                    status=request,
                    submitted_by_user_id=uuid.uuid4(),
                    updated_at=at,
                    **closed,
                    **own,
                )
            )
        session.commit()
        return thread

    return add_work


def test_each_state_comes_from_the_newest_versions(client_for, first, add):
    reviewer = client_for(first, Role.REVIEWER)
    add(first, "Text only", days_ago=1, text=True, project=False)
    add(first, "Chosen", days_ago=2)
    add(first, "Researched", days_ago=3, research=True)
    add(first, "Edited since the check", days_ago=4, drafts=[["pass", None]])
    add(first, "Blocked", days_ago=5, drafts=[["pass", "blocked"], ["not_checked"]])
    add(first, "One is fine", days_ago=6, drafts=[["blocked"], [None, "needs_revision"]])
    add(first, "Words deleted", days_ago=7, drafts=[["deleted"]])

    page = get(reviewer, first).json()
    assert [(item["title"], item["state"], item["drafts"]) for item in page["items"]] == [
        ("Text only", "discovered", 0),
        ("Chosen", "discovered", 0),
        ("Researched", "analyzed", 0),
        ("Edited since the check", "drafted", 1),
        ("Blocked", "drafted", 2),
        ("One is fine", "verified", 2),
        ("Words deleted", "discovered", 0),
    ]
    assert page["total"] == 7
    assert titles(reviewer, first, state="drafted") == ["Edited since the check", "Blocked"]


def test_a_current_request_decides_the_state(client_for, first, add):
    reviewer = client_for(first, Role.REVIEWER)
    add(first, "Waiting", days_ago=1, drafts=[["pass"]], request="pending")
    add(first, "Sent back", days_ago=2, drafts=[["pass"]], request="sent_back")
    items = get(reviewer, first).json()["items"]
    assert [(item["title"], item["state"]) for item in items] == [
        ("Waiting", "pending_approval"),
        ("Sent back", "verified"),
    ]
    assert titles(reviewer, first, state="pending_approval") == ["Waiting"]


def test_threads_without_work_and_dismissed_ones_are_left_out(client_for, first, add):
    add(first, "Only found", project=False)
    add(first, "Turned down", drafts=[["pass"]], status=ThreadStatus.DISMISSED)
    add(first, "Text is over", project=False, text=True, days_ago=40)
    add(first, "Here")
    assert titles(client_for(first, Role.REVIEWER), first) == ["Here"]


def test_the_list_has_pages_and_a_search(client_for, first, add):
    reviewer = client_for(first, Role.REVIEWER)
    for number in range(3):
        add(first, f"Help desk {number}", days_ago=number)
    second = get(reviewer, first, page=2, page_size=2).json()
    assert [item["title"] for item in second["items"]] == ["Help desk 2"]
    assert (second["total"], second["page"], second["page_size"]) == (3, 2, 2)
    assert titles(reviewer, first, search="DESK 1") == ["Help desk 1"]
    assert get(reviewer, first, page_size=101).status_code == 422


@pytest.mark.parametrize(
    ("role", "status"),
    [
        (Role.OWNER, 200),
        (Role.ADMIN, 200),
        (Role.RESEARCHER, 200),
        (Role.REVIEWER, 200),
        (Role.PUBLISHER, 200),
        (Role.ANALYST, 403),
    ],
)
def test_only_roles_that_see_the_work_get_the_list(client_for, first, role, status):
    assert get(client_for(first, role), first).status_code == status


def test_another_organization_sees_nothing_of_it(client_for, organizations, add):
    first, second = organizations
    add(first, "Theirs", text=True, research=True, drafts=[["pass"]])
    outsider = client_for(second, Role.OWNER)
    assert get(outsider, first).status_code == 404
    assert titles(outsider, second) == []
