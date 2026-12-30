"""Database connection, sessions and the base class for all tables."""

from collections.abc import Iterator
from typing import Annotated, Any

from fastapi import Depends, Request
from sqlalchemy import URL, Engine, MetaData, create_engine, make_url
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Session

from reach_copilot.row_security import APP_ROLE
from reach_copilot.settings import Settings


class Base(DeclarativeBase):
    # Predictable constraint names, so migrations can change them later.
    metadata = MetaData(
        naming_convention={
            "ix": "ix_%(column_0_label)s",
            "uq": "uq_%(table_name)s_%(column_0_N_name)s",
            "ck": "ck_%(table_name)s_%(constraint_name)s",
            "fk": "fk_%(table_name)s_%(column_0_N_name)s_%(referred_table_name)s",
            "pk": "pk_%(table_name)s",
        }
    )


ENGINE_OPTIONS: dict[str, Any] = {
    "pool_pre_ping": True,
    # Database errors would otherwise repeat customers' texts wherever they are printed.
    "hide_parameters": True,
    # Whoever logs in, the connection starts with only the app's rights. See row_security.py.
    "connect_args": {"connect_timeout": 5, "options": f"-c role={APP_ROLE}"},
}


def database_url(settings: Settings) -> URL:
    # Hosts often hand out plain postgresql:// addresses; always use our installed driver.
    return make_url(str(settings.database_url)).set(drivername="postgresql+psycopg")


def build_engine(settings: Settings) -> Engine:
    """Create the connection pool. Nothing connects until the first query."""
    return create_engine(database_url(settings), **ENGINE_OPTIONS)


def build_owner_engine(settings: Settings) -> Engine:
    """For migrations only. Row-level security may not apply to it."""
    return create_engine(database_url(settings), connect_args={"connect_timeout": 5})


def build_async_engine(settings: Settings) -> AsyncEngine:
    """A second pool, for the login library, which only works with async sessions."""
    return create_async_engine(database_url(settings), **ENGINE_OPTIONS)


def get_session(request: Request) -> Iterator[Session]:
    """One session per request. Uncommitted work is rolled back when it closes."""
    with Session(request.app.state.engine) as session:
        yield session


SessionDep = Annotated[Session, Depends(get_session)]
