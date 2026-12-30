"""Saving what a person confirmed on the setup screen.

The body says where each text came from, as shown on the screen: a text the person changed is
"user". Quotes and page addresses are not accepted, because they are never saved.
"""

from typing import Annotated

from pydantic import AfterValidator, Field

from reach_copilot.errors import ApiError
from reach_copilot.models import Organization
from reach_copilot.organizations.access import Access, allow, organization_router
from reach_copilot.organizations.permissions import Permission
from reach_copilot.profile.extraction import SuggestedProduct, SuggestedProfile
from reach_copilot.profile.facts import ConfirmedProfile
from reach_copilot.profile.router import ProductView, product_view
from reach_copilot.profile.service import confirm_profile, generate_queries
from reach_copilot.profile.suggestions import (
    SuggestionResult,
    discard_suggestion,
    get_suggestion,
)
from reach_copilot.website.reader import start_urls
from reach_copilot.website.results import FetchError

router = organization_router("/profile-confirmation", tags=["profile"])


def website_address(text: str) -> str:
    try:
        start_urls(text)
    except FetchError as error:
        raise ValueError(error.message) from None
    return text.strip()


class Confirmation(ConfirmedProfile):
    # The product version the person was looking at, 0 if nothing was saved yet.
    version: Annotated[int, Field(ge=0)]
    # Null clears the saved address.
    website_url: Annotated[str, Field(max_length=2048), AfterValidator(website_address)] | None


@router.post("")
def confirm(
    body: Confirmation,
    access: Annotated[Access, allow(Permission.MANAGE_SETTINGS, Permission.MANAGE_DISCOVERY)],
) -> ProductView:
    """Replaces the product facts, adds to the four lists and settles the suggestion."""
    may_change_lists = Permission.MANAGE_DISCOVERY in access.permissions
    if not may_change_lists and (
        body.competitors or body.keywords or body.search_queries or body.subreddits
    ):
        raise ApiError(
            403,
            "not_allowed",
            "Your role does not allow changing competitors, keywords, searches or subreddits",
        )
    session = access.session
    product = confirm_profile(session, body, version=body.version)
    if may_change_lists:
        generate_queries(session)
    session.get_one(Organization, access.organization_id).website_url = body.website_url
    if may_change_lists or not keep_only_lists(access):
        discard_suggestion(session)
    view = product_view(product)
    session.commit()
    return view


def keep_only_lists(access: Access) -> bool:
    """Leave suggested list items for someone who may confirm them. False if there are none."""
    suggestion = get_suggestion(access.session)
    if suggestion is None or suggestion.result is None:
        return False
    result = SuggestionResult.model_validate(suggestion.result)
    result.profile.product = SuggestedProduct()
    if result.profile == SuggestedProfile():
        return False
    suggestion.result = result.model_dump(mode="json")
    return True
