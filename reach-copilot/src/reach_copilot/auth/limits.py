"""How often people may try to sign in, sign up and ask for emails.

Every limit counts attempts before looking anything up, whether or not the account exists, so
an answer of 429 says nothing about an address.

Locking people out: anyone can fail to sign in with someone else's email address. So the
strict limit on an address counts each client separately. A second, much higher limit counts
all clients together, to slow down guessing from many computers. An attacker with enough
computers can use that one up, and it would then keep the real person out too. Two things
prevent this:

- A browser that has signed in keeps a device cookie. Its attempts are counted on their own,
  apart from everyone else's.
- A password reset gives the browser that cookie too, so it always leads back in. Emails are
  counted separately for each kind. Using up the resets for an existing account means that its
  owner has just received that many working links.
"""

import hashlib
import hmac
import secrets
from datetime import timedelta
from typing import Literal

from fastapi import Request, Response
from starlette.concurrency import run_in_threadpool

from reach_copilot.client_address import client_address
from reach_copilot.rate_limits import Limit, RateLimiter, limit, minutes
from reach_copilot.settings import Settings

DEVICE_COOKIE = "reach_device"
DEVICE_SECONDS = 180 * 24 * 60 * 60

HOUR = timedelta(hours=1)

SIGN_IN_PER_CLIENT = Limit("sign-in-client", 30, minutes(5))
SIGN_IN_PER_ACCOUNT_AND_CLIENT = Limit("sign-in-account-client", 10, minutes(15))
SIGN_IN_PER_ACCOUNT = Limit("sign-in-account", 100, HOUR)
SIGN_IN_PER_DEVICE = Limit("sign-in-device", 10, minutes(15))

SIGN_UP_PER_CLIENT = Limit("sign-up-client", 10, HOUR)
EMAILS_PER_CLIENT = Limit("emails-client", 30, HOUR)
# Links in emails work for an hour, so this must not be longer than that.
EMAILS_PER_ADDRESS = {
    kind: Limit(f"emails-{kind}", 5, HOUR) for kind in ("sign-up", "verify", "reset")
}

# For endpoints that take a link from an email. They check a password or are slow.
link_limit = limit("email-link-client", 30, per=minutes(5))


async def limit_sign_in(request: Request, email: str) -> None:
    """Goes on without limits while Redis is down, so that people can still sign in."""
    account, client = email.lower(), client_address(request)
    if device := known_device(request, account):
        uses = [(SIGN_IN_PER_DEVICE, device)]
    else:
        uses = [
            (SIGN_IN_PER_CLIENT, client),
            (SIGN_IN_PER_ACCOUNT_AND_CLIENT, f"{client} {account}"),
            (SIGN_IN_PER_ACCOUNT, account),
        ]
    limiter: RateLimiter = request.app.state.rate_limiter
    await run_in_threadpool(limiter.take, *uses, when_down="allow")


async def limit_emails(
    request: Request, email: str, kind: Literal["sign-up", "verify", "reset"]
) -> None:
    """Refuses while Redis is down. Otherwise we could be used to flood someone's inbox."""
    client = client_address(request)
    uses = [(EMAILS_PER_CLIENT, client), (EMAILS_PER_ADDRESS[kind], email.lower())]
    if kind == "sign-up":
        uses.append((SIGN_UP_PER_CLIENT, client))
    limiter: RateLimiter = request.app.state.rate_limiter
    await run_in_threadpool(limiter.take, *uses, when_down="refuse")


def remember_device(response: Response, settings: Settings, email: str) -> None:
    """Call after the person proved that the account is theirs. This is not a login."""
    device = secrets.token_urlsafe(16)
    response.set_cookie(
        DEVICE_COOKIE,
        f"{device}.{device_signature(settings, device, email.lower())}",
        max_age=DEVICE_SECONDS,
        secure=settings.environment == "production",
        httponly=True,
        samesite="lax",
    )


def known_device(request: Request, account: str) -> str | None:
    """This browser's name, if it has signed in to this account before."""
    device, _, signature = request.cookies.get(DEVICE_COOKIE, "").partition(".")
    expected = device_signature(request.app.state.settings, device, account)
    # As bytes, because comparing text fails on unusual characters.
    return device if hmac.compare_digest(signature.encode(), expected.encode()) else None


def device_signature(settings: Settings, device: str, account: str) -> str:
    secret = settings.session_secret.get_secret_value().encode()
    return hmac.new(secret, f"device:{device}:{account}".encode(), hashlib.sha256).hexdigest()
