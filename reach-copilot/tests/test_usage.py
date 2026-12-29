import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import httpx2
import pytest
from pydantic import BaseModel, SecretStr, ValidationError
from sqlalchemy import func, select, update
from sqlalchemy.exc import DBAPIError

from reach_copilot.audit.models import AuditLog
from reach_copilot.discovery import google
from reach_copilot.jobs.broker import build_broker
from reach_copilot.jobs.job import JobContext
from reach_copilot.models import Role
from reach_copilot.notifications.models import Notification
from reach_copilot.policies.jobs import propose_policy
from reach_copilot.providers import calls
from reach_copilot.providers.ai_engines import EngineName
from reach_copilot.providers.calls import ProviderError
from reach_copilot.providers.fakes import FakeAIEngine, FakeEmbeddings, FakeLLMClient
from reach_copilot.providers.llm import LLM, LLMError, Purpose, TokenUsage
from reach_copilot.providers.metered_search import SearchBudgetUsedUp
from reach_copilot.providers.uses import Attempt
from reach_copilot.providers.voyage import VoyageEmbeddings
from reach_copilot.settings import Settings
from reach_copilot.tenancy import organization_session
from reach_copilot.usage import costs, metered
from reach_copilot.usage.config import Plans, plans, prices
from reach_copilot.usage.limits import HOLD_FOR, LimitReached, check_limit
from reach_copilot.usage.metered import metered_embeddings, metered_engines, metered_llm
from reach_copilot.usage.meters import Meter
from reach_copilot.usage.models import ActiveDay, Operation, UsageHold, UsageRecord
from reach_copilot.usage.set_plan import change_plan, main
from reach_copilot.visibility.models import BuyerQuestion
from reach_copilot.visibility.runs import start_weekly_visibility_checks

TODAY = date(2026, 12, 28)


class Answer(BaseModel):
    text: str


@pytest.fixture(autouse=True)
def no_waiting(monkeypatch):
    monkeypatch.setattr(calls.time, "sleep", lambda seconds: None)


@pytest.fixture
def first(organizations):
    return organizations[0]


@pytest.fixture
def second(organizations):
    return organizations[1]


def ask(session, *replies, purpose=Purpose.SCORING, model="claude-opus-5-6"):
    llm = metered_llm(session, LLM(FakeLLMClient(replies), default_model=model))
    return llm.generate(
        purpose=purpose, instructions="Do it", untrusted_content="text", output_type=Answer
    )


def records(session, organization):
    session.rollback()
    return session.scalars(
        select(UsageRecord)
        .where(UsageRecord.organization_id == organization.id)
        .order_by(UsageRecord.created_at)
    ).all()


def add_records(session, organization, count=1, operation=Operation.AI, **values):
    values = {"purpose": "scoring", "model": "m", "quantity": 1, "succeeded": True} | values
    session.add_all(
        UsageRecord(organization_id=organization.id, operation=operation, **values)
        for _ in range(count)
    )
    session.commit()


def view(client, organization):
    response = client.get(f"/api/v1/organizations/{organization.id}/usage")
    assert response.status_code == 200, response.text
    return response.json()


def limit_view(client, organization, meter):
    [found] = [item for item in view(client, organization)["limits"] if item["meter"] == meter]
    return found


# Prices


@pytest.mark.parametrize(
    ("model", "usage", "cost"),
    [
        ("claude-opus-5-6", TokenUsage(1_000_000, 100_000), "6"),
        ("claude-haiku-5-5", TokenUsage(100_000, 1_000_000), "0.51"),
        ("claude-haiku-5-5", TokenUsage(100_001, 0), "0.0500005"),
        ("claude-haiku-4-5-20251001", TokenUsage(1_000_000, 0), "1"),
        ("voyage-4", TokenUsage(1_000_000), "0.06"),
        ("claude-opus-5-6", TokenUsage(), "0"),
        ("claude-opus-5-6", None, None),
        ("nobody-knows", TokenUsage(5, 5), None),
        ("nobody-knows", None, None),
        ("fake-model", None, "0"),
    ],
)
def test_costs(model, usage, cost):
    found = prices(Settings()).cost((Attempt(model, usage),), TODAY)
    assert found == (None if cost is None else Decimal(cost))


