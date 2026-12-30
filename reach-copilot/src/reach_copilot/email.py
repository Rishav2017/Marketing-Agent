"""Sending email. Errors and logs here never hold an address, a link or message text."""

import contextlib
import json
import os
import smtplib
import ssl
import time
import uuid
from collections.abc import Iterator
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from email.errors import MessageError
from email.headerregistry import Address
from email.message import EmailMessage as MimeMessage
from email.policy import SMTP
from email.utils import format_datetime
from enum import Enum
from pathlib import Path
from typing import Annotated, NamedTuple, Protocol

import structlog
from fastapi import Depends, Request

from reach_copilot.errors import ApiError
from reach_copilot.settings import LOCAL_HOSTS, Settings

SMTP_TIMEOUT_SECONDS = 15
# Encrypted from the first byte. Other ports start in plain text and switch with STARTTLS.
TLS_PORTS = {465, 2465}

log = structlog.get_logger(__name__)


@dataclass(frozen=True)
class EmailMessage:
    to: str
    subject: str
    # Often holds a private link, so it stays out of printed output.
    body: str = field(repr=False)
    # Stays the same when sending is tried again, so mail services can spot a repeat.
    id: str = field(default_factory=lambda: uuid.uuid4().hex)


class EmailNotSent(Exception):
    """`retryable` says whether trying later could help. The text is safe to log."""

    def __init__(self, reason: str, *, retryable: bool = False) -> None:
        super().__init__(reason)
        self.reason = reason
        self.retryable = retryable


class EmailSender(Protocol):
    def send(self, message: EmailMessage) -> None: ...


class Mailer(NamedTuple):
    """What a background job needs to write and send an email."""

    sender: EmailSender
    # Links in emails start with it. No slash at the end.
    web_url: str


class FakeEmailSender:
    """For development and tests."""

    def __init__(self) -> None:
        self.sent: list[EmailMessage] = []

    def send(self, message: EmailMessage) -> None:
        self.sent.append(message)


class FolderEmailSender:
    """Writes each message to a JSON file, for browser tests and trying the app locally."""

    def __init__(self, folder: Path) -> None:
        self.folder = folder

    def send(self, message: EmailMessage) -> None:
        self.folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        # The names sort by time. Renaming means nobody reads half a message.
        target = self.folder / f"{time.time_ns()}-{uuid.uuid4().hex}.json"
        unfinished = target.with_suffix(".tmp")
        with open(os.open(unfinished, os.O_CREAT | os.O_WRONLY, 0o600), "w") as file:
            json.dump(asdict(message), file)
        unfinished.rename(target)


STAND_INS = (FakeEmailSender, FolderEmailSender)


class Encryption(Enum):
    TLS = "tls"
    STARTTLS = "starttls"
    NONE = "none"


def encryption_for(host: str, port: int) -> Encryption:
    """Only a mail server on this same machine may be used without encryption."""
    if port in TLS_PORTS:
        return Encryption.TLS
    return Encryption.NONE if host in LOCAL_HOSTS else Encryption.STARTTLS


@dataclass(frozen=True)
class SmtpEmailSender:
    """Works with any email service. Makes one attempt and raises EmailNotSent if it fails."""

    host: str
    port: int
    encryption: Encryption
    sender: Address
    username: str = ""
    password: str = field(default="", repr=False)
    timeout: float = SMTP_TIMEOUT_SECONDS
    # Checks the server's certificate and name.
    tls: ssl.SSLContext = field(default_factory=ssl.create_default_context, repr=False)

    def send(self, message: EmailMessage) -> None:
        mime = self.build(message)
        # Library errors quote addresses and the server's answer, so they are not chained.
        try:
            with self.connect() as client:
                client.send_message(mime, self.sender.addr_spec, [message.to])
        except (smtplib.SMTPException, OSError) as error:
            raise as_email_not_sent(error) from None

    def build(self, message: EmailMessage) -> MimeMessage:
        """The standard library refuses line breaks in headers, so nobody can add their own."""
        mime = MimeMessage(policy=SMTP.clone(cte_type="7bit"))
        try:
            mime["From"] = self.sender
            mime["To"] = Address(addr_spec=message.to)
            mime["Subject"] = message.subject
            mime["Date"] = format_datetime(datetime.now(UTC))
            mime["Message-ID"] = f"<{message.id}@{self.sender.domain}>"
            mime["Auto-Submitted"] = "auto-generated"  # asks for no out-of-office replies
            mime.set_content(message.body)
        except (ValueError, IndexError, MessageError):  # the parser raises any of these
            raise EmailNotSent("the message has an invalid header") from None
        return mime

    @contextlib.contextmanager
    def connect(self) -> Iterator[smtplib.SMTP]:
        name = self.sender.domain
        client: smtplib.SMTP
        if self.encryption is Encryption.TLS:
            client = smtplib.SMTP_SSL(
                self.host, self.port, name, timeout=self.timeout, context=self.tls
            )
        else:
            client = smtplib.SMTP(self.host, self.port, name, self.timeout)
        try:
            if self.encryption is Encryption.STARTTLS:
                client.starttls(context=self.tls)  # raises if the server does not offer it
            if self.username:
                client.login(self.username, self.password)
            yield client
            # The message is accepted by now. A bad goodbye must not cause a second one.
            with contextlib.suppress(smtplib.SMTPException, OSError):
                client.quit()
        finally:
            client.close()


def as_email_not_sent(error: Exception) -> EmailNotSent:
    if isinstance(error, smtplib.SMTPRecipientsRefused):
        code: int | None = next(iter(error.recipients.values()))[0]
    else:
        code = getattr(error, "smtp_code", None)
    kind = type(error).__name__
    if code is not None:
        # SMTP answers from 500 are final. Lower ones ask to try again later.
        return EmailNotSent(f"{kind}, SMTP status {code}", retryable=code < 500)
    return EmailNotSent(kind, retryable=not isinstance(error, smtplib.SMTPNotSupportedError))


def build_email_sender(settings: Settings) -> EmailSender:
    """The one place that chooses how email is sent."""
    if settings.email_folder:
        return FolderEmailSender(settings.email_folder)
    if not settings.smtp_host:
        return FakeEmailSender()
    return SmtpEmailSender(
        host=settings.smtp_host,
        port=settings.smtp_port,
        encryption=encryption_for(settings.smtp_host, settings.smtp_port),
        sender=Address(settings.email_from_name, addr_spec=settings.email_from or ""),
        username=settings.smtp_username,
        password=settings.smtp_password.get_secret_value(),
    )


def build_mailer(settings: Settings) -> Mailer | None:
    """For notification emails. None in production until email is set up, so they wait."""
    sender = build_email_sender(settings)
    if settings.environment == "production" and isinstance(sender, STAND_INS):
        return None
    return Mailer(sender, str(settings.web_url).rstrip("/"))


def deliver(sender: EmailSender, message: EmailMessage) -> None:
    """Send after the response. A failure is logged, and the person can ask again."""
    try:
        sender.send(message)
    except Exception as error:
        # Only the kind of error: its text could hold the address or the link.
        log.error("email_not_sent", error=type(error).__name__)


def get_email_sender(request: Request) -> EmailSender:
    sender: EmailSender = request.app.state.email_sender
    if request.app.state.settings.environment == "production" and isinstance(sender, STAND_INS):
        raise ApiError(503, "email_unavailable", "Email is not available")
    return sender


EmailSenderDep = Annotated[EmailSender, Depends(get_email_sender)]
