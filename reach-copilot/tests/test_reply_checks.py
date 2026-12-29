import dataclasses
import json
import random
import time

import pytest

from reach_copilot.platforms import Platform, get_adapter
from reach_copilot.replies.checks import (
    EXPERIENCE_SLOT,
    MAX_CHARACTERS,
    Check,
    CheckStatus,
    Code,
    PolicyAllowance,
    ReplyContext,
    check_reply,
    count_words,
    find_experience_slots,
)

LIMITS = get_adapter(Platform.REDDIT).draft_limits
DISCLOSURE = "I work at Acme Labs, so I'm biased."
ALLOWED = PolicyAllowance(product_mentions=True)
HELP_ONLY = PolicyAllowance()

ADVICE = (
    "Before you pick a tool, write down the three things your support team does most often. "
    "For most small teams that is answering repeat questions, handing a ticket to someone else, "
    "and finding out what was promised last month. Then run a real week through two options "
    "instead of comparing feature lists. Import a few hundred old tickets, because search gets "
    "slow in ways that a trial with five tickets never shows. Watch for per-seat prices too: "
    "they look small until the seasonal staff arrive. The drawback of switching at all is that "
    "saved replies rarely move over cleanly, so plan an afternoon for that."
)
GOOD_REPLY = f"{ADVICE} {DISCLOSURE} We built Zentro for the ticket part."


def context(**changes):
    values = {
        "limits": LIMITS,
        "policy": ALLOWED,
        "product_names": ["Zentro"],
        "product_aliases": ["Zentro Desk"],
        "company_name": "Acme Labs",
        "disclosure": DISCLOSURE,
    }
    return ReplyContext(**values | changes)


def result(check, text, **changes):
    return next(
        line for line in check_reply(text, context(**changes)).results if line.check is check
    )


def marked(line, text):
    return [text[span.start : span.end] for span in line.spans]


def mentions(text, name, **changes):
    """The certain mentions of a product, and the unclear ones, as written in the text."""
    help_only = {"product_names": [name], "product_aliases": [], "policy": HELP_ONLY}
    line = result(Check.PRODUCT_MENTIONS, text, **help_only | changes)
    found = marked(line, text)
    if line.code is Code.POSSIBLE_PRODUCT_MENTION:
        return [], found
    assert line.code in (Code.OK, Code.PRODUCT_NOT_ALLOWED)
    return found, []


# The whole result


def test_a_good_reply_passes_every_check():
    checked = check_reply(GOOD_REPLY, context())
    assert {line.check: line.code for line in checked.results} == dict.fromkeys(Check, Code.OK)
    assert checked.status is CheckStatus.PASS
    assert checked.word_count == count_words(GOOD_REPLY)


def test_the_overall_status_is_the_worst_one():
    advert = GOOD_REPLY + " It is a game changer."
    assert check_reply(advert, context()).status is CheckStatus.NEEDS_REVISION
    linked = advert + " See zentro.com"
    assert check_reply(linked, context()).status is CheckStatus.BLOCKED


def test_policy_allows_nothing_unless_told():
    assert PolicyAllowance() == PolicyAllowance(product_mentions=False, links=False)
    checked = check_reply(GOOD_REPLY, context(policy=PolicyAllowance()))
    assert checked.status is CheckStatus.BLOCKED


# Word count


@pytest.mark.parametrize(
    ("text", "words"),
    [
        ("", 0),
        ("  \n\t ", 0),
        ("Hello, world!", 2),
        ("It's a well-known and/or don’t", 5),
        ("3.5% of 1,000 users on Node.js", 6),
        ("one & two - three • four 🎉 👩‍💻", 4),
        ("before—after", 2),
        ("wait...what", 2),
        ("wait…what -- now", 3),
        ("ze\u200bro width", 2),
        ("non\u00a0breaking\u2003spaces", 3),
        ("Привет, как дела?", 3),
        ("고객 지원 도구를 추천해 주세요", 5),
        ("مرحبا بك في المتجر", 4),
        ("मैं यह उपकरण उपयोग करता हूँ", 6),
        ("cafe\u0301 ole\u0301", 2),
        ("我用这个工具。", 6),
        ("我用Acme做客服", 6),
        ("ツールを使う", 6),
        ("สวัสดี", 2),  # 4 letters and 2 marks
        (f"I did it. {EXPERIENCE_SLOT} Then I left.", 6),
    ],
)
def test_words_are_counted_as_a_person_would(text, words):
    assert count_words(text) == words


