"""What an AI is asked to judge about a thread, and how its answer is checked."""

import enum
import unicodedata
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

MAX_REASON_LENGTH = 300


class IntentType(enum.StrEnum):
    LOOKING_TO_BUY = "looking_to_buy"
    ASKING_FOR_RECOMMENDATIONS = "asking_for_recommendations"
    COMPARING_ALTERNATIVES = "comparing_alternatives"
    ASKING_HOW_TO_SOLVE_A_PROBLEM = "asking_how_to_solve_a_problem"
    COMPLAINING_ABOUT_CURRENT_SOLUTION = "complaining_about_current_solution"
    DISCUSSING_COMPETITORS = "discussing_competitors"
    GENERAL_DISCUSSION = "general_discussion"
    IRRELEVANT = "irrelevant"


class IntentLevel(enum.StrEnum):
    HIGH = "high"
    MEDIUM = "medium"
    LOW = "low"


# High: choosing a product now. Medium: has a need or knows the market, but is not choosing
# yet. Low: no sign of a purchase.
INTENT_LEVELS = {
    IntentType.LOOKING_TO_BUY: IntentLevel.HIGH,
    IntentType.ASKING_FOR_RECOMMENDATIONS: IntentLevel.HIGH,
    IntentType.COMPARING_ALTERNATIVES: IntentLevel.HIGH,
    IntentType.ASKING_HOW_TO_SOLVE_A_PROBLEM: IntentLevel.MEDIUM,
    IntentType.COMPLAINING_ABOUT_CURRENT_SOLUTION: IntentLevel.MEDIUM,
    IntentType.DISCUSSING_COMPETITORS: IntentLevel.MEDIUM,
    IntentType.GENERAL_DISCUSSION: IntentLevel.LOW,
    IntentType.IRRELEVANT: IntentLevel.LOW,
}

Rating = Annotated[int, Field(ge=0, le=100)]


class ThreadAssessment(BaseModel):
    """The AI's answer. Untrusted: anything not exactly in this shape is refused."""

    model_config = ConfigDict(strict=True, extra="forbid", frozen=True)

    # Not strict, so the plain text value is accepted from a dict as well as from JSON.
    intent_type: Annotated[IntentType, Field(strict=False)]
    buyer_intent: Rating
    product_relevance: Rating
    problem_alignment: Rating
    audience_fit: Rating
    reason: Annotated[
        str,
        StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_REASON_LENGTH),
        Field(description="One sentence explaining the ratings."),
    ]

    @field_validator("reason")
    @classmethod
    def require_one_line(cls, reason: str) -> str:
        # Sentences cannot be counted reliably ("e.g. Node.js"), so only the shape is checked.
        if any(unicodedata.category(character) in ("Cc", "Zl", "Zp") for character in reason):
            raise ValueError("The reason must be one line without control characters")
        return reason

    @property
    def intent_level(self) -> IntentLevel:
        return INTENT_LEVELS[self.intent_type]
