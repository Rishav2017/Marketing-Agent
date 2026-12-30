"""Whose computer a request comes from, when it passed through our own proxies."""

from ipaddress import IPv4Address, IPv6Address, IPv6Network, ip_address

from fastapi import Request

from reach_copilot.settings import Settings

Address = IPv4Address | IPv6Address


def client_address(request: Request) -> str:
    """The client's address as text, for rate limits.

    Anyone can send an X-Forwarded-For header, and each proxy adds the address it saw at the
    end. So it is read from the end, for as long as the address that vouches for the next one
    belongs to a proxy in REACH_TRUSTED_PROXIES. Whatever the client wrote comes before that
    and is never reached.
    """
    settings: Settings = request.app.state.settings
    peer = request.client.host if request.client else "unknown"
    address = parse_address(peer)
    if address is None:
        return peer

    forwarded = ",".join(request.headers.getlist("x-forwarded-for")).split(",")
    while forwarded and any(address in network for network in settings.trusted_proxies):
        earlier = parse_address(forwarded.pop())
        if earlier is None:
            break
        address = earlier

    if isinstance(address, IPv6Address):
        # One home or server usually gets a whole /64, so its addresses count as one.
        return str(IPv6Network((address, 64), strict=False))
    return str(address)


def parse_address(text: str) -> Address | None:
    try:
        address = ip_address(text.strip())
    except ValueError:
        return None
    # The same IPv4 address can also arrive written as ::ffff:192.0.2.1.
    return getattr(address, "ipv4_mapped", None) or address
