"""Gives an organization a plan: python -m reach_copilot.usage.set_plan ORGANIZATION_ID growth

There is no payment provider yet. When there is one, its webhook calls `change_plan`.
"""

import argparse
import sys
import uuid

from sqlalchemy.orm import Session

from reach_copilot.audit.actions import Action, PlanChanged, Target, TargetType
from reach_copilot.audit.record import record_by_system
from reach_copilot.db import build_engine
from reach_copilot.models import Organization
from reach_copilot.settings import Settings
from reach_copilot.tenancy import organization_session
from reach_copilot.usage.config import plans
from reach_copilot.usage.connection import scope_of
from reach_copilot.usage.limits import plan_of


def change_plan(session: Session, code: str) -> None:
    """The caller commits. New limits count at once. Nothing over them is taken away."""
    if code not in plans(Settings()).plans:
        raise ValueError(f"there is no plan named {code}")
    _, organization_id = scope_of(session)
    old, _ = plan_of(session)
    session.get_one(Organization, organization_id).plan = code
    record_by_system(
        session,
        Action.PLAN_CHANGED,
        Target(TargetType.ORGANIZATION, organization_id),
        PlanChanged(old_plan=old, new_plan=code),
    )


def main(arguments: list[str] | None = None) -> None:
    settings = Settings()
    parser = argparse.ArgumentParser(description="Give an organization a plan.")
    parser.add_argument("organization_id", type=uuid.UUID)
    parser.add_argument("plan", choices=sorted(plans(settings).plans))
    given = parser.parse_args(arguments)
    engine = build_engine(settings)
    with organization_session(engine, given.organization_id) as session:
        if session.get(Organization, given.organization_id) is None:
            sys.exit("There is no organization with this ID.")
        change_plan(session, given.plan)
        session.commit()
    engine.dispose()
    print(f"The organization now has the {given.plan} plan.")


if __name__ == "__main__":
    main()
