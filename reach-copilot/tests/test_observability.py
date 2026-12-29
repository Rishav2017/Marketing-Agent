"""Logs, request IDs, error responses, error monitoring and security headers."""

import json
import logging
from typing import Annotated, Literal

import psycopg
import pytest
import sentry_sdk
import structlog
from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from fastapi.testclient import TestClient
from production import PRODUCTION
from pydantic import BaseModel, Field, field_validator
from sentry_sdk.transport import Transport
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from reach_copilot.errors import ApiError
from reach_copilot.logs import configure_logging
from reach_copilot.main import create_app
from reach_copilot.monitoring import configure_monitoring
from reach_copilot.redaction import format_error, redact, redact_text, safe_message
from reach_copilot.settings import Settings

SECRET = "hunter2-private"
EMAIL = "jane@customer.example"

log = structlog.get_logger("test")
router = APIRouter(prefix="/items")


class Cat(BaseModel):
    kind: Literal["cat"]


class Dog(BaseModel):
    kind: Literal["dog"]


class Item(BaseModel):
    name: str = Field(max_length=5)
    website: str = ""
    pet: Annotated[Cat | Dog, Field(discriminator="kind")] | None = None

    @field_validator("website")
    @classmethod
    def check_website(cls, value: str) -> str:
        if value == "empty":
            raise ValueError("Enter a website address")
        if value:
            raise ValueError(f"{value} is not a website")
        return value


@router.post("")
def create_item(item: Item) -> None: ...


@router.get("/async/{item_id}")
async def async_item(item_id: str) -> None:
    log.info("inside")


@router.get("/threaded/{item_id}")
def threaded_item(item_id: str) -> None:
    logging.getLogger("some.library").info("inside")


@router.get("/crash")
def crash() -> None:
    password = SECRET
    raise RuntimeError(f"failed for {EMAIL} password={password}")


@router.get("/stream")
async def stream(crash: bool = False) -> StreamingResponse:
    async def events():
        yield "data: 1\n\n"
        log.info("streaming")
        if crash:
            raise RuntimeError("stream broke")
        yield "data: 2\n\n"

    return StreamingResponse(events(), media_type="text/event-stream")


@router.get("/refused")
def refused() -> None:
    raise ApiError(429, "too_many", "Slow down.", headers={"Retry-After": "5"})


@router.get("/library-error")
def library_error(kind: str) -> None:
    details = {
        "code": "LOGIN_BAD_CREDENTIALS",
        "reason": {"code": "REGISTER_INVALID_PASSWORD", "reason": "Too short."},
        "text": "No such thing",
    }
    raise HTTPException(400, detail=details[kind])


def make_client(environment="production", **options):
    settings = Settings(**PRODUCTION | {"environment": environment})
    app = create_app(settings)
    api = APIRouter(prefix="/api/v1")
    api.include_router(router)
    app.include_router(api)
    return TestClient(app, **options)


@pytest.fixture
def client():
    return make_client()


@pytest.fixture
def read_logs(capsys):
    return lambda: [json.loads(line) for line in capsys.readouterr().out.splitlines()]


@pytest.fixture
def sentry_events():
    """Turns monitoring on with a transport that keeps events in memory."""

    class FakeTransport(Transport):
        def capture_envelope(self, envelope):
            events.append(envelope.get_event())

    events = []
    settings = Settings(sentry_dsn="https://key@sentry.example/1")
    configure_monitoring(settings, transport=FakeTransport())
    yield events
    sentry_sdk.get_global_scope().set_client(None)


# Logs and request IDs


@pytest.mark.parametrize("kind", ["async", "threaded"])
def test_every_line_of_a_request_has_its_id(client, read_logs, kind):
    response = client.get(
        f"/api/v1/items/{kind}/private-id?token={SECRET}",
        headers={"Authorization": f"Bearer {SECRET}", "Cookie": f"session={SECRET}"},
    )

    inside, request = read_logs()
    assert inside["event"] == "inside"
    assert inside["request_id"] == request["request_id"] == response.headers["X-Request-ID"]
    assert request["event"] == "request"
    assert request["method"] == "GET"
    assert request["route"] == f"/api/v1/items/{kind}/{{item_id}}"
    assert request["status"] == 200
    assert request["duration_ms"] >= 0
    assert SECRET not in str([inside, request])
    assert "private-id" not in str([inside, request])


def test_unknown_paths_are_not_logged(client, read_logs):
    client.get(f"/reset/{SECRET}")

    [request] = read_logs()
    assert request["status"] == 404
    assert request["route"] is None
    assert SECRET not in str(request)


def test_a_safe_incoming_request_id_is_kept(client):
    response = client.get("/health", headers={"X-Request-ID": "proxy-id_123"})

    assert response.headers["X-Request-ID"] == "proxy-id_123"