@pytest.mark.parametrize(
    ("words", "code"),
    [
        (0, Code.EMPTY),
        (1, Code.TOO_FEW_WORDS),
        (79, Code.TOO_FEW_WORDS),
        (80, Code.OK),
        (250, Code.OK),
        (251, Code.TOO_MANY_WORDS),
    ],
)
def test_word_limits(words, code):
    assert result(Check.WORD_COUNT, "word " * words).code is code


def test_an_unfilled_slot_does_not_count_towards_the_minimum():
    text = "word " * 78 + EXPERIENCE_SLOT
    assert result(Check.WORD_COUNT, text).message == ("This reply has 78 words. Write at least 80.")


# Plain text


@pytest.mark.parametrize(
    "text",
    [
        "This is **bold** here",
        "This is *important* here",
        "Use __this__ one",
        "Use _this_ one",
        "Run `make test` first",
        "```\ncode\n```",
        "# Heading\ntext",
        "text\n## Heading",
        "> quoted words",
        "- one\n- two",
        "* one\n* two",
        "[a site](https://example.com)",
        "![picture](x.png)",
        "~~gone~~",
        "one\n\n---\n\ntwo",
        "a | b\n--- | ---\n1 | 2",
        "This is <b>bold</b>",
        'See <a href="x">this</a>',
        "one<br/>two",
        "Tom &amp; Jerry",
        "<!-- hidden -->",
    ],
)
def test_formatting_needs_revision(text):
    line = result(Check.PLAIN_TEXT, text)
    assert (line.status, line.code) == (CheckStatus.NEEDS_REVISION, Code.FORMATTING)
    assert line.spans


@pytest.mark.parametrize(
    "text",
    [
        "2 * 3 * 4 is 24, and 5*3*2 is 30",
        "set my_long_name and other_long_name",
        "1. Export the list\n2. Import it",
        "- just one aside",
        "under 5 < 6 and 7 > 6",
        "I <3 this",
        "Tom & Jerry; R&D",
        "What the f*** is that",
        "We're #1 and issue #42",
        "a List<String> of names",
        "if a<b and c>d",
        "around ~5 to ~10",
        "that is fine [sic] (really)",
        "• one\n• two",
        "first — second",
    ],
)
def test_plain_text_passes(text):
    assert result(Check.PLAIN_TEXT, text).code is Code.OK


def test_formatting_is_allowed_where_the_platform_allows_it():
    limits = dataclasses.replace(LIMITS, plain_text_only=False)
    assert result(Check.PLAIN_TEXT, "**bold**", limits=limits).code is Code.OK


def test_the_formatting_is_marked():
    text = "🎉 This is **bold** here"
    assert marked(result(Check.PLAIN_TEXT, text), text) == ["**bold**"]


# Links


@pytest.mark.parametrize(
    ("text", "link"),
    [
        ("see https://example.com/a?b=c now", "https://example.com/a?b=c"),
        ("see HTTP://EXAMPLE.COM", "HTTP://EXAMPLE.COM"),
        ("see hxxps://example.com", "hxxps://example.com"),
        ("see http://localhost:3000", "http://localhost:3000"),
        ("see www.example.museum", "www.example.museum"),
        ("see example.com.", "example.com"),
        ("see example.com.Then go", "example.com"),
        ("see app.example.co.uk/pricing now", "app.example.co.uk/pricing"),
        ("(example.io)", "example.io"),
        ("write to me@example.com", "example.com"),
        ("see exam\u200bple.com", "exam\u200bple.com"),
        ("see ехаmple.соm", "ехаmple.соm"),  # Cyrillic letters
        ("see ｅｘａｍｐｌｅ．ｃｏｍ", "ｅｘａｍｐｌｅ．ｃｏｍ"),
        ("see example。com", "example。com"),
        ("see пример.рф", "пример.рф"),
        ("see example dot com", "example dot com"),
        ("see Example DOT com slash pricing", "Example DOT com"),
        ("see example[.]com", "example[.]com"),
        ("see example (dot) io", "example (dot) io"),
        ("see example . com", "example . com"),
        ("see notion.so/page", "notion.so/page"),
        ("see app.example.store", "app.example.store"),
    ],
)
def test_links_are_blocked(text, link):
    line = result(Check.LINKS, text)
    assert (line.status, line.code) == (CheckStatus.BLOCKED, Code.LINK_NOT_ALLOWED)
    assert marked(line, text) == [link]


