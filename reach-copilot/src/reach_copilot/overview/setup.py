"""What an organization still needs before it can find threads and draft replies."""

import enum

from pydantic import BaseModel
from sqlalchemy import or_, select

from reach_copilot.models import Role
from reach_copilot.organizations.access import Access
from reach_copilot.organizations.permissions import Permission
from reach_copilot.policies.models import PolicyVersion
from reach_copilot.posters.service import PostingIdentity, posting_identity, usable_identities
from reach_copilot.profile.facts import ProductFacts
from reach_copilot.profile.models import Competitor, Keyword, SearchQuery
from reach_copilot.profile.service import get_product
from reach_copilot.usage.meters import count_members


class Step(enum.StrEnum):
    PROFILE = "profile"
    SEARCHES = "searches"
    RULES = "rules"
    IDENTITY = "identity"
    TEAM = "team"


# Any one of these lets a person do the step.
WHO_CAN = {
    Step.PROFILE: {Permission.MANAGE_SETTINGS, Permission.MANAGE_DISCOVERY},
    Step.SEARCHES: {Permission.MANAGE_DISCOVERY},
    Step.RULES: {Permission.PROPOSE_POLICIES, Permission.APPROVE_POLICIES},
    Step.IDENTITY: {Permission.PUBLISH_REPLIES, Permission.MANAGE_SETTINGS},
    Step.TEAM: {Permission.MANAGE_TEAM},
}
# One person can do everything alone.
OPTIONAL = {Step.TEAM}


class StepView(BaseModel):
    step: Step
    done: bool
    optional: bool


class Setup(BaseModel):
    # Whether every step that is not optional is done, by whomever.
    finished: bool
    # Only those this person can do.
    steps: list[StepView]


def read_setup(access: Access) -> Setup:
    session = access.session
    product = get_product(session)
    facts = ProductFacts.model_validate(product.facts) if product else ProductFacts()
    has_searches, has_rules = session.execute(
        select(
            or_(
                *(
                    select(model.id).where(model.active).exists()
                    for model in (SearchQuery, Keyword, Competitor)
                )
            ),
            select(PolicyVersion.id).exists(),
        )
    ).one()
    done = {
        Step.PROFILE: bool(facts.company_name or facts.product_name),
        Step.SEARCHES: has_searches,
        Step.RULES: has_rules,
        Step.IDENTITY: has_identity(access),
        Step.TEAM: count_members(session) > 1,
    }
    return Setup(
        finished=all(is_done for step, is_done in done.items() if step not in OPTIONAL),
        steps=[
            StepView(step=step, done=is_done, optional=step in OPTIONAL)
            for step, is_done in done.items()
            if not WHO_CAN[step].isdisjoint(access.permissions)
        ],
    )


def has_identity(access: Access) -> bool:
    """A publisher needs their own. For everyone else it is enough that somebody can post."""
    if Role.PUBLISHER in access.roles:
        return isinstance(posting_identity(access), PostingIdentity)
    return bool(usable_identities(access.session))