@pytest.mark.parametrize("incoming", ["short", "x" * 65, "has spaces here", EMAIL, ""])
def test_an_unsafe_incoming_request_id_is_replaced(client, incoming):
    response = client.get("/health", headers={"X-Request-ID": incoming})

    assert response.headers["X-Request-ID"] != incoming
    assert len(response.headers["X-Request-ID"]) == 32


def test_streaming_keeps_the_request_id(client, read_logs):
    response = client.get("/api/v1/items/stream")

    assert response.text == "data: 1\n\ndata: 2\n\n"
    streaming, request = read_logs()
    assert streaming["event"] == "streaming"
    assert streaming["request_id"] == request["request_id"] == response.headers["X-Request-ID"]


def test_a_crash_while_streaming_is_logged_and_cuts_the_connection(client, read_logs):
    with pytest.raises(RuntimeError, match="stream broke"):
        client.get("/api/v1/items/stream?crash=true")

    assert "unexpected_error" in [line["event"] for line in read_logs()]


def test_web_server_logs_share_the_format_without_its_request_lines(client, read_logs):
    logging.getLogger("uvicorn.error").info("Started")
    logging.getLogger("uvicorn.access").info("GET /?token=abc")

    [line] = read_logs()
    assert line["event"] == "Started"
    assert line["logger"] == "uvicorn.error"
    assert line["level"] == "info"


def test_development_logs_are_readable(capsys):
    make_client("development").get("/health")

    line = capsys.readouterr().out
    assert "route=/health" in line
    assert not line.startswith("{")


def test_configuring_twice_does_not_repeat_lines(client, read_logs):
    configure_logging(client.app.state.settings)

    log.info("once")

    assert len(read_logs()) == 1


def test_secret_fields_are_redacted(client, read_logs):
    log.info(
        "saved",
        accessToken=SECRET,
        input_tokens=12,
        nested=[{"Set-Cookie": SECRET, "api_key": SECRET, "note": f"from {EMAIL}"}],
        error=ValueError(f"bad {EMAIL}"),
    )

    [line] = read_logs()
    assert line["input_tokens"] == 12
    assert SECRET not in str(line)
    assert EMAIL not in str(line)


@pytest.mark.parametrize(
    "message",
    [
        f"postgresql://reach:{SECRET}@db/reach",
        f"GET https://search.example/find?api_key={SECRET}",
        f"Authorization: Bearer {SECRET}",
        f'{{"password": "{SECRET}"}}',
        f"client_secret={SECRET}",
        f"[type=int_parsing, input_value='{SECRET}', input_type=str]",
    ],
)
def test_secrets_inside_text_are_redacted(message):
    assert SECRET not in redact_text(message)


def test_redaction_keeps_ordinary_values():
    fields = {"event": "scan finished", "count": 3, "ok": True, "missing": None}

    assert redact(fields) == fields


def test_a_library_traceback_without_an_error_is_still_logged(client, read_logs):
    logging.getLogger("some.library").error("odd", exc_info=(None, None, None))

    assert read_logs()[0]["event"] == "odd"


# Error responses


def test_a_crash_returns_a_generic_error_and_logs_a_clean_traceback(client, read_logs):
    response = client.get("/api/v1/items/crash")

    assert response.status_code == 500
    request_id = response.headers["X-Request-ID"]
    assert response.json() == {
        "error": {
            "code": "internal_error",
            "message": "Something went wrong. Please try again.",
            "request_id": request_id,
        }
    }
    assert response.headers["X-Content-Type-Options"] == "nosniff"
    crashed, request = read_logs()
    assert crashed["request_id"] == request_id
    assert crashed["level"] == "error"
    assert "in crash" in crashed["exception"]
    assert "RuntimeError" in crashed["exception"]
    assert SECRET not in str(crashed)
    assert EMAIL not in str(crashed)
    assert request["status"] == 500


def test_raised_api_errors_use_the_format(client):
    response = client.get("/api/v1/items/refused")

    assert response.status_code == 429
    assert response.headers["Retry-After"] == "5"
    assert response.json()["error"] == {
        "code": "too_many",
        "message": "Slow down.",
        "request_id": response.headers["X-Request-ID"],
    }


@pytest.mark.parametrize(
    ("method", "path", "status", "code", "message"),
    [
        ("GET", "/nope", 404, "not_found", "Not Found"),
        ("DELETE", "/health", 405, "method_not_allowed", "Method Not Allowed"),
        ("GET", "/api/v1/items/library-error?kind=text", 400, "bad_request", "No such thing"),
        (
            "GET",
            "/api/v1/items/library-error?kind=code",
            400,
            "login_bad_credentials",
            "Bad Request",
        ),
        (
            "GET",
            "/api/v1/items/library-error?kind=reason",
            400,
            "register_invalid_password",
            "Too short.",
        ),
    ],
)
def test_framework_and_library_errors_use_the_format(client, method, path, status, code, message):
    response = client.request(method, path)

    assert response.status_code == status
    assert response.json()["error"] == {
        "code": code,
        "message": message,
        "request_id": response.headers["X-Request-ID"],
    }


