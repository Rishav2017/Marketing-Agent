"""The figures of a period as a CSV file, with one line for each figure."""

import csv
import io
from collections.abc import Iterator, Sequence
from dataclasses import dataclass

from sqlalchemy.orm import Session

from reach_copilot.analytics.counts import Split
from reach_copilot.analytics.figures import DEFINITIONS, Figure
from reach_copilot.analytics.period import Period
from reach_copilot.analytics.report import breakdown, figures_over_time, total_figures
from reach_copilot.csv_cells import BYTE_ORDER_MARK, csv_cell

HEADER = [
    "section",
    "name",
    "first_day",
    "last_day",
    "figure",
    "label",
    "basis",
    "value",
    "counted",
    "out_of",
    "replies_never_checked",
    "note",
]
SECTIONS = {
    Split.COMMUNITY: "Subreddit",
    Split.KEYWORD: "Keyword",
    Split.PUBLISHER: "Publisher",
}
LINES_AT_ONCE = 500


@dataclass(frozen=True)
class Section:
    title: str
    name: str
    period: Period
    figures: Sequence[Figure]


def collect(session: Session, period: Period) -> list[Section]:
    """Everything the page can show. Done before sending, so that no file breaks off half way."""
    return [
        Section("Total", "", period, total_figures(session, period)),
        *(
            Section(
                f"By {period.unit}", part.period.first_day.isoformat(), part.period, part.figures
            )
            for part in figures_over_time(session, period)
        ),
        *(
            Section(title, group.name, period, group.figures)
            for split, title in SECTIONS.items()
            for group in breakdown(session, period, split)
        ),
    ]


def write(sections: Sequence[Section]) -> Iterator[bytes]:
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer)
    buffer.write(BYTE_ORDER_MARK)
    writer.writerow(HEADER)
    for number, line in enumerate(lines(sections), 1):
        writer.writerow([csv_cell(value) for value in line])
        if number % LINES_AT_ONCE == 0:
            yield buffer.getvalue().encode()
            buffer.seek(0)
            buffer.truncate()
    yield buffer.getvalue().encode()


def lines(sections: Sequence[Section]) -> Iterator[list[object]]:
    for section in sections:
        for figure in section.figures:
            definition = DEFINITIONS[figure.name]
            yield [
                section.title,
                section.name,
                section.period.first_day,
                section.period.last_day,
                definition.title,
                definition.label.value,
                definition.basis.value.replace("_", " "),
                None if figure.value is None else round(figure.value, 4),
                figure.numerator,
                figure.denominator,
                figure.never_checked,
                " ".join(filter(None, (figure.reason, figure.note))),
            ]
