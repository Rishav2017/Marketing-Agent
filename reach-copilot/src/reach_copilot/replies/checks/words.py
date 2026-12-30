"""Counting words the way a person would.

The rule, which the frontend's live count must copy exactly:

1. Remove every experience slot (`[Add your own experience here]`).
2. Remove invisible characters (`INVISIBLE`).
3. Chinese and Japanese are written without spaces: each character counts as one word.
4. Thai, Lao, Khmer and Burmese are too, but their words are longer. Each unbroken run counts
   as its letters (Unicode category L, so not vowel or tone marks) divided by 3, rounded up.
   This is an estimate.
5. Split what is left at white space, control characters, long dashes, two or more hyphens,
   and ellipses (`BREAKS`). Each piece holding at least one letter or digit is one word.

So "well-known", "don't", "and/or", "3.5%", "1,000" and "Node.js" are one word each, and an
emoji, a bullet or a lone "&" is none. Korean and all other languages use step 5 alone.
"""

import re

from reach_copilot.replies.checks.slot import find_experience_slots

# Zero-width characters, direction marks, soft hyphens, variation selectors and blank fillers.
INVISIBLE_CHARACTERS = (
    "\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e"
    "\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff9-\ufffb\U000e0000-\U000e0fff"
)
INVISIBLE = re.compile(f"[{INVISIBLE_CHARACTERS}]")

EAST_ASIAN_CHARACTERS = (
    "\u3005\u3007\u3041-\u3096\u309d-\u309f\u30a1-\u30fa\u30fc-\u30ff\u31f0-\u31ff"
    "\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff66-\uff9f\U00020000-\U0003ffff"
)
# Thai, Lao, Burmese and Khmer, including their marks but not their punctuation or digits.
SOUTHEAST_ASIAN_CHARACTERS = (
    "\u0e01-\u0e3a\u0e40-\u0e4e\u0e81-\u0ebd\u0ec0-\u0ece\u0edc-\u0edf"
    "\u1000-\u103f\u1050-\u108f\u1780-\u17d3\u17dc\u17dd"
)
EAST_ASIAN = re.compile(f"[{EAST_ASIAN_CHARACTERS}]")
SOUTHEAST_ASIAN_RUN = re.compile(f"[{SOUTHEAST_ASIAN_CHARACTERS}]+")

BREAKS = re.compile(r"[\s\x00-\x1f\x7f-\x9f\u2014\u2015\u2026]+|-{2,}|\.{2,}")


def count_words(text: str) -> int:
    for slot in reversed(find_experience_slots(text)):
        text = f"{text[: slot.start]} {text[slot.end :]}"
    text = INVISIBLE.sub("", text)
    count = len(EAST_ASIAN.findall(text))
    text = EAST_ASIAN.sub(" ", text)
    for run in SOUTHEAST_ASIAN_RUN.findall(text):
        count += -(-sum(map(str.isalpha, run)) // 3)
    text = SOUTHEAST_ASIAN_RUN.sub(" ", text)
    return count + sum(any(map(str.isalnum, piece)) for piece in BREAKS.split(text))
