"""This month's usage, for those who manage limits, and the plan itself, for owners.

The usage shows what the work cost us.
"""

from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Annotated, Any

from pydantic import BaseModel
from sqlalchemy import ColumnElement, Date, cast, func, select

from reach_copilot.organizations.access import Access, allow, organization_router
from reach_copilot.organizations.permissions import Permission
from reach_copilot.providers.metered_search import start_of_next_month
from reach_copilot.settings import Settings
from reach_copilot.usage.limits import effective_limit, plan_of, start_of_month
from reach_copilot.usage.meters import LABELS, MONTHLY, STANDING, Meter, count_records
from reach_copilot.usage.models import ActiveDay, Operation, UsageRecord

router = organization_router("/usage", tags=["usage"])


class PlanView(BaseModel):
    code: str
    name: str


class PriceView(BaseModel):
    # An ISO 3166 code, such as "IN". Null for every country without a price of its own.
    country: str | None
    currency: str
    per_month: Decimal


class PlanLimit(BaseModel):
    meter: Meter
    label: str
    limit: int
    monthly: bool


class PlanDetails(PlanView):
    # As the plan file has them, the general one first. Nothing charges them yet.
    prices: list[PriceView]
    limits: list[PlanLimit]
    # Null if this installation has not set one.
    contact_email: str | None


class LimitView(BaseModel):
    meter: Meter
    label: str
    used: int
    limit: int
    # True if it starts again each month, false for what there is right now.
    monthly: bool


class Cost(BaseModel):
    # Worked out from list prices, in US dollars. The bill can differ.
    estimated_cost_usd: Decimal
    # Operations left out of that sum, because their price or token count is not known.
    unknown_cost: int


class DayView(Cost):
    day: date
    searches: int
    ai_analyses: int
    drafts: int
    visibility_checks: int


class OperationView(Cost):
    operation: Operation
    purpose: str | None  # only for AI
    model: str
    count: int
    # Part of `count`. Their tokens and cost are included.
    failed: int
    input_tokens: int
    output_tokens: int


class UsageView(BaseModel):
    month: str  # such as "2026-12", in UTC
    resets_at: datetime
    plan: PlanView
    limits: list[LimitView]
    # Different members who used the app this month.
    active_members: int
    total: Cost
    # Newest first, without days on which nothing was used.
    by_day: list[DayView]
    # Most expensive first.
    by_operation: list[OperationView]


KNOWN_COST = func.coalesce(func.sum(UsageRecord.cost_usd), 0)
UNKNOWN_COST = func.count().filter(UsageRecord.cost_usd.is_(None))
DAY = cast(func.timezone("UTC", UsageRecord.created_at), Date)


@router.get("/plan")
def read_plan(access: Annotated[Access, allow(Permission.MANAGE_BILLING)]) -> PlanDetails:
    """What the organization's plan costs and allows. We change it when an owner asks us to."""
    code, plan = plan_of(access.session)
    general, *others = sorted(plan.prices.items(), key=lambda item: (item[0] != "default", item[0]))
    return PlanDetails(
        code=code,
        name=plan.name,
        prices=[
            PriceView(country=None, **general[1].model_dump()),
            *(PriceView(country=country, **price.model_dump()) for country, price in others),
        ],
        limits=[
            PlanLimit(
                meter=meter,
                label=LABELS[meter],
                limit=effective_limit(plan, meter),
                monthly=meter in MONTHLY,
            )
            for meter in Meter
        ],
        contact_email=Settings().contact_email,
    )


def total_of(condition: ColumnElement[bool]) -> ColumnElement[Any]:
    return func.coalesce(func.sum(UsageRecord.quantity).filter(condition), 0)


@router.get("")
def read_usage(access: Annotated[Access, allow(Permission.MANAGE_LIMITS)]) -> UsageView:
    session = access.session
    now = datetime.now(UTC)
    start = start_of_month(now)
    this_month = UsageRecord.created_at >= start
    code, plan = plan_of(session)

    cost, unknown = session.execute(select(KNOWN_COST, UNKNOWN_COST).where(this_month)).one()
    days = session.execute(
        select(
            DAY.label("day"),
            *(total_of(counted).label(meter.value) for meter, counted in MONTHLY.items()),
            KNOWN_COST.label("estimated_cost_usd"),
            UNKNOWN_COST.label("unknown_cost"),
        )
        .where(this_month)
        .group_by(DAY)
        .order_by(DAY.desc())
    )
    operations = session.execute(
        select(
            UsageRecord.operation,
            UsageRecord.purpose,
            UsageRecord.model,
            func.sum(UsageRecord.quantity).label("count"),
            total_of(~UsageRecord.succeeded).label("failed"),
            func.coalesce(func.sum(UsageRecord.input_tokens), 0).label("input_tokens"),
            func.coalesce(func.sum(UsageRecord.output_tokens), 0).label("output_tokens"),
            KNOWN_COST.label("estimated_cost_usd"),
            UNKNOWN_COST.label("unknown_cost"),
        )
        .where(this_month)
        .group_by(UsageRecord.operation, UsageRecord.purpose, UsageRecord.model)
        .order_by(KNOWN_COST.desc(), UsageRecord.operation, UsageRecord.purpose, UsageRecord.model)
    )
    active = select(func.count(ActiveDay.user_id.distinct())).where(ActiveDay.day >= start.date())
    return UsageView(
        month=f"{now:%Y-%m}",
        resets_at=start_of_next_month(now),
        plan=PlanView(code=code, name=plan.name),
        limits=[
            LimitView(
                meter=meter,
                label=LABELS[meter],
                used=STANDING[meter](session)
                if meter in STANDING
                else count_records(session, meter, start),
                limit=effective_limit(plan, meter),
                monthly=meter in MONTHLY,
            )
            for meter in Meter
        ],
        active_members=session.scalar(active) or 0,
        total=Cost(estimated_cost_usd=cost, unknown_cost=unknown),
        by_day=[DayView.model_validate(row._asdict()) for row in days],
        by_operation=[OperationView.model_validate(row._asdict()) for row in operations],
    )
