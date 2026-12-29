import pytest
from fastapi.testclient import TestClient
from production import PRODUCTION
from sqlalchemy import func, select

from reach_copilot.all_models import Base
from reach_copilot.demo import __main__ as command
from reach_copilot.demo.base import ORGANIZATION_ID, DemoRefusedError
from reach_copilot.demo.profile import (
    FOUNDERS,
    FREELANCE,
    HELPDESK,
    REMOTE,
    SMALL_TEAMS,
    TOOLS,
)
from reach_copilot.demo.seed import add_demo
from reach_copilot.demo.team import EMAILS, NAME
from reach_copilot.discovery.models import DiscoverySettings
from reach_copilot.models import Organization, Role, User
from reach_copilot.policies.meaning import reply_terms
from reach_copilot.policies.service import current_policy, newest_proposal
from reach_copilot.settings import Settings

PASSWORD = "only-for-this-test"


def everything(engine):
    """Every row of every table."""
    with engine.connect() as connection:
        return {
            table.name: sorted(map(repr, connection.execute(select(table))))
            for table in Base.metadata.sorted_tables
        }


@pytest.fixture
def demo(database, test_settings):
    add_demo(database, test_settings, PASSWORD)


@pytest.fixture
def sign_in(app):
    clients = []

    def sign_in(role, password=PASSWORD):
        client = TestClient(app, headers={"Origin": "http://localhost:3000"})
        clients.append(client)
        body = {"email": EMAILS[role], "password": password}
        response = client.post("/api/v1/auth/sign-in", json=body)
        client.signed_in = response.status_code == 204
        return client

    yield sign_in
    for client in clients:
        client.close()


def get(client, rest="", **params):
    response = client.get(f"/api/v1/organizations/{ORGANIZATION_ID}{rest}", params=params)
    assert response.status_code == 200, response.text
    return response.json()


def test_running_it_twice_changes_nothing(demo, database, owner_engine, test_settings):
    before = everything(owner_engine)

    add_demo(database, test_settings)
    add_demo(database, test_settings, PASSWORD)

    assert everything(owner_engine) == before


def test_a_later_run_keeps_what_a_person_changed(
    demo, database, owner_engine, sign_in, test_settings
):
    owner = sign_in(Role.OWNER)
    path = f"/api/v1/organizations/{ORGANIZATION_ID}"
    keyword = get(owner, "/keywords")["items"][0]
    assert owner.delete(f"{path}/keywords/{keyword['id']}").status_code == 204
    before = everything(owner_engine)

    add_demo(database, test_settings)

    assert everything(owner_engine) == before


def test_other_organizations_are_untouched(database, session, owner_engine, test_settings):
    # The same name, because only the ID may decide what is demo data.
    organization = Organization(name=NAME)
    person = User(email="someone@example.com", hashed_password="unused", is_verified=True)
    session.add_all([organization, person])
    session.commit()
    before = everything(owner_engine)

    add_demo(database, test_settings)

    after = everything(owner_engine)
    for table, rows in before.items():
        assert set(rows) <= set(after[table]), table
    with owner_engine.connect() as connection:
        for table in Base.metadata.sorted_tables:
            if "organization_id" in table.c:
                owners = set(connection.scalars(select(table.c.organization_id)))
                assert owners <= {ORGANIZATION_ID}, table.name
        assert connection.scalar(select(func.count()).select_from(User.__table__)) == 1 + len(Role)


def test_an_existing_account_with_a_demo_address_is_left_alone(
    database, session, owner_engine, test_settings
):
    session.add(User(email="demo-admin@example.com", hashed_password="theirs", is_verified=True))
    session.commit()
    before = everything(owner_engine)

    with pytest.raises(DemoRefusedError, match="demo-admin@example.com"):
        add_demo(database, test_settings)

    assert everything(owner_engine) == before


def test_production_is_refused(database, owner_engine):
    before = everything(owner_engine)
    with pytest.raises(DemoRefusedError, match="production"):
        add_demo(database, Settings(**PRODUCTION))
    assert everything(owner_engine) == before


@pytest.mark.parametrize("address", ["db.example.com/reach", "localhost/reach?host=db.example.com"])
def test_a_database_elsewhere_is_refused(database, owner_engine, address):
    settings = Settings(database_url=f"postgresql+psycopg://reach:reach@{address}")
    before = everything(owner_engine)
    with pytest.raises(DemoRefusedError, match="on this machine"):
        add_demo(database, settings)
    assert everything(owner_engine) == before