def test_each_request_is_priced_on_its_own():
    attempts = (Attempt("claude-haiku-5-5", TokenUsage(60_000)),) * 2
    assert prices(Settings()).cost(attempts, TODAY) == Decimal("0.012")


def test_a_new_price_counts_from_its_day(monkeypatch, tmp_path):
    file = tmp_path / "prices.toml"
    file.write_text(
        '[[prices]]\nmodel = "m"\nsince = 2026-01-01\ninput = 1\n'
        '[[prices]]\nmodel = "m"\nsince = 2026-06-01\ninput = 2\n'
    )
    monkeypatch.setenv("REACH_PRICES_FILE", str(file))
    million = (Attempt("m", TokenUsage(1_000_000)),)

    found = [
        prices(Settings()).cost(million, day)
        for day in (date(2025, 12, 31), date(2026, 5, 31), date(2026, 6, 1))
    ]

    assert found == [None, 1, 2]


# Recording


def test_ai_work_is_recorded_with_its_cost(session, session_for, first, second):
    result = ask(session_for(first), Answer(text="Fine"))

    [record] = records(session, first)
    assert (record.operation, record.purpose, record.model) == ("ai", "scoring", "claude-opus-5-6")
    assert record.input_tokens == result.usage.input_tokens
    assert record.output_tokens == result.usage.output_tokens
    expected = Decimal(result.usage.input_tokens * 4 + result.usage.output_tokens * 20) / 1_000_000
    assert (record.cost_usd, record.succeeded, record.quantity) == (expected, True, 1)
    assert records(session, second) == []


def test_failed_attempts_are_paid_for_too(session, session_for, first):
    with pytest.raises(LLMError) as error:
        ask(session_for(first), "bad", "bad", "bad")

    [record] = records(session, first)
    assert not record.succeeded
    assert record.input_tokens == error.value.usage.input_tokens > 0
    assert record.cost_usd > 0


def test_a_refusal_with_tokens_and_an_error_without_any(session, session_for, first):
    own = session_for(first)
    refused = LLMError("refused", model="claude-opus-5-6", usage=TokenUsage(1000, 10))
    with pytest.raises(LLMError):
        ask(own, refused)
    with pytest.raises(LLMError):
        ask(own, ProviderError("llm", "answered with status 400"))

    paid, free = records(session, first)
    assert (paid.input_tokens, paid.cost_usd) == (1000, Decimal("0.0042"))
    assert (free.input_tokens, free.cost_usd) == (0, 0)


def test_a_timeout_has_an_unknown_cost_but_keeps_known_tokens(session, session_for, first):
    timeout = ProviderError("llm", "timed out", retryable=True, cost_unknown=True)
    ask(session_for(first), timeout, Answer(text="Fine"))

    [record] = records(session, first)
    assert record.succeeded and record.input_tokens > 0
    assert record.cost_usd is None


def test_work_that_is_killed_is_still_recorded(session, session_for, first):
    class Killed(BaseException):
        pass

    class Client:
        def complete(self, request, *, timeout):
            raise Killed

    with pytest.raises(Killed):
        metered_llm(session_for(first), LLM(Client(), default_model="m")).generate(
            purpose=Purpose.SCORING, instructions="", untrusted_content="", output_type=Answer
        )

    [record] = records(session, first)
    assert (record.succeeded, record.input_tokens, record.cost_usd) == (False, None, None)


def test_a_rollback_keeps_the_record(session, session_for, first):
    own = session_for(first)
    own.add(BuyerQuestion(text="Lost?"))
    own.flush()
    ask(own, Answer(text="Fine"))
    own.rollback()

    assert len(records(session, first)) == 1
    assert session.scalar(select(func.count(BuyerQuestion.id))) == 0


def test_recording_never_breaks_the_work(session, session_for, first, monkeypatch):
    def fail(*args):
        raise ZeroDivisionError

    monkeypatch.setattr(metered, "usage_session", fail)
    assert ask(session_for(first), Answer(text="Fine")).output.text == "Fine"

    monkeypatch.undo()
    monkeypatch.setattr(metered, "warn_if_near_limit", fail)
    assert ask(session_for(first), Answer(text="Fine")).output.text == "Fine"
    assert len(records(session, first)) == 1


