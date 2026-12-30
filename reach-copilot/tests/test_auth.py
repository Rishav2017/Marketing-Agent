import re
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from fastapi_users.jwt import generate_jwt
from fastapi_users.password import PasswordHelper
from production import PRODUCTION
from sqlalchemy import func, select, update
from waiting import wait_for_blocked_queries

from reach_copilot.auth.router import RESET_FAILED, SIGN_IN_FAILED, VERIFY_FAILED
from reach_copilot.auth.sessions import SESSION_COOKIE, SESSION_SECONDS, hash_token
from reach_copilot.auth.users import UserDatabase, UserManager
from reach_copilot.email import EmailMessage
from reach_copilot.main import create_app
from reach_copilot.models import Organization, OrganizationMember, Role, SessionToken, User
from reach_copilot.organizations.permissions import Permission
from reach_copilot.settings import Settings

AUTH = "/api/v1/auth"
EMAIL = "ann@example.com"
PASSWORD = "correct horse battery"
NEW_PASSWORD = "another long password"
CHECK_EMAIL = {"message": "Check your email to continue"}


@pytest.fixture
def client(app):
    with TestClient(app, headers={"Origin": "http://localhost:3000"}) as client:
        yield client


@pytest.fixture
def outbox(app):
    return app.state.email_sender.sent


def sign_up(client, email=EMAIL, password=PASSWORD, organization_name="Acme"):
    return client.post(
        f"{AUTH}/sign-up",
        json={"email": email, "password": password, "organization_name": organization_name},
    )


def sign_in(client, email=EMAIL, password=PASSWORD):
    return client.post(f"{AUTH}/sign-in", json={"email": email, "password": password})


def verify(client, token, password=PASSWORD):
    return client.post(f"{AUTH}/verify-email", json={"token": token, "password": password})


def request_reset(client, email=EMAIL):
    return client.post(f"{AUTH}/reset-password/request", json={"email": email})


def reset(client, token, password=NEW_PASSWORD):
    return client.post(f"{AUTH}/reset-password", json={"token": token, "password": password})


def link_token(message, page):
    return re.search(rf"^http://localhost:3000/{page}#token=(\S+)$", message.body, re.M)[1]


def error_of(response):
    """The status and message. The request ID always differs, so it is left out."""
    return response.status_code, response.json()["error"]["message"]


def count(session, model):
    session.rollback()
    return session.scalar(select(func.count()).select_from(model))


@pytest.fixture
def member(client, outbox):
    """A confirmed user, signed in on `client`."""
    sign_up(client)
    assert verify(client, link_token(outbox[0], "verify-email")).status_code == 204
    outbox.clear()
    return client


# Sign up and email verification


def test_sign_up_confirm_and_see_the_new_organization(client, outbox, session):
    response = sign_up(client, email="Ann@Example.COM", organization_name="  Acme  ")
    assert (response.status_code, response.json()) == (202, CHECK_EMAIL)
    assert "set-cookie" not in response.headers
    assert [message.to for message in outbox] == [EMAIL]
    user = session.scalars(select(User)).one()
    assert user.email == EMAIL
    assert PASSWORD not in user.hashed_password
    assert not user.is_verified

    assert verify(client, link_token(outbox[0], "verify-email")).status_code == 204

    organization = session.scalars(select(Organization)).one()
    assert client.get(f"{AUTH}/me").json() == {
        "id": str(user.id),
        "email": EMAIL,
        "organizations": [
            {
                "id": str(organization.id),
                "name": "Acme",
                "roles": ["owner"],
                "permissions": sorted(Permission),
            }
        ],
    }


@pytest.mark.parametrize(
    ("password", "reason"),
    [
        ("x" * 11, "Password must have at least 12 characters"),
        ("x" * 129, "Password must have at most 128 characters"),
        ("ANN@example.com", "Password must not be your email address"),
    ],
)
def test_weak_passwords_are_refused(client, session, password, reason):
    response = sign_up(client, password=password)

    assert error_of(response) == (422, reason)
    assert count(session, User) == 0