def test_the_command_prints_a_new_password_once(
    database, sign_in, test_settings, monkeypatch, capsys
):
    monkeypatch.setattr(command, "Settings", lambda: test_settings)

    command.main([])
    lines = capsys.readouterr().out.splitlines()
    password = next(line for line in lines if "password " in line).split()[-1]
    assert sign_in(Role.OWNER, password).signed_in
    command.main([])
    assert password not in capsys.readouterr().out

    owner = sign_in(Role.OWNER, password)
    command.main(["--password", PASSWORD])
    # A new password ends the old sessions, as a reset does.
    assert owner.get("/api/v1/auth/me").status_code == 401
    assert sign_in(Role.OWNER).signed_in
    assert not sign_in(Role.OWNER, password).signed_in


def test_the_command_refuses_a_short_password(database, test_settings, monkeypatch):
    monkeypatch.setattr(command, "Settings", lambda: test_settings)
    with pytest.raises(SystemExit, match="12 to 128"):
        command.main(["--password", "short"])


def test_each_role_has_a_person(demo, sign_in):
    for role in Role:
        [organization] = sign_in(role).get("/api/v1/auth/me").json()["organizations"]
        assert (organization["id"], organization["name"]) == (str(ORGANIZATION_ID), NAME)
        assert organization["roles"] == [role]


def test_the_areas_are_filled_through_the_app(demo, sign_in):
    owner = sign_in(Role.OWNER)

    assert get(owner)["website_url"] == "https://example.com"
    assert get(owner, "/product")["facts"]["company_name"]["text"] == "Example Co"
    for area in ("keywords", "competitors", "search-queries", "subreddits"):
        assert get(owner, f"/{area}")["items"], area

    sources = get(owner, "/knowledge/sources")["items"]
    assert len(sources) == 3
    for source in sources:
        assert source["name"].startswith("[Demo] ")
        assert (source["status"], source["needs_reindex"]) == ("ready", False)

    [poster] = get(owner, "/posters")["items"]
    assert (poster["name"], poster["reddit_username"]) == ("Demo User", "demo_user")
    assert poster["disclosure"] == "Full disclosure: I work at Example Co, so I'm biased."
    assert poster["problem"] is None


def test_policies_have_different_outcomes(demo, session_for):
    session = session_for(Organization(id=ORGANIZATION_ID))

    def terms(name):
        found = reply_terms(current_policy(session, name), in_promotional_thread=False)
        return found.mode, found.may_mention_product, found.links_allowed

    assert terms(SMALL_TEAMS) == ("draft", True, True)
    assert terms(FOUNDERS) == ("draft", False, False)
    assert terms(HELPDESK) == ("human_written_only", False, False)
    assert terms(FREELANCE) == ("skip", False, False)
    assert terms(REMOTE) == terms(TOOLS) == ("not_confirmed", False, False)
    assert newest_proposal(session, REMOTE).status == "ready"
    assert newest_proposal(session, TOOLS) is None


def test_threads_are_in_both_feeds_and_labelled(demo, sign_in):
    reviewer = sign_in(Role.REVIEWER)
    threads = get(reviewer, "/threads", limit=100)["items"]

    assert {feed for thread in threads for feed in thread["feeds"]} == {"ranking", "fresh", "added"}
    assert {thread["status"] for thread in threads} == {"new", "saved", "dismissed"}
    for thread in threads:
        assert thread["title"] is None or thread["title"].startswith("[Demo] ")
        assert thread["url"].startswith("https://www.reddit.com/comments/demo0")
        assert thread["community"].startswith("reachdemo_")


def test_threads_have_a_history_and_scheduled_scans_are_paused(demo, sign_in, session):
    reviewer = sign_in(Role.REVIEWER)
    [entered] = get(reviewer, "/threads", entered_top_ten_within_days=30)["items"]
    assert entered["title"] == "[Demo] Do you share a mailbox with your assistant?"

    best = get(reviewer, "/threads", search="team of five")["items"][0]
    [found_by] = get(reviewer, f"/threads/{best['id']}")["found_by"]
    assert [check["position"] for check in found_by["position_history"]] == [2, 1, 1]
    assert session.scalars(select(DiscoverySettings)).one().paused


def test_visibility_covers_several_weeks(demo, sign_in):
    engines = get(sign_in(Role.ANALYST), "/visibility/engines")["engines"]
    assert len(engines) == 3
    for engine in engines:
        assert len(engine["weeks"]) == 8


def test_notifications_are_shown_but_never_emailed(demo, sign_in, owner_engine):
    assert get(sign_in(Role.ADMIN), "/notifications")["items"]
    table = Base.metadata.tables["notifications"]
    with owner_engine.connect() as connection:
        assert set(connection.scalars(select(table.c.email_due_at))) == {None}


