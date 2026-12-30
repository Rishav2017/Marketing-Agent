import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError

from reach_copilot.audit.models import AuditLog
from reach_copilot.models import Organization, Role
from reach_copilot.profile.models import Origin, SearchQuery
from reach_copilot.providers.search import SearchResult
from reach_copilot.tenancy import organization_session
from reach_copilot.threads.models import SearchFeed, Thread, ThreadFinding
from reach_copilot.threads.service import refresh_google_positions, save_results

NOW = datetime(2026, 12, 20, 9, tzinfo=UTC)
WEEK = timedelta(days=7)


def path(organization, rest=""):
    return f"/api/v1/organizations/{organization.id}/threads{rest}"


def link(post, community="saas"):
    return f"https://www.reddit.com/r/{community}/comments/{post}/some_title/"


def result(post, position=1, *, url=None, title=None, snippet="A snippet", posted=None):
    return SearchResult(
        position=position,
        url=url or link(post),
        title=f"Title {post}" if title is None else title,
        snippet=snippet,
        published_at=posted,
    )


@pytest.fixture
def first(organizations):
    return organizations[0]


@pytest.fixture
def owner(client_for, first):
    return client_for(first, Role.OWNER)


@pytest.fixture
def save(database, first):
    """Saves a batch the way a job does: its own session and one commit."""

    def save(
        *results, query="best crm", feed=SearchFeed.RANKING, checked_at=NOW, organization=first
    ):
        with organization_session(database, organization.id) as session:
            saved = save_results(session, results, query=query, feed=feed, checked_at=checked_at)
            counts = len(saved.new), len(saved.known), saved.ignored
            session.commit()
            return counts

    return save


def listed(client, organization, **params):
    response = client.get(path(organization), params=params)
    assert response.status_code == 200, response.text
    return response.json()["items"]


def titles(client, organization, **params):
    return [item["title"] for item in listed(client, organization, **params)]


def details(client, organization, **params):
    [item] = listed(client, organization, **params)
    return client.get(path(organization, f"/{item['id']}")).json()


# Saving search results


def test_results_become_threads_with_how_they_were_found(owner, first, save):
    posted = NOW - timedelta(days=3)
    assert save(result("abc1", 4, posted=posted), result("x", url="https://example.com/")) == (
        1,
        0,
        1,
    )

    thread = details(owner, first)
    assert thread.pop("id")
    assert thread == {
        "platform": "reddit",
        "url": "https://www.reddit.com/comments/abc1/",
        "community": "saas",
        "title": "Title abc1",
        "snippet": "A snippet",
        "posted_at": "2026-12-17T09:00:00Z",
        "status": "new",
        "assignee": None,
        "feeds": ["ranking"],
        "google_position": 4,
        "google_position_checked_at": "2026-12-20T09:00:00Z",
        "previous_google_position": None,
        "entered_top_ten_at": None,
        "entered_top_ten_query": None,
        "first_seen_at": "2026-12-20T09:00:00Z",
        "last_seen_at": "2026-12-20T09:00:00Z",
        "score": None,
        "found_by": [
            {
                "feed": "ranking",
                "query": "best crm",
                "position": 4,
                "first_seen_at": "2026-12-20T09:00:00Z",
                "last_checked_at": "2026-12-20T09:00:00Z",
                "position_history": [],
            }
        ],
    }


def test_repeats_in_one_batch_are_merged(owner, first, save):
    counts = save(
        result("abc1", 6, title="Worst place"),
        result("abc1", 2, url="https://redd.it/abc1", title="Best place"),
        result("ABC1", 5, url=link("ABC1", "SaaS") + "c0mment/", title="Middle place"),
    )

    assert counts == (1, 0, 0)
    thread = details(owner, first)
    assert (thread["title"], thread["community"]) == ("Best place", "saas")
    assert [finding["position"] for finding in thread["found_by"]] == [2]


