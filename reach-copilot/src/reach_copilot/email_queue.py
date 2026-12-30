"""Hands emails to the workers, which can try again when the email service fails.

Emails hold private links, and Redis keeps queued and failed messages. So each email is
encrypted with a key made from the session secret, which is never stored in Redis. Whoever has
that secret can already make sign-up and reset links, so the key opens nothing new to them.
"""

import base64
import hashlib
import hmac
import json
from dataclasses import asdict

import structlog
from cryptography.fernet import Fernet, InvalidToken
from dramatiq import Broker

from reach_copilot.email import (
    EmailMessage,
    EmailNotSent,
    EmailSender,
    SmtpEmailSender,
    build_email_sender,
)
from reach_copilot.jobs.job import JobContext, SystemJob, system_job
from reach_copilot.monitoring import report_error
from reach_copilot.settings import Settings

# Links to confirm an email or reset a password stop working after an hour.
LONGEST_WAIT_SECONDS = 60 * 60
TIME_LIMIT_SECONDS = 2 * 60

log = structlog.get_logger(__name__)


class QueuedEmailSender:
    def __init__(self, broker: Broker, settings: Settings) -> None:
        self.broker = broker
        self.cipher = email_cipher(settings)
        self.job = email_job(settings)

    def send(self, message: EmailMessage) -> None:
        sealed = self.cipher.encrypt(json.dumps(asdict(message)).encode())
        self.job.send(self.broker, sealed.decode())


def build_web_email_sender(settings: Settings, broker: Broker) -> EmailSender:
    """Real email goes through the queue. Development senders work at once, without a worker."""
    sender = build_email_sender(settings)
    if isinstance(sender, SmtpEmailSender):
        return QueuedEmailSender(broker, settings)
    return sender


def email_job(settings: Settings) -> SystemJob[[str]]:
    sender = build_email_sender(settings)
    cipher = email_cipher(settings)

    @system_job(time_limit_seconds=TIME_LIMIT_SECONDS)
    def send_queued_email(_context: JobContext, sealed: str) -> None:
        try:
            if not isinstance(sender, SmtpEmailSender):
                raise EmailNotSent("this worker has no email settings", retryable=True)
            sender.send(open_sealed(cipher, sealed))
        except EmailNotSent as error:
            if error.retryable:
                raise  # the queue tries again, and reports the last failure
            log.error("email_not_sent", reason=error.reason)
            report_error(error, job="send_queued_email")

    return send_queued_email


def open_sealed(cipher: Fernet, sealed: str) -> EmailMessage:
    try:
        return EmailMessage(**json.loads(cipher.decrypt(sealed, ttl=LONGEST_WAIT_SECONDS)))
    except InvalidToken:
        raise EmailNotSent("waited too long, or the session secret changed") from None


def email_cipher(settings: Settings) -> Fernet:
    secret = settings.session_secret.get_secret_value().encode()
    key = hmac.digest(secret, b"reach-copilot queued email", hashlib.sha256)
    return Fernet(base64.urlsafe_b64encode(key))
