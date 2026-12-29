"""Writes an organization's data as one ZIP file, piece by piece.

Rows come from Postgres a few at a time and leave as finished pieces of the file, so memory
use does not depend on how much data there is.
"""

import csv
import io
import json
import re
import zipfile
from collections.abc import Callable, Iterable
from datetime import UTC, datetime
from typing import IO, Any

from sqlalchemy import Column, Select, select
from sqlalchemy.orm import Session, undefer

from reach_copilot.csv_cells import BYTE_ORDER_MARK, as_text, csv_cell
from reach_copilot.knowledge.models import KnowledgeSource, SourceKind
from reach_copilot.knowledge.sources import safe_file_name
from reach_copilot.models import Organization, OrganizationMember, User
from reach_copilot.organization_data.contents import (
    EXPORTED,
    LEFT_OUT,
    exported_columns,
    is_nested,
    tenant_models,
)

PIECE_BYTES = 1024 * 1024
ROWS_AT_ONCE = 50  # some rows hold long texts

Report = Callable[[str, int, int], None]


class PieceWriter(io.RawIOBase):
    """A file that cannot go back. It hands over its content in pieces of equal size."""

    def __init__(self, save: Callable[[bytes], None]) -> None:
        self.save = save
        self.waiting = bytearray()

    def writable(self) -> bool:
        return True

    def write(self, data: Any) -> int:
        self.waiting += data
        while len(self.waiting) >= PIECE_BYTES:
            self.save(bytes(self.waiting[:PIECE_BYTES]))
            del self.waiting[:PIECE_BYTES]
        return len(data)

    def finish(self) -> None:
        if self.waiting:
            self.save(bytes(self.waiting))
            self.waiting.clear()


def write_archive(session: Session, save: Callable[[bytes], None], report: Report) -> None:
    """`save` receives the file's pieces in order. `session` decides whose data it holds."""
    models = tenant_models()
    writer = PieceWriter(save)
    with zipfile.ZipFile(writer, "w", zipfile.ZIP_DEFLATED) as archive:
        with add_file(archive, "README.txt") as file:
            file.write(readme(session).encode())
        for done, table in enumerate(EXPORTED):
            report("collecting", done, len(EXPORTED))
            write_table(session, archive, models[table])
        write_uploads(session, archive)
    writer.finish()


def write_table(session: Session, archive: zipfile.ZipFile, model: Any) -> None:
    columns = exported_columns(model)
    names = [column.name for column in columns]
    query: Select[Any] = select(*(model_attribute(model, column) for column in columns))
    if model is OrganizationMember:
        names.append("email")
        query = query.join(User, User.id == OrganizationMember.user_id).add_columns(User.email)  # type: ignore[arg-type]
    query = query.order_by(*order(model))
    rows = session.execute(query, execution_options={"yield_per": ROWS_AT_ONCE})
    write = write_json if is_nested(columns) else write_csv
    with (
        add_file(archive, file_name(model)) as raw,
        io.TextIOWrapper(raw, encoding="utf-8", newline="") as file,
    ):
        write(file, names, rows)


def add_file(archive: zipfile.ZipFile, name: str) -> IO[bytes]:
    entry = zipfile.ZipInfo(name, date_time=datetime.now(UTC).timetuple()[:6])
    entry.compress_type = zipfile.ZIP_DEFLATED
    # The size is not known in advance, so allow for more than 2 GB.
    return archive.open(entry, "w", force_zip64=True)


def model_attribute(model: Any, column: Column[Any]) -> Any:
    """Models, unlike tables, are always limited to the session's organization."""
    return getattr(model, model.__mapper__.get_property_by_column(column).key)


def order(model: Any) -> list[Any]:
    names = ("created_at", *(column.name for column in model.__table__.primary_key))
    return [getattr(model, name) for name in names if hasattr(model, name)]


def file_name(model: Any) -> str:
    ending = "json" if is_nested(exported_columns(model)) else "csv"
    return f"{model.__tablename__}.{ending}"


def write_csv(file: io.TextIOBase, names: list[str], rows: Iterable[Any]) -> None:
    file.write(BYTE_ORDER_MARK)
    writer = csv.writer(file)
    writer.writerow(names)
    writer.writerows([csv_cell(value) for value in row] for row in rows)


def write_json(file: io.TextIOBase, names: list[str], rows: Iterable[Any]) -> None:
    file.write("[")
    for number, row in enumerate(rows):
        file.write(",\n" if number else "\n")
        record = dict(zip(names, row, strict=True))
        file.write(json.dumps(record, ensure_ascii=False, default=as_text))
    file.write("\n]\n")


def write_uploads(session: Session, archive: zipfile.ZipFile) -> None:
    """The files and texts of the knowledge base, as they were added, one at a time."""
    uploaded = select(KnowledgeSource.id).where(KnowledgeSource.original.is_not(None))
    for source_id in session.scalars(uploaded.order_by(KnowledgeSource.id)).all():
        with_content = [undefer(KnowledgeSource.original)]
        source = session.get_one(KnowledgeSource, source_id, options=with_content)
        with add_file(archive, upload_name(source)) as file:
            file.write(source.original or b"")
        session.expunge(source)


def upload_name(source: KnowledgeSource) -> str:
    # Starts with our own ID, so no name can leave the folder or replace another file.
    name = re.sub(r'[<>:"/\\|?*]', "_", safe_file_name(source.name)).rstrip(" .")
    if source.kind == SourceKind.TEXT:
        name = f"{name}.txt"
    return f"uploaded_files/{source.id} {name}"


def readme(session: Session) -> str:
    models = tenant_models()
    organization = session.scalars(select(Organization)).one()
    files = "\n".join(
        f"- {file_name(models[table])}: {entry.about}" for table, entry in EXPORTED.items()
    )
    left_out = "\n".join(f"- {table}: {reason}" for table, reason in LEFT_OUT.items())
    return f"""\
Data of {organization.name} from Reach Copilot
Made on {datetime.now(UTC):%Y-%m-%d at %H:%M} UTC

This file can hold personal data, such as names and email addresses. Keep it in a safe place
and delete it when you no longer need it.

HOW TO READ IT
Files ending in .csv open in Excel, Google Sheets and other spreadsheet apps. Files ending in
.json hold lists inside lists, which do not fit in a table. Any text editor can open them.

All times are in UTC. A column that ends in _id points at the id in another file.

In .csv files, a text that starts like a formula (with =, +, - or @) has an apostrophe (')
before it. Without it, a spreadsheet app could run the text as a command.

WHAT IS IN IT
{files}

WHAT IS NOT IN IT
Passwords, secret keys and private links are never exported. Neither are:
{left_out}
"""
