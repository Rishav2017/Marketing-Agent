import time
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from fastapi_users.password import PasswordHelper
from redis import Redis
from starlette.requests import Request

from reach_copilot.auth import limits
from reach_copilot.auth.limits import DEVICE_COOKIE
from reach_copilot.client_address import client_address
from reach_copilot.errors import ApiError
from reach_copilot.models import User
from reach_copilot.rate_limits import Limit, RateLimiter, limit, minutes, too_many_requests
from reach_copilot.settings import Settings

AUTH = "/api/v1/auth"
EMAIL = "ann@example.com"
PASSWORD = "correct horse battery"
PROXY = "10.0.0.5"
RULE = Limit("test", 3, minutes(1))


@pytest.fixture
def limiter(redis_client):
    return RateLimiter(redis_client, "secret")


def refused(limiter, *uses):
    try:
        limiter.take(*uses)
    except ApiError as error:
        assert error.status == 429
        return True
    return False


# Counting


def test_each_person_has_their_own_count(limiter):
    assert [refused(limiter, (RULE, "ann")) for _ in range(4)] == [False] * 3 + [True]
    assert not refused(limiter, (RULE, "bob"))
    assert not refused(limiter, (Limit("other", 3, minutes(1)), "ann"))


def test_requests_at_the_same_moment_cannot_pass_together(limiter):
    with ThreadPoolExecutor(10) as pool:
        results = list(pool.map(lambda _: refused(limiter, (RULE, "ann")), range(40)))

    assert results.count(False) == 3


def test_a_count_ends_even_when_refused_requests_continue(limiter):
    short = Limit("short", 1, timedelta(milliseconds=300))
    assert not refused(limiter, (short, "ann"))

    deadline = time.monotonic() + 5
    while refused(limiter, (short, "ann")):
        assert time.monotonic() < deadline
        time.sleep(0.02)


def test_a_refused_request_uses_up_no_other_limit(limiter):
    used_up = Limit("used-up", 1, minutes(1))
    limiter.take((used_up, "ann"))

    for _ in range(5):
        assert refused(limiter, (RULE, "ann"), (used_up, "ann"))

    assert [refused(limiter, (RULE, "ann")) for _ in range(4)] == [False] * 3 + [True]


def test_the_longest_wait_is_reported(limiter):
    for rule in (Limit("long", 1, minutes(30)), Limit("quick", 1, minutes(1))):
        limiter.take((rule, "ann"))

    with pytest.raises(ApiError) as error:
        limiter.take((Limit("long", 1, minutes(30)), "ann"), (Limit("quick", 1, minutes(1)), "ann"))

    assert 1790 <= int(error.value.headers["Retry-After"]) <= 1800
    assert "30 minutes" in error.value.message


@pytest.mark.parametrize(
    ("seconds", "wait"),
    [(1, "a minute"), (60, "a minute"), (61, "2 minutes"), (3599, "an hour"), (7000, "2 hours")],
)
def test_the_message_says_how_long_to_wait(seconds, wait):
    assert too_many_requests(seconds).message.endswith(f"try again in {wait}.")


def test_the_dependency_counts_whoever_it_is_told_to(app):
    def team(team: str) -> str:
        return team

    @app.get("/ideas", dependencies=[limit("ideas", 1, per=minutes(1), by=team)])
    def ideas() -> None: ...

    client = TestClient(app)

    assert client.get("/ideas?team=a").status_code == 200
    response = client.get("/ideas?team=a")
    assert response.status_code == 429
    assert response.json()["error"]["code"] == "too_many_requests"
    assert 0 < int(response.headers["retry-after"]) <= 60
    assert client.get("/ideas?team=b").status_code == 200


# Client addresses


def address(peer, *forwarded, proxies="10.0.0.0/8"):
    app = FastAPI()
    app.state.settings = Settings(trusted_proxies=proxies)
    headers = [(b"x-forwarded-for", value.encode()) for value in forwarded]
    client = (peer, 1234) if peer else None
    return client_address(
        Request({"type": "http", "app": app, "client": client, "headers": headers})
    )


