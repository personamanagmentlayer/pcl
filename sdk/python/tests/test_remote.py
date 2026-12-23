"""``RemoteRuntime`` and ``RegistryClient`` (ADR-073 P14, D4 amended E, ADR-049 B4, B7).

Local servers on loopback stand in for ``pcl serve http``: a plain one, and TLS ones with
a self-signed certificate (the client is told to trust it, as it would a private CA).
What is pinned is the client's behaviour on the wire: the body it sends, what it refuses
to send and where, what it refuses to believe, and what never leaves it (the token).
"""

from __future__ import annotations

import base64
import datetime
import inspect
import json
import logging
import socket
import ssl
import threading
import traceback
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

pytest.importorskip("httpx", reason="RemoteRuntime needs the `remote` extra: pip install pcl-sdk[remote]")
x509 = pytest.importorskip("cryptography.x509", reason="the TLS tests mint a certificate with `cryptography`")

from cryptography.hazmat.primitives import hashes, serialization  # noqa: E402
from cryptography.hazmat.primitives.asymmetric import ec  # noqa: E402
from cryptography.x509.oid import NameOID  # noqa: E402

import pcl_sdk  # noqa: E402
from pcl_sdk import Image, MessageMetadata, RemoteError, RemoteRuntime, RequestMetadata, Secret, UsageError  # noqa: E402

TOKEN = "tok-live-0123456789-MARKER"


@dataclass
class Seen:
    method: str
    path: str
    headers: dict[str, str]
    body: bytes


@dataclass
class Script:
    """What a local server does: a handler per path, and a record of what it received."""

    seen: list[Seen] = field(default_factory=list)
    routes: dict[str, Callable[[Seen], tuple[int, dict[str, str], bytes]]] = field(default_factory=dict)

    def on(self, path: str, fn: Callable[[Seen], tuple[int, dict[str, str], bytes]]) -> None:
        self.routes[path] = fn


def ok(output: str = "Two incidents.") -> tuple[int, dict[str, str], bytes]:
    body = {
        "success": True,
        "data": {
            "kind": "persona",
            "target": "Analyst",
            "output": output,
            "usage": {"input": 30, "output": 4, "total": 34},
            "durationMs": 12,
        },
    }
    return 200, {}, json.dumps(body).encode()


def make_handler(script: Script) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def handle_any(self) -> None:
            length = int(self.headers.get("content-length", "0"))
            body = self.rfile.read(length) if length else b""
            seen = Seen(self.command, self.path, {k.lower(): v for k, v in self.headers.items()}, body)
            script.seen.append(seen)
            route = script.routes.get(self.path.split("?")[0])
            status, headers, payload = route(seen) if route else (404, {}, b'{"success":false,"error":{"code":"NOT_FOUND","message":"no"}}')
            self.send_response(status)
            for key, value in headers.items():
                self.send_header(key, value)
            if "Content-Length" not in headers and "content-length" not in headers:
                self.send_header("Content-Length", str(len(payload)))
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(payload)
            self.close_connection = True

        do_GET = do_POST = do_PUT = handle_any  # noqa: N815

        def log_message(self, *args: object) -> None:
            pass

    return Handler


class Server:
    def __init__(self, script: Script, *, context: ssl.SSLContext | None = None) -> None:
        self.script = script
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(script))
        self.httpd.handle_error = lambda *a, **k: None  # type: ignore[method-assign]
        if context is not None:
            self.httpd.socket = context.wrap_socket(self.httpd.socket, server_side=True)
        self.port = self.httpd.server_port
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        self.scheme = "https" if context is not None else "http"

    @property
    def url(self) -> str:
        return f"{self.scheme}://localhost:{self.port}"

    def close(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()


@pytest.fixture
def server() -> Iterator[Server]:
    running = Server(Script())
    yield running
    running.close()


@pytest.fixture(scope="module")
def certificate(tmp_path_factory: pytest.TempPathFactory) -> tuple[Path, Path]:
    directory = tmp_path_factory.mktemp("tls")
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "localhost")])
    import ipaddress

    now = datetime.datetime.now(datetime.UTC)
    cert = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes=5))
        .not_valid_after(now + datetime.timedelta(days=1))
        .add_extension(
            x509.SubjectAlternativeName([x509.DNSName("localhost"), x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]),
            critical=False,
        )
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .sign(key, hashes.SHA256())
    )
    cert_file, key_file = directory / "cert.pem", directory / "key.pem"
    cert_file.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    key_file.write_bytes(
        key.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
        )
    )
    return cert_file, key_file


