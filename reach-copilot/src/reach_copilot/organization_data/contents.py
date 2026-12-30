"""What an export holds.

Every table with an organization's data is listed here, either in EXPORTED or in LEFT_OUT with
the reason. A test fails for a table in neither. The columns come from the tables themselves,
so a new column of an exported table is exported too, unless one of these holds:

- `is_internal` below recognizes it: secrets, vectors, file contents, the organization's own ID.
- The table's entry names it in `without`.
"""

import re
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import Column, LargeBinary
from sqlalchemy.dialects.postgresql import JSONB, TSVECTOR

from reach_copilot.all_models import Base
from reach_copilot.knowledge.vectors import HalfVector
from reach_copilot.models import Organization
from reach_copilot.tenancy import OrganizationOwned

SECRET_NAME = re.compile(
    r"(^|_)(hash|token|secret|password|cipher|encrypted|api_key|private_key)(_|$)"
)


@dataclass(frozen=True)
class Exported:
    # Shown in the README.
    about: str
    # Internal columns, and those that a note in `about` explains.
    without: frozenset[str] = field(default_factory=frozenset)


def exported(about: str, *without: str) -> Exported:
    return Exported(about, frozenset(without))


# In the order of the README.
EXPORTED: dict[str, Exported] = {
    "organizations": exported("Your organization's name and settings."),
    "organization_members": exported(
        "Who is in your organization, with their email address and roles. Other files name"
        " people by the user_id in this one."
    ),
    "invitations": exported("Invitations to join, without the private link."),
    "posters": exported("Posting identities."),
    "products": exported("The confirmed facts about your product."),
    "profile_suggestions": exported("What we last read on your website, before you confirmed it."),
    "competitors": exported("Your competitors.", "key"),
    "keywords": exported("Your keywords.", "key"),
    "search_queries": exported("Your search queries.", "key"),
    "removed_search_queries": exported("Search queries you removed."),
    "subreddits": exported("Your subreddits.", "key"),
    "discovery_settings": exported("Whether scheduled scans are paused."),
    "discovered_threads": exported(
        "The threads found or added.", "scoring_failures", "scoring_claimed_until"
    ),
    "thread_findings": exported("Which search found which thread.", "query_key"),
    "thread_position_checks": exported("Google positions over time."),
    "thread_content": exported("Thread texts that someone pasted and that are still kept."),
    "thread_scores": exported("The score of each thread, with its reasons.", "announced"),
    "scoring_weights": exported("Your own scoring weights."),
    "policy_proposals": exported("Subreddit rules you entered, and what was recommended."),
    "subreddit_policies": exported("Every confirmed version of the subreddit rules."),
    "knowledge_sources": exported(
        "Your knowledge base. The files and texts themselves are in the folder uploaded_files,"
        " under the id in this file.",
        "content_key",
    ),
    "ai_visibility_questions": exported("The questions asked to AI engines.", "key"),
    "ai_visibility_runs": exported("The weekly AI visibility checks."),
    "ai_visibility_results": exported(
        "What was measured in each AI answer. The answers' own texts are left out, because the"
        " AI companies limit copying them.",
        "answer",
        "citation_marks",
        "question_key",
    ),
    "ai_visibility_citations": exported("The sources that AI answers named."),
    "reply_projects": exported("The threads you prepared replies for."),
    "thread_research": exported("What we found out about a thread before drafting."),
    "reply_passages": exported("The parts of your knowledge base given to the AI for a reply."),
    "reply_drafts": exported("The drafts of each reply."),
    "reply_revisions": exported("Every version of each draft."),
    "reply_verifications": exported("The checks of each version."),
    "reply_approvals": exported("Who submitted, approved or sent back which version."),
    "agent_tasks": exported("Work you gave to agents.", "key"),
    "agent_drafts": exported("What agents wrote, with its sources and who decided on it."),
    "published_replies": exported("The replies you published, and where they are."),
    "published_reply_checks": exported("What people saw each time they looked at one."),
    "reply_limits": exported("Your daily limit of replies that name your product."),
    "reply_results": exported("Visits and leads, and what each number rests on."),
    "research_tools": exported("The research tools you connected, without their keys.", "position"),
    "subreddit_apps": exported("The settings of the app for your own subreddit."),
    "subreddit_faqs": exported("The approved answers for that app.", "key"),
    "usage_records": exported("What was used and what it cost us, where we know it."),
    "audit_logs": exported("The activity log: who changed what, and when.", "number"),
}

# The reasons are shown in the README too.
LEFT_OUT: dict[str, str] = {
    "knowledge_versions": "Our notes on reading your knowledge sources.",
    "knowledge_chunks": "Copies of your knowledge sources, cut up for searching.",
    "ranking_searches": "Our notes on when each search last ran.",
    "fresh_checks": "Our notes on when each search last ran.",
    "job_runs": "The progress of background work.",
    "notifications": "Messages to single members about things that are in the other files.",
    "notification_preferences": "Each member's own choice of emails.",
    "usage_active_days": "On which days each member was active, to count active members.",
    "usage_holds": "Amounts reserved while work is running.",
    "data_exports": "Exports like this one.",
    "data_export_pieces": "Exports like this one.",
}


def tenant_models() -> dict[str, Any]:
    """Every table with an organization's data, and the organization itself."""
    models: list[Any] = [
        Organization,
        *(m.class_ for m in Base.registry.mappers if issubclass(m.class_, OrganizationOwned)),
    ]
    return {model.__tablename__: model for model in models}


def is_internal(column: Column[Any]) -> bool:
    return (
        column.name == "organization_id"
        or column.computed is not None
        or isinstance(column.type, (LargeBinary, HalfVector, TSVECTOR))
        or SECRET_NAME.search(column.name) is not None
    )


def exported_columns(model: Any) -> list[Column[Any]]:
    without = EXPORTED[model.__tablename__].without
    return [
        column
        for column in model.__table__.columns
        if not is_internal(column) and column.name not in without
    ]


def is_nested(columns: list[Column[Any]]) -> bool:
    """Lists and records inside a cell are unreadable in a spreadsheet, so these become JSON."""
    return any(isinstance(column.type, JSONB) for column in columns)
