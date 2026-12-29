import pytest
from production import PRODUCTION

from reach_copilot.email import STAND_INS, build_email_sender
from reach_copilot.integrations.router import State, engine_state, service_states
from reach_copilot.models import Role
from reach_copilot.providers.ai_engines import EngineName
from reach_copilot.providers.build import FakeInProductionError, build_ai_engines
from reach_copilot.settings import Settings

SECRET = "secret-key-0123456789"
KEYS = {
    "llm_provider": "anthropic",
    "anthropic_api_key": SECRET,
    "search_provider": "serper",
    "serper_api_key": SECRET,
    "embedding_provider": "voyage",
    "voyage_api_key": SECRET,
    "smtp_host": "smtp.private.example",
    "smtp_username": "private-user",
    "smtp_password": SECRET,
    "email_from": "hello@private.example",
    "ai_engines": {"chatgpt": "real", "perplexity": "real"},
    "openai_api_key": SECRET,
}


def path(organization):
    return f"/api/v1/organizations/{organization.id}/integrations"


def changed(settings, **changes):
    """Checked like the real settings, which a plain copy would not be."""
    values = {name: getattr(settings, name) for name in settings.model_fields_set}
    return type(settings)(_env_file=None, **values | changes)


def states(view):
    return {row.get("service") or row.get("engine"): row["state"] for part in view for row in part}


def shown(client, organization):
    response = client.get(path(organization))
    assert response.status_code == 200, response.text
    return states(response.json().values())


def test_without_any_setup_everything_is_a_stand_in(client_for, organizations):
    client = client_for(organizations[0], Role.ADMIN)
    assert client.get(path(organizations[0])).json() == {
        "services": [
            {"service": "ai", "state": "stand_in"},
            {"service": "google_search", "state": "stand_in"},
            {"service": "embeddings", "state": "stand_in"},
            {"service": "email", "state": "stand_in"},
        ],
        "ai_engines": [
            {"engine": "chatgpt", "state": "stand_in"},
            {"engine": "perplexity", "state": "stand_in"},
            {"engine": "gemini", "state": "stand_in"},
        ],
    }


def test_connected_services_are_named_without_anything_about_them(
    app, client_for, organizations, test_settings
):
    app.state.settings = changed(test_settings, **KEYS)
    client = client_for(organizations[0], Role.OWNER)
    assert shown(client, organizations[0]) == {
        "ai": "connected",
        "google_search": "connected",
        "embeddings": "connected",
        "email": "connected",
        "chatgpt": "connected",
        "perplexity": "not_set_up",  # switched on, but without a key
        "gemini": "not_set_up",  # switched off
    }
    text = client.get(path(organizations[0])).text
    for private in ("secret", "0123", "private", "anthropic", "serper", "voyage", "smtp"):
        assert private not in text


def in_production(**changes):
    return Settings(_env_file=None, **PRODUCTION | changes)


def test_production_has_no_stand_ins():
    settings = in_production(llm_provider="fake", embedding_provider="fake")
    found = [*service_states(settings).values(), *(engine_state(settings, e) for e in EngineName)]
    assert set(found) == {State.NOT_SET_UP}


@pytest.mark.parametrize(
    "engines",
    [
        {"chatgpt": "real", "gemini": "fake"},
        {"chatgpt": "real", "gemini": "real"},
        {"chatgpt": "fake"},
        {},
    ],
)
@pytest.mark.parametrize("production", [True, False])
def test_engines_are_shown_as_visibility_checks_use_them(test_settings, engines, production):
    changes = {"ai_engines": engines, "openai_api_key": SECRET}
    settings = in_production(**changes) if production else changed(test_settings, **changes)
    try:
        used = {engine.name for engine in build_ai_engines(settings)}
    except FakeInProductionError:
        used = set()
    shown = {name for name in EngineName if engine_state(settings, name) != State.NOT_SET_UP}
    assert shown == used


def test_email_written_to_a_folder_is_a_stand_in(test_settings, tmp_path):
    settings = changed(test_settings, **KEYS, email_folder=tmp_path)
    assert isinstance(build_email_sender(settings), STAND_INS)
    assert service_states(settings)["email"] == State.STAND_IN


@pytest.mark.parametrize("role", Role)
def test_only_those_who_manage_integrations_see_them(organizations, client_for, role):
    first, second = organizations
    allowed = role in (Role.OWNER, Role.ADMIN)
    response = client_for(first, role).get(path(first))
    assert response.status_code == (200 if allowed else 403)
    assert ("services" in response.json()) == allowed
    outsider = client_for(second, role).get(path(first))
    assert outsider.status_code == 404
    assert "services" not in outsider.json()