def tls_context(certificate: tuple[Path, Path], *, maximum: ssl.TLSVersion | None = None, minimum: ssl.TLSVersion | None = None) -> ssl.SSLContext:
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(certificate[0], certificate[1])
    if maximum is not None:
        context.maximum_version = maximum
    if minimum is not None:
        context.minimum_version = minimum
    return context


def everything_said(error: BaseException) -> str:
    """Every way an exception can be shown: str, repr, traceback, its causes."""
    parts = ["".join(traceback.format_exception(error)), str(error), repr(error)]
    for chained in (error.__cause__, error.__context__):
        if chained is not None:
            parts.append(everything_said(chained))
    return "\n".join(parts)


# ── P14: HTTPS beyond loopback, TLS 1.3, verified ─────────────────────────────


@pytest.mark.parametrize(
    "url",
    ["http://example.com", "http://203.0.113.9:8080", "http://[2001:db8::1]/", "http://localhost.evil.example", "http://10.0.0.5"],
)
def test_remote_refuses_plain_http_beyond_loopback(url: str, monkeypatch: pytest.MonkeyPatch) -> None:
    def no_network(*_a: object, **_k: object) -> None:
        raise AssertionError("a connection was attempted")

    monkeypatch.setattr(socket, "create_connection", no_network)
    monkeypatch.setattr(socket.socket, "connect", no_network)
    with pytest.raises(UsageError) as refused:
        RemoteRuntime(url, token=TOKEN)
    assert "localhost only" in str(refused.value) and TOKEN not in str(refused.value)


@pytest.mark.parametrize("url", ["http://localhost:9", "http://127.0.0.1:9", "http://127.0.0.2:9", "http://[::1]:9", "https://example.com"])
def test_loopback_may_use_plain_http_and_anything_may_use_https(url: str) -> None:
    RemoteRuntime(url, token=TOKEN)


@pytest.mark.parametrize("url", ["https://user:Zq9-secretpw@example.com", "ftp://example.com", "https://", "example.com", "https://example.com/?a=1"])
def test_a_url_with_credentials_another_scheme_or_a_query_is_refused(url: str) -> None:
    with pytest.raises(UsageError) as refused:
        RemoteRuntime(url, token=TOKEN)
    assert "Zq9-secretpw" not in str(refused.value)


async def test_remote_refuses_a_tls12_only_server(certificate: tuple[Path, Path]) -> None:
    old = Server(Script(), context=tls_context(certificate, maximum=ssl.TLSVersion.TLSv1_2))
    old.script.on("/api/v1/execute", lambda _s: ok())
    try:
        async with RemoteRuntime(old.url, token=TOKEN, ca_file=certificate[0]) as remote:
            with pytest.raises(RemoteError) as refused:
                await remote.send("Analyst", "hello")
        assert refused.value.code == "TLS" and "TLS 1.3" in str(refused.value)
        assert old.script.seen == [], "no request reached a server that could only speak TLS 1.2"
        assert TOKEN not in everything_said(refused.value)
    finally:
        old.close()


