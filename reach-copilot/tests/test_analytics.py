"""Analytics over HTTP. All threads, replies and numbers here are made up."""

import csv
import io
import uuid
from datetime import UTC, datetime, time, timedelta

import pytest
from sqlalchemy import event

from reach_copilot.analytics.counts import Split
from reach_copilot.analytics.period import Period
from reach_copilot.analytics.report import breakdown, figures_over_time, total_figures
from reach_copilot.models import Poster, Role, User
from reach_copilot.replies.approval_models import ReplyApproval
from reach_copilot.replies.models import ReplyDraft, ReplyProject, ReplyRevision
from reach_copilot.replies.published_models import PublishedReply
from reach_copilot.results.models import ReplyResult
from reach_copilot.threads.models import Thread, ThreadFinding

TODAY = datetime.now(UTC).date()
DAY = timedelta(days=1)


def at(days_ago):
    return datetime.combine(TODAY - days_ago * DAY, time(12), UTC)


def get(client, organization, rest="", **params):
    response = client.get(f"/api/v1/organizations/{organization.id}/analytics{rest}", params=params)
    assert response.status_code == 200, response.text
    return response


def values(figures):
    return {figure["name"]: figure["value"] for figure in figures}


def named(figures, name):
    return next(figure for figure in figures if figure["name"] == name)


def days(first, last):
    """From so many days ago until so many days ago."""
    return {"first_day": str(TODAY - first * DAY), "last_day": str(TODAY - last * DAY)}


class Work:
    """Adds rows of one organization, with only what analytics reads."""

    def __init__(self, session, organization):
        self.session = session
        self.own = {"organization_id": organization.id}

    def save(self, row):
        self.session.add(row)
        self.session.commit()
        return row

    def poster(self, name):
        user = self.save(User(email=f"{uuid.uuid4().hex}@example.com", hashed_password="unused"))
        values = {"user_id": user.id, "name": name, "reddit_username": uuid.uuid4().hex[:12]}
        return self.save(Poster(disclosure="I work at Acme.", **values, **self.own))

    def thread(
        self, found=1, community="saas", searches=(), opportunity=True, intent="general_discussion"
    ):
        external_id = uuid.uuid4().hex[:8]
        thread = self.save(
            Thread(
                platform="reddit",
                external_id=external_id,
                url=f"https://www.reddit.com/comments/{external_id}/",
                community=community,
                is_opportunity=opportunity,
                intent_type=intent,
                first_seen_at=at(found),
                last_seen_at=at(found),
                **self.own,
            )
        )
        for query in searches:
            # Both feeds, which must not count the thread twice.
            for feed in ("ranking", "fresh"):
                self.save(
                    ThreadFinding(
                        thread_id=thread.id,
                        feed=feed,
                        query=query,
                        query_key=query.casefold(),
                        first_seen_at=at(found),
                        last_checked_at=at(found),
                        **self.own,
                    )
                )
        return thread

    def request(self, thread, poster, *, approved=None, sent_back=None, published=None):
        """Each of the three is a number of days ago."""
        project = ReplyProject(thread_id=thread.id, poster_id=poster.id, **self.own)
        self.save(project)
        draft = self.save(ReplyDraft(project_id=project.id, kind="own", **self.own))
        revision = self.save(
            ReplyRevision(
                draft_id=draft.id,
                number=1,
                change="written",
                text="Words.",
                repeats_thread=False,
                sources=[],
                problems=[],
                **self.own,
            )
        )
        copied = {}
        if approved is not None:
            copied = {
                "approved_at": at(approved),
                "approved_by_user_id": uuid.uuid4(),
                "text": "Words.",
                "fingerprint": "0" * 64,
                "outcome": "pass",
                "poster_id": poster.id,
                "poster_name": poster.name,
                "reddit_username": poster.reddit_username,
                "disclosure": poster.disclosure,
                "mentions_product": False,
            }
        if sent_back is not None:
            copied |= {"closed_at": at(sent_back), "comment": "Too long."}
        if published is not None:
            copied |= {"opened_at": at(published), "published_at": at(published)}
        status = "pending" if approved is None else "approved"
        if sent_back is not None:
            status = "sent_back"
        return self.save(
            ReplyApproval(
                project_id=project.id,
                draft_id=draft.id,
                revision_id=revision.id,
                status="tracked" if published is not None else status,
                submitted_by_user_id=uuid.uuid4(),
                **copied,
                **self.own,
            )
        )

    def reply(self, thread, poster, published=1, status=None, upvotes=None):
        looked = {} if status is None else {"status": status, "status_checked_at": at(0)}
        if upvotes is not None:
            looked |= {"upvotes": upvotes, "upvotes_checked_at": at(0)}
        return self.save(
            PublishedReply(
                thread_id=thread.id,
                platform="reddit",
                thread_external_id=thread.external_id,
                thread_url=thread.url,
                thread_title=thread.title,
                community=thread.community,
                text="Words.",
                fingerprint="0" * 64,
                outcome="pass",
                disclosure=poster.disclosure,
                mentions_product=False,
                poster_id=poster.id,
                poster_name=poster.name,
                reddit_username=poster.reddit_username,
                published_by_user_id=poster.user_id,
                published_at=at(published),
                comment_id="kx1",
                url="https://www.reddit.com/comments/abc/_/kx1/",
                **looked,
                **self.own,
            )
        )

    def result(self, reply, metric, amount, evidence="tagged_link", ago=1):
        return self.save(
            ReplyResult(
                metric=metric,
                published_reply_id=reply.id if reply else None,
                happened_on=TODAY - ago * DAY,
                amount=amount,
                source="by_hand",
                evidence=evidence,
                **self.own,
            )
        )


