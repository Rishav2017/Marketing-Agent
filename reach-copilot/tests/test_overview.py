"""The overview over HTTP. All threads, replies and names here are made up."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import event, text
from test_analytics import DAY, Work, at

from reach_copilot.audit.models import AuditLog
from reach_copilot.discovery.models import DiscoverySettings
from reach_copilot.jobs.models import JobRun
from reach_copilot.knowledge.models import KnowledgeSource, KnowledgeVersion
from reach_copilot.models import Poster, Role, User
from reach_copilot.notifications.models import Notification
from reach_copilot.overview import attention, router
from reach_copilot.policies.models import PolicyVersion, SavedProposal
from reach_copilot.profile.models import Keyword, Product, Subreddit
from reach_copilot.scoring.models import ThreadScore
from reach_copilot.usage.models import UsageRecord

NOW = datetime.now(UTC)


def read(client, organization):
    response = client.get(f"/api/v1/organizations/{organization.id}/overview")
    assert response.status_code == 200, response.text
    return response.json()


def waiting(body):
    """The names shown for each kind."""
    return {group["kind"]: [item["name"] for item in group["items"]] for group in body["attention"]}


class Desk(Work):
    """Adds the other rows that the overview reads."""

    def poster_of(self, client, name="Mira"):
        values = {"user_id": client.user_id, "name": name, "reddit_username": uuid.uuid4().hex[:12]}
        disclosure = "I work at First, so I'm biased."
        return self.save(Poster(disclosure=disclosure, **values, **self.own))

    def scored(self, total, found=1, **changes):
        thread = self.thread(found)
        thread.title = f"Thread {total}"
        thread.score_total = total
        thread.intent_type = "looking_to_buy"
        for name, value in changes.items():
            setattr(thread, name, value)
        self.save(
            ThreadScore(
                thread_id=thread.id,
                intent_type="looking_to_buy",
                buyer_intent=80,
                product_relevance=80,
                problem_alignment=80,
                audience_fit=80,
                reason="They want to buy.",
                model="fake",
                prompt_version=1,
                based_on="snippet",
                assessed_at=NOW,
                total=total,
                is_opportunity=True,
                breakdown=[],
                rules_version=1,
                weights_version=0,
                **self.own,
            )
        )
        return thread

    def pending(self, thread, poster):
        return self.request(thread, poster)

    def run(self, kind, status, ago=0, **values):
        if status == "failed":
            values = {"error_code": "x", "error_message": "Google is not answering."}
        moment = NOW - timedelta(hours=ago)
        return self.save(
            JobRun(
                kind=kind,
                status=status,
                created_at=moment,
                **{"deadline_at": NOW + timedelta(hours=1), **values},
                **self.own,
            )
        )

    def source(self, name, status="failed"):
        source = KnowledgeSource(
            kind="text",
            category="faq",
            name=name,
            content_key=uuid.uuid4().hex,
            original=b"Words",
            size_bytes=5,
            **self.own,
        )
        self.save(source)
        values = (
            {"error_code": "x", "error_message": "It is empty."}
            if status == "failed"
            else {"indexed_at": NOW}
        )
        self.save(KnowledgeVersion(source_id=source.id, status=status, **values, **self.own))
        return source

    def proposal(self, subreddit, status="failed", ago=0):
        done = {} if status == "pending" else {"recommendation": {}, "rules_version": 1}
        return self.save(
            SavedProposal(
                subreddit=subreddit,
                rules_text="",
                status=status,
                created_at=NOW - ago * DAY,
                **done,
                **self.own,
            )
        )

    def rules(self, subreddit, reviewed=0, version=1, proposal=None):
        proposal = proposal or self.proposal(subreddit, ago=reviewed)
        self.save(
            PolicyVersion(
                subreddit=subreddit,
                version=version,
                proposal_id=proposal.id,
                policy={},
                rules_text="",
                notes={},
                last_reviewed_at=NOW - reviewed * DAY,
                confirmed_by_user_id=uuid.uuid4(),
                **self.own,
            )
        )

    def item(self, model, words):
        self.save(model(text=words, origin="user", **self.own))


@pytest.fixture
def first(organizations):
    return organizations[0]


@pytest.fixture
def work(session, first):
    return Desk(session, first)


def test_a_new_organization_sees_its_first_steps_and_no_numbers(client_for, first):
    body = read(client_for(first, Role.OWNER), first)
    assert body["setup"] == {
        "finished": False,
        "steps": [
            {"step": step, "done": False, "optional": step == "team"}
            for step in ("profile", "searches", "rules", "identity", "team")
        ],
    }
    assert (body["attention"], body["failed"], body["activity"]) == ([], [], [])
    assert (body["has_threads"], body["pending_approvals"]) == (False, 0)
    assert body["opportunities"] == {"items": [], "total": 0}


def test_setup_follows_what_is_really_there(client_for, first, work):
    owner, publisher = client_for(first, Role.OWNER), client_for(first, Role.PUBLISHER)

    def done(client):
        return {one["step"] for one in read(client, first)["setup"]["steps"] if one["done"]}

    work.save(
        Product(facts={"product_name": {"text": "Desk", "origin": "user"}}, version=1, **work.own)
    )
    work.item(Keyword, "shared inbox")
    work.rules("saas")
    assert done(owner) == {"profile", "searches", "rules", "team"}
    poster = work.poster_of(owner)
    assert read(owner, first)["setup"]["finished"]
    # Somebody can post, but this publisher still cannot.
    [step] = read(publisher, first)["setup"]["steps"]
    assert (step["step"], step["done"]) == ("identity", False)
    work.poster_of(publisher, "Noor")
    assert read(publisher, first)["setup"]["finished"]

    poster.active = False
    work.save(poster)
    keyword = work.session.query(Keyword).one()
    keyword.active = False
    work.save(keyword)
    assert done(owner) == {"profile", "rules", "identity", "team"}


def test_everything_that_waits_for_an_owner(client_for, first, work, limits, monkeypatch):
    limits(searches=100)
    owner, other = client_for(first, Role.OWNER), client_for(first, Role.PUBLISHER)
    mine, theirs = work.poster_of(owner), work.poster_of(other, "Noor")
    mine_to_post = work.scored(90)
    work.request(mine_to_post, mine, approved=1)
    work.request(work.scored(80), theirs, approved=1)
    for total in (61, 62, 63, 64):
        work.pending(work.scored(total), mine)
    checked, unchecked = work.scored(51), work.scored(52)
    reply = work.reply(unchecked, mine, 2)
    work.reply(checked, mine, 2, "live")
    work.reply(work.scored(53), theirs, 2)
    work.reply(work.scored(54), mine, 2, "removed")
    work.run("scan_rankings", "succeeded", ago=5)
    work.run("scan_rankings", "failed", ago=1)
    # Lost, but nobody opened its page yet.
    work.run("find_fresh_threads", "running", deadline_at=NOW - timedelta(minutes=1))
    work.save(DiscoverySettings(paused=True, **work.own))
    work.source("Pricing")
    work.source("Manual", "ready")
    for name in ("saas", "startups", "waiting"):
        work.item(Subreddit, name)
    work.rules("saas", reviewed=400)
    work.rules("startups", reviewed=400, version=1)
    work.rules("startups", version=2)
    work.rules("unlisted", reviewed=400)
    work.proposal("waiting")
    work.proposal("reading", "pending")
    work.save(
        UsageRecord(operation="search", model="fake", quantity=80, succeeded=True, **work.own)
    )

    body = read(owner, first)
    assert body["failed"] == []
    assert list(waiting(body).items()) == [
        ("replies_to_post", ["Thread 90"]),
        ("replies_to_approve", ["Thread 61", "Thread 62", "Thread 63"]),
        ("replies_to_check", ["Thread 52"]),
        ("scans_failed", ["fresh", "ranking"]),
        ("discovery_paused", []),
        ("sources_failed", ["Pricing"]),
        ("rules_to_confirm", ["waiting"]),
        ("rules_to_recheck", ["saas"]),
        ("usage_near_limit", ["Google searches"]),
    ]
    groups = {group["kind"]: group for group in body["attention"]}
    assert groups["replies_to_approve"]["total"] == body["pending_approvals"] == 4
    assert groups["replies_to_post"]["items"][0]["id"] == str(mine_to_post.id)
    assert groups["replies_to_check"]["items"][0]["id"] == str(reply.id)
    assert groups["usage_near_limit"]["items"][0]["detail"] == "80 of 100 used this month"
    details = [item["detail"] for item in groups["scans_failed"]["items"]]
    assert details[1] == "Google is not answering."
    assert details[0].startswith("This stopped before it finished.")
    # A new scan is on its way, so the old problem no longer counts.
    work.run("scan_rankings", "queued", ago=0)
    assert waiting(read(owner, first))["scans_failed"] == ["fresh"]

    seen = {
        role: set(waiting(read(client_for(first, role), first)))
        for role in (Role.ADMIN, Role.RESEARCHER, Role.REVIEWER, Role.PUBLISHER, Role.ANALYST)
    }
    assert seen == {
        Role.ADMIN: {"rules_to_confirm", "rules_to_recheck", "usage_near_limit"},
        Role.RESEARCHER: {
            "scans_failed",
            "discovery_paused",
            "sources_failed",
            "rules_to_recheck",
        },
        Role.REVIEWER: {"replies_to_approve"},
        Role.PUBLISHER: set(),
        Role.ANALYST: set(),
    }
    assert set(waiting(read(other, first))) == {"replies_to_post", "replies_to_check"}


def test_members_and_storage_near_their_limit_wait_too(client_for, first, work, limits):
    limits(members=2, knowledge_bytes=2_000_000)
    owner = client_for(first, Role.OWNER)
    work.source("Small")
    assert "usage_near_limit" not in waiting(read(owner, first))

    client_for(first, Role.REVIEWER)
    work.source("Large").size_bytes = 1_600_000
    work.session.commit()
    [group] = [one for one in read(owner, first)["attention"] if one["kind"] == "usage_near_limit"]
    assert group["total"] == 2
    assert {item["name"]: item["detail"] for item in group["items"]} == {
        "Team members": "2 of 2 used",
        "Knowledge base storage": "1.6 of 2.0 MB used",
    }


def test_the_best_threads_nobody_works_on(client_for, first, work):
    reviewer = client_for(first, Role.REVIEWER)
    for total in (70, 95, 80, 75, 85, 60):
        work.scored(total)
    work.scored(99, status="dismissed")
    work.scored(98, found=40)
    work.scored(97, is_opportunity=False)
    poster = work.poster("Mira")
    work.pending(work.scored(96), poster)
    work.reply(work.scored(94), poster)
    found = read(reviewer, first)["opportunities"]
    assert [item["score_total"] for item in found["items"]] == [95, 85, 80, 75, 70]
    assert found["total"] == 6
    assert found["items"][0]["reason"] == "They want to buy."


def test_activity_is_what_a_person_may_see(client_for, first, work):
    admin, reviewer = client_for(first, Role.ADMIN), client_for(first, Role.REVIEWER)
    work.save(
        AuditLog(
            action="discovery_paused",
            target_type="organization",
            target_id=first.id,
            details={},
            **work.own,
        )
    )
    for number, (client, kind) in enumerate(
        ((reviewer, "drafts_ready"), (reviewer, "usage_limit"), (admin, "usage_limit"))
    ):
        work.save(
            Notification(
                user_id=client.user_id,
                kind=kind,
                payload={},
                dedupe_key=str(number),
                **work.own,
            )
        )
    body = read(admin, first)
    assert [entry["action"] for entry in body["activity"]] == ["discovery_paused"]
    assert body["notifications"] is None
    body = read(reviewer, first)
    assert body["activity"] is None
    # The second kind is not for reviewers.
    assert [one["kind"] for one in body["notifications"]] == ["drafts_ready"]


def test_an_analyst_sees_no_threads(client_for, first, work):
    work.scored(90)
    body = read(client_for(first, Role.ANALYST), first)
    assert body["opportunities"] is None
    assert body["setup"]["steps"] == []
    assert body["has_threads"] is True
    assert "Thread 90" not in str(body)


def test_another_organization_sees_none_of_it(client_for, organizations, work):
    first, second = organizations
    outsider = client_for(second, Role.OWNER)
    work.pending(work.scored(90), work.poster_of(outsider))
    work.run("scan_rankings", "failed")
    work.source("Pricing")
    work.proposal("saas")
    work.scored(80)
    assert outsider.get(f"/api/v1/organizations/{first.id}/overview").status_code == 404
    body = read(outsider, second)
    assert (body["attention"], body["has_threads"], body["pending_approvals"]) == ([], False, 0)
    assert body["opportunities"]["total"] == 0


def test_a_part_that_fails_leaves_the_others(client_for, first, work, monkeypatch):
    owner = client_for(first, Role.OWNER)
    work.source("Pricing")
    work.scored(90)

    def broken(access):
        access.session.execute(text("SELECT no_such_column FROM organizations"))

    needs, _ = attention.CHECKS[attention.Kind.SCANS_FAILED]
    monkeypatch.setitem(attention.CHECKS, attention.Kind.SCANS_FAILED, (needs, broken))
    monkeypatch.setattr(router, "read_setup", broken)
    body = read(owner, first)
    assert body["failed"] == ["attention", "setup"]
    assert body["setup"] is None
    assert waiting(body) == {"sources_failed": ["Pricing"]}
    assert body["opportunities"]["total"] == 1


def test_the_number_of_queries_does_not_grow(client_for, database, first, work):
    owner = client_for(first, Role.OWNER)
    poster = work.poster_of(owner)
    queries = []

    @event.listens_for(database, "before_cursor_execute")
    def note(connection, cursor, statement, *rest):
        if "SAVEPOINT" not in statement:
            queries.append(statement)

    def count():
        queries.clear()
        read(owner, first)
        return len(queries)

    def add(number):
        work.request(work.scored(90 - number), poster, approved=1)
        work.pending(work.scored(80 - number), poster)
        work.reply(work.scored(70 - number), poster, 2)
        work.scored(60 - number)
        work.source(f"Source {number}")
        work.item(Subreddit, f"group{number}")
        work.rules(f"group{number}", reviewed=400)
        work.proposal(f"new{number}")
        user = User(email=f"{uuid.uuid4().hex}@example.com", hashed_password="unused")
        work.save(user)
        name = {"name": "Noor", "reddit_username": uuid.uuid4().hex[:12]}
        work.save(Poster(user_id=user.id, disclosure="I work at First.", **name, **work.own))

    try:
        read(owner, first)
        add(0)
        few = count()
        for number in range(1, 6):
            add(number)
        assert count() == few <= 32
    finally:
        event.remove(database, "before_cursor_execute", note)


def test_dates_are_real(client_for, first, work):
    thread = work.scored(90, found=3)
    [item] = read(client_for(first, Role.OWNER), first)["opportunities"]["items"]
    assert datetime.fromisoformat(item["first_seen_at"]) == at(3)
    assert item["id"] == str(thread.id)
