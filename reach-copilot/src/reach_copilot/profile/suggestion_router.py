"""Asking for a profile suggested from the website, reading it and discarding it.

Owners, Admins and Researchers may use these, like the product facts. Admins cannot change
the four lists today, so whatever confirms a suggestion must check that separately.
"""

import uuid
from datetime import datetime
from typing import Annotated

from fastapi import Request
from pydantic import BaseModel, ConfigDict, Field

from reach_copilot.organizations.access import Access, allow, organization_router, paid_limit
from reach_copilot.organizations.permissions import Permission
from reach_copilot.profile.models import ProfileSuggestion, SuggestionStatus
from reach_copilot.profile.suggestions import (
    ERROR_MESSAGES,
    TOO_SLOW,
    SuggestionResult,
    discard_suggestion,
    get_suggestion,
    is_running,
    start_suggestion,
)

router = organization_router("/profile-suggestion", tags=["profile"])

CanSetUp = Annotated[Access, allow(Permission.MANAGE_SETTINGS, Permission.MANAGE_DISCOVERY)]


class SuggestionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    website_url: Annotated[str, Field(min_length=1, max_length=2048)]


class SuggestionError(BaseModel):
    code: str
    message: str


class SuggestionView(BaseModel):
    id: uuid.UUID
    status: SuggestionStatus
    website_url: str
    created_at: datetime
    error: SuggestionError | None  # set when failed
    result: SuggestionResult | None  # set when ready


def suggestion_view(suggestion: ProfileSuggestion) -> SuggestionView:
    status, code = SuggestionStatus(suggestion.status), suggestion.error_code
    if status is SuggestionStatus.RUNNING and not is_running(suggestion):
        status, code = SuggestionStatus.FAILED, TOO_SLOW
    return SuggestionView(
        id=suggestion.id,
        status=status,
        website_url=suggestion.website_url,
        created_at=suggestion.created_at,
        error=SuggestionError(code=code, message=ERROR_MESSAGES[code]) if code else None,
        result=SuggestionResult.model_validate(suggestion.result) if suggestion.result else None,
    )


suggestion_limit = paid_limit(
    "profile-suggestion", 20, Permission.MANAGE_SETTINGS, Permission.MANAGE_DISCOVERY
)


@router.post("", status_code=202, dependencies=[suggestion_limit])
def start(body: SuggestionRequest, access: CanSetUp, request: Request) -> SuggestionView:
    """Read the website in the background. Replaces a finished suggestion."""
    return suggestion_view(
        start_suggestion(
            access.session, request.app.state.broker, access.organization_id, body.website_url
        )
    )


@router.get("")
def read(access: CanSetUp) -> SuggestionView | None:
    """Null when there is none. Nothing in it is confirmed."""
    suggestion = get_suggestion(access.session)
    return suggestion_view(suggestion) if suggestion else None


@router.delete("", status_code=204)
def discard(access: CanSetUp) -> None:
    """Also stops caring about a running one. Safe to repeat."""
    discard_suggestion(access.session)
    access.session.commit()
