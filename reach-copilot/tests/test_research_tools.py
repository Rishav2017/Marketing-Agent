"""Research tools: connecting them, signing in, reading their answers, and scans with them."""

import base64
import hashlib
import json
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlsplit

import httpx2
import pytest
from dramatiq.brokers.stub import StubBroker
from sqlalchemy import select

from reach_copilot.audit.models import AuditLog
from reach_copilot.discovery import fresh, google, ranking
from reach_copilot.errors import ApiError
from reach_copilot.jobs.broker import job_middleware
from reach_copilot.jobs.job import JobContext, declare_jobs
from reach_copilot.jobs.models import JobRun
from reach_copilot.models import Role
from reach_copilot.notifications.models import Notification
from reach_copilot.organization_data.contents import exported_columns
from reach_copilot.platforms import get_adapter
from reach_copilot.profile.models import Origin, SearchQuery
from reach_copilot.providers import calls
from reach_copilot.providers.calls import ProviderError
from reach_copilot.providers.search import Freshness
from reach_copilot.research import web
from reach_copilot.research.access import ToolAccess, open_sealed, seal
from reach_copilot.research.matching import SearchCall, choose_search, read_results, read_text
from reach_copilot.research.mcp import Tool
from reach_copilot.research.models import ResearchTool
from reach_copilot.research.search import build_research
from reach_copilot.threads.models import SearchFeed, Thread, ThreadFinding

DIALOG = "https://mcp.dialog.example/mcp"
OTHER = "https://search.example/mcp"
ISSUER = "https://login.example/apps/one"
NOW = datetime.now(UTC)
DAY, WEEK, ANY = Freshness.DAY, Freshness.WEEK, Freshness.ANY
DIALOG_TOOLS = [
    {"name": name, "inputSchema": {"type": "object", "properties": {}}}
    for name in ("discover_operations", "get_operation_schema", "execute_operation")
]
SEARCH_TOOL = {
    "name": "search_reddit",
    "inputSchema": {"properties": {"query": {}, "subreddit": {}}, "required": ["query"]},
}


def post(number, *, hours=5, **changes):
    return {
        "id": f"abc{number}",
        "title": f"Which help desk do you use? {number}",
        "author": "some_private_person",
        "subreddit": "smallbusiness",
        "created_utc": (NOW - timedelta(hours=hours)).timestamp(),
        "url": "https://i.redd.it/picture.png",
        "permalink": f"https://reddit.com/r/smallbusiness/comments/abc{number}/which/",
    } | changes


