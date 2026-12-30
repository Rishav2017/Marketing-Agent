"""The disclosure statement, and claims that hide who the writer works for."""

import re
from collections.abc import Sequence

from reach_copilot.replies.checks.folding import FoldedText, fold, words
from reach_copilot.replies.checks.mentions import Mention
from reach_copilot.replies.checks.results import Span


def find_statement(text: FoldedText, statement: str) -> list[Span]:
    """Every place the statement appears word for word, ignoring case and punctuation."""
    wanted = words(fold(statement))
    if not wanted:
        return []
    written = [token.text for token in text.tokens]
    found: list[Span] = []
    position = 0
    while position <= len(written) - len(wanted):
        if written[position] == wanted[0] and written[position : position + len(wanted)] == wanted:
            last = position + len(wanted) - 1
            found.append(text.span(text.tokens[position].start, text.tokens[last].end))
            position = last
        position += 1
    return found


def _compile(pattern: str) -> re.Pattern[str]:
    """Any amount of white space matches where the pattern has some."""
    return re.compile(re.sub(r"\\s| ", r"\\s+", pattern))


_I = r"\b(?:i am|i'?m|we are|we'?re|i was|i'?ve been|i have been)"
_AS = rf"(?:{_I}|\bas|\bbeen)"
_SURELY = r"(?:\s(?:just|only|simply|merely|really|totally|completely|honestly|in no way))?"

# Claims about a relationship. "of", "with" and so on may name what it is with, and a denial
# about somebody else ("not affiliated with Zapier") is fine.
_DENIAL = _compile(
    r"\b(?:not|never|isn'?t|aren'?t|no way)\s(?:\w+\s){0,3}(?:affiliated|sponsored)\b"
    r"|\bunaffiliated\b"
    rf"|{_I}\snot\s(?:at all\s)?biased\b"
    r"|\b(?:no|zero|without any)\saffiliations?\b"
    rf"|{_I}\s(?:not|in no way)\s(?:\w+\s)?(?:associated|connected|employed)\b"
    r"|\b(?:i|we)(?:'ve| have)?\s(?:have\s)?(?:no|zero)\s"
    r"(?:connections?|ties|relationship|stake|financial interest)\b"
    r"|\b(?:i|we)\s(?:do not|don'?t|never|have never|haven'?t)\s(?:actually\s)?work(?:ed)?"
    r"(?=\s(?:for|at|with)\b)"
    rf"|{_I}\snot\san?\s(?:employee|founder|rep|representative)\b"
)
# Claims that need no object.
_CLAIM = _compile(
    rf"{_I}\snot\s(?:being\s)?paid\s(?:to|for this|by them)\b"
    rf"|{_I}{_SURELY}\s(?:unbiased|impartial|neutral)\b"
    rf"|{_I}\snot\sa\s(?:shill|bot or a shill)\b"
    r"|\b(?:this is not|this isn'?t|it'?s not|not)\san\sad(?:vert|vertisement)?\b"
    rf"|{_AS}{_SURELY}\san?\s(?:\w+\s)?(?:independent|unbiased|impartial|neutral)\s"
    r"(?:user|customer|reviewer|tester|third party|observer)\b"
)
_CUSTOMER = _compile(
    rf"{_AS}\s(?P<just>just\s|only\s|simply\s|merely\s)?(?:an?\s)?(?P<words>(?:[\w'-]+\s){{0,3}}?)"
    r"(?P<noun>customers?|clients?|users?|fans?|subscribers?)\b"
)
_CUSTOMER_WORDS = frozenset(
    """
    happy satisfied paying loyal regular random normal ordinary real actual long time longtime
    long-time big huge very super daily fellow small business
    """.split()
)
# With one of these, "I'm a ... customer" is a claim even without "just".
_CLAIMING_WORDS = frozenset(
    "happy satisfied paying loyal regular real actual longtime long-time time".split()
)
_DISCOVERY = _compile(
    r"\b(?:i|we)\s(?:just\s|recently\s|randomly\s|accidentally\s)?"
    r"(?:stumbled\s(?:up)?on|stumbled\sacross|came\sacross|ran\sinto|happened\supon)\s"
)

_OBJECT = _compile(r"\s(?:with|by|to|in|for|at|of|towards?|against)\s(?P<object>[^.!?;\n]*)")
# "For years" does not say whose customer.
_CUSTOMER_OBJECT = _compile(r"\s(?:with|at|of)\s(?P<object>[^.!?;\n]*)")
_CLAUSE = _compile(r"[^.!?;\n]*")
_REFERS_BACK = _compile(
    r"(?:them|it|its|this|that|these|those|any|either|anyone|anybody|their|him|her|one|what"
    r"|the (?:company|product|tool|team|app|makers?|developers?|brand|vendor|service|site))\b"
)


def find_false_independence(
    text: FoldedText, mentions: Sequence[Mention], statement: Sequence[Span]
) -> list[Span]:
    """Claims to be a customer, a stranger or unaffiliated. Only call this if they are false."""

    def names_us(start: int, end: int) -> bool:
        return start < end and any(
            text.span(start, end).overlaps(mention.span) for mention in mentions
        )

    def is_about_us(end: int, naming: re.Pattern[str] = _OBJECT) -> bool:
        """Whether a claim ending here is about our product, or names nobody at all."""
        about = naming.match(text.text, end)
        return (
            about is None
            or _REFERS_BACK.match(about["object"]) is not None
            or names_us(*about.span("object"))
        )

    found = [match.span() for match in _CLAIM.finditer(text.text)]
    found += [match.span() for match in _DENIAL.finditer(text.text) if is_about_us(match.end())]
    for match in _CUSTOMER.finditer(text.text):
        description = match["words"].split()
        describes_us = names_us(*match.span("words"))
        is_claim = match["just"] is not None or (
            match["noun"].startswith(("customer", "client"))
            and (describes_us or not _CLAIMING_WORDS.isdisjoint(description))
        )
        if (
            is_claim
            and (describes_us or _CUSTOMER_WORDS.issuperset(description))
            and is_about_us(match.end(), _CUSTOMER_OBJECT)
        ):
            found.append(match.span())
    for match in _DISCOVERY.finditer(text.text):
        clause = _CLAUSE.match(text.text, match.end())
        if clause and names_us(clause.start(), min(clause.end(), clause.start() + 60)):
            found.append(match.span())
    spans = [text.span(*place) for place in sorted(found)]
    return [span for span in spans if not any(place.overlaps(span) for place in statement)]
