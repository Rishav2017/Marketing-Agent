"""Phrases that make a reply read like an advertisement. A warning, never a block.

Kept short on purpose: only phrases with hardly any honest use in a helpful reply. Tone in
general is for the AI verification to judge.
"""

import re

from reach_copilot.replies.checks.folding import FoldedText
from reach_copilot.replies.checks.results import Span

MARKETING_PHRASES = (
    "all-in-one solution",
    "best in class",
    "best-kept secret",
    "blazing fast",
    "book a demo",
    "cutting edge",
    "don't miss out",
    "effortlessly",
    "elevate your",
    "game changer",
    "game changing",
    "go-to solution",
    "industry leading",
    "limited time offer",
    "look no further",
    "market leading",
    "next generation",
    "next level",
    "one-stop shop",
    "reach out to us",
    "revolutionary",
    "revolutionize",
    "say goodbye to",
    "seamless",
    "seamlessly",
    "sign up now",
    "sign up today",
    "state of the art",
    "supercharge",
    "take your business to",
    "trusted by",
    "try it for free",
    "turbocharge",
    "unleash",
    "unlock the power",
    "unparalleled",
    "world class",
)

_PHRASES = re.compile(
    r"\b(?:"
    + "|".join(re.sub(r"[ -]", r"[\\s-]+", phrase) for phrase in MARKETING_PHRASES).replace(
        "'", "'?"
    )
    + r")\b"
)


def find_marketing(text: FoldedText) -> list[Span]:
    return [text.span(*match.span()) for match in _PHRASES.finditer(text.text)]
