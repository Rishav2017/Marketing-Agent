from ipaddress import ip_address

import pytest

from reach_copilot.website.addresses import is_public, parse_url, public_addresses
from reach_copilot.website.results import FetchError, Reason

PRIVATE = [
    "0.0.0.0",
    "10.0.0.1",
    "100.64.0.1",
    "100.100.100.200",
    "127.0.0.1",
    "127.8.8.8",
    "168.63.129.16",
    "169.254.169.254",
    "172.16.0.1",
    "192.0.0.9",
    "192.0.0.192",
    "192.0.2.1",
    "192.88.99.1",
    "192.168.1.1",
    "198.18.0.1",
    "203.0.113.1",
    "224.0.0.1",
    "239.255.255.250",
    "240.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::7f00:1",
    "::ffff:127.0.0.1",
    "::ffff:8.8.8.8",
    "64:ff9b::7f00:1",
    "64:ff9b::808:808",
    "64:ff9b:1::a00:1",
    "100::1",
    "2001::1",
    "2001:db8::1",
    "2002:7f00:1::1",
    "2002:808:808::1",
    "3fff::1",
    "5f00::1",
    "fc00::1",
    "fd00:ec2::254",
    "fe80::1",
    "fe80::1%en0",
    "fec0::1",
    "ff02::1",
]


@pytest.mark.parametrize("address", PRIVATE)
def test_internal_addresses_are_not_public(address):
    assert not is_public(ip_address(address))


@pytest.mark.parametrize("address", ["8.8.8.8", "93.184.215.14", "2606:4700::1111", "2a00:1450::1"])
def test_ordinary_addresses_are_public(address):
    assert is_public(ip_address(address))


@pytest.mark.parametrize(
    "url",
    [
        "",
        "acme.com",
        "//acme.com",
        "ftp://acme.com",
        "file:///etc/passwd",
        "gopher://acme.com",
        "https://",
        "https://acme.com:8443",
        "https://acme.com:80",
        "http://acme.com:443",
        "http://acme.com:99999",
        "https://user@acme.com",
        "https://user:secret@acme.com",
        "http://acme.com\\@127.0.0.1",
        "http://localhost",
        "http://intranet",
        "http://acme..com",
        "http://acme.com..",
        "http://acme .com",
        "http://acme.com\r\nX: y",
        "http://-acme.com",
        "http://" + "a" * 64 + ".com",
        "http://acme.com/" + "a" * 2048,
        # Other ways to write 127.0.0.1
        "http://2130706433",
        "http://0x7f000001",
        "http://0x7f.0.0.1",
        "http://0177.0.0.1",
        "http://127.1",
        "http://127.0.0.0x1",
        "http://127.0.0.0x",
        "http://1.2.3.4.5",
        "http://%31%32%37.0.0.1",
        "http://①②⑦.0.0.1",
        "http://[::1%25lo0]",
        "http://[::1",
    ],
)
def test_addresses_that_are_not_websites(url):
    with pytest.raises(FetchError) as error:
        parse_url(url)

    assert error.value.reason is Reason.INVALID_ADDRESS


@pytest.mark.parametrize(
    "url",
    [
        "http://127.0.0.1",
        "http://127.0.0.1.",
        "http://127。0。0。1",
        "http://169.254.169.254/latest/meta-data",
        "http://[::1]",
        "http://[::ffff:127.0.0.1]",
        "http://[::ffff:7f00:1]",
        "http://[64:ff9b::7f00:1]",
    ],
)
def test_written_out_internal_addresses(url):
    with pytest.raises(FetchError) as error:
        parse_url(url)

    assert error.value.reason is Reason.PRIVATE_ADDRESS


@pytest.mark.parametrize(
    "url",
    [
        "https://reddit.com",
        "https://www.reddit.com/r/python",
        "https://OLD.Reddit.com",
        "https://reddit.com.",
        "https://reddit。com",
        "https://redd.it/abc",
        "https://i.redd.it/abc.png",
    ],
)
def test_reddit_is_never_read(url):
    with pytest.raises(FetchError) as error:
        parse_url(url)

    assert error.value.reason is Reason.REDDIT


@pytest.mark.parametrize(
    ("url", "expected"),
    [
        ("HTTPS://Acme.com:443/a?b=1#c", "https://acme.com/a?b=1"),
        ("http://acme.com.:80/", "http://acme.com/"),
        ("https://notreddit.com/", "https://notreddit.com/"),
        ("http://8.8.8.8/", "http://8.8.8.8/"),
        ("http://[2606:4700::1111]/", "http://[2606:4700::1111]/"),
    ],
)
def test_ordinary_websites(url, expected):
    assert str(parse_url(url)) == expected


def test_international_names():
    assert parse_url("https://bücher.de").raw_host == b"xn--bcher-kva.de"


@pytest.mark.parametrize(
    ("answers", "reason"),
    [
        (["93.184.215.14", "10.0.0.1"], Reason.PRIVATE_ADDRESS),
        (["93.184.215.14", "::1"], Reason.PRIVATE_ADDRESS),
        (["::ffff:10.0.0.1"], Reason.PRIVATE_ADDRESS),
        ([], Reason.DNS_FAILED),
        (["nonsense"], Reason.DNS_FAILED),
    ],
)
def test_every_answer_must_be_public(answers, reason):
    with pytest.raises(FetchError) as error:
        public_addresses("acme.com", lambda host: answers, 1)

    assert error.value.reason is reason