@pytest.mark.parametrize(
    "change",
    [
        {"email": "not-an-email"},
        {"organization_name": "   "},
        {"organization_name": "x" * 201},
        {"organization_name": "a\x00b"},
    ],
)
def test_invalid_sign_ups_are_refused(client, session, change):
    assert sign_up(client, **change).status_code == 422
    assert count(session, User) == 0


def test_signing_up_without_an_organization_creates_only_the_account(client, outbox, session):
    """For people who were invited. The answers stay the same for a registered address."""
    account = {"email": EMAIL, "password": PASSWORD}
    first = client.post(f"{AUTH}/sign-up", json=account)
    again = client.post(f"{AUTH}/sign-up", json=account)

    assert (first.status_code, first.json()) == (again.status_code, again.json())
    assert (first.status_code, first.json()) == (202, CHECK_EMAIL)
    assert count(session, User) == 1
    assert count(session, Organization) == count(session, OrganizationMember) == 0
    assert verify(client, link_token(outbox[0], "verify-email")).status_code == 204
    assert client.get(f"{AUTH}/me").json()["organizations"] == []


def test_a_failed_sign_up_leaves_nothing_behind(app, outbox, session, monkeypatch):
    # The database refuses this role, after the user and organization were added.
    monkeypatch.setattr(
        "reach_copilot.auth.router.OrganizationMember",
        lambda **values: OrganizationMember(**{**values, "roles": ["king"]}),
    )

    with TestClient(app, raise_server_exceptions=False) as client:
        assert sign_up(client).status_code == 500

    assert [count(session, table) for table in (User, Organization, OrganizationMember)] == [0] * 3
    assert outbox == []


def test_signing_up_with_a_registered_email_only_tells_its_owner(member, outbox, session):
    response = sign_up(member, email="ANN@example.com", password=NEW_PASSWORD)

    assert (response.status_code, response.json()) == (202, CHECK_EMAIL)
    assert [message.to for message in outbox] == [EMAIL]
    assert "already has a Reach Copilot account" in outbox[0].body
    assert count(session, User) == count(session, Organization) == 1
    assert sign_in(member, password=NEW_PASSWORD).status_code == 401
    assert sign_in(member).status_code == 204


def test_simultaneous_sign_ups_create_one_account(client, outbox, session):
    with ThreadPoolExecutor(5) as pool:
        responses = list(pool.map(lambda _: sign_up(client), range(5)))

    assert {(r.status_code, r.json()["message"]) for r in responses} == {
        (202, CHECK_EMAIL["message"])
    }
    assert count(session, User) == count(session, Organization) == 1
    assert count(session, OrganizationMember) == 1
    assert sorted(message.subject for message in outbox) == [
        "Confirm your email for Reach Copilot",
        *["Your Reach Copilot account"] * 4,
    ]


def test_sign_up_loses_a_race_after_the_email_check(client, outbox, session, monkeypatch):
    """Both sign-ups saw a free address. The database lets only the first one in."""
    sign_up(client)
    outbox.clear()
    real, calls = UserDatabase.get_by_email, []

    async def free_at_first(self, email):
        calls.append(email)
        return None if len(calls) == 1 else await real(self, email)

    monkeypatch.setattr(UserDatabase, "get_by_email", free_at_first)

    assert sign_up(client).json() == CHECK_EMAIL
    assert [message.subject for message in outbox] == ["Your Reach Copilot account"]
    assert count(session, User) == count(session, Organization) == 1


def test_an_unverified_user_cannot_sign_in_and_looks_like_a_failed_sign_in(client, session):
    sign_up(client)

    unverified, unknown = sign_in(client), sign_in(client, email="nobody@example.com")

    assert unverified.status_code == unknown.status_code == 401
    assert error_of(unverified) == error_of(unknown) == (401, SIGN_IN_FAILED)
    assert count(session, SessionToken) == 0


