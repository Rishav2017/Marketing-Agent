"""The marked place where the employee adds their own experience.

Drafting puts `EXPERIENCE_SLOT` in the text exactly once. The employee replaces it with
something true, or deletes it.
"""

import re

from reach_copilot.replies.checks.results import Span

EXPERIENCE_SLOT = "[Add your own experience here]"

# Also finds a slot that was only partly edited: other case or spacing, a lost bracket, or
# words typed inside the brackets after it.
_SLOT = re.compile(
    r"\[\s*add\s+your\s+own\s+experience\b[^\[\]\n]{0,300}\]?|\badd\s+your\s+own\s+experience\s+here\b\]?",
    re.IGNORECASE,
)


def find_experience_slots(text: str) -> list[Span]:
    return [Span(start=match.start(), end=match.end()) for match in _SLOT.finditer(text)]
