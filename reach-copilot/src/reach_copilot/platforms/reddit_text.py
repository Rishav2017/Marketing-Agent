"""Removes usernames from Reddit text, and from a pasted page also votes and buttons.

`clean_paste` knows the current and the old Reddit layout, in English. It works on patterns, so it
cannot find a name that nothing marks as one: a real name, a name copied without its date, or an
ordinary word that is also somebody's username.
"""

import re
import unicodedata

USER = "[user]"

NAME = r"[A-Za-z0-9_-]{3,20}"
# "u/name", "/user/name" and links to a profile.
USERNAME = re.compile(
    rf"(?:(?<![\w/])/?u/|(?<![\w/])/user/|(?<=reddit\.com)/u(?:ser)?/){NAME}", re.IGNORECASE
)
# How Google shows the title of a page with one comment.
COMMENTER = re.compile(rf"^{NAME}(?= comments on )", re.IGNORECASE)

AGO = (
    r"(?:just now|(?:\d{1,3}|an?) ?(?:seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d"
    r"|weeks?|wks?|w|months?|mos?|years?|yrs?|y)\.? ago)"
)
DOT = r"\s*[\u2022\u00b7]\s*"
BADGE = r"(?:OP|MOD|ADMIN|Top \d{1,2}% (?:Commenter|Poster))"
WHO = rf"(?:u/)?(?:(?P<name>{NAME})|\[deleted\])"
# Old Reddit marks the author, moderators and so on: "name[S]", "name[S,M]".
MARKS = r"(?:\s?\[[A-Z](?:,[A-Z])*\])?"
POINTS = r"(?:-?[\d,.]{1,9}k? points?|\[score hidden\])"

# Where each layout says who wrote something, and when. Whole lines, sometimes several.
AVATAR = re.compile(rf"^(?:u/)?(?P<name>{NAME}) avatar$", re.M)
BYLINES = [
    # "name • 3h ago", on one line or on three.
    re.compile(
        rf"^{WHO}(?:\s+{BADGE})*{DOT}{AGO}(?:{DOT}Edited {AGO})?"
        rf"(?: *[\u2022\u00b7][^\n]{{0,80}})?$",
        re.M,
    ),
    # "r/saas • 3h ago", with the author on the next line.
    re.compile(rf"^r/\w{{2,21}}{DOT}{AGO}(?:\n+(?:u/)?(?P<name>{NAME}))?$", re.M),
    re.compile(rf"^Posted by {WHO}[^\n]{{0,60}}? {AGO}$", re.M),
    # Old Reddit: "[–]name[S] 12 points 3 hours ago* (last edited ...) (2 children)".
    re.compile(
        rf"^\[[\u2013\u2014+-]\] ?{WHO}{MARKS}[^\n]{{0,100}}?"
        rf"(?:{POINTS}|{AGO}|comment score below threshold)[^\n]{{0,100}}$",
        re.M,
    ),
    re.compile(rf"^{WHO}{MARKS} {POINTS} {AGO}[^\n]{{0,100}}$", re.M),
    re.compile(rf"^submitted {AGO} ?\*?[^\n]{{0,40}}? by {WHO}{MARKS}[^\n]{{0,60}}$", re.M),
]

COUNT = r"-?\d[\d,.]{0,8}[kKmM]?"
BUTTON = (
    r"(?:[Uu]pvote|[Dd]ownvote|Vote|[Rr]eply|[Ss]hare|[Aa]ward|[Gg]ive [Aa]ward|[Ss]ave|[Rr]eport"
    r"|[Hh]ide|[Ff]ollow|permalink|embed|parent|context|crosspost|source|full comments"
    r"|[Cc]omments?|\[l\+c\])"
)
BUTTONS = re.compile(rf"(?:{BUTTON}|\(?{COUNT}\)?)(?: (?:{BUTTON}|\(?{COUNT}\)?))*")
HAS_BUTTON = re.compile(BUTTON)
PAGE_TEXT = re.compile(
    rf"[\u2022\u00b7]|{BADGE}|(?:Edited )?{AGO}|Track me|Promoted|Read more|More replies"
    r"|\d+ more repl(?:y|ies)|Continue this thread|load more comments[^\n]{0,40}"
    r"|all \d+ comments|sorted by: ?\w*|Open comment sort options"
    r"|Search Comments|Expand comment search|Comments Section|Join the conversation|Add a comment"
)
SORTING = re.compile(r"^Sort by:?(?:\s+(?:Best|Top|New|Controversial|Old|Q&A))?$", re.M)