class Internet:
    """Research servers and a sign-in service. `calls` are the searches they were asked."""

    def __init__(self):
        self.tools = {DIALOG: DIALOG_TOOLS, OTHER: [SEARCH_TOOL]}
        self.tokens = {}  # Those an address accepts. One that is not here is open to everyone.
        self.posts = {DIALOG: [post(1), post(2)], OTHER: [post(3)]}
        self.broken = {}
        self.calls = []
        self.requests = []
        self.challenge = None
        self.events = False
        self.refreshes = 0

    def __call__(self, method, address, *, headers=None, body=b"", timeout=15):
        self.requests.append((method, address, headers or {}, body))
        if error := self.broken.get(address):
            raise error
        if address in self.tools:
            return self.mcp(address, headers, json.loads(body))
        return self.login(address, body)

    def mcp(self, address, headers, message):
        accepted = self.tokens.get(address)
        if accepted is not None and headers.get("Authorization") not in {
            f"Bearer {token}" for token in accepted
        }:
            return answer({}, 401, {"www-authenticate": 'Bearer error="invalid_token"'})
        method = message["method"]
        if method != "initialize":
            assert headers["Mcp-Session-Id"] == "session-1"
        if method == "notifications/initialized":
            return answer({}, 202)
        if method == "initialize":
            result = {"protocolVersion": "2025-06-18", "serverInfo": {"name": "x"}}
        elif method == "tools/list":
            result = {"tools": self.tools[address]}
        else:
            self.calls.append((address, message["params"]))
            found = self.posts[address]
            data = found if isinstance(found, dict) else {"success": True, "data": {"r": found}}
            result = {"content": [{"type": "text", "text": json.dumps(data)}]}
        reply = {"jsonrpc": "2.0", "id": message["id"], "result": result}
        if not self.events:
            return answer(reply, headers={"mcp-session-id": "session-1"})
        progress = json.dumps({"jsonrpc": "2.0", "method": "notifications/progress"})
        text = f"event: message\r\ndata: {progress}\r\n\r\ndata: {json.dumps(reply)}\r\n\r\n"
        kind = {"content-type": "text/event-stream", "mcp-session-id": "session-1"}
        return web.Answer(200, httpx2.Headers(kind), text.encode())

    def login(self, address, body):
        parts = urlsplit(address)
        if parts.path == "/.well-known/oauth-protected-resource/mcp":
            return answer({"resource": DIALOG, "authorization_servers": [ISSUER]})
        if address == "https://login.example/.well-known/oauth-authorization-server/apps/one":
            return answer(
                {
                    "issuer": ISSUER,
                    "authorization_endpoint": "https://login.example/authorize",
                    "token_endpoint": "https://login.example/token",
                    "registration_endpoint": "https://login.example/register",
                    "scopes_supported": ["openid", "email", "profile", "offline_access"],
                }
            )
        if parts.path == "/register":
            return answer({"client_id": "client-1"}, 201)
        if parts.path == "/token":
            return self.token({name: value for name, [value] in parse_qs(body.decode()).items()})
        return answer({}, 404)

    def token(self, form):
        assert form["client_id"] == "client-1"
        if form["grant_type"] == "refresh_token":
            if form["refresh_token"] != f"refresh-{self.refreshes}":
                return answer({"error": "invalid_grant"}, 400)
            self.refreshes += 1
        else:
            digest = hashlib.sha256(form["code_verifier"].encode()).digest()
            sent = base64.urlsafe_b64encode(digest).decode().rstrip("=")
            if form["code"] != "good-code" or sent != self.challenge:
                return answer({"error": "invalid_grant"}, 400)
        token = f"token-{self.refreshes}"
        self.tokens[DIALOG] = {token}
        refresh = f"refresh-{self.refreshes}"
        return answer({"access_token": token, "refresh_token": refresh, "expires_in": 3600})


def answer(value, status=200, headers=None):
    kind = {"content-type": "application/json"} | (headers or {})
    return web.Answer(status, httpx2.Headers(kind), json.dumps(value).encode())


@pytest.fixture
def internet(monkeypatch):
    internet = Internet()
    monkeypatch.setattr(web, "exchange", internet)
    monkeypatch.setattr(calls.time, "sleep", lambda _seconds: None)
    return internet


@pytest.fixture
def first(organizations):
    return organizations[0]


@pytest.fixture
def owner(client_for, first):
    return client_for(first, Role.OWNER)


def path(organization, end=""):
    return f"/api/v1/organizations/{organization.id}/research-tools{end}"


def add(client, organization, address=DIALOG, name="Dialog", **more):
    return client.post(path(organization), json={"name": name, "address": address, **more})


def problem(response):
    return response.status_code, response.json()["error"]["code"]


def start_sign_in(client, organization, internet):
    tool = add(client, organization).json()
    assert tool["needs_sign_in"]
    page = client.post(path(organization, f"/{tool['id']}/sign-in")).json()["url"]
    query = {name: value for name, [value] in parse_qs(urlsplit(page).query).items()}
    internet.challenge = query["code_challenge"]
    return tool, page, query


# Connecting


def test_a_tool_is_checked_added_tried_and_removed(internet, owner, first, session):
    internet.events = True
    added = add(owner, first)
    assert added.status_code == 201, added.text
    tool = added.json()
    assert (tool["needs_sign_in"], tool["last_worked_at"], tool["problem"]) == (False, None, None)
    assert internet.calls == []  # Adding searches nothing.

    tried = owner.post(path(first, f"/{tool['id']}/try")).json()
    assert (tried["found"], len(tried["titles"])) == (2, 2)
    assert tried["tool"]["last_worked_at"]
    assert "some_private_person" not in str(tried)

    assert problem(add(owner, first)) == (409, "already_added")
    assert owner.delete(path(first, f"/{tool['id']}")).status_code == 204
    assert owner.get(path(first)).json() == {"items": [], "provided": None}
    actions = session.scalars(select(AuditLog.action).order_by(AuditLog.number)).all()
    assert actions == ["research_tool_added", "research_tool_removed"]


