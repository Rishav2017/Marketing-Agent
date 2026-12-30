"""The backend of the public demo. It is not how the product runs: see demo-site/README.md.

It is the real app on a database of made-up data, with these differences:
- Buttons sign a visitor in as the demo owner or publisher. Accounts cannot be made or changed.
- Jobs run at once inside the request that asks for them, because there is no worker.
- Redis is kept in memory, and the AI, Google and websites are stand-ins.
It refuses to start with real providers or keys.
"""

import json
import re
import sys
from dataclasses import replace
from pathlib import Path
from typing import Annotated, Any, Literal

import fakeredis
from dramatiq import Broker, Message
from fastapi import Form, Request
from fastapi.responses import HTMLResponse, RedirectResponse, Response
from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Receive, Scope, Send
from starlette.types import Message as Event

sys.path.insert(0, str(Path(__file__).parent))

from e2e_ai import ScriptedAI
from e2e_website import made_up_network
from search import DemoSearch

from reach_copilot import db, main
from reach_copilot.auth.dependencies import SessionStrategyDep
from reach_copilot.auth.router import start_session
from reach_copilot.demo.base import ORGANIZATION_ID, demo_id
from reach_copilot.discovery import google
from reach_copilot.errors import error_response
from reach_copilot.jobs.job import JobContext, TrackedJob
from reach_copilot.jobs.runs import RunFailed, change, failed
from reach_copilot.jobs.worker import JOBS
from reach_copilot.knowledge import isolation
from reach_copilot.models import Role, User
from reach_copilot.profile import suggestions
from reach_copilot.providers import build
from reach_copilot.rate_limits import Limit, RateLimiter, WhenDown
from reach_copilot.settings import DEV_SESSION_SECRET, Settings
from reach_copilot.tenancy import organization_session

BY_NAME = {job.name: job for job in JOBS}

# What would lock the next visitor out, rename the demo, send email, take in outside files, or
# make our server contact an address that a visitor typed.
SWITCHED_OFF = re.compile(
    r"/api/v1/(auth/(?!me$|sign-out$)|invitations|organizations$"
    r"|organizations/[^/]+/?$"
    r"|organizations/[^/]+/(deletion|leave|invitations|members|data-export"
    r"|knowledge/sources/files|research-tools))"
)
# A scan runs inside one request of at most 60 seconds, so it must not get more to search for.
NOTHING_ADDED = re.compile(r"/api/v1/organizations/[^/]+/search-queries(/generate)?/?$")
# Limits count per organization, and here all visitors share one.
MORE_GENEROUS = 5
SAFE = {"GET", "HEAD", "OPTIONS"}


class RunAtOnce(Broker):
    """Runs a job in the request that sends it."""

    def __init__(self) -> None:
        super().__init__(middleware=[])
        self.context: JobContext | None = None

    def enqueue(self, message: Message[Any], *, delay: int | None = None) -> Message[Any]:
        job = BY_NAME.get(message.actor_name)
        if job is None or self.context is None:
            raise RuntimeError(f"No such job in the demo: {message.actor_name}")
        try:
            job.run(self.context, *message.args, **message.kwargs)
        except Exception as error:
            print(f"demo_job_failed job={job.name} error={type(error).__name__}", flush=True)
            if isinstance(job, TrackedJob):
                self.fail(message)
        return message

    def fail(self, message: Message[Any]) -> None:
        organization_id, run_id = message.args[:2]
        reason = RunFailed("internal_error", "Something went wrong. Please try again.")
        with organization_session(self.context.engine, organization_id) as session:
            change(session, run_id, failed(reason))
            session.commit()


class SharedLimiter(RateLimiter):
    def take(self, *uses: tuple[Limit, str], when_down: WhenDown = "allow") -> None:
        larger = [(replace(limit, count=limit.count * MORE_GENEROUS), who) for limit, who in uses]
        super().take(*larger, when_down=when_down)