def test_saving_twice_changes_nothing(owner, first, save):
    batch = [result("abc1", 1), result("abc2", 2)]
    save(*batch)
    before = listed(owner, first)

    assert save(*batch, query=" Best  CRM ") == (0, 2, 0)

    assert listed(owner, first) == before
    assert len(details(owner, first, search="abc1")["found_by"]) == 1


def test_saving_at_the_same_time_makes_no_repeats(save, session, first):
    session.refresh(first)  # The threads below may not share a session to load it.
    batches = [[result(f"abc{n}", n) for n in order] for order in ([1, 2, 3], [3, 2, 1])] * 4

    with ThreadPoolExecutor(8) as pool:
        counts = list(pool.map(lambda batch: save(*batch), batches))

    assert sum(new for new, _, _ in counts) == 3
    assert session.scalar(select(func.count()).select_from(Thread)) == 3
    assert session.scalar(select(func.count()).select_from(ThreadFinding)) == 3


def test_a_later_search_updates_the_thread(owner, first, save):
    save(result("abc1", 8, url="https://redd.it/abc1", title="Old"))
    save(result("abc1", 3, title="New", snippet=""), checked_at=NOW + WEEK)

    thread = details(owner, first)
    assert (thread["title"], thread["snippet"], thread["community"]) == ("New", "A snippet", "saas")
    assert thread["google_position"] == 3
    assert thread["first_seen_at"] == "2026-12-20T09:00:00Z"
    assert thread["last_seen_at"] == "2026-12-27T09:00:00Z"
    [finding] = thread["found_by"]
    assert (finding["first_seen_at"], finding["last_checked_at"]) == (
        "2026-12-20T09:00:00Z",
        "2026-12-27T09:00:00Z",
    )


def test_a_late_batch_does_not_replace_newer_facts(owner, first, save):
    save(result("abc1", 3, title="New"))
    save(result("abc1", 9, title="Old"), checked_at=NOW - WEEK)

    thread = details(owner, first)
    assert (thread["title"], thread["google_position"]) == ("New", 3)
    assert thread["first_seen_at"] == "2026-12-13T09:00:00Z"
    assert thread["last_seen_at"] == "2026-12-20T09:00:00Z"


def test_a_shortened_title_does_not_replace_the_full_one(owner, first, save):
    save(result("abc1", title="Best CRM for a small team?"))
    save(result("abc1", title="Best CRM for a ..."), checked_at=NOW + WEEK)

    assert titles(owner, first) == ["Best CRM for a small team?"]


def test_the_earliest_believable_date_is_kept(owner, first, save):
    save(result("abc1", posted=NOW + timedelta(days=30)))
    assert listed(owner, first)[0]["posted_at"] is None

    save(result("abc1", posted=NOW - timedelta(days=2)))
    save(result("abc1", posted=NOW), checked_at=NOW + WEEK)
    assert listed(owner, first)[0]["posted_at"] == "2026-12-18T09:00:00Z"


def test_usernames_and_broken_characters_are_not_stored(owner, first, save):
    save(
        result(
            "abc1",
            title="jane_doe comments on Best\x00 CRM",
            snippet="u/Jane-Doe: see reddit.com/user/bob_99 or /u/carol1, and/or menu/unit \ud800",
        ),
        result("abc2", 2, url="https://www.reddit.com/user/jane_doe/comments/abc2/hello/"),
    )

    one, two = sorted(listed(owner, first), key=lambda item: item["google_position"])
    assert one["title"] == "[user] comments on Best CRM"
    assert one["snippet"] == "[user]: see reddit.com[user] or [user], and/or menu/unit"
    assert two["community"] is None
    assert "jane" not in str([one, two]).lower()


def test_a_fresh_place_is_not_a_google_position(owner, first, save):
    save(result("abc1", 1), feed=SearchFeed.FRESH)
    thread = details(owner, first)
    assert (thread["feeds"], thread["google_position"]) == (["fresh"], None)
    assert thread["found_by"][0]["position"] == 1

    save(result("abc1", 7))
    save(result("abc1", 5), query="crm vs")
    thread = details(owner, first)
    assert (thread["feeds"], thread["google_position"]) == (["ranking", "fresh"], 5)
    assert len(thread["found_by"]) == 3


