"""The scoring rules. See the package description for how unknown values are handled."""

import enum
from datetime import datetime, timedelta
from typing import Annotated, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

from reach_copilot.scoring.assessment import IntentLevel, IntentType, ThreadAssessment

# Raise this whenever a change here, or to INTENT_LEVELS, could change a stored result.
SCORING_RULES_VERSION = 1

# Below this the thread is not about anything the product does.
MIN_PRODUCT_RELEVANCE = 10

# Pass this as the position when a search was checked and the thread was not on page one.
BEYOND_FIRST_PAGE = 11

# Oldest age for each rating. Broad steps, because dates in search results are approximate.
RECENCY_STEPS = (
    (timedelta(days=1), 100),
    (timedelta(days=7), 75),
    (timedelta(days=30), 50),
    (timedelta(days=365), 25),
)
# Dates without a time zone can look up to a day ahead. Anything later is a misread date.
MAX_DATE_AHEAD = timedelta(days=1)


class Dimension(enum.StrEnum):
    BUYER_INTENT = "buyer_intent"
    PRODUCT_RELEVANCE = "product_relevance"
    PROBLEM_ALIGNMENT = "problem_alignment"
    SEARCH_VISIBILITY = "search_visibility"
    AUDIENCE_FIT = "audience_fit"
    RECENCY = "recency"


Weight = Annotated[int, Field(ge=0)]


class ScoringWeights(BaseModel):
    """How much each dimension counts for one organization.

    Whole numbers that need not add up to 100. A dimension left out keeps its default.
    """

    model_config = ConfigDict(strict=True, extra="forbid", frozen=True)

    buyer_intent: Weight = 30
    product_relevance: Weight = 25
    problem_alignment: Weight = 20
    search_visibility: Weight = 10
    audience_fit: Weight = 10
    recency: Weight = 5

    @model_validator(mode="after")
    def require_a_positive_weight(self) -> Self:
        if not any(self.for_dimension(dimension) for dimension in Dimension):
            raise ValueError("At least one weight must be above zero")
        return self

    def for_dimension(self, dimension: Dimension) -> int:
        weight: int = getattr(self, dimension.value)
        return weight


class DimensionScore(BaseModel):
    """One line of the breakdown. An unknown rating is None and contributes nothing."""

    model_config = ConfigDict(frozen=True)

    dimension: Dimension
    known: bool
    rating: int | None
    weight: int
    contribution: int


class OpportunityScore(BaseModel):
    """The contributions in the breakdown always add up to the total."""

    model_config = ConfigDict(frozen=True)

    total: int
    is_opportunity: bool
    intent_type: IntentType
    intent_level: IntentLevel
    reason: str
    breakdown: tuple[DimensionScore, ...]
    rules_version: int


def rate_search_visibility(google_position: int | None) -> int | None:
    """100 for first place, 10 less for each place after it, 0 beyond the first page."""
    if google_position is None:
        return None
    if google_position < 1:
        raise ValueError("Google positions start at 1")
    return max(0, 110 - 10 * google_position)


def rate_recency(posted_at: datetime | None, now: datetime) -> int | None:
    """Newer threads rate higher. None if the date is missing or impossibly far ahead."""
    if now.tzinfo is None or (posted_at is not None and posted_at.tzinfo is None):
        raise ValueError("Dates must include a time zone")
    if posted_at is None or posted_at - now > MAX_DATE_AHEAD:
        return None
    age = now - posted_at
    return next((rating for oldest, rating in RECENCY_STEPS if age <= oldest), 0)


def recency_changes_at(posted_at: datetime | None, now: datetime) -> datetime | None:
    """The last moment at which `rate_recency` still answers as it does now, if there is one."""
    if posted_at is None:
        return None
    if posted_at - now > MAX_DATE_AHEAD:
        return posted_at - MAX_DATE_AHEAD
    steps = (posted_at + oldest for oldest, _ in RECENCY_STEPS)
    return next((step for step in steps if step >= now), None)


def score_thread(
    assessment: ThreadAssessment,
    *,
    google_position: int | None,
    posted_at: datetime | None,
    now: datetime,
    weights: ScoringWeights | None = None,
) -> OpportunityScore:
    """Score one thread.

    `google_position` must come from an ordinary search. A place in results limited to the
    past day or week says nothing about ranking, so pass None for those.
    """
    weights = weights or ScoringWeights()
    ratings: dict[Dimension, int | None] = {
        Dimension.BUYER_INTENT: assessment.buyer_intent,
        Dimension.PRODUCT_RELEVANCE: assessment.product_relevance,
        Dimension.PROBLEM_ALIGNMENT: assessment.problem_alignment,
        Dimension.SEARCH_VISIBILITY: rate_search_visibility(google_position),
        Dimension.AUDIENCE_FIT: assessment.audience_fit,
        Dimension.RECENCY: rate_recency(posted_at, now),
    }
    is_opportunity = (
        assessment.intent_type is not IntentType.IRRELEVANT
        and assessment.product_relevance >= MIN_PRODUCT_RELEVANCE
    )
    contributions = _contributions(ratings, weights) if is_opportunity else {}
    return OpportunityScore(
        total=sum(contributions.values()),
        is_opportunity=is_opportunity,
        intent_type=assessment.intent_type,
        intent_level=assessment.intent_level,
        reason=assessment.reason,
        breakdown=tuple(
            DimensionScore(
                dimension=dimension,
                known=rating is not None,
                rating=rating,
                weight=weights.for_dimension(dimension),
                contribution=contributions.get(dimension, 0),
            )
            for dimension, rating in ratings.items()
        ),
        rules_version=SCORING_RULES_VERSION,
    )


def _contributions(
    ratings: dict[Dimension, int | None], weights: ScoringWeights
) -> dict[Dimension, int]:
    """Whole points per known dimension, adding up to the correctly rounded total.

    Whole-number arithmetic throughout, so no floating point error can creep in.
    """
    points = {
        dimension: rating * weights.for_dimension(dimension)
        for dimension, rating in ratings.items()
        if rating is not None
    }
    known_weight = sum(weights.for_dimension(dimension) for dimension in points)
    if known_weight == 0:
        return {}  # Everything this organization counts is unknown, so nothing is earned.

    total = (2 * sum(points.values()) + known_weight) // (2 * known_weight)  # half rounds up
    shares = {dimension: value // known_weight for dimension, value in points.items()}
    # Points lost by rounding down go to the dimensions that lost the most.
    by_loss = sorted(points, key=lambda dimension: points[dimension] % known_weight, reverse=True)
    for dimension in by_loss[: total - sum(shares.values())]:
        shares[dimension] += 1
    return shares
