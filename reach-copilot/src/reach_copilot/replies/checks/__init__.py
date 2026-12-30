"""Checks a reply's text with ordinary code: no database, no network, no AI.

`check_reply(text, context)` runs on every edit. It gives one result per check, always in the
same order, and the overall status is the worst of them.

Only Blocked stops approval. Needs revision is advice that a reviewer may overrule.

| Check            | Blocked                                      | Needs revision               |
|------------------|----------------------------------------------|------------------------------|
| word_count       | empty, or over the platform's max_characters | under or over the word limits|
| plain_text       |                                              | Markdown or HTML             |
| links            | a link where links are not allowed           | text that may be a link      |
| product_mentions | product or company named where not allowed,  | an everyday word that may be |
|                  | or product named too often                   | the product's name           |
| disclosure       | product or company named without the         | the same, for an everyday    |
|                  | statement, or the publisher has none         | word                         |
| independence     | posing as a customer or as unaffiliated      |                              |
| experience_slot  | the slot is still there: it must never be    |                              |
|                  | posted                                       |                              |
| similarity       | near-copy of a past reply                    | much shared wording          |
| marketing        |                                              | a phrase from the list       |

Decisions:
- The publisher's own disclosure statement does not count as a mention, once. A second copy does.
- The statement must appear word for word. Case, punctuation and spacing do not matter.
- The company's name is not a product mention, but it needs the disclosure, and it is refused
  outside the disclosure where the product may not be named.
- Text over the platform's limit is refused without running the other checks, which keeps every
  call fast.

These checks find exact patterns. A reworded claim, or a disclosure that the rest of the
sentence takes back, is for the AI verification to catch.
"""

from reach_copilot.replies.checks.results import (
    Check,
    CheckResult,
    CheckStatus,
    Code,
    ReplyCheck,
    Span,
)
from reach_copilot.replies.checks.run import (
    MAX_CHARACTERS,
    PolicyAllowance,
    ReplyContext,
    check_reply,
)
from reach_copilot.replies.checks.slot import EXPERIENCE_SLOT, find_experience_slots
from reach_copilot.replies.checks.words import count_words

__all__ = [
    "EXPERIENCE_SLOT",
    "MAX_CHARACTERS",
    "Check",
    "CheckResult",
    "CheckStatus",
    "Code",
    "PolicyAllowance",
    "ReplyCheck",
    "ReplyContext",
    "Span",
    "check_reply",
    "count_words",
    "find_experience_slots",
]
