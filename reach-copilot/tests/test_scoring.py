import json
import random
from datetime import UTC, datetime, timedelta
from fractions import Fraction

import pytest
from pydantic import ValidationError

from reach_copilot.scoring import (
    BEYOND_FIRST_PAGE,
    INTENT_LEVELS,
    MAX_REASON_LENGTH,
    MIN_PRODUCT_RELEVANCE,
    SCORING_RULES_VERSION,
    Dimension,
    IntentType,
    OpportunityScore,
    ScoringWeights,
    ThreadAssessment,
    rate_recency,
    rate_search_visibility,
    score_thread,
)

NOW = datetime(2026, 1, 31, 12, tzinfo=UTC)
ANSWER = {
    "intent_type": "looking_to_buy",
    "buyer_intent": 90,
    "product_relevance": 80,
    "problem_alignment": 70,
    "audience_fit": 60,
    "reason": "The writer wants to buy a tool like this.",
}
AI_RATINGS = ("buyer_intent", "product_relevance", "problem_alignment", "audience_fit")


def assess(**changes):
    return ThreadAssessment.model_validate(ANSWER | changes)


def score(assessment=None, position=1, age=timedelta(0), weights=None):
    return score_thread(
        assessment or assess(),
        google_position=position,
        posted_at=None if age is None else NOW - age,
        now=NOW,
        weights=weights,
    )


def lines(result):
    return {line.dimension: line for line in result.breakdown}


# The AI's answer


def test_valid_answer_is_accepted_from_json_and_from_a_dict():
    assert ThreadAssessment.model_validate_json(json.dumps(ANSWER)) == assess()


@pytest.mark.parametrize("field", ANSWER)
def test_missing_values_are_refused(field):
    with pytest.raises(ValidationError):
        ThreadAssessment.model_validate({k: v for k, v in ANSWER.items() if k != field})


@pytest.mark.parametrize("field", AI_RATINGS)
@pytest.mark.parametrize("value", [-1, 101, "50", 50.0, 50.5, True, None])
def test_bad_ratings_are_refused(field, value):
    with pytest.raises(ValidationError):
        assess(**{field: value})
    with pytest.raises(ValidationError):
        ThreadAssessment.model_validate_json(json.dumps(ANSWER | {field: value}))


@pytest.mark.parametrize(
    "changes",
    [
        {"recency": 100},
        {"total": 100},
        {"intent_type": "very_keen"},
        {"intent_type": "Looking to buy"},
        {"intent_type": 1},
        {"intent_type": None},
        {"reason": ""},
        {"reason": "  \n "},
        {"reason": "x" * (MAX_REASON_LENGTH + 1)},
        {"reason": "First line.\nSecond line."},
        {"reason": "Hidden \x00 character."},
        {"reason": 5},
    ],
)
def test_other_bad_answers_are_refused(changes):
    with pytest.raises(ValidationError):
        assess(**changes)


def test_limits_are_included():
    assessment = assess(buyer_intent=0, audience_fit=100, reason="x" * MAX_REASON_LENGTH)
    assert (assessment.buyer_intent, assessment.audience_fit) == (0, 100)


def test_every_intent_type_has_a_level():
    assert set(INTENT_LEVELS) == set(IntentType)
    assert assess(intent_type="comparing_alternatives").intent_level == "high"
    assert assess(intent_type="asking_how_to_solve_a_problem").intent_level == "medium"
    assert assess(intent_type="general_discussion").intent_level == "low"


# Ratings worked out in code


@pytest.mark.parametrize(
    ("position", "rating"),
    [(None, None), (1, 100), (2, 90), (10, 10), (BEYOND_FIRST_PAGE, 0), (500, 0)],
)
def test_search_visibility(position, rating):
    assert rate_search_visibility(position) == rating


@pytest.mark.parametrize("position", [0, -1])
def test_impossible_positions_are_refused(position):
    with pytest.raises(ValueError):
        rate_search_visibility(position)


SECOND = timedelta(seconds=1)


@pytest.mark.parametrize(
    ("age", "rating"),
    [
        (timedelta(0), 100),
        (timedelta(days=1), 100),
        (timedelta(days=1) + SECOND, 75),
        (timedelta(days=7), 75),
        (timedelta(days=7) + SECOND, 50),
        (timedelta(days=30), 50),
        (timedelta(days=30) + SECOND, 25),
        (timedelta(days=365), 25),
        (timedelta(days=365) + SECOND, 0),
        (timedelta(days=-1), 100),
        (timedelta(days=-1) - SECOND, None),
    ],
)
def test_recency(age, rating):
    assert rate_recency(NOW - age, NOW) == rating


def test_missing_date_is_unknown_and_time_zones_are_required():
    assert rate_recency(None, NOW) is None
    naive = NOW.replace(tzinfo=None)
    for posted_at, now in [(naive, NOW), (NOW, naive), (naive, naive), (None, naive)]:
        with pytest.raises(ValueError):
            rate_recency(posted_at, now)


# Weights


def test_default_weights_match_the_specification():
    assert ScoringWeights().model_dump() == {
        "buyer_intent": 30,
        "product_relevance": 25,
        "problem_alignment": 20,
        "search_visibility": 10,
        "audience_fit": 10,
        "recency": 5,
    }
    assert set(ScoringWeights.model_fields) == set(Dimension)


