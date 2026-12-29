"""Puts a row in every table for one organization, by reading the tables' own definitions.

A new table needs nothing here, unless one of its CHECK constraints refuses the made-up values.
Then add the values it needs to SPECIAL.
"""

import re
import uuid
from datetime import UTC, date, datetime

from sqlalchemy import ARRAY, JSON, CheckConstraint, ForeignKeyConstraint, insert

from reach_copilot.all_models import Base
from reach_copilot.knowledge.vectors import HalfVector
from reach_copilot.models import User

SPECIAL = {
    "organization_members": {"roles": ["owner"]},
    "invitations": {"roles": ["analyst"]},
    "posters": {"disclosure": "I work there."},
    "knowledge_sources": {
        "kind": "text",
        "name": "../=Notes: a/b",
        "original": b"Our product sends invoices",
        "size_bytes": 26,
    },
    "ai_visibility_results": {"status": "pending"},
    "reply_revisions": {"change": "written", "text": "=a draft"},
    # Not approved yet, so nothing of the approval is filled in.
    "reply_approvals": {"approved_by_user_id": None, "poster_id": None},
    "reply_results": {"metric": "visits", "evidence": "estimate"},
}


def add_rows(connection, organization):
    """Returns the ID of each row by its table. The person in it owns the organization."""
    user_id = connection.scalar(
        insert(User)
        .values(
            id=uuid.uuid4(),
            email=f"{uuid.uuid4().hex}@example.com",
            hashed_password="a-password-hash",
            is_active=True,
            is_superuser=False,
            is_verified=True,
        )
        .returning(User.id)
    )
    rows = {"organizations": {"id": organization.id}, "users": {"id": user_id}}
    for table in Base.metadata.sorted_tables:
        if "organization_id" not in table.columns:
            continue
        values = {"id": uuid.uuid4(), "organization_id": organization.id}
        for constraint in table.constraints:
            if isinstance(constraint, ForeignKeyConstraint):
                parent = rows[constraint.referred_table.name]
                for key in constraint.elements:
                    values[key.parent.name] = parent[key.column.name]
        values |= SPECIAL.get(table.name, {})
        for column in table.columns:
            has_default = column.default is not None or column.server_default is not None
            if column.name not in values and not column.nullable and not has_default:
                values[column.name] = made_up(table, column)
        connection.execute(insert(table).values(values))
        rows[table.name] = values
    return {name: row["id"] for name, row in rows.items()}


def made_up(table, column):
    for check in table.constraints:
        if isinstance(check, CheckConstraint):
            # Only the rule that lists every value. Others name some of them, with conditions.
            allowed = re.match(rf"{column.name} IN \('([^']*)'", str(check.sqltext))
            if allowed:
                return allowed[1]
    if isinstance(column.type, HalfVector):
        return [0.125] * 1024
    if isinstance(column.type, JSON):
        return {"nested": f"=json-{column.name}"}
    if isinstance(column.type, ARRAY):
        return []
    kind = column.type.python_type
    if kind is str:
        length = column.type.length or 100
        return f"={uuid.uuid4().hex}"[:length]
    if kind is datetime:
        return datetime.now(UTC)
    return {int: 1, bool: True, bytes: b"bytes", uuid.UUID: uuid.uuid4(), date: date.today()}[kind]