def test_embeddings_are_recorded(session, session_for, first):
    embeddings = metered_embeddings(session_for(first), FakeEmbeddings())
    embeddings.embed(["two words", "one"])
    embeddings.embed_query("question")

    assert [(r.operation, r.input_tokens) for r in records(session, first)] == [
        ("embedding", 3),
        ("embedding", 1),
    ]


def test_voyage_tokens_are_priced(session, session_for, first):
    def answer(request):
        data = [{"index": 0, "embedding": [0.0] * 1024}]
        return httpx2.Response(200, json={"data": data, "usage": {"total_tokens": 1000}})

    def refuse(request):
        return httpx2.Response(401)

    def slow(request):
        raise httpx2.ReadTimeout("slow")

    for handle in (answer, refuse, slow):
        provider = VoyageEmbeddings(SecretStr("key"), transport=httpx2.MockTransport(handle))
        try:
            metered_embeddings(session_for(first), provider).embed(["text"])
        except ProviderError:
            pass

    assert [(r.succeeded, r.cost_usd) for r in records(session, first)] == [
        (True, Decimal("0.00006")),
        (False, 0),
        (False, None),
    ]


def test_visibility_checks_are_recorded(session, session_for, first):
    [engine] = metered_engines(session_for(first), [FakeAIEngine(EngineName.GEMINI)])
    assert engine.name == "gemini" and engine.ask("Best CRM?").text

    [record] = records(session, first)
    assert (record.operation, record.model, record.cost_usd) == (
        "visibility_check",
        "fake-model",
        0,
    )


def test_the_existing_jobs_are_metered(session, first, client_for, app):
    owner = client_for(first, Role.OWNER)
    address = f"/api/v1/organizations/{first.id}/policies/saas/proposals"
    proposal = owner.post(address, json={"rules_text": "Be kind."}).json()

    propose_policy.run(
        JobContext(app.state.engine, app.state.broker), str(first.id), proposal["id"]
    )

    [record] = records(session, first)
    assert (record.operation, record.purpose) == ("ai", "policy")


# Searches


@pytest.fixture
def google_search(monkeypatch, test_settings, redis_client, database):
    monkeypatch.setenv("REACH_DATABASE_URL", str(test_settings.database_url))
    monkeypatch.setenv("REACH_REDIS_URL", str(test_settings.redis_url))
    google.google_search.cache_clear()
    yield google.google_search
    google.google_search.cache_clear()


def test_the_plan_sets_the_search_budget(session, first, second, limits, google_search):
    limits(searches=2)
    search = google_search().search
    for query in ("one", "two", "two"):
        search(first.id, query)

    with pytest.raises(SearchBudgetUsedUp) as error:
        search(first.id, "three")

    assert error.value.limit == 2
    # The repeated search came from the cache, and the refused one was never made.
    assert [record.quantity for record in records(session, first)] == [1, 1]
    search(second.id, "four")


def test_the_setting_caps_every_plan(first, client_for, monkeypatch):
    monkeypatch.setenv("REACH_SEARCH_MONTHLY_BUDGET", "7")
    assert limit_view(client_for(first, Role.OWNER), first, "searches")["limit"] == 7


# Limits


def test_new_work_is_refused_at_the_limit(session, session_for, first, second, limits):
    limits(ai_analyses=3)
    add_records(session, first, 2)
    add_records(session, first, 5, succeeded=False)
    add_records(session, first, 5, purpose="drafting")
    own = session_for(first)

    with pytest.raises(LimitReached) as error:
        check_limit(own, Meter.AI_ANALYSES, 2)
    assert (error.value.status, error.value.code) == (402, "plan_limit_reached")
    check_limit(own, Meter.AI_ANALYSES)
    with pytest.raises(LimitReached):
        check_limit(own, Meter.AI_ANALYSES)
    check_limit(session_for(second), Meter.AI_ANALYSES, 3)


def test_work_from_earlier_months_does_not_count(session, session_for, first, limits):
    limits(drafts=1)
    add_records(session, first, purpose="drafting")
    session.execute(update(UsageRecord).values(created_at=datetime.now(UTC) - timedelta(days=32)))
    session.commit()

    check_limit(session_for(first), Meter.DRAFTS)


