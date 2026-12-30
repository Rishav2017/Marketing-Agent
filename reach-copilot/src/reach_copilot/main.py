"""Web application entry point."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from redis.exceptions import RedisError
from sqlalchemy import text
from sqlalchemy.exc import OperationalError

from reach_copilot.agents.router import router as agents_router
from reach_copilot.analytics.router import router as analytics_router
from reach_copilot.audit.router import router as audit_router
from reach_copilot.auth.router import router as auth_router
from reach_copilot.body_limit import BodyLimitMiddleware
from reach_copilot.csrf import CsrfMiddleware
from reach_copilot.db import SessionDep, build_async_engine, build_engine
from reach_copilot.discovery.router import router as discovery_router
from reach_copilot.email_queue import build_web_email_sender
from reach_copilot.errors import ApiError, ErrorResponse, add_error_handlers
from reach_copilot.integrations.router import router as integrations_router
from reach_copilot.jobs.broker import build_broker
from reach_copilot.jobs.router import router as job_runs_router
from reach_copilot.knowledge.router import router as knowledge_router
from reach_copilot.logs import configure_logging
from reach_copilot.middleware import add_request_middleware
from reach_copilot.monitoring import configure_monitoring
from reach_copilot.notifications.router import router as notifications_router
from reach_copilot.organization_data.router import router as organization_data_router
from reach_copilot.organizations.router import own_router as own_organization_router
from reach_copilot.organizations.router import router as organizations_router
from reach_copilot.overview.router import router as overview_router
from reach_copilot.policies.router import router as policies_router
from reach_copilot.posters.router import router as posters_router
from reach_copilot.profile.confirmation_router import router as profile_confirmation_router
from reach_copilot.profile.router import routers as profile_routers
from reach_copilot.rate_limits import RateLimiter
from reach_copilot.redis_client import build_redis
from reach_copilot.replies.listing import router as replies_list_router
from reach_copilot.replies.published_router import router as published_replies_router
from reach_copilot.replies.publishing_router import publishing_router
from reach_copilot.replies.router import router as replies_router
from reach_copilot.replies.style_router import router as style_examples_router
from reach_copilot.replies.workflow_router import limit_router, requests_router, workflow_router
from reach_copilot.research.router import router as research_tools_router
from reach_copilot.results.router import links_router
from reach_copilot.results.router import router as results_router
from reach_copilot.scoring.router import router as scoring_router
from reach_copilot.settings import Settings
from reach_copilot.subreddit_app.router import router as subreddit_app_router
from reach_copilot.team.invitations import invited_router
from reach_copilot.team.invitations import router as invitations_router
from reach_copilot.team.members import router as members_router
from reach_copilot.threads.router import router as threads_router
from reach_copilot.usage.config import check_files
from reach_copilot.usage.router import router as usage_router
from reach_copilot.visibility.router import router as visibility_router


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    yield
    app.state.engine.dispose()
    await app.state.async_engine.dispose()
    app.state.redis.close()
    app.state.limits_redis.close()


def create_app(settings: Settings | None = None) -> FastAPI:
    """Build a fresh app, so each test can have its own."""
    settings = settings or Settings()
    configure_logging(settings)
    configure_monitoring(settings)
    check_files(settings)
    app = FastAPI(
        title="Reach Copilot",
        lifespan=lifespan,
        # Without this address the docs pages are off too.
        openapi_url=None if settings.environment == "production" else "/openapi.json",
        responses={"default": {"model": ErrorResponse, "description": "Any failure"}},
    )
    app.state.settings = settings
    app.state.engine = build_engine(settings)
    app.state.async_engine = build_async_engine(settings)
    app.state.redis = build_redis(settings)
    # Gives up quickly, because people are waiting for these requests.
    app.state.limits_redis = build_redis(settings, timeout=1, retries=1)
    app.state.rate_limiter = RateLimiter(
        app.state.limits_redis, settings.session_secret.get_secret_value()
    )
    app.state.broker = build_broker(app.state.redis)  # for sending background jobs
    app.state.email_sender = build_web_email_sender(settings, app.state.broker)
    add_error_handlers(app)
    app.include_router(auth_router)
    app.include_router(organizations_router)
    app.include_router(own_organization_router)
    app.include_router(organization_data_router)
    app.include_router(audit_router)
    for router in profile_routers:
        app.include_router(router)
    app.include_router(profile_confirmation_router)
    app.include_router(posters_router)
    app.include_router(policies_router)
    app.include_router(knowledge_router)
    app.include_router(members_router)
    app.include_router(invitations_router)
    app.include_router(invited_router)
    app.include_router(job_runs_router)
    app.include_router(notifications_router)
    app.include_router(integrations_router)
    app.include_router(research_tools_router)
    app.include_router(subreddit_app_router)
    app.include_router(threads_router)
    app.include_router(replies_router)
    app.include_router(replies_list_router)
    app.include_router(workflow_router)
    app.include_router(publishing_router)
    app.include_router(published_replies_router)
    app.include_router(style_examples_router)
    app.include_router(requests_router)
    app.include_router(limit_router)
    app.include_router(results_router)
    app.include_router(links_router)
    app.include_router(analytics_router)
    app.include_router(overview_router)
    app.include_router(scoring_router)
    app.include_router(discovery_router)
    app.include_router(visibility_router)
    app.include_router(usage_router)
    app.include_router(agents_router)

    @app.get("/health")
    def health() -> dict[str, str]:
        """The app is running."""
        return {"status": "ok"}

    @app.get("/ready")
    def ready(session: SessionDep) -> dict[str, str]:
        """The app is running and can reach its database and Redis."""
        try:
            session.execute(text("SELECT 1"))
        except OperationalError as error:
            raise ApiError(503, "database_unavailable", "Database unavailable") from error
        try:
            app.state.redis.ping()
        except RedisError as error:
            raise ApiError(503, "redis_unavailable", "Redis unavailable") from error
        return {"status": "ready"}

    app.add_middleware(BodyLimitMiddleware)
    app.add_middleware(CsrfMiddleware, settings=settings)
    add_request_middleware(app, settings)  # Keep last, so it wraps all other middleware.
    return app


app = create_app()
