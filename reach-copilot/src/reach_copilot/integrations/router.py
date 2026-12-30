"""Which outside services this installation uses, for those who manage integrations.

It says only whether each is set up. Names of providers and models, and anything about keys,
stay on the server.
"""

import enum
from typing import Annotated

from fastapi import Request
from pydantic import BaseModel

from reach_copilot.organizations.access import Access, allow, organization_router
from reach_copilot.organizations.permissions import Permission
from reach_copilot.providers.ai_engines import EngineName
from reach_copilot.providers.services import Service
from reach_copilot.settings import Settings

router = organization_router("/integrations", tags=["integrations"])


class State(enum.StrEnum):
    # The installation's owner set it up. That it answers is not checked.
    CONNECTED = "connected"
    # Made-up results without the service, for development and trying the app.
    STAND_IN = "stand_in"
    NOT_SET_UP = "not_set_up"


class ServiceView(BaseModel):
    service: Service
    state: State


class EngineView(BaseModel):
    engine: EngineName
    state: State


class IntegrationsView(BaseModel):
    services: list[ServiceView]
    ai_engines: list[EngineView]


@router.get("")
def show_integrations(
    access: Annotated[Access, allow(Permission.MANAGE_INTEGRATIONS)], request: Request
) -> IntegrationsView:
    settings: Settings = request.app.state.settings
    return IntegrationsView(
        services=[
            ServiceView(service=service, state=state)
            for service, state in service_states(settings).items()
        ],
        ai_engines=[
            EngineView(engine=engine, state=engine_state(settings, engine)) for engine in EngineName
        ],
    )


def service_states(settings: Settings) -> dict[Service, State]:
    """Settings refuse a real provider without its key, so naming one is enough."""
    without = stand_in_state(settings)
    # In the order of email.build_email_sender: a folder for emails comes before a real service.
    sends_email = bool(settings.smtp_host) and settings.email_folder is None
    connected = {
        Service.AI: settings.llm_provider != "fake"
        and (settings.llm_provider != "claude_code" or settings.environment != "production"),
        Service.GOOGLE_SEARCH: settings.search_provider == "serper",
        Service.EMBEDDINGS: settings.embedding_provider != "fake",
        Service.EMAIL: sends_email,
    }
    states = {service: State.CONNECTED if real else without for service, real in connected.items()}
    if settings.search_provider == "none":
        states[Service.GOOGLE_SEARCH] = State.NOT_SET_UP
    return states


def engine_state(settings: Settings, engine: EngineName) -> State:
    without = stand_in_state(settings)
    if without == State.NOT_SET_UP and "fake" in settings.ai_engines.values():
        return State.NOT_SET_UP  # One stand-in in production switches all engines off.
    provider = settings.ai_engines.get(engine)
    if provider == "fake":
        return without
    if provider == "real" and settings.ai_engine_key(engine):
        return State.CONNECTED
    return State.NOT_SET_UP


def stand_in_state(settings: Settings) -> State:
    """Production refuses to use stand-ins, so there the service is missing."""
    return State.NOT_SET_UP if settings.environment == "production" else State.STAND_IN
