import httpx2

from reach_copilot.website.content import page_links, page_text, page_title, parse_html

PAGE = """
<html><head><title> Acme \n &amp; Co </title><style>p {}</style></head><body>
<nav>Menu <a href="/pricing">Pricing</a></nav>
<h1>Ship   <em>faster</em></h1>
<p>For small<br>teams.</p><!-- secret comment -->
<ul><li>Fast</li><li><p>Simple</p></li><li><img src="x"></li></ul>
<ul><li><h3>Safe</h3>Really</li></ul>
<table><tr><td>Pro</td><td>$10</td></tr></table>
<h2><span><div>Questions</div></span></h2>
<script>alert(1)</script><noscript>Turn on JavaScript</noscript>
<div hidden>Hidden 1</div><div style="color:red; DISPLAY : none">Hidden 2</div>
<div aria-hidden="true">Hidden 3</div><div role="navigation">Hidden 4</div>
<footer>Acme Inc</footer>
</body></html>
"""


def test_text_is_readable():
    soup = parse_html(PAGE.encode(), None)

    assert page_title(soup) == "Acme & Co"
    assert page_text(soup) == (
        "# Ship faster\nFor small\nteams.\n- Fast\n- Simple\n\n### Safe\nReally\n"
        "Pro $10\n\n## Questions\nAcme Inc"
    )


def test_character_sets():
    body = "<p>café</p>".encode("latin-1")

    assert page_text(parse_html(body, "latin-1")) == "café"
    for unusable in ("no-such-charset", "punycode", "zlib"):
        assert "caf" in page_text(parse_html(body, unusable))
    assert page_text(parse_html("<p>café</p>".encode(), "utf-8")) == "café"
    assert page_text(parse_html(b'<meta charset="iso-8859-1">' + body, None)) == "café"


def test_very_deep_and_empty_pages():
    assert page_text(parse_html(b"<div>" * 20_000 + b"deep", None)) in ("deep", "")
    assert page_text(parse_html(b"", None)) == ""


def test_links_include_menus_and_leave_out_unusable_addresses():
    soup = parse_html(
        b"""<base href="/en/"><nav><a href="about#team">About</a></nav>
        <a href="https://other.com/x">Other</a><a href="mailto:a@acme.com">Mail</a>
        <a href="javascript:alert(1)">Run</a><a href="http://127.0.0.1/">Inside</a>
        <a href="https://reddit.com/r/acme">Reddit</a><a href="http://[bad">Bad</a>""",
        None,
    )

    links = page_links(soup, httpx2.URL("https://acme.com/"))

    assert [str(link) for link in links] == ["https://acme.com/en/about", "https://other.com/x"]
