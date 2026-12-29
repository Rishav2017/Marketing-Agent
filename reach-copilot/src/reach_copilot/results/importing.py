"""Comparing a CSV file with what is already recorded, and adding what is new."""

import hashlib
from dataclasses import dataclass
from datetime import date

from sqlalchemy import select, tuple_
from sqlalchemy.orm import Session

from reach_copilot.replies.published_models import PublishedReply
from reach_copilot.results.csv_file import CsvFile, Line, ReplyName
from reach_copilot.results.models import Evidence, Metric, ReplyResult, Source
from reach_copilot.results.service import NumberRefusedError, check_number

type Key = tuple[str, object, date, str]


@dataclass(frozen=True)
class NewResult:
    line: int
    result: ReplyResult
    reply: PublishedReply | None


@dataclass(frozen=True)
class ImportPlan:
    to_add: list[NewResult]
    already_recorded: int
    problems: dict[int, str]

    @property
    def fingerprint(self) -> str:
        """Changes whenever something else would be added."""
        parts = [f"{new.line}:{key_of(new.result)}:{new.result.amount}" for new in self.to_add]
        return hashlib.sha256("\n".join(parts).encode()).hexdigest()


def key_of(result: ReplyResult) -> Key:
    """What the table's unique constraint compares."""
    return (
        str(result.metric),
        result.published_reply_id,
        result.happened_on,
        str(result.evidence),
    )


def plan_import(session: Session, file: CsvFile) -> ImportPlan:
    """Saves nothing."""
    replies = find_replies(session, {line.reply for line in file.lines if line.reply})
    recorded = recorded_amounts(session, [line.day for line in file.lines])
    problems = dict(file.problems)
    to_add: list[NewResult] = []
    already = 0
    seen: dict[Key, int] = {}
    for line in file.lines:
        reply = replies.get(line.reply) if line.reply else None
        if line.reply and reply is None:
            problems[line.number] = (
                "No published reply here has this link or tag. Mark the reply as published first."
            )
            continue
        try:
            check_number(line.metric, reply, line.day, line.amount, line.evidence)
        except NumberRefusedError as error:
            problems[line.number] = error.message
            continue
        result = new_result(line, reply)
        key = key_of(result)
        if first := seen.get(key):
            problems[line.number] = (
                f"Line {first} already gives this number for the same day, reply and evidence. "
                "Add the two up in one line."
            )
            continue
        seen[key] = line.number
        amount = recorded.get(key)
        if amount == line.amount:
            already += 1
        elif amount is not None:
            problems[line.number] = (
                f"{amount:,} is already recorded for the same day, reply and evidence. "
                "Correct that number by hand if it is wrong."
            )
        else:
            to_add.append(NewResult(line.number, result, reply))
    return ImportPlan(to_add, already, dict(sorted(problems.items())))


def new_result(line: Line, reply: PublishedReply | None) -> ReplyResult:
    by_tag = line.reply is not None and line.reply.comment_id is None
    return ReplyResult(
        metric=line.metric,
        published_reply_id=reply.id if reply else None,
        happened_on=line.day,
        amount=line.amount,
        source=Source.TAGGED_LINK
        if by_tag and line.evidence is Evidence.TAGGED_LINK
        else Source.IMPORT,
        evidence=line.evidence,
    )


def find_replies(session: Session, names: set[ReplyName]) -> dict[ReplyName, PublishedReply]:
    threads = {(name.platform.value, name.thread_external_id) for name in names}
    if not threads:
        return {}
    # There is one reply for each thread.
    found = {
        (reply.platform, reply.thread_external_id): reply
        for reply in session.scalars(
            select(PublishedReply).where(
                tuple_(PublishedReply.platform, PublishedReply.thread_external_id).in_(threads)
            )
        )
    }
    replies = {}
    for name in names:
        reply = found.get((name.platform.value, name.thread_external_id))
        # Another person's comment in the same thread is not our reply.
        if reply and name.comment_id in (None, reply.comment_id):
            replies[name] = reply
    return replies


def recorded_amounts(session: Session, days: list[date]) -> dict[Key, int]:
    if not days:
        return {}
    rows = session.execute(
        select(
            ReplyResult.metric,
            ReplyResult.published_reply_id,
            ReplyResult.happened_on,
            ReplyResult.evidence,
            ReplyResult.amount,
        ).where(ReplyResult.happened_on.in_(set(days)))
    )
    return {(metric, reply, day, evidence): amount for metric, reply, day, evidence, amount in rows}


def amount_added(plan: ImportPlan, metric: Metric) -> int:
    return sum(new.result.amount for new in plan.to_add if new.result.metric == metric)
