"""Migrate an empty scratch database, then check that the result matches the models."""

import os
import subprocess

from sqlalchemy import create_engine, make_url, text

url = make_url(
    os.environ.get(
        "TEST_DATABASE_URL", "postgresql+psycopg://reach:reach@localhost:5432/reach_test"
    )
)
scratch = url.set(database=f"{url.database}_migrations")
environment = os.environ | {
    "REACH_ENVIRONMENT": "test",
    "REACH_DATABASE_URL": scratch.render_as_string(hide_password=False),
}

admin = create_engine(url.set(database="postgres"), isolation_level="AUTOCOMMIT")
drop = text(f'DROP DATABASE IF EXISTS "{scratch.database}" WITH (FORCE)')
with admin.connect() as connection:
    connection.execute(drop)
    connection.execute(text(f'CREATE DATABASE "{scratch.database}"'))
    try:
        for step in (["upgrade", "head"], ["check"]):
            subprocess.run(["alembic", *step], env=environment, check=True)
    finally:
        connection.execute(drop)