@pytest.mark.parametrize(
    ("text", "link"),
    [
        ("we use notion.so", "notion.so"),
        ("run setup.sh first", "setup.sh"),
        ("see example .com", "example .com"),
        ("see example. com", "example. com"),
    ],
)
def test_possible_links_need_revision(text, link):
    line = result(Check.LINKS, text)
    assert (line.status, line.code) == (CheckStatus.NEEDS_REVISION, Code.POSSIBLE_LINK)
    assert marked(line, text) == [link]


@pytest.mark.parametrize(
    "text",
    [
        "Node.js, Next.js and ASP.NET",
        "open README.md or main.py",
        "e.g. this, i.e. that, the U.S.A.is too",
        "version 3.5 or 1.2.3 costs $4.99",
        "It works.So I kept it.It is great",
        "during the dot com bubble",
        "a failed dot com startup",
        "I bought a .com domain",
        "connect the dot in the corner",
        "wait...what",
        "ask in r/smallbusiness or u/someone",
        "yes/no and 24/7",
    ],
)
def test_ordinary_text_is_not_a_link(text):
    assert result(Check.LINKS, text).code is Code.OK


def test_links_pass_where_the_policy_allows_them():
    policy = PolicyAllowance(links=True)
    assert result(Check.LINKS, "see https://example.com", policy=policy).code is Code.OK


def test_a_product_named_like_a_domain_is_a_mention_and_not_a_link():
    text = "we use Monday.com a lot"
    changes = {"product_names": ["Monday.com"], "product_aliases": []}
    assert result(Check.LINKS, text, **changes).code is Code.OK
    assert mentions(text, "Monday.com") == (["Monday.com"], [])
    # Anything more than the bare name is a link, and an alias does not open the door.
    assert result(Check.LINKS, "see monday.com/pricing", **changes).code is Code.LINK_NOT_ALLOWED
    alias = {"product_names": ["Zentro"], "product_aliases": ["zentro.com"]}
    assert result(Check.LINKS, "see zentro.com", **alias).code is Code.LINK_NOT_ALLOWED


# Product mentions


@pytest.mark.parametrize(
    "written",
    [
        "Zentro",
        "zentro",
        "ZENTRO",
        "Zentro's",
        "Zentro’s",
        "zentros",
        "(Zentro)",
        "@zentro",
        "#zentro",
        "Zentro™",
        "Zen\u200btro",
        "Z\u00adentro",
        "Zеntrо",  # Cyrillic е and о
        "Ｚｅｎｔｒｏ",
        "𝐙𝐞𝐧𝐭𝐫𝐨",
        "Zëntró",
        "Zen-tro",
        "Z.e.n.t.r.o",
        "Z e n t r o",
        "ZentroApp",
        "MyZentro",
        "Zentro2",
        "zentro_team",
        "用Zentro做",
    ],
)
def test_a_product_is_found_however_it_is_written(written):
    certain, unclear = mentions(f"we use {written} here", "Zentro")
    assert len(certain) == 1 and not unclear


@pytest.mark.parametrize("written", ["zentrology", "bizentro", "zen", "zen tro", "Zen. Trow"])
def test_other_words_are_not_the_product(written):
    assert mentions(f"we use {written} here", "Zentro") == ([], [])


@pytest.mark.parametrize(
    ("name", "text", "found"),
    [
        ("Acme CRM", "we use AcmeCRM", ["AcmeCRM"]),
        ("Acme CRM", "we use acme-crm", ["acme-crm"]),
        ("Acme CRM", "we use Acme\nCRM", ["Acme\nCRM"]),
        ("Acme CRM", "we use A c m e  C R M", ["A c m e  C R M"]),
        ("Acme CRM", "we use Acme", []),
        ("HubSpot", "we use Hub Spot", ["Hub Spot"]),
        ("HubSpot", "we use hubspot", ["hubspot"]),
        ("C++", "we use C++ and vitamin C", ["C++"]),
        ("R&D", "our R&D and rd", ["R&D"]),
        ("AT&T", "AT&T, ATT, look at T", ["AT&T", "ATT"]),
        ("Yahoo!", "we use Yahoo daily", ["Yahoo"]),
        ("飞书", "我们用飞书很好", ["飞书"]),
        ("노션", "우리는 노션을 써요", ["노션"]),
        ("Яндекс", "мы любим яндекс", ["яндекс"]),
        ("एक्मे", "हम एक्मे चलाते", ["एक्मे"]),
        ("🦊", "we use 🦊 here", ["🦊"]),
        ("Its", "it's fine and it’s good", []),
        ("", "anything", []),
        (" \u200b ", "anything", []),
        (".*", "anything", []),
    ],
)
def test_unusual_names(name, text, found):
    assert mentions(text, name) == (found, [])


