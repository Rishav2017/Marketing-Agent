import time

import pytest

from reach_copilot.visibility.citations import read_sources
from reach_copilot.visibility.measures import Sample, measure
from reach_copilot.visibility.mentions import TrackedName, find_mentions
from reach_copilot.visibility.names import with_short_form


def is_mentioned(text, name, *aliases):
    [mention] = find_mentions(text, [TrackedName(name, aliases)])
    return mention.mentioned


@pytest.mark.parametrize(
    ("text", "name"),
    [
        ("Try Acme.", "Acme"),
        ("**ACME**, among others", "Acme"),
        ("I like Acme\u2019s pricing", "Acme"),
        ("Use hubspot for this", "HubSpot"),
        ("Hub Spot is popular", "HubSpot"),
        ("(helpscout)", "Help Scout"),
        ("Help-Scout or\nothers", "Help Scout"),
        ("Yahoo! is old", "Yahoo!"),
        ("Pick monday.com.", "monday.com"),
        ("AT&T and others", "at&t"),
        ("Nescafe is coffee", "Nescafé"),
        ("C++ is fast", "C++"),
        ("आप ज़ोहो देखें", "ज़ोहो"),
        ("[Acme](https://other.example/) is good", "Acme"),
        # Everyday words
        ("Linear is a good tracker", "Linear"),
        ("1. **Linear** - fast", "Linear"),
        ("- Front: a shared inbox", "Front"),
        ("Many teams use Front for email", "Front"),
        ("We moved to Linear", "linear"),
        ("You could shop at Best Buy today", "Best Buy"),
    ],
)
def test_names_are_found(text, name):
    assert is_mentioned(text, name)


@pytest.mark.parametrize(
    ("text", "name"),
    [
        ("Acmeology and MacAcme", "Acme"),
        ("Acme2 is something else", "Acme"),
        ("harvest the crops", "Harvest"),
        ("it is on deck", "OnDeck"),
        ("see https://acme.com/Acme for more", "Acme"),
        ("write to hi@acme.com or notacme.com", "acme.com"),
        ("C++ and C# are languages", "C"),
        ("", "Acme"),
        # Everyday words
        ("a linear process, in front of you", "Linear"),
        ("Good news.\nLinear regression is a method", "Linear"),
        ("Front desk software helps", "Front"),
        ("Front-end frameworks", "Front"),
        ("the best buy for teams", "Best Buy"),
    ],
)
def test_other_words_are_not_names(text, name):
    assert not is_mentioned(text, name)


def test_aliases_count_and_the_order_is_kept():
    names = [
        TrackedName("Acme Suite", ("Acme", "acme.io")),
        TrackedName("Rival"),
        TrackedName("X1"),
    ]

    found = find_mentions("Rival first, then acme.io and Rival again.", names)

    assert [(mention.name, mention.position) for mention in found] == [
        ("Acme Suite", 2),
        ("Rival", 1),
        ("X1", None),
    ]


def test_a_longer_name_hides_the_shorter_one_inside_it():
    names = [TrackedName("Zoho"), TrackedName("Zoho Desk")]

    assert [m.position for m in find_mentions("Try Zoho Desk.", names)] == [None, 1]
    assert [m.position for m in find_mentions("Zoho Desk is made by Zoho.", names)] == [2, 1]


def test_company_endings_are_optional():
    assert with_short_form("Acme, Inc.") == ("Acme, Inc.", "Acme")
    assert with_short_form("Acme Pvt. Ltd.") == ("Acme Pvt. Ltd.", "Acme")
    assert with_short_form("Limited") == ("Limited", "Limited")


# Sources


def test_sources_are_matched_by_domain_and_thread():
    sources = read_sources(
        [
            "https://www.acme.com/pricing?utm_source=chatgpt.com&plan=a#top",
            "https://acme.com.evil.example/",
            "https://docs.acme.com/",
            "https://old.reddit.com/r/SaaS/comments/ABC123/some_title/?utm_source=x",
            "https://www.reddit.com/user/someone/comments/abc123/some_title/",
        ],
        "acme.com",
    )

    assert [(source.url, source.domain, source.own_site) for source in sources] == [
        ("https://www.acme.com/pricing?plan=a", "acme.com", True),
        ("https://acme.com.evil.example/", "acme.com.evil.example", False),
        ("https://docs.acme.com/", "docs.acme.com", True),
        ("https://www.reddit.com/comments/abc123/", "old.reddit.com", False),
    ]
    assert (sources[3].thread.external_id, sources[3].thread.community) == ("abc123", "saas")
    assert read_sources(["https://acme.com"], None)[0].own_site is None


