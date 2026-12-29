"""Values as cells of a CSV file that is safe to open in a spreadsheet app."""

from datetime import date
from typing import Any

BYTE_ORDER_MARK = "\N{BYTE ORDER MARK}"  # tells Excel that a file is UTF-8

# Spreadsheets run a cell that starts like this as a formula. The last four are the wide forms
# of the first four.
FORMULA_STARTS = tuple("=+-@\t\r\n＝＋－＠")


def csv_cell(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, list):
        value = "; ".join(map(str, value))
    if isinstance(value, str):
        return f"'{value}" if value.lstrip(" ").startswith(FORMULA_STARTS) else value
    if isinstance(value, bool):
        return "yes" if value else "no"
    return as_text(value)


def as_text(value: Any) -> str:
    return value.isoformat() if isinstance(value, date) else str(value)  # also for datetime
