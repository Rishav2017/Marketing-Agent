"""Refusing new paid work once a plan's limit is reached.

    check_limit(access.session, Meter.DRAFTS, 3)

Call it where work starts: in the request, or in a scheduled job before it sends more jobs.
Never call it halfway through, because work that was allowed may finish. It raises
LimitReached, an ApiError with status 402.

Two requests at the same moment cannot both take the last room. Each check that passes holds
the amount it asked for. Recorded work then takes the place of the oldest hold, so nothing is
counted twice. A hold whose work never happened ends after HOLD_FOR.
"""

from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, func, select, text
from sqlalchemy.orm import Session

from reach_copilot.errors import ApiError
from reach_copilot.models import Organization
from reach_copilot.notifications.kinds import Kind, UsageLimit
from reach_copilot.notifications.notify import notify
from reach_copilot.organizations.permissions import Permission
from reach_copilot.settings import Settings
from reach_copilot.usage.config import Plan, plans
from reach_copilot.usage.connection import scope_of, usage_session
from reach_copilot.usage.meters import LABELS, MONTHLY, STANDING, Meter, count_records
from reach_copilot.usage.models import UsageHold

# About as long as work waits in the queue and then runs.
HOLD_FOR = timedelta(minutes=10)
WARN_AT = (100, 80)  # percent, highest first


class LimitReached(ApiError):
    def __init__(self, meter: Meter, limit: int) -> None:
        allowance = f"{limit // 1_000_000} MB" if meter == Meter.KNOWLEDGE_BYTES else f"{limit:,}"
        period = " a month" if meter in MONTHLY else ""
        advice = "It starts again next month" if meter in MONTHLY else "Remove some to add more"
        super().__init__(
            402,
            "plan_limit_reached",
            f"This would go past your plan's limit. {LABELS[meter]}: {allowance}{period}."
            f" {advice}, or ask an owner about a larger plan.",
        )
        self.meter = meter


def check_limit(session: Session, meter: Meter, amount: int = 1) -> None:
    """Refuse `amount` more, or keep room for it.

    Standing amounts, such as members and storage, are counted in the caller's transaction.
    Hold the area's own lock there. Monthly ones use a short transaction of their own.
    """
    if amount < 1:
        return
    if meter in STANDING:
        limit = limit_for(session, meter)
        used = STANDING[meter](session) + amount
        if used > limit:
            raise LimitReached(meter, limit)
        warn(session, meter, used, limit)
        return
    with usage_session(*scope_of(session)) as own:
        # Recording gives up quickly. A check may wait longer, because its answer is needed.
        own.execute(text("SET LOCAL lock_timeout = '20s'"))
        own.execute(text("SET LOCAL statement_timeout = '20s'"))
        # One check at a time for each organization, until this transaction ends.
        key = func.hashtextextended(f"usage:{scope_of(own)[1]}", 0)
        own.execute(select(func.pg_advisory_xact_lock(key)))
        now = datetime.now(UTC)
        own.execute(delete(UsageHold).where(UsageHold.created_at < now - HOLD_FOR))
        held = (
            own.scalar(
                select(func.coalesce(func.sum(UsageHold.amount), 0)).where(UsageHold.meter == meter)
            )
            or 0
        )
        limit = limit_for(own, meter)
        used = count_records(own, meter, start_of_month(now))
        refused = used + held + amount > limit
        if refused:
            warn(own, meter, used, limit)
        else:
            own.add(UsageHold(meter=meter, amount=amount))
        own.commit()
    if refused:
        raise LimitReached(meter, limit)


def release_hold(session: Session, meter: Meter, amount: int) -> None:
    """Call after recording work. The caller commits."""
    holds = session.scalars(
        select(UsageHold)
        .where(UsageHold.meter == meter)
        .order_by(UsageHold.created_at, UsageHold.id)
        .limit(amount)
        .with_for_update()
    )
    for hold in holds:
        taken = min(hold.amount, amount)
        amount -= taken
        if taken == hold.amount:
            session.delete(hold)
        else:
            hold.amount -= taken
        if not amount:
            return


def plan_of(session: Session) -> tuple[str, Plan]:
    """The code and the plan of the session's organization."""
    _, organization_id = scope_of(session)
    code = session.scalar(select(Organization.plan).where(Organization.id == organization_id))
    return plans(Settings()).find(code)


def limit_for(session: Session, meter: Meter) -> int:
    _, plan = plan_of(session)
    return effective_limit(plan, meter)


def effective_limit(plan: Plan, meter: Meter) -> int:
    limit = plan.limits[meter]
    if meter == Meter.SEARCHES:
        limit = min(limit, Settings().search_monthly_budget)
    return limit


def warn_if_near_limit(session: Session, meter: Meter) -> None:
    used = count_records(session, meter, start_of_month(datetime.now(UTC)))
    warn(session, meter, used, limit_for(session, meter))


def warn(session: Session, meter: Meter, used: int, limit: int) -> None:
    """Tell those who manage limits, once a month for each step. The caller commits."""
    if not limit:
        return
    percent = used * 100 // limit
    for step in WARN_AT:
        if percent >= step:
            notify(
                session,
                Kind.USAGE_LIMIT,
                Permission.MANAGE_LIMITS,
                UsageLimit(limit=LABELS[meter], percent_used=percent),
                dedupe_key=f"{meter}:{datetime.now(UTC):%Y-%m}:{step}",
            )
            return


def start_of_month(now: datetime) -> datetime:
    return now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
