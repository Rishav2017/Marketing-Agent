import pytest

from reach_copilot.platforms import get_adapter
from reach_copilot.platforms.base import LinkProblem, LinkProblemReason, Platform, PublishedStatus
from reach_copilot.policies import ReplyMode
from reach_copilot.providers.metered_search import MAX_QUERY_LENGTH

THREAD_URL = "https://www.reddit.com/comments/1abc23/"

reddit = get_adapter(Platform.REDDIT)


def problem(result):
    assert isinstance(result, LinkProblem)
    assert result.message
    return result.reason


def test_every_platform_has_its_own_adapter():
    assert [get_adapter(platform).platform for platform in Platform] == list(Platform)


def test_what_reddit_allows_and_counts():
    limits = reddit.draft_limits

    assert (limits.min_words, limits.max_words, limits.max_product_mentions) == (80, 250, 1)
    assert limits.plain_text_only
    assert limits.max_characters == 10_000
    assert reddit.reply_statuses == set(PublishedStatus)
    assert reddit.has_upvotes
    terms = reddit.reply_terms(None, in_promotional_thread=False)
    assert terms.mode is ReplyMode.NOT_CONFIRMED
    assert not terms.links_allowed


def test_queries_follow_the_buyer_patterns_in_order():
    assert reddit.search_queries(["crm", "sales tool"], ["Acme"]) == [
        "best crm reddit",
        "best sales tool reddit",
        "Acme alternative reddit",
        "Acme vs",
        "switched from Acme",
    ]


def test_queries_are_trimmed_and_not_repeated():
    keywords = ["  CRM ", "crm", "sales \n tool", "Sales Tool", "", "  "]

    assert reddit.search_queries(keywords, []) == ["best CRM reddit", "best sales tool reddit"]


def test_braces_in_a_keyword_are_kept():
    assert reddit.search_queries(["{0} {x}"], []) == ["best {0} {x} reddit"]


@pytest.mark.parametrize(
    "url",
    [
        "https://www.reddit.com/r/SaaS/comments/1abc23/best_crm/",
        "https://old.reddit.com/r/SaaS/comments/1abc23/best_crm",
        "https://new.reddit.com/r/saas/comments/1abc23/",
        "https://np.reddit.com/r/SaaS/comments/1abc23",
        "https://m.reddit.com/r/SaaS/comments/1abc23/best_crm/",
        "http://reddit.com/r/SaaS/comments/1abc23/best_crm/",
        "https://de.reddit.com/r/SaaS/comments/1abc23/best_crm/",
        "https://pt-br.reddit.com/r/SaaS/comments/1abc23/best_crm/",
        "HTTPS://WWW.REDDIT.COM/r/SAAS/comments/1ABC23/best_crm/",
        "  https://www.reddit.com/r/SaaS/comments/1abc23/best_crm/\n",
        "https://www.reddit.com/r/SaaS/comments/1abc23/best_crm/?utm_source=share&rdt=1#top",
        "https://www.reddit.com/r/SaaS/comments/1abc23/caf%C3%A9_%2F_crm/",
        "https://www.reddit.com/r/SaaS/comments/1abc23/café/",
    ],
)
def test_thread_links_give_one_identity(url):
    link = reddit.parse_thread_link(url)

    assert link.thread.platform == Platform.REDDIT
    assert link.thread.community == "saas"
    assert link.thread.external_id == "1abc23"
    assert link.thread.canonical_url == THREAD_URL
    assert link.comment_id is None


@pytest.mark.parametrize(
    "url",
    [
        "https://redd.it/1abc23",
        "http://www.redd.it/1abc23/?utm_source=share",
        "https://www.reddit.com/comments/1abc23",
        "https://www.reddit.com/gallery/1abc23",
    ],
)
def test_links_without_a_subreddit_are_the_same_thread_with_unknown_community(url):
    full = reddit.parse_thread_link("https://www.reddit.com/r/SaaS/comments/1abc23/best_crm/")

    link = reddit.parse_thread_link(url)

    assert link.thread.community is None
    assert link.thread == full.thread
    assert hash(link.thread) == hash(full.thread)


@pytest.mark.parametrize(
    "path", ["user/Some-User", "u/some-user", "r/u_Some-User"], ids=["user", "u", "r/u_"]
)
def test_profile_posts_do_not_keep_the_username(path):
    link = reddit.parse_thread_link(f"https://www.reddit.com/{path}/comments/1abc23/hello/")

    assert link.thread.community is None
    assert "some-user" not in repr(link).lower()
    assert link.thread.canonical_url == THREAD_URL


@pytest.mark.parametrize(
    "path",
    [
        "r/SaaS/comments/1abc23/best_crm/kx9y8z7/",
        "r/SaaS/comments/1abc23/comment/KX9Y8Z7/?context=3",
        "r/SaaS/comments/1abc23//kx9y8z7",
        "comments/1abc23/_/kx9y8z7/",
    ],
)
def test_comment_links_keep_the_thread_and_the_comment(path):
    url = f"https://www.reddit.com/{path}"
    thread = reddit.parse_thread_link(url)
    comment = reddit.parse_comment_link(url)

    assert thread.thread.canonical_url == THREAD_URL
    assert thread.comment_id == comment.comment_id == "kx9y8z7"
    assert comment.thread == thread.thread
    assert comment.canonical_url == "https://www.reddit.com/comments/1abc23/_/kx9y8z7/"
    assert reddit.parse_comment_link(comment.canonical_url) == comment


def test_a_thread_link_is_not_a_comment_link():
    result = reddit.parse_comment_link("https://www.reddit.com/r/SaaS/comments/1abc23/best_crm/")

    assert problem(result) == LinkProblemReason.NOT_A_COMMENT


