"""What can be recorded, and the details each action must give.

To add an action: add it to Action, write its details model, and list both in DETAILS.
Saved entries can never be corrected, so do not rename actions or put secrets in details.
"""

import enum
import uuid
from datetime import date
from typing import Literal, NamedTuple

from pydantic import BaseModel, ConfigDict

from reach_copilot.models import Role
from reach_copilot.policies.policy import Outcome, Topic
from reach_copilot.results.models import Evidence, Metric
from reach_copilot.scoring.rules import ScoringWeights


class Action(enum.StrEnum):
    ORGANIZATION_CREATED = "organization_created"
    ORGANIZATION_RENAMED = "organization_renamed"
    MEMBER_INVITED = "member_invited"
    INVITATION_ACCEPTED = "invitation_accepted"
    INVITATION_REVOKED = "invitation_revoked"
    MEMBER_ROLES_CHANGED = "member_roles_changed"
    MEMBER_REMOVED = "member_removed"
    MEMBER_LEFT = "member_left"
    POSTER_ADDED = "poster_added"
    POSTER_CHANGED = "poster_changed"
    POSTER_DEACTIVATED = "poster_deactivated"
    POSTER_ACTIVATED = "poster_activated"
    POLICY_CONFIRMED = "policy_confirmed"
    SCORING_WEIGHTS_CHANGED = "scoring_weights_changed"
    PLAN_CHANGED = "plan_changed"
    KNOWLEDGE_SOURCE_ADDED = "knowledge_source_added"
    KNOWLEDGE_SOURCE_REMOVED = "knowledge_source_removed"
    SUBREDDIT_APP_CHANGED = "subreddit_app_changed"
    SUBREDDIT_FAQ_APPROVED = "subreddit_faq_approved"
    SUBREDDIT_FAQ_REMOVED = "subreddit_faq_removed"
    SUBREDDIT_ANSWERS_EXPORTED = "subreddit_answers_exported"
    REPLY_SUBMITTED = "reply_submitted"
    REPLY_APPROVED = "reply_approved"
    REPLY_SENT_BACK = "reply_sent_back"
    REPLY_REQUEST_ENDED = "reply_request_ended"
    REPLY_OPENED = "reply_opened"
    REPLY_PUBLISHED = "reply_published"
    REPLY_LIMIT_CHANGED = "reply_limit_changed"
    STYLE_EXAMPLE_SWITCHED = "style_example_switched"
    RESULT_ADDED = "result_added"
    RESULT_CORRECTED = "result_corrected"
    RESULT_REMOVED = "result_removed"
    RESULTS_IMPORTED = "results_imported"
    THREAD_ASSIGNED = "thread_assigned"
    DISCOVERY_PAUSED = "discovery_paused"
    DISCOVERY_RESUMED = "discovery_resumed"
    SCAN_STARTED = "scan_started"
    DISCOVERY_LIST_CHANGED = "discovery_list_changed"
    DATA_EXPORT_STARTED = "data_export_started"
    DATA_EXPORT_DOWNLOADED = "data_export_downloaded"
    AGENT_TASK_STARTED = "agent_task_started"
    AGENT_DRAFT_APPROVED = "agent_draft_approved"
    AGENT_DRAFT_REJECTED = "agent_draft_rejected"
    AGENT_DRAFT_OPENED = "agent_draft_opened"
    RESEARCH_TOOL_ADDED = "research_tool_added"
    RESEARCH_TOOL_SIGNED_IN = "research_tool_signed_in"
    RESEARCH_TOOL_PUT_FIRST = "research_tool_put_first"
    RESEARCH_TOOL_REMOVED = "research_tool_removed"


