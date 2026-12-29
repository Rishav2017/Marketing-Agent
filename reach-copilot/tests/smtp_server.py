"""A small mail server for tests. It answers as told and remembers what it received."""

import base64
import datetime
import socketserver
import ssl
import threading
import time
from email import message_from_bytes
from email.policy import default

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

USERNAME = "mailer"
PASSWORD = "smtp-hunter2"


class SmtpServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True
    block_on_close = False

    def __init__(self, tls=None, tls_from_start=False):
        super().__init__(("127.0.0.1", 0), Connection)
        self.tls = tls
        self.tls_from_start = tls_from_start
        self.port = self.server_address[1]
        # Answers used up one at a time in place of the normal one: {"DATA": ["451 Later"]}
        self.answers = {}
        self.hang_on = None
        self.connections = 0
        self.logins = []
        self.envelopes = []
        self.messages = []

    def handle_error(self, request, client_address):
        """Clients that hang up are part of the tests."""


class Connection(socketserver.StreamRequestHandler):
    def handle(self):
        self.server.connections += 1
        self.encrypted = False
        if self.server.tls_from_start:
            self.start_tls()
        self.reply("CONNECT", "220 ready")
        while line := self.rfile.readline().decode().strip():
            command, _, argument = line.partition(" ")
            getattr(self, command.lower())(argument)
            if command == "QUIT":
                return

    def reply(self, command, normal):
        if self.server.hang_on == command:
            time.sleep(5)
        queued = self.server.answers.get(command)
        answer = queued.pop(0) if queued else normal
        self.wfile.write(f"{answer}\r\n".encode())
        return answer == normal

    def start_tls(self):
        self.request = self.server.tls.wrap_socket(self.request, server_side=True)
        self.rfile, self.wfile = self.request.makefile("rb"), self.request.makefile("wb", 0)
        self.encrypted = True

    def ehlo(self, _):
        offers = ["test", "AUTH PLAIN"]
        if self.server.tls and not self.encrypted:
            offers.append("STARTTLS")
        lines = [f"250-{offer}" for offer in offers[:-1]] + [f"250 {offers[-1]}"]
        self.wfile.write(("\r\n".join(lines) + "\r\n").encode())

    def starttls(self, _):
        if self.reply("STARTTLS", "220 go"):
            self.start_tls()

    def auth(self, argument):
        _, username, password = base64.b64decode(argument.split()[1]).decode().split("\0")
        self.server.logins.append((username, password, self.encrypted))
        good = (username, password) == (USERNAME, PASSWORD)
        self.reply("AUTH", "235 ok" if good else "535 wrong login for " + username)

    def mail(self, argument):
        self.sender = argument
        self.reply("MAIL", "250 ok")

    def rcpt(self, argument):
        self.recipient = argument
        self.reply("RCPT", "250 ok")

    def data(self, _):
        self.wfile.write(b"354 go\r\n")
        lines = []
        while (line := self.rfile.readline()) not in (b".\r\n", b""):
            lines.append(line.removeprefix(b".") if line.startswith(b"..") else line)
        if self.reply("DATA", "250 accepted"):
            self.server.envelopes.append((self.sender, self.recipient))
            self.server.messages.append(message_from_bytes(b"".join(lines), policy=default))

    def rset(self, _):
        self.reply("RSET", "250 ok")

    def quit(self, _):
        self.reply("QUIT", "221 bye")


def start(server):
    threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True).start()
    return server


def certificate_for(host, path):
    """Contexts for a server with a certificate for this host, and a client that trusts it."""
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
        .add_extension(x509.SubjectAlternativeName([x509.DNSName(host)]), critical=False)
        .sign(key, hashes.SHA256())
    )
    path.write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
        + certificate.public_bytes(serialization.Encoding.PEM)
    )
    server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server.load_cert_chain(path)
    return server, ssl.create_default_context(cafile=path)
