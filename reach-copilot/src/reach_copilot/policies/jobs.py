"""The background job that turns pasted rules into a recommendation."""

import uuid

import structlog
from sqlalchemy.orm import Session

from reach_copilot.jobs.job import organization_job
from reach_copilot.monitoring import report_error
from reach_copilot.notifications.outages import tell_if_down
from reach_copilot.policies.ai import POLICY_PROMPT_VERSION, ask_for_proposal
from reach_copilot.policies.models import ProposalStatus, SavedProposal
from reach_copilot.policies.recommend import recommend_policy
from reach_copilot.providers.build import build_llm
from reach_copilot.providers.calls import ProviderError
from reach_copilot.providers.services import Service
from reach_copilot.settings import Settings
from reach_copilot.usage.metered import metered_llm

log = structlog.get_logger(__name__)


@organization_job()
def propose_policy(session: Session, proposal_id: str) -> None:
    proposal = session.get(SavedProposal, uuid.UUID(proposal_id))
    if proposal is None or proposal.status != ProposalStatus.PENDING:
        return
    rules_text = proposal.rules_text
    session.commit()  # Hold no database connection while waiting for the AI.

    answer = None
    status = ProposalStatus.READY
    if rules_text.strip():  # Some subreddits have no rules. Then there is nothing to ask.
        try:
            answer = ask_for_proposal(metered_llm(session, build_llm(Settings())), rules_text)
        except Exception as error:
            # Whatever went wrong, an Admin must still be able to write the policy by hand.
            log.exception("policy_proposal_failed", proposal_id=proposal_id)
            report_error(error, job="propose_policy")
            if isinstance(error, ProviderError):
                tell_if_down(session, Service.AI, error)
            status = ProposalStatus.FAILED

    recommendation = recommend_policy(answer.output if answer else None, rules_text)
    session.refresh(proposal, with_for_update=True)
    if proposal.status != ProposalStatus.PENDING:
        return  # Another attempt finished first.
    proposal.status = status
    proposal.recommendation = recommendation.model_dump(mode="json")
    proposal.rules_version = recommendation.rules_version
    if answer:
        proposal.model = answer.model
        proposal.prompt_version = POLICY_PROMPT_VERSION