def test_positions_nobody_confirms_stop_counting(owner, first, save):
    save(result("abc1", 1), query="removed query")
    save(result("abc1", 6), checked_at=NOW + WEEK)
    assert listed(owner, first)[0]["google_position"] == 1

    save(result("abc1", 6), checked_at=NOW + 2 * WEEK)
    assert listed(owner, first)[0]["google_position"] == 6


def test_a_thread_that_left_the_results_has_no_position(owner, first, save, session_for):
    save(result("abc1", 6))
    session = session_for(first)
    finding = session.scalars(select(ThreadFinding)).one()
    finding.position, finding.last_checked_at = None, NOW + WEEK
    refresh_google_positions(session, session.scalars(select(Thread)).all())
    session.commit()

    [thread] = listed(owner, first)
    assert thread["google_position"] is None
    assert thread["google_position_checked_at"] == "2026-12-27T09:00:00Z"


def test_history_survives_removing_the_query_and_continues_when_it_returns(
    owner, first, save, session
):
    def add_query():
        query = SearchQuery(organization_id=first.id, text="Best CRM", origin=Origin.USER)
        session.add(query)
        session.commit()
        return query.id

    query_id = add_query()
    save(result("abc1", 4), query="Best CRM")
    before = details(owner, first)

    queries = path(first).replace("/threads", "/search-queries")
    assert owner.delete(f"{queries}/{query_id}").status_code == 204
    assert details(owner, first) == before

    add_query()
    save(result("abc1", 2), query="Best CRM", checked_at=NOW + WEEK)
    [finding] = details(owner, first)["found_by"]
    assert (finding["position"], finding["first_seen_at"]) == (2, "2026-12-20T09:00:00Z")


# Adding by link


def test_a_thread_is_added_by_link_once(owner, first):
    added = owner.post(path(first), json={"url": "https://redd.it/abc1"})
    assert added.status_code == 201
    thread = added.json()
    assert (thread["feeds"], thread["community"], thread["title"]) == (["added"], None, None)

    again = owner.post(path(first), json={"url": link("abc1") + "?utm_source=share"})
    assert again.status_code == 200
    assert again.json() == thread | {"community": "saas"}
    assert len(listed(owner, first)) == 1


def test_an_added_thread_and_a_found_one_are_the_same(owner, first, save):
    save(result("abc1", 2))
    [found] = listed(owner, first)
    owner.patch(path(first, f"/{found['id']}"), json={"status": "dismissed"})

    known = owner.post(path(first), json={"url": link("abc1")})
    assert known.status_code == 200
    assert known.json() == found | {"status": "dismissed", "feeds": ["ranking", "added"]}

    added = owner.post(path(first), json={"url": link("abc2")}).json()
    save(result("abc2", 5), checked_at=datetime.now(UTC))
    later = owner.get(path(first, f"/{added['id']}")).json()
    assert (later["title"], later["feeds"]) == ("Title abc2", ["ranking", "added"])


def test_adding_the_same_link_at_once_makes_one_thread(owner, first):
    address = path(first)
    with ThreadPoolExecutor(5) as pool:
        responses = list(
            pool.map(lambda _: owner.post(address, json={"url": link("abc1")}), range(5))
        )

    assert sorted(response.status_code for response in responses) == [200] * 4 + [201]
    assert len({response.json()["id"] for response in responses}) == 1


@pytest.mark.parametrize(
    ("url", "code"),
    [
        ("not a link", "malformed"),
        ("https://example.com/r/saas/comments/abc1/", "wrong_site"),
        ("https://www.reddit.com/r/saas/s/AbCdEf", "share_link"),
        ("https://www.reddit.com/r/saas/", "not_a_thread"),
    ],
)
def test_a_bad_link_is_explained(owner, first, url, code):
    response = owner.post(path(first), json={"url": url})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == code
    assert response.json()["error"]["message"].endswith(".")
    assert listed(owner, first) == []


