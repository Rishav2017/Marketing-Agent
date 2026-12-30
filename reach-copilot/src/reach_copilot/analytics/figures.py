"""What every figure means, and how it follows from the counts.

This is the one place that defines them. The page and the CSV file show these words.

A figure without a basis is None with a reason, never 0. A rate is always given with its counts.
"""

import enum
from dataclasses import dataclass, replace

from reach_copilot.analytics.counts import Counts, Split
from reach_copilot.results.models import Label, Metric


class FigureName(enum.StrEnum):
    DISCOVERY_VOLUME = "discovery_volume"
    HIGH_INTENT_OPPORTUNITIES = "high_intent_opportunities"
    OPPORTUNITY_CONVERSION = "opportunity_conversion"
    APPROVAL_RATE = "approval_rate"
    PUBLISHING_RATE = "publishing_rate"
    REPLIES_PUBLISHED = "replies_published"
    REPLIES_LIVE = "replies_live"
    REPLIES_REMOVED = "replies_removed"
    REPLY_SURVIVAL = "reply_survival"
    UPVOTES = "upvotes"
    VISITS_MEASURED = "visits_measured"
    VISITS_ATTRIBUTED = "visits_attributed"
    VISITS_ESTIMATED = "visits_estimated"
    LEADS_MEASURED = "leads_measured"
    LEADS_ATTRIBUTED = "leads_attributed"
    CONVERSION_RATE = "conversion_rate"
    OTHER_LEADS_MEASURED = "other_leads_measured"
    OTHER_LEADS_ESTIMATED = "other_leads_estimated"


class Basis(enum.StrEnum):
    # Steps that people took in this app, and threads that our searches found.
    OUR_RECORDS = "our_records"
    # Numbers that people saw elsewhere and told us. We did not measure them.
    TOLD_BY_PEOPLE = "told_by_people"


class Kind(enum.StrEnum):
    COUNT = "count"
    RATE = "rate"  # from 0 to 1


@dataclass(frozen=True)
class Definition:
    name: FigureName
    title: str
    kind: Kind
    label: Label
    basis: Basis
    # What is counted. For a rate, the numerator.
    counts: str
    # Which date puts something in the period.
    date: str
    # The denominator of a rate.
    out_of: str | None = None
    note: str | None = None
    # Leads without a known reply cannot be split by anything.
    only_in_total: bool = False


@dataclass(frozen=True)
class Figure:
    name: FigureName
    value: float | None
    # Only rates have these two, also when the value is None.
    numerator: int | None = None
    denominator: int | None = None
    # Why there is no value.
    reason: str | None = None
    # What the value leaves out.
    note: str | None = None
    # Replies whose status nobody ever looked at. Only for the reply survival.
    never_checked: int | None = None


NOT_CHECKED_BY_US = (
    "We never look ourselves. It is an estimate, because replies that nobody checked are left "
    "out, and a reply can be removed after the last look."
)
ENTERED_DAY = "The day that was entered with the number. The reply can be older than the period."


def results_definition(name: FigureName, title: str, label: Label, counts: str) -> Definition:
    return Definition(
        name, title, Kind.COUNT, label, Basis.TOLD_BY_PEOPLE, counts=counts, date=ENTERED_DAY
    )


