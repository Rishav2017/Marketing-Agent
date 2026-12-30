"""Scores for the demo threads, from ratings written here. No AI was asked."""

from reach_copilot.demo.base import Demo
from reach_copilot.demo.threads import sample_threads
from reach_copilot.providers.llm import LLMResult
from reach_copilot.providers.uses import TokenUsage
from reach_copilot.scoring.assessment import IntentType, ThreadAssessment
from reach_copilot.scoring.models import BasedOn
from reach_copilot.scoring.service import save_assessment
from reach_copilot.threads.service import lock_threads

BUY, ASK = IntentType.LOOKING_TO_BUY, IntentType.ASKING_FOR_RECOMMENDATIONS
COMPARE, SOLVE = IntentType.COMPARING_ALTERNATIVES, IntentType.ASKING_HOW_TO_SOLVE_A_PROBLEM
TALK, NOTHING = IntentType.GENERAL_DISCUSSION, IntentType.IRRELEVANT

# Intent, the four ratings in the order of `ThreadAssessment`, and the reason. Five show a high
# intent, as the demo notification says.
RATINGS: dict[int, tuple[IntentType, tuple[int, int, int, int], str]] = {
    1: (ASK, (85, 95, 90, 95), "They ask which shared inbox suits five people."),
    2: (BUY, (90, 90, 85, 85), "They are leaving a rival and name what they need."),
    3: (SOLVE, (45, 70, 65, 60), "They ask how to set up support email, not for a tool."),
    4: (COMPARE, (80, 75, 60, 80), "They compare two rivals for a small help desk."),
    5: (SOLVE, (40, 60, 55, 35), "They want to share a mailbox, but with one assistant only."),
    6: (ASK, (80, 85, 60, 70), "They ask for opinions on team email software."),
    7: (SOLVE, (55, 95, 95, 90), "Two people answered the same email, which the product prevents."),
    8: (SOLVE, (50, 75, 80, 75), "Open emails get lost when one shift hands over to the next."),
    9: (COMPARE, (85, 80, 70, 70), "They are leaving a rival this month and want a simpler tool."),
    10: (TALK, (15, 45, 40, 70), "They discuss saved replies and do not look for a tool."),
    11: (NOTHING, (0, 5, 0, 30), "They share good news and ask nothing."),
}
# A person added the text of these, so it was read instead of the search result.
READ_IN_FULL = {1, 2, 3, 4, 7, 10}


def add(demo: Demo) -> None:
    session = demo.session
    lock_threads(session)
    for number, thread in sample_threads(session).items():
        intent, (buyer, product, problem, audience), reason = RATINGS[number]
        rating = ThreadAssessment(
            intent_type=intent,
            buyer_intent=buyer,
            product_relevance=product,
            problem_alignment=problem,
            audience_fit=audience,
            reason=f"Demo rating, not from an AI. {reason}",
        )
        score = save_assessment(
            session,
            thread.id,
            LLMResult(rating, "demo-model", TokenUsage()),
            BasedOn.FULL_TEXT if number in READ_IN_FULL else BasedOn.SNIPPET,
            asked_at=demo.now,
            now=demo.now,
        )
        assert score is not None  # no thread has one yet
        score.prompt_version = 0
        score.announced = True  # by the demo notification
    session.flush()
