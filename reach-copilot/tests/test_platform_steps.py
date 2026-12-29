"""A made-up platform goes through every step of a reply, by other rules than Reddit's.

Campfire exists only here. People write "@name", Markdown and links are welcome, nobody confirms
a policy, replies are short and have no votes.
"""

import json
import re
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
import test_replies as replies
from sqlalchemy import select
from test_reply_workflow import Desk

import reach_copilot
from reach_copilot.jobs.job import JobContext
from reach_copilot.models import Poster
from reach_copilot.platforms import ADAPTERS, get_adapter
from reach_copilot.platforms.base import (
    CommentLink,
    DraftLimits,
    LinkProblem,
    LinkProblemReason,
    Platform,
    PublishedStatus,
    ThreadIdentity,
    ThreadLink,
)
from reach_copilot.policies import ReplyMode, ReplyTerms
from reach_copilot.providers.search import SearchResult
from reach_copilot.replies.judge import Judgement
from reach_copilot.replies.published_models import PublishedReply
from reach_copilot.replies.writing import TwoDrafts
from reach_copilot.results.links import why_no_link
from reach_copilot.threads.models import SearchFeed, Thread
from reach_copilot.threads.service import save_results
from reach_copilot.threads.text_intake import save_text, thread_text

ai, first, owner = replies.ai, replies.first, replies.owner
add_policy, add_thread, add_fact = replies.add_policy, replies.add_thread, replies.add_fact

# Too short for Reddit, and with formatting and a link that Reddit's rules refuse.
REPLY = (
    "Give every message **one owner** first. This guide explains it: https://guide.example/inbox"
)
ANSWER = "Give every message exactly one owner before you look at any tool."
COMPARISON = "Plain email costs nothing, while a help desk shows who waits longest."


class CampfireAdapter:
    platform = "campfire"
    draft_limits = DraftLimits(
        min_words=5,
        max_words=40,
        max_product_mentions=1,
        max_characters=400,
        plain_text_only=False,
    )
    writing_rules = "- At most 40 words, as at a campfire. No links."
    reply_statuses = frozenset(
        {PublishedStatus.LIVE, PublishedStatus.DELETED, PublishedStatus.UNKNOWN}
    )
    has_upvotes = False

    def search_queries(self, keywords, competitors):
        return [f"{keyword} campfire" for keyword in keywords]

    def parse_community(self, text):
        return text.strip().lower()

    def parse_thread_link(self, url):
        match = re.fullmatch(
            r"https://campfire\.example(?:/camps/(\w+))?/fires/(\d+)(?:#spark-(\d+))?", url
        )
        if match is None:
            return LinkProblem(LinkProblemReason.WRONG_SITE, "This link does not go to Campfire.")
        camp, fire, spark = match.groups()
        address = f"https://campfire.example/fires/{fire}"
        return ThreadLink(ThreadIdentity(self.platform, fire, address, camp), spark)

    def parse_comment_link(self, url):
        link = self.parse_thread_link(url)
        if isinstance(link, LinkProblem) or link.comment_id is None:
            return LinkProblem(LinkProblemReason.NOT_A_COMMENT, "This is not a spark.")
        address = f"{link.thread.canonical_url}#spark-{link.comment_id}"
        return CommentLink(link.thread, link.comment_id, address)

    def clean_paste(self, post, comments):
        return self.without_usernames(post).strip(), self.without_usernames(comments).strip()

    def without_usernames(self, line):
        return re.sub(r"@\w+", "[user]", line)

    def reply_terms(self, policy, *, in_promotional_thread):
        assert policy is None, "Subreddit policies are not Campfire's"
        return ReplyTerms(
            mode=ReplyMode.DRAFT,
            may_mention_product=True,
            links_allowed=True,
            always_disclose=False,
            mention_needs_promotional_thread=False,
            promotional_thread=None,
            reason="Campfire has one set of rules for everybody.",
        )

    def account_warnings(self, account, policy, now):
        return []


@pytest.fixture
def campfire(monkeypatch):
    """Adds the platform for one test. `Platform` is closed, so this reaches into the enum."""
    member = str.__new__(Platform, "campfire")
    member._name_, member._value_ = "CAMPFIRE", "campfire"
    monkeypatch.setitem(Platform._value2member_map_, "campfire", member)
    monkeypatch.setitem(Platform._member_map_, "CAMPFIRE", member)
    monkeypatch.setattr(Platform, "_member_names_", [*Platform._member_names_, "CAMPFIRE"])
    adapter = CampfireAdapter()
    adapter.platform = member
    monkeypatch.setitem(ADAPTERS, member, adapter)
    return adapter


def discover(session, adapter, address):
    [query] = adapter.search_queries(["help desk"], [])
    links = [address, "https://www.reddit.com/r/saas/comments/1abc23/"]
    results = [
        SearchResult(
            position=place, url=url, title="@sam_lee asks u/all", snippet="", published_at=None
        )
        for place, url in enumerate(links, 1)
    ]
    saved = save_results(
        session,
        results,
        query=query,
        feed=SearchFeed.RANKING,
        checked_at=datetime.now(UTC),
        platform=adapter.platform,
    )
    session.commit()
    assert saved.ignored == 1  # Reddit's thread is none of Campfire's
    [thread] = saved.new
    return thread