def test_confirming_needs_the_right_password(client, outbox, session):
    """Someone who receives a link they never asked for must not activate the account."""
    sign_up(client)
    token = link_token(outbox[0], "verify-email")

    response = verify(client, token, password="not the password")

    assert error_of(response) == (400, VERIFY_FAILED)
    assert not session.scalars(select(User)).one().is_verified
    assert count(session, SessionToken) == 0
    assert verify(client, token).status_code == 204


def test_a_verification_link_works_once(member, outbox):
    sign_up(member, email="bob@example.com")
    token = link_token(outbox[0], "verify-email")

    assert verify(member, token).status_code == 204
    assert verify(member, token).status_code == 400


def make_token(settings, user, audience, seconds, **claims):
    data = {"sub": str(user.id), "email": user.email, "aud": audience, **claims}
    return generate_jwt(data, settings.session_secret, seconds)


def test_bad_verification_links_are_refused(client, outbox, session, test_settings):
    sign_up(client)
    request_reset(client)
    user = session.scalars(select(User)).one()
    audience = "fastapi-users:verify"
    other_secret = Settings(session_secret="x" * 32)

    for token in (
        "junk",
        "",
        make_token(test_settings, user, audience, -1),
        make_token(other_secret, user, audience, 60),
        make_token(test_settings, user, audience, 60, sub="junk"),
        link_token(outbox[1], "reset-password"),
    ):
        assert verify(client, token).status_code == 400
    assert count(session, SessionToken) == 0


def test_a_new_verification_email_can_be_requested(client, app, outbox, caplog):
    real_sender = app.state.email_sender

    class BrokenSender:
        def send(self, message: EmailMessage) -> None:
            raise ConnectionError(f"could not reach {message.to}")

    app.state.email_sender = BrokenSender()
    assert sign_up(client).status_code == 202
    assert "ConnectionError" in caplog.text
    assert EMAIL not in caplog.text

    app.state.email_sender = real_sender
    response = client.post(f"{AUTH}/verify-email/request", json={"email": EMAIL})
    assert (response.status_code, response.json()) == (202, CHECK_EMAIL)
    assert verify(client, link_token(outbox[0], "verify-email")).status_code == 204


def test_verification_requests_do_not_reveal_accounts(member, outbox):
    for email in (EMAIL, "nobody@example.com"):
        response = member.post(f"{AUTH}/verify-email/request", json={"email": email})
        assert (response.status_code, response.json()) == (202, CHECK_EMAIL)
    assert outbox == []


# Sessions


def test_sign_in_sets_a_safe_cookie_and_stores_only_a_hash(member, session):
    response = sign_in(member, email="ANN@EXAMPLE.COM")

    assert response.status_code == 204
    cookie = response.headers["set-cookie"]
    assert "HttpOnly" in cookie
    assert "SameSite=lax" in cookie
    assert "Path=/" in cookie
    assert f"Max-Age={SESSION_SECONDS}" in cookie
    assert "Secure" not in cookie
    token = response.cookies[SESSION_COOKIE]
    stored = session.scalars(select(SessionToken.token)).all()
    assert hash_token(token) in stored
    assert token not in stored


def test_wrong_password_and_unknown_email_look_the_same(member, monkeypatch):
    work = []
    for name in ("hash", "verify_and_update"):
        real = getattr(PasswordHelper, name)
        monkeypatch.setattr(
            PasswordHelper, name, lambda *args, real=real: work.append(1) or real(*args)
        )

    wrong = sign_in(member, password="not the password")
    assert len(work) == 1
    unknown = sign_in(member, email="nobody@example.com")
    assert len(work) == 2

    assert wrong.status_code == unknown.status_code == 401
    assert error_of(wrong) == error_of(unknown) == (401, SIGN_IN_FAILED)


def test_sign_up_and_reset_do_similar_work_for_any_email(member, monkeypatch):
    work = []
    real = PasswordHelper.hash
    monkeypatch.setattr(PasswordHelper, "hash", lambda *args: work.append(1) or real(*args))

    for attempt in (sign_up, request_reset):
        for email in (EMAIL, "nobody@example.com"):
            work.clear()
            attempt(member, email=email)
            assert len(work) == 1, (attempt, email)
        # The next round needs an address without an account.
        assert attempt is not sign_up or sign_in(member).status_code == 204


