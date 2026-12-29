"""Keeps each organization's data separate.

Every session must say whose data it may touch. Queries on model classes are then
filtered automatically, and saving a row for another organization is refused.
Raw SQL and table-level queries skip these checks. Postgres limits them instead: every
transaction here also sets the role and organization that row_security.py relies on.
"""

import uuid
from typing import Any

from sqlalchemy import Connection, Engine, ForeignKey, event, text
from sqlalchemy.orm import (
    Mapped,
    ORMExecuteState,
    Session,
    SessionTransaction,
    mapped_column,
    object_session,
    with_loader_criteria,
)

from reach_copilot.row_security import APP_ROLE, ORGANIZATION_SETTING, SYSTEM_ROLE

ORGANIZATION = "organization_id"
ALL_ORGANIZATIONS = "all_organizations"


class OrganizationScopeError(RuntimeError):
    """Code tried to work outside its organization."""


class OrganizationOwned:
    """Add this to every table that holds an organization's data."""

    organization_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("organizations.id", ondelete="CASCADE"), index=True
    )


def organization_session(bind: Engine, organization_id: uuid.UUID, **options: Any) -> Session:
    """A session that can only see and change one organization's data."""
    return Session(bind, info={ORGANIZATION: organization_id}, **options)


def all_organizations_session(bind: Engine, **options: Any) -> Session:
    """For login, opening an invitation, seeding, scheduled jobs and the operator's
    commands only.

    Never use it to serve a page.
    """
    return Session(bind, info={ALL_ORGANIZATIONS: True}, **options)


# "true" limits both to the current transaction, so a pooled connection never keeps them.
SET_SCOPE = text(
    "SELECT set_config('role', :role, true),"
    f" set_config('{ORGANIZATION_SETTING}', :organization_id, true)"
)


@event.listens_for(Session, "after_begin")
def set_database_scope(
    session: Session, transaction: SessionTransaction, connection: Connection
) -> None:
    if transaction.nested:
        return  # A savepoint keeps the scope of its transaction.
    if session.info.get(ALL_ORGANIZATIONS):
        connection.execute(SET_SCOPE, {"role": SYSTEM_ROLE, "organization_id": ""})
    elif organization_id := session.info.get(ORGANIZATION):
        connection.execute(SET_SCOPE, {"role": APP_ROLE, "organization_id": str(organization_id)})


@event.listens_for(Session, "do_orm_execute")
def limit_queries(state: ORMExecuteState) -> None:
    from reach_copilot.models import Organization

    info = state.session.info
    if not state.is_orm_statement or info.get(ALL_ORGANIZATIONS):
        return
    organization_id = info.get(ORGANIZATION)
    if organization_id is None:
        raise OrganizationScopeError("Open this session with organization_session()")
    if state.is_insert:
        raise OrganizationScopeError("Use session.add() so the organization is checked")
    if state.is_column_load:
        return  # Refreshing a row this session was already allowed to load.
    state.statement = state.statement.options(
        with_loader_criteria(
            OrganizationOwned,
            lambda cls: cls.organization_id == organization_id,
            include_aliases=True,
        ),
        with_loader_criteria(
            Organization, lambda cls: cls.id == organization_id, include_aliases=True
        ),
    )


@event.listens_for(OrganizationOwned, "before_insert", propagate=True)
@event.listens_for(OrganizationOwned, "before_update", propagate=True)
def check_saved_row(_mapper: Any, _connection: Connection, row: OrganizationOwned) -> None:
    session = object_session(row)
    info = session.info if session else {}
    if info.get(ALL_ORGANIZATIONS):
        return
    organization_id = info.get(ORGANIZATION)
    if organization_id is None:
        raise OrganizationScopeError("Open this session with organization_session()")
    if row.organization_id is None:
        row.organization_id = organization_id
    elif row.organization_id != organization_id:
        raise OrganizationScopeError("This row belongs to another organization")