# Status


def test_a_status_stays_when_the_thread_is_found_again(owner, first, save):
    save(result("abc1"))
    [thread] = listed(owner, first)
    address = path(first, f"/{thread['id']}")

    assert owner.patch(address, json={"status": "dismissed"}).json()["status"] == "dismissed"
    save(result("abc1"), checked_at=NOW + WEEK)
    assert listed(owner, first, status="new") == []
    assert len(listed(owner, first, status=["saved", "dismissed"])) == 1

    assert owner.patch(address, json={"status": "drafted"}).status_code == 422
    assert owner.patch(path(first, f"/{uuid.uuid4()}"), json={"status": "new"}).status_code == 404


# The list


@pytest.fixture
def several(save):
    now = datetime.now(UTC)
    save(
        result("a1", 3, title="Alpha 100% free", posted=now - timedelta(days=400)),
        result("b1", 1, title="Beta", url=link("b1", "crm"), snippet="Loved by ALPHA users"),
        checked_at=now - timedelta(days=40),
    )
    save(
        result("c1", 1, title="Gamma", posted=now - timedelta(hours=5)),
        feed=SearchFeed.FRESH,
        checked_at=now,
    )


@pytest.mark.parametrize(
    ("params", "expected"),
    [
        ({}, {"Alpha 100% free", "Beta", "Gamma"}),
        ({"feed": "ranking"}, {"Alpha 100% free", "Beta"}),
        ({"feed": "fresh"}, {"Gamma"}),
        ({"feed": "added"}, set()),
        ({"community": "r/CRM"}, {"Beta"}),
        ({"posted_within_days": 7}, {"Gamma"}),
        ({"found_within_days": 7}, {"Gamma"}),
        ({"search": "alpha"}, {"Alpha 100% free", "Beta"}),
        ({"search": "0% F"}, {"Alpha 100% free"}),
        ({"search": "", "community": ""}, {"Alpha 100% free", "Beta", "Gamma"}),
        ({"search": "alpha", "community": "saas"}, {"Alpha 100% free"}),
    ],
)
def test_filters(owner, first, several, params, expected):
    assert set(titles(owner, first, **params)) == expected


def test_sorting_puts_unknown_values_last(owner, first, several):
    assert titles(owner, first)[0] == "Gamma"
    assert titles(owner, first, sort="posted") == ["Gamma", "Alpha 100% free", "Beta"]
    assert titles(owner, first, sort="position") == ["Beta", "Alpha 100% free", "Gamma"]


def test_the_list_is_paged(owner, first, save):
    save(*[result(f"p{n}", n) for n in range(1, 8)])

    page = owner.get(path(first), params={"sort": "position", "page": 2, "page_size": 3}).json()

    assert [item["google_position"] for item in page["items"]] == [4, 5, 6]
    assert (page["total"], page["page"], page["page_size"]) == (7, 2, 3)


@pytest.mark.parametrize(
    "bad",
    [
        {"page": 0},
        {"page_size": 101},
        {"feed": "other"},
        {"status": "drafted"},
        {"sort": "other"},
        {"intent_type": "other"},
        {"intent_level": "other"},
        {"is_opportunity": "maybe"},
        {"search": "a\x00b"},
        {"community": "not a subreddit"},
        {"posted_within_days": 0},
        {"found_within_days": 10**9},
    ],
)
def test_bad_filters_are_refused(owner, first, bad):
    assert owner.get(path(first), params=bad).status_code == 422


# Assigning


