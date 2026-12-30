"""The AI and the Google search of the browser tests.

Like the fakes, they need no network. The fake AI answers "Sample text" and leaves lists empty,
which the app rightly refuses to build a reply on. This one reads what it is given and answers as
a sensible AI would, with real quotes and fact numbers, so that every check in the app really runs.
Whatever it has no answer for, the fake answers. scripts/e2e_worker.py puts both in place.

A test asks for a failure in the text it types: see AI_IS_DOWN, AI_TALKS_NONSENSE, GOOGLE_IS_DOWN.
"""

import json
import re
from collections.abc import Callable
from typing import Any

from pydantic import BaseModel

from reach_copilot.policies.policy import PolicyProposal
from reach_copilot.providers.calls import ProviderError
from reach_copilot.providers.fakes import FakeLLMClient, FakeSearch
from reach_copilot.providers.llm import LLMError, LLMReply, LLMRequest, TokenUsage
from reach_copilot.providers.search import SearchResult
from reach_copilot.replies.judge import Judgement
from reach_copilot.replies.research import ResearchAnswer
from reach_copilot.replies.writing import PRODUCT_ONCE, TwoDrafts
from reach_copilot.scoring.assessment import ThreadAssessment

AI_IS_DOWN = "the ai is down"
AI_TALKS_NONSENSE = "the ai talks nonsense"
GOOGLE_IS_DOWN = "google is down"

ANSWER = [
    "Start with one shared inbox where every message has exactly one owner, because most delays "
    "come from two people assuming that the other one replied.",
    "Sort Monday's pile into questions you have answered before and questions that need thought, "
    "then write short saved answers for the first group.",
    "Give each person a fixed slot for the second group, so nobody has to keep the whole queue in "
    "their head.",
    "The drawback is that saved answers go stale, so someone has to read them again every month "
    "or customers will get wrong instructions.",
]
COMPARISON = [
    "You have two realistic choices here: keep plain email with strict rules, or pay for a proper "
    "help desk.",
    "Plain email costs nothing and suits you while fewer than about fifty requests arrive in a "
    "week, but you get no view of who is waiting longest.",
    "A help desk shows that at a glance and stops double replies, though moving old conversations "
    "takes some patience and a quiet afternoon.",
    "Check the per-person price before anything else, since it grows whenever you hire seasonal "
    "staff.",
]


def assess(request: LLMRequest) -> dict[str, Any]:
    """Threads about an inbox are for the made-up product, and no others."""
    thread = json.loads(request.untrusted_content)["thread"]
    fits = "inbox" in " ".join(text for text in thread.values() if text).lower()
    rating = 80 if fits else 0
    return {
        "intent_type": "asking_for_recommendations" if fits else "irrelevant",
        "buyer_intent": rating,
        "product_relevance": rating,
        "problem_alignment": rating,
        "audience_fit": rating,
        "reason": "The writer looks for an inbox." if fits else "This is about something else.",
    }


def read_rules(request: LLMRequest) -> dict[str, Any]:
    """Quotes the lines of the rules that speak of each subject."""
    lines = [line for line in request.untrusted_content.splitlines() if line.strip()]

    def find(word: str) -> list[str]:
        return [line for line in lines if word in line.lower()]

    def says(value: str | None, quotes: list[str]) -> dict[str, Any]:
        return {"value": value, "quotes": quotes}

    if companies := find("companies may not"):
        outcome = says("skip", companies)
    elif promotion := find("self-promotion is fine"):
        outcome = says("mention_allowed", promotion)
    else:
        outcome = says("unclear", [])
    if banned := find("no ai"):
        ai_content = says("banned", banned)
    elif allowed := find("ai help"):
        ai_content = says("allowed", allowed)
    else:
        ai_content = says("unclear", [])
    return {
        "strictness": says("moderate", lines[:1]),
        "outcome": outcome,
        "mention_conditions": [{"text": line, "quote": line} for line in find("only if")],
        "self_promotion_limits": [],
        "promotional_thread": None,
        "ai_content": ai_content,
        "disclosure": says("not_stated", []),
        "disclosure_details": [],
        "links": says("unclear", []),
        "link_conditions": [],
        "min_account_age_days": says(None, []),
        "min_karma": says(None, []),
    }