def test_a_joined_name_written_as_small_words_is_unclear():
    assert mentions("it is linked in the docs", "LinkedIn") == ([], ["linked in"])


@pytest.mark.parametrize(
    ("name", "text", "certain", "unclear"),
    [
        ("Front", "I asked at the front desk", [], []),
        ("Front", "we moved to Front last year", ["Front"], []),
        ("Front", "it was great. Front handles it", [], ["Front"]),
        ("Front", "Front handles it", [], ["Front"]),
        ("Front", "options:\n- Front\n", [], ["Front"]),
        ("Front", "DO NOT STAND IN FRONT OF IT", [], ["FRONT"]),
        ("Front", "ask @front about it", ["front"], []),
        ("Front", "see front.com for it", ["front"], []),
        ("Help Desk", "call the help desk", [], []),
        ("Help Desk", "Help Desk is ours", ["Help Desk"], []),
        ("Monday", "I start on Monday", [], ["Monday"]),
    ],
)
def test_everyday_words_count_only_when_written_like_a_name(name, text, certain, unclear):
    assert mentions(text, name) == (certain, unclear)


def test_the_organization_can_say_that_its_name_is_an_everyday_word():
    text = "the trellis in my garden"
    assert mentions(text, "Trellis")[0] == ["trellis"]
    assert mentions(text, "Trellis", everyday_names=frozenset({"trellis"})) == ([], [])


@pytest.mark.parametrize(
    ("text", "code", "status"),
    [
        ("no names", Code.OK, CheckStatus.PASS),
        ("try Zentro", Code.OK, CheckStatus.PASS),
        ("try Zentro Desk", Code.OK, CheckStatus.PASS),
        (f"try Zentro. {DISCLOSURE}", Code.OK, CheckStatus.PASS),
        ("Zentro and zentro", Code.TOO_MANY_PRODUCT_MENTIONS, CheckStatus.BLOCKED),
        ("Zentro and Zentro Desk", Code.TOO_MANY_PRODUCT_MENTIONS, CheckStatus.BLOCKED),
        ("Acme Labs makes Zentro", Code.OK, CheckStatus.PASS),
    ],
)
def test_the_product_may_be_named_once(text, code, status):
    line = result(Check.PRODUCT_MENTIONS, text)
    assert (line.code, line.status) == (code, status)


@pytest.mark.parametrize(
    ("text", "code"),
    [
        ("plain help", Code.OK),
        (DISCLOSURE, Code.OK),
        ("try Zentro", Code.PRODUCT_NOT_ALLOWED),
        ("see what Acme Labs makes", Code.COMPANY_NOT_ALLOWED),
        (f"{DISCLOSURE} Look up Acme Labs.", Code.COMPANY_NOT_ALLOWED),
    ],
)
def test_nothing_is_named_where_mentions_are_not_allowed(text, code):
    assert result(Check.PRODUCT_MENTIONS, text, policy=HELP_ONLY).code is code


def test_a_disclosure_naming_the_product_is_not_an_extra_mention_but_a_second_copy_is():
    changes = {"disclosure": "I build Zentro.", "product_aliases": []}
    once = "I build Zentro. Try Zentro."
    assert result(Check.PRODUCT_MENTIONS, once, **changes).code is Code.OK
    twice = f"{once} I build Zentro."
    line = result(Check.PRODUCT_MENTIONS, twice, **changes)
    assert line.code is Code.TOO_MANY_PRODUCT_MENTIONS
    assert [span.start for span in line.spans] == [20, 36]