@pytest.mark.parametrize(
    "address",
    [
        "http://search.example/mcp",
        "https://127.0.0.1/mcp",
        "https://10.0.0.1/mcp",
        "https://localhost/mcp",
        "https://www.reddit.com/search.json",
        "https://user:word@search.example/mcp",
        "https://search.example/mcp?key=secret",
        "search.example",
    ],
)
def test_addresses_we_may_not_ask_are_refused(internet, owner, first, address):
    assert add(owner, first, address).status_code == 422
    assert internet.requests == []


def test_a_name_that_leads_to_a_private_address_is_not_contacted(monkeypatch):
    network = web.Network(resolve=lambda _host: ["10.0.0.8"], dialer=None)
    monkeypatch.setattr(web, "NETWORK", network)
    with pytest.raises(ProviderError, match="not on the public internet"):
        web.exchange("GET", "https://search.example/mcp")


def test_what_cannot_search_is_not_added(internet, owner, first, session):
    internet.tools[OTHER] = [{"name": "create_post", "inputSchema": {"properties": {"query": {}}}}]
    assert problem(add(owner, first, OTHER)) == (422, "tool_not_usable")
    internet.tools[OTHER] = [SEARCH_TOOL]
    internet.broken[OTHER] = ProviderError("research", "It took too long.", retryable=True)
    assert problem(add(owner, first, OTHER)) == (422, "tool_not_usable")
    assert session.scalar(select(ResearchTool)) is None


def test_a_key_is_sent_to_the_tool_and_shown_to_nobody(
    internet, owner, first, session, test_settings
):
    internet.tokens[OTHER] = {"key-123456"}
    assert problem(add(owner, first, OTHER, access_key="wrong-key")) == (422, "tool_not_usable")
    added = add(owner, first, OTHER, access_key=" Bearer key-123456 ")
    assert added.status_code == 201
    tool = session.scalar(select(ResearchTool))
    assert b"key-123456" not in tool.access_encrypted
    assert open_sealed(test_settings, ToolAccess, tool.access_encrypted).token == "key-123456"
    assert "key-123456" not in added.text + owner.get(path(first)).text
    columns = {column.name for column in exported_columns(ResearchTool)}
    assert columns.isdisjoint({"access_encrypted", "sign_in_encrypted"})
    details = session.scalar(select(AuditLog.details))
    assert details == {"name": "Dialog", "host": "search.example"}


def test_the_list_has_a_limit_and_an_order(internet, owner, first):
    addresses = [f"https://search{number}.example/mcp" for number in range(6)]
    internet.tools |= dict.fromkeys(addresses, [SEARCH_TOOL])
    ids = [add(owner, first, address).json()["id"] for address in addresses[:5]]
    assert problem(add(owner, first, addresses[5])) == (409, "too_many_tools")
    listed = owner.post(path(first, f"/{ids[3]}/first")).json()["items"]
    assert [tool["id"] for tool in listed] == [ids[3], ids[0], ids[1], ids[2], ids[4]]


@pytest.mark.parametrize("role", Role)
def test_only_those_who_manage_integrations_reach_the_tools(
    internet, organizations, client_for, owner, role
):
    first, second = organizations
    tool_id = add(owner, first).json()["id"]
    client, outsider = client_for(first, role), client_for(second, Role.OWNER)
    allowed = role in (Role.OWNER, Role.ADMIN)
    assert client.get(path(first)).status_code == (200 if allowed else 403)
    assert client.post(path(first, f"/{tool_id}/try")).status_code == (200 if allowed else 403)
    assert outsider.get(path(first)).status_code == 404
    assert outsider.get(path(second)).json() == {"items": [], "provided": None}
    for end in ("try", "sign-in", "first"):
        assert outsider.post(path(second, f"/{tool_id}/{end}")).status_code == 404
    assert outsider.delete(path(second, f"/{tool_id}")).status_code == 404


# Signing in


def test_signing_in_once_lets_searches_through(internet, owner, first, session, test_settings):
    internet.tokens[DIALOG] = set()
    tool, page, query = start_sign_in(owner, first, internet)
    assert page.startswith("https://login.example/authorize?")
    assert query["redirect_uri"].endswith(f"/organizations/{first.id}/integrations/signed-in")
    assert query["code_challenge_method"] == "S256"
    assert query["scope"] == "openid offline_access"  # Not the person's name or address.
    assert query["resource"] == DIALOG

    finished = owner.post(
        path(first, "/sign-in"), json={"code": "good-code", "state": query["state"]}
    )
    assert finished.status_code == 200, finished.text
    assert finished.json()["needs_sign_in"] is False
    assert "token-0" not in finished.text
    assert owner.post(path(first, f"/{tool['id']}/try")).json()["found"] == 2

    again = {"code": "good-code", "state": query["state"]}
    assert problem(owner.post(path(first, "/sign-in"), json=again)) == (409, "sign_in_failed")
    saved = session.scalar(select(ResearchTool))
    assert saved.sign_in_encrypted is None
    assert b"token-0" not in saved.access_encrypted


