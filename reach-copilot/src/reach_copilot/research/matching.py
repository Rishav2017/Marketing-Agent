"""Turns our searches into a call that a tool understands, and its answer into results.

Tools name their inputs and outputs differently. Which tool and inputs to use is read from
what the server says about itself, so most search tools work without code of their own.
Dialog's needs its own shape, because it hides the search behind one general tool.
"""

import re
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

from pydantic import ValidationError

from reach_copilot.platforms import get_adapter
from reach_copilot.platforms.base import LinkProblem, Platform
from reach_copilot.providers.search import Freshness, SearchResult
from reach_copilot.research.mcp import Tool
from reach_copilot.threads.text_intake import MAX_COMMENTS_LENGTH, MAX_POST_LENGTH

# Dialog's: https://github.com/dialog-tools/reddit-research-mcp
DIALOG_TOOL = "execute_operation"
DIALOG_LIST = "discover_operations"

QUERY = ("query", "q", "search_query", "searchquery", "search", "keywords", "keyword", "term")
COMMUNITY = ("subreddit", "subreddit_name", "subredditname", "community")
PERIOD = ("time_filter", "timefilter", "time", "t", "time_range", "timeframe", "period")
LIMIT = ("limit", "max_results", "maxresults", "num_results", "numresults", "count", "num")
# Some want to be told in words what the search is for.
GOAL = ("objective", "goal", "intent", "purpose")
# A tool with such a word in its name may change something, so it is never called.
WRITES = re.compile(
    r"post_|_post$|create|send|submit|delete|remove|update|edit|vote|reply|message|save|write"
)

COMMUNITY_SEARCH = re.compile(r"site:reddit\.com/r/(\S+)\s*", re.IGNORECASE)
SITE = re.compile(r"\bsite:\S+\s*", re.IGNORECASE)
WINDOWS = {Freshness.DAY: timedelta(days=1), Freshness.WEEK: timedelta(days=7)}
# A tool may count its days a little differently.
MARGIN = timedelta(hours=6)

LINKS = ("permalink", "url", "link", "href")
TITLES = ("title", "name", "headline")
SNIPPETS = ("selftext", "snippet", "description", "text", "content", "body", "summary")
DATES = ("created_utc", "created_at", "published_at", "publisheddate", "published_date", "date")
MAX_SNIPPET = 300  # As long as a search engine's.
MAX_DEPTH = 12
MAX_COMMENTS = 50
# What is left of a post or comment that was taken away.
GONE = ("[deleted]", "[removed]")

LINK_IN_TEXT = re.compile(r"https?://(?:[a-z]+\.)?reddit\.com/r/[^\s)\]>\"']+", re.IGNORECASE)
MARKDOWN_TITLE = re.compile(r"\[([^\]]+)\]\($")
TITLE_LINE = re.compile(r"^\W*title\W+(.+)$", re.IGNORECASE | re.MULTILINE)


@dataclass(frozen=True)
class FoundText:
    """A thread as a person would paste it, with a byline before each comment.

    Only `save_text` may use it: that removes the names, which we must not keep.
    """

    post: str = field(repr=False)
    comments: str = field(repr=False)


@dataclass(frozen=True)
class SearchCall:
    """How to search with one tool."""

    tool: str
    query: str = ""
    community: str = ""
    period: str = ""
    limit: str = ""
    goal: str = ""
    # Reddit's own search does not know "site:", and one of the whole web needs it.
    searches_reddit: bool = True

    def arguments(self, query: str, freshness: Freshness, limit: int) -> dict[str, Any]:
        community, terms = read_query(query)
        period = "all" if freshness is Freshness.ANY else freshness.value
        if self.tool == DIALOG_TOOL:
            parameters = {
                "subreddit_name": community or "all",
                "query": terms,
                "sort": "relevance",
                "time_filter": period,
                "limit": limit,
            }
            return {"operation_id": "search_subreddit", "parameters": parameters}
        found: dict[str, Any] = {}
        if self.community:
            found[self.query] = terms
            found[self.community] = community or "all"
        elif self.searches_reddit:
            found[self.query] = f"subreddit:{community} {terms}" if community else terms
        else:
            found[self.query] = query if SITE.search(query) else f"site:reddit.com {terms}"
        if self.period:
            found[self.period] = period
        if self.limit:
            found[self.limit] = limit
        if self.goal:
            place = f"r/{community}" if community else "any subreddit"
            found[self.goal] = f"Reddit threads in {place} where people discuss: {terms}"
        return found


