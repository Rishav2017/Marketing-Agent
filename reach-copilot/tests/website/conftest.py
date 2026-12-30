from http.server import BaseHTTPRequestHandler
from socketserver import ThreadingTCPServer
from threading import Thread

import pytest
from fake_internet import FakeInternet, reply

from reach_copilot.website import Limits


@pytest.fixture
def internet():
    internet = FakeInternet()

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            host = self.headers["Host"]
            internet.requests.append((host, self.path, dict(self.headers)))
            page = internet.pages.get((host, self.path), reply("missing", status=404))
            try:
                (page if callable(page) else reply(page))(self)
            except OSError:
                pass  # the reader hung up

        def log_message(self, *args):
            pass

    server = ThreadingTCPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True
    server.block_on_close = False
    internet.server = server
    internet.port = server.server_address[1]
    Thread(target=server.serve_forever, args=(0.01,), daemon=True).start()
    yield internet
    server.shutdown()
    server.server_close()


@pytest.fixture
def quick_limits():
    return Limits(request_timeout=0.3, total_timeout=5)
