"""Chooses which links on a website are worth reading, and in what order."""

import re

import httpx2

USEFUL_WORDS = [
    {"about", "company", "mission", "story"},
    {"product", "products", "platform", "solutions", "services", "overview"},
    {"feature", "features", "integrations", "usecases", "customers"},
    {"pricing", "price", "prices", "plans"},
    {"faq", "faqs", "questions"},
    {"docs", "documentation", "help", "support", "guide", "guides", "how"},
]
LESS_USEFUL = {"blog", "news", "press", "careers", "jobs", "legal", "privacy", "terms", "tag"}
SKIPPED_SEGMENTS = set(
    "login logout signin signout signup register account myaccount auth oauth password "
    "forgotpassword resetpassword cart basket checkout wishlist admin wpadmin wplogin "
    "cdncgi wpjson feed".split()
)
FILE_ENDING = re.compile(
    r"\.(?:avif|bmp|css|csv|dmg|docx?|eot|exe|gif|gz|ico|jpe?g|js|json|mov|mp[34]|pdf|png|pptx?"
    r"|rss|svg|tar|tiff?|ttf|txt|webm|webp|woff2?|xlsx?|xml|zip)$"
)
TRACKING = re.compile(r"utm_|fbclid$|gclid$|msclkid$|mc_[ce]id$|ref$")


def site_of(url: httpx2.URL) -> str:
    """www.example.com and example.com are the same website."""
    return url.raw_host.decode("ascii").removeprefix("www.")


def page_key(url: httpx2.URL) -> str:
    """The same for every address that is almost certainly the same page."""
    path = re.sub(r"/index\.(?:html?|php)$", "/", url.path).rstrip("/")
    query = sorted(item for item in url.params.multi_items() if not TRACKING.match(item[0]))
    return f"{site_of(url)}{path}?{query}"


def is_skipped(url: httpx2.URL) -> bool:
    return bool(FILE_ENDING.search(url.path.lower())) or any(
        re.sub(r"\.\w+$|[-_]", "", segment) in SKIPPED_SEGMENTS for segment in _segments(url)
    )


def usefulness(url: httpx2.URL) -> tuple[int, int, int]:
    """Sorts the home page first, then useful pages, shallow ones before deep ones."""
    segments = _segments(url)
    if not segments:
        return (0, 0, 0)
    words = {word for segment in segments for word in re.split(r"[^a-z0-9]+", segment)}
    words |= {re.sub(r"[-_]", "", segment) for segment in segments}
    if words & LESS_USEFUL:
        return (3, len(segments), 0)
    for position, useful in enumerate(USEFUL_WORDS):
        if words & useful:
            return (1, len(segments), position)
    return (2, len(segments), 0)


def _segments(url: httpx2.URL) -> list[str]:
    return [segment for segment in url.path.lower().split("/") if segment]