def thread_arguments(tool: str, external_id: str) -> dict[str, Any] | None:
    """How to ask for a thread's text. None if we do not know how with this tool."""
    if tool != DIALOG_TOOL:
        return None
    parameters = {
        "submission_id": external_id,
        "comment_limit": MAX_COMMENTS,
        "comment_sort": "top",
    }
    return {"operation_id": "fetch_comments", "parameters": parameters}


def read_text(answer: list[Any], external_id: str) -> FoundText | None:
    """None if the post is gone, has no text of its own, or another thread was sent."""
    for part in answer:
        data = part.get("data", part) if isinstance(part, dict) else {}
        post = data.get("submission") if isinstance(data, dict) else None
        if not isinstance(post, dict) or post.get("id") != external_id:
            continue
        text = post.get("selftext")
        if not isinstance(text, str) or not text.strip() or text.strip() in GONE:
            return None
        comments = "\n\n".join(comment_texts(data.get("comments")))
        return FoundText(text[:MAX_POST_LENGTH], comments[:MAX_COMMENTS_LENGTH])
    return None


def comment_texts(comments: Any, depth: int = 0) -> Iterator[str]:
    if not isinstance(comments, list) or depth > MAX_DEPTH:
        return
    for comment in comments:
        if not isinstance(comment, dict):
            continue
        body, author = comment.get("body"), comment.get("author")
        if isinstance(body, str) and body.strip() and body.strip() not in GONE:
            # The form of Reddit's own pages, so that cleaning it finds the name everywhere.
            known = isinstance(author, str) and re.fullmatch(r"[\w-]{3,20}", author)
            yield f"{author} \u2022 1h ago\n{body}" if known else body
        yield from comment_texts(comment.get("replies"), depth + 1)


def read_query(query: str) -> tuple[str, str]:
    """The subreddit, if the search is inside one, and the words without Google's extras."""
    inside = COMMUNITY_SEARCH.search(query)
    terms = SITE.sub("", query).strip()
    if inside and terms.startswith("(") and terms.endswith(")"):
        terms = terms[1:-1]
    # "best crm reddit" helps on Google. On Reddit itself the word only gets in the way.
    terms = re.sub(r"\s+reddit$", "", terms, flags=re.IGNORECASE)
    return (inside[1] if inside else ""), terms


def choose_search(tools: list[Tool]) -> SearchCall | None:
    """The tool that searches Reddit best, or None if none of them searches."""
    names = {tool.name for tool in tools}
    if {DIALOG_TOOL, DIALOG_LIST} <= names:
        return SearchCall(DIALOG_TOOL)
    options = [(points, call) for tool in tools for points, call in [rate(tool)] if call]
    return max(options, key=lambda option: option[0])[1] if options else None


def rate(tool: Tool) -> tuple[int, SearchCall | None]:
    name = tool.name.lower()
    properties = tool.input_schema.get("properties")
    if (
        not isinstance(properties, dict)
        or not re.search(r"search|find|query", name)
        or WRITES.search(name)
        or tool.annotations.get("destructiveHint")
        or tool.annotations.get("readOnlyHint") is False
    ):
        return 0, None

    def named(options: tuple[str, ...], *, periods: bool = False) -> str:
        for option in options:
            for given, about in properties.items():
                about = about if isinstance(about, dict) else {}
                if given.lower() == option and (not periods or accepts_periods(about)):
                    return str(given)
        return ""

    call = SearchCall(
        tool.name,
        query=named(QUERY),
        community=named(COMMUNITY),
        period=named(PERIOD, periods=True),
        limit=named(LIMIT),
        goal=named(GOAL),
        searches_reddit="reddit" in name or bool(named(COMMUNITY)),
    )
    required = tool.input_schema.get("required") or []
    filled = {call.query, call.community, call.period, call.limit, call.goal}
    if not call.query or not set(required) <= filled:
        return 0, None
    about_reddit = "reddit" in f"{name} {tool.description.lower()}"
    finds_people = bool(re.search(r"user|comment|subreddits|communit", name))
    points = 8 * call.searches_reddit + 4 * about_reddit + 2 * bool(call.community)
    return points + bool(call.period) - 6 * finds_people, call


