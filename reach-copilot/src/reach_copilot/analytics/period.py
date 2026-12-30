"""The days that figures are about, and how a chart divides them."""

import enum
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta

from reach_copilot.errors import ApiError

ONE_DAY = timedelta(days=1)
MAX_DAYS = 366
DEFAULT_DAYS = 30


class Unit(enum.StrEnum):
    DAY = "day"
    WEEK = "week"  # from Monday
    MONTH = "month"


@dataclass(frozen=True)
class Period:
    """Whole days in UTC, both included."""

    first_day: date
    last_day: date

    @property
    def start(self) -> datetime:
        return datetime.combine(self.first_day, time(), UTC)

    @property
    def end(self) -> datetime:
        """The first moment after it."""
        return datetime.combine(self.last_day + ONE_DAY, time(), UTC)

    @property
    def unit(self) -> Unit:
        days = (self.last_day - self.first_day).days + 1
        if days <= 31:
            return Unit.DAY
        return Unit.WEEK if days <= 184 else Unit.MONTH

    def start_of_part(self, day: date) -> date:
        """The first day of the day, week or month, as date_trunc gives it."""
        if self.unit is Unit.WEEK:
            return day - timedelta(days=day.weekday())
        return day.replace(day=1) if self.unit is Unit.MONTH else day

    def parts(self) -> dict[date, "Period"]:
        """By `start_of_part`. The first and the last can be shorter than the others."""
        days: dict[date, list[date]] = {}
        for number in range((self.last_day - self.first_day).days + 1):
            day = self.first_day + timedelta(days=number)
            days.setdefault(self.start_of_part(day), []).append(day)
        return {start: Period(own[0], own[-1]) for start, own in days.items()}


def chosen_period(first_day: date | None = None, last_day: date | None = None) -> Period:
    """A dependency that reads the period from the address. By default the past 30 days."""
    today = datetime.now(UTC).date()
    last_day = last_day or today
    # Somewhere it is tomorrow already.
    if last_day > today + ONE_DAY:
        raise ApiError(422, "invalid_period", "The last day is in the future.")
    if first_day is None:
        first_day = max(last_day, date(2000, 2, 1)) - timedelta(days=DEFAULT_DAYS - 1)
    if first_day > last_day:
        raise ApiError(422, "invalid_period", "The first day is after the last day.")
    if first_day.year < 2000:
        raise ApiError(422, "invalid_period", "The first day is too long ago.")
    if (last_day - first_day).days >= MAX_DAYS:
        raise ApiError(422, "invalid_period", f"Choose at most {MAX_DAYS} days.")
    return Period(first_day, last_day)