@pytest.fixture
def first(organizations):
    return organizations[0]


@pytest.fixture
def work(session, first):
    return Work(session, first)


@pytest.fixture
def analyst(client_for, first):
    return client_for(first, Role.ANALYST)


@pytest.fixture
def busy(work):
    """Three threads, two replies, and numbers for them."""
    mira, noor = work.poster("Mira"), work.poster("Noor")
    one = work.thread(10, "saas", ["Shared inbox", "help desk"], intent="looking_to_buy")
    two = work.thread(9, "startups", ["Shared inbox"])
    # Wants to buy, but not something worth a reply.
    three = work.thread(8, None, opportunity=False, intent="looking_to_buy")
    work.request(one, mira, approved=7, published=6)
    work.request(two, noor, approved=5, published=4)
    work.request(three, mira, sent_back=3)
    first_reply = work.reply(one, mira, 6, "live", 12)
    second_reply = work.reply(two, noor, 4, "removed", -3)
    work.result(first_reply, "visits", 40)
    work.result(first_reply, "visits", 100, "estimate")
    work.result(second_reply, "visits", 10, ago=2)
    work.result(first_reply, "leads", 5)
    work.result(second_reply, "leads", 1, "told_us")
    work.result(None, "leads", 7, "own_records")


def test_every_figure_with_its_counts_and_label(analyst, first, busy):
    body = get(analyst, first).json()
    assert body["period"] == days(29, 0)
    assert values(body["figures"]) == {
        "discovery_volume": 3,
        "high_intent_opportunities": 1,
        "opportunity_conversion": 1,
        "approval_rate": pytest.approx(2 / 3),
        "publishing_rate": 1,
        "replies_published": 2,
        "replies_live": 1,
        "replies_removed": 1,
        "reply_survival": 0.5,
        "upvotes": 9,
        "visits_measured": 50,
        "visits_attributed": None,
        "visits_estimated": 100,
        "leads_measured": 5,
        "leads_attributed": 1,
        "conversion_rate": 0.1,
        "other_leads_measured": 7,
        "other_leads_estimated": None,
    }
    approval = named(body["figures"], "approval_rate")
    assert (approval["numerator"], approval["denominator"]) == (2, 3)
    definitions = {one["name"]: one for one in body["definitions"]}
    assert list(definitions) == [figure["name"] for figure in body["figures"]]
    for figure in body["figures"]:
        definition = definitions[figure["name"]]
        assert (figure["value"] is None) == (figure["reason"] is not None)
        is_rate = definition["kind"] == "rate"
        assert is_rate == (figure["denominator"] is not None) == (definition["out_of"] is not None)
    survival = definitions["reply_survival"]
    assert (survival["label"], survival["basis"]) == ("estimated", "told_by_people")


def test_without_data_there_is_a_reason_and_no_zero(analyst, first, work):
    body = get(analyst, first).json()
    assert set(values(body["figures"]).values()) == {None}
    assert all(figure["reason"] for figure in body["figures"])
    assert get(analyst, first, "/breakdown", by="community").json()["items"] == []

    # Once there is a thread, finding none in a later period is a real 0.
    work.thread(5)
    later = get(analyst, first, **days(3, 0)).json()["figures"]
    assert named(later, "discovery_volume")["value"] == 0
    assert named(later, "opportunity_conversion")["value"] is None
    before = get(analyst, first, **days(9, 7)).json()["figures"]
    assert named(before, "discovery_volume")["value"] is None


