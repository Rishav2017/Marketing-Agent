"""What each role may do. This table is the only place that decides it."""

import enum
from collections.abc import Iterable

from reach_copilot.models import Role


class Permission(enum.StrEnum):
    VIEW_ORGANIZATION = "view_organization"
    # Threads, drafts, policies, knowledge and published replies.
    VIEW_WORK = "view_work"
    VIEW_ANALYTICS = "view_analytics"
    EXPORT_ANALYTICS = "export_analytics"
    # Keywords, queries, competitors, subreddits, scans, buyer questions and adding threads.
    MANAGE_DISCOVERY = "manage_discovery"
    MANAGE_KNOWLEDGE = "manage_knowledge"
    PROPOSE_POLICIES = "propose_policies"
    APPROVE_POLICIES = "approve_policies"
    # Adding thread text, generating, editing and rejecting drafts.
    EDIT_DRAFTS = "edit_drafts"
    APPROVE_DRAFTS = "approve_drafts"
    PUBLISH_REPLIES = "publish_replies"
    MANAGE_SETTINGS = "manage_settings"
    MANAGE_TEAM = "manage_team"
    MANAGE_INTEGRATIONS = "manage_integrations"
    MANAGE_LIMITS = "manage_limits"
    MANAGE_BILLING = "manage_billing"
    # All of its data. Only owners.
    EXPORT_ORGANIZATION = "export_organization"
    DELETE_ORGANIZATION = "delete_organization"


_EVERYONE = {
    Permission.VIEW_ORGANIZATION,
    Permission.VIEW_ANALYTICS,
}
_WORKERS = _EVERYONE | {Permission.VIEW_WORK}

# A person can hold several roles and gets the permissions of all of them.
ROLE_PERMISSIONS: dict[Role, frozenset[Permission]] = {
    Role.OWNER: frozenset(Permission),
    Role.ADMIN: frozenset(
        _WORKERS
        | {
            Permission.EXPORT_ANALYTICS,
            Permission.APPROVE_POLICIES,
            Permission.MANAGE_SETTINGS,
            Permission.MANAGE_TEAM,
            Permission.MANAGE_INTEGRATIONS,
            Permission.MANAGE_LIMITS,
        }
    ),
    Role.RESEARCHER: frozenset(
        _WORKERS
        | {
            Permission.MANAGE_DISCOVERY,
            Permission.MANAGE_KNOWLEDGE,
            Permission.PROPOSE_POLICIES,
        }
    ),
    Role.REVIEWER: frozenset(_WORKERS | {Permission.EDIT_DRAFTS, Permission.APPROVE_DRAFTS}),
    Role.PUBLISHER: frozenset(_WORKERS | {Permission.PUBLISH_REPLIES}),
    Role.ANALYST: frozenset(_EVERYONE | {Permission.EXPORT_ANALYTICS}),
}


def permissions_for(roles: Iterable[Role]) -> frozenset[Permission]:
    return frozenset().union(*(ROLE_PERMISSIONS[role] for role in roles))