def test_an_unclear_word_matters_only_when_it_would_break_the_limit():
    changes = {"product_names": ["Front"], "product_aliases": []}
    one = result(Check.PRODUCT_MENTIONS, "Front works.", **changes)
    two = result(Check.PRODUCT_MENTIONS, "Front works. We like Front.", **changes)
    assert one.code is Code.OK
    assert (two.code, two.status) == (Code.POSSIBLE_PRODUCT_MENTION, CheckStatus.NEEDS_REVISION)


def test_one_link_counts_as_one_mention():
    text = "see https://zentro.com/zentro"
    assert mentions(text, "Zentro") == (["zentro"], [])


# Disclosure


@pytest.mark.parametrize(
    "disclosure",
    [
        DISCLOSURE,
        "i work at acme labs so I’m biased",
        "I WORK AT ACME LABS,\n so Im biased!",
        "Full disclosure: I work at Acme Labs, so I'm biased, but still.",
    ],
)
def test_the_disclosure_is_recognized(disclosure):
    assert result(Check.DISCLOSURE, f"Try Zentro. {disclosure}").code is Code.OK


@pytest.mark.parametrize(
    "text",
    [
        "Try Zentro.",
        "Acme Labs does this.",
        "Acme's is fine. " + "Try zentro.com",
        "Try Zentro. I work at Acme Labs.",
        "Try Zentro. I work at Acme Labs, so I'm not biased.",
        "Try Zentro. Disclosure: biased.",
    ],
)
def test_naming_the_product_or_company_without_the_disclosure_is_blocked(text):
    line = result(Check.DISCLOSURE, text)
    assert (line.code, line.status) == (Code.DISCLOSURE_MISSING, CheckStatus.BLOCKED)
    assert DISCLOSURE in line.message
    assert line.spans


def test_no_disclosure_is_needed_when_nothing_is_named():
    assert result(Check.DISCLOSURE, ADVICE).code is Code.OK
    assert result(Check.DISCLOSURE, ADVICE, disclosure=None).code is Code.OK


@pytest.mark.parametrize("disclosure", [None, "", "  ", "...", "\u200b"])
def test_a_publisher_without_a_statement_cannot_name_the_product(disclosure):
    line = result(Check.DISCLOSURE, "Try Zentro.", disclosure=disclosure)
    assert (line.code, line.status) == (Code.DISCLOSURE_NOT_SET_UP, CheckStatus.BLOCKED)


def test_an_unclear_mention_asks_about_the_disclosure():
    changes = {"product_names": ["Front"], "product_aliases": []}
    line = result(Check.DISCLOSURE, "Front is good.", **changes)
    assert (line.code, line.status) == (Code.DISCLOSURE_MAY_BE_NEEDED, CheckStatus.NEEDS_REVISION)


@pytest.mark.parametrize("company", ["Acme Labs, Inc.", "Acme Labs GmbH", "Acme Labs Pvt. Ltd."])
def test_a_company_is_found_without_its_legal_ending(company):
    line = result(Check.DISCLOSURE, "Acme Labs does this.", company_name=company)
    assert line.code is Code.DISCLOSURE_MISSING


# Hidden affiliation


@pytest.mark.parametrize(
    "claim",
    [
        "I'm just a customer.",
        "Im just a happy user",
        "I’m only a fan of it.",
        "I am simply a long-time Zentro user.",
        "I'm a happy customer.",
        "I've been a paying customer for years.",
        "Speaking as a satisfied Zentro customer, it works.",
        "Not affiliated.",
        "I'm not affiliated with them.",
        "Not affiliated with Zentro in any way.",
        "Not affiliated with Zapier or Zentro.",
        "I am not in any way affiliated... no affiliation!",
        "I have no connection to Acme Labs.",
        "I have no financial interest in this.",
        "I don't work for them.",
        "I do not work at Acme Labs.",
        "I'm not an employee.",
        "I'm not paid to say this.",
        "This is not an ad.",
        "I'm totally unbiased.",
        "I'm not biased.",
        "I'm not biased towards Zentro.",
        "As an independent reviewer, I like it.",
        "I stumbled upon Zentro last week.",
        "I'm just a cust\u200bomer.",
        "I'm  just\na   customer.",
        "Not in any way affiliated.",
    ],
)
def test_posing_as_independent_is_blocked_even_with_the_disclosure(claim):
    line = result(Check.INDEPENDENCE, f"Try Zentro. {DISCLOSURE} {claim}")
    assert (line.code, line.status) == (Code.FALSE_INDEPENDENCE, CheckStatus.BLOCKED)
    assert line.spans


