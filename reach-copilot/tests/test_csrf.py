"""Requests from other websites, and requests that are too large."""

import pytest
from fastapi import APIRouter
from fastapi.testclient import TestClient
from pydantic import BaseModel

from reach_copilot.auth.sessions import SESSION_COOKIE
from reach_copilot.body_limit import MAX_BODY_BYTES
from reach_copilot.models import Role

OURS = "http://localhost:3000"
SIGN_OUT = "/api/v1/auth/sign-out"

FROM_ELSEWHERE = [
    {"Origin": "https://evil.example"},
    {"Origin": "null"},
    {"Origin": ""},
    {"Origin": "https://localhost:3000"},
    {"Origin": "http://localhost:3000.evil.example"},
    {"Origin": "http://localhost"},
    # The Origin decides, whatever the other header says.
    {"Origin": "https://evil.example", "Sec-Fetch-Site": "same-origin"},
    {"Sec-Fetch-Site": "cross-site"},
    {"Sec-Fetch-Site": "same-site"},
    {"Sec-Fetch-Site": "none"},
]


@pytest.fixture
def member(client_for, organizations):
    client = client_for(organizations[0], Role.OWNER)
    del client.headers["Origin"]
    return client


@pytest.mark.parametrize("headers", FROM_ELSEWHERE)
def test_other_sites_cannot_change_anything(member, headers):
    response = member.post(SIGN_OUT, headers=headers)

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "cross_site_request"
    assert response.json()["error"]["request_id"] == response.headers["x-request-id"]
    assert "set-cookie" not in response.headers
    assert member.get("/api/v1/auth/me").status_code == 200


@pytest.mark.parametrize("headers", FROM_ELSEWHERE)
def test_other_sites_cannot_sign_a_visitor_in(app, headers):
    body = {"email": "attacker@example.com", "password": "correct horse battery"}

    response = TestClient(app).post("/api/v1/auth/sign-in", json=body, headers=headers)

    assert response.status_code == 403


@pytest.mark.parametrize(
    "headers",
    [
        {"Origin": OURS},
        {"Origin": OURS, "Sec-Fetch-Site": "same-origin"},
        {"Sec-Fetch-Site": "same-origin"},
    ],
)
def test_our_own_pages_can(member, headers):
    assert member.post(SIGN_OUT, headers=headers).status_code == 204
    assert member.get("/api/v1/auth/me").status_code == 401


def test_a_session_cookie_without_an_origin_is_refused(member):
    assert member.post(SIGN_OUT).status_code == 403
    member.headers["Cookie"] = f"a=b; {SESSION_COOKIE}={member.cookies[SESSION_COOKIE]}"
    member.cookies.clear()
    assert member.post(SIGN_OUT).status_code == 403


def test_programs_without_a_cookie_are_not_refused(app):
    body = {"email": "nobody@example.com", "password": "correct horse battery"}

    assert TestClient(app).post("/api/v1/auth/sign-in", json=body).status_code == 401


@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE", "CUSTOM"])
def test_every_changing_method_is_covered_even_without_a_route(app, method):
    response = TestClient(app).request(
        method, "/no/route", headers={"Origin": "https://evil.example"}
    )

    assert response.status_code == 403


def test_links_from_other_sites_still_open(member):
    headers = {"Sec-Fetch-Site": "cross-site"}
    assert member.get("/api/v1/auth/me", headers=headers).status_code == 200


# Body size


class Note(BaseModel):
    text: str


@pytest.fixture
def notes(app):
    router = APIRouter()

    @router.post("/note")
    def note(body: Note) -> int:
        return len(body.text)

    @router.post("/large-note", max_body_size=2 * MAX_BODY_BYTES)
    def large_note(body: Note) -> int:
        return len(body.text)

    app.include_router(router)
    return TestClient(app)


def send(client, path, size, chunked):
    """`size` bytes in all. In chunks the size is not announced."""
    body = b'{"text": "' + b"x" * (size - 12) + b'"}'
    parts = (body[i : i + 65536] for i in range(0, size, 65536))
    headers = {"Content-Type": "application/json"}
    return client.post(path, content=parts if chunked else body, headers=headers)


@pytest.mark.parametrize("chunked", [False, True])
@pytest.mark.parametrize(("path", "limit"), [("/note", 1), ("/large-note", 2)])
def test_a_body_over_the_limit_is_refused(notes, path, limit, chunked):
    limit *= MAX_BODY_BYTES

    assert send(notes, path, limit, chunked).status_code == 200
    response = send(notes, path, limit + 1, chunked)

    assert response.status_code == 413
    assert response.json()["error"]["code"] == "request_too_large"


def test_a_large_body_nobody_reads_is_not_an_unexpected_error(notes, caplog):
    response = send(notes, "/no/route", MAX_BODY_BYTES + 1, chunked=False)

    assert response.status_code == 413
    assert response.json()["error"]["request_id"] == response.headers["x-request-id"]
    assert "unexpected_error" not in caplog.text
