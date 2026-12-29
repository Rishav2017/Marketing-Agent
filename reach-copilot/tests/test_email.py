import json
import re
import ssl
import stat
import time
from contextlib import contextmanager
from email.headerregistry import Address
from email.utils import parsedate_to_datetime
from types import SimpleNamespace

import pytest
from cryptography.fernet import Fernet
from dramatiq import Worker
from dramatiq.middleware import Retries
from fastapi.testclient import TestClient
from production import PRODUCTION
from pydantic import ValidationError
from smtp_server import PASSWORD, USERNAME, SmtpServer, certificate_for, start

from reach_copilot import send_test_email
from reach_copilot.email import (
    EmailMessage,
    EmailNotSent,
    Encryption,
    FakeEmailSender,
    FolderEmailSender,
    SmtpEmailSender,
    build_email_sender,
    build_mailer,
    encryption_for,
    get_email_sender,
)
from reach_copilot.email_queue import LONGEST_WAIT_SECONDS, QueuedEmailSender, email_job
from reach_copilot.errors import ApiError
from reach_copilot.jobs.job import declare_jobs
from reach_copilot.main import create_app
from reach_copilot.settings import Settings


def test_emails_are_written_to_the_folder_in_order(tmp_path):
    folder = tmp_path / "emails"
    sender = create_app(Settings(environment="test", email_folder=folder)).state.email_sender

    sender.send(EmailMessage(to="ann@example.com", subject="First", body="https://x/#token=1"))
    sender.send(EmailMessage(to="bob@example.com", subject="Second", body="Łink"))

    files = sorted(folder.iterdir())
    messages = [json.loads(file.read_text()) for file in files]
    assert [(m["to"], m["subject"], m["body"]) for m in messages] == [
        ("ann@example.com", "First", "https://x/#token=1"),
        ("bob@example.com", "Second", "Łink"),
    ]
    # They hold private links.
    assert {stat.S_IMODE(file.stat().st_mode) for file in files} == {0o600}


def test_folder_emails_are_refused_in_production(tmp_path):
    state = SimpleNamespace(
        email_sender=FolderEmailSender(tmp_path), settings=Settings(**PRODUCTION)
    )

    with pytest.raises(ApiError) as error:
        get_email_sender(SimpleNamespace(app=SimpleNamespace(state=state)))

    assert error.value.code == "email_unavailable"


TO = "ann@customer.example"
LINK = "https://app.example.com/verify-email#token=private-link"
MESSAGE = EmailMessage(to=TO, subject="Grüße", body=f"Olá, 你好\n{LINK}\n.\n" + "long " * 300)
EMAIL_SETTINGS = {
    "smtp_host": "smtp.example.com",
    "smtp_username": USERNAME,
    "smtp_password": PASSWORD,
    "email_from": "hello@example.com",
}


@pytest.fixture
def serve():
    servers = []

    def begin(**options):
        servers.append(start(SmtpServer(**options)))
        return servers[-1]

    yield begin
    for server in servers:
        server.shutdown()
        server.server_close()


@pytest.fixture
def server(serve):
    return serve()


def sender_for(server, **changes):
    options = {
        "host": "localhost",
        "port": server.port,
        "encryption": Encryption.NONE,
        "sender": Address("Reach, Copilot", addr_spec="hello@example.com"),
        "username": USERNAME,
        "password": PASSWORD,
        "timeout": 2,
    }
    return SmtpEmailSender(**options | changes)


def failure(sender, message=MESSAGE):
    with pytest.raises(EmailNotSent) as error:
        sender.send(message)
    for private in (TO, LINK, PASSWORD, USERNAME):
        assert private not in str(error.value)
    # Otherwise tracebacks, which the job queue stores, would show the original text.
    assert error.value.__cause__ is None and error.value.__suppress_context__
    return error.value


# Messages


def test_a_message_arrives_whole(server):
    sender_for(server).send(MESSAGE)

    (received,) = server.messages
    assert server.envelopes == [("FROM:<hello@example.com>", f"TO:<{TO}>")]
    assert received["From"].addresses[0].display_name == "Reach, Copilot"
    assert received["To"] == TO
    assert received["Subject"] == "Grüße"
    assert received["Message-ID"] == f"<{MESSAGE.id}@example.com>"
    assert abs(parsedate_to_datetime(received["Date"]).timestamp() - time.time()) < 60
    assert received.get_content_type() == "text/plain"
    assert received.get_content_charset() == "utf-8"
    assert received.get_content().splitlines() == MESSAGE.body.splitlines()


@pytest.mark.parametrize(
    "changes",
    [
        {"subject": "Hi\r\nBcc: eve@example.com"},
        {"subject": "Hi\nBcc: eve@example.com"},
        {"to": "ann@customer.example\r\nBcc: eve@example.com"},
        {"to": "ann@customer.example, eve@example.com"},
        {"to": ""},
    ],
)
def test_headers_and_recipients_cannot_be_added(server, changes):
    message = EmailMessage(**{"to": TO, "subject": "Hi", "body": "x"} | changes)

    assert not failure(sender_for(server), message).retryable
    assert server.connections == 0


