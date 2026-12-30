import time

import pytest
from fake_internet import PUBLIC_IP, drip, redirect, reply

from reach_copilot.website import Limits, Reason, read_website


def read(internet, address="http://acme.com", **limits):
    return read_website(
        address, limits=Limits(**{"request_timeout": 2, **limits}), network=internet.network()
    )


def links(*addresses):
    return "<h1>Page</h1>" + "".join(f'<a href="{address}">x</a>' for address in addresses)


def reasons(website):
    return {problem.url: problem.reason for problem in website.problems}


def only_reason(website):
    assert website.pages == []
    (problem,) = website.problems
    return problem.reason


def test_useful_pages_come_first(internet):
    paths = ["/blog", "/random", "/docs/start", "/faq", "/pricing", "/product/deep", "/features"]
    internet.site(
        "acme.com",
        {"/": links(*paths, "/about"), **{path: f"<p>{path}" for path in [*paths, "/about"]}},
    )

    website = read(internet, concurrency=1, max_pages=8)

    assert [page.url.removeprefix("http://acme.com") for page in website.pages] == [
        "/",
        "/about",
        "/features",
        "/pricing",
        "/faq",
        "/product/deep",
        "/docs/start",
        "/random",
    ]
    assert reasons(website) == {"http://acme.com/blog": Reason.PAGE_LIMIT}


@pytest.mark.parametrize("content_type", ["text/html", "text/html; charset=utf-16-le"])
def test_a_page_of_nothing_but_tags_is_refused(internet, content_type):
    """Parsed, 2 MB of tags take hundreds of MB, enough of them to end the worker."""
    charset = "utf-16-le" if "utf-16" in content_type else "utf-8"
    page = ("<p>Hello" + "<a>" * 300_000).encode(charset)
    internet.site("acme.com", {"/": reply(page, content_type=content_type)})

    assert only_reason(read(internet, request_timeout=10)) is Reason.TOO_LARGE


def test_skips_duplicates_files_accounts_and_other_websites(internet):
    internet.site(
        "acme.com",
        {
            "/": links(
                "/#top",
                "/index.html",
                "/about",
                "/about/",
                "/about?utm_source=x",
                "http://www.acme.com/about",
                "/about-us",
                "/login",
                "/sign-in.php",
                "/cart",
                "/logo.PNG",
                "http://other.com/about",
                "http://acme.com.evil.com/",
            ),
            "/about": "About",
            "/about-us": redirect("/about"),
        },
    )

    website = read(internet, concurrency=1)

    assert [page.url for page in website.pages] == ["http://acme.com/", "http://acme.com/about"]
    assert reasons(website) == {
        "http://acme.com/about-us": Reason.DUPLICATE,
        "http://acme.com/login": Reason.NOT_USEFUL,
        "http://acme.com/sign-in.php": Reason.NOT_USEFUL,
        "http://acme.com/cart": Reason.NOT_USEFUL,
        "http://acme.com/logo.PNG": Reason.NOT_USEFUL,
    }
    assert sorted(internet.paths()) == ["/", "/about", "/about", "/about-us"]


def test_www_and_the_bare_name_are_one_website(internet):
    internet.site("acme.com", {"/": redirect("http://www.acme.com/")})
    internet.site("www.acme.com", {"/": links("http://acme.com/about", "/")})
    internet.pages["acme.com", "/about"] = "About"

    website = read(internet)

    assert [page.url for page in website.pages] == [
        "http://www.acme.com/",
        "http://acme.com/about",
    ]


def test_a_deep_start_page_also_leads_to_the_home_page(internet):
    internet.site("acme.com", {"/": "Home", "/tool": "Tool"})

    website = read(internet, "http://acme.com/tool")

    assert [page.text for page in website.pages] == ["Tool", "Home"]


def test_http_is_tried_when_https_does_not_connect(internet):
    internet.site("acme.com", {"/": "Home"})
    internet.unreachable = {443}

    website = read(internet, " acme.com ")

    assert [page.url for page in website.pages] == ["http://acme.com/"]
    assert website.problems == []