@pytest.mark.parametrize(
    "weights",
    [
        {"karma": 10},
        {"recency": -1},
        {"recency": 1.5},
        {"recency": "5"},
        {"recency": True},
        {"recency": None},
        dict.fromkeys(Dimension, 0),
    ],
)
def test_bad_weights_are_refused(weights):
    with pytest.raises(ValidationError):
        ScoringWeights.model_validate({str(name): value for name, value in weights.items()})


# The score


def test_default_score_and_breakdown():
    result = score(position=3, age=timedelta(days=3))

    # 27 + 20 + 14 + 8 + 6 + 3.75 = 78.75
    assert result.total == 79
    assert [line.contribution for line in result.breakdown] == [27, 20, 14, 8, 6, 4]
    assert [line.rating for line in result.breakdown] == [90, 80, 70, 80, 60, 75]
    assert [line.weight for line in result.breakdown] == [30, 25, 20, 10, 10, 5]
    assert all(line.known for line in result.breakdown)
    assert result.is_opportunity
    assert (result.intent_type, result.intent_level) == ("looking_to_buy", "high")
    assert result.reason == ANSWER["reason"]
    assert result.rules_version == SCORING_RULES_VERSION
    assert OpportunityScore.model_validate_json(result.model_dump_json()) == result


def test_half_a_point_rounds_up():
    weights = ScoringWeights.model_validate(
        dict.fromkeys(map(str, Dimension), 0) | {"buyer_intent": 1, "product_relevance": 1}
    )
    result = score(assess(buyer_intent=50, product_relevance=51), weights=weights)

    assert result.total == 51
    assert lines(result)[Dimension.BUYER_INTENT].contribution == 25
    assert lines(result)[Dimension.PRODUCT_RELEVANCE].contribution == 26


def test_unknown_values_are_shown_and_left_out_of_the_average():
    result = score(position=None, age=None)

    # (27 + 20 + 14 + 6) out of the 85 known weight
    assert result.total == 79
    for dimension in (Dimension.SEARCH_VISIBILITY, Dimension.RECENCY):
        line = lines(result)[dimension]
        assert (line.known, line.rating, line.contribution) == (False, None, 0)
        assert line.weight > 0


def test_unknown_values_do_not_limit_the_score():
    perfect = assess(**dict.fromkeys(AI_RATINGS, 100))
    assert score(perfect, position=None, age=None).total == 100
    assert score(perfect, position=BEYOND_FIRST_PAGE, age=timedelta(days=999)).total == 85


def test_score_is_zero_when_everything_that_counts_is_unknown():
    only_position = ScoringWeights.model_validate(
        dict.fromkeys(map(str, Dimension), 0) | {"search_visibility": 10}
    )
    result = score(position=None, weights=only_position)

    assert result.total == 0
    assert not lines(result)[Dimension.SEARCH_VISIBILITY].known


@pytest.mark.parametrize(
    "changes",
    [{"intent_type": "irrelevant"}, {"product_relevance": MIN_PRODUCT_RELEVANCE - 1}],
)
def test_irrelevant_threads_are_never_opportunities(changes):
    assessment = assess(**(dict.fromkeys(AI_RATINGS, 100) | changes))
    result = score(assessment, weights=ScoringWeights(product_relevance=0))

    assert result.total == 0
    assert not result.is_opportunity
    assert all(line.contribution == 0 for line in result.breakdown)
    assert lines(result)[Dimension.BUYER_INTENT].rating == 100


def test_lowest_relevant_rating_is_still_an_opportunity():
    assert score(assess(product_relevance=MIN_PRODUCT_RELEVANCE)).is_opportunity


def random_cases(count):
    generator = random.Random(51)
    for _ in range(count):
        largest = generator.choice([1, 3, 100, 10**6])
        weights = {str(name): generator.randint(0, largest) for name in Dimension}
        weights[generator.choice(list(weights))] += 1  # never all zero
        ratings = {
            name: generator.choice([0, 100, generator.randint(0, 100)]) for name in AI_RATINGS
        }
        ratings["product_relevance"] = max(MIN_PRODUCT_RELEVANCE, ratings["product_relevance"])
        yield (
            assess(**ratings),
            generator.choice([None, generator.randint(1, 12)]),
            generator.choice([None, timedelta(days=generator.randint(0, 400))]),
            ScoringWeights.model_validate(weights),
        )


def test_any_valid_weights_give_an_exact_breakdown():
    for assessment, position, age, weights in random_cases(5000):
        result = score(assessment, position, age, weights)
        known = [line for line in result.breakdown if line.known]
        known_weight = sum(line.weight for line in known)

        assert 0 <= result.total <= 100
        assert sum(line.contribution for line in result.breakdown) == result.total
        if known_weight == 0:
            assert result.total == 0
            continue
        exact = {line: Fraction(line.rating * line.weight, known_weight) for line in known}
        assert abs(result.total - sum(exact.values())) <= Fraction(1, 2)
        for line, value in exact.items():
            assert abs(line.contribution - value) < 1


def test_better_position_or_fresher_never_lowers_the_score():
    ages = [timedelta(days=days) for days in (400, 365, 100, 30, 10, 7, 3, 1, 0)]
    for assessment, position, age, weights in random_cases(300):
        by_position = [score(assessment, p, age, weights).total for p in range(12, 0, -1)]
        by_age = [score(assessment, position, a, weights).total for a in ages]

        assert by_position == sorted(by_position)
        assert by_age == sorted(by_age)
