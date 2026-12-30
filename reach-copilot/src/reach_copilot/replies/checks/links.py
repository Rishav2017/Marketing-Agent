"""Finding links, including bare domains and disguised ones.

Certain: anything with "http://" or "www.", a domain with a common ending ("acme.com",
"acme.io/pricing", "me@acme.com"), and disguises such as "acme dot com", "acme[.]com",
"acme (dot) com" and "acme . com".

Possible: a domain whose ending is also a word or file type ("notion.so", "setup.sh"), since a
missing space after a full stop looks the same, and "acme .com" or "acme. com".

Not links: "Node.js", "README.md", "ASP.NET", "e.g.", "3.5", "the dot com bubble", and the
product's or company's own official name when that is a bare domain, such as "Monday.com".
"""

import re
from collections.abc import Iterable
from dataclasses import dataclass

from reach_copilot.replies.checks.folding import FoldedText, fold
from reach_copilot.replies.checks.results import Span

ENDINGS = frozenset(
    fold(ending)
    for ending in """
    com net org edu gov io ai co app dev xyz biz info gg tv fm ly eu uk de fr es nl ca au nz jp
    cn br ru pl se ch ie dk fi pt cz ro gr hu tr il kr sg hk tw mx ar cl za ng ke ae рф
    """.split()
)
# Also ordinary words or file types, so on their own they prove little.
UNCERTAIN_ENDINGS = frozenset(
    """
    it in is so me no at be to us my am as do la id store shop page online site tools software
    cloud pro blog tech agency live world today email network team studio design link run new sh
    cc
    """.split()
)
NOT_DOMAINS = frozenset({"asp.net", "vb.net", "ado.net", "ml.net"})

_WITH_SCHEME = re.compile(
    r"\b(?:https?|hxxps?|ftp)\s?:\s?//\s?[^\s<>]+|\bwww\s?\.\s?[^\s<>.][^\s<>]*"
)
_DOTTED = re.compile(r"(?<![\w-])[\w-]+(?:\.[\w-]+)+(?P<rest>(?::\d+)?/[^\s<>]*)?")

_SPOKEN_ENDINGS = "com|net|org|io|ai|co|app|dev|xyz|gg"
_ANY_ENDING = "|".join(sorted(map(re.escape, ENDINGS | UNCERTAIN_ENDINGS), key=len, reverse=True))
# "The dot com era" is about the 1990s, and "a .com domain" about endings in general.
_NOT_A_SITE = (
    r"(?!(?:the|a|an|any|every|that|this|your|my|our|their|his|her|its|old|early|late|first|of"
    r"|during|post|pre|in|and|or|with|by|to|for|use|using|new|buy|own)\b)"
)
_LABEL = rf"(?<![\w-]){_NOT_A_SITE}[\w-]{{2,63}}"
_DISGUISED = re.compile(
    rf"(?<![\w-])[\w-]{{1,63}}\s?[\[({{<]\s?(?:dot|\.)\s?[\])}}>]\s?(?:{_ANY_ENDING})\b"
    rf"|{_LABEL}[\s_-]{{1,3}}dot[\s_-]{{1,3}}(?:{_SPOKEN_ENDINGS})\b"
    r"(?!\s(?:era|bubble|boom|crash|bust|days|compan|startup|years|millionaire))"
    rf"|{_LABEL}\s\.\s(?:{_SPOKEN_ENDINGS})\b"
)
_POSSIBLY_DISGUISED = re.compile(
    rf"{_LABEL}\s\.(?:com|org|io|ai|co|app)\b|{_LABEL}\.\s(?:com|org|net|io)\b"
)


@dataclass(frozen=True)
class FoundLinks:
    certain: list[Span]
    possible: list[Span]

    @property
    def all(self) -> list[Span]:
        return [*self.certain, *self.possible]


def find_links(text: FoldedText, own_names: Iterable[str]) -> FoundLinks:
    own = {fold(name).strip() for name in own_names}
    certain = [text.span(*match.span()) for match in _WITH_SCHEME.finditer(text.text)]
    possible: list[Span] = []

    def add(spans: list[Span], start: int, end: int) -> None:
        span = text.span(start, end)
        if not any(span.overlaps(other) for other in [*certain, *possible]):
            spans.append(span)

    for match in _DOTTED.finditer(text.text):
        end, is_certain = _domain(text, match)
        if end is not None and text.text[match.start() : end] not in own:
            add(certain if is_certain else possible, match.start(), end)
    for match in _DISGUISED.finditer(text.text):
        add(certain, *match.span())
    for match in _POSSIBLY_DISGUISED.finditer(text.text):
        add(possible, *match.span())
    return FoundLinks(sorted(certain, key=_start), sorted(possible, key=_start))


def _start(span: Span) -> int:
    return span.start


def _domain(text: FoldedText, match: re.Match[str]) -> tuple[int | None, bool]:
    """Where the domain in "word.word.word" ends, or None, and whether it is certainly one."""
    rest = match["rest"]
    domain = match[0].removesuffix(rest) if rest else match[0]
    if domain in NOT_DOMAINS:
        return None, False
    labels = domain.split(".")
    end = match.start() + len(domain)
    # The last label may be the next sentence: "see acme.com.Then".
    for count in range(len(labels), 1, -1):
        ending, name = labels[count - 1], labels[count - 2]
        ending_start = end - len(ending)
        whole = count == len(labels)
        if any(map(str.isalpha, name)):
            if ending in ENDINGS or ending.startswith("xn--"):
                return (match.end() if whole else end), True
            starts_sentence = text.is_capital(ending_start) and not text.is_capital(
                ending_start + len(ending) - 1
            )
            if ending in UNCERTAIN_ENDINGS and len(name) > 1 and not starts_sentence:
                has_subdomain = count > 2 and all(len(label) > 1 for label in labels[:count])
                is_certain = has_subdomain or (whole and bool(rest))
                return (match.end() if whole else end), is_certain
        end = ending_start - 1
    return None, False
