"""The posting identity of the demo publisher."""

from reach_copilot.demo.base import Demo
from reach_copilot.models import Role
from reach_copilot.posters.router import AccountFacts, NewPoster, add_poster

DISCLOSURE = "Full disclosure: I work at Example Co, so I'm biased."


def add(demo: Demo) -> None:
    add_poster(
        NewPoster(
            name="Demo User",
            job_title="Support lead (demo)",
            reddit_username="demo_user",
            disclosure=DISCLOSURE,
            account=AccountFacts(age_days=800, karma=1500),
        ),
        demo.access(Role.PUBLISHER),
    )