def test_a_sign_in_belongs_to_the_person_who_started_it(internet, owner, first, client_for):
    internet.tokens[DIALOG] = set()
    _, _, query = start_sign_in(owner, first, internet)
    wrong = {"code": "good-code", "state": "something-else"}
    assert problem(owner.post(path(first, "/sign-in"), json=wrong)) == (409, "sign_in_failed")
    body = {"code": "good-code", "state": query["state"]}
    other = client_for(first, Role.ADMIN)
    assert problem(other.post(path(first, "/sign-in"), json=body)) == (409, "sign_in_failed")
    assert internet.tokens[DIALOG] == set()


def signed_in(session, organization, settings, **changes):
    access = ToolAccess(
        token="token-0",
        refresh_token="refresh-0",
        token_endpoint="https://login.example/token",
        client_id="client-1",
        expires_at=NOW + timedelta(hours=1),
    ).model_copy(update=changes)
    tool = ResearchTool(
        organization_id=organization.id,
        name="Dialog",
        address=DIALOG,
        position=1,
        needs_sign_in=False,
        access_encrypted=seal(settings, access),
    )
    session.add(tool)
    session.commit()
    return tool


@pytest.mark.parametrize("early", [True, False])
def test_an_ended_token_is_renewed_and_kept(internet, session, first, test_settings, early, owner):
    # Either we know that it has ended, or the tool says so.
    internet.tokens[DIALOG] = set()
    changes = {"expires_at": NOW} if early else {}
    tool = signed_in(session, first, test_settings, **changes)
    assert owner.post(path(first, f"/{tool.id}/try")).json()["found"] == 2
    session.refresh(tool)
    saved = open_sealed(test_settings, ToolAccess, tool.access_encrypted)
    assert (saved.token, saved.refresh_token) == ("token-1", "refresh-1")


def test_a_renewal_waits_for_the_one_already_running(
    internet, session, first, test_settings, owner
):
    tool = signed_in(session, first, test_settings, expires_at=NOW)
    tool_id = tool.id
    session.scalar(select(ResearchTool).where(ResearchTool.id == tool_id).with_for_update())
    response = owner.post(path(first, f"/{tool_id}/try"))
    session.rollback()
    assert problem(response) == (422, "tool_not_usable")
    assert "being renewed" in response.json()["error"]["message"]
    assert internet.refreshes == 0


def test_a_refused_renewal_asks_for_a_new_sign_in(internet, session, first, test_settings, owner):
    internet.tokens[DIALOG] = set()
    tool = signed_in(session, first, test_settings, refresh_token="refused")
    assert problem(owner.post(path(first, f"/{tool.id}/try"))) == (422, "tool_not_usable")
    [shown] = owner.get(path(first)).json()["items"]
    assert shown["needs_sign_in"] is True
    assert "Sign in again" in shown["problem"]


# Understanding tools


def test_dialog_is_asked_inside_the_subreddit_or_in_all_of_them():
    call = choose_search([Tool.model_validate(tool) for tool in DIALOG_TOOLS])
    inside = call.arguments('site:reddit.com/r/crm ("help desk" OR inbox)', WEEK, 25)
    assert inside == {
        "operation_id": "search_subreddit",
        "parameters": {
            "subreddit_name": "crm",
            "query": '"help desk" OR inbox',
            "sort": "relevance",
            "time_filter": "week",
            "limit": 25,
        },
    }
    everywhere = call.arguments("best help desk reddit", ANY, 25)["parameters"]
    assert (everywhere["subreddit_name"], everywhere["query"]) == ("all", "best help desk")
    assert everywhere["time_filter"] == "all"


def tool(name, *names, required=("query",), **more):
    properties = {given: {} for given in names}
    schema = {"properties": properties, "required": list(required)}
    return Tool.model_validate({"name": name, "inputSchema": schema, **more})


