"""Runs migrations against the database in the app settings."""

from alembic import context
from sqlalchemy import Connection

from reach_copilot.all_models import Base
from reach_copilot.db import build_owner_engine
from reach_copilot.settings import Settings


def migrate(connection: Connection) -> None:
    context.configure(connection=connection, target_metadata=Base.metadata, compare_type=True)
    with context.begin_transaction():
        context.run_migrations()


if context.is_offline_mode():
    raise SystemExit("Offline (--sql) migrations are not supported.")

# Tests pass their own connection.
given_connection = context.config.attributes.get("connection")
if given_connection is not None:
    migrate(given_connection)
else:
    engine = build_owner_engine(Settings())
    with engine.connect() as new_connection:
        migrate(new_connection)
    engine.dispose()