@pytest.mark.parametrize(
    ("peer", "forwarded", "expected"),
    [
        # A client that connects directly cannot choose its address.
        ("192.0.2.1", ["198.51.100.9"], "192.0.2.1"),
        (PROXY, [], PROXY),
        (PROXY, ["192.0.2.1"], "192.0.2.1"),
        # Only the last address was added by our proxy. The client wrote the others.
        (PROXY, ["198.51.100.9, 192.0.2.1"], "192.0.2.1"),
        (PROXY, ["198.51.100.9", "192.0.2.1"], "192.0.2.1"),
        (PROXY, ["10.9.9.9, 192.0.2.1"], "192.0.2.1"),
        # Two proxies of ours.
        (PROXY, ["198.51.100.9, 192.0.2.1, 10.0.0.6"], "192.0.2.1"),
        (PROXY, ["192.0.2.1, junk"], PROXY),
        (PROXY, [""], PROXY),
        ("::ffff:10.0.0.5", ["::ffff:192.0.2.1"], "192.0.2.1"),
        # One IPv6 network counts as one client.
        ("2001:db8:1:2:3:4:5:6", [], "2001:db8:1:2::/64"),
        (None, ["192.0.2.1"], "unknown"),
    ],
)
def test_client_address(peer, forwarded, expected):
    assert address(peer, *forwarded) == expected


def test_no_proxy_is_trusted_by_default():
    assert Settings().trusted_proxies == ()
    assert address("127.0.0.1", "192.0.2.1", proxies="") == "127.0.0.1"


# Accounts


@pytest.fixture
def app(app):
    app.state.settings = app.state.settings.model_copy(
        update={"trusted_proxies": Settings(trusted_proxies="10.0.0.0/8").trusted_proxies}
    )
    return app


@pytest.fixture
def person(session):
    user = User(email=EMAIL, hashed_password=PasswordHelper().hash(PASSWORD), is_verified=True)
    session.add(user)
    session.commit()


@pytest.fixture
def browser(app):
    """`browser("192.0.2.1")` is a new browser at that address, behind our proxy."""

    def open_browser(ip="192.0.2.1"):
        headers = {"Origin": "http://localhost:3000", "X-Forwarded-For": ip}
        return TestClient(app, client=(PROXY, 1234), headers=headers)

    return open_browser


def sign_in(client, password=PASSWORD, email=EMAIL):
    return client.post(f"{AUTH}/sign-in", json={"email": email, "password": password})


def ask(client, path, email=EMAIL):
    body = {"email": email, "password": PASSWORD, "organization_name": "Acme"}
    return client.post(f"{AUTH}/{path}", json=body)


def test_guessing_is_stopped_and_looks_the_same_for_any_address(person, browser):
    answers = []
    for ip, email in (("192.0.2.1", EMAIL), ("192.0.2.2", "nobody@example.com")):
        client = browser(ip)
        assert [sign_in(client, "wrong", email).status_code for _ in range(10)] == [401] * 10
        # Even the right password is refused now, so a guess learns nothing.
        response = sign_in(client, PASSWORD, email.upper())
        assert 0 < int(response.headers["retry-after"]) <= 900
        answers.append((response.status_code, response.json()["error"]["message"]))

    assert answers[0] == answers[1]
    assert answers[0][0] == 429
    # The person at another address is not affected.
    assert sign_in(browser("192.0.2.3")).status_code == 204


def test_a_made_up_forwarded_address_does_not_avoid_or_poison_limits(person, browser):
    victim, attacker = "192.0.2.1", "198.51.100.9"
    statuses = [
        sign_in(browser(f"203.0.113.{i}, {victim}, {attacker}"), "wrong").status_code
        for i in range(11)
    ]

    assert statuses == [401] * 10 + [429]
    assert sign_in(browser(victim)).status_code == 204


def test_one_client_cannot_try_many_accounts(browser):
    client = browser()

    statuses = [sign_in(client, email=f"a{i}@example.com").status_code for i in range(31)]

    assert statuses == [401] * 30 + [429]


@pytest.fixture
def attack(monkeypatch, browser):
    """Uses up the limit on Ann's account over all clients, lowered so that this is quick."""
    monkeypatch.setattr(limits, "SIGN_IN_PER_ACCOUNT", Limit("sign-in-account", 12, minutes(60)))

    def from_many_computers():
        for i in range(12):
            sign_in(browser(f"198.51.100.{i}"), "wrong")
        assert sign_in(browser("198.51.100.99"), "wrong").status_code == 429

    return from_many_computers


