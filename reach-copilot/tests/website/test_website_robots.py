import time

import pytest

from reach_copilot.website.robots import parse_robots


def allows(rules, target):
    return parse_robots(f"User-agent: *\n{rules}", "ReachCopilot").allows(target)


@pytest.mark.parametrize(
    ("rules", "target", "allowed"),
    [
        ("", "/", True),
        ("Disallow:", "/a", True),
        ("Disallow: /", "/a", False),
        ("Disallow: /a", "/about", False),
        ("Disallow: /a/", "/about", True),
        ("Disallow: /\nAllow: /about", "/about", True),
        ("Allow: /a\nDisallow: /a", "/a", True),
        ("Disallow: /*.php$", "/x/a.php", False),
        ("Disallow: /*.php$", "/a.php?b=1", True),
        ("Disallow: /*?sort=", "/a?sort=1", False),
        ("Disallow: /a*b*c", "/a1b2", True),
        ("Disallow: /aa*a$", "/aa", True),
        ("Disallow: /a$", "/ab", True),
        ("Disallow: /%7eann", "/~ann", False),
        ("Disallow: /é", "/%C3%A9", False),
        ("disallow : /a # comment", "/a", False),
        ("nonsense\nDisallow /", "/a", True),
    ],
)
def test_rules(rules, target, allowed):
    assert allows(rules, target) is allowed


def test_our_own_group_replaces_the_general_one():
    robots = parse_robots(
        "\ufeffUser-agent: *\nDisallow: /\nCrawl-delay: 9\n\n"
        "User-agent: OtherBot\nUser-agent: reachcopilot/2\nDisallow: /private\nCrawl-delay: 2\n"
        "User-agent: ThirdBot\nDisallow: /third\n",
        "ReachCopilot",
    )

    assert robots.allows("/about")
    assert robots.allows("/third")
    assert not robots.allows("/private")
    assert robots.crawl_delay == 2


@pytest.mark.parametrize("value", ["soon", "-1", "nan", "inf", ""])
def test_senseless_crawl_delays_are_ignored(value):
    assert parse_robots(f"User-agent: *\nCrawl-delay: {value}", "ReachCopilot").crawl_delay == 0


def test_a_hostile_pattern_is_not_slow():
    started = time.monotonic()

    assert allows("Disallow: /" + "a*" * 1000 + "b", "/" + "a" * 2000)
    assert time.monotonic() - started < 0.5