def test_sign_out_ends_the_session_on_the_server(member, session):
    token = member.cookies[SESSION_COOKIE]

    response = member.post(f"{AUTH}/sign-out")

    assert response.status_code == 204
    assert "Max-Age=0" in response.headers["set-cookie"]
    assert count(session, SessionToken) == 0
    member.cookies.set(SESSION_COOKIE, token)
    assert member.get(f"{AUTH}/me").status_code == 401
    assert member.post(f"{AUTH}/sign-out").status_code == 204


def test_sign_out_leaves_other_browsers_signed_in(member, app):
    other = TestClient(app, cookies=dict(member.cookies))
    sign_in(member)
    member.post(f"{AUTH}/sign-out")

    member.cookies.update(other.cookies)
    assert member.get(f"{AUTH}/me").status_code == 200


def test_requests_without_a_valid_session_are_refused(client, session):
    assert client.get(f"{AUTH}/me").status_code == 401
    client.cookies.set(SESSION_COOKIE, "made-up")
    response = client.get(f"{AUTH}/me")
    assert error_of(response) == (401, "Sign in first")


def test_a_stolen_database_hash_is_not_a_login(member, session):
    stored = session.scalars(select(SessionToken.token)).one()
    member.cookies.clear()
    member.cookies.set(SESSION_COOKIE, stored)

    assert member.get(f"{AUTH}/me").status_code == 401


def test_sessions_expire(member, session):
    too_old = datetime.now(UTC) - timedelta(seconds=SESSION_SECONDS + 1)
    session.execute(update(SessionToken).values(created_at=too_old))
    session.commit()

    assert member.get(f"{AUTH}/me").status_code == 401


def test_a_deactivated_user_is_locked_out(member, session, outbox):
    session.execute(update(User).values(is_active=False))
    session.commit()

    assert member.get(f"{AUTH}/me").status_code == 401
    assert sign_in(member).status_code == 401
    assert request_reset(member).json() == CHECK_EMAIL
    assert outbox == []


def test_current_user_lists_every_membership_and_nobody_elses(member, session, organizations):
    user = session.scalars(select(User)).one()
    stranger = User(email="bob@example.com", hashed_password="x")
    session.add(stranger)
    session.flush()
    first, second = organizations
    session.add_all(
        [
            OrganizationMember(
                organization_id=first.id, user_id=user.id, roles=[Role.REVIEWER, Role.PUBLISHER]
            ),
            OrganizationMember(organization_id=second.id, user_id=stranger.id, roles=[Role.OWNER]),
        ]
    )
    session.commit()

    listed = member.get(f"{AUTH}/me").json()["organizations"]

    assert [(item["name"], item["roles"]) for item in listed] == [
        ("Acme", ["owner"]),
        ("First", ["reviewer", "publisher"]),
    ]


# Password reset


def test_reset_changes_the_password_and_ends_every_session(member, outbox, session):
    sign_in(member)
    assert count(session, SessionToken) == 2
    assert request_reset(member, email="ANN@example.com").json() == CHECK_EMAIL

    assert reset(member, link_token(outbox[0], "reset-password")).status_code == 204

    assert count(session, SessionToken) == 0
    assert member.get(f"{AUTH}/me").status_code == 401
    assert sign_in(member).status_code == 401
    assert sign_in(member, password=NEW_PASSWORD).status_code == 204


def test_a_reset_link_works_once_even_when_used_twice_at_the_same_time(
    member, outbox, session, owner_engine
):
    request_reset(member)
    token = link_token(outbox[0], "reset-password")

    with ThreadPoolExecutor(2) as pool:
        passwords = ["first new password", "second new password"]
        # Hold the user's row until both requests need it, so they really overlap.
        session.scalars(select(User).with_for_update()).one()
        attempts = [pool.submit(reset, member, token, new) for new in passwords]
        try:
            wait_for_blocked_queries(owner_engine, 2)
        finally:
            session.rollback()
        statuses = [attempt.result().status_code for attempt in attempts]

    assert sorted(statuses) == [204, 400]
    assert sign_in(member, password=passwords[statuses.index(204)]).status_code == 204
    response = reset(member, token)
    assert error_of(response) == (400, RESET_FAILED)