DEFINITIONS = {
    definition.name: definition
    for definition in (
        Definition(
            FigureName.DISCOVERY_VOLUME,
            "Threads found",
            Kind.COUNT,
            Label.MEASURED,
            Basis.OUR_RECORDS,
            counts="Threads that a search found or a person added, each counted once.",
            date="The day the thread was first seen here.",
        ),
        Definition(
            FigureName.HIGH_INTENT_OPPORTUNITIES,
            "High-intent opportunities",
            Kind.COUNT,
            Label.ESTIMATED,
            Basis.OUR_RECORDS,
            counts="Threads worth answering whose writer seems to want to buy, compare or get a "
            "recommendation.",
            date="The day the thread was first seen here.",
            note="It is an estimate, because the AI judges what the writer wants.",
        ),
        Definition(
            FigureName.OPPORTUNITY_CONVERSION,
            "Opportunity conversion",
            Kind.RATE,
            Label.MEASURED,
            Basis.OUR_RECORDS,
            counts="Those opportunities with a published reply, whenever it was published.",
            out_of="Threads whose current score calls them an opportunity.",
            date="The day the thread was first seen here.",
            note="It can still rise, because new threads may get their reply later.",
        ),
        Definition(
            FigureName.APPROVAL_RATE,
            "Approval rate",
            Kind.RATE,
            Label.MEASURED,
            Basis.OUR_RECORDS,
            counts="Those that were approved, also if something changed afterwards.",
            out_of="Replies submitted for approval that a reviewer approved or sent back.",
            date="The day of the reviewer's decision.",
            note="A reply that is submitted again counts again. By publisher, a reply that was "
            "sent back counts for the person who is chosen to post it now.",
        ),
        Definition(
            FigureName.PUBLISHING_RATE,
            "Publishing rate",
            Kind.RATE,
            Label.MEASURED,
            Basis.OUR_RECORDS,
            counts="Those that their publisher marked as posted, whenever that was.",
            out_of="Approved replies.",
            date="The day of the approval.",
            note="It can still rise, because an approved reply may be posted later.",
        ),
        Definition(
            FigureName.REPLIES_PUBLISHED,
            "Replies published",
            Kind.COUNT,
            Label.MEASURED,
            Basis.OUR_RECORDS,
            counts="Replies that their publisher marked as posted.",
            date="The day the reply was published.",
        ),
        Definition(
            FigureName.REPLIES_LIVE,
            "Replies live",
            Kind.COUNT,
            Label.ESTIMATED,
            Basis.TOLD_BY_PEOPLE,
            counts="Published replies that were live or locked when a person last looked.",
            date="The day the reply was published.",
            note=NOT_CHECKED_BY_US,
        ),
        Definition(
            FigureName.REPLIES_REMOVED,
            "Replies removed",
            Kind.COUNT,
            Label.ESTIMATED,
            Basis.TOLD_BY_PEOPLE,
            counts="Published replies that were removed or deleted when a person last looked.",
            date="The day the reply was published.",
            note=NOT_CHECKED_BY_US,
        ),
        Definition(
            FigureName.REPLY_SURVIVAL,
            "Reply survival",
            Kind.RATE,
            Label.ESTIMATED,
            Basis.TOLD_BY_PEOPLE,
            counts="Those that were live or locked when a person last looked.",
            out_of="Published replies whose status a person has told us.",
            date="The day the reply was published.",
            note=NOT_CHECKED_BY_US,
        ),
        Definition(
            FigureName.UPVOTES,
            "Upvotes",
            Kind.COUNT,
            Label.ESTIMATED,
            Basis.TOLD_BY_PEOPLE,
            counts="The newest number of upvotes a person told us for each reply, added up.",
            date="The day the reply was published.",
            note="It is an estimate, because replies without a number are left out, and votes go "
            "on after the last look.",
        ),
        results_definition(
            FigureName.VISITS_MEASURED,
            "Visits, measured",
            Label.MEASURED,
            "Visits that your own analytics counted under the tagged link of a reply.",
        ),
        results_definition(
            FigureName.VISITS_ATTRIBUTED,
            "Visits, attributed",
            Label.ATTRIBUTED,
            "Visits from the platform in your analytics that a person connected to a reply.",
        ),
        results_definition(
            FigureName.VISITS_ESTIMATED,
            "Visits, estimated",
            Label.ESTIMATED,
            "Visits of a reply that a person estimated.",
        ),
        results_definition(
            FigureName.LEADS_MEASURED,
            "Leads, measured",
            Label.MEASURED,
            "Leads that your own analytics counted under the tagged link of a reply.",
        ),
        results_definition(
            FigureName.LEADS_ATTRIBUTED,
            "Leads, attributed",
            Label.ATTRIBUTED,
            "Leads who said that a reply brought them.",
        ),
        Definition(
            FigureName.CONVERSION_RATE,
            "Conversion rate",
            Kind.RATE,
            Label.MEASURED,
            Basis.TOLD_BY_PEOPLE,
            counts="Measured leads.",
            out_of="Measured visits.",
            date=ENTERED_DAY,
            note="Attributed and estimated numbers are left out, because they rest on other "
            "evidence.",
        ),
        replace(
            results_definition(
                FigureName.OTHER_LEADS_MEASURED,
                "Other leads, measured",
                Label.MEASURED,
                "Leads in your own records that nobody could connect to a reply.",
            ),
            date="The day that was entered with the number.",
            only_in_total=True,
        ),
        replace(
            results_definition(
                FigureName.OTHER_LEADS_ESTIMATED,
                "Other leads, estimated",
                Label.ESTIMATED,
                "Leads that a person estimated, without a known reply.",
            ),
            date="The day that was entered with the number.",
            only_in_total=True,
        ),
    )
}

RESULT_FIGURES = {
    FigureName.VISITS_MEASURED: (Metric.VISITS, Label.MEASURED),
    FigureName.VISITS_ATTRIBUTED: (Metric.VISITS, Label.ATTRIBUTED),
    FigureName.VISITS_ESTIMATED: (Metric.VISITS, Label.ESTIMATED),
    FigureName.LEADS_MEASURED: (Metric.LEADS, Label.MEASURED),
    FigureName.LEADS_ATTRIBUTED: (Metric.LEADS, Label.ATTRIBUTED),
}
NONE_PUBLISHED = "No reply was published in this period."
STATUS_NOT_KNOWN = "Nobody has told us the status of these replies yet."
NOT_BY_PUBLISHER = "Threads are found before anybody is chosen to reply."


