"""Rules for the texts, and the file of approved answers that a person copies into the app."""

import hashlib
import json
import re
from collections.abc import Sequence
from datetime import datetime
from typing import Any

from reach_copilot.profile.text import make_key, one_line, paragraphs
from reach_copilot.replies.checks.folding import FoldedText
from reach_copilot.replies.checks.links import find_links
from reach_copilot.subreddit_app.models import (
    MAX_ANSWER_LENGTH,
    MAX_QUESTION_LENGTH,
    SubredditFaq,
)

# The app refuses anything else, so a later change of the format needs a new name.
FORMAT = "reach-approved-answers/1"

# Naming a person sends them a notification, and the app never contacts anyone.
USERNAME = re.compile(r"(?<![\w/])/?u/[\w-]+", re.IGNORECASE)

clean_question = one_line(MAX_QUESTION_LENGTH)


def clean_answer(text: str) -> str:
    text = paragraphs(MAX_ANSWER_LENGTH)(text)
    if "](" in text or find_links(FoldedText(text), ()).certain:
        raise ValueError(
            "Leave out links. Reddit allows an app to send people to other sites only with"
            " its permission."
        )
    if USERNAME.search(text):
        raise ValueError("Leave out usernames. Naming someone would send them a notification.")
    return text


def clean_phrasings(question: str, phrasings: Sequence[str]) -> list[str]:
    """Without repeats, in the given order."""
    unique = {make_key(text): text for text in reversed([*phrasings, question])}
    unique.pop(make_key(question), None)
    return list(unique.values())[::-1]


def build_answers(subreddit: str, operator: str, faqs: Sequence[SubredditFaq]) -> dict[str, Any]:
    return {
        "format": FORMAT,
        "subreddit": subreddit,
        # Every reply names it.
        "operator": operator,
        "faqs": [
            {
                "id": str(faq.id),
                "question": faq.question,
                "phrasings": faq.phrasings,
                "answer": faq.answer,
            }
            for faq in faqs
        ],
    }


def hash_answers(answers: dict[str, Any]) -> str:
    return hashlib.sha256(json.dumps(answers, sort_keys=True).encode()).hexdigest()


def answers_file(answers: dict[str, Any], exported_at: datetime) -> str:
    return json.dumps(
        answers | {"exported_at": exported_at.isoformat()}, ensure_ascii=False, indent=2
    )