def test_survival_leaves_out_what_nobody_checked(analyst, first, work):
    mira = work.poster("Mira")
    for status in (None, None, "unknown", "locked", "deleted", "removed", "live"):
        work.reply(work.thread(), mira, status=status)
    figures = get(analyst, first).json()["figures"]
    survival = named(figures, "reply_survival")
    assert (survival["value"], survival["numerator"], survival["denominator"]) == (0.5, 2, 4)
    assert survival["never_checked"] == 2
    assert survival["note"] == "Never checked: 2 of 7 replies. Checked, but unclear: 1."
    assert named(figures, "upvotes")["value"] is None


def test_which_day_counts(analyst, first, work):
    """Each figure goes by its own date, and both days are included."""
    mira = work.poster("Mira")
    thread = work.thread(20)
    work.request(thread, mira, approved=15, published=10)
    reply = work.reply(thread, mira, 10, "live")
    work.result(reply, "visits", 3, ago=5)

    def has(first_ago, last_ago):
        figures = get(analyst, first, **days(first_ago, last_ago)).json()["figures"]
        return [name for name, value in values(figures).items() if value]

    assert has(20, 20) == ["discovery_volume", "opportunity_conversion"]
    assert has(15, 15) == ["approval_rate", "publishing_rate"]
    assert has(10, 10) == ["replies_published", "replies_live", "reply_survival"]
    assert has(5, 5) == ["visits_measured"]
    assert has(19, 16) == has(4, 0) == []


def test_an_approval_that_was_sent_back_later_stays_approved(analyst, first, work):
    work.request(work.thread(), work.poster("Mira"), approved=6, sent_back=2)
    figures = get(analyst, first).json()["figures"]
    approval, publishing = named(figures, "approval_rate"), named(figures, "publishing_rate")
    assert (approval["numerator"], approval["denominator"]) == (1, 1)
    assert (publishing["value"], publishing["numerator"], publishing["denominator"]) == (0, 0, 1)
    # Its one decision was the approval.
    later = get(analyst, first, **days(3, 0)).json()["figures"]
    assert named(later, "approval_rate")["value"] is None


def test_no_conversion_rate_from_incomplete_numbers(analyst, first, work):
    reply = work.reply(work.thread(), work.poster("Mira"))

    def conversion():
        figure = named(get(analyst, first).json()["figures"], "conversion_rate")
        return figure["value"], figure["numerator"], figure["denominator"]

    work.result(reply, "leads", 3)
    assert conversion() == (None, 3, 0)
    visits = work.result(reply, "visits", 2)
    assert conversion() == (None, 3, 2)
    visits.amount = 30
    work.save(visits)
    assert conversion() == (0.1, 3, 30)


def test_breakdowns(analyst, first, busy):
    def rows(by, name, **params):
        page = get(analyst, first, "/breakdown", by=by, **params).json()
        return [(row["name"], values(row["figures"])[name]) for row in page["items"]]

    assert rows("community", "discovery_volume") == [
        ("saas", 1),
        ("startups", 1),
        ("Subreddit not known", 1),
    ]
    assert rows("community", "reply_survival", sort="reply_survival") == [
        ("saas", 1),
        ("startups", 0),
        ("Subreddit not known", None),
    ]
    assert rows("community", "reply_survival", sort="reply_survival", descending=False) == [
        ("startups", 0),
        ("saas", 1),
        ("Subreddit not known", None),
    ]
    # One thread was found by both searches, and by each of them in both feeds.
    assert rows("keyword", "discovery_volume", sort="discovery_volume") == [
        ("Shared inbox", 2),
        ("help desk", 1),
        ("Found by no search", 1),
    ]
    assert rows("keyword", "visits_measured") == [
        ("help desk", 40),
        ("Shared inbox", 50),
        ("Found by no search", None),
    ]
    assert rows("publisher", "approval_rate") == [("Mira", 0.5), ("Noor", 1)]
    assert rows("publisher", "discovery_volume") == [("Mira", None), ("Noor", None)]
    assert rows("publisher", "leads_attributed") == [("Mira", None), ("Noor", 1)]


def test_breakdown_pages(analyst, first, work):
    for name in ("a", "b", "c"):
        work.thread(community=name)
    page = get(analyst, first, "/breakdown", by="community", page=2, page_size=2).json()
    assert [row["key"] for row in page["items"]] == ["c"]
    assert (page["total"], page["page"], page["page_size"]) == (3, 2, 2)