class DemoRules:
    """Refuses what is switched off, and marks cookies for https only."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path, method = scope["path"], scope["method"]
        if (method not in SAFE and SWITCHED_OFF.match(path)) or (
            method == "POST" and NOTHING_ADDED.match(path)
        ):
            message = "This is switched off in the demo."
            await error_response(403, "demo_only", message)(scope, receive, send)
            return

        async def secure(event: Event) -> None:
            if event["type"] == "http.response.start":
                headers = MutableHeaders(scope=event)
                headers["X-Robots-Tag"] = "noindex"
                cookies = headers.getlist("set-cookie")
                if cookies and scope_is_https:
                    del headers["set-cookie"]
                    for cookie in cookies:
                        headers.append("set-cookie", f"{cookie}; Secure")
            await send(event)

        await self.app(scope, receive, secure)


def demo_settings() -> Settings:
    settings = Settings()
    chosen = [
        settings.search_provider,
        settings.embedding_provider,
        settings.llm_provider,
        *settings.ai_engines.values(),
    ]
    keys = [name for name in Settings.model_fields if name.endswith("_api_key")]
    if set(chosen) != {"fake"} or any(getattr(settings, key) for key in keys):
        raise RuntimeError("The demo runs with stand-ins only.")
    if settings.environment == "production" or settings.smtp_host:
        raise RuntimeError("The demo is not a production server.")
    if settings.session_secret.get_secret_value() == DEV_SESSION_SECRET:
        raise RuntimeError("REACH_SESSION_SECRET must be a private value.")
    return settings


settings = demo_settings()
scope_is_https = settings.web_url.scheme == "https"
suggestions.Network = made_up_network
isolation.COMMAND = [
    sys.executable,
    str(Path(__file__).with_name("read_source.py")),
    json.dumps([path for path in sys.path if path]),
]
build.FakeLLMClient = ScriptedAI
build.FakeSearch = DemoSearch

memory = fakeredis.FakeServer()
broker = RunAtOnce()
main.build_redis = google.build_redis = lambda *_, **__: fakeredis.FakeRedis(server=memory)
main.build_broker = lambda _: broker

# Vercel freezes an idle server and Neon falls asleep, so a kept connection may be dead without a
# sign. Asking a dead one whether it lives can hang, so old ones are dropped unasked.
db.ENGINE_OPTIONS["pool_recycle"] = 30
db.ENGINE_OPTIONS["connect_args"] |= {"connect_timeout": 15, "tcp_user_timeout": 5000}

app = main.create_app(settings)
app.state.rate_limiter = SharedLimiter(
    app.state.limits_redis, settings.session_secret.get_secret_value()
)
broker.context = JobContext(app.state.engine, broker)


REFRESHING = """<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width"><title>Reach Copilot demo</title>
<h1>The demo is being refreshed</h1><p>Please try again in a minute.</p>
<p><a href="/">Back to the start</a></p></html>"""


@app.post("/api/v1/demo", include_in_schema=False)
async def open_demo(
    request: Request,
    strategy: SessionStrategyDep,
    person: Annotated[Literal[Role.OWNER, Role.PUBLISHER], Form()] = Role.OWNER,
) -> Response:
    """A plain form posts here, so it works before any script has loaded.

    The browser shows the answer as a page, so a failure must be a page too.
    """
    try:
        user = await strategy.database.session.get(User, demo_id(person))
        if user is None:
            raise LookupError("The demo data is missing.")
        signed_in = await start_session(user, request, strategy)
    except Exception as error:
        print(f"demo_not_opened error={type(error).__name__}", flush=True)
        return HTMLResponse(REFRESHING, status_code=503, headers={"Retry-After": "60"})
    page = "/replies" if "person" in await request.form() else ""
    response = RedirectResponse(f"/organizations/{ORGANIZATION_ID}{page}", status_code=303)
    for cookie in signed_in.headers.getlist("set-cookie"):
        response.headers.append("set-cookie", cookie)
    return response


@app.get("/api/v1/demo", include_in_schema=False)
def reload_after_failure() -> Response:
    return RedirectResponse("/", status_code=303)


app.add_middleware(DemoRules)
