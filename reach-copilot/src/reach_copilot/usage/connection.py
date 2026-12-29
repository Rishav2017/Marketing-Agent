"""Usage has its own small connection pool.

Usage is saved apart from the caller's transaction, so that a rollback there does not lose
what was spent. With one shared pool, requests that each hold a connection and wait for a
second one could block each other. The short limits keep a busy database from holding up the
work that is being counted.
"""

import uuid
from functools import lru_cache

from sqlalchemy import URL, Engine, create_engine
from sqlalchemy.orm import Session

from reach_copilot.db import ENGINE_OPTIONS
from reach_copilot.row_security import APP_ROLE
from reach_copilot.tenancy import ORGANIZATION, OrganizationScopeError, organization_session

CONNECT_ARGS = {
    "connect_timeout": 3,
    "options": f"-c role={APP_ROLE} -c lock_timeout=2000 -c statement_timeout=5000",
}


@lru_cache(maxsize=1)
def usage_engine(url: URL) -> Engine:
    pool = {"pool_size": 2, "max_overflow": 8, "pool_timeout": 3}
    return create_engine(url, **(ENGINE_OPTIONS | pool | {"connect_args": CONNECT_ARGS}))


def usage_session(url: URL, organization_id: uuid.UUID) -> Session:
    return organization_session(usage_engine(url), organization_id)


def scope_of(session: Session) -> tuple[URL, uuid.UUID]:
    """The database and the organization of a session, without using its connection."""
    organization_id = session.info.get(ORGANIZATION)
    if organization_id is None:
        raise OrganizationScopeError("Open this session with organization_session()")
    return session.get_bind().engine.url, organization_id