@pytest.mark.parametrize(
    ("address", "reason"),
    [
        ("", Reason.INVALID_ADDRESS),
        ("not a website", Reason.INVALID_ADDRESS),
        ("acme.com:5432", Reason.INVALID_ADDRESS),
        ("javascript:alert(1)", Reason.INVALID_ADDRESS),
        ("127.0.0.1", Reason.PRIVATE_ADDRESS),
        ("http://metadata.acme.com", Reason.PRIVATE_ADDRESS),
        ("reddit.com/r/acme", Reason.REDDIT),
        ("http://unknown.com", Reason.DNS_FAILED),
    ],
)
def test_refused_addresses(internet, address, reason):
    internet.dns["metadata.acme.com"] = ["169.254.169.254"]

    assert only_reason(read(internet, address)) is reason
    assert internet.dialed == []


def test_a_password_in_the_address_is_not_repeated(internet):
    website = read(internet, "https://me:secret@acme.com")

    assert only_reason(website) is Reason.INVALID_ADDRESS
    assert "secret" not in str(website)


@pytest.mark.parametrize(
    ("page", "reason"),
    [
        (redirect("https://www.reddit.com/r/acme"), Reason.REDDIT),
        (redirect("http://127.0.0.1/"), Reason.PRIVATE_ADDRESS),
        (redirect("http://other.com/"), Reason.OFF_SITE),
        (reply("x", status=500), Reason.HTTP_ERROR),
        ("<script>app()</script>", Reason.NO_TEXT),
    ],
)
def test_home_page_failures(internet, page, reason):
    internet.site("acme.com", {"/": page})

    assert only_reason(read(internet)) is reason
    assert set(internet.dialed) == {PUBLIC_IP}


def test_one_bad_page_does_not_stop_the_rest(internet):
    internet.site("acme.com", {"/": links("/about", "/pricing"), "/pricing": "Pricing"})

    website = read(internet)

    assert len(website.pages) == 2
    assert reasons(website) == {"http://acme.com/about": Reason.HTTP_ERROR}


def test_robots_rules_are_followed(internet):
    robots = "User-agent: *\nDisallow: /pricing\nDisallow: /secret"
    internet.site(
        "acme.com",
        {
            "/robots.txt": reply(robots, content_type="text/plain"),
            "/": links("/pricing", "/about"),
            "/about": redirect("/secret"),
        },
    )

    website = read(internet)

    assert reasons(website) == {
        "http://acme.com/pricing": Reason.ROBOTS_DISALLOWED,
        "http://acme.com/about": Reason.ROBOTS_DISALLOWED,
    }
    assert sorted(internet.paths()) == ["/", "/about"]
    assert len(internet.requests) == 3  # robots.txt is read once


@pytest.mark.parametrize(
    ("robots", "reason"),
    [
        (reply(status=404), None),
        (reply(status=403), None),
        (redirect("/robots.txt"), None),
        (reply(status=500), Reason.ROBOTS_UNAVAILABLE),
        (reply(status=429), Reason.ROBOTS_UNAVAILABLE),
        (drip(), Reason.TIMEOUT),
        (redirect("http://127.0.0.1/robots.txt"), Reason.PRIVATE_ADDRESS),
        (redirect("https://reddit.com/robots.txt"), Reason.REDDIT),
    ],
)
def test_missing_and_broken_robots(internet, robots, reason):
    internet.site("acme.com", {"/": "Home", "/robots.txt": robots})

    website = read(internet, request_timeout=0.3)

    if reason is None:
        assert [page.text for page in website.pages] == ["Home"]
    else:
        assert only_reason(website) is reason
        assert internet.paths() == []


def test_crawl_delay_is_kept_up_to_the_cap(internet):
    internet.site(
        "acme.com",
        {
            "/robots.txt": reply("User-agent: *\nCrawl-delay: 60"),
            "/": links("/about", "/pricing"),
            "/about": "About",
            "/pricing": "Pricing",
        },
    )
    started = time.monotonic()

    website = read(internet, max_crawl_delay=0.1)

    assert len(website.pages) == 3
    assert 0.3 <= time.monotonic() - started < 1


def test_total_time_is_limited(internet):
    internet.site("acme.com", {"/": links("/about", "/faq", "/docs"), "/about": drip()})
    internet.pages["acme.com", "/faq"] = drip()
    started = time.monotonic()

    website = read(internet, total_timeout=0.5)

    assert time.monotonic() - started < 1
    assert set(reasons(website).values()) == {Reason.OUT_OF_TIME}
    assert len(website.problems) == 3


def test_limits_must_make_sense():
    for wrong in ({"max_pages": 0}, {"total_timeout": 0}, {"max_redirects": -1}):
        with pytest.raises(ValueError):
            Limits(**wrong)