def test_the_best_read_only_search_is_chosen():
    web_search = tool("web_search", "query", "max_results")
    reddit = tool("search_reddit_posts", "query", "subreddit", "limit")
    chosen = choose_search([web_search, tool("search_users_reddit", "query"), reddit])
    assert (chosen.tool, chosen.community, chosen.limit) == (reddit.name, "subreddit", "limit")
    assert choose_search([web_search]).tool == "web_search"


@pytest.mark.parametrize(
    "unusable",
    [
        tool("search_and_reply", "query"),
        tool("delete_search", "query"),
        tool("search_reddit", "query", annotations={"readOnlyHint": False}),
        tool("search_reddit", "query", annotations={"destructiveHint": True}),
        tool("search_reddit", "query", "account", required=("query", "account")),
        tool("get_weather", "query"),
        tool("search_reddit", "place", required=()),
    ],
)
def test_a_tool_that_may_change_something_or_wants_more_is_never_used(unusable):
    assert choose_search([unusable]) is None


def test_a_search_of_the_whole_web_is_kept_to_reddit():
    call = SearchCall("web_search", query="query", limit="n", searches_reddit=False)
    assert call.arguments("best crm reddit", DAY, 9) == {
        "query": "site:reddit.com best crm",
        "n": 9,
    }
    inside = "site:reddit.com/r/crm (tool)"
    assert call.arguments(inside, DAY, 9)["query"] == inside


def test_a_tool_that_wants_to_know_the_goal_is_told():
    names = ("query", "objective")
    call = choose_search([tool("web_search", *names, required=names)])
    goal = call.arguments("site:reddit.com/r/crm (inbox)", DAY, 9)["objective"]
    assert goal == "Reddit threads in r/crm where people discuss: inbox"


def test_answers_are_read_without_authors_other_links_or_old_threads():
    found = read_results(
        [{"data": {"results": [post(1), post(1), post(2, hours=24 * 9), post(3, title="")]}}],
        WEEK,
        25,
    )
    [only] = found
    assert (only.position, only.title) == (1, "Which help desk do you use? 1")
    assert only.url.startswith("https://reddit.com/r/smallbusiness/comments/abc1")
    assert abs(only.published_at - (NOW - timedelta(hours=5))) < timedelta(seconds=1)
    assert "some_private_person" not in repr(found)


def test_other_shapes_of_answers_are_read_too():
    text = (
        "Title: Best CRM?\nURL: https://www.reddit.com/r/crm/comments/aaa1/best_crm/\n\n"
        "- [Which inbox](https://old.reddit.com/r/crm/comments/aaa2/which/), and"
        " https://example.com/r/crm/comments/aaa3/no/"
    )
    rows = [
        {"title": "Third", "permalink": "/r/crm/comments/aaa4/third/", "created_at": "2026-01-02"},
        {"title": "Not Reddit", "url": "https://example.com/"},
        {"title": "A person", "url": "https://www.reddit.com/user/someone/"},
        {"title": {"odd": 1}, "url": 7, "date": "nonsense"},
    ]
    found = read_results([text, rows, None, 5], ANY, 25)
    assert [result.title for result in found] == ["Best CRM?", "Which inbox", "Third"]
    assert found[2].published_at == datetime(2026, 1, 2, tzinfo=UTC)


# Scans


@pytest.fixture
def broker(database, redis_client):
    broker = StubBroker(middleware=job_middleware(redis_client))
    declare_jobs(broker, database, [fresh.find_fresh_threads, ranking.scan_rankings])
    return broker


@pytest.fixture
def scan(database, session, session_for, broker, first, redis_client, internet, test_settings):
    """Runs a fresh scan with real metering. Google must not be asked."""
    session.add(SearchQuery(organization_id=first.id, origin=Origin.USER, text="best crm reddit"))
    session.commit()

    def run():
        with session_for(first) as own:
            run_id = fresh.start_fresh_scan(broker, own, None).id
        session.commit()
        context = JobContext(database, broker)
        fresh.find_fresh_threads.run(context, str(first.id), str(run_id))
        session.expire_all()
        return session.get(JobRun, run_id)

    return run


@pytest.fixture
def test_environment(monkeypatch, test_settings, database, redis_client):
    """The scan code reads the settings itself, so point them at the test services."""
    monkeypatch.setattr(google, "Settings", lambda: test_settings)
    google.research_redis.cache_clear()
    google.google_search.cache_clear()
    yield
    google.research_redis.cache_clear()
    google.google_search.cache_clear()


