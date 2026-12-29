"""What everything started for the browser tests checks before it touches anything."""

import sys

from reach_copilot.demo.base import DemoRefusedError
from reach_copilot.demo.seed import refuse_unsafe_place
from reach_copilot.settings import Settings


def e2e_settings() -> Settings:
    """The settings, or an exit if they name real services or data that must not be erased."""
    Settings.model_config["env_file"] = None  # keep a developer's own .env out of the tests
    settings = Settings()
    if settings.environment != "test":
        sys.exit("REACH_ENVIRONMENT must be test.")
    try:
        refuse_unsafe_place(settings)
    except DemoRefusedError as error:
        sys.exit(f"REACH_DATABASE_URL: {error}")
    if not (settings.database_url.path or "").endswith("_e2e_test"):
        sys.exit("REACH_DATABASE_URL must name a database ending in _e2e_test: it gets erased.")
    if (settings.redis_url.path or "/").strip("/") in ("", "0"):
        sys.exit("REACH_REDIS_URL must name a database number other than 0: it gets erased.")

    providers = [
        settings.search_provider,
        settings.embedding_provider,
        settings.llm_provider,
        *settings.ai_engines.values(),
    ]
    if set(providers) != {"fake"}:
        sys.exit("The browser tests run with fake providers only.")
    real = [name for name in Settings.model_fields if name.endswith("_api_key")]
    for name in [*real, "smtp_host", "sentry_dsn"]:
        if getattr(settings, name):
            sys.exit(f"Unset REACH_{name.upper()}: the browser tests must not reach real services.")
    if settings.email_folder is None:
        sys.exit("REACH_EMAIL_FOLDER must be set: the tests read the emails there.")
    return settings
