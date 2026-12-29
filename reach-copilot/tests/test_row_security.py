"""Postgres must keep organizations apart even where tenancy.py cannot: raw SQL."""

import asyncio

import pytest
from sqlalchemy import func, insert, select, text
from sqlalchemy.exc import IntegrityError, ProgrammingError

from reach_copilot.all_models import Base
from reach_copilot.db import ENGINE_OPTIONS, build_async_engine, build_engine
from reach_copilot.models import OrganizationMember, Poster, Role, User
from reach_copilot.row_security import APP_ROLE, SYSTEM_ROLE
from reach_copilot.tenancy import (
    OrganizationOwned,
    all_organizations_session,
    organization_session,
)

POSTER_NAMES = text("SELECT name FROM posters ORDER BY name")
ADD_POSTER = text(
    "INSERT INTO posters (id, organization_id, name, reddit_username)"
    " VALUES (gen_random_uuid(), :organization_id, 'Cy', 'cy_1')"
)
TENANT_TABLES = {"organizations": "id"} | {
    mapper.local_table.name: "organization_id"
    for mapper in Base.registry.mappers
    if issubclass(mapper.class_, OrganizationOwned)
}


@pytest.fixture(autouse=True)
def people(session, organizations):
    """Each organization has one member and one poster."""
    for organization, name in zip(organizations, ("Ann", "Bob"), strict=True):
        user = User(email=f"{name}@example.com", hashed_password="x")
        session.add(user)
        session.flush()
        session.add_all(
            [
                Poster(organization_id=organization.id, name=name, reddit_username=name),
                OrganizationMember(
                    organization_id=organization.id, user_id=user.id, roles=[Role.OWNER]
                ),
            ]
        )
    session.commit()


@pytest.fixture
def one_connection(database, monkeypatch, test_settings):
    """An engine whose every session reuses the same database connection."""
    monkeypatch.setitem(ENGINE_OPTIONS, "pool_size", 1)
    monkeypatch.setitem(ENGINE_OPTIONS, "max_overflow", 0)
    engine = build_engine(test_settings)
    yield engine
    engine.dispose()


def test_no_row_can_point_into_another_organization():
    """Postgres checks foreign keys without the policies, so each must name the organization."""
    unsafe = [
        f"{table.name}.{key.parent.name}"
        for table in Base.metadata.sorted_tables
        if table.name in TENANT_TABLES
        for key in table.foreign_keys
        if key.column.table.name in TENANT_TABLES
        and TENANT_TABLES[key.column.table.name]
        not in {element.column.name for element in key.constraint.elements}
    ]

    assert unsafe == []


@pytest.mark.parametrize("table", sorted(TENANT_TABLES))
def test_every_tenant_table_is_protected(owner_engine, table):
    """If this fails for a new table, call protect_table() in its migration."""
    with owner_engine.connect() as connection:
        enabled, forced = connection.execute(
            text(
                "SELECT relrowsecurity, relforcerowsecurity FROM pg_class"
                " WHERE oid = CAST(:t AS regclass)"
            ),
            {"t": table},
        ).one()
        policies = connection.execute(
            text(
                "SELECT roles::text[], permissive, cmd, qual, with_check FROM pg_policies"
                " WHERE schemaname = 'public' AND tablename = :t"
            ),
            {"t": table},
        ).all()
    own_rows = (
        f"({TENANT_TABLES[table]} = (NULLIF(current_setting('reach.organization_id'::text, true),"
        " ''::text))::uuid)"
    )

    assert enabled and forced
    assert sorted(tuple(policy) for policy in policies) == [
        ([APP_ROLE], "PERMISSIVE", "ALL", own_rows, own_rows),
        ([SYSTEM_ROLE], "PERMISSIVE", "ALL", "true", "true"),
    ]


def test_raw_sql_reads_only_own_rows(session_for, organizations):
    first = session_for(organizations[0])

    for table in ("organizations", "organization_members", "posters"):
        assert first.scalar(text(f"SELECT count(*) FROM {table}")) == 1, table
    assert first.scalars(POSTER_NAMES).all() == ["Ann"]
    assert first.scalars(select(Poster.__table__.c.name)).all() == ["Ann"]


def test_raw_sql_cannot_change_other_organizations(session, session_for, organizations):
    first = session_for(organizations[0])
    first.execute(text("UPDATE posters SET name = 'Changed'"))
    first.execute(text("UPDATE organizations SET name = 'Changed'"))
    first.execute(text("DELETE FROM organization_members"))
    first.commit()

    assert session.scalars(POSTER_NAMES).all() == ["Bob", "Changed"]
    names = session.scalars(text("SELECT name FROM organizations ORDER BY name")).all()
    assert names == ["Changed", "Second"]
    assert session.scalar(text("SELECT organization_id FROM organization_members")) == (
        organizations[1].id
    )


def test_raw_sql_cannot_write_into_another_organization(session_for, organizations):
    first, second_id = session_for(organizations[0]), organizations[1].id
    row = {"organization_id": second_id, "name": "Cy", "reddit_username": "cy_1"}
    attempts = [
        (ADD_POSTER, {"organization_id": second_id}),
        (insert(Poster.__table__), row),
        (text("UPDATE posters SET organization_id = :id"), {"id": second_id}),
        (text("INSERT INTO organizations (id, name) VALUES (gen_random_uuid(), 'New')"), {}),
    ]
    for statement, values in attempts:
        with pytest.raises(ProgrammingError, match="row-level security"):
            first.execute(statement, values)
        first.rollback()


