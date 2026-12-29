"""What outside services cost for each organization: python -m reach_copilot.usage.costs --days 30

For whoever runs the installation. It shows organization IDs and numbers, no names or content.
"""

import argparse
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import Row, func, select
from sqlalchemy.orm import Session

from reach_copilot.db import build_engine
from reach_copilot.settings import Settings
from reach_copilot.tenancy import all_organizations_session
from reach_copilot.usage.models import Operation, UsageRecord

LINE = "{:<36} {:>10} {:>10} {:>10} {:>10} {:>12} {:>9}"
HEADINGS = ("organization", "AI", "embeddings", "visibility", "total", "unknown cost", "searches")


def costs(session: Session, since: datetime) -> Sequence[Row[Any]]:
    """One row for each organization, the most expensive first."""

    def cost(*operations: Operation) -> Any:
        chosen = UsageRecord.operation.in_(operations)
        return func.coalesce(func.sum(UsageRecord.cost_usd).filter(chosen), 0)

    is_search = UsageRecord.operation == Operation.SEARCH
    total = cost(Operation.AI, Operation.EMBEDDING, Operation.VISIBILITY_CHECK)
    return session.execute(
        select(
            UsageRecord.organization_id,
            cost(Operation.AI).label("ai"),
            cost(Operation.EMBEDDING).label("embeddings"),
            cost(Operation.VISIBILITY_CHECK).label("visibility"),
            total.label("total"),
            func.count(UsageRecord.id)
            .filter(UsageRecord.cost_usd.is_(None), ~is_search)
            .label("unknown"),
            func.coalesce(func.sum(UsageRecord.quantity).filter(is_search), 0).label("searches"),
        )
        .where(UsageRecord.created_at >= since)
        .group_by(UsageRecord.organization_id)
        .order_by(total.desc(), UsageRecord.organization_id)
    ).all()


def main(arguments: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Show the AI cost of each organization.")
    parser.add_argument("--days", type=int, default=30, choices=range(1, 367), metavar="1-366")
    days = parser.parse_args(arguments).days
    engine = build_engine(Settings())
    with all_organizations_session(engine) as session:
        rows = costs(session, datetime.now(UTC) - timedelta(days=days))
    engine.dispose()

    print(f"The last {days} days, in US dollars, estimated from list prices")
    print(LINE.format(*HEADINGS))
    for row in rows:
        amounts = [f"{part:.2f}" for part in (row.ai, row.embeddings, row.visibility, row.total)]
        print(LINE.format(str(row.organization_id), *amounts, row.unknown, row.searches))
    everything = sum((row.total for row in rows), Decimal(0))
    print(f"{len(rows)} organizations, {everything:.2f} in all")


if __name__ == "__main__":
    main()
