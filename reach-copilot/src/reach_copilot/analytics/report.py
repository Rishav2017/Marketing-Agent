"""The figures of a period: in total, over time, and for each group.

Pass a session limited to one organization. These run at most six queries, however much there is.
"""

from dataclasses import dataclass

from sqlalchemy.orm import Session

from reach_copilot.analytics.counts import (
    Counts,
    Key,
    Split,
    count,
    first_found_on,
    group_names,
)
from reach_copilot.analytics.figures import Figure, FigureName, figures_from, recorded
from reach_copilot.analytics.period import Period
from reach_copilot.results.models import Label, Metric
from reach_copilot.results.totals import uncredited_leads

NAMES_WITHOUT_KEY = {
    Split.COMMUNITY: "Subreddit not known",
    Split.KEYWORD: "Found by no search",
    Split.PUBLISHER: "No publisher chosen",
}


@dataclass(frozen=True)
class PartOfPeriod:
    period: Period
    figures: list[Figure]


@dataclass(frozen=True)
class Group:
    # None for what belongs to no subreddit, search or publisher.
    key: str | None
    name: str
    figures: list[Figure]

    def value(self, name: FigureName) -> float | None:
        return next(figure.value for figure in self.figures if figure.name is name)


def total_figures(session: Session, period: Period) -> list[Figure]:
    counts = count(session, period).get(None, Counts())
    figures = figures_from(counts, found_before=has_found(session, period), split=Split.NONE)
    others = {
        total.label: total.amount
        for total in uncredited_leads(session, period.first_day, period.last_day)
    }
    return [
        *figures,
        recorded(FigureName.OTHER_LEADS_MEASURED, others.get(Label.MEASURED, 0), Metric.LEADS),
        recorded(FigureName.OTHER_LEADS_ESTIMATED, others.get(Label.ESTIMATED, 0), Metric.LEADS),
    ]


def figures_over_time(session: Session, period: Period) -> list[PartOfPeriod]:
    """For each day, week or month of the period (see `period.unit`), oldest first."""
    groups = count(session, period, Split.TIME)
    first = first_found_on(session)
    return [
        PartOfPeriod(
            part,
            figures_from(
                groups.get(start, Counts()),
                found_before=first is not None and first <= part.last_day,
                split=Split.TIME,
            ),
        )
        for start, part in period.parts().items()
    ]


def breakdown(
    session: Session,
    period: Period,
    split: Split,
    sort: FigureName | None = None,
    *,
    descending: bool = True,
) -> list[Group]:
    """Every group in which something happened. Without `sort`, by name.

    Groups without the value to sort by come last. There are only as many groups as an
    organization has subreddits, searches or publishers, so they are sorted here.
    """
    counted = count(session, period, split)
    # A thread found in the period answers it already.
    found_before = any(counts.found for counts in counted.values()) or has_found(session, period)
    names = group_names(session, split, counted)
    groups = [
        Group(
            key=None if key is None else str(key),
            name=name_of(key, split, names),
            figures=figures_from(counts, found_before=found_before, split=split),
        )
        for key, counts in counted.items()
    ]
    groups.sort(key=lambda group: (group.key is None, group.name.casefold(), group.key))
    if sort is None:
        return groups

    def place(group: Group) -> tuple[bool, float]:
        value = group.value(sort)
        return value is None, 0 if value is None else -value if descending else value

    return sorted(groups, key=place)


def name_of(key: Key, split: Split, names: dict[Key, str]) -> str:
    return NAMES_WITHOUT_KEY[split] if key is None else names.get(key, str(key))


def has_found(session: Session, period: Period) -> bool:
    first = first_found_on(session)
    return first is not None and first <= period.last_day
