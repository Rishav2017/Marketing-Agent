"""Finds which names an answer mentions. Pure code, no AI.

How a spelling is matched:
- Always whole words. Spaces and hyphens are interchangeable, accents do not matter, and web
  addresses are skipped, because a link is a citation.
- "Acme" needs its capital letter, so "harvest the crops" is not the product Harvest.
- "HubSpot", "n8n", "Help Scout" and "monday.com" match in any case, also as "Hub Spot" and
  "HelpScout".
- Names made only of everyday words, such as "Front" or "Best Buy", need their capitals. At
  the start of a sentence, where every word has one, the next word must also fit a name:
  "Front is a shared inbox" counts, "Front desk software" does not.
- Inside a longer tracked name only the longer one counts: "Zoho Desk" is not also "Zoho".

A capitalised everyday word in the middle of a title can still be a false hit.
"""

import re
import unicodedata
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass
from itertools import groupby

# Everyday words that are also product names, or parts of them.
COMMON_WORDS = frozenset(
    """
    a about access act active agile air all alpha amplitude an and any anything apollo apple
    arc art asset at atlas attention aura base basic beacon beam best better bird block blue
    board bolt book box brain brand brave bridge bright bubble buffer build builder business
    buy calendar call canvas care cash center chat check circle clay clean clear click close
    cloud code coda company compass connect copper copy core craft creator cursor custom data
    day deck deel deep default descript design desk digital direct discord docs door dot draft
    drift drive drop easy echo edge element engage every expert express fast feather field
    figure file fin find first flow focus for form forms forward frame free fresh friday front
    full fusion future gather general ghost glide global go goal good grain graph great green
    grid group grow growth guide hand harvest heap help hero hive home hub icon idea impact in
    inbox indeed insight instant intelligent intercom invoice it job journey jump just key kit
    lab lace later launch lead leap learn level lever light lightning line linear link list
    live local logic loom loop loyal magic mail make manage map mark market marketing match
    maze media meet mercury message method metric mind mint miro mirror mobile mode model
    modern monday money motion my native need nest net new next north note notion now of office
    on one open orbit order our outreach owner page paper partner path pay people perfect
    phone pilot pipe pitch plan planet planner platform play plus pocket point portal post
    power practice press prime pro process product profit project promise prompt proof pulse
    pure quick quote radar rally ramp range raw reach ready real record red reflect relay
    remote replay report research resend retool ring ripple rise river road rocket root round
    route run safe sage sales save scale screen search segment sell send sense serve
    service share shift shop signal simple site sky slack slide smart snap social solid sort
    space spark sphere spot spring sprout square stack stage star start state steam step
    stone store storm story stream street stripe studio success suite summit sun support surf
    swift switch table tag talk target task team tempo test the thread tide time toggle tool
    top torch touch tower track trade trail train travel tree trigger true trust try type
    unity up us user value vault vector video view vision visit visual voice wave way we web
    whale wise with wonder word work workable works workspace world write yes you your zoom
    """.split()
)
# Words that follow a product's name more often than an everyday word at a sentence's start.
AFTER_A_NAME = frozenset(
    """
    also and allows are automates can combines comes connects costs does focuses gives had has
    helps includes integrates is lacks lets makes might may offers or provides remains seems
    shines stands starts supports takes tends uses versus vs was will works
    """.split()
)

WEB_ADDRESS = re.compile(r"https?://[^\s()\[\]<>\"']+", re.IGNORECASE)
# "([acme.com](https://acme.com/a))" is how ChatGPT writes a source. Like any link it is a
# citation. "[Acme](https://acme.com)" inside a sentence still names Acme.
LINK = r"\[[^\[\]\n]*\]\(https?://[^\s()]+\)"
SOURCE_LINK = re.compile(
    rf"\({LINK}(?:[\s,;]*{LINK})*\)|\[[\w-]+(?:\.[\w-]+)+\]\(https?://[^\s()]+\)", re.IGNORECASE
)
ACCENTS = re.compile("[\u0300-\u036f]")
QUOTES = str.maketrans({"\u2019": "'", "\u2018": "'", "\u201c": '"', "\u201d": '"'})
HYPHENS = r"\-\u2010-\u2015"
DOMAIN = re.compile(r"[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}", re.IGNORECASE)
CAMEL_CASE = re.compile(r"(?<=[a-z])(?=[A-Z])")
SENTENCE_START = re.compile(r"(?:[.!?:]\s|\n)[\s\"'(\[*_#>\-\u2022\d.)]*$")
NEXT_WORD = re.compile(r"\s+([^\W\d_]+)")
LOOK_BACK = 40