def research(request: LLMRequest) -> dict[str, Any]:
    content = json.loads(request.untrusted_content)
    product = content["our_product"]
    question = re.findall(r"[^.?!\n]+\?", content["thread"]["post"])
    useful = [fact["number"] for fact in content["facts"] if product and product in fact["text"]]
    return {
        "question": "How can a small team answer its support mail faster?",
        "question_quote": question[0].strip() if question else "",
        "pain_point": None,
        "pain_point_quote": None,
        "points_to_cover": ["Give every message one owner.", "Say what a help desk costs."],
        "facts": [{"number": number, "why": "It says who it is for."} for number in useful],
        "product_fits": bool(useful),
        "product_fit_reason": "It is made for small teams." if useful else "No fact says so.",
        "recommended_approach": "Answer first, then compare the choices.",
    }


def write_drafts(request: LLMRequest) -> dict[str, Any]:
    content = json.loads(request.untrusted_content)

    def draft(sentences: list[dict[str, Any]]) -> dict[str, Any]:
        return {"paragraphs": [{"sentences": [one]} for one in sentences], "experience_after": 2}

    def plain(texts: list[str]) -> list[dict[str, Any]]:
        return [{"text": text, "about_us": False, "facts": []} for text in texts]

    comparison = plain(COMPARISON)
    if PRODUCT_ONCE in request.instructions:
        product = content["our_names"][0]
        fact = next(fact for fact in content["facts"] if product in fact["text"])
        text = f"{product} is one option for small support teams, at $29 per month."
        comparison.append({"text": text, "about_us": True, "facts": [fact["number"]]})
    return {"answer": draft(plain(ANSWER)), "comparison": draft(comparison)}


def judge(request: LLMRequest) -> dict[str, Any]:
    """A sentence naming the product needs a fact with three of its words, or must be advice."""
    content = json.loads(request.untrusted_content)

    def judge_one(sentence: dict[str, Any]) -> dict[str, Any]:
        text, verdict, number, quote = sentence["text"], "no_claim", None, ""
        names_us = any(name in text for name in content["our_products"])
        if names_us and not text.startswith("Compare "):
            verdict = "unsupported_product_claim"
            for fact in content["facts"]:
                if shared := shared_words(text, fact["text"]):
                    verdict, number, quote = "supported_by_fact", fact["number"], shared
        return {
            "number": sentence["number"],
            "verdict": verdict,
            "fact": number,
            "quote": quote,
            "sounds_like_an_advert": False,
            "reason": "",
        }

    return {
        "sentences": [judge_one(sentence) for sentence in content["reply"]],
        "relevance": "answers",
        "relevance_reason": "",
    }


def shared_words(text: str, fact: str) -> str:
    """Three words in a row that are in both, or nothing."""
    words, known = re.findall(r"\w+", text), " ".join(re.findall(r"\w+", fact))
    runs = (" ".join(words[start : start + 3]) for start in range(len(words) - 2))
    return next((run for run in runs if f" {run} " in f" {known} "), "")


ANSWERS: dict[type[BaseModel], Callable[[LLMRequest], dict[str, Any]]] = {
    ThreadAssessment: assess,
    PolicyProposal: read_rules,
    ResearchAnswer: research,
    TwoDrafts: write_drafts,
    Judgement: judge,
}


class ScriptedAI(FakeLLMClient):
    def complete(self, request: LLMRequest, *, timeout: float) -> LLMReply:
        asked = request.untrusted_content.lower()
        if AI_IS_DOWN in asked:
            raise LLMError("answered with status 529", model=request.model)
        if AI_TALKS_NONSENSE in asked:
            return LLMReply("Sure! Here is your answer:", request.model, TokenUsage(10, 6))
        answer = ANSWERS.get(request.output_type)
        if answer is None:
            return super().complete(request, timeout=timeout)
        return LLMReply(json.dumps(answer(request)), request.model, TokenUsage(100, 100))


class ScriptedSearch(FakeSearch):
    def search(self, query: str, **options: Any) -> list[SearchResult]:
        if GOOGLE_IS_DOWN in query.lower():
            raise ProviderError("search", "answered with status 500")
        return super().search(query, **options)
