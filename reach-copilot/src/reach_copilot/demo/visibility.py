"""Eight weeks of AI visibility checks with made-up answers."""

from datetime import timedelta

from reach_copilot.demo.base import Demo
from reach_copilot.demo.threads import SAMPLES
from reach_copilot.providers.ai_engines import EngineAnswer, EngineName
from reach_copilot.visibility.mentions import find_mentions
from reach_copilot.visibility.models import Sentiment, VisibilityResult
from reach_copilot.visibility.names import Tracked, tracked_names
from reach_copilot.visibility.questions import add_questions
from reach_copilot.visibility.runs import (
    CheckedAnswer,
    pending_results,
    prepare_run,
    save_reply,
    week_of,
)

WEEKS = 8
QUESTIONS = (
    "What is the best shared inbox for a small team?",
    "What are alternatives to Demo Rival One?",
    "How can two people answer support email together?",
)
WITH_US = (
    "Demo Rival One is the best known. Example Desk is simpler and suits small teams.",
    "Example Desk fits a small team well. Demo Rival Two has more reports.",
)
WITHOUT_US = (
    "Most teams choose Demo Rival One or Demo Rival Two.",
    "Demo Rival Two is a common choice for this.",
    "A shared mailbox with clear rules can be enough. No tool is needed.",
)
# The week, counted from 0, in which each engine starts to name us, so the trends differ.
FIRST_WEEK = {EngineName.CHATGPT: 3, EngineName.PERPLEXITY: 1, EngineName.GEMINI: 6}
SOURCES = (
    "https://example.com/shared-inbox",
    SAMPLES[1].url,
    "https://reviews.example.org/shared-inboxes",
)


def add(demo: Demo) -> None:
    session = demo.session
    add_questions(session, QUESTIONS)
    tracked = tracked_names(session)
    assert tracked is not None  # the profile part has run
    for week in range(WEEKS):
        asked_at = demo.now - timedelta(weeks=WEEKS - 1 - week)
        run = prepare_run(session, week_of(asked_at), list(EngineName))
        assert run is not None  # there are questions
        results = session.scalars(pending_results(run.id)).all()
        for result in results:
            save_reply(session, result.id, reply(result, week, tracked), tracked)
            result.asked_at = asked_at
    session.flush()


def reply(result: VisibilityResult, week: int, tracked: Tracked) -> CheckedAnswer | str:
    engine, question = EngineName(result.engine), QUESTIONS.index(result.question)
    if (engine, week, question) == (EngineName.GEMINI, 4, 0):
        return "gemini: did not answer in time (demo)"
    named = week >= FIRST_WEEK[engine] and (week + question) % 3 != 0
    texts = WITH_US if named else WITHOUT_US
    text = f"Demo answer, not from a real AI. {texts[(week + question) % len(texts)]}"
    # Like the real one, Gemini answers from memory and names no sources.
    searched = engine is not EngineName.GEMINI
    sources = SOURCES if named else SOURCES[1:]
    answer = EngineAnswer(
        engine=engine,
        model="demo-model",
        text=text,
        cited_urls=list(sources) if searched else [],
        searched_web=searched,
    )
    brand, *competitors = find_mentions(text, [tracked.brand, *tracked.competitors])
    sentiment = Sentiment.POSITIVE if brand.mentioned else Sentiment.NONE
    return CheckedAnswer(answer, text, brand, competitors, sentiment)
