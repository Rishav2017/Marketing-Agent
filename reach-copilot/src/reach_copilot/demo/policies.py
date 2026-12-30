"""Subreddit rules with every outcome, one proposal still waiting, and one subreddit without."""

from reach_copilot.demo.base import Demo
from reach_copilot.demo.profile import FOUNDERS, FREELANCE, HELPDESK, REMOTE, SMALL_TEAMS
from reach_copilot.models import Role
from reach_copilot.policies.models import ProposalStatus
from reach_copilot.policies.policy import PolicyProposal
from reach_copilot.policies.recommend import recommend_policy
from reach_copilot.policies.service import confirm_proposal, start_proposal

HEADING = "Demo data: rules made up for a subreddit that does not exist."


def rules(*sentences: str) -> str:
    return "\n".join([HEADING, *sentences])


def says(value: object, *quotes: str) -> dict[str, object]:
    return {"value": value, "quotes": quotes}


def because(text: str, quote: str) -> dict[str, str]:
    return {"text": text, "quote": quote}


def proposal(**parts: object) -> PolicyProposal:
    """What the AI might answer. Parts left out are ones the rules do not speak of."""
    silent: dict[str, object] = {
        "mention_conditions": [],
        "self_promotion_limits": [],
        "promotional_thread": None,
        "ai_content": says("unclear"),
        "disclosure": says("not_stated"),
        "disclosure_details": [],
        "links": says("unclear"),
        "link_conditions": [],
        "min_account_age_days": says(None),
        "min_karma": says(None),
    }
    return PolicyProposal.model_validate(silent | parts)


BE_KIND = "Be kind and stay on topic."

MENTIONS = "You may mention your own product when it answers the question."
DISCLOSE = "Always disclose your affiliation."
AI_IS_FINE = "AI-assisted writing is welcome if you checked it."
ONE_LINK = "Links are allowed when they help the reader."
KARMA = "You need at least 100 karma to comment."

WEEKLY = "Products may be promoted only in the Weekly Demo Thread."

NO_ADS = "Do not advertise here."
NO_AI = "AI-written comments are banned."

NO_COMPANIES = "Company employees may not take part in any way."

VAGUE = "Use common sense about your own projects."

CONFIRMED: dict[str, tuple[str, PolicyProposal]] = {
    # Mentions allowed under conditions.
    SMALL_TEAMS: (
        rules(BE_KIND, MENTIONS, DISCLOSE, AI_IS_FINE, ONE_LINK, KARMA),
        proposal(
            strictness=says("moderate", MENTIONS),
            outcome=says("mention_allowed", MENTIONS),
            mention_conditions=[because("Only when it answers the question.", MENTIONS)],
            ai_content=says("allowed", AI_IS_FINE),
            disclosure=says("required", DISCLOSE),
            links=says("allowed", ONE_LINK),
            link_conditions=[because("Only links that help the reader.", ONE_LINK)],
            min_karma=says(100, KARMA),
        ),
    ),
    # Mentions only in one thread.
    FOUNDERS: (
        rules(BE_KIND, WEEKLY, AI_IS_FINE),
        proposal(
            strictness=says("high", WEEKLY),
            outcome=says("promotional_thread_required", WEEKLY),
            promotional_thread=because("Weekly Demo Thread", WEEKLY),
            ai_content=says("allowed", AI_IS_FINE),
        ),
    ),
    # Help without mentions, written by a person.
    HELPDESK: (
        rules(BE_KIND, NO_ADS, NO_AI),
        proposal(
            strictness=says("high", NO_ADS),
            outcome=says("help_only", NO_ADS),
            ai_content=says("banned", NO_AI),
        ),
    ),
    FREELANCE: (
        rules(BE_KIND, NO_COMPANIES),
        proposal(strictness=says("very_high", NO_COMPANIES), outcome=says("skip", NO_COMPANIES)),
    ),
}
# Read by the AI, but no Admin has confirmed it.
WAITING = {
    REMOTE: (rules(BE_KIND, VAGUE), proposal(strictness=says("low"), outcome=says("unclear")))
}


def add(demo: Demo) -> None:
    researcher, admin = demo.access(Role.RESEARCHER), demo.access(Role.ADMIN)
    for subreddit, (text, answer) in (CONFIRMED | WAITING).items():
        saved = start_proposal(researcher, subreddit, text)
        # What the propose_policy job saves, without asking an AI.
        recommendation = recommend_policy(answer, text)
        saved.status = ProposalStatus.READY
        saved.recommendation = recommendation.model_dump(mode="json")
        saved.rules_version = recommendation.rules_version
        saved.model = "demo-model"
        saved.prompt_version = 0
        demo.session.flush()
        if subreddit in CONFIRMED:
            confirm_proposal(admin, saved, recommendation.policy, notes={}, based_on_version=0)