@dataclass(frozen=True)
class TrackedName:
    """A brand or competitor, with the other ways people write its name."""

    name: str
    aliases: tuple[str, ...] = ()


@dataclass(frozen=True)
class Mention:
    name: str
    # Its place in the order in which the tracked names first appear, from 1. None if absent.
    position: int | None

    @property
    def mentioned(self) -> bool:
        return self.position is not None


def find_mentions(text: str, names: Sequence[TrackedName]) -> list[Mention]:
    """One entry for each name, in the order given."""
    # The added line break makes the start of the text look like any other line's start.
    text = "\n" + fold(WEB_ADDRESS.sub(" ", SOURCE_LINK.sub(" ", text)))
    spans = [
        (start, end, index)
        for index, name in enumerate(names)
        for spelling in dict.fromkeys((name.name, *name.aliases))
        for start, end in find_spelling(text, spelling)
    ]
    first: dict[int, int] = {}
    for start, _, index in without_inner(spans):
        first.setdefault(index, start)
    order = sorted(first, key=lambda index: (first[index], index))
    places = {index: place for place, index in enumerate(order, 1)}
    return [Mention(name.name, places.get(index)) for index, name in enumerate(names)]


def without_inner(spans: Iterable[tuple[int, int, int]]) -> Iterator[tuple[int, int, int]]:
    """Leaves out each place inside a longer one of another name. In the order of the text.

    Goes through the text once, because an answer can repeat a name thousands of times.
    """
    # Longer ones first where several start together, so whatever is around a place came before it.
    ordered = sorted(set(spans), key=lambda span: (span[0], -span[1]))
    furthest: dict[int, int] = {}  # for each name, the last end so far
    for _, same_place in groupby(ordered, key=lambda span: span[:2]):
        names = list(same_place)
        for start, end, index in names:
            if not any(last >= end for other, last in furthest.items() if other != index):
                yield start, end, index
        for _, end, index in names:
            furthest[index] = max(end, furthest.get(index, 0))


def fold(text: str) -> str:
    """Drop accents and unusual quotes, but keep upper and lower case."""
    plain = ACCENTS.sub("", unicodedata.normalize("NFKD", text))
    return unicodedata.normalize("NFC", plain).translate(QUOTES)


def find_spelling(text: str, spelling: str) -> Iterable[tuple[int, int]]:
    spelling = " ".join(fold(spelling).split())
    if DOMAIN.fullmatch(spelling):
        pattern = rf"(?<![\w@-])(?i:{re.escape(spelling)})(?![\w-]|\.\w)"
        return [match.span() for match in re.finditer(pattern, text)]

    words = [word for word in re.split(rf"[\s{HYPHENS}]+", spelling) if word]
    if not words:
        return []
    if all(len(word) <= 2 or word.lower() in COMMON_WORDS for word in words):
        if spelling == spelling.lower():
            words = [word[0].upper() + word[1:] for word in words]
        name = rf"[\s{HYPHENS}]+".join(capital_then_any_case(word) for word in words)
        pattern = rf"(?<![\w{HYPHENS}]){name}(?![\w+#]|[{HYPHENS}]\w)"
        matches = re.finditer(pattern, text)
        return [match.span() for match in matches if reads_as_name(text, *match.span())]

    if len(words) == 1 and words[0].isalpha() and words[0][0].isupper() and words[0][1:].islower():
        name = capital_then_any_case(words[0])
    else:
        name = "(?i:{})".format(rf"[\s{HYPHENS}]*".join(map(re.escape, words)))
        if len(words) == 1 and len(parts := CAMEL_CASE.split(words[0])) > 1:
            # Capitals needed here, so that "on deck" is not the product OnDeck.
            name += "|" + rf"[\s{HYPHENS}]".join(map(re.escape, parts))
    # The last part keeps the language C apart from C++ and C#.
    return [match.span() for match in re.finditer(rf"(?<!\w)(?:{name})(?![\w+#])", text)]


def capital_then_any_case(word: str) -> str:
    return f"{re.escape(word[0])}(?i:{re.escape(word[1:])})"


def reads_as_name(text: str, start: int, end: int) -> bool:
    """Whether a capitalised everyday word is a name, and not just the first in a sentence."""
    if not SENTENCE_START.search(text[max(0, start - LOOK_BACK) : start]):
        return True
    following = NEXT_WORD.match(text, end)
    return following is None or not following[1].islower() or following[1] in AFTER_A_NAME