class TargetType(enum.StrEnum):
    ORGANIZATION = "organization"
    INVITATION = "invitation"
    # A member is identified by their user id, because the membership row is deleted.
    USER = "user"
    POSTER = "poster"
    SUBREDDIT_POLICY = "subreddit_policy"
    KNOWLEDGE_SOURCE = "knowledge_source"
    SUBREDDIT_APP = "subreddit_app"
    SUBREDDIT_FAQ = "subreddit_faq"
    THREAD = "thread"
    REPLY_APPROVAL = "reply_approval"
    PUBLISHED_REPLY = "published_reply"
    REPLY_RESULT = "reply_result"
    AGENT_TASK = "agent_task"
    AGENT_DRAFT = "agent_draft"
    RESEARCH_TOOL = "research_tool"


class Target(NamedTuple):
    type: TargetType
    id: uuid.UUID


class Details(BaseModel):
    model_config = ConfigDict(extra="forbid")


class OrganizationCreated(Details):
    name: str


class OrganizationRenamed(Details):
    old_name: str
    new_name: str


class MemberInvited(Details):
    email: str
    roles: list[Role]


class InvitationAccepted(Details):
    roles: list[Role]


class InvitationRevoked(Details):
    email: str
    roles: list[Role]


class MemberRolesChanged(Details):
    email: str
    old_roles: list[Role]
    new_roles: list[Role]


class MemberRemoved(Details):
    email: str
    roles: list[Role]


class MemberLeft(Details):
    roles: list[Role]


class PosterDetails(Details):
    """Whose posting identity it is. Usernames and other personal details stay out."""

    user_id: uuid.UUID | None


class PosterChanged(PosterDetails):
    # The names of the changed fields, not their values.
    fields: list[str]


class PolicyConfirmed(Details):
    subreddit: str
    version: int
    outcome: Outcome
    # The parts that allow more than was recommended. The reasons are in the policy version.
    loosened: list[Topic]


class ScoringWeightsChanged(Details):
    old: ScoringWeights
    new: ScoringWeights


class PlanChanged(Details):
    old_plan: str
    new_plan: str


class KnowledgeSourceChanged(Details):
    """No name, because removing a source must remove everything of it."""

    kind: str


class SubredditAppChanged(Details):
    enabled: bool
    subreddit: str | None


class ResearchToolChanged(Details):
    name: str
    # Not the whole address, in case someone put a key in it.
    host: str


class SubredditFaqChanged(Details):
    version: int


class SubredditAnswersExported(Details):
    subreddit: str
    # The version of each question, by its id.
    faqs: dict[str, int]


class ReplyStep(Details):
    """The text is not here: it may repeat the thread. `reply_approvals` keeps the approved copy,
    which cannot be changed either."""

    thread_id: uuid.UUID
    draft_id: uuid.UUID
    revision: int


class ReplyDecided(ReplyStep):
    """Approved, opened or published. The fingerprint is of the exact text."""

    poster_id: uuid.UUID
    fingerprint: str
    verification: str


class ReplyEnded(ReplyStep):
    was: str
    reason: str


class ReplyLimitChanged(Details):
    old: int
    new: int


class StyleExampleSwitched(Details):
    """Whether the AI may learn style from this published reply."""

    on: bool


class ResultRecorded(Details):
    """Visits or leads of one day. Empty `published_reply_id`: not credited to a reply."""

    metric: Metric
    published_reply_id: uuid.UUID | None
    happened_on: date
    amount: int
    evidence: Evidence


class ResultCorrected(Details):
    old: ResultRecorded
    new: ResultRecorded


class ResultsImported(Details):
    lines: int
    visits: int
    leads: int


class ThreadAssigned(Details):
    """Who takes care of the thread now, or null for nobody."""

    user_id: uuid.UUID | None


class DiscoverySwitched(Details):
    """Pausing or resuming. The action says it all."""


class ScanStarted(Details):
    """By hand. Scheduled scans are not recorded."""

    kind: Literal["ranking", "fresh"]


class DiscoveryListChanged(Details):
    """No texts, because these entries stay when a person takes a text off the list."""

    list: Literal["competitors", "keywords", "search-queries", "subreddits"]
    change: Literal["added", "edited", "switched_on", "switched_off", "removed"]
    count: int


