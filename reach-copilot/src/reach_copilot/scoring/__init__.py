"""Turns an assessment of a thread into an opportunity score.

`assessment.py` and `rules.py` are pure rules. `ai.py` asks the AI, `service.py` saves scores
and keeps totals right, and `jobs.py` has what scans and other jobs call.

An AI judges the thread's text (`ThreadAssessment`). Google position and age are facts, so
code rates those. The total is the weighted average of the ratings, from 0 to 100.

Unknown position or age: the dimension is left out and the known ones share its weight, so
the thread is neither punished nor rewarded for what we do not know. The breakdown shows it
as unknown with no contribution.

Irrelevant threads: the total is 0 and `is_opportunity` is false when the AI calls a thread
irrelevant or rates product relevance below `MIN_PRODUCT_RELEVANCE`, whatever the weights.
Lists of opportunities must filter on `is_opportunity`.
"""

from reach_copilot.scoring.assessment import (
    INTENT_LEVELS,
    MAX_REASON_LENGTH,
    IntentLevel,
    IntentType,
    ThreadAssessment,
)
from reach_copilot.scoring.rules import (
    BEYOND_FIRST_PAGE,
    MIN_PRODUCT_RELEVANCE,
    SCORING_RULES_VERSION,
    Dimension,
    DimensionScore,
    OpportunityScore,
    ScoringWeights,
    rate_recency,
    rate_search_visibility,
    recency_changes_at,
    score_thread,
)

__all__ = [
    "BEYOND_FIRST_PAGE",
    "INTENT_LEVELS",
    "MAX_REASON_LENGTH",
    "MIN_PRODUCT_RELEVANCE",
    "SCORING_RULES_VERSION",
    "Dimension",
    "DimensionScore",
    "IntentLevel",
    "IntentType",
    "OpportunityScore",
    "ScoringWeights",
    "ThreadAssessment",
    "rate_recency",
    "rate_search_visibility",
    "recency_changes_at",
    "score_thread",
]