# Encryption


def test_only_this_machine_may_be_reached_without_encryption():
    assert encryption_for("localhost", 1025) is Encryption.NONE
    assert encryption_for("smtp.example.com", 587) is Encryption.STARTTLS
    assert encryption_for("smtp.example.com", 25) is Encryption.STARTTLS
    assert encryption_for("smtp.example.com", 465) is Encryption.TLS
    assert encryption_for("localhost.example.com", 1025) is Encryption.STARTTLS


@pytest.mark.parametrize("encryption", [Encryption.TLS, Encryption.STARTTLS])
def test_the_login_is_sent_only_after_checking_the_certificate(serve, tmp_path, encryption):
    server_tls, trusting = certificate_for("localhost", tmp_path / "good.pem")
    other_tls, trusts_other = certificate_for("other.example", tmp_path / "other.pem")
    from_start = encryption is Encryption.TLS
    good = serve(tls=server_tls, tls_from_start=from_start)
    wrong_name = serve(tls=other_tls, tls_from_start=from_start)

    sender_for(good, encryption=encryption, tls=trusting).send(MESSAGE)
    assert good.logins == [(USERNAME, PASSWORD, True)]
    assert len(good.messages) == 1

    failure(sender_for(good, encryption=encryption))  # not a certificate the system trusts
    failure(sender_for(wrong_name, encryption=encryption, tls=trusts_other))
    assert len(good.logins) == 1
    assert wrong_name.logins == []


def test_a_server_without_encryption_is_refused(serve, tmp_path):
    plain = serve()
    refusing = serve(tls=certificate_for("localhost", tmp_path / "a.pem")[0])
    refusing.answers["STARTTLS"] = ["454 TLS not available"]

    assert not failure(sender_for(plain, encryption=Encryption.STARTTLS)).retryable
    assert failure(sender_for(refusing, encryption=Encryption.STARTTLS)).retryable
    assert plain.logins == refusing.logins == []


def test_the_default_checks_certificates():
    sender = build_email_sender(Settings(**EMAIL_SETTINGS))

    assert sender.encryption is Encryption.STARTTLS
    assert sender.tls.verify_mode is ssl.CERT_REQUIRED
    assert sender.tls.check_hostname
    assert PASSWORD not in repr(sender)


# Failures


def test_a_wrong_password_is_final(server):
    error = failure(sender_for(server, password="wrong"))

    assert not error.retryable
    assert "535" in error.reason
    assert server.messages == []


@pytest.mark.parametrize("command", ["CONNECT", "AUTH", "MAIL", "RCPT", "DATA"])
@pytest.mark.parametrize(("code", "retryable"), [(451, True), (421, True), (550, False)])
def test_the_status_decides_whether_to_try_again(server, command, code, retryable):
    server.answers[command] = [f"{code} no thanks {TO}"]

    error = failure(sender_for(server))

    assert error.retryable is retryable
    assert str(code) in error.reason
    assert server.messages == []


@pytest.mark.parametrize("command", ["CONNECT", "DATA"])
def test_a_hanging_server_is_given_up(server, command):
    server.hang_on = command
    started = time.monotonic()

    assert failure(sender_for(server, timeout=0.2)).retryable
    assert time.monotonic() - started < 2


def test_an_unreachable_server_can_be_tried_again(serve):
    server = serve()
    server.shutdown()
    server.server_close()

    assert failure(sender_for(server)).retryable


def test_a_bad_goodbye_after_acceptance_is_not_a_failure(server):
    server.answers["QUIT"] = ["451 confused"]

    sender_for(server).send(MESSAGE)

    assert len(server.messages) == 1


# Settings


@pytest.mark.parametrize("missing", EMAIL_SETTINGS)
@pytest.mark.parametrize("base", [{}, PRODUCTION])
def test_email_settings_must_be_complete(base, missing):
    with pytest.raises(ValidationError, match="must be set together") as error:
        Settings(**base | EMAIL_SETTINGS | {missing: None if missing == "email_from" else ""})
    assert PASSWORD not in str(error.value)


def test_email_is_optional_and_a_local_server_needs_no_login():
    local = {"smtp_host": "localhost", "email_from": "hello@example.com"}

    assert isinstance(build_email_sender(Settings(**PRODUCTION)), FakeEmailSender)
    assert isinstance(build_email_sender(Settings(**local)), SmtpEmailSender)
    assert isinstance(
        create_app(Settings(**PRODUCTION | EMAIL_SETTINGS)).state.email_sender, QueuedEmailSender
    )
    with pytest.raises(ValidationError, match="must be set together"):
        Settings(**PRODUCTION | local)


def test_a_sender_name_cannot_add_headers():
    with pytest.raises(ValidationError):
        Settings(**EMAIL_SETTINGS, email_from_name="Reach\nBcc: eve@example.com")


# The queue


