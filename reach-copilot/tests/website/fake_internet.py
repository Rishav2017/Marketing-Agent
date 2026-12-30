"""Pretend websites. Names resolve to made-up public addresses, which the real checks see,
and the last step of connecting is sent to a server on this machine instead."""

import gzip
import time

import httpcore2

from reach_copilot.website import Network

PUBLIC_IP = "93.184.215.14"


class FakeInternet(httpcore2.NetworkBackend):
    def __init__(self):
        self.dns = {}
        self.pages = {}
        self.requests = []  # (host, path, headers)
        self.dialed = []  # the exact addresses connected to
        self.unreachable = set()  # addresses or ports that refuse connections
        self.port = None

    def resolve(self, host):
        answer = self.dns.get(host)
        if callable(answer):
            answer = answer()
        if answer is None:
            raise OSError("no such host")
        return answer

    def connect_tcp(self, host, port, timeout=None, local_address=None, socket_options=None):
        self.dialed.append(host)
        if host in self.unreachable or port in self.unreachable:
            raise httpcore2.ConnectError("refused")
        return httpcore2.SyncBackend().connect_tcp("127.0.0.1", self.port, timeout=timeout)

    def network(self, **options):
        return Network(resolve=self.resolve, dialer=self, **options)

    def site(self, host, pages, ip=PUBLIC_IP):
        """`pages` maps a path to HTML text or to a function that writes the answer."""
        self.dns[host] = [ip]
        for path, page in pages.items():
            self.pages[host, path] = page

    def paths(self):
        return [path for _, path, _ in self.requests if path != "/robots.txt"]


def reply(body=b"", status=200, content_type="text/html", **headers):
    def write(handler):
        handler.send_response(status)
        handler.send_header("Content-Type", content_type)
        for name, value in headers.items():
            handler.send_header(name.replace("_", "-"), value)
        handler.end_headers()
        handler.wfile.write(body.encode() if isinstance(body, str) else body)

    return write


def redirect(location):
    return reply(status=302, Location=location)


def zipped(body, **headers):
    return reply(gzip.compress(body), Content_Encoding="gzip", **headers)


def drip(first=b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n\r\n", seconds=3):
    """Keeps sending a little, so no single read ever times out."""

    def write(handler):
        handler.wfile.write(first)
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            handler.wfile.write(b"x")
            time.sleep(0.02)

    return write