def test_validation_errors_name_the_fields_without_repeating_values(client, read_logs):
    body = {"name": SECRET, "website": SECRET, "pet": {"kind": SECRET}}
    response = client.post("/api/v1/items", json=body)

    assert response.status_code == 422
    error = response.json()["error"]
    assert error["code"] == "validation_error"
    assert error["request_id"] == response.headers["X-Request-ID"]
    assert error["fields"] == [
        {"field": "name", "message": "String should have at most 5 characters"},
        {"field": "website", "message": "This value is not valid."},
        {"field": "pet", "message": "This value is not valid."},
    ]
    assert SECRET not in response.text
    assert SECRET not in str(read_logs())


def test_validation_errors_keep_our_own_messages(client):
    response = client.post("/api/v1/items", json={"name": "ok", "website": "empty"})

    assert response.json()["error"]["fields"] == [
        {"field": "website", "message": "Enter a website address"}
    ]


@pytest.mark.parametrize("content", ["{broken", ""])
def test_an_unreadable_body_is_reported_as_the_body(client, content):
    response = client.post(
        "/api/v1/items", content=content, headers={"Content-Type": "application/json"}
    )

    assert [item["field"] for item in response.json()["error"]["fields"]] == ["body"]


def test_the_reason_for_a_5xx_is_logged(client, read_logs):
    assert client.get("/ready").status_code == 503

    refused = read_logs()[0]
    assert refused["event"] == "request_refused"
    assert "OperationalError" in refused["exception"]


def test_database_errors_do_not_repeat_the_row(connection):
    connection.execute(text("CREATE TEMP TABLE people (email text UNIQUE)"))
    insert = text("INSERT INTO people VALUES (:email)")
    connection.execute(insert, {"email": EMAIL})

    with connection.begin_nested() as savepoint:
        with pytest.raises(IntegrityError) as caught:
            connection.execute(insert, {"email": EMAIL})
        savepoint.rollback()

    assert EMAIL in str(caught.value)
    trace = format_error(caught.value)
    assert EMAIL not in trace
    assert "SQLSTATE 23505, constraint people_email_key" in trace


def test_plain_messages_survive():
    assert safe_message(psycopg.OperationalError("connection refused")) == "connection refused"


# Error monitoring


def test_monitoring_is_off_without_an_address():
    make_client()

    assert not sentry_sdk.get_client().is_active()


def test_monitoring_events_are_scrubbed(sentry_events, client):
    response = client.get(
        f"/api/v1/items/crash?token={SECRET}",
        headers={"Authorization": f"Bearer {SECRET}", "X-Forwarded-For": "203.0.113.9"},
    )

    [event] = sentry_events
    assert event["tags"] == {"request_id": response.headers["X-Request-ID"]}
    [error] = event["exception"]["values"]
    assert error["type"] == "RuntimeError"
    assert "crash" in [frame["function"] for frame in error["stacktrace"]["frames"]]
    assert all("vars" not in frame for frame in error["stacktrace"]["frames"])
    assert not {"request", "user", "breadcrumbs", "server_name", "extra"} & set(event)
    for private in (SECRET, EMAIL, "203.0.113.9"):
        assert private not in json.dumps(event, default=str)


def test_expected_errors_are_not_sent_to_monitoring(sentry_events, client):
    client.get("/api/v1/items/refused")
    client.get("/ready")

    assert sentry_events == []


# Security headers


def test_api_responses_have_security_headers(client):
    headers = client.get("/api/v1/items/async/1").headers

    assert headers["X-Content-Type-Options"] == "nosniff"
    assert headers["X-Frame-Options"] == "DENY"
    assert headers["Referrer-Policy"] == "no-referrer"
    assert headers["Content-Security-Policy"].startswith("default-src 'none'")
    assert headers["Cache-Control"] == "no-store"
    assert headers["Strict-Transport-Security"] == "max-age=31536000"


def test_https_is_only_enforced_in_production():
    assert "Strict-Transport-Security" not in make_client("development").get("/health").headers


@pytest.mark.parametrize("path", ["/docs", "/redoc", "/openapi.json"])
def test_docs_are_hidden_in_production(client, path):
    response = client.get(path)

    assert response.status_code == 404
    assert "unsafe-inline" not in response.headers["Content-Security-Policy"]
    assert make_client("development").get(path).status_code == 200


@pytest.mark.parametrize("path", ["/docs", "/redoc"])
def test_docs_pages_may_load_their_scripts(path):
    policy = make_client("development").get(path).headers["Content-Security-Policy"]

    assert "script-src 'unsafe-inline' https://cdn.jsdelivr.net" in policy
    assert "connect-src 'self'" in policy


def test_api_description_documents_the_error_format():
    schema = make_client("development").get("/openapi.json").json()

    responses = schema["paths"]["/api/v1/items"]["post"]["responses"]
    assert "422" not in responses
    assert responses["default"]["content"]["application/json"]["schema"] == {
        "$ref": "#/components/schemas/ErrorResponse"
    }