def test_a_weak_new_password_keeps_the_link_and_the_old_password(member, outbox):
    request_reset(member)
    token = link_token(outbox[0], "reset-password")

    for weak in ("short", EMAIL):
        assert reset(member, token, weak).status_code == 422

    assert member.get(f"{AUTH}/me").status_code == 200
    assert reset(member, token).status_code == 204


def test_bad_reset_links_are_refused(member, outbox, session, test_settings):
    sign_up(member, email="bob@example.com")
    user = session.scalars(select(User).where(User.email == EMAIL)).one()
    fingerprint = PasswordHelper().hash(user.hashed_password)
    audience = "fastapi-users:reset"

    for token in (
        "junk",
        link_token(outbox[0], "verify-email"),
        make_token(test_settings, user, audience, -1, password_fgpt=fingerprint),
        make_token(
            test_settings,
            user,
            audience,
            60,
            password_fgpt=fingerprint,
            sub="00000000-0000-0000-0000-000000000000",
        ),
    ):
        assert reset(member, token).status_code == 400
    assert sign_in(member).status_code == 204


def test_reset_requests_do_not_reveal_accounts(client, outbox):
    response = request_reset(client, email="nobody@example.com")

    assert (response.status_code, response.json()) == (202, CHECK_EMAIL)
    assert outbox == []


def test_a_reset_also_confirms_the_email(client, outbox):
    """The way in for someone who lost the first email and signs up again."""
    sign_up(client)
    sign_up(client)

    assert reset(client, link_token(outbox[1], "reset-password")).status_code == 204
    assert sign_in(client, password=NEW_PASSWORD).status_code == 204
    assert verify(client, link_token(outbox[0], "verify-email"), NEW_PASSWORD).status_code == 400


def test_a_sign_in_overtaken_by_a_reset_fails(member, session, monkeypatch):
    """The old password was checked just before the reset finished."""
    real = UserManager.authenticate

    async def reset_meanwhile(self, credentials):
        user = await real(self, credentials)
        session.execute(update(User).values(hashed_password="changed"))
        session.commit()
        return user

    monkeypatch.setattr(UserManager, "authenticate", reset_meanwhile)

    assert sign_in(member).status_code == 401


# Input and production safety


def test_links_ignore_the_host_header(client, outbox):
    client.headers["host"] = "evil.example"
    sign_up(client)
    request_reset(client)

    assert len(outbox) == 2
    assert not any("evil.example" in message.body for message in outbox)


def test_links_stay_out_of_printed_emails(client, outbox):
    sign_up(client)

    assert "token" not in repr(outbox[0])


@pytest.mark.parametrize(
    ("path", "status"),
    [("sign-in", 401), ("sign-up", 422), ("verify-email", 400), ("reset-password", 400)],
)
def test_unusual_text_is_not_a_server_error(client, path, status):
    body = (
        r'{"email": "ann@example.com", "organization_name": "Acme",'
        r' "password": "\ud800 \u0000 short", "token": "\ud800\u0000"}'
    )
    response = client.post(
        f"{AUTH}/{path}", content=body, headers={"content-type": "application/json"}
    )

    assert response.status_code == status


def test_production_refuses_the_fake_sender_and_uses_secure_cookies(database, session):
    database_url = database.url.render_as_string(hide_password=False)
    settings = Settings(**PRODUCTION | {"database_url": database_url})
    session.add(
        User(email=EMAIL, hashed_password=PasswordHelper().hash(PASSWORD), is_verified=True)
    )
    session.commit()

    with TestClient(create_app(settings), base_url="https://app.example.com") as client:
        assert sign_up(client, email="bob@example.com").status_code == 503
        assert request_reset(client).status_code == 503
        assert "Secure" in sign_in(client).headers["set-cookie"]
        assert client.get(f"{AUTH}/me").status_code == 200
    assert count(session, User) == 1