def test_unusable_sources_are_left_out():
    bad = [
        "javascript:alert(1)",
        "not a link",
        "https://",
        "https://[bad",
        "https://user:pass@acme.com/",
        "https://acme.com/\x00",
        "https://acme.com/" + "a" * 3000,
        "ftp://acme.com/file",
    ]
    assert read_sources(bad, None) == []


# Numbers


def sample(engine, week, question, brand=None, **competitors):
    status = "failed" if brand is None else "answered"
    found = [{"name": name, "mentioned": value} for name, value in competitors.items()]
    return Sample(engine, week, question, status, brand, None if brand is None else found)


def test_numbers_are_per_engine_and_leave_out_missing_answers():
    chatgpt, gemini = measure(
        [
            sample("chatgpt", "2026-W52", "a", True, Rival=True),
            sample("chatgpt", "2026-W52", "b", False, Rival=True),
            sample("chatgpt", "2026-W52", "c"),
            sample("gemini", "2026-W52", "a"),
        ]
    )

    [week] = chatgpt.weeks
    assert (week.questions, week.answered, week.failed, week.pending) == (3, 2, 1, 0)
    assert (week.brand_mentions, week.mention_rate) == (1, 0.5)
    assert week.share.model_dump() == {"brand_mentions": 1, "all_mentions": 3, "share": 1 / 3}
    assert [(c.name, c.mentions, c.answers) for c in week.competitors] == [("Rival", 2, 2)]
    [missing] = gemini.weeks
    assert (missing.failed, missing.mention_rate, missing.share) == (1, None, None)


def test_change_compares_the_same_questions_and_skips_weeks_without_answers():
    [engine] = measure(
        [
            sample("chatgpt", "2026-W53", "a", True),
            sample("chatgpt", "2026-W53", "b", False),
            sample("chatgpt", "2026-W53", "new", False),
            sample("chatgpt", "2026-W52", "a"),
            sample("chatgpt", "2026-W51", "a", False),
            sample("chatgpt", "2026-W51", "b", False),
            sample("chatgpt", "2026-W51", "gone", True),
        ]
    )

    first, failed, last = engine.weeks
    assert (first.change, failed.change) == (None, None)
    assert last.change.model_dump() == {
        "since_week": "2026-W51",
        "questions": 2,
        "rate_before": 0,
        "rate_now": 0.5,
        "difference": 0.5,
    }


def test_a_competitor_added_later_has_its_own_sample_size():
    [engine] = measure(
        [
            sample("chatgpt", "2026-W53", "a", False, Rival=False),
            sample("chatgpt", "2026-W53", "b", False, Rival=True, Newcomer=True),
        ]
    )

    [newcomer, rival] = engine.weeks[0].competitors
    assert (newcomer.name, newcomer.answers, newcomer.mention_rate) == ("Newcomer", 1, 1)
    assert (rival.name, rival.answers, rival.mention_rate) == ("Rival", 2, 0.5)


def test_a_link_to_a_source_is_a_citation_and_not_a_mention():
    acme = TrackedName("Acme", ("acme.com",))
    link = "https://acme.com/post?utm_source=openai"
    for text in (
        f"Many tools exist. ([acme.com]({link}))",
        f"Many tools exist. ([Acme blog]({link}), [b.example](https://b.example/))",
        f"Many tools exist [acme.com]({link}).",
    ):
        assert not find_mentions(text, [acme])[0].mentioned, text
    for text in (f"Try [Acme]({link}).", f"Try Acme ([acme.com]({link}))."):
        assert find_mentions(text, [acme])[0].mentioned, text


def test_an_answer_that_only_repeats_names_takes_no_more_than_its_length():
    # Comparing each mention with all others took over 5 seconds for this.
    text = "Zoho Desk or Zoho. " * 2_600
    names = [TrackedName("Zoho"), TrackedName("Zoho Desk"), TrackedName("Desk")]

    start = time.process_time()
    found = find_mentions(text, names)

    assert time.process_time() - start < 2
    assert [mention.position for mention in found] == [2, 1, None]
