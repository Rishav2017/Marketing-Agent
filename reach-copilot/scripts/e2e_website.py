"""The only internet the browser tests have: the same made-up website at every *.example host.

The app refuses private addresses, so it cannot read a website on this machine. That check is
not switched off. As in the backend tests (tests/website/fake_internet.py), names resolve to a
public address, which passes the real checks, and only the last step, connecting, is replaced.
The app itself has no setting for this. scripts/e2e_worker.py puts it in place, and refuses to
start with real providers. Nothing here opens a connection, and any other host does not exist.

Run as a program, it is the process that reads one knowledge source.
"""

from typing import Any

import httpcore2

from reach_copilot.knowledge.child import main
from reach_copilot.website import Network

PUBLIC_ADDRESS = "93.184.215.14"

# The fake AI answers "Sample text" to everything. Because the page says it too, the profile
# shows it as found on the website.
PAGES = {
    "/": """<title>Acme Desk</title><h1>Acme Desk</h1>
        <p>Sample text: Acme Desk is a shared inbox for small support teams.</p>
        <a href="/pricing">Pricing</a>""",
    "/pricing": "<title>Pricing</title><h1>Pricing</h1><p>Pro costs $29 per month.</p>",
}


def resolve(host: str) -> list[str]:
    if host.endswith(".example"):
        return [PUBLIC_ADDRESS]
    raise OSError("no such host")


class Connection(httpcore2.NetworkStream):
    """Answers one request from PAGES."""

    def __init__(self) -> None:
        self.request = b""
        self.answer: bytes | None = None

    def write(self, buffer: bytes, timeout: float | None = None) -> None:
        self.request += buffer

    def read(self, max_bytes: int, timeout: float | None = None) -> bytes:
        if self.answer is None:
            page = PAGES.get(self.request.split(b" ")[1].decode())
            status = "404 Not Found" if page is None else "200 OK"
            body = (page or "missing").encode()
            head = f"HTTP/1.1 {status}\r\nContent-Type: text/html\r\nContent-Length: {len(body)}"
            self.answer = f"{head}\r\n\r\n".encode() + body
        part, self.answer = self.answer[:max_bytes], self.answer[max_bytes:]
        return part

    def start_tls(self, *args: Any, **options: Any) -> httpcore2.NetworkStream:
        return self

    def get_extra_info(self, info: str) -> Any:
        return None

    def close(self) -> None:
        pass


class Dialer(httpcore2.NetworkBackend):
    def connect_tcp(self, *args: Any, **options: Any) -> httpcore2.NetworkStream:
        return Connection()


def made_up_network() -> Network:
    return Network(resolve=resolve, dialer=Dialer())


if __name__ == "__main__":
    main(made_up_network())