def connect(session, organization, address, position):
    row = ResearchTool(
        organization_id=organization.id,
        name=address,
        address=address,
        position=position,
        needs_sign_in=False,
    )
    session.add(row)
    session.commit()
    return row


def test_a_scan_saves_what_the_first_tool_finds(test_environment, scan, session, first, internet):
    connect(session, first, DIALOG, 1)
    connect(session, first, OTHER, 2)
    assert scan().status == "succeeded"
    threads = session.scalars(select(Thread).order_by(Thread.external_id)).all()
    assert [thread.external_id for thread in threads] == ["abc1", "abc2"]
    assert {thread.community for thread in threads} == {"smallbusiness"}
    assert {thread.google_position for thread in threads} == {None}
    assert set(session.scalars(select(ThreadFinding.feed))) == {SearchFeed.FRESH}
    assert {address for address, _ in internet.calls} == {DIALOG}


def test_the_next_tool_takes_over_when_one_stops(test_environment, scan, session, first, internet):
    stopped = connect(session, first, DIALOG, 1)
    working = connect(session, first, OTHER, 2)
    internet.broken[DIALOG] = ProviderError("research", "It answered with error 503.")
    assert scan().status == "succeeded"
    assert session.scalars(select(Thread.external_id)).all() == ["abc3"]
    session.refresh(stopped)
    session.refresh(working)
    assert stopped.problem == "It answered with error 503."
    assert working.problem is None and working.last_worked_at


def test_people_are_told_when_no_tool_answers(
    test_environment, scan, session, first, internet, client_for
):
    client_for(first, Role.OWNER)
    connect(session, first, DIALOG, 1)
    internet.posts[DIALOG] = {"success": False, "error": "Upstream busy; retry later"}
    run = scan()
    assert (run.status, run.error_code) == ("failed", "research_tools_unavailable")
    [told] = session.scalars(select(Notification)).all()
    assert told.payload == {"service": "research_tools"}


def test_a_missing_subreddit_does_not_stop_a_scan(test_environment, scan, session, first, internet):
    row = connect(session, first, DIALOG, 1)
    internet.posts[DIALOG] = {"success": False, "error": "Subreddit r/gone not found"}
    assert scan().status == "succeeded"
    session.refresh(row)
    assert row.problem is None


def test_answers_are_not_shared_between_organizations(session, organizations, test_settings):
    scopes = set()
    for organization in organizations:
        connect(session, organization, DIALOG, 1)
        scoped = select(ResearchTool).where(ResearchTool.organization_id == organization.id)
        assert session.scalar(scoped)
    for organization in organizations:
        with google.usage_session(google.database_url(test_settings), organization.id) as own:
            scopes.add(build_research(test_settings, own, organization.id).cache_scope)
    assert len(scopes) == 2


def test_without_google_only_research_tools_can_scan(
    monkeypatch, session, session_for, first, broker, internet, owner, test_settings
):
    none = test_settings.model_copy(update={"search_provider": "none"})
    monkeypatch.setattr(google, "Settings", lambda: none)
    session.add(SearchQuery(organization_id=first.id, origin=Origin.USER, text="best crm reddit"))
    session.commit()

    def shown():
        state = owner.get(f"/api/v1/organizations/{first.id}/discovery").json()
        assert state["budget"]["kept_for_ranking"] == 0
        return state["ranking"]["can_search"], state["fresh"]["can_search"]

    assert shown() == (False, False)
    with session_for(first) as own:
        with pytest.raises(ApiError, match="No Reddit search"):
            fresh.start_fresh_scan(broker, own, None)
        own.rollback()
        with pytest.raises(ApiError, match="Google"):
            ranking.start_ranking_scan(broker, own, None)
    connect(session, first, DIALOG, 1)
    assert shown() == (False, True)


# One account for everyone


@pytest.fixture
def shared(monkeypatch, app, test_settings, organizations):
    """The second organization's tools search for everyone."""
    settings = test_settings.model_copy(
        update={"search_provider": "none", "research_organization_id": organizations[1].id}
    )
    monkeypatch.setattr(google, "Settings", lambda: settings)
    monkeypatch.setattr(app.state, "settings", settings)
    return organizations[1]