def accepts_periods(about: dict[str, Any]) -> bool:
    """Whether "day", "week" and "all" are among its values, as far as it says."""
    allowed = about.get("enum")
    if allowed is None:
        return about.get("type", "string") == "string" and "week" in str(about).lower()
    return isinstance(allowed, list) and {"day", "week", "all"} <= set(map(str, allowed))


def failure(answer: list[Any]) -> str | None:
    """Dialog reports problems inside an answer that looks successful."""
    for part in answer:
        if isinstance(part, dict) and part.get("success") is False:
            return str(part.get("error") or "unknown")
    return None


def read_results(
    answer: list[Any], freshness: Freshness, limit: int, now: datetime | None = None
) -> list[SearchResult]:
    """The Reddit threads in an answer, in its order. Everything else in it is dropped.

    That includes the names of authors, which we must not keep.
    """
    now = now or datetime.now(UTC)
    window = WINDOWS.get(freshness)
    parse = get_adapter(Platform.REDDIT).parse_thread_link
    results: dict[str, SearchResult] = {}
    for found in (item for part in answer for item in candidates(part)):
        link = parse(found["url"])
        if isinstance(link, LinkProblem) or link.thread.external_id in results:
            continue
        date = read_moment(found["date"])
        if window and date and date < now - window - MARGIN:
            continue
        try:
            results[link.thread.external_id] = SearchResult(
                position=len(results) + 1,
                title=found["title"],
                url=found["url"],
                snippet=found["snippet"][:MAX_SNIPPET],
                published_at=date,
            )
        except ValidationError:
            continue
        if len(results) == limit:
            break
    return list(results.values())


def candidates(value: Any, depth: int = 0) -> Iterator[dict[str, Any]]:
    """Everything in the answer that has a Reddit link and a title."""
    if depth > MAX_DEPTH:
        return
    if isinstance(value, str):
        yield from in_text(value)
    elif isinstance(value, list):
        for item in value:
            yield from candidates(item, depth + 1)
    elif isinstance(value, dict):
        fields = {str(key).lower(): item for key, item in value.items()}
        title = first_text(fields, TITLES)
        links = [reddit_link(fields.get(key)) for key in LINKS]
        url = next((link for link in links if link), None)
        if url and title:
            snippet = first_text(fields, SNIPPETS)
            date = next((fields[key] for key in DATES if fields.get(key)), None)
            yield {"url": url, "title": title, "snippet": snippet, "date": date}
            return
        for item in value.values():
            if isinstance(item, (dict, list)):
                yield from candidates(item, depth + 1)


def reddit_link(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    if value.startswith("/r/"):
        return f"https://www.reddit.com{value}"
    return value if LINK_IN_TEXT.fullmatch(value) else None


def first_text(fields: dict[str, Any], names: tuple[str, ...]) -> str:
    return next((v for name in names if isinstance(v := fields.get(name), str) and v.strip()), "")


def in_text(text: str) -> Iterator[dict[str, Any]]:
    """Links in plain text, with the title just before each."""
    start = 0
    for link in LINK_IN_TEXT.finditer(text):
        before = text[start : link.start()]
        start = link.end()
        named = MARKDOWN_TITLE.search(before)
        titles = [named[1]] if named else TITLE_LINE.findall(before)
        if titles:
            url = link[0].rstrip(".,;:*")
            yield {"url": url, "title": titles[-1].strip(" *"), "snippet": "", "date": None}


def read_moment(value: Any) -> datetime | None:
    """Seconds since 1970, or a date in the usual written form."""
    try:
        if isinstance(value, str) and not re.fullmatch(r"\d+(\.\d+)?", value):
            date = datetime.fromisoformat(value)
            return date if date.tzinfo else date.replace(tzinfo=UTC)
        return datetime.fromtimestamp(float(value), UTC)
    except (TypeError, ValueError, OverflowError, OSError):
        return None
