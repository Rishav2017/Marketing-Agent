"""The confirmed product profile and its lists."""

from reach_copilot.demo.base import Demo
from reach_copilot.profile.facts import ConfirmedProfile
from reach_copilot.profile.models import Origin
from reach_copilot.profile.service import confirm_profile, generate_queries

COMPANY = "Example Co"
RIVALS = ("Demo Rival One", "Demo Rival Two")

# Invented names, long and odd enough that no real community has them.
SMALL_TEAMS = "reachdemo_smallteams"
FOUNDERS = "reachdemo_founders"
HELPDESK = "reachdemo_helpdesk"
FREELANCE = "reachdemo_freelance"
REMOTE = "reachdemo_remote"
TOOLS = "reachdemo_tools"


def site(text: str) -> dict[str, str]:
    return {"text": text, "origin": Origin.WEBSITE}


def suggested(text: str) -> dict[str, str]:
    return {"text": text, "origin": Origin.AI_SUGGESTION}


def typed(text: str) -> dict[str, str]:
    return {"text": text, "origin": Origin.USER}


PROFILE = ConfirmedProfile.model_validate(
    {
        "product": {
            "company_name": site(COMPANY),
            "product_name": site("Example Desk"),
            "description": site(
                "Demo data: this company and product are made up.\n"
                "Example Desk is a shared inbox where a small team answers customer email together."
            ),
            "category": site("Shared inbox software"),
            "value_proposition": site("Answer every customer once, without stepping on toes."),
            "core_features": [
                site("Assign an email to one person"),
                site("Private notes beside a conversation"),
                site("Saved replies"),
            ],
            "target_audience": [site("Support teams of 2 to 20 people")],
            "customer_problems": [
                site("Two people answer the same email"),
                suggested("Nobody knows who is handling a request"),
            ],
            "use_cases": [site("Sharing one support address across a team")],
            "differentiators": [typed("Works with the email address you already have")],
            "public_pricing": [site("$12 per person per month")],
        },
        "competitors": [suggested(name) for name in RIVALS],
        "keywords": [
            site("shared inbox"),
            suggested("customer support email tool"),
            typed("team email software"),
        ],
        "search_queries": [typed("how do small teams share a support inbox reddit")],
        "subreddits": [
            suggested(SMALL_TEAMS),
            suggested(FOUNDERS),
            suggested(HELPDESK),
            typed(FREELANCE),
            suggested(REMOTE),
            typed(TOOLS),
        ],
    }
)


def add(demo: Demo) -> None:
    confirm_profile(demo.session, PROFILE, version=0)
    generate_queries(demo.session)