def test_a_thread_is_assigned_found_by_assignee_and_released(client_for, owner, first, save):
    save(result("abc1"), result("abc2"))
    reviewer = client_for(first, Role.REVIEWER)
    [thread] = [item for item in listed(owner, first) if item["title"] == "Title abc1"]
    address = path(first, f"/{thread['id']}/assignment")
    user_id = str(reviewer.user_id)

    given = owner.put(address, json={"user_id": user_id})
    assert given.status_code == 200, given.text
    assert given.json()["assignee"]["user_id"] == user_id
    assert given.json()["assignee"]["name"].endswith("@example.com")
    assert titles(reviewer, first, assigned_to=user_id) == ["Title abc1"]
    assert details(reviewer, first, assigned_to=user_id)["assignee"] == given.json()["assignee"]

    assert reviewer.put(address, json={"user_id": None}).json()["assignee"] is None
    assert titles(owner, first, assigned_to=user_id) == []
    assert owner.put(address, json={}).status_code == 422


def test_the_assignee_is_told_and_every_change_is_recorded(client_for, owner, first, save, session):
    save(result("abc1"))
    reviewer = client_for(first, Role.REVIEWER)
    [thread] = listed(owner, first)

    def assign(client, user_id):
        address = path(first, f"/{thread['id']}/assignment")
        client.put(address, json={"user_id": user_id}).raise_for_status()

    def told(client):
        page = client.get(f"/api/v1/organizations/{first.id}/notifications").json()["items"]
        return [item["payload"] for item in page if item["kind"] == "thread_assigned"]

    mine, theirs = str(owner.user_id), str(reviewer.user_id)
    news = {"thread_id": thread["id"], "community": "saas"}
    for user_id in (theirs, theirs, mine, theirs, None, None):
        assign(owner, user_id)
    assert told(reviewer) == [news, news]
    assert told(owner) == []

    entries = session.scalars(select(AuditLog).order_by(AuditLog.created_at)).all()
    assert {(entry.action, entry.actor_user_id) for entry in entries} == {
        ("thread_assigned", owner.user_id)
    }
    assert {(entry.target_type, str(entry.target_id)) for entry in entries} == {
        ("thread", thread["id"])
    }
    assert [entry.details["user_id"] for entry in entries] == [theirs, mine, theirs, None]

    reviewer.put(
        f"/api/v1/organizations/{first.id}/notifications/preferences/thread_assigned",
        json={"delivery": "off"},
    ).raise_for_status()
    assign(owner, theirs)
    assert told(reviewer) == [news, news]


def test_threads_go_only_to_members_who_can_open_them(client_for, owner, organizations, save):
    first, second = organizations
    save(result("abc1"))
    [thread] = listed(owner, first)
    address = path(first, f"/{thread['id']}/assignment")

    for person, code in (
        (client_for(first, Role.ANALYST), "cannot_open_threads"),
        (client_for(second, Role.OWNER), "not_a_member"),
        (client_for(), "not_a_member"),
    ):
        refused = owner.put(address, json={"user_id": str(person.user_id)})
        assert refused.status_code == 422
        assert refused.json()["error"]["code"] == code
    assert listed(owner, first) == [thread]


def test_the_database_refuses_an_assignee_from_elsewhere(client_for, save, session, organizations):
    save(result("abc1"))
    stranger = client_for(organizations[1], Role.OWNER)
    session.scalars(select(Thread)).one().assigned_to = stranger.user_id
    with pytest.raises(IntegrityError):
        session.commit()


def test_a_member_who_is_removed_keeps_no_threads(client_for, owner, first, save):
    save(result("abc1"))
    reviewer = client_for(first, Role.REVIEWER)
    [thread] = listed(owner, first)
    owner.put(
        path(first, f"/{thread['id']}/assignment"), json={"user_id": str(reviewer.user_id)}
    ).raise_for_status()

    assert reviewer.post(f"/api/v1/organizations/{first.id}/leave").status_code == 204
    assert listed(owner, first) == [thread]


# Who may do what


