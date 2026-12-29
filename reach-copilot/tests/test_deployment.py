"""The deployment files in deploy/. scripts/check_deployment.sh tries them out for real."""

import re
from ipaddress import ip_address, ip_network
from pathlib import Path

import pytest

from reach_copilot.website.addresses import is_public

DEPLOY = Path(__file__).parent.parent / "deploy"
SCRIPT = (DEPLOY / "block-private-networks").read_text()
LISTED = [
    ip_network(text) for text in re.findall(r"(?<=[ {])[0-9a-f:.]*[:.][0-9a-f:.]*/\d+", SCRIPT)
]


def test_the_worker_firewall_blocks_what_the_code_blocks():
    assert len(LISTED) > 15
    for network in LISTED:
        if network == ip_network("2000::/3"):
            continue  # the part of IPv6 that is allowed
        assert not is_public(network[0]), network
        assert not is_public(network[-1]), network


@pytest.mark.parametrize(
    "address",
    ["10.1.2.3", "100.100.100.200", "127.0.0.1", "168.63.129.16", "169.254.169.254"]
    + ["172.31.0.1", "192.168.0.1", "224.0.0.1", "255.255.255.255", "2002:a00:1::", "3fff::1"],
)
def test_the_worker_firewall_covers_private_and_metadata_addresses(address):
    assert any(ip_address(address) in network for network in LISTED)


def test_the_backend_believes_only_the_network_it_shares_with_next_js():
    compose = (DEPLOY / "compose.yaml").read_text()
    [trusted] = re.findall(r"REACH_TRUSTED_PROXIES: (\S+)", compose)
    app_network = compose.split("\n  app:\n")[1].split("\n  data:\n")[0]
    assert "internal: true" in app_network
    assert f"subnet: {trusted} " in app_network
    on_it = re.findall(r"networks: \[(.*\bapp\b.*)\]", compose)
    assert on_it == ["edge, app", "app, data, outside"]  # frontend and web