def test_requests_at_the_same_moment_cannot_pass_the_limit(database, first, limits):
    limits(drafts=5)
    organization_id = first.id

    def attempt(_):
        try:
            with organization_session(database, organization_id) as own:
                check_limit(own, Meter.DRAFTS)
            return True
        except LimitReached:
            return False

    with ThreadPoolExecutor(8) as pool:
        passed = list(pool.map(attempt, range(20)))

    assert passed.count(True) == 5


def test_finished_work_replaces_its_hold(session, session_for, first, limits):
    limits(ai_analyses=4)
    own = session_for(first)
    check_limit(own, Meter.AI_ANALYSES, 2)
    ask(own, Answer(text="1"))
    ask(own, Answer(text="2"))

    check_limit(own, Meter.AI_ANALYSES, 2)
    with pytest.raises(LimitReached):
        check_limit(own, Meter.AI_ANALYSES)


def test_a_hold_whose_work_never_came_ends(session, session_for, first, limits):
    limits(drafts=1)
    check_limit(session_for(first), Meter.DRAFTS)
    session.execute(update(UsageHold).values(created_at=datetime.now(UTC) - HOLD_FOR))
    session.commit()

    check_limit(session_for(first), Meter.DRAFTS)
    assert session.scalar(select(func.count(UsageHold.id))) == 1


def test_running_work_finishes_past_the_limit(session, session_for, first, limits):
    limits(ai_analyses=1)
    add_records(session, first, 3)
    assert ask(session_for(first), Answer(text="Fine")).output.text == "Fine"


def test_people_are_warned_once_at_80_and_at_100_percent(
    session, session_for, first, client_for, limits
):
    limits(ai_analyses=5)
    owner = client_for(first, Role.OWNER)
    client_for(first, Role.ANALYST)
    own = session_for(first)

    def warned():
        session.rollback()
        rows = session.scalars(select(Notification).order_by(Notification.created_at)).all()
        assert {row.user_id for row in rows} <= {owner.user_id}
        return [row.payload["percent_used"] for row in rows]

    seen = []
    for _ in range(6):
        ask(own, Answer(text="Fine"))
        seen.append(warned())
    with pytest.raises(LimitReached):
        check_limit(own, Meter.AI_ANALYSES)

    assert seen == [[], [], [], [80], [80, 100], [80, 100]]
    assert warned() == [80, 100]


def test_endpoints_answer_402_and_start_nothing(session, first, client_for, limits):
    limits(ai_analyses=0, visibility_checks=2, members=1)
    owner = client_for(first, Role.OWNER)
    base = f"/api/v1/organizations/{first.id}"
    owner.patch(f"{base}/product", json={"version": 0, "product_name": "Acme"})
    owner.post(f"{base}/visibility/questions", json={"items": ["One?"]})

    refused = [
        owner.post(f"{base}/policies/saas/proposals", json={"rules_text": "Be kind."}),
        owner.post(f"{base}/profile-suggestion", json={"website_url": "http://acme.com"}),
        owner.post(f"{base}/visibility/questions/suggest"),
        owner.post(f"{base}/visibility/runs"),
        owner.post(f"{base}/invitations", json={"email": "new@example.com", "roles": ["analyst"]}),
    ]

    assert [(r.status_code, r.json()["error"]["code"]) for r in refused] == [
        (402, "plan_limit_reached")
    ] * 5
    assert owner.get(f"{base}/profile-suggestion").json() is None
    assert owner.get(f"{base}/visibility/engines").json() == {"engines": []}
    assert owner.get(f"{base}/invitations").json()["total"] == 0
    # An empty rules page needs no AI.
    empty = owner.post(f"{base}/policies/saas/proposals", json={"rules_text": ""})
    assert empty.status_code != 402


def test_weekly_checks_skip_organizations_at_their_limit(
    session, first, second, limits, app, redis_client
):
    limits(visibility_checks=3)
    for organization, count in ((first, 1), (second, 2)):
        session.add_all(
            BuyerQuestion(organization_id=organization.id, text=f"{n}?") for n in range(count)
        )
    session.commit()

    broker = build_broker(redis_client)
    start_weekly_visibility_checks.run(JobContext(app.state.engine, broker), "2026-W53")

    [message] = redis_client.hvals("dramatiq:default.msgs")
    assert str(first.id).encode() in message


