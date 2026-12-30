"""Turns stored results into numbers, always for one engine at a time.

Every rate comes with the number of answers behind it. Questions without an answer are counted
apart and never lower a rate, and a rate with nothing behind it is None, not zero.
Each week holds one answer per question, so a rate is one sample and not a certainty.
"""

from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any

from pydantic import BaseModel

from reach_copilot.visibility.models import ResultStatus


@dataclass(frozen=True)
class Sample:
    """One stored result, without its texts."""

    engine: str
    week: str
    question_key: str
    status: str
    brand_mentioned: bool | None
    competitors: list[dict[str, Any]] | None


class CompetitorNumbers(BaseModel):
    name: str
    mentions: int
    # Answers that were checked for this competitor. Fewer if it was added later.
    answers: int
    mention_rate: float


class Share(BaseModel):
    """The brand's part of all mentions of the brand and its competitors."""

    brand_mentions: int
    all_mentions: int
    share: float


class Change(BaseModel):
    """Compared with the last earlier week that has answers.

    Only questions answered in both weeks count, so new questions and failed answers do not
    look like a change.
    """

    since_week: str
    questions: int
    rate_before: float
    rate_now: float
    difference: float


class WeekNumbers(BaseModel):
    week: str
    questions: int
    answered: int
    failed: int
    pending: int
    brand_mentions: int
    mention_rate: float | None
    # None when neither the brand nor any competitor was mentioned.
    share: Share | None
    competitors: list[CompetitorNumbers]
    change: Change | None


class EngineNumbers(BaseModel):
    engine: str
    # Oldest first. A week in which this engine was not asked is left out.
    weeks: list[WeekNumbers]


def measure(samples: Iterable[Sample]) -> list[EngineNumbers]:
    grouped: dict[str, dict[str, list[Sample]]] = defaultdict(lambda: defaultdict(list))
    for sample in samples:
        grouped[sample.engine][sample.week].append(sample)
    result = []
    for engine, by_week in sorted(grouped.items()):
        weeks = []
        previous: tuple[str, dict[str, bool]] | None = None
        for week, in_week in sorted(by_week.items()):
            mentioned = {
                sample.question_key: bool(sample.brand_mentioned)
                for sample in in_week
                if sample.status == ResultStatus.ANSWERED
            }
            change = compare(previous, mentioned) if previous else None
            weeks.append(measure_week(week, in_week, change))
            if mentioned:
                previous = week, mentioned
        result.append(EngineNumbers(engine=engine, weeks=weeks))
    return result


def measure_week(week: str, samples: list[Sample], change: Change | None) -> WeekNumbers:
    answers = [sample for sample in samples if sample.status == ResultStatus.ANSWERED]
    brand_mentions = sum(bool(sample.brand_mentioned) for sample in answers)
    checked: dict[str, list[bool]] = defaultdict(list)
    for sample in answers:
        for competitor in sample.competitors or []:
            checked[competitor["name"]].append(competitor["mentioned"])
    competitors = [
        CompetitorNumbers(
            name=name, mentions=sum(found), answers=len(found), mention_rate=sum(found) / len(found)
        )
        for name, found in checked.items()
    ]
    competitors.sort(key=lambda competitor: (-competitor.mentions, competitor.name.casefold()))
    all_mentions = brand_mentions + sum(competitor.mentions for competitor in competitors)
    return WeekNumbers(
        week=week,
        questions=len(samples),
        answered=len(answers),
        failed=sum(sample.status == ResultStatus.FAILED for sample in samples),
        pending=sum(sample.status == ResultStatus.PENDING for sample in samples),
        brand_mentions=brand_mentions,
        mention_rate=brand_mentions / len(answers) if answers else None,
        share=Share(
            brand_mentions=brand_mentions,
            all_mentions=all_mentions,
            share=brand_mentions / all_mentions,
        )
        if all_mentions
        else None,
        competitors=competitors,
        change=change,
    )


def compare(previous: tuple[str, dict[str, bool]], now: dict[str, bool]) -> Change | None:
    week, before = previous
    both = before.keys() & now.keys()
    if not both:
        return None
    rate_before = sum(before[key] for key in both) / len(both)
    rate_now = sum(now[key] for key in both) / len(both)
    return Change(
        since_week=week,
        questions=len(both),
        rate_before=rate_before,
        rate_now=rate_now,
        difference=rate_now - rate_before,
    )