def test_a_connection_without_an_organization_sees_nothing(database, organizations):
    with database.connect() as connection:
        for table in TENANT_TABLES:
            assert connection.scalar(text(f"SELECT count(*) FROM {table}")) == 0, table
        with pytest.raises(ProgrammingError, match="row-level security"):
            connection.execute(ADD_POSTER, {"organization_id": organizations[0].id})


def test_a_session_without_transactions_sees_nothing(database, organizations):
    engine = database.execution_options(isolation_level="AUTOCOMMIT")
    for open_session in (
        lambda: organization_session(engine, organizations[0].id),
        lambda: all_organizations_session(engine),
    ):
        with open_session() as session:
            assert session.scalars(POSTER_NAMES).all() == []


def end_with_an_error(session):
    with pytest.raises(ProgrammingError):
        session.execute(text("SELECT * FROM no_such_table"))


def end_inside_a_savepoint(session):
    session.begin_nested()
    session.scalars(POSTER_NAMES).all()


@pytest.mark.parametrize(
    "end",
    [
        lambda session: session.commit(),
        lambda session: session.rollback(),
        lambda session: session.close(),
        end_with_an_error,
        end_inside_a_savepoint,
    ],
    ids=["commit", "rollback", "close", "error", "savepoint"],
)
def test_a_reused_connection_forgets_the_organization(one_connection, organizations, end):
    seen = []
    for open_session in (
        lambda: organization_session(one_connection, organizations[0].id),
        lambda: all_organizations_session(one_connection),
        lambda: organization_session(one_connection, organizations[1].id),
    ):
        with open_session() as session:
            pid = session.scalar(text("SELECT pg_backend_pid()"))
            seen.append(session.scalars(POSTER_NAMES).all())
            end(session)
        with one_connection.connect() as plain:
            assert plain.scalar(text("SELECT pg_backend_pid()")) == pid
            assert plain.scalars(POSTER_NAMES).all() == []

    assert seen == [["Ann"], ["Ann", "Bob"], ["Bob"]]


def test_a_session_keeps_its_organization(session_for, organizations):
    first = session_for(organizations[0])

    first.commit()
    assert first.scalars(POSTER_NAMES).all() == ["Ann"]
    end_with_an_error(first)
    first.rollback()
    assert first.scalars(POSTER_NAMES).all() == ["Ann"]
    with first.begin_nested():
        assert first.scalars(POSTER_NAMES).all() == ["Ann"]
    with first.begin_nested() as savepoint:
        end_with_an_error(first)
        savepoint.rollback()
    assert first.scalars(POSTER_NAMES).all() == ["Ann"]


def test_async_connections_are_limited_too(database, test_settings):
    async def names():
        engine = build_async_engine(test_settings)
        async with engine.connect() as connection:
            found = (await connection.scalars(POSTER_NAMES)).all()
        await engine.dispose()
        return found

    assert asyncio.run(names()) == []


def test_deleting_an_organization_removes_only_its_rows(session, session_for, organizations):
    first = session_for(organizations[0])
    first.execute(text("DELETE FROM organizations"))
    first.commit()

    assert session.scalars(text("SELECT name FROM organizations")).all() == ["Second"]
    assert session.scalars(POSTER_NAMES).all() == ["Bob"]
    assert session.scalar(text("SELECT count(*) FROM organization_members")) == 1


def test_database_constraints_still_apply(session_for, organizations):
    first = session_for(organizations[0])
    first.execute(ADD_POSTER, {"organization_id": organizations[0].id})
    with pytest.raises(IntegrityError):
        first.execute(ADD_POSTER, {"organization_id": organizations[0].id})


@pytest.mark.parametrize(
    "statement",
    [
        "UPDATE users SET is_verified = true",
        "DELETE FROM users",
        "SELECT hashed_password FROM users",
        "SELECT * FROM session_tokens",
        "TRUNCATE posters",
        "ALTER TABLE posters DISABLE ROW LEVEL SECURITY",
        "SELECT * FROM alembic_version",
    ],
)
def test_organization_sessions_lack_other_rights(session_for, organizations, statement):
    with pytest.raises(ProgrammingError, match="permission denied|must be owner"):
        session_for(organizations[0]).execute(text(statement))


def test_policies_use_the_organization_index(session_for, organizations):
    first = session_for(organizations[0])
    first.execute(text("SET LOCAL enable_seqscan = off"))
    for table in ("posters", "organization_members"):
        plan = "\n".join(first.scalars(text(f"EXPLAIN SELECT * FROM {table}")))
        assert "Index Cond: (organization_id = " in plan


def test_counts_that_skip_the_app_filter_are_still_limited(database, organizations):
    """SQLAlchemy drops our filter here, because the query no longer names a model column."""
    with organization_session(database, organizations[0].id) as session:
        assert session.scalar(select(Poster).with_only_columns(func.count())) == 1