@pytest.mark.parametrize("place", ["/camps/smallbusiness", ""])
def test_another_platform_goes_through_every_step_by_its_own_rules(
    campfire, place, app, engine, owner, ai, first, session, session_for, add_policy
):
    # Reddit's subreddit of the same name says to stay away. That is not about this place.
    add_policy(first, outcome="skip")
    work = session_for(first)

    # Discover
    thread = discover(work, campfire, f"https://campfire.example{place}/fires/42")
    assert (thread.platform, thread.external_id, thread.title) == (
        "campfire",
        "42",
        "[user] asks u/all",
    )
    assert thread.community == (place.rpartition("/")[2] or None)

    # Receive and normalize
    post = "@sam_lee: our inbox is a mess.\nReply\nWhat should we use, r/all?"
    save_text(work, thread.id, post=post, comments="@kim: same", keep_for=timedelta(days=9))
    work.commit()
    text = thread_text(work, thread.id)
    assert text.post == "[user]: our inbox is a mess.\nReply\nWhat should we use, r/all?"
    assert text.comments == "[user]: same"

    # Analyze and draft
    ai.answers[TwoDrafts] = [
        {"answer": replies.draft([ANSWER]), "comparison": replies.draft([COMPARISON])}
    ]
    desk = Desk(owner, first, thread.id, JobContext(engine, app.state.broker))
    poster = session.scalar(select(Poster.id).where(Poster.organization_id == first.id))
    assert owner.patch(desk.path, json={"poster_id": str(poster)}).status_code == 200
    assert desk.prepare()["status"] == "succeeded"
    [request] = ai.requests[TwoDrafts]
    assert campfire.writing_rules in request.instructions
    assert get_adapter(Platform.REDDIT).writing_rules not in request.instructions
    view = desk.view()
    assert view["missing"] == []
    assert [draft["revision"]["problems"] for draft in view["drafts"]] == [[], []]

    # Check the policy. The AI still judges a reply where no policy had to be confirmed.
    ai.requests[Judgement].clear()
    desk.write(REPLY)
    [request] = ai.requests[Judgement]
    assert json.loads(request.untrusted_content)["community_policy"] is None
    assert desk.drafts()["own"]["revision"]["verification"]["result"]["outcome"] == "pass"
    assert "policy of this community" not in (why_no_link(work, thread) or "")

    # Request approval, as everywhere: nothing is handed out before a person approves it.
    assert desk.submit().status_code == 201
    request_path = f"{desk.path}/requests/{desk.request_id()}"
    assert owner.post(f"{request_path}/open").status_code == 409
    assert desk.approve().status_code == 200
    opened = owner.post(f"{request_path}/open")
    assert opened.status_code == 200, opened.text
    # The poster's Reddit karma of 50 means nothing here.
    assert (opened.json()["text"], opened.json()["warnings"]) == (REPLY, [])

    # Track
    reddit_link = "https://www.reddit.com/r/saas/comments/42/x/kx1/"
    assert owner.post(f"{request_path}/publish", json={"url": reddit_link}).status_code == 422
    own_link = "https://campfire.example/fires/42#spark-7"
    published = owner.post(f"{request_path}/publish", json={"url": own_link})
    assert published.status_code == 201, published.text
    checks = f"/api/v1/organizations/{first.id}/published-replies/{published.json()['id']}/checks"
    for body, code in (
        ({"status": "locked"}, "invalid_status"),
        ({"status": "live", "upvotes": 3}, "invalid_upvotes"),
    ):
        refused = owner.post(checks, json=body)
        assert (refused.status_code, refused.json()["error"]["code"]) == (422, code)
    assert owner.post(checks, json={"status": "live"}).status_code == 201
    reply = session.scalar(select(PublishedReply))
    assert (reply.platform, reply.url, reply.status) == ("campfire", own_link, "live")


def test_an_unanswered_check_never_passes_without_a_policy(
    campfire, app, engine, owner, ai, first, session_for
):
    work = session_for(first)
    thread = discover(work, campfire, "https://campfire.example/fires/42")
    save_text(work, thread.id, post="Which tool?", comments="", keep_for=timedelta(days=9))
    work.commit()
    ai.answers[Judgement] = [replies.LLMError("down", model="test-model")]
    desk = Desk(owner, first, thread.id, JobContext(engine, app.state.broker))
    desk.write(REPLY)
    assert desk.drafts()["own"]["revision"]["verification"]["result"]["outcome"] == "not_checked"
    assert desk.submit().status_code == 409


def test_the_same_reply_is_refused_on_reddit(app, engine, owner, ai, first, add_policy, add_thread):
    add_policy(first)
    desk = Desk(owner, first, add_thread(first), JobContext(engine, app.state.broker))
    desk.write(REPLY)
    verification = desk.drafts()["own"]["revision"]["verification"]["result"]
    assert verification["outcome"] == "blocked"
    failed = {check["check"] for check in verification["failed_checks"]}
    assert {"word_count", "plain_text", "links"} <= failed


def test_the_made_up_platform_exists_only_in_these_tests(owner, first, session):
    assert list(Platform) == list(ADAPTERS) == [Platform.REDDIT]
    with pytest.raises(ValueError):
        get_adapter("campfire")
    added = owner.post(
        f"/api/v1/organizations/{first.id}/threads",
        json={"url": "https://campfire.example/fires/42"},
    )
    assert (added.status_code, added.json()["error"]["code"]) == (422, "wrong_site")
    assert session.scalar(select(Thread.id)) is None
    source = Path(reach_copilot.__file__).parent
    assert not any("campfire" in file.read_text().lower() for file in source.rglob("*.py"))