def test_stored_sources_count_against_the_plan(first, client_for, limits):
    limits(knowledge_bytes=10)
    owner = client_for(first, Role.OWNER)
    address = f"/api/v1/organizations/{first.id}/knowledge/sources/text"
    assert owner.post(address, json={"name": "A", "text": "12345678"}).status_code == 201

    refused = owner.post(address, json={"name": "B", "text": "123"})

    assert (refused.status_code, refused.json()["error"]["code"]) == (402, "plan_limit_reached")
    assert limit_view(owner, first, "knowledge_bytes")["used"] == 8


# Plans


def test_an_organization_can_get_another_plan(session, session_for, first, second, client_for):
    owner = client_for(first, Role.OWNER)
    assert view(owner, first)["plan"] == {"code": "starter", "name": "Starter"}

    own = session_for(first)
    change_plan(own, "growth")
    own.commit()

    assert view(owner, first)["plan"] == {"code": "growth", "name": "Growth"}
    assert limit_view(owner, first, "drafts")["limit"] == 1000
    entry = session.scalars(select(AuditLog).where(AuditLog.action == "plan_changed")).one()
    assert entry.details == {"old_plan": "starter", "new_plan": "growth"}
    assert view(client_for(second, Role.OWNER), second)["plan"]["code"] == "starter"
    with pytest.raises(ValueError):
        change_plan(own, "free")


def test_the_plan_command(session, first, monkeypatch, test_settings, capsys):
    monkeypatch.setenv("REACH_DATABASE_URL", str(test_settings.database_url))
    main([str(first.id), "growth"])
    session.refresh(first)
    assert first.plan == "growth" and "growth" in capsys.readouterr().out
    with pytest.raises(SystemExit):
        main([str(uuid.uuid4()), "growth"])


def test_a_plan_that_was_removed_becomes_the_default(session, first, client_for):
    first.plan = "gone"
    session.commit()
    assert view(client_for(first, Role.OWNER), first)["plan"]["code"] == "starter"


def test_plan_files():
    found = plans(Settings())
    starter = found.plans["starter"]
    assert (starter.price_in("IN").currency, starter.price_in("DE").currency) == ("INR", "USD")
    assert 19 <= starter.price_in("US").per_month <= 39
    good = found.model_dump()
    del good["plans"]["starter"]["limits"][Meter.DRAFTS]
    with pytest.raises(ValidationError, match="limits are missing: drafts"):
        Plans.model_validate(good)
    with pytest.raises(ValidationError, match="default plan"):
        Plans(default="gone", plans=found.plans)


# The plan, for owners


def plan_file(monkeypatch, tmp_path):
    file = tmp_path / "plans.toml"
    limits = "\n".join(f"{meter} = 7" for meter in Meter)
    file.write_text(
        f"""default = "only"
[plans.only]
name = "Only"
[plans.only.prices]
IN = {{ currency = "INR", per_month = 450 }}
default = {{ currency = "EUR", per_month = 12.5 }}
[plans.only.limits]
{limits}
"""
    )
    monkeypatch.setenv("REACH_PLANS_FILE", str(file))


def test_owners_see_the_plan_with_the_prices_of_the_file(first, client_for, monkeypatch, tmp_path):
    plan_file(monkeypatch, tmp_path)
    address = f"/api/v1/organizations/{first.id}/usage/plan"
    found = client_for(first, Role.OWNER).get(address).json()
    assert (found["code"], found["name"], found["contact_email"]) == ("only", "Only", None)
    assert found["prices"] == [
        {"country": None, "currency": "EUR", "per_month": "12.5"},
        {"country": "IN", "currency": "INR", "per_month": "450"},
    ]
    assert [item["meter"] for item in found["limits"]] == list(Meter)
    assert {item["limit"] for item in found["limits"]} == {7}

    monkeypatch.setenv("REACH_CONTACT_EMAIL", "plans@example.com")
    found = client_for(first, Role.OWNER).get(address).json()
    assert found["contact_email"] == "plans@example.com"


@pytest.mark.parametrize("role", list(Role))
def test_only_owners_see_the_plan(first, second, client_for, role):
    address = f"/api/v1/organizations/{first.id}/usage/plan"
    assert client_for(first, role).get(address).status_code == (200 if role is Role.OWNER else 403)
    assert client_for(second, role).get(address).status_code == 404


