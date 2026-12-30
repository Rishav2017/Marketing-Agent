"""Every kind of notification, who may get it, and the payload it must give.

To add a kind: add it to Kind, write its payload model, and list both in KINDS. Payloads hold
IDs and short labels. Never put thread or reply text, or anyone's username, in one.
"""

import enum
import re
import uuid
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Annotated, Any, Literal

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, StringConstraints

from reach_copilot.organizations.permissions import Permission
from reach_copilot.providers.ai_engines import EngineName
from reach_copilot.providers.services import Service

MAX_LABEL_LENGTH = 100


class Kind(enum.StrEnum):
    OPPORTUNITIES_FOUND = "opportunities_found"
    THREAD_ASSIGNED = "thread_assigned"
    DRAFTS_READY = "drafts_ready"
    APPROVAL_PENDING = "approval_pending"
    REPLY_APPROVED = "reply_approved"
    REPLY_SENT_BACK = "reply_sent_back"
    STATUS_REMINDER = "status_reminder"
    REPLY_REMOVED = "reply_removed"
    KNOWLEDGE_FAILED = "knowledge_failed"
    VISIBILITY_REPORT_READY = "visibility_report_ready"
    VISIBILITY_ENGINE_FAILED = "visibility_engine_failed"
    INTEGRATION_FAILED = "integration_failed"
    USAGE_LIMIT = "usage_limit"


class Delivery(enum.StrEnum):
    """How a member wants to hear about one kind."""

    OFF = "off"
    IN_APP = "in_app"
    IN_APP_AND_EMAIL = "in_app_and_email"


def shorten(value: Any) -> Any:
    """Clip instead of refusing, so a long file name cannot undo the work it belongs to."""
    if not isinstance(value, str):
        return value
    text = " ".join(re.sub(r"[\x00-\x1f\x7f]", " ", value).split())
    return text if len(text) <= MAX_LABEL_LENGTH else text[: MAX_LABEL_LENGTH - 1] + "…"


Label = Annotated[str, BeforeValidator(shorten), Field(min_length=1, max_length=MAX_LABEL_LENGTH)]
# A name from the platform adapter. Names starting with u_ are people's profiles.
Community = Annotated[str, StringConstraints(pattern=r"^[a-z0-9][a-z0-9_]{1,20}$")]


def refuse_profile(name: Any) -> Any:
    if isinstance(name, str) and name.startswith("u_"):
        raise ValueError("This is a person's profile, not a community")
    return name


OptionalCommunity = Annotated[Community | None, BeforeValidator(refuse_profile)]


class Payload(BaseModel):
    model_config = ConfigDict(extra="forbid")


class OpportunitiesFound(Payload):
    """One per scan, not one per thread."""

    count: int = Field(ge=1)


class ThreadAssigned(Payload):
    """For the person who should take care of it now."""

    thread_id: uuid.UUID
    community: OptionalCommunity = None


class DraftsReady(Payload):
    """For the person who asked for them."""

    thread_id: uuid.UUID
    community: OptionalCommunity = None


class ApprovalPending(Payload):
    thread_id: uuid.UUID
    draft_id: uuid.UUID
    community: OptionalCommunity = None


class ReplyApproved(Payload):
    """For the person who posts it."""

    thread_id: uuid.UUID
    community: OptionalCommunity = None


class ReplySentBack(Payload):
    """For the people who wrote and submitted it. The comment stays on the reply's page."""

    thread_id: uuid.UUID
    community: OptionalCommunity = None


class StatusReminder(Payload):
    published_reply_id: uuid.UUID
    day: Literal[1, 7]
    community: OptionalCommunity = None


class ReplyRemoved(Payload):
    published_reply_id: uuid.UUID
    community: OptionalCommunity = None


class KnowledgeFailed(Payload):
    source_id: uuid.UUID
    name: Label


class VisibilityReportReady(Payload):
    run_id: uuid.UUID


class VisibilityEngineFailed(Payload):
    """An engine answered none of the week's questions, even after trying again."""

    run_id: uuid.UUID
    engine: EngineName


class IntegrationFailed(Payload):
    """An outside service is down, so a job gave up. See outages.py."""

    service: Service


class UsageLimit(Payload):
    limit: Label
    percent_used: int = Field(ge=1)


@dataclass(frozen=True)
class KindRules:
    payload: type[Payload]
    # Only members with this permission get the kind, or still see it after a role change.
    needs: Permission
    # Until the member chooses for themselves.
    default: Delivery
    email_subject: str


KINDS: dict[Kind, KindRules] = {
    Kind.OPPORTUNITIES_FOUND: KindRules(
        OpportunitiesFound,
        Permission.VIEW_WORK,
        Delivery.IN_APP,
        "New high-intent opportunities",
    ),
    Kind.THREAD_ASSIGNED: KindRules(
        ThreadAssigned, Permission.VIEW_WORK, Delivery.IN_APP, "A thread was assigned to you"
    ),
    Kind.DRAFTS_READY: KindRules(
        DraftsReady, Permission.EDIT_DRAFTS, Delivery.IN_APP, "Drafts are ready to review"
    ),
    Kind.APPROVAL_PENDING: KindRules(
        ApprovalPending,
        Permission.APPROVE_DRAFTS,
        Delivery.IN_APP_AND_EMAIL,
        "A reply is waiting for approval",
    ),
    Kind.REPLY_APPROVED: KindRules(
        ReplyApproved,
        Permission.PUBLISH_REPLIES,
        Delivery.IN_APP_AND_EMAIL,
        "A reply is approved and ready for you to post",
    ),
    Kind.REPLY_SENT_BACK: KindRules(
        ReplySentBack, Permission.EDIT_DRAFTS, Delivery.IN_APP, "A reply was sent back"
    ),
    Kind.STATUS_REMINDER: KindRules(
        StatusReminder,
        Permission.PUBLISH_REPLIES,
        Delivery.IN_APP_AND_EMAIL,
        "Time to check a published reply",
    ),
    Kind.REPLY_REMOVED: KindRules(
        ReplyRemoved, Permission.VIEW_WORK, Delivery.IN_APP, "A reply was marked removed"
    ),
    Kind.KNOWLEDGE_FAILED: KindRules(
        KnowledgeFailed,
        Permission.MANAGE_KNOWLEDGE,
        Delivery.IN_APP,
        "A knowledge source could not be read",
    ),
    Kind.VISIBILITY_REPORT_READY: KindRules(
        VisibilityReportReady,
        Permission.VIEW_ANALYTICS,
        Delivery.IN_APP,
        "A new AI visibility report is ready",
    ),
    Kind.VISIBILITY_ENGINE_FAILED: KindRules(
        VisibilityEngineFailed,
        Permission.MANAGE_INTEGRATIONS,
        Delivery.IN_APP,
        "An AI engine did not answer this week",
    ),
    Kind.INTEGRATION_FAILED: KindRules(
        IntegrationFailed,
        Permission.MANAGE_INTEGRATIONS,
        Delivery.IN_APP_AND_EMAIL,
        "An integration stopped working",
    ),
    Kind.USAGE_LIMIT: KindRules(
        UsageLimit,
        Permission.MANAGE_LIMITS,
        Delivery.IN_APP_AND_EMAIL,
        "Your organization is near or at a usage limit",
    ),
}


def kinds_for(permissions: Iterable[Permission]) -> list[Kind]:
    held = set(permissions)
    return [kind for kind, rules in KINDS.items() if rules.needs in held]
