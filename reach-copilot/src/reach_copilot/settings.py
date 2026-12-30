"""Settings for the running app. Organization details live in the database, not here."""

from ipaddress import IPv4Network, IPv6Network
from pathlib import Path
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import (
    BeforeValidator,
    EmailStr,
    Field,
    HttpUrl,
    NonNegativeInt,
    PositiveInt,
    PostgresDsn,
    RedisDsn,
    SecretStr,
    field_validator,
    model_validator,
)
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

from reach_copilot.policies.meaning import DEFAULT_RECHECK_PERIOD
from reach_copilot.providers.ai_engines import EngineName
from reach_copilot.providers.llm import Purpose

DEV_SESSION_SECRET = "dev-only-secret-do-not-use-in-production"
MIN_SECRET_LENGTH = 32
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}


def split_list(value: object) -> object:
    """Read "10.0.0.0/8, 192.0.2.7" as a list."""
    if not isinstance(value, str):
        return value
    return [part.strip() for part in value.split(",") if part.strip()]


Networks = Annotated[tuple[IPv4Network | IPv6Network, ...], NoDecode, BeforeValidator(split_list)]


class Settings(BaseSettings):
    """Read from REACH_* environment variables, then from a local .env file."""

    model_config = SettingsConfigDict(
        env_prefix="REACH_",
        env_file=".env",
        extra="ignore",
        hide_input_in_errors=True,  # keep secrets out of logs
    )

    environment: Literal["development", "test", "production"] = "development"
    # Local development value only. Production must set its own.
    database_url: PostgresDsn = PostgresDsn("postgresql+psycopg://reach:reach@localhost:5432/reach")
    redis_url: RedisDsn = RedisDsn("redis://localhost:6379/0")
    session_secret: SecretStr = SecretStr(DEV_SESSION_SECRET)
    # Where people open the app. Links in emails start with it.
    web_url: HttpUrl = HttpUrl("http://localhost:3000")
    # Our own proxies. Only they may say, in X-Forwarded-For, which client they speak for.
    trusted_proxies: Networks = ()
    # Development and tests only: emails are written here as files instead of being sent.
    email_folder: Path | None = None
    # Error monitoring is off while this is empty.
    sentry_dsn: SecretStr | None = None

    # Email is off while smtp_host is empty: a fake keeps it in memory, and production refuses
    # sign-ups and invitations. Ports 465 and 2465 use TLS from the start, others STARTTLS.
    smtp_host: str = ""
    smtp_port: int = Field(default=587, ge=1, le=65535)
    smtp_username: str = ""
    smtp_password: SecretStr = SecretStr("")
    email_from: EmailStr | None = None
    email_from_name: str = Field(default="Reach Copilot", pattern=r"^[^\x00-\x1f\x7f]*$")

    # Outside services. Fakes are refused in production when a provider is built.
    # The Google search. With "none" there are no ranking scans, and fresh scans need a research
    # tool that the organization connected.
    search_provider: Literal["none", "fake", "serper"] = "fake"
    serper_api_key: SecretStr | None = None
    # The organization whose research tools search for everyone. Its owner signs in to them once,
    # and nobody else can connect their own. Empty means that each organization connects its own.
    research_organization_id: UUID | None = None
    # The most Google searches any organization may make in a calendar month (UTC), whatever
    # its plan allows.
    search_monthly_budget: NonNegativeInt = 10_000
    # For all organizations together. Serper's smallest plan allows 50.
    search_calls_per_second: PositiveInt = 10
    embedding_provider: Literal["fake", "voyage"] = "fake"
    # The engines that are switched on. A "real" one without its key is left out.
    ai_engines: dict[EngineName, Literal["fake", "real"]] = {name: "fake" for name in EngineName}
    openai_api_key: SecretStr | None = None
    perplexity_api_key: SecretStr | None = None
    gemini_api_key: SecretStr | None = None
    # Overrides the models in providers/web_engines.py.
    ai_engine_models: dict[EngineName, Annotated[str, Field(min_length=1)]] = {}
    # Days until an engine's answer texts are deleted. Engines not named here keep theirs.
    ai_answer_days: dict[EngineName, PositiveInt] = {EngineName.GEMINI: 30}
    voyage_api_key: SecretStr | None = None
    # claude_code uses the Claude plan of whoever runs the app, so production refuses it.
    # custom is any other service with an API like OpenAI's chat completions, at llm_base_url.
    llm_provider: Literal[
        "fake", "anthropic", "claude_code", "openai", "gemini", "openrouter", "custom"
    ] = "fake"
    # The key of the chosen provider, whichever it is.
    llm_api_key: SecretStr | None = None
    anthropic_api_key: SecretStr | None = None  # the older name, for anthropic only
    llm_base_url: HttpUrl | None = None
    # Used for every purpose. Only the two ways to Claude have defaults, in providers/build.py.
    llm_model: str | None = None
    # Overrides the model for single purposes.
    llm_models: dict[Purpose, str] = {}
    # New threads the AI scores for one organization within 24 hours.
    scoring_daily_limit: NonNegativeInt = 500
    # Threads for which the AI writes drafts by itself, for one organization within 24 hours. Their
    # text comes from a research tool. 0 means that a person adds the text and asks for drafts.
    automatic_drafts_per_day: NonNegativeInt = 0
    # Used instead of usage/plans.toml and usage/prices.toml.
    plans_file: Path | None = None
    prices_file: Path | None = None
    # Where owners ask for another plan. Shown on the usage page.
    contact_email: EmailStr | None = None
    # Days until a confirmed subreddit policy should be reviewed again.
    policy_recheck_days: Annotated[int, Field(ge=1, le=3650)] = DEFAULT_RECHECK_PERIOD.days
    # Days until pasted thread text is deleted, after it was added or its reply was published.
    thread_text_days: Annotated[int, Field(ge=1, le=3650)] = 90

    @field_validator("trusted_proxies")
    @classmethod
    def refuse_to_trust_everyone(cls, networks: Networks) -> Networks:
        if any(network.prefixlen == 0 for network in networks):
            raise ValueError("REACH_TRUSTED_PROXIES must name our own proxies, not every address")
        return networks

    @field_validator(
        "llm_api_key",
        "anthropic_api_key",
        "serper_api_key",
        "voyage_api_key",
        "openai_api_key",
        "perplexity_api_key",
        "gemini_api_key",
    )
    @classmethod
    def clean_key(cls, key: SecretStr | None) -> SecretStr | None:
        """Refuse keys that cannot be sent as a header. An empty one counts as missing."""
        value = key.get_secret_value().strip() if key else ""
        if not all("!" <= character <= "~" for character in value):
            raise ValueError("must be plain letters, digits and symbols without spaces")
        return SecretStr(value) if value else None

    def ai_engine_key(self, engine: EngineName) -> SecretStr | None:
        return {
            EngineName.CHATGPT: self.openai_api_key,
            EngineName.PERPLEXITY: self.perplexity_api_key,
            EngineName.GEMINI: self.gemini_api_key,
        }[engine]

    @model_validator(mode="after")
    def require_keys_of_chosen_providers(self) -> Self:
        if self.search_provider == "serper" and self.serper_api_key is None:
            raise ValueError("REACH_SERPER_API_KEY must be set to use serper")
        if self.llm_provider == "anthropic" and not (self.llm_api_key or self.anthropic_api_key):
            raise ValueError("REACH_ANTHROPIC_API_KEY or REACH_LLM_API_KEY must be set")
        if self.llm_provider in ("openai", "gemini", "openrouter") and self.llm_api_key is None:
            raise ValueError(f"REACH_LLM_API_KEY must be set to use {self.llm_provider}")
        if self.llm_provider in ("openai", "gemini", "openrouter", "custom") and not self.llm_model:
            raise ValueError(f"REACH_LLM_MODEL must name a model to use {self.llm_provider}")
        if self.embedding_provider == "voyage" and self.voyage_api_key is None:
            raise ValueError("REACH_VOYAGE_API_KEY must be set to use voyage")
        return self

    @model_validator(mode="after")
    def require_a_safe_address_for_a_custom_ai(self) -> Self:
        if self.llm_provider != "custom":
            return self
        address = self.llm_base_url
        if address is None:
            raise ValueError("REACH_LLM_BASE_URL must be set to use custom")
        # The key and customers' texts go there. Only a model on this computer needs no https.
        if address.scheme != "https" and address.host not in {*LOCAL_HOSTS, "host.docker.internal"}:
            raise ValueError("REACH_LLM_BASE_URL must be an https address")
        return self

    @field_validator("llm_base_url", mode="before")
    @classmethod
    def an_empty_address_is_none(cls, address: object) -> object:
        return address or None

    @model_validator(mode="after")
    def require_all_email_values(self) -> Self:
        login = [self.smtp_username, self.smtp_password.get_secret_value()]
        needed = [self.smtp_host, self.email_from]
        # A mail server on a developer's own machine often has no login.
        if self.environment == "production" or self.smtp_host not in LOCAL_HOSTS or any(login):
            needed += login
        if any([self.smtp_host, self.email_from, *login]) and not all(needed):
            raise ValueError(
                "REACH_SMTP_HOST, REACH_SMTP_USERNAME, REACH_SMTP_PASSWORD and REACH_EMAIL_FROM"
                " must be set together"
            )
        return self

    # Knowledge base limits for each organization. Exact search was measured with 20,000 chunks.
    knowledge_max_sources: int = 500
    knowledge_max_megabytes: int = 500
    knowledge_max_chunks: int = 20_000

    @model_validator(mode="after")
    def require_real_production_values(self) -> Self:
        if self.environment != "production":
            return self
        secret = self.session_secret.get_secret_value()
        if secret == DEV_SESSION_SECRET or len(secret) < MIN_SECRET_LENGTH:
            raise ValueError(
                f"REACH_SESSION_SECRET must be a private value of {MIN_SECRET_LENGTH}+ characters"
            )
        if "database_url" not in self.model_fields_set:
            raise ValueError("REACH_DATABASE_URL must be set in production")
        if "web_url" not in self.model_fields_set or self.web_url.scheme != "https":
            raise ValueError("REACH_WEB_URL must be set to an https address in production")
        if "redis_url" not in self.model_fields_set:
            raise ValueError("REACH_REDIS_URL must be set in production")
        if "trusted_proxies" not in self.model_fields_set:
            # Without it everyone could share one rate limit, and nobody would notice why.
            raise ValueError("REACH_TRUSTED_PROXIES must be set in production, even if empty")
        if self.email_folder is not None:
            raise ValueError("REACH_EMAIL_FOLDER must not be set in production")
        return self