class AgentTaskStarted(Details):
    agent: str


class AgentDraftStep(Details):
    """The text is not here. `agent_drafts` keeps it."""

    agent: str


class DataExportDetails(Details):
    """Nothing more to say. An export always holds everything."""


DETAILS: dict[Action, type[Details]] = {
    Action.AGENT_TASK_STARTED: AgentTaskStarted,
    Action.AGENT_DRAFT_APPROVED: AgentDraftStep,
    Action.AGENT_DRAFT_REJECTED: AgentDraftStep,
    Action.AGENT_DRAFT_OPENED: AgentDraftStep,
    Action.ORGANIZATION_CREATED: OrganizationCreated,
    Action.ORGANIZATION_RENAMED: OrganizationRenamed,
    Action.MEMBER_INVITED: MemberInvited,
    Action.INVITATION_ACCEPTED: InvitationAccepted,
    Action.INVITATION_REVOKED: InvitationRevoked,
    Action.MEMBER_ROLES_CHANGED: MemberRolesChanged,
    Action.MEMBER_REMOVED: MemberRemoved,
    Action.MEMBER_LEFT: MemberLeft,
    Action.POSTER_ADDED: PosterDetails,
    Action.POSTER_CHANGED: PosterChanged,
    Action.POSTER_DEACTIVATED: PosterDetails,
    Action.POSTER_ACTIVATED: PosterDetails,
    Action.POLICY_CONFIRMED: PolicyConfirmed,
    Action.SCORING_WEIGHTS_CHANGED: ScoringWeightsChanged,
    Action.PLAN_CHANGED: PlanChanged,
    Action.KNOWLEDGE_SOURCE_ADDED: KnowledgeSourceChanged,
    Action.KNOWLEDGE_SOURCE_REMOVED: KnowledgeSourceChanged,
    Action.SUBREDDIT_APP_CHANGED: SubredditAppChanged,
    Action.RESEARCH_TOOL_ADDED: ResearchToolChanged,
    Action.RESEARCH_TOOL_SIGNED_IN: ResearchToolChanged,
    Action.RESEARCH_TOOL_PUT_FIRST: ResearchToolChanged,
    Action.RESEARCH_TOOL_REMOVED: ResearchToolChanged,
    Action.SUBREDDIT_FAQ_APPROVED: SubredditFaqChanged,
    Action.SUBREDDIT_FAQ_REMOVED: SubredditFaqChanged,
    Action.SUBREDDIT_ANSWERS_EXPORTED: SubredditAnswersExported,
    Action.REPLY_SUBMITTED: ReplyStep,
    Action.REPLY_APPROVED: ReplyDecided,
    Action.REPLY_SENT_BACK: ReplyStep,
    Action.REPLY_REQUEST_ENDED: ReplyEnded,
    Action.REPLY_OPENED: ReplyDecided,
    Action.REPLY_PUBLISHED: ReplyDecided,
    Action.REPLY_LIMIT_CHANGED: ReplyLimitChanged,
    Action.STYLE_EXAMPLE_SWITCHED: StyleExampleSwitched,
    Action.RESULT_ADDED: ResultRecorded,
    Action.RESULT_CORRECTED: ResultCorrected,
    Action.RESULT_REMOVED: ResultRecorded,
    Action.RESULTS_IMPORTED: ResultsImported,
    Action.THREAD_ASSIGNED: ThreadAssigned,
    Action.DISCOVERY_PAUSED: DiscoverySwitched,
    Action.DISCOVERY_RESUMED: DiscoverySwitched,
    Action.SCAN_STARTED: ScanStarted,
    Action.DISCOVERY_LIST_CHANGED: DiscoveryListChanged,
    Action.DATA_EXPORT_STARTED: DataExportDetails,
    Action.DATA_EXPORT_DOWNLOADED: DataExportDetails,
}
