"""Reading a CSV file of visits and leads.

    date,type,amount,reply,evidence
    2026-12-20,visits,12,reddit-1abcde,tagged link
    2026-12-21,leads,1,https://www.reddit.com/r/SaaS/comments/1abcde/x/kx1/,told us
    2026-12-21,leads,2,,own records

`reply` is the reply's address, or the campaign tag of its link. It stays empty for leads without
a known reply. `evidence` may be left out for a reply named by its tag and for leads without one.

A file may hold more, such as names and email addresses. Only these columns are read, and only
as a date, a number, a known word or a known reply. So no text of a file is ever saved, which also
keeps out formulas that a spreadsheet would run after an export. Messages never repeat a cell.
"""

import csv
import io
from dataclasses import dataclass
from datetime import date, datetime

from reach_copilot.errors import ApiError
from reach_copilot.platforms import ADAPTERS
from reach_copilot.platforms.base import CommentLink, Platform
from reach_copilot.results.links import read_campaign_tag
from reach_copilot.results.models import Evidence, Metric
from reach_copilot.results.service import EVIDENCE_WORDS

COLUMNS = ("date", "type", "amount", "reply", "evidence")
NEEDED = {"date", "type", "amount"}
MAX_LINES = 2_000
SEPARATORS = ",;\t|"
SHOWN_COLUMNS = 20

TEMPLATE = (
    "date,type,amount,reply,evidence\r\n"
    "2026-12-20,visits,12,reddit-example,tagged link\r\n"
    "2026-12-21,leads,1,reddit-example,told us\r\n"
)


class LineProblemError(ValueError):
    """What is wrong with one line, in words for the customer."""


@dataclass(frozen=True)
class ReplyName:
    """How a line names its reply."""

    platform: Platform
    thread_external_id: str
    # Empty when it was named by its campaign tag.
    comment_id: str | None


@dataclass(frozen=True)
class Line:
    number: int
    metric: Metric
    day: date
    amount: int
    reply: ReplyName | None
    evidence: Evidence


@dataclass(frozen=True)
class CsvFile:
    lines: list[Line]
    # By line number.
    problems: dict[int, str]
    # The names of columns we did not read.
    ignored_columns: list[str]


def file_refused(message: str) -> ApiError:
    return ApiError(422, "unreadable_file", message)


def read_csv(data: bytes) -> CsvFile:
    text = decode(data)
    first_lines = [*text.splitlines()[:2], "", ""]
    # Excel can write its separator on a line of its own.
    skipped = 1 if first_lines[0].lower().startswith("sep=") else 0
    separator = max(SEPARATORS, key=first_lines[skipped].count)
    # Python's reader wants the line endings as they are.
    reader = csv.reader(io.StringIO(text, newline=""), delimiter=separator, strict=True)
    lines: list[Line] = []
    problems: dict[int, str] = {}
    header: list[str] | None = None
    ended = 0
    try:
        for cells in reader:
            number, ended = ended + 1, reader.line_num
            if number <= skipped or not any(cell.strip() for cell in cells):
                continue
            if header is None:
                header = read_header(cells)
                continue
            if len(lines) + len(problems) == MAX_LINES:
                raise file_refused(
                    f"This file has more than {MAX_LINES:,} lines. Split it into smaller files."
                )
            try:
                lines.append(read_line(number, header, cells))
            except LineProblemError as problem:
                problems[number] = str(problem)
    except csv.Error as error:
        raise file_refused(
            f"The quotation marks from line {ended + 1} on do not match. Save it as CSV again."
        ) from error
    if header is None:
        raise file_refused("This file is empty.")
    ignored = [name[:60] or "(no name)" for name in header if name not in COLUMNS]
    return CsvFile(lines, problems, ignored[:SHOWN_COLUMNS])


def decode(data: bytes) -> str:
    try:
        if data.startswith((b"\xff\xfe", b"\xfe\xff")):
            text = data.decode("utf-16")  # Excel's "Unicode text"
        else:
            text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        # What Windows programs save by default. Every column we read is plain ASCII.
        text = data.decode("cp1252", errors="replace")
    if "\0" in text:
        raise file_refused("This is not a CSV file. In a spreadsheet, save it as CSV first.")
    return text


def read_header(cells: list[str]) -> list[str]:
    header = [" ".join(cell.split()).lower() for cell in cells]
    if missing := [name for name in COLUMNS if name in NEEDED and name not in header]:
        raise file_refused(
            f"The first line must name the columns. Missing: {', '.join(missing)}. "
            "Start from the template if you are not sure."
        )
    if any(header.count(name) > 1 for name in COLUMNS):
        raise file_refused("A column is there twice. Each may appear once.")
    return header


def read_line(number: int, header: list[str], cells: list[str]) -> Line:
    if any(cell.strip() for cell in cells[len(header) :]):
        raise LineProblemError("This line has more cells than the first line names.")
    row = dict(zip(header, (cell.strip() for cell in cells), strict=False))
    reply = read_reply(row.get("reply", ""))
    return Line(
        number=number,
        metric=read_metric(row.get("type", "")),
        day=read_day(row.get("date", "")),
        amount=read_amount(row.get("amount", "")),
        reply=reply,
        evidence=read_evidence(row.get("evidence", ""), reply),
    )


def read_metric(text: str) -> Metric:
    try:
        return Metric(text.lower())
    except ValueError:
        raise LineProblemError("The type must be visits or leads.") from None


def read_day(text: str) -> date:
    # Only this order, because 03/04 is March in one country and April in another.
    try:
        return datetime.strptime(text.replace("/", "-"), "%Y-%m-%d").date()
    except ValueError:
        raise LineProblemError("Write the date as year-month-day, such as 2026-12-31.") from None


def read_amount(text: str) -> int:
    if not (text.isascii() and text.isdigit() and len(text) <= 12):
        raise LineProblemError("The amount must be a whole number, such as 12.")
    return int(text)


def read_reply(text: str) -> ReplyName | None:
    if not text:
        return None
    if tag := read_campaign_tag(text):
        return ReplyName(*tag, comment_id=None)
    for platform, adapter in ADAPTERS.items():
        link = adapter.parse_comment_link(text)
        if isinstance(link, CommentLink):
            return ReplyName(platform, link.thread.external_id, link.comment_id)
    raise LineProblemError("The reply must be the link of your comment or its campaign tag.")


def read_evidence(text: str, reply: ReplyName | None) -> Evidence:
    words = " ".join(text.replace("_", " ").replace("-", " ").lower().split())
    if not words:
        if reply is None:
            return Evidence.OWN_RECORDS
        if reply.comment_id is None:
            return Evidence.TAGGED_LINK
        raise LineProblemError("Say in the evidence column how you know it came from this reply.")
    for evidence, name in EVIDENCE_WORDS.items():
        if words == name:
            return evidence
    raise LineProblemError(f"The evidence must be one of: {', '.join(EVIDENCE_WORDS.values())}.")