@pytest.mark.parametrize("role", Role)
def test_roles(client_for, first, save, role):
    save(result("abc1"))
    client = client_for(first, role)
    views = role != Role.ANALYST
    adds = role in {Role.OWNER, Role.RESEARCHER}
    sorts = adds or role == Role.REVIEWER

    page = client.get(path(first))
    assert page.status_code == (200 if views else 403)
    added = client.post(path(first), json={"url": link("abc2")})
    assert added.status_code == (201 if adds else 403)
    missing = path(first, f"/{uuid.uuid4()}")
    assert client.get(missing).status_code == (404 if views else 403)
    changed = client.patch(missing, json={"status": "saved"})
    assert changed.status_code == (404 if sorts else 403)
    assigned = client.put(f"{missing}/assignment", json={"user_id": None})
    assert assigned.status_code == (404 if sorts else 403)


def test_another_organizations_threads_are_out_of_reach(
    client_for, owner, organizations, save, session
):
    first, second = organizations
    save(result("abc1", 4))
    [thread] = listed(owner, first)
    stranger = client_for(second, Role.OWNER)

    assert stranger.get(path(first)).status_code == 404
    assert stranger.post(path(first), json={"url": link("abc2")}).status_code == 404
    for organization in organizations:
        address = path(organization, f"/{thread['id']}")
        assert stranger.get(address).status_code == 404
        assert stranger.patch(address, json={"status": "saved"}).status_code == 404
        assigned = stranger.put(f"{address}/assignment", json={"user_id": str(stranger.user_id)})
        assert assigned.status_code == 404
    assert listed(stranger, second) == []

    # The same thread can be in both, each with its own facts.
    assert save(result("abc1", 1, title="Theirs"), organization=second) == (1, 0, 0)
    assert listed(owner, first) == [thread]
    [theirs] = listed(stranger, second)
    assert (theirs["title"], theirs["google_position"]) == ("Theirs", 1)
    assert theirs["id"] != thread["id"]


def test_a_finding_cannot_point_into_another_organization(save, session, organizations):
    save(result("abc1"))
    thread = session.scalars(select(Thread)).one()
    session.add(
        ThreadFinding(
            organization_id=organizations[1].id,
            thread_id=thread.id,
            feed=SearchFeed.RANKING,
            query="crm",
            query_key="crm",
            position=1,
            first_seen_at=NOW,
            last_checked_at=NOW,
        )
    )
    with pytest.raises(IntegrityError):
        session.commit()


def test_deleting_the_organization_deletes_its_threads(save, session, first):
    save(result("abc1"))
    session.delete(session.get_one(Organization, first.id))
    session.commit()

    for model in (Thread, ThreadFinding):
        assert session.scalar(select(func.count()).select_from(model)) == 0


# Speed


def test_sorted_pages_of_a_large_list_come_from_an_index(
    owner, first, owner_engine, database, session_for
):
    with owner_engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO discovered_threads (id, organization_id, platform, external_id, url,"
                " first_seen_at, last_seen_at, google_position)"
                " SELECT gen_random_uuid(), :id, 'reddit', n, 'x', now() - n * interval '1 min',"
                " now(), n % 10 + 1 FROM generate_series(1, 5000) n"
            ),
            {"id": first.id},
        )
        connection.execute(text("ANALYZE discovered_threads"))

    session = session_for(first)
    for order, index in [
        ("first_seen_at DESC, id DESC", "found"),
        ("posted_at DESC NULLS LAST, id", "posted"),
        ("google_position, id", "position"),
        ("score_total DESC NULLS LAST, id", "score"),
    ]:
        plan = "\n".join(
            session.scalars(
                text(
                    "EXPLAIN SELECT * FROM discovered_threads WHERE organization_id = :id"
                    f" AND status = 'new' ORDER BY {order} LIMIT 50"
                ),
                {"id": first.id},
            )
        )
        assert f"ix_discovered_threads_{index}" in plan, plan
    assert owner.get(path(first), params={"page": 100}).json()["total"] == 5000
