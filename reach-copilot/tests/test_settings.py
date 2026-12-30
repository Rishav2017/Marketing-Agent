import pytest
from production import PRODUCTION
from pydantic import ValidationError

from reach_copilot.main import create_app
from reach_copilot.settings import DEV_SESSION_SECRET, Settings


def set_production(monkeypatch, **changes):
    """Set every production variable. Pass a setting as None to leave it out."""
    for name, value in (PRODUCTION | changes).items():
        if value is not None:
            monkeypatch.setenv(f"REACH_{name.upper()}", value)


def test_development_works_without_configuration():
    assert Settings().environment == "development"


def test_production_reads_the_environment(monkeypatch):
    set_production(monkeypatch)

    settings = Settings()

    assert str(settings.database_url) == PRODUCTION["database_url"]
    assert str(settings.redis_url) == PRODUCTION["redis_url"]
    assert settings.session_secret.get_secret_value() == PRODUCTION["session_secret"]


@pytest.mark.parametrize("secret", [None, DEV_SESSION_SECRET, "too-short"])
def test_production_rejects_an_unsafe_secret(monkeypatch, secret):
    set_production(monkeypatch, session_secret=secret)

    with pytest.raises(ValidationError, match="REACH_SESSION_SECRET"):
        Settings()


def test_production_requires_a_database_url(monkeypatch):
    set_production(monkeypatch, database_url=None)

    with pytest.raises(ValidationError, match="REACH_DATABASE_URL"):
        Settings()


@pytest.mark.parametrize("web_url", [None, "http://app.example.com"])
def test_production_requires_an_https_web_url(monkeypatch, web_url):
    set_production(monkeypatch, web_url=web_url)

    with pytest.raises(ValidationError, match="REACH_WEB_URL"):
        Settings()


def test_production_requires_a_redis_url(monkeypatch):
    set_production(monkeypatch, redis_url=None)

    with pytest.raises(ValidationError, match="REACH_REDIS_URL"):
        Settings()


def test_production_refuses_to_write_emails_to_a_folder(monkeypatch, tmp_path):
    set_production(monkeypatch, email_folder=str(tmp_path))

    with pytest.raises(ValidationError, match="REACH_EMAIL_FOLDER"):
        Settings()


@pytest.mark.parametrize(
    ("name", "value"),
    [("REACH_ENVIRONMENT", "staging"), ("REACH_DATABASE_URL", "mysql://localhost/reach")],
)
def test_invalid_values_are_rejected(monkeypatch, name, value):
    monkeypatch.setenv(name, value)

    with pytest.raises(ValidationError):
        Settings()


def test_secret_is_hidden_when_printed():
    assert "x" * 32 not in repr(Settings(session_secret="x" * 32))


def test_app_uses_the_settings_it_is_given():
    settings = Settings(environment="test")

    assert create_app(settings).state.settings is settings


def test_rejected_secret_is_not_shown_in_the_error(monkeypatch):
    set_production(monkeypatch, session_secret="too-short")

    with pytest.raises(ValidationError) as error:
        Settings()

    assert "too-short" not in str(error.value)


def test_production_requires_a_choice_of_trusted_proxies(monkeypatch):
    set_production(monkeypatch, trusted_proxies=None)
    with pytest.raises(ValidationError, match="REACH_TRUSTED_PROXIES"):
        Settings()

    monkeypatch.setenv("REACH_TRUSTED_PROXIES", "")
    assert Settings().trusted_proxies == ()
    monkeypatch.setenv("REACH_TRUSTED_PROXIES", "10.0.0.0/8, 192.0.2.7")
    assert [str(network) for network in Settings().trusted_proxies] == [
        "10.0.0.0/8",
        "192.0.2.7/32",
    ]


@pytest.mark.parametrize("value", ["0.0.0.0/0", "10.0.0.0/8,::/0", "junk"])
def test_unsafe_trusted_proxies_are_refused(monkeypatch, value):
    monkeypatch.setenv("REACH_TRUSTED_PROXIES", value)

    with pytest.raises(ValidationError):
        Settings()
