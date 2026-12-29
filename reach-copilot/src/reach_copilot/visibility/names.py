"""Which names to look for, taken from the confirmed profile."""

import re
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from reach_copilot.models import Organization
from reach_copilot.profile.facts import ProductFacts
from reach_copilot.profile.models import Competitor
from reach_copilot.profile.service import get_product
from reach_copilot.profile.text import make_key
from reach_copilot.visibility.citations import site_domain
from reach_copilot.visibility.mentions import TrackedName

COMPANY_ENDING = re.compile(
    r"[\s,]+(?:inc|llc|llp|ltd|limited|gmbh|corp|corporation|plc|pvt|private|pty|ag|sa|bv)\.?$",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class Tracked:
    brand: TrackedName
    competitors: list[TrackedName]
    # The organization's own domain, if its website is known.
    website: str | None


def tracked_names(session: Session) -> Tracked | None:
    """None when no company or product name has been confirmed yet."""
    product = get_product(session)
    facts = ProductFacts.model_validate(product.facts) if product else ProductFacts()
    confirmed = [fact.text for fact in (facts.product_name, facts.company_name) if fact]
    if not confirmed:
        return None
    website = site_domain(session.scalar(select(Organization.website_url)))
    spellings = [spelling for name in confirmed for spelling in with_short_form(name)]
    brand = TrackedName(confirmed[0], (*spellings, *([website] if website else [])))
    own = {make_key(spelling) for spelling in (brand.name, *brand.aliases)}
    rivals = session.scalars(
        select(Competitor.text).where(Competitor.active).order_by(Competitor.key)
    )
    competitors = [
        TrackedName(name, with_short_form(name)) for name in rivals if make_key(name) not in own
    ]
    return Tracked(brand, competitors, website)


def with_short_form(name: str) -> tuple[str, ...]:
    """People write "Acme" for "Acme, Inc."."""
    short = name
    while (shorter := COMPANY_ENDING.sub("", short)) != short:
        short = shorter
    return (name, short)
