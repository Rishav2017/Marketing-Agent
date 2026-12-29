"""Endpoints for the analytics page. `figures.py` defines the figures."""

import enum
from datetime import date
from typing import Annotated

from fastapi import Depends, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict

from reach_copilot.analytics import csv_export
from reach_copilot.analytics.counts import Split
from reach_copilot.analytics.figures import DEFINITIONS, Basis, FigureName, Kind
from reach_copilot.analytics.period import Period, Unit, chosen_period
from reach_copilot.analytics.report import breakdown, figures_over_time, total_figures
from reach_copilot.organizations.access import Access, allow, organization_router, paid_limit
from reach_copilot.organizations.permissions import Permission
from reach_copilot.results.models import Label

router = organization_router("/analytics", tags=["analytics"])

CanView = Annotated[Access, allow(Permission.VIEW_ANALYTICS)]
CanExport = Annotated[Access, allow(Permission.EXPORT_ANALYTICS)]
Chosen = Annotated[Period, Depends(chosen_period)]


class BreakdownBy(enum.StrEnum):
    COMMUNITY = "community"
    KEYWORD = "keyword"
    PUBLISHER = "publisher"


class _View(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class PeriodView(_View):
    first_day: date
    last_day: date


class DefinitionView(_View):
    name: FigureName
    title: str
    kind: Kind
    label: Label
    basis: Basis
    counts: str
    out_of: str | None
    date: str
    note: str | None
    # Then it is neither in the parts of the period nor in the breakdowns.
    only_in_total: bool


class FigureView(_View):
    name: FigureName
    # A rate is from 0 to 1. Null always comes with a reason.
    value: float | None
    numerator: int | None
    denominator: int | None
    reason: str | None
    note: str | None
    never_checked: int | None


class Summary(BaseModel):
    period: PeriodView
    definitions: list[DefinitionView]
    figures: list[FigureView]


class PartView(_View):
    period: PeriodView
    figures: list[FigureView]


class OverTime(BaseModel):
    unit: Unit
    parts: list[PartView]


class GroupView(_View):
    # Null for what belongs to no subreddit, search or publisher.
    key: str | None
    name: str
    figures: list[FigureView]


class GroupPage(BaseModel):
    items: list[GroupView]
    total: int
    page: int
    page_size: int


@router.get("")
def read_figures(access: CanView, period: Chosen) -> Summary:
    """The figures of whole days in UTC, both included. By default the past 30 days."""
    return Summary(
        period=PeriodView.model_validate(period),
        definitions=[DefinitionView.model_validate(one) for one in DEFINITIONS.values()],
        figures=[FigureView.model_validate(one) for one in total_figures(access.session, period)],
    )


@router.get("/over-time")
def read_over_time(access: CanView, period: Chosen) -> OverTime:
    parts = figures_over_time(access.session, period)
    return OverTime(unit=period.unit, parts=[PartView.model_validate(part) for part in parts])


@router.get("/breakdown")
def read_breakdown(
    access: CanView,
    period: Chosen,
    by: BreakdownBy,
    sort: FigureName | None = None,
    descending: bool = True,
    page: Annotated[int, Query(ge=1, le=10_000)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 25,
) -> GroupPage:
    """Without `sort`, by name. Groups without the value to sort by come last.

    Groups by keyword overlap: a thread counts for each search that found it.
    """
    if sort is not None and DEFINITIONS[sort].only_in_total:
        sort = None
    groups = breakdown(access.session, period, Split(by.value), sort, descending=descending)
    first = (page - 1) * page_size
    return GroupPage(
        items=[GroupView.model_validate(group) for group in groups[first : first + page_size]],
        total=len(groups),
        page=page,
        page_size=page_size,
    )


@router.get(
    "/export",
    # With a year of work it keeps the database busy for more than a second.
    dependencies=[paid_limit("analytics-export", 30, Permission.EXPORT_ANALYTICS)],
    response_class=StreamingResponse,
    responses={200: {"description": "A CSV file", "content": {"text/csv": {}}}},
)
def export_figures(access: CanExport, period: Chosen) -> StreamingResponse:
    """The total, the figures over time and all three breakdowns."""
    sections = csv_export.collect(access.session, period)
    access.session.close()  # Gives its connection back. A download can take long.
    name = f"reach-copilot-analytics-{period.first_day}-to-{period.last_day}.csv"
    return StreamingResponse(
        csv_export.write(sections),
        media_type="text/csv",
        headers={
            "Content-Disposition": f'attachment; filename="{name}"',
            "Cache-Control": "no-store, no-transform",
        },
    )
