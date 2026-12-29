"""Finding, proposing and confirming saved policies. The caller commits."""

import uuid
from collections.abc import Mapping
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from reach_copilot.audit.actions import Action, PolicyConfirmed, Target, TargetType
from reach_copilot.audit.record import record
from reach_copilot.errors import ApiError
from reach_copilot.organizations.access import Access
from reach_copilot.platforms.base import Platform
from reach_copilot.policies.confirm import confirm_policy, loosened_topics
from reach_copilot.policies.models import PolicyVersion, ProposalStatus, SavedProposal
from reach_copilot.policies.policy import ConfirmedPolicy, SubredditPolicy, Topic
from reach_copilot.policies.recommend import POLICY_RULES_VERSION, Recommendation
from reach_copilot.threads.models import Thread


def current_policy(session: Session, community: str) -> ConfirmedPolicy | None:
    """The policy in force for a community, as in `ThreadIdentity.community`.

    None means nothing may be drafted there; `reply_terms` accepts it as it is. A policy whose
    re-check is due stays in force.
    """
    version = current_version(session, community.lower())
    return version.to_confirmed() if version else None


def thread_policy(session: Session, thread: Thread) -> ConfirmedPolicy | None:
    """The policy in force where a thread is. None if there is none.

    The tables hold subreddits by name only, so they say nothing about a community of the same
    name on another platform.
    """
    if thread.platform != Platform.REDDIT or not thread.community:
        return None
    return current_policy(session, thread.community)


def current_version(session: Session, subreddit: str) -> PolicyVersion | None:
    return session.scalar(
        select(PolicyVersion)
        .where(PolicyVersion.subreddit == subreddit)
        .order_by(PolicyVersion.version.desc())
        .limit(1)
    )


def newest_proposal(session: Session, subreddit: str) -> SavedProposal | None:
    return session.scalar(
        select(SavedProposal)
        .where(SavedProposal.subreddit == subreddit)
        .order_by(SavedProposal.created_at.desc(), SavedProposal.id.desc())
        .limit(1)
    )


def find_proposal(session: Session, subreddit: str, proposal_id: uuid.UUID) -> SavedProposal:
    proposal = session.get(SavedProposal, proposal_id)
    if proposal is None or proposal.subreddit != subreddit:
        raise ApiError(404, "not_found", "This proposal was not found.")
    return proposal


def start_proposal(access: Access, subreddit: str, rules_text: str) -> SavedProposal:
    """Save pasted rules. Pasting the same rules while they are being read adds nothing."""
    newest = newest_proposal(access.session, subreddit)
    if newest and newest.status == ProposalStatus.PENDING and newest.rules_text == rules_text:
        return newest
    proposal = SavedProposal(
        subreddit=subreddit, rules_text=rules_text, proposed_by_user_id=access.user.id
    )
    access.session.add(proposal)
    access.session.flush()
    return proposal


def confirm_proposal(
    access: Access,
    proposal: SavedProposal,
    policy: SubredditPolicy,
    *,
    notes: Mapping[Topic, str],
    based_on_version: int,
) -> PolicyVersion:
    """Save the Admin's policy as the next version, or raise PolicyRefusedError.

    `based_on_version` is the current version the Admin was looking at, 0 if there was none.
    Confirming the same proposal again is how a re-check of unchanged rules is recorded.
    """
    session = access.session
    current = current_version(session, proposal.subreddit)
    if based_on_version != (current.version if current else 0):
        raise policy_changed()
    newest = newest_proposal(session, proposal.subreddit)
    if newest is None or newest.id != proposal.id:
        raise ApiError(
            409, "proposal_replaced", "Newer rules were pasted. Review the newest proposal."
        )
    if proposal.status == ProposalStatus.PENDING:
        raise ApiError(409, "proposal_not_ready", "The rules are still being read. Try again soon.")
    if proposal.rules_version != POLICY_RULES_VERSION:
        raise ApiError(
            409, "proposal_outdated", "Our checks have changed since. Paste the rules again."
        )

    recommendation = Recommendation.model_validate(proposal.recommendation)
    confirmed = confirm_policy(
        recommendation,
        policy,
        rules_text=proposal.rules_text,
        notes=notes,
        now=datetime.now(UTC),
    )
    saved = confirmed.model_dump(mode="json")
    version = PolicyVersion(
        id=uuid.uuid4(),
        subreddit=proposal.subreddit,
        version=based_on_version + 1,
        proposal_id=proposal.id,
        policy=saved["policy"],
        rules_text=confirmed.rules_text,
        notes=saved["notes"],
        last_reviewed_at=confirmed.last_reviewed_at,
        confirmed_by_user_id=access.user.id,
    )
    session.add(version)
    try:
        session.flush()
    except IntegrityError:
        # Someone else saved this version since we looked.
        raise policy_changed() from None
    record(
        access,
        Action.POLICY_CONFIRMED,
        Target(TargetType.SUBREDDIT_POLICY, version.id),
        PolicyConfirmed(
            subreddit=version.subreddit,
            version=version.version,
            outcome=policy.outcome.value,
            loosened=list(loosened_topics(recommendation.policy, policy)),
        ),
    )
    return version


def policy_changed() -> ApiError:
    return ApiError(
        409,
        "policy_changed",
        "Someone else confirmed this policy. Load the latest version and try again.",
    )
