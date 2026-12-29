"""How the month's Google searches are shared between the two kinds of scan.

Both count towards one monthly budget. The weekly ranking scan needs one search for each query,
so a fresh scan leaves that many untouched for every Monday still to come in the month. Today
counts too if it is a Monday, because its ranking scan may still be working.
"""

from calendar import MONDAY, monthrange
from datetime import datetime


def kept_for_ranking(queries: int, now: datetime) -> int:
    """How many of this month's searches a fresh scan may not use. `now` is in UTC."""
    first_weekday, days = monthrange(now.year, now.month)
    first_monday = 1 + (MONDAY - first_weekday) % 7
    mondays = sum(day >= now.day for day in range(first_monday, days + 1, 7))
    return queries * mondays