# "r/u_name" is a person's own page.
OWN_PAGE = re.compile(rf"(?<!\w)/?r/u_{NAME}", re.I)
# The names Reddit suggests to new accounts, such as "Quiet-Harbor-4821".
SUGGESTED_NAME = re.compile(r"(?<![\w-])[A-Z][a-z]+([-_])[A-Z][a-z]+[-_]?\d{2,4}(?![\w-])")


def without_usernames(line: str) -> str:
    return COMMENTER.sub(USER, USERNAME.sub(USER, line))


def clean_paste(post: str, comments: str) -> tuple[str, str]:
    """Both texts without usernames and page controls. Either can come back empty.

    A line "[user]" is left where another person starts to speak. Names found in one text are
    removed from the other too.
    """
    names: set[str] = set()
    post, comments = (remove_bylines(plain_text(text), names) for text in (post, comments))
    post, comments = (remove_names(remove_controls(text), names) for text in (post, comments))
    while post.startswith(f"{USER}\n") or post == USER:
        post = post.removeprefix(USER).lstrip()
    # Nothing but bylines is nothing.
    return post, "" if not comments.replace(USER, "").strip() else comments


def plain_text(text: str) -> str:
    """Tidy lines, without control characters and invisible ones that could hide something."""
    text = re.sub(r"\r\n?|[\u2028\u2029\x0b\x0c\x85]", "\n", text).replace("\t", " ")
    text = "".join(char for char in text if char == "\n" or not hidden(char))
    # Markdown writes "quiet\_harbor".
    text = unicodedata.normalize("NFC", text).replace("\\_", "_")
    return tidy_lines(text.split("\n"))


def hidden(char: str) -> bool:
    # Emoji and some languages need the two joiners.
    return unicodedata.category(char) in ("Cc", "Cs", "Cf") and char not in "\u200c\u200d"


def tidy_lines(lines: list[str]) -> str:
    text = "\n".join(" ".join(line.split()) for line in lines)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def remove_bylines(text: str, names: set[str]) -> str:
    def remove(match: re.Match[str]) -> str:
        if name := match["name"]:
            names.add(name.casefold())
        return "" if match.re is AVATAR else f"\n{USER}"

    for pattern in (AVATAR, *BYLINES):
        text = pattern.sub(remove, text)
    return text


def remove_controls(text: str) -> str:
    """Drop lines that are only buttons, and the vote counts beside them."""
    kept: list[str] = []
    waiting: list[str] = []  # Counts and blank lines that may turn out to belong to buttons.
    after_button = False
    for line in SORTING.sub("", text).split("\n"):
        if not line:
            waiting.append(line)
        elif PAGE_TEXT.fullmatch(line):
            continue
        elif BUTTONS.fullmatch(line):
            if HAS_BUTTON.search(line):
                waiting, after_button = [""], True
            elif not after_button:
                waiting.append(line)
        else:
            kept += [*waiting, line]
            waiting, after_button = [], False
    return tidy_lines(kept + waiting)


def remove_names(text: str, names: set[str]) -> str:
    text = "\n".join(line for line in text.split("\n") if line.casefold() not in names)
    text = USERNAME.sub(USER, OWN_PAGE.sub(USER, text))
    text = SUGGESTED_NAME.sub(USER, text)
    # Only names that cannot be ordinary words: somebody may be called "pricing".
    distinctive = sorted(name for name in names if re.search(r"[\d_-]", name))
    if distinctive:
        found = "|".join(map(re.escape, distinctive))
        text = re.sub(rf"(?<![\w-])(?:{found})(?![\w-])", USER, text, flags=re.I)
    return tidy_lines(text.split("\n"))