@pytest.mark.parametrize("path", ["r/SaaS/s/AbC123xyz", "u/some-user/s/AbC123xyz/?a=b"])
@pytest.mark.parametrize("parse", [reddit.parse_thread_link, reddit.parse_comment_link])
def test_share_links_ask_for_the_full_address(parse, path):
    assert problem(parse(f"https://www.reddit.com/{path}")) == LinkProblemReason.SHARE_LINK


@pytest.mark.parametrize(
    "host",
    [
        "reddit.com.evil.com",
        "evilreddit.com",
        "www.reddit.com@evil.com",
        "user:pw@www.reddit.com",
        "www.reddit.com:443",
        "www.reddit.com:8080",
        "www.reddit.com.",
        "xn--rddit-esa.com",
        "rеddit.com",  # Cyrillic e
        "redd.it.evil.com",
        "i.redd.it",
        "v.redd.it",
    ],
)
def test_other_hosts_are_refused(host):
    result = reddit.parse_thread_link(f"https://{host}/r/SaaS/comments/1abc23/best_crm/")

    assert problem(result) == LinkProblemReason.WRONG_SITE


@pytest.mark.parametrize(
    "url",
    [
        "",
        "not a link",
        "www.reddit.com/r/SaaS/comments/1abc23/",
        "//www.reddit.com/r/SaaS/comments/1abc23/",
        "javascript://www.reddit.com/r/SaaS/comments/1abc23/",
        "ftp://www.reddit.com/r/SaaS/comments/1abc23/",
        "https:///r/SaaS/comments/1abc23/",
        "https://[www.reddit.com/r/SaaS/comments/1abc23/",
        "https://evil.com\\@www.reddit.com/r/SaaS/comments/1abc23/",
        "https://www.reddit.com/r/SaaS/com\nments/1abc23/",
        "https://www.reddit.com/r/SaaS/comments/1abc23/\x00",
        "https://www.reddit.com/r/SaaS/comments/1abc23/" + "a" * 3000,
    ],
)
def test_malformed_links_are_refused(url):
    assert problem(reddit.parse_thread_link(url)) == LinkProblemReason.MALFORMED


@pytest.mark.parametrize(
    "url",
    [
        "https://www.reddit.com",
        "https://www.reddit.com/r/SaaS/",
        "https://www.reddit.com/user/some-user/",
        "https://www.reddit.com/r/SaaS/comments/",
        "https://www.reddit.com/r/SaaS/comments/not-an-id/",
        "https://www.reddit.com/r/SaaS/comments/1abc23/best_crm/not-an-id/",
        "https://www.reddit.com/r/SaaS/comments/1abc23/best_crm/kx9y8z7/extra",
        "https://www.reddit.com/r/bad-name/comments/1abc23/",
        "https://www.reddit.com/r/SaaS/wiki/comments/1abc23/",
        "https://redd.it/",
        "https://redd.it/r/SaaS",
    ],
)
def test_reddit_pages_that_are_not_threads_are_refused(url):
    assert problem(reddit.parse_thread_link(url)) == LinkProblemReason.NOT_A_THREAD


@pytest.mark.parametrize(
    "text",
    [
        "SaaS",
        " r/SaaS ",
        "/r/saas/",
        "R/SAAS",
        "reddit.com/r/SaaS",
        "https://www.reddit.com/r/SaaS/",
        "http://old.reddit.com/r/saas/new?sort=x",
        "https://de.reddit.com/r/saas?utm=1",
        "https://www.reddit.com/r/SaaS/comments/abc123/title/",
    ],
)
def test_subreddits_have_one_spelling(text):
    assert reddit.parse_community(text) == "saas"


@pytest.mark.parametrize(
    "text",
    [
        "",
        "r/",
        "a",
        "x" * 22,
        "two words",
        "saas\nother",
        "sa-as",
        "_saas",
        "caf\u00e9s",
        "r/all",
        "u/someone",
        "r/u_someone",
        "https://www.reddit.com/",
        "https://www.reddit.com/r/",
        "https://www.reddit.com/user/someone",
        "https://example.com/r/saas",
        "https://reddit.com.example.com/r/saas",
        "https://me@www.reddit.com/r/saas",
        "https://www.reddit.com/r/saas/" + "x" * 3000,
    ],
)
def test_other_texts_are_not_subreddits(text):
    problem = reddit.parse_community(text)

    assert isinstance(problem, LinkProblem)
    assert problem.reason == LinkProblemReason.NOT_A_COMMUNITY


def test_a_community_is_searched_for_a_few_keywords_at_once():
    keywords = ["crm", "sales  tool", "CRM", "-spam", "OR", 'say "hi"', " "]
    query = 'site:reddit.com/r/{} (crm OR "sales tool" OR "-spam" OR "OR" OR "say hi")'
    assert reddit.community_queries(["saas", "startups"], keywords) == {
        "saas": query.format("saas"),
        "startups": query.format("startups"),
    }
    assert reddit.community_queries(["saas"], []) == {}
    assert reddit.community_queries([], ["crm"]) == {}
    assert reddit.is_community_query(query)
    assert not reddit.is_community_query("best crm reddit")


@pytest.mark.parametrize(
    ("keywords", "joined"),
    [
        ([f"word{n}" for n in range(100)], 8),
        ([f"{n:02}" + "x" * 98 for n in range(100)], 4),
        ([f"{n} b c d e f" for n in range(100)], 4),
    ],
)
def test_a_community_search_stays_within_every_limit(keywords, joined):
    [query] = reddit.community_queries(["a" * 21], keywords).values()
    assert len(query) <= MAX_QUERY_LENGTH
    assert len(query.split()) <= 32
    assert query.count(" OR ") + 1 == joined
