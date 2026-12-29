"""What every part of the demo data needs."""

import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy.orm import Session, load_only
from sqlalchemy.orm.interfaces import LoaderOption

from reach_copilot.db import Base
from reach_copilot.models import Role, User
from reach_copilot.organizations.access import Access, load_access

_NAMESPACE = uuid.uuid5(uuid.NAMESPACE_DNS, "demo.reach-copilot.example")


def demo_id(name: str) -> uuid.UUID:
    """Always the same. Real rows get random IDs, so theirs are never equal to one of these."""
    return uuid.uuid5(_NAMESPACE, name)


# The demo organization is known by this ID only, never by its name.
ORGANIZATION_ID = demo_id("organization")


class DemoRefusedError(Exception):
    """The demo data must not, or cannot, be added here. The message is for the developer."""


def readable() -> LoaderOption:
    """The columns that a session limited to one organization may read, as in the model Person.

    Not a constant: it needs every table's class, and a program may still be importing them.
    """
    return load_only(User.id, User.email, User.is_active)  # type: ignore[arg-type]


@dataclass(frozen=True)
class Demo:
    session: Session  # limited to the demo organization
    now: datetime

    def access(self, role: Role) -> Access:
        """Act as the demo person with this role, for services that ask who is acting."""
        user = self.session.get_one(User, demo_id(role), options=[readable()])
        # Apart from the session, as in a request. A commit would else have it read every column.
        self.session.expunge(user)
        return load_access(self.session, ORGANIZATION_ID, user)


@dataclass(frozen=True)
class Part:
    """One area's demo data. It is added only while `table` has no rows of the demo organization."""

    table: type[Base]
    add: Callable[[Demo], None]