def test_an_attack_from_many_computers_does_not_lock_out_a_known_browser(person, browser, attack):
    known = browser()
    assert sign_in(known).status_code == 204

    attack()

    assert sign_in(browser()).status_code == 429
    known.post(f"{AUTH}/sign-out")
    assert sign_in(known).status_code == 204


def test_a_known_browser_is_limited_too_and_only_known_to_one_account(person, browser):
    known = browser()
    sign_in(known)

    assert [sign_in(known, "wrong").status_code for _ in range(11)] == [401] * 10 + [429]
    # For another account it is a stranger, counted by its address like any other.
    statuses = [sign_in(known, email="bob@example.com").status_code for _ in range(11)]
    assert statuses == [401] * 10 + [429]


@pytest.mark.parametrize("forged", ["", ".", "made-up.0123", "made-up", "é.é"])
def test_a_forged_device_cookie_is_ignored(person, browser, forged):
    client = browser()
    client.headers.encoding = "latin-1"
    client.headers["Cookie"] = f"{DEVICE_COOKIE}={forged}".encode().decode("latin-1")

    assert [sign_in(client, "wrong").status_code for _ in range(11)] == [401] * 10 + [429]
    client.headers["X-Forwarded-For"] = "192.0.2.7"
    assert sign_in(client).status_code == 204


def test_a_password_reset_leads_back_in_during_an_attack(app, person, browser, attack):
    attack()
    # The attacker also uses up the resets, but each of those sent the owner a working link.
    for i in range(6):
        response = ask(browser(f"198.51.100.{i}"), "reset-password/request")
        assert response.status_code == (202 if i < 5 else 429)
    link = app.state.email_sender.sent[0].body
    token = link.split("#token=")[1].split()[0]

    owner = browser()
    body = {"token": token, "password": "another long password"}
    assert owner.post(f"{AUTH}/reset-password", json=body).status_code == 204
    assert sign_in(owner, "another long password").status_code == 204


@pytest.mark.parametrize("path", ["sign-up", "verify-email/request", "reset-password/request"])
def test_emails_to_one_address_are_limited_whether_or_not_it_has_an_account(person, browser, path):
    answers = []
    for email in (EMAIL, "nobody@example.com"):
        statuses = [ask(browser(f"192.0.2.{i}"), path, email).status_code for i in range(6)]
        assert statuses == [202] * 5 + [429]
        answers.append(ask(browser("192.0.2.7"), path, email).json()["error"]["message"])
    assert answers[0] == answers[1]


def test_one_client_cannot_send_emails_to_many_addresses(browser):
    client = browser()
    path = "reset-password/request"

    statuses = [ask(client, path, f"a{i}@example.com").status_code for i in range(31)]

    assert statuses == [202] * 30 + [429]


def test_one_client_cannot_sign_up_many_times(browser):
    client = browser()

    statuses = [ask(client, "sign-up", f"a{i}@example.com").status_code for i in range(11)]

    assert statuses == [202] * 10 + [429]


@pytest.mark.parametrize("path", ["verify-email", "reset-password"])
def test_email_links_cannot_be_tried_without_end(browser, path):
    client = browser()
    body = {"token": "junk", "password": PASSWORD}

    statuses = [client.post(f"{AUTH}/{path}", json=body).status_code for _ in range(31)]

    assert statuses == [400] * 30 + [429]


def test_redis_holds_no_addresses(person, browser, redis_client):
    sign_in(browser())
    ask(browser(), "reset-password/request")

    keys = b" ".join(redis_client.keys("reach:limit:*")).decode()
    assert "sign-in-account:" in keys and "emails-reset:" in keys
    assert "ann" not in keys and "192.0.2" not in keys
    assert all(redis_client.ttl(key) > 0 for key in redis_client.keys("reach:limit:*"))


def test_without_redis_people_can_sign_in_but_no_emails_are_sent(app, person, browser, caplog):
    down = Redis(host="127.0.0.1", port=1, retry=None)
    app.state.rate_limiter = RateLimiter(down, "secret")

    assert sign_in(browser()).status_code == 204
    for path in ("sign-up", "verify-email/request", "reset-password/request"):
        response = ask(browser(), path)
        assert (response.status_code, response.json()["error"]["code"]) == (503, "try_again_later")

    assert app.state.email_sender.sent == []
    assert "rate_limits_unavailable" in caplog.text
    assert EMAIL not in caplog.text