async def test_a_tls13_server_with_a_trusted_certificate_is_served(certificate: tuple[Path, Path]) -> None:
    good = Server(Script(), context=tls_context(certificate, minimum=ssl.TLSVersion.TLSv1_3))
    good.script.on("/api/v1/execute", lambda _s: ok())
    try:
        async with RemoteRuntime(good.url, token=TOKEN, ca_file=certificate[0]) as remote:
            answer = await remote.send("Analyst", "hello")
        assert answer.content == "Two incidents." and answer.usage.total == 34
    finally:
        good.close()


async def test_a_certificate_the_client_does_not_trust_is_refused_and_cannot_be_waved_through(
    certificate: tuple[Path, Path],
) -> None:
    server_ = Server(Script(), context=tls_context(certificate, minimum=ssl.TLSVersion.TLSv1_3))
    try:
        async with RemoteRuntime(server_.url, token=TOKEN) as remote:  # no ca_file: the system store
            with pytest.raises(RemoteError) as refused:
                await remote.send("Analyst", "hello")
        assert refused.value.code == "TLS"
        assert server_.script.seen == []
        # There is no switch to turn verification off.
        parameters = inspect.signature(RemoteRuntime.__init__).parameters
        assert not {"verify", "ssl", "ssl_context", "insecure", "verify_ssl"} & set(parameters)
        assert not {"verify", "ssl", "ssl_context", "insecure"} & set(inspect.signature(pcl_sdk.RegistryClient.__init__).parameters)
    finally:
        server_.close()


def test_the_client_context_is_tls13_with_verification_and_hostname_checking() -> None:
    from pcl_sdk._http import tls_context as build

    context = build(None)
    assert context.minimum_version == ssl.TLSVersion.TLSv1_3
    assert context.verify_mode == ssl.CERT_REQUIRED and context.check_hostname is True


# ── the token ─────────────────────────────────────────────────────────────────


async def test_token_never_in_repr_or_exception(
    server: Server, certificate: tuple[Path, Path], caplog: pytest.LogCaptureFixture
) -> None:
    server.script.on("/api/v1/execute", lambda _s: (401, {}, b'{"success":false,"error":{"code":"UNAUTHORIZED","message":"Authentication required."}}'))
    server.script.on("/api/v1/big", lambda _s: (200, {}, b"x" * 5000))
    server.script.on("/api/v1/execute-redirect", lambda _s: (307, {"Location": "http://localhost:1/steal"}, b""))
    failures: list[BaseException] = []
    clients: list[Any] = []
    with caplog.at_level(logging.DEBUG):
        for token in (TOKEN, Secret(TOKEN), lambda: TOKEN):
            remote = RemoteRuntime(server.url, token=token)
            clients.append(remote)
            with pytest.raises(RemoteError) as refused:
                await remote.send("Analyst", "hello")  # 401
            failures.append(refused.value)
            await remote.aclose()
        # A server that is not there, a TLS failure, a redirect elsewhere: each its own path.
        gone = RemoteRuntime("http://localhost:9", token=TOKEN, timeout=pcl_sdk_timeout(2))
        clients.append(gone)
        with pytest.raises(RemoteError) as unreachable:
            await gone.send("Analyst", "hello")
        failures.append(unreachable.value)
        secure = Server(Script(), context=tls_context(certificate, maximum=ssl.TLSVersion.TLSv1_2))
        try:
            handshake = RemoteRuntime(secure.url, token=TOKEN, ca_file=certificate[0])
            clients.append(handshake)
            with pytest.raises(RemoteError) as tls:
                await handshake.send("Analyst", "hello")
            failures.append(tls.value)
        finally:
            secure.close()
    for client in clients:
        assert TOKEN not in repr(client) and TOKEN not in str(client)
        # Nor in anything the client holds, as a debugger or a ``vars()`` dump would show it.
        assert TOKEN not in repr(vars(client)) and TOKEN not in repr(vars(client._http))
        assert TOKEN not in repr(client._http._tokens) and TOKEN not in str(client._http._tokens)
    for failure in failures:
        assert TOKEN not in everything_said(failure)
    assert TOKEN not in caplog.text
    assert "tok-live" not in repr(Secret(TOKEN)) and "tok-live" not in str(Secret(TOKEN))
    assert failures[0].status == 401 and failures[0].code == "UNAUTHORIZED"