def test_one_account_searches_for_everyone(
    test_environment, shared, scan, session, first, internet, client_for
):
    row = connect(session, shared, DIALOG, 1)
    row.last_worked_at = None
    connect(session, first, OTHER, 1)  # Connected before the installation provided one.
    assert scan().status == "succeeded"
    assert {address for address, _ in internet.calls} == {DIALOG}
    found = session.scalars(select(Thread)).all()
    assert found and {thread.organization_id for thread in found} == {first.id}
    session.refresh(row)
    assert row.last_worked_at


def test_the_shared_sign_in_is_renewed_for_whoever_searches(
    test_environment, shared, scan, session, internet, test_settings
):
    row = signed_in(session, shared, test_settings, expires_at=NOW)
    before = row.access_encrypted
    internet.tokens[DIALOG] = {"token-0"}
    scan()
    session.refresh(row)
    assert row.access_encrypted != before
    assert not row.needs_sign_in


def test_others_cannot_see_or_change_the_shared_tools(
    shared, session, first, owner, client_for, internet
):
    listed = path(first)
    assert owner.get(listed).json() == {"items": [], "provided": False}
    row = connect(session, shared, DIALOG, 1)
    answer = owner.get(listed)
    assert answer.json() == {"items": [], "provided": True}
    for method, end in [
        ("POST", ""),
        ("POST", "/sign-in"),
        ("POST", f"/{row.id}/sign-in"),
        ("POST", f"/{row.id}/try"),
        ("POST", f"/{row.id}/first"),
        ("DELETE", f"/{row.id}"),
    ]:
        body = {"name": "Mine", "address": OTHER} if not end else {"code": "a", "state": "b"}
        refused = owner.request(method, path(first, end), json=body)
        assert problem(refused) == (403, "tools_provided"), end
    assert internet.calls == []

    admin = client_for(shared, Role.OWNER)
    [tool] = admin.get(path(shared)).json()["items"]
    assert tool["id"] == str(row.id)
    assert admin.post(path(shared, f"/{row.id}/try")).status_code == 200


def test_answers_from_the_shared_account_are_remembered_apart(
    shared, session, organizations, test_settings
):
    connect(session, shared, DIALOG, 1)
    settings = google.Settings()
    scopes = set()
    for organization in organizations:
        with google.usage_session(google.database_url(settings), organization.id) as own:
            scopes.add(build_research(settings, own, organization.id).cache_scope)
    assert len(scopes) == 2


# Whole threads


def test_a_threads_text_is_read_and_loses_its_names():
    comments = [
        {
            "author": "quiet_harbor",
            "body": "We built ours.",
            "replies": [{"author": "x y", "body": "Thanks quiet_harbor", "replies": []}],
        },
        {"author": "gone", "body": "[deleted]"},
    ]
    post = {"id": "abc1", "selftext": "Which tool?", "author": "asker_one"}
    answered = [{"success": True, "data": {"submission": post, "comments": comments}}]
    found = read_text(answered, "abc1")
    assert found.post == "Which tool?"
    assert "quiet_harbor" not in repr(found)
    clean_post, clean_comments = get_adapter("reddit").clean_paste(found.post, found.comments)
    assert clean_post == "Which tool?"
    assert "We built ours." in clean_comments
    assert "quiet_harbor" not in clean_comments
    assert "[deleted]" not in clean_comments and "asker_one" not in clean_comments


@pytest.mark.parametrize(
    "answered",
    [
        [],
        ["text"],
        [{"data": {"submission": {"id": "other", "selftext": "Hello"}}}],
        [{"data": {"submission": {"id": "abc1", "selftext": ""}}}],
        [{"data": {"submission": {"id": "abc1", "selftext": "[removed]"}}}],
    ],
)
def test_a_thread_without_its_own_text_gives_nothing(answered):
    assert read_text(answered, "abc1") is None


def test_the_first_tool_that_can_read_threads_is_asked(internet, session, first, test_settings):
    connect(session, first, OTHER, 1)
    connect(session, first, DIALOG, 2)
    post = {"id": "abc1", "selftext": "Which tool?"}
    internet.posts[DIALOG] = {"success": True, "data": {"submission": post, "comments": []}}
    with google.usage_session(google.database_url(test_settings), first.id) as own:
        reader = build_research(test_settings, own, first.id)
    assert reader.read_thread("abc1").post == "Which tool?"
    [(address, asked)] = internet.calls
    assert address == DIALOG
    assert asked["arguments"]["operation_id"] == "fetch_comments"
    internet.posts[DIALOG] = {"success": False, "error": "Submission not found"}
    assert reader.read_thread("abc1") is None