def test_change_over_time(analyst, first, busy):
    body = get(analyst, first, "/over-time", **days(11, 0)).json()
    assert (body["unit"], len(body["parts"])) == ("day", 12)

    def line(name):
        return [values(part["figures"])[name] for part in body["parts"]]

    # Nothing had been found on the first day. After that a day without threads is a real 0.
    assert line("discovery_volume") == [None, 1, 1, 1, *[0] * 8]
    assert line("reply_survival") == [*[None] * 5, 1, None, 0, *[None] * 4]
    assert line("visits_measured") == [*[None] * 9, 10, 40, None]

    # The parts of a longer period hold the same numbers, and none goes missing at the edges.
    for length, unit in ((60, "week"), (365, "month")):
        body = get(analyst, first, "/over-time", **days(length, 0)).json()
        assert body["unit"] == unit
        assert body["parts"][0]["period"]["first_day"] == str(TODAY - length * DAY)
        assert body["parts"][-1]["period"]["last_day"] == str(TODAY)
        assert sum(value or 0 for value in line("discovery_volume")) == 3
        assert sum(value or 0 for value in line("visits_measured")) == 50


def test_wrong_periods(analyst, first):
    for period in (days(1, 2), days(366, 0), days(0, -2), {"first_day": "1999-01-01"}):
        address = f"/api/v1/organizations/{first.id}/analytics"
        response = analyst.get(address, params=period)
        assert (response.status_code, response.json()["error"]["code"]) == (422, "invalid_period")


def test_the_file_holds_everything_and_no_formula(analyst, first, busy, work):
    work.reply(work.thread(2, "=cmd()", ["+1 tools"]), work.poster("=Eve"), 1)
    response = get(analyst, first, "/export", **days(11, 0))
    assert response.headers["content-type"].startswith("text/csv")
    name = f"reach-copilot-analytics-{TODAY - 11 * DAY}-to-{TODAY}.csv"
    assert response.headers["content-disposition"] == f'attachment; filename="{name}"'
    lines = list(csv.DictReader(io.StringIO(response.content.decode("utf-8-sig"))))

    def line(section, name, figure):
        [found] = [
            line
            for line in lines
            if (line["section"], line["name"], line["figure"]) == (section, name, figure)
        ]
        return found

    approval = line("Total", "", "Approval rate")
    assert (approval["value"], approval["counted"], approval["out_of"]) == ("0.6667", "2", "3")
    survival = line("Total", "", "Reply survival")
    assert (survival["label"], survival["basis"]) == ("estimated", "told by people")
    assert survival["replies_never_checked"] == "1"
    missing = line("Subreddit", "Subreddit not known", "Upvotes")
    assert (missing["value"], missing["note"]) == ("", "No reply was published in this period.")
    assert line("By day", str(TODAY - 10 * DAY), "Threads found")["value"] == "1"
    assert line("Subreddit", "'=cmd()", "Threads found")["value"] == "1"
    assert line("Keyword", "'+1 tools", "Threads found")["value"] == "1"
    assert line("Publisher", "'=Eve", "Reply survival")["value"] == ""


def test_the_file_is_limited(analyst, first):
    path = f"/api/v1/organizations/{first.id}/analytics/export"
    assert [analyst.get(path).status_code for _ in range(31)] == [200] * 30 + [429]


def test_who_may_see_and_export(client_for, first):
    for role, export in (
        (Role.OWNER, 200),
        (Role.ADMIN, 200),
        (Role.ANALYST, 200),
        (Role.PUBLISHER, 403),
        (Role.REVIEWER, 403),
        (Role.RESEARCHER, 403),
    ):
        client = client_for(first, role)
        get(client, first)
        address = f"/api/v1/organizations/{first.id}/analytics/export"
        assert client.get(address).status_code == export, role


def test_another_organization_sees_none_of_it(client_for, organizations, busy):
    first, second = organizations
    outsider = client_for(second, Role.OWNER)
    for rest in ("", "/over-time", "/breakdown?by=community", "/export"):
        address = f"/api/v1/organizations/{first.id}/analytics{rest}"
        assert outsider.get(address).status_code == 404
    assert set(values(get(outsider, second).json()["figures"]).values()) == {None}
    for by in ("community", "keyword", "publisher"):
        assert get(outsider, second, "/breakdown", by=by).json()["total"] == 0
    assert "saas" not in get(outsider, second, "/export").text


def test_the_number_of_queries_does_not_grow(database, session_for, first, work, busy):
    for number in range(5):
        poster = work.poster(f"Poster {number}")
        work.reply(work.thread(1, f"group{number}", [f"search {number}"]), poster)
    session = session_for(first)
    period = Period(TODAY - 29 * DAY, TODAY)
    queries = []
    total_figures(session, period)  # opens the transaction

    @event.listens_for(database, "before_cursor_execute")
    def note(connection, cursor, statement, *rest):
        queries.append(statement)

    try:
        for run in (
            lambda: total_figures(session, period),
            lambda: figures_over_time(session, period),
            *(lambda split=split: breakdown(session, period, split) for split in list(Split)[2:]),
        ):
            queries.clear()
            run()
            assert len(queries) <= 6
    finally:
        event.remove(database, "before_cursor_execute", note)
