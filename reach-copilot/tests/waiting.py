"""Makes requests really overlap: hold a lock, wait until they all need it, let go."""

import time

import pytest
from sqlalchemy import text


def wait_for_blocked_queries(engine, expected):
    waiting = text(
        "SELECT count(*) FROM pg_stat_activity"
        " WHERE datname = current_database() AND wait_event_type = 'Lock'"
    )
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        with engine.connect() as connection:
            if connection.scalar(waiting) == expected:
                return
        time.sleep(0.02)
    pytest.fail(f"Expected {expected} requests to wait for the same row")