# The report


def test_this_month_by_day_and_operation(session, first, second, client_for):
    now = datetime.now(UTC)
    add_records(
        session, first, 2, model="a", cost_usd=Decimal("0.5"), input_tokens=10, output_tokens=1
    )
    add_records(session, first, 1, model="a", succeeded=False, input_tokens=5, output_tokens=0)
    add_records(session, first, 1, Operation.SEARCH, purpose=None, model="serper", quantity=3)
    add_records(session, first, 1, model="old", created_at=now - timedelta(days=32))
    add_records(session, second, 1, model="theirs", cost_usd=Decimal(9))

    found = view(client_for(first, Role.ADMIN), first)

    assert (Decimal(found["total"]["estimated_cost_usd"]), found["total"]["unknown_cost"]) == (1, 2)
    [day] = found["by_day"]
    assert day["day"] == now.date().isoformat()
    assert (day["searches"], day["ai_analyses"], day["drafts"], day["unknown_cost"]) == (3, 2, 0, 2)
    ai, search = found["by_operation"]
    assert (ai["count"], ai["failed"], ai["input_tokens"], ai["output_tokens"]) == (3, 1, 25, 2)
    assert (search["model"], search["count"], search["purpose"]) == ("serper", 3, None)
    assert found["active_members"] == 1
    assert found["month"] == f"{now:%Y-%m}"


@pytest.mark.parametrize("role", list(Role))
def test_only_those_who_manage_limits_see_usage(first, second, client_for, role):
    address = f"/api/v1/organizations/{first.id}/usage"
    allowed = role in (Role.OWNER, Role.ADMIN)
    assert client_for(first, role).get(address).status_code == (200 if allowed else 403)
    assert client_for(second, role).get(address).status_code == 404


def test_active_members_count_once(session, first, client_for):
    clients = [client_for(first, Role.OWNER), client_for(first, Role.ANALYST)]
    for client in clients * 2:
        client.get(f"/api/v1/organizations/{first.id}")

    assert view(clients[0], first)["active_members"] == 2
    assert session.scalar(select(func.count(ActiveDay.id))) == 2


@pytest.mark.parametrize(
    "row",
    [
        lambda: UsageRecord(operation="ai", model="m", quantity=1, succeeded=True),
        lambda: UsageHold(meter="drafts", amount=1),
    ],
)
def test_organizations_cannot_reach_each_others_usage(
    session, session_for, first, second, client_for, row
):
    client_for(first, Role.OWNER).get(f"/api/v1/organizations/{first.id}")
    theirs = row()
    theirs.organization_id = first.id
    session.add(theirs)
    session.commit()

    own = session_for(second)
    for table in (UsageRecord, UsageHold, ActiveDay):
        assert own.execute(select(func.count()).select_from(table.__table__)).scalar_one() == 0
    with pytest.raises(DBAPIError):
        own.execute(
            UsageHold.__table__.insert().values(
                id=uuid.uuid4(), organization_id=first.id, meter="drafts", amount=1
            )
        )


def test_the_cost_command(session, first, second, monkeypatch, test_settings, capsys):
    monkeypatch.setenv("REACH_DATABASE_URL", str(test_settings.database_url))
    add_records(session, first, 2, cost_usd=Decimal("0.60"))
    add_records(session, second, cost_usd=Decimal("2"))
    add_records(session, second, operation=Operation.EMBEDDING, cost_usd=Decimal("0.5"))
    add_records(session, second, cost_usd=None)
    add_records(session, second, operation=Operation.SEARCH, quantity=3, cost_usd=None)
    add_records(session, first, created_at=datetime.now(UTC) - timedelta(days=9), cost_usd=100)

    costs.main(["--days", "7"])

    out = capsys.readouterr().out
    _title, _headings, *rows, total = out.splitlines()
    assert [row.split() for row in rows] == [
        [str(second.id), "2.00", "0.50", "0.00", "2.50", "1", "3"],
        [str(first.id), "1.20", "0.00", "0.00", "1.20", "0", "0"],
    ]
    assert total == "2 organizations, 3.70 in all"
    assert first.name not in out and second.name not in out
    with pytest.raises(SystemExit):
        costs.main(["--days", "0"])