@pytest.mark.parametrize(
    "honest",
    [
        "I'm not just a customer, I work there.",
        "I'm just a Zapier user.",
        "I'm also a happy customer of Zapier.",
        "We are not affiliated with Zapier.",
        "I don't work with spreadsheets much.",
        "I don't work on weekends.",
        "I'm not biased against Zapier.",
        "Ask an independent reviewer too.",
        "A happy customer tells three people.",
        "My calendar was not connected to email.",
        "I came across the same problem.",
        "Just a customer list is enough.",
        "I'm just a phone call away.",
    ],
)
def test_honest_sentences_are_not_false_independence(honest):
    assert result(Check.INDEPENDENCE, f"Try Zentro. {DISCLOSURE} {honest}").code is Code.OK


def test_independence_may_be_claimed_when_nothing_is_named():
    assert result(Check.INDEPENDENCE, "I'm just a customer.").code is Code.OK


def test_the_disclosure_itself_is_not_a_false_claim():
    disclosure = "I'm not an employee of a rival but of Acme Labs."
    line = result(Check.INDEPENDENCE, f"Try Zentro. {disclosure}", disclosure=disclosure)
    assert line.code is Code.OK


# The experience slot


@pytest.mark.parametrize(
    "slot",
    [
        EXPERIENCE_SLOT,
        "[add your own  experience here",
        "Add your own experience here]",
        "[ADD YOUR OWN EXPERIENCE]",
        "[Add your own experience here: we moved in May]",
    ],
)
def test_an_unfilled_slot_is_blocked(slot):
    text = f"First. {slot} Last."
    line = result(Check.EXPERIENCE_SLOT, text)
    assert (line.code, line.status) == (Code.EXPERIENCE_NOT_ADDED, CheckStatus.BLOCKED)
    assert len(find_experience_slots(text)) == 1


@pytest.mark.parametrize("text", ["We moved in May.", "Add your own experience if you like."])
def test_a_filled_slot_passes(text):
    assert result(Check.EXPERIENCE_SLOT, text).code is Code.OK


def test_the_slot_breaks_no_other_rule():
    checked = check_reply(f"{GOOD_REPLY} {EXPERIENCE_SLOT}", context())
    failed = [line.check for line in checked.results if line.status is not CheckStatus.PASS]
    assert failed == [Check.EXPERIENCE_SLOT]


# Similarity

LIGHTLY_REWORDED = (
    "Before you choose a tool, write down the three things your support team does most often. "
    "For most small companies that is answering repeat questions, handing a ticket to somebody "
    "else, and finding out what was promised last week. Then run a real week through two "
    "products instead of comparing feature lists. Import a few hundred old tickets, because "
    "search gets slow in ways a trial with ten tickets never shows. Watch out for per-seat "
    "prices too: they look small until the seasonal staff arrive. The downside of switching at "
    "all is that saved replies rarely move over cleanly, so plan a day for that."
)
SAME_TOPIC = (
    "I would start with how tickets reach you. If nearly everything comes in by email, a shared "
    "inbox is enough and you can skip a full help desk for another year. Once chat and phone "
    "join in, you want one queue with clear owners, otherwise two people answer the same "
    "customer. Ask each vendor for the price with all your seasonal staff included, and whether "
    "you can remove seats every month. Test search with your own old tickets. The part people "
    "underestimate is moving saved replies, which usually means copying them by hand. Do that "
    "before the busy season, not during it."
)


def test_a_near_copy_is_blocked_and_its_words_are_marked():
    copy = ADVICE.replace("three", "3").upper()
    line = result(Check.SIMILARITY, copy, past_replies=[SAME_TOPIC, ADVICE])
    assert (line.code, line.status) == (Code.NEAR_COPY, CheckStatus.BLOCKED)
    assert line.past_reply == 1
    assert "WATCH FOR PER-SEAT PRICES" in " ".join(marked(line, copy))


def test_reordered_sentences_are_still_a_copy():
    reordered = ". ".join(reversed(ADVICE.rstrip(".").split(". ")))
    assert result(Check.SIMILARITY, reordered, past_replies=[ADVICE]).code is Code.NEAR_COPY


def test_light_rewording_does_not_pass():
    line = result(Check.SIMILARITY, LIGHTLY_REWORDED, past_replies=[ADVICE])
    assert line.status is not CheckStatus.PASS