def pcl_sdk_timeout(seconds: int) -> Any:
    import datetime as dt

    return dt.timedelta(seconds=seconds)


@pytest.mark.parametrize("bad", ["", "a\r\nX-Injected: 1", "tok\x00en"])
async def test_a_token_no_header_can_carry_is_refused_without_being_shown(server: Server, bad: str) -> None:
    async with RemoteRuntime(server.url, token=bad) as remote:
        with pytest.raises(UsageError) as refused:
            await remote.send("Analyst", "hello")
    assert "Injected" not in str(refused.value) and server.script.seen == []


async def test_a_token_provider_is_called_for_each_request(server: Server) -> None:
    server.script.on("/api/v1/execute", lambda _s: ok())
    issued: list[str] = []

    async def provider() -> str:
        issued.append(f"t{len(issued) + 1}")
        return issued[-1]

    async with RemoteRuntime(server.url, token=provider) as remote:
        await remote.send("Analyst", "one")
        await remote.send("Analyst", "two")
    assert [s.headers["authorization"] for s in server.script.seen] == ["Bearer t1", "Bearer t2"]


# ── redirects ─────────────────────────────────────────────────────────────────


async def test_redirect_never_forwards_authorization() -> None:
    elsewhere = Server(Script())
    elsewhere.script.on("/steal", lambda _s: ok())
    origin = Server(Script())
    origin.script.on("/api/v1/execute", lambda _s: (307, {"Location": f"http://localhost:{elsewhere.port}/steal"}, b""))
    try:
        async with RemoteRuntime(origin.url, token=TOKEN) as remote:
            with pytest.raises(RemoteError) as refused:
                await remote.send("Analyst", "a prompt that is not for anyone else")
        assert refused.value.code == "REDIRECT_REFUSED"
        assert elsewhere.script.seen == [], "nothing, token or body, was sent to the other origin"
        assert origin.script.seen[0].headers["authorization"] == f"Bearer {TOKEN}"
        assert TOKEN not in everything_said(refused.value)
    finally:
        origin.close()
        elsewhere.close()


async def test_a_redirect_to_another_port_or_scheme_of_the_same_host_is_another_origin() -> None:
    elsewhere = Server(Script())
    elsewhere.script.on("/api/v1/execute", lambda _s: ok())
    origin = Server(Script())
    origin.script.on("/api/v1/execute", lambda _s: (308, {"Location": f"http://localhost:{elsewhere.port}/api/v1/execute"}, b""))
    try:
        async with RemoteRuntime(origin.url, token=TOKEN) as remote:
            with pytest.raises(RemoteError) as refused:
                await remote.send("Analyst", "x")
        assert refused.value.code == "REDIRECT_REFUSED" and elsewhere.script.seen == []
    finally:
        origin.close()
        elsewhere.close()


async def test_a_same_origin_redirect_keeps_the_method_the_body_and_the_token_for_307() -> None:
    origin = Server(Script())
    origin.script.on("/api/v1/execute", lambda _s: (307, {"Location": "/api/v1/execute-v2"}, b""))
    origin.script.on("/api/v1/execute-v2", lambda _s: ok("moved"))
    try:
        async with RemoteRuntime(origin.url, token=TOKEN) as remote:
            answer = await remote.send("Analyst", "hello")
        assert answer.content == "moved"
        first, second = origin.script.seen
        assert second.method == "POST" and second.body == first.body
        assert second.headers["authorization"] == first.headers["authorization"] == f"Bearer {TOKEN}"
    finally:
        origin.close()


