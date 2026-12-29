import os
import uuid
from contextlib import ExitStack
from pathlib import Path

import pytest
import redis
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, delete, make_url, text
from sqlalchemy.exc import OperationalError

from reach_copilot.all_models import Base
from reach_copilot.auth.sessions import SESSION_COOKIE, hash_token
from reach_copilot.db import build_engine, build_owner_engine
from reach_copilot.main import create_app
from reach_copilot.models import Organization, OrganizationMember, SessionToken, User
from reach_copilot.redis_client import build_redis
from reach_copilot.settings import Settings
from reach_copilot.tenancy import all_organizations_session, organization_session
from reach_copilot.usage.config import FOLDER

ROOT = Path(__file__).parent.parent
TEST_DATABASE_URL = os.environ.get(
    "TEST_DATABASE_URL", "postgresql+psycopg://reach:reach@localhost:5432/reach_test"
)

# Emptied by the tests, so never point it at a database number that holds real data.
TEST_REDIS_URL = os.environ.get("TEST_REDIS_URL", "redis://localhost:6379/15")

# With "pytest -n 4", each worker gets its own database and Redis number, counting down.
if worker := os.environ.get("PYTEST_XDIST_WORKER"):
    _url = make_url(TEST_DATABASE_URL)
    _name = f"{_url.database.removesuffix('_test')}_{worker}_test"
    TEST_DATABASE_URL = _url.set(database=_name).render_as_string(hide_password=False)
    _address, _number = TEST_REDIS_URL.rsplit("/", 1)
    TEST_REDIS_URL = f"{_address}/{int(_number) - int(worker.removeprefix('gw'))}"


# What a browser sends from our own pages. Changes with a session cookie are refused without it.
FROM_THE_APP = {"Origin": "http://localhost:3000"}


@pytest.fixture(autouse=True)
def isolated_settings(monkeypatch):
    """Keep a developer's own environment and .env file out of the tests."""
    for name in list(os.environ):
        if name.upper().startswith("REACH_"):
            monkeypatch.delenv(name)
    monkeypatch.setitem(Settings.model_config, "env_file", None)


@pytest.fixture(scope="session")
def test_settings():
    return Settings(
        _env_file=None,
        environment="test",
        database_url=TEST_DATABASE_URL,
        redis_url=TEST_REDIS_URL,
    )


@pytest.fixture(scope="session")
def owner_engine(test_settings):
    """A freshly migrated test database, rebuilt for every test run. Policies do not apply."""
    url = make_url(TEST_DATABASE_URL)
    if not url.database.endswith("_test"):
        pytest.exit("TEST_DATABASE_URL must name a database ending in _test: it gets erased.")

    admin = create_engine(url.set(database="postgres"), isolation_level="AUTOCOMMIT")
    try:
        with admin.connect() as connection:
            connection.execute(text(f'DROP DATABASE IF EXISTS "{url.database}" WITH (FORCE)'))
            connection.execute(text(f'CREATE DATABASE "{url.database}"'))
    except OperationalError as error:
        pytest.fail(f"Start the database first: docker-compose up -d --wait\n{error}")
    finally:
        admin.dispose()

    engine = build_owner_engine(test_settings)
    with engine.connect() as connection:
        command.upgrade(alembic_config(connection), "head")
    yield engine
    engine.dispose()


@pytest.fixture(scope="session")
def engine(owner_engine, test_settings):
    """The test database with the same rights as the app."""
    engine = build_engine(test_settings)
    yield engine
    engine.dispose()


@pytest.fixture
def connection(owner_engine):
    """An owner's connection whose changes are all undone after the test."""
    with owner_engine.connect() as connection:
        transaction = connection.begin()
        yield connection
        transaction.rollback()


@pytest.fixture
def database(engine, owner_engine):
    """The test database. Tests commit for real, then every table is emptied."""
    yield engine
    with owner_engine.begin() as connection:
        # Organizations go first: audit log entries can only be deleted along with theirs.
        connection.execute(delete(Organization))
        for table in reversed(Base.metadata.sorted_tables):
            connection.execute(table.delete())


@pytest.fixture
def session(database):
    """A session that can see every organization, for arranging and checking data."""
    with all_organizations_session(database) as session:
        yield session


@pytest.fixture
def organizations(session):
    """Two organizations, for checking that neither can reach the other."""
    pair = Organization(name="First"), Organization(name="Second")
    session.add_all(pair)
    session.commit()
    return pair


@pytest.fixture
def session_for(database):
    """Opens a session limited to one organization."""
    with ExitStack() as opened:
        yield lambda organization: opened.enter_context(
            organization_session(database, organization.id)
        )


@pytest.fixture
def redis_client(test_settings):
    """An empty Redis database number, used only by tests."""
    client = build_redis(test_settings)
    if not client.connection_pool.connection_kwargs.get("db"):
        pytest.exit("TEST_REDIS_URL must name a database number other than 0: it gets erased.")
    try:
        client.flushdb()
    except redis.ConnectionError as error:
        pytest.fail(f"Start Redis first: docker-compose up -d --wait\n{error}")
    yield client
    client.flushdb()
    client.close()


@pytest.fixture
def app(database, redis_client, test_settings):
    return create_app(test_settings)


@pytest.fixture
def client_for(app, session):
    """A signed-in browser for a new person: `client_for(organization, Role.REVIEWER)`.

    Give the organization no roles, or no organization, for someone outside it.
    """
    with ExitStack() as opened:

        def sign_in(organization=None, *roles):
            user = User(
                email=f"{uuid.uuid4().hex}@example.com", hashed_password="unused", is_verified=True
            )
            session.add(user)
            session.flush()
            if roles:
                session.add(
                    OrganizationMember(
                        organization_id=organization.id, user_id=user.id, roles=list(roles)
                    )
                )
            token = uuid.uuid4().hex
            session.add(SessionToken(token=hash_token(token), user_id=user.id))
            session.commit()
            client = opened.enter_context(
                TestClient(app, cookies={SESSION_COOKIE: token}, headers=FROM_THE_APP)
            )
            client.user_id = user.id
            return client

        yield sign_in


def alembic_config(connection):
    config = Config(ROOT / "alembic.ini")
    config.attributes["connection"] = connection
    return config


@pytest.fixture
def migrations(connection):
    return alembic_config(connection)


@pytest.fixture
def limits(monkeypatch, tmp_path):
    """Changes the default plan's limits."""

    def change(**changes):
        text = (FOLDER / "plans.toml").read_text()
        for name, value in changes.items():
            start = text.index(f"\n{name} = ") + 1
            text = text[:start] + f"{name} = {value}" + text[text.index("\n", start) :]
        file = tmp_path / f"{uuid.uuid4()}.toml"
        file.write_text(text)
        monkeypatch.setenv("REACH_PLANS_FILE", str(file))

    return change
