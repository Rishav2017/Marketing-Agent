"""Subreddit policies: reading rules safely, confirming them, applying them.

What this package exports is pure rules. Tables, the AI step and endpoints are in `models.py`,
`ai.py`, `jobs.py`, `service.py` and `router.py`. Drafting gets a community's policy from
`current_policy` in `service.py`.

An AI reads the pasted rules (`PolicyProposal`), code turns that into a safe suggestion
(`recommend_policy`), an Admin confirms it (`confirm_policy`), and `reply_terms` says what the
confirmed policy means for a reply. Without a `ConfirmedPolicy` nothing may be drafted.

Unclear never means permission. A quote must really be in the rules. If any quote for a
conclusion is not, the conclusion is unclear. The recommendation then becomes:

| The proposal or the rules | Recommendation |
|---|---|
| Outcome unclear, or help only without a real quote | Help only and review |
| Mention or promotional thread without a real quote about promotion | Help only and review |
| Mention without a condition, or with one that is not in the rules | Help only and review |
| Mention while the rules elsewhere ban promotion, or are very strict | Help only and review |
| Mention while the rules speak of a special thread it did not explain | Help only and review |
| Mention, and a real promotional thread | Promotional thread required |
| Promotional thread required, but no real thread | Help only and review |
| Mention or promotional thread where disclosure is forbidden | Help only and review |
| Any "help only and review" above where strictness is very high | Skip and review |
| Skip without a real quote | Skip and review |
| AI-written content unclear, unproven or contradicted | Unclear and review: no draft |
| Links unclear, unproven or contradicted | Unclear and review: no links |
| Disclosure unclear, unproven, or missed by the AI | Unclear and review: always disclose |
| Minimum unproven, not the number in the quote, or missed by the AI | Unclear and review |
| Strictness without a real quote | At least high, and review |
| Rules that are blank or give orders to an AI | Nothing the AI permits is accepted |
"""

from reach_copilot.policies.confirm import PolicyRefusedError, confirm_policy, loosened_topics
from reach_copilot.policies.meaning import (
    DEFAULT_RECHECK_PERIOD,
    AccountCheck,
    MinimumCheck,
    PublisherAccount,
    ReplyMode,
    ReplyTerms,
    check_account,
    recheck_due,
    reply_terms,
)
from reach_copilot.policies.policy import (
    AiContent,
    Conclusion,
    ConfirmedPolicy,
    DisclosureRule,
    LinkRule,
    Minimum,
    MinimumStatus,
    Outcome,
    PolicyProposal,
    ProposedOutcome,
    Statement,
    Strictness,
    SubredditPolicy,
    Topic,
)
from reach_copilot.policies.recommend import (
    POLICY_RULES_VERSION,
    Reason,
    Recommendation,
    recommend_policy,
)
from reach_copilot.policies.rules_text import MAX_RULES_LENGTH

__all__ = [
    "DEFAULT_RECHECK_PERIOD",
    "MAX_RULES_LENGTH",
    "POLICY_RULES_VERSION",
    "AccountCheck",
    "AiContent",
    "Conclusion",
    "ConfirmedPolicy",
    "DisclosureRule",
    "LinkRule",
    "Minimum",
    "MinimumCheck",
    "MinimumStatus",
    "Outcome",
    "PolicyProposal",
    "PolicyRefusedError",
    "ProposedOutcome",
    "PublisherAccount",
    "Reason",
    "Recommendation",
    "ReplyMode",
    "ReplyTerms",
    "Statement",
    "Strictness",
    "SubredditPolicy",
    "Topic",
    "check_account",
    "confirm_policy",
    "loosened_topics",
    "recheck_due",
    "recommend_policy",
    "reply_terms",
]
