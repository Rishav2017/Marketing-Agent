"""Repeats deletions after a backup was restored, which brings deleted organizations back:

    python -m reach_copilot.organization_data.delete_again ID [ID ...]

The IDs are in the log lines named organization_deleted. Members get no email this time.
"""

import argparse
import uuid

from dramatiq import Broker
from sqlalchemy import Engine

from reach_copilot.db import build_engine
from reach_copilot.jobs.broker import build_broker
from reach_copilot.logs import configure_logging
from reach_copilot.models import Organization
from reach_copilot.organization_data.deletion import forget_organization, leave_record
from reach_copilot.redis_client import build_redis
from reach_copilot.settings import Settings
from reach_copilot.tenancy import organization_session


def delete_again(engine: Engine, broker: Broker, organization_id: uuid.UUID) -> bool:
    """False if there is no such organization. Safe to repeat."""
    with organization_session(engine, organization_id) as session:
        organization = session.get(Organization, organization_id)
        if organization is not None:
            session.delete(organization)
            session.commit()
            leave_record(organization_id)
    # Also when it was gone already, in case an earlier try stopped here.
    forget_organization.send(broker, str(organization_id))
    return organization is not None


def main(arguments: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(
        prog="python -m reach_copilot.organization_data.delete_again",
        description="Delete organizations that a restored backup brought back.",
    )
    parser.add_argument("ids", nargs="+", type=uuid.UUID, metavar="ID")
    ids = parser.parse_args(arguments).ids
    settings = Settings()
    configure_logging(settings)
    engine, redis = build_engine(settings), build_redis(settings)
    try:
        broker = build_broker(redis)
        for organization_id in ids:
            deleted = delete_again(engine, broker, organization_id)
            print(f"{organization_id}: {'deleted' if deleted else 'not found, nothing to delete'}")
    finally:
        engine.dispose()
        redis.close()


if __name__ == "__main__":
    main()