def figures_from(counts: Counts, *, found_before: bool, split: Split) -> list[Figure]:
    """`found_before`: whether a thread had ever been found by the end of these days."""
    calculated = [
        found_threads(FigureName.DISCOVERY_VOLUME, counts.found, found_before),
        found_threads(FigureName.HIGH_INTENT_OPPORTUNITIES, counts.high_intent, found_before),
        rate(
            FigureName.OPPORTUNITY_CONVERSION,
            counts.answered,
            counts.opportunities,
            "No opportunities were found in this period.",
        ),
        rate(
            FigureName.APPROVAL_RATE,
            counts.approved,
            counts.decided,
            "No reply was approved or sent back in this period.",
        ),
        rate(
            FigureName.PUBLISHING_RATE,
            counts.approved_and_published,
            counts.approved,
            "No reply was approved in this period.",
        ),
        replies_published(counts),
        replies_seen(FigureName.REPLIES_LIVE, counts, counts.still_there),
        replies_seen(FigureName.REPLIES_REMOVED, counts, counts.status_known - counts.still_there),
        reply_survival(counts),
        upvotes(counts),
        *(
            recorded(name, counts.results.get(key, 0), key[0])
            for name, key in RESULT_FIGURES.items()
        ),
        conversion_rate(counts),
    ]
    if split is not Split.PUBLISHER:
        return calculated
    unsplit = (
        FigureName.DISCOVERY_VOLUME,
        FigureName.HIGH_INTENT_OPPORTUNITIES,
        FigureName.OPPORTUNITY_CONVERSION,
    )
    return [
        Figure(figure.name, None, reason=NOT_BY_PUBLISHER) if figure.name in unsplit else figure
        for figure in calculated
    ]


def found_threads(name: FigureName, amount: int, found_before: bool) -> Figure:
    if not found_before:
        reason = "No threads had been found by the end of this period."
        return Figure(name, None, reason=reason)
    return Figure(name, amount)


def replies_published(counts: Counts) -> Figure:
    name = FigureName.REPLIES_PUBLISHED
    if not counts.published:
        return Figure(name, None, reason=NONE_PUBLISHED)
    return Figure(name, counts.published)


def replies_seen(name: FigureName, counts: Counts, amount: int) -> Figure:
    if not counts.published:
        return Figure(name, None, reason=NONE_PUBLISHED)
    if not counts.status_known:
        return Figure(name, None, reason=STATUS_NOT_KNOWN)
    return Figure(name, amount, note=f"Known for {counts.status_known} of {counts.published}.")


def reply_survival(counts: Counts) -> Figure:
    if not counts.published:
        return rate(FigureName.REPLY_SURVIVAL, 0, 0, NONE_PUBLISHED)
    figure = rate(
        FigureName.REPLY_SURVIVAL, counts.still_there, counts.status_known, STATUS_NOT_KNOWN
    )
    unclear = counts.published - counts.never_checked - counts.status_known
    notes = []
    if counts.never_checked:
        notes.append(f"Never checked: {counts.never_checked} of {counts.published} replies.")
    if unclear:
        notes.append(f"Checked, but unclear: {unclear}.")
    return replace(figure, never_checked=counts.never_checked, note=" ".join(notes) or None)


def upvotes(counts: Counts) -> Figure:
    if not counts.published:
        return Figure(FigureName.UPVOTES, None, reason=NONE_PUBLISHED)
    if not counts.with_upvotes:
        reason = "Nobody has told us the upvotes of these replies yet."
        return Figure(FigureName.UPVOTES, None, reason=reason)
    note = f"From {counts.with_upvotes} of {counts.published} replies."
    return Figure(FigureName.UPVOTES, counts.upvotes, note=note)


def recorded(name: FigureName, amount: int, metric: Metric) -> Figure:
    """Nobody can record a 0, so nothing recorded does not mean that there were none."""
    if amount:
        return Figure(name, amount)
    reason = f"No {metric.value} of this kind are recorded for this period."
    return Figure(name, None, reason=reason)


def conversion_rate(counts: Counts) -> Figure:
    leads = counts.results.get((Metric.LEADS, Label.MEASURED), 0)
    visits = counts.results.get((Metric.VISITS, Label.MEASURED), 0)
    reason = None
    if not visits:
        reason = "No measured visits are recorded for this period."
    elif not leads:
        reason = "No measured leads are recorded, which does not say that there were none."
    elif leads > visits:
        reason = "More measured leads than visits are recorded, so some visits are missing."
    value = None if reason else leads / visits
    return Figure(FigureName.CONVERSION_RATE, value, leads, visits, reason)


def rate(name: FigureName, part: int, whole: int, without: str) -> Figure:
    if not whole:
        return Figure(name, None, part, whole, without)
    return Figure(name, part / whole, part, whole)
