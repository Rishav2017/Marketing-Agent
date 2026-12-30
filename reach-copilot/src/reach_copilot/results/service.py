"""What must be true of a number, however it arrives."""

from datetime import UTC, date, datetime, timedelta

from reach_copilot.errors import ApiError
from reach_copilot.replies.published_models import PublishedReply
from reach_copilot.results.models import MAX_AMOUNT, Evidence, Metric, allowed_evidence

EVIDENCE_WORDS = {evidence: evidence.value.replace("_", " ") for evidence in Evidence}
# Dates are the person's own, so they can be a day away from ours.
ONE_DAY = timedelta(days=1)


class NumberRefusedError(ApiError):
    """The code says which part is wrong; the message says why, in words for the customer."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(422, code, message)


def check_number(
    metric: Metric, reply: PublishedReply | None, day: date, amount: int, evidence: Evidence
) -> None:
    """Raises NumberRefusedError if this may not be recorded."""
    if not 1 <= amount <= MAX_AMOUNT:
        raise NumberRefusedError(
            "invalid_amount", f"The amount must be a whole number from 1 to {MAX_AMOUNT:,}."
        )
    allowed = allowed_evidence(metric, credited=reply is not None)
    if not allowed:
        raise NumberRefusedError("reply_needed", "Visits need the reply they came from.")
    if evidence not in allowed:
        words = " or ".join(f'"{EVIDENCE_WORDS[one]}"' for one in allowed)
        if metric is Metric.VISITS:
            rule = "The evidence for visits must be"
        elif reply is not None:
            rule = "A lead is credited to a reply only when the evidence is"
        else:
            rule = "The evidence for leads without a known reply must be"
        raise NumberRefusedError("invalid_evidence", f"{rule} {words}.")
    if day > datetime.now(UTC).date() + ONE_DAY:
        raise NumberRefusedError("invalid_day", "The date is in the future.")
    if reply is not None and day < reply.published_at.astimezone(UTC).date() - ONE_DAY:
        raise NumberRefusedError("invalid_day", "The date is before the reply was published.")
    if reply is None and day.year < 2000:
        raise NumberRefusedError("invalid_day", "The date is too long ago.")
