"""Tagged links to the organization's own site.

The tags name the reply's thread, never a person. The customer's own analytics counts them; we do
not see the visits.
"""

import httpx2
from sqlalchemy import select
from sqlalchemy.orm import Session

from reach_copilot.models import Organization
from reach_copilot.platforms import get_adapter
from reach_copilot.platforms.base import Platform
from reach_copilot.policies.service import thread_policy
from reach_copilot.replies.service import find_project
from reach_copilot.threads.models import Thread
from reach_copilot.visibility.citations import belongs_to, site_domain
from reach_copilot.website.addresses import parse_url


def campaign_tag(platform: str, thread_external_id: str) -> str:
    """Names a reply before it is posted. A thread never gets two replies."""
    return f"{platform}-{thread_external_id}"


def read_campaign_tag(text: str) -> tuple[Platform, str] | None:
    """The platform and the thread's id there."""
    platform, _, external_id = text.strip().partition("-")
    if platform.lower() not in list(Platform) or not external_id:
        return None
    return Platform(platform.lower()), external_id


def why_no_link(session: Session, thread: Thread) -> str | None:
    """Why no link to the own site may be offered for this thread. None if it may."""
    project = find_project(session, thread.id)
    terms = get_adapter(thread.platform).reply_terms(
        thread_policy(session, thread),
        in_promotional_thread=bool(project and project.in_promotional_thread),
    )
    if not terms.links_allowed:
        return "The confirmed policy of this community does not allow links."
    # A link to the own site names the product too.
    if not terms.may_mention_product:
        return "The confirmed policy of this community does not allow naming your product here."
    if own_site(session) is None:
        return "Add your website in the settings first."
    return None


def link_conditions(session: Session, thread: Thread) -> list[str]:
    policy = thread_policy(session, thread)
    return [condition.text for condition in policy.policy.link_conditions] if policy else []


def own_site(session: Session) -> str | None:
    return site_domain(session.scalar(select(Organization.website_url)))


def tagged_link(page_url: str, site: str, platform: str, tag: str) -> str | None:
    """The page's address with our tags in place of any it had. None if it is on another site.

    Raises FetchError if it is not a web address.
    """
    page_url = page_url.strip()
    if "://" not in page_url:
        page_url = f"https://{page_url}"
    url = parse_url(page_url)
    host = url.raw_host.decode("ascii").removeprefix("www.").removesuffix(".")
    if not belongs_to(host, site):
        return None
    kept = [
        part
        for part in url.query.decode("ascii").split("&")
        if part and not part.lower().startswith("utm_")
    ]
    tags = [f"utm_source={platform}", "utm_medium=social", f"utm_campaign={tag}"]
    fragment = httpx2.URL(page_url).fragment or None  # parse_url leaves it out
    return str(url.copy_with(query="&".join([*kept, *tags]).encode("ascii"), fragment=fragment))
