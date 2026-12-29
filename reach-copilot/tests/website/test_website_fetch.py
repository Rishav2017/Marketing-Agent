import datetime
import gzip
import ssl
import time

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from fake_internet import PUBLIC_IP, drip, redirect, reply, zipped

from reach_copilot.website import Limits
from reach_copilot.website.addresses import parse_url
from reach_copilot.website.fetch import Fetcher
from reach_copilot.website.results import FetchError, Reason


def get(internet, url, limits=None, **network):
    fetcher = Fetcher(limits or Limits(request_timeout=2), internet.network(**network))
    return fetcher.get(parse_url(url), before_request=lambda url: None)


def failure(internet, url, limits=None, **network):
    with pytest.raises(FetchError) as error:
        get(internet, url, limits, **network)
    return error.value.reason


def test_connects_to_the_checked_address_with_the_real_host_name(internet):
    internet.site("acme.com", {"/": "hello"})

    assert get(internet, "http://acme.com/").body == b"hello"
    assert internet.dialed == [PUBLIC_IP]
    assert internet.requests[0][0] == "acme.com"


def test_a_name_that_changes_after_the_check_gains_nothing(internet):
    answers = iter([[PUBLIC_IP], ["127.0.0.1"], ["127.0.0.1"]])
    internet.site("acme.com", {"/": redirect("/next"), "/next": "internal"})
    internet.dns["acme.com"] = lambda: next(answers)

    assert failure(internet, "http://acme.com/") is Reason.PRIVATE_ADDRESS
    assert internet.dialed == [PUBLIC_IP]  # looked up once per connection, never again


@pytest.mark.parametrize("answers", [["10.0.0.1"], [PUBLIC_IP, "10.0.0.1"], ["::1", PUBLIC_IP]])
def test_private_answers_are_never_dialed(internet, answers):
    internet.dns["acme.com"] = answers

    assert failure(internet, "http://acme.com/") is Reason.PRIVATE_ADDRESS
    assert internet.dialed == []


@pytest.mark.parametrize(
    ("location", "reason"),
    [
        ("http://127.0.0.1/", Reason.PRIVATE_ADDRESS),
        ("http://169.254.169.254/latest/meta-data/", Reason.PRIVATE_ADDRESS),
        ("http://[::ffff:10.0.0.1]/", Reason.PRIVATE_ADDRESS),
        ("http://internal.acme.com/", Reason.PRIVATE_ADDRESS),
        ("http://2130706433/", Reason.INVALID_ADDRESS),
        ("http://acme.com:6379/", Reason.INVALID_ADDRESS),
        ("http://user:pw@acme.com/", Reason.INVALID_ADDRESS),
        ("file:///etc/passwd", Reason.INVALID_ADDRESS),
        ("https://www.reddit.com/r/acme", Reason.REDDIT),
        ("//redd.it/abc", Reason.REDDIT),
    ],
)
def test_redirects_are_checked_like_the_first_address(internet, location, reason):
    internet.site("acme.com", {"/": redirect(location)})
    internet.dns["internal.acme.com"] = ["192.168.0.5"]

    assert failure(internet, "http://acme.com/") is reason
    assert internet.dialed == [PUBLIC_IP]


def test_redirects_are_followed_up_to_the_cap(internet):
    internet.site("acme.com", {"/": redirect("/1"), "/1": redirect("http://www.acme.com/2#top")})
    internet.site("www.acme.com", {"/2": "done"})

    response = get(internet, "http://acme.com/", Limits(max_redirects=2))

    assert str(response.url) == "http://www.acme.com/2"
    assert failure(internet, "http://acme.com/", Limits(max_redirects=1)) is (
        Reason.TOO_MANY_REDIRECTS
    )


def test_cookies_and_proxies_are_not_used(internet, monkeypatch):
    for name in ("HTTP_PROXY", "http_proxy", "ALL_PROXY"):
        monkeypatch.setenv(name, "http://127.0.0.1:1")
    internet.site(
        "acme.com", {"/": reply(status=302, Location="/in", Set_Cookie="a=1"), "/in": "in"}
    )

    assert get(internet, "http://acme.com/").body == b"in"
    headers = internet.requests[1][2]
    assert "Cookie" not in headers
    assert headers["User-Agent"] == "ReachCopilot/1.0"


def test_the_next_address_is_tried_when_one_does_not_answer(internet):
    internet.site("acme.com", {"/": "hello"})
    internet.dns["acme.com"] = ["2606:4700::1111", PUBLIC_IP]
    internet.unreachable = {"2606:4700::1111"}

    assert get(internet, "http://acme.com/").body == b"hello"
    assert internet.dialed == ["2606:4700::1111", PUBLIC_IP]


