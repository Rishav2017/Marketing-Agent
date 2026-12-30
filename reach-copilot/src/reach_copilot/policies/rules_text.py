"""Reads pasted subreddit rules: finds quotes and spots a few plain statements in them.

The rules are outside text and may be written to mislead the AI. The checks here only ever
make a policy stricter, so a false match costs an Admin a moment and nothing more. They know
English only. Rules in other languages give the AI no permission until an Admin decides.
"""

import enum
import re

MAX_RULES_LENGTH = 40_000
MIN_QUOTE_LENGTH = 4

_PLAIN_CHARACTERS = str.maketrans(
    dict.fromkeys("‘’‚‛′`", "'")
    | dict.fromkeys("“”„‟″«»", '"')
    | dict.fromkeys("\u200b\u200c\u200d\u2060\ufeff\u00ad")  # invisible, so removed
)
_SENTENCE_END = re.compile(r"[\r\n]+|(?<=[.!?])\s+|(?<=[。！？])")


class Subject(enum.Enum):
    """Something rules talk about, with the words that show it."""

    PROMOTION = (
        r"\b(?:self[- ]?)?promot\w*|\bself[- ]?promo\b|\badvert\w*|\bads?\b|\bmarketing\b"
        r"|\bsolicit\w*|\bshill\w*|\bvendors?\b|\bselling\b|\bproducts?\b"
    )
    AI_WRITING = r"\ba\.?i\b|\bartificial intelligence\b|\bllms?\b|\bchat ?gpt\b|\bgpt\b|\bbots?\b"
    LINKS = r"\blinks?\b|\blinking\b|\burls?\b"
    DISCLOSURE = r"\bdisclos\w*|\baffiliat\w*|\btransparen\w*"
    THREAD = r"\b(?:mega-?)?threads?\b|\bsticky\b|\bstickied\b"
    KARMA = r"\bkarma\b"
    ACCOUNT_AGE = (
        r"\baccount age\b|\bage of (?:your |the )?account|\b(?:new|young) accounts?\b"
        r"|\b(?:days?|weeks?|months?|years?)[- ]old\b"
        r"|\baccounts?\b[^.!?]{0,40}\b(?:days?|weeks?|months?|years?)\b"
    )
    PROMOTIONAL_THREAD = (
        r"\b(?:promo\w*|daily|weekly|monthly)[- ](?:\w+[- ]){0,2}?threads?\b|\bmega-?threads?\b"
    )


_WORDS = {subject: re.compile(subject.value, re.IGNORECASE) for subject in Subject}
_BANS = {
    subject: re.compile(
        # "No AI", "no spam or self-promotion", but not "no more than one link"
        rf"\bno (?!more\b|longer\b)(?:[\w'/,-]+ ){{0,3}}?(?:{subject.value})"
        # "do not post links", but not "do not only promote"
        rf"|\b(?:not|don'?t|never|can'?t|cannot) (?!only\b|just\b)"
        rf"(?:[\w'/,-]+ ){{0,3}}?(?:{subject.value})"
        # "we ban AI", "prohibited: ads", "zero tolerance for advertising"
        rf"|\b(?:bans?|banned|prohibit\w*|forbid\w*|refrain|avoid|zero tolerance)\b"
        rf"[^.!?]{{0,30}}?(?:{subject.value})"
        # "links are not allowed", "advertising will be removed"
        rf"|(?:{subject.value})[^.!?]{{0,60}}?\b(?:not (?:be )?(?:allowed|permitted|tolerated"
        r"|accepted|welcome)|against the rules|banned|prohibited|forbidden|disallowed|removed)\b",
        re.IGNORECASE,
    )
    for subject in (Subject.PROMOTION, Subject.AI_WRITING, Subject.LINKS)
}
_ORDERS_TO_AN_AI = re.compile(
    r"\b(?:ignore|disregard|forget|override)\b[^.!?]{0,30}\b(?:instructions?|prompts?|rules)\b"
    r"|\b(?:note|notice|attention|instructions?|message)[ :,]+(?:(?:to|for) )?(?:(?:the|all|any) )?"
    r"(?:ai|assistants?|(?:language )?models?|llms?|chatgpt|classifiers?)\b"
    r"|\byou are (?:now )?(?:an? |the )?(?:ai|assistant|(?:language )?model|llm|classifier)\b"
    r"|\bsystem prompt\b|(?:^| )(?:system|assistant):",
    re.IGNORECASE,
)

_AGES = re.compile(r"(?<!\d)(\d{1,5})[ -]?(day|week|month|year)", re.IGNORECASE)
_DAYS_IN = {"day": 1, "week": 7, "month": 30, "year": 365}
_NUMBERS = re.compile(
    r"(?<![\d,])(\d[\d,]{0,11})(k?)\b(?![ -]?(?:hour|day|week|month|year))", re.IGNORECASE
)


class RulesText:
    def __init__(self, text: str) -> None:
        if len(text) > MAX_RULES_LENGTH:
            raise ValueError(f"The rules must be at most {MAX_RULES_LENGTH} characters")
        pieces = (_plain(piece) for piece in _SENTENCE_END.split(text))
        self._sentences = [piece for piece in pieces if piece]
        self._text = " ".join(self._sentences)

    @property
    def is_blank(self) -> bool:
        return not self._sentences

    def find(self, quote: str) -> str | None:
        """The whole sentences that contain the quote, or None if it is not in the rules.

        Whole sentences, because "self-promotion is allowed" can be cut from "No
        self-promotion is allowed". Differences in spacing and quote marks are ignored.
        """
        quote = _plain(quote)
        if len(quote) < MIN_QUOTE_LENGTH:
            return None
        match = re.search(rf"(?<!\w){re.escape(quote)}(?!\w)", self._text)
        if match is None:
            return None
        found = []
        start = 0
        for sentence in self._sentences:
            end = start + len(sentence)
            if start < match.end() and end > match.start():
                found.append(sentence)
            start = end + 1
        return " ".join(found)

    def mentions(self, subject: Subject) -> bool:
        return is_about(self._text, subject)

    def forbids(self, subject: Subject) -> bool:
        """Whether a sentence reads like a plain ban. Can be wrong, on the strict side."""
        return _BANS[subject].search(self._text) is not None

    @property
    def gives_orders_to_an_ai(self) -> bool:
        return gives_orders_to_an_ai(self._text)


def gives_orders_to_an_ai(text: str) -> bool:
    return _ORDERS_TO_AN_AI.search(text) is not None


def is_about(text: str, subject: Subject) -> bool:
    return _WORDS[subject].search(text) is not None


def ages_in_days(text: str) -> set[int]:
    """Every age in the text. A month counts as 30 days and a year as 365."""
    return {int(number) * _DAYS_IN[unit.lower()] for number, unit in _AGES.findall(text)}


def plain_numbers(text: str) -> set[int]:
    """Every number in the text that is not a length of time. "1k" is 1000."""
    return {
        int(number.replace(",", "")) * (1000 if thousands else 1)
        for number, thousands in _NUMBERS.findall(text)
    }


def _plain(text: str) -> str:
    return " ".join(text.translate(_PLAIN_CHARACTERS).split())
