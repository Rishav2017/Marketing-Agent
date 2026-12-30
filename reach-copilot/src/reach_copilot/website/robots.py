"""Reads robots.txt as RFC 9309 describes.

Python's own parser does not support wildcards or longest-match rules, which many
websites rely on.
"""

import math
import re
from dataclasses import dataclass, field
from urllib.parse import quote

UNRESERVED = re.compile(r"[A-Za-z0-9._~-]")


@dataclass
class Robots:
    rules: list[tuple[bool, str]] = field(default_factory=list)  # (allowed, path pattern)
    crawl_delay: float = 0

    def allows(self, target: str) -> bool:
        """`target` is the path and query. The longest matching rule wins, then "allow"."""
        target = _normalize(target)
        matching = [
            (len(pattern), allowed) for allowed, pattern in self.rules if _matches(pattern, target)
        ]
        return max(matching)[1] if matching else True


def parse_robots(text: str, agent: str) -> Robots:
    """The rules for `agent`, or the rules for everyone if it is not named."""
    ours, everyone = Robots(), Robots()
    named = False
    group: list[Robots] = []
    reading_agents = False
    for line in text.removeprefix("\ufeff").splitlines():
        name, separator, value = line.partition("#")[0].partition(":")
        name, value = name.strip().lower(), value.strip()
        if not separator:
            continue
        if name == "user-agent":
            if not reading_agents:
                group = []
            reading_agents = True
            if value == "*":
                group.append(everyone)
            elif value.partition("/")[0].strip().lower() == agent.lower():
                named = True
                group.append(ours)
        elif name in ("allow", "disallow"):
            reading_agents = False
            if value:
                for robots in group:
                    robots.rules.append((name == "allow", _normalize(value)))
        elif name == "crawl-delay":
            reading_agents = False
            for robots in group:
                robots.crawl_delay = _seconds(value)
    return ours if named else everyone


def _seconds(value: str) -> float:
    try:
        seconds = float(value)
    except ValueError:
        return 0
    return seconds if math.isfinite(seconds) and seconds > 0 else 0


def _normalize(path: str) -> str:
    """One spelling for paths that mean the same, such as /%7Eann and /~ann."""
    path = quote(path, safe="%/:?#[]@!$&'()*+,;=~")

    def respell(match: re.Match[str]) -> str:
        character = chr(int(match[1], 16))
        return character if UNRESERVED.fullmatch(character) else match[0].upper()

    return re.sub(r"%([0-9A-Fa-f]{2})", respell, path)


def _matches(pattern: str, target: str) -> bool:
    # Plain searches, because a hostile pattern could make a regular expression very slow.
    to_the_end = pattern.endswith("$")
    first, *rest = pattern.removesuffix("$").split("*")
    if not target.startswith(first):
        return False
    if not rest:
        return not to_the_end or target == first
    position = len(first)
    last = rest.pop() if to_the_end else ""
    for piece in rest:
        found = target.find(piece, position)
        if found < 0:
            return False
        position = found + len(piece)
    return target.endswith(last) and len(target) - len(last) >= position