def test_unknown_and_unreachable_websites(internet):
    internet.dns["down.com"] = [PUBLIC_IP]
    internet.unreachable = {PUBLIC_IP}

    assert failure(internet, "http://unknown.com/") is Reason.DNS_FAILED
    assert failure(internet, "http://down.com/") is Reason.CONNECTION_FAILED


def test_compressed_pages(internet):
    internet.site("acme.com", {"/": zipped(b"hello " * 1000)})

    assert get(internet, "http://acme.com/").body == b"hello " * 1000


def test_size_counts_after_decompression(internet):
    bomb = zipped(b"0" * 50_000_000)
    internet.site("acme.com", {"/": "x" * 101, "/ok": "x" * 100, "/bomb": bomb})
    limits = Limits(max_page_bytes=100)

    assert len(get(internet, "http://acme.com/ok", limits).body) == 100
    assert failure(internet, "http://acme.com/", limits) is Reason.TOO_LARGE
    assert failure(internet, "http://acme.com/bomb") is Reason.TOO_LARGE


@pytest.mark.parametrize(
    "page",
    [
        reply(gzip.compress(b"hello")[:-9], Content_Encoding="gzip"),
        reply(b"not gzip", Content_Encoding="gzip"),
        reply(b"hello", Content_Encoding="br"),
        reply(gzip.compress(gzip.compress(b"hello")), Content_Encoding="gzip, gzip"),
        lambda handler: handler.wfile.write(b"SSH-2.0-OpenSSH\r\n\r\n"),
        lambda handler: None,
    ],
)
def test_broken_responses(internet, page):
    internet.site("acme.com", {"/": page})

    assert failure(internet, "http://acme.com/") is Reason.BAD_RESPONSE


@pytest.mark.parametrize("content_type", ["application/pdf", "image/png", "text/plain", "", "??"])
def test_only_html_is_read(internet, content_type):
    internet.site("acme.com", {"/": reply("x", content_type=content_type)})

    assert failure(internet, "http://acme.com/") is Reason.NOT_HTML


@pytest.mark.parametrize(
    "page",
    [
        lambda handler: time.sleep(1),
        drip(),
        drip(first=b"HTTP/1.1 200 OK\r\nX-Slow: "),
    ],
)
def test_slow_servers_are_cut_off(internet, quick_limits, page):
    internet.site("acme.com", {"/": page})
    started = time.monotonic()

    assert failure(internet, "http://acme.com/", quick_limits) is Reason.TIMEOUT
    assert time.monotonic() - started < 0.8


def test_slow_name_lookup_is_cut_off(internet, quick_limits):
    internet.dns["acme.com"] = lambda: time.sleep(1)

    assert failure(internet, "http://acme.com/", quick_limits) is Reason.TIMEOUT


def test_total_time_covers_every_redirect(internet):
    def slow_redirect(handler):
        time.sleep(0.15)
        redirect("/")(handler)

    internet.site("acme.com", {"/": slow_redirect})
    limits = Limits(request_timeout=2, total_timeout=0.4, max_redirects=50)

    assert failure(internet, "http://acme.com/", limits) is Reason.OUT_OF_TIME


@pytest.fixture
def certificate(internet, tmp_path):
    """Serves https with a certificate for acme.com, and returns a context that trusts it."""
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, "test")])
    now = datetime.datetime.now(datetime.UTC)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(1)
        .not_valid_before(now - datetime.timedelta(days=1))
        .not_valid_after(now + datetime.timedelta(days=1))
        .add_extension(x509.SubjectAlternativeName([x509.DNSName("acme.com")]), critical=False)
        .sign(key, hashes.SHA256())
    )
    pem = tmp_path / "server.pem"
    pem.write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
        + certificate.public_bytes(serialization.Encoding.PEM)
    )
    server_context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server_context.load_cert_chain(pem)
    internet.server_names = []
    server_context.sni_callback = lambda sock, name, context: internet.server_names.append(name)
    internet.server.socket = server_context.wrap_socket(internet.server.socket, server_side=True)
    return ssl.create_default_context(cafile=pem)


def test_https_checks_the_certificate_against_the_host_name(internet, certificate):
    internet.site("acme.com", {"/": "secure"})
    internet.site("other.com", {"/": "wrong certificate"})

    assert get(internet, "https://acme.com/", ssl_context=certificate).body == b"secure"
    assert failure(internet, "https://other.com/", ssl_context=certificate) is Reason.TLS_FAILED
    assert internet.server_names == ["acme.com", "other.com"]
    assert internet.dialed == [PUBLIC_IP, PUBLIC_IP]


def test_untrusted_certificates_are_refused(internet, certificate):
    internet.site("acme.com", {"/": "secure"})

    context = ssl.create_default_context()
    assert failure(internet, "https://acme.com/", ssl_context=context) is Reason.TLS_FAILED