@pytest.fixture
def settings(test_settings, server):
    return test_settings.model_copy(
        update=EMAIL_SETTINGS
        | {
            "smtp_host": "localhost",
            "smtp_port": server.port,
            "smtp_password": Settings(**EMAIL_SETTINGS).smtp_password,
        }
    )


@pytest.fixture
def app(database, redis_client, settings):
    return create_app(settings)


@contextmanager
def worker(app, settings):
    broker = app.state.broker
    for middleware in broker.middleware:
        if isinstance(middleware, Retries):
            middleware.min_backoff = 1
    declare_jobs(broker, app.state.engine, [email_job(settings)])
    running = Worker(broker, worker_timeout=20, worker_threads=1)
    running.start()
    try:
        yield
    finally:
        running.stop()


def wait_until(condition):
    deadline = time.monotonic() + 10
    while not condition():
        assert time.monotonic() < deadline, "Took too long"
        time.sleep(0.02)


def test_sign_up_email_survives_a_failing_service_and_stays_private(
    app, settings, server, redis_client, caplog, capsys
):
    server.answers["DATA"] = [f"451 try later {TO}"] * 2
    with TestClient(app) as client:
        body = {"email": TO, "password": "correct horse battery", "organization_name": "Acme"}
        assert client.post("/api/v1/auth/sign-up", json=body).status_code == 202
        (queued,) = redis_client.hvals("dramatiq:default.msgs")
        assert server.connections == 0

        with worker(app, settings):
            wait_until(lambda: server.messages)

        assert server.connections == 3
        text = server.messages[0].get_content()
        token = re.search(r"#token=(\S+)", text)[1]
        for private in (TO, token, "verify-email", "Confirm"):
            assert private.encode() not in queued
            assert private not in caplog.text + capsys.readouterr().out
        confirm = {"token": token, "password": body["password"]}
        assert client.post("/api/v1/auth/verify-email", json=confirm).status_code == 204


def test_a_refused_message_is_logged_and_not_repeated(app, settings, server, redis_client, caplog):
    server.answers["RCPT"] = [f"550 unknown person {TO}"]
    app.state.email_sender.send(MESSAGE)

    with worker(app, settings):
        wait_until(lambda: "email_not_sent" in caplog.text)
        wait_until(lambda: not redis_client.hlen("dramatiq:default.msgs"))

    assert "550" in caplog.text
    assert TO not in caplog.text
    assert server.connections == 1


def test_stored_failures_hold_nothing_private(app, settings, server, redis_client):
    """The queue saves a traceback with each message it will try again."""
    server.answers["RCPT"] = [f"451 later {TO}"] * 6
    app.state.email_sender.send(MESSAGE)

    with worker(app, settings):
        wait_until(lambda: redis_client.hlen("dramatiq:default.XQ.msgs"))

    (failed,) = redis_client.hvals("dramatiq:default.XQ.msgs")
    assert b"451" in failed
    assert TO.encode() not in failed and b"private-link" not in failed
    assert server.connections == 6


def test_old_or_foreign_messages_are_dropped(app, settings, server, caplog):
    job = email_job(settings)
    cipher = app.state.email_sender.cipher
    old = cipher.encrypt_at_time(b"{}", int(time.time()) - LONGEST_WAIT_SECONDS - 5)
    foreign = Fernet(Fernet.generate_key()).encrypt(b"{}")

    for sealed in (old, foreign):
        caplog.clear()
        job.run(None, sealed.decode())
        assert "waited too long, or the session secret changed" in caplog.text
    assert server.connections == 0


def test_a_worker_without_email_settings_does_not_lose_messages(app, test_settings):
    sealed = app.state.email_sender.cipher.encrypt(b"{}").decode()

    with pytest.raises(EmailNotSent) as error:
        email_job(test_settings).run(None, sealed)
    assert error.value.retryable


# The test command


def configure(monkeypatch, server, **changes):
    values = EMAIL_SETTINGS | {"smtp_host": "localhost", "smtp_port": server.port} | changes
    for name, value in values.items():
        monkeypatch.setenv(f"REACH_{name.upper()}", str(value))


def test_the_command_sends_one_email(monkeypatch, server, capsys):
    configure(monkeypatch, server)

    send_test_email.main([TO])

    assert "accepted" in capsys.readouterr().out
    assert server.messages[0]["To"] == TO


def test_the_command_explains_a_failure(monkeypatch, server):
    with pytest.raises(SystemExit, match="REACH_SMTP_HOST"):
        send_test_email.main([TO])

    configure(monkeypatch, server, smtp_password="wrong")
    with pytest.raises(SystemExit, match="Not sent: SMTPAuthenticationError, SMTP status 535"):
        send_test_email.main([TO])


def test_workers_get_a_mailer_only_when_email_can_really_be_sent():
    ready = build_mailer(Settings(**PRODUCTION, **EMAIL_SETTINGS))

    assert isinstance(ready.sender, SmtpEmailSender)
    assert ready.web_url == "https://app.example.com"
    assert build_mailer(Settings(**PRODUCTION)) is None