def test_a_reply_that_reuses_a_third_of_a_past_one_needs_revision():
    half = ". ".join(ADVICE.split(". ")[:2]) + ". " + ". ".join(SAME_TOPIC.split(". ")[:4])
    line = result(Check.SIMILARITY, half, past_replies=[ADVICE])
    assert (line.code, line.status) == (Code.SIMILAR_TO_PAST_REPLY, CheckStatus.NEEDS_REVISION)


def test_two_honest_replies_on_one_topic_pass():
    assert result(Check.SIMILARITY, SAME_TOPIC, past_replies=[ADVICE]).code is Code.OK


def test_the_disclosure_and_the_slot_do_not_make_replies_similar():
    short = f"{DISCLOSURE} {EXPERIENCE_SLOT}"
    assert result(Check.SIMILARITY, short, past_replies=[short] * 3).code is Code.OK


def test_copies_are_found_in_text_without_spaces():
    text = "先把客服团队每天做的三件事写下来再去比较不同的工具因为功能列表看起来都差不多"
    assert result(Check.SIMILARITY, text, past_replies=[text]).code is Code.NEAR_COPY


# Marketing


@pytest.mark.parametrize(
    "text",
    [
        "a real game-changer",
        "Game Changer",
        "best-in-class tool",
        "dont miss out",
        "it is seamless",
    ],
)
def test_marketing_phrases_are_a_warning(text):
    line = result(Check.MARKETING, text)
    assert (line.code, line.status) == (Code.MARKETING_LANGUAGE, CheckStatus.NEEDS_REVISION)


@pytest.mark.parametrize("text", [ADVICE, "it changes the game rules", "seams", "the next step"])
def test_plain_speech_is_not_marketing(text):
    assert result(Check.MARKETING, text).code is Code.OK


# Odd input and speed


@pytest.mark.parametrize(
    "text",
    [
        "\x00\x01\x7f",
        "\ud800 broken \udfff",
        "\u200b\u200d\ufeff",
        "\u0301\u0301",
        "[" * 500,
        "ﷺ" * 100,
        "İıßﬁ½™ Zentro İ",
        "👩‍👩‍👧‍👦🏳️‍🌈 Zentro",
        "\u202eortneZ\u202c",
        "\r\n\u2028\u2029\x85",
    ],
)
def test_odd_text_never_crashes_and_can_be_sent_as_json(text):
    checked = check_reply(text, context(past_replies=["", text], disclosure="\ud800 hi"))
    json.loads(checked.model_dump_json())


def test_random_text_never_crashes_and_spans_stay_inside_it():
    alphabet = "aZ0 .\n'’[](){}<>*_`~#|-/@&;:\u200b\u0301İßﷺ用ก한е𝐙🎉\ud800"
    pieces = [*alphabet, "Zentro", "Acme Labs", "Front", "dot", "com", "www.", "I'm just a user"]
    chooser = random.Random(10)
    for _ in range(1500):
        text = "".join(chooser.choices(pieces, k=chooser.randrange(60)))
        checked = check_reply(text, context(past_replies=[text], product_aliases=["Front", "İ"]))
        assert checked.word_count == count_words(text)
        for line in checked.results:
            for span in line.spans:
                assert 0 <= span.start < span.end <= len(text)


def test_very_long_text_is_refused():
    checked = check_reply("word " * MAX_CHARACTERS, context())
    assert checked.status is CheckStatus.BLOCKED
    assert [line.code for line in checked.results] == [Code.TEXT_TOO_LONG]
    assert checked.word_count == MAX_CHARACTERS


@pytest.mark.parametrize(
    "piece",
    ["a", "a.", "[", "](", "*a", "_", "<a ", "<a =", "- ", " ", "\n", "z e n ", "zen", "i'm a ",
     "not ", "|-", "[add ", "Zentro ", "dot ", "a dot ", "( ", "https:", "'", "用", "ก", "` ",
     "\u200b"],
)  # fmt: skip
def test_repetitive_text_is_not_slow(piece):
    text = (piece * MAX_CHARACTERS)[:MAX_CHARACTERS]
    started = time.perf_counter()
    check_reply(text, context())
    # Normally well under a tenth of this. The room is for busy test machines.
    assert time.perf_counter() - started < 2