async def test_a_redirect_loop_is_cut() -> None:
    origin = Server(Script())
    origin.script.on("/api/v1/execute", lambda _s: (307, {"Location": "/api/v1/execute"}, b""))
    try:
        async with RemoteRuntime(origin.url, token=TOKEN) as remote:
            with pytest.raises(RemoteError) as refused:
                await remote.send("Analyst", "x")
        assert refused.value.code == "REDIRECT_REFUSED" and len(origin.script.seen) <= 5
    finally:
        origin.close()


# ── the route's body, exactly ─────────────────────────────────────────────────


async def test_the_body_is_exactly_the_routes_and_there_is_no_caller(server: Server) -> None:
    server.script.on("/api/v1/execute", lambda _s: ok())
    async with RemoteRuntime(server.url, token=TOKEN) as remote:
        await remote.send("Analyst", "hello")
        await remote.send(
            "Analyst",
            "with extras",
            metadata=MessageMetadata(topic="billing", tags=["a", "b"], priority="high"),
            images=[Image("image/png", b"\x89PNG-bytes")],
        )
        await remote.send_to_team("Pair", "to the team")
        server.script.on("/api/v1/execute", lambda _s: (200, {}, json.dumps({"success": True, "data": {"kind": "workflow", "target": "Greet", "output": {"ok": 1}, "usage": {"input": 1, "output": 1, "total": 2}, "durationMs": 1}}).encode()))
        out = await remote.run_workflow("Greet", {"name": "Ada"}, request=RequestMetadata(topic="t"))
    bodies = [json.loads(s.body) for s in server.script.seen]
    assert bodies[0] == {"kind": "persona", "target": "Analyst", "input": "hello"}
    assert bodies[1] == {
        "kind": "persona",
        "target": "Analyst",
        "input": "with extras",
        "request": {"topic": "billing", "priority": "high", "tags": ["a", "b"]},
        "images": [{"mediaType": "image/png", "data": base64.b64encode(b"\x89PNG-bytes").decode()}],
    }
    assert bodies[2] == {"kind": "team", "target": "Pair", "input": "to the team"}
    assert bodies[3] == {"kind": "workflow", "target": "Greet", "input": {"name": "Ada"}, "request": {"topic": "t"}}
    assert out == {"ok": 1}
    for body in bodies:
        assert set(body) <= {"kind", "target", "input", "request", "images"}
        assert "caller" not in json.dumps(body)
    for method in (RemoteRuntime.send, RemoteRuntime.send_to_team, RemoteRuntime.run_workflow):
        assert "caller" not in inspect.signature(method).parameters and "args" not in inspect.signature(method).parameters
    assert {s.path for s in server.script.seen} == {"/api/v1/execute"}
    assert all(s.method == "POST" and s.headers["content-type"] == "application/json" for s in server.script.seen)


async def test_the_routes_closed_errors_are_the_clients(server: Server) -> None:
    server.script.on("/api/v1/execute", lambda _s: (404, {}, b'{"success":false,"error":{"code":"EXECUTE_NOT_FOUND","message":"No such target.","status":404}}'))
    async with RemoteRuntime(server.url, token=TOKEN) as remote:
        with pytest.raises(RemoteError) as refused:
            await remote.send("Nobody", "hello")
    assert refused.value.code == "EXECUTE_NOT_FOUND" and refused.value.status == 404
    from pcl_sdk._generated_errors import REMOTE_CODES

    assert refused.value.code in REMOTE_CODES


# ── bounds ────────────────────────────────────────────────────────────────────