def test_published_replies_have_a_history_and_say_they_are_demo_data(demo, sign_in):
    publisher = sign_in(Role.PUBLISHER)
    replies = get(publisher, "/published-replies")["items"]
    assert [reply["status"] for reply in replies] == ["unknown", "locked", "live"]
    details = get(publisher, f"/published-replies/{replies[-1]['id']}")
    assert details["text"].startswith("Demo reply. ")
    assert [check["upvotes"] for check in details["checks"]] == [17, 14, 3]
    assert (details["upvotes"], details["google_position"]) == (17, 1)


def test_replies_are_at_every_step_and_hold_to_the_rules(demo, sign_in):
    reviewer = sign_in(Role.REVIEWER)
    items = get(reviewer, "/replies")["items"]
    assert sorted(item["state"] for item in items) == [
        "approved",
        "pending_approval",
        "tracked",
        "tracked",
        "tracked",
        "verified",
    ]
    for item in items:
        path = f"/threads/{item['thread_id']}/reply"
        reply = get(reviewer, path)
        for draft in reply["drafts"]:
            revision = draft["revision"]
            assert revision["text"].startswith(("Demo text, not AI. ", "Demo reply. "))
            assert revision["problems"] == []
            check = revision["verification"]
            assert check["is_current"]
            # Only the drafts nobody has edited still have the place for the person's experience.
            expected = {"experience_slot"} if revision["change"] == "drafted" else set()
            failed = {one["check"] for one in check["result"]["failed_checks"]}
            assert failed == expected, revision["text"]
            if "Example Desk" in revision["text"]:
                assert reply["poster"]["disclosure"] in revision["text"]
            if reply["policy"]["mode"] == "human_written_only":
                assert (draft["kind"], revision["model"]) == ("own", None)
        workflow = get(reviewer, f"{path}/workflow")
        if item["state"] in ("pending_approval", "approved"):
            assert reply["findings"]["question"].startswith("Demo notes, not from an AI. ")
            assert workflow["current"]["blocked_by"] == []
        if item["state"] == "verified":
            assert workflow["last_closed"]["comment"].startswith("Demo comment. ")


def test_the_overview_has_open_opportunities_and_work_that_waits(demo, sign_in):
    overview = get(sign_in(Role.OWNER), "/overview")
    assert overview["opportunities"]["total"] == 4
    for thread in overview["opportunities"]["items"]:
        assert thread["reason"].startswith("Demo rating, not from an AI. ")
    waiting = {group["kind"]: group["total"] for group in overview["attention"]}
    assert waiting["replies_to_approve"] == 1
    assert "usage_near_limit" not in waiting
    publisher = get(sign_in(Role.PUBLISHER), "/overview")["attention"]
    assert [group["kind"] for group in publisher] == ["replies_to_post", "replies_to_check"]

    high = get(sign_in(Role.REVIEWER), "/threads", intent_level="high", is_opportunity=True)
    [message] = [
        item
        for item in get(sign_in(Role.ANALYST), "/notifications")["items"]
        + get(sign_in(Role.RESEARCHER), "/notifications")["items"]
        if item["kind"] == "opportunities_found"
    ]
    assert high["total"] == message["payload"]["count"]


def test_analytics_and_style_examples_show_something(demo, sign_in):
    figures = {one["name"]: one for one in get(sign_in(Role.ANALYST), "/analytics")["figures"]}
    assert (figures["approval_rate"]["numerator"], figures["approval_rate"]["denominator"]) == (
        4,
        5,
    )
    assert (figures["publishing_rate"]["numerator"], figures["replies_published"]["value"]) == (
        3,
        3,
    )
    for name in ("visits_measured", "visits_attributed", "visits_estimated", "leads_measured"):
        assert figures[name]["value"] > 0, name

    [example] = get(sign_in(Role.REVIEWER), "/style-examples")["items"]
    assert example["in_use"]
    # Visits can only be measured by a tag if the reply has the tagged link.
    assert "utm_campaign=reddit-demo000001" in example["text"]


def test_a_part_that_exists_stays_as_it_is_without_the_new_ones(
    demo, database, session, owner_engine, test_settings
):
    """A demo organization from before a part existed gets just that part."""
    with owner_engine.begin() as connection:
        connection.execute(Base.metadata.tables["reply_results"].delete())
        connection.execute(Base.metadata.tables["thread_scores"].delete())
    before = everything(owner_engine)
    add_demo(database, test_settings)
    after = everything(owner_engine)
    assert len(after["reply_results"]) == 9
    assert len(after["thread_scores"]) == 11
    assert after["reply_approvals"] == before["reply_approvals"]
    assert after["notifications"] == before["notifications"]
