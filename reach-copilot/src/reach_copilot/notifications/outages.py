"""Telling people that an outside service is down, once for each outage.

An outage lasts until the service does something for the organization again, which its usage
records show. Call these where a job gives up, not at each failed attempt, and commit after.
"""

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from reach_copilot.notifications.kinds import IntegrationFailed, Kind
from reach_copilot.notifications.notify import notify
from reach_copilot.organizations.permissions import Permission
from reach_copilot.providers.calls import ProviderError
from reach_copilot.providers.services import Service, is_down
from reach_copilot.usage.models import Operation, UsageRecord

OPERATIONS = {
    Service.AI: Operation.AI,
    Service.GOOGLE_SEARCH: Operation.SEARCH,
    Service.RESEARCH_TOOLS: Operation.SEARCH,
    Service.EMBEDDINGS: Operation.EMBEDDING,
}


def tell_if_down(session: Session, service: Service, error: ProviderError) -> None:
    if is_down(error):
        tell_service_is_down(session, service)


def tell_service_is_down(session: Session, service: Service) -> None:
    last_worked = session.scalar(
        select(func.max(UsageRecord.created_at)).where(
            UsageRecord.operation == OPERATIONS[service], UsageRecord.succeeded
        )
    )
    since = last_worked.isoformat() if last_worked else "never"
    notify(
        session,
        Kind.INTEGRATION_FAILED,
        Permission.MANAGE_INTEGRATIONS,
        IntegrationFailed(service=service),
        dedupe_key=f"{service}:{since}",
    )