async def test_a_response_over_the_bound_is_refused_whatever_it_declares(server: Server) -> None:
    server.script.on("/api/v1/execute", lambda _s: (200, {"Content-Length": "5000"}, b"x" * 5000))
    async with RemoteRuntime(server.url, token=TOKEN, max_response_bytes=1024) as remote:
        with pytest.raises(RemoteError) as declared:
            await remote.send("Analyst", "x")
    assert declared.value.code == "RESPONSE_TOO_LARGE"

    class Lying(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def do_POST(self) -> None:  # noqa: N802
            length = int(self.headers.get("content-length", "0"))
            self.rfile.read(length)
            self.send_response(200)
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            for _ in range(10):
                chunk = b"y" * 1000
                self.wfile.write(f"{len(chunk):x}\r\n".encode() + chunk + b"\r\n")
            self.wfile.write(b"0\r\n\r\n")

        def log_message(self, *args: object) -> None:
            pass

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Lying)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        async with RemoteRuntime(f"http://localhost:{httpd.server_port}", token=TOKEN, max_response_bytes=1024) as remote:
            with pytest.raises(RemoteError) as streamed:
                await remote.send("Analyst", "x")
        assert streamed.value.code == "RESPONSE_TOO_LARGE"
    finally:
        httpd.shutdown()


async def test_a_compressed_response_is_refused_not_inflated(server: Server) -> None:
    server.script.on("/api/v1/execute", lambda _s: (200, {"Content-Encoding": "gzip"}, b"\x1f\x8b not really"))
    async with RemoteRuntime(server.url, token=TOKEN) as remote:
        with pytest.raises(RemoteError) as refused:
            await remote.send("Analyst", "x")
    assert refused.value.code == "BAD_RESPONSE"
    assert server.script.seen[0].headers["accept-encoding"] == "identity"


async def test_what_is_not_the_routes_envelope_is_refused(server: Server) -> None:
    for payload in (b"<html>bad gateway</html>", b'{"hello": "world"}', b'{"success": true, "data": {"output": 3}}'):
        server.script.on("/api/v1/execute", lambda _s, p=payload: (200, {}, p))
        async with RemoteRuntime(server.url, token=TOKEN) as remote:
            with pytest.raises(RemoteError) as refused:
                await remote.send("Analyst", "x")
        assert refused.value.code == "BAD_RESPONSE"


# ── the registry client ───────────────────────────────────────────────────────


async def test_registry_client_reads_the_adr056_routes_and_one_segment_is_one_segment(server: Server) -> None:
    server.script.on("/api/v1/search", lambda _s: (200, {}, b'{"success":true,"data":{"results":[]}}'))
    server.script.on("/api/v1/artifacts", lambda _s: (200, {}, b'{"success":true,"data":{"artifacts":[],"pagination":{"total":0}}}'))
    server.script.on("/api/v1/artifacts/abc/versions/latest", lambda _s: (200, {}, b'{"success":true,"data":{"version":"1.0.0"}}'))
    async with pcl_sdk.RegistryClient(server.url, token=TOKEN) as registry:
        assert await registry.search("analyst", type="persona", fuzzy=True) == {"results": []}
        assert (await registry.list(tags=["a", "b"], published=True, limit=5))["pagination"] == {"total": 0}
        assert (await registry.latest("abc"))["version"] == "1.0.0"
        with pytest.raises(RemoteError):
            await registry.get("../../auth/me")  # one identifier, one segment: it cannot walk
    paths = [s.path for s in server.script.seen]
    assert paths[0] == "/api/v1/search?q=analyst&type=persona&fuzzy=true"
    assert paths[1] == "/api/v1/artifacts?tags=a%2Cb&published=true&limit=5"
    assert paths[3] == "/api/v1/artifacts/..%2F..%2Fauth%2Fme"
    assert all(s.headers["authorization"] == f"Bearer {TOKEN}" for s in server.script.seen)


async def test_registry_client_has_the_same_rules_as_remote_runtime() -> None:
    with pytest.raises(UsageError):
        pcl_sdk.RegistryClient("http://registry.example.com", token=TOKEN)
    secret_client = pcl_sdk.RegistryClient("https://registry.example.com", token=Secret(TOKEN))
    assert TOKEN not in repr(secret_client)
    await secret_client.aclose()
