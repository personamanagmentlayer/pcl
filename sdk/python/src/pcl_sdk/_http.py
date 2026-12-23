"""The HTTP client of ``RemoteRuntime`` and ``RegistryClient`` (ADR-073 P14, D4 amended L).

``httpx`` is the extra ``pcl-sdk[remote]``; it is imported when the first client
is built, so ``import pcl_sdk`` needs nothing beyond the standard library.

The rules, each held here and pinned by a named test:

- **HTTPS beyond loopback.** ``http://`` is accepted for ``localhost``, ``127.0.0.0/8``
  and ``::1`` only (mirror of ADR-049 B7); a URL with credentials in it is refused.
- **TLS 1.3, verified.** The context is built here with ``minimum_version =
  TLSv1_3`` and ``CERT_REQUIRED`` with hostname checking; there is no option to
  turn verification off. A private CA is a ``ca_file``. Proxy variables and
  ``SSL_CERT_FILE`` are not read (``trust_env=False``).
- **A redirect never carries the token to another origin.** Only same-origin
  redirects are followed (at most 3, method and body kept for 307/308); any other
  is refused, and nothing is sent to its target.
- **The token never appears** in a ``repr``, ``str``, exception or log. A token
  provider (a callable) is called for each request, so a rotating token works.
- **Bounded responses.** Read as raw bytes (no decompression: ``Accept-Encoding:
  identity``), refused past ``max_response_bytes``.
- **Nothing on disk.** No cookie jar, no cache, no netrc.
"""

from __future__ import annotations

import inspect
import ipaddress
import json
import os
import ssl
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from datetime import timedelta
from types import TracebackType
from typing import TYPE_CHECKING, Any, Final, Self
from urllib.parse import SplitResult, urlsplit, urlunsplit

from pcl_sdk._errors import RemoteError, UsageError
from pcl_sdk._program import JsonValue
from pcl_sdk._secret import Secret
from pcl_sdk._version import __version__

if TYPE_CHECKING:
    import httpx

type TokenProvider = Callable[[], str | Awaitable[str]]
type Token = str | Secret | TokenProvider

_MAX_REDIRECTS: Final = 3
_FORBIDDEN_HEADER_CHARS: Final = ("\r", "\n", "\x00")
DEFAULT_MAX_RESPONSE_BYTES: Final = 8 << 20


@dataclass(frozen=True, slots=True)
class Origin:
    scheme: str
    host: str
    port: int

    def __str__(self) -> str:
        return f"{self.scheme}://{self.host}:{self.port}"


def is_loopback(host: str) -> bool:
    """``localhost`` or a loopback address; no name is resolved."""
    if host.lower() == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def parse_base_url(url: str) -> tuple[SplitResult, Origin]:
    """Validates a base URL: scheme, host, no credentials, HTTPS beyond loopback."""
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise UsageError("the server URL must be http(s)://host[:port][/prefix]")
    if parts.username is not None or parts.password is not None:
        raise UsageError("the server URL may not carry credentials: pass the token separately")
    if parts.query or parts.fragment:
        raise UsageError("the server URL names a server, not a query")
    if parts.scheme == "http" and not is_loopback(parts.hostname):
        raise UsageError(
            "http:// is accepted for localhost only: a token or a prompt over plain HTTP crosses the "
            "network in the clear. Use https:// (TLS 1.3 with a verified certificate)"
        )
    port = parts.port or (443 if parts.scheme == "https" else 80)
    return parts, Origin(parts.scheme, parts.hostname.lower(), port)


def tls_context(ca_file: str | os.PathLike[str] | None) -> ssl.SSLContext:
    """TLS 1.3 minimum, certificate and hostname verified, no way to relax either."""
    context = ssl.create_default_context(cafile=None if ca_file is None else os.fspath(ca_file))
    context.minimum_version = ssl.TLSVersion.TLSv1_3
    context.verify_mode = ssl.CERT_REQUIRED
    context.check_hostname = True
    return context


class _TokenSource:
    """Where a request's token comes from; shows nothing."""

    __slots__ = ("_provider", "_static")

    def __init__(self, token: Token | None) -> None:
        self._static: Secret | None = None
        self._provider: TokenProvider | None = None
        if token is None:
            return
        if isinstance(token, Secret):
            self._static = token
        elif isinstance(token, str):
            self._static = Secret(token)
        elif callable(token):
            self._provider = token
        else:
            raise UsageError("token is a str, a pcl_sdk.Secret or a callable returning one of them")

    async def header(self) -> str | None:
        if self._provider is not None:
            value = self._provider()
            if inspect.isawaitable(value):
                value = await value
            if not isinstance(value, str):
                raise UsageError("a token provider returns the token as a str")
            text = value
        elif self._static is not None:
            text = self._static.wire()
        else:
            return None
        if not text or any(c in text for c in _FORBIDDEN_HEADER_CHARS):
            raise UsageError("the token is empty or contains a character no header can carry")
        return f"Bearer {text}"

    def __repr__(self) -> str:
        return "TokenSource(<hidden>)"

    __str__ = __repr__


def _is_tls_failure(error: BaseException | None) -> bool:
    seen = 0
    while error is not None and seen < 8:
        if isinstance(error, ssl.SSLError):
            return True
        error = error.__cause__ or error.__context__
        seen += 1
    return False


class HttpClient:
    """A bounded, token-safe JSON client for one server."""

    def __init__(
        self,
        url: str,
        *,
        token: Token | None,
        ca_file: str | os.PathLike[str] | None,
        timeout: timedelta,
        max_response_bytes: int,
    ) -> None:
        self._parts, self._origin = parse_base_url(url)
        self._tokens = _TokenSource(token)
        self._max = max_response_bytes
        self._timeout = timeout.total_seconds()
        self._ssl = tls_context(ca_file) if self._origin.scheme == "https" else None
        self._client: httpx.AsyncClient | None = None

    def __repr__(self) -> str:
        return f"HttpClient({self._origin})"

    @staticmethod
    def _module() -> Any:
        """The ``httpx`` module, or the refusal that names the extra to install."""
        try:
            import httpx
        except ImportError:
            raise UsageError(
                "RemoteRuntime and RegistryClient need an HTTP client: pip install `pcl-sdk[remote]`"
            ) from None
        return httpx

    def _http(self) -> httpx.AsyncClient:
        if self._client is None:
            httpx = self._module()
            self._client = httpx.AsyncClient(
                verify=self._ssl if self._ssl is not None else True,
                follow_redirects=False,
                trust_env=False,
                timeout=httpx.Timeout(self._timeout),
                headers={"User-Agent": f"pcl-sdk/{__version__}"},
                limits=httpx.Limits(max_connections=16, max_keepalive_connections=4),
            )
        return self._client

    async def aclose(self) -> None:
        client, self._client = self._client, None
        if client is not None:
            await client.aclose()

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(
        self, exc_type: type[BaseException] | None, exc: BaseException | None, tb: TracebackType | None
    ) -> None:
        await self.aclose()

    def _url(self, path: str, query: Mapping[str, str] | None) -> str:
        base = self._parts.path.rstrip("/")
        from urllib.parse import urlencode

        return urlunsplit(
            (self._parts.scheme, self._parts.netloc, f"{base}{path}", urlencode(query) if query else "", "")
        )

    async def request(
        self,
        method: str,
        path: str,
        *,
        query: Mapping[str, str] | None = None,
        body: JsonValue = None,
        has_body: bool = False,
    ) -> JsonValue:
        """One request; returns the ``data`` of the server's success envelope."""
        httpx = self._module()
        url = self._url(path, query)
        content = json.dumps(body, ensure_ascii=False, allow_nan=False).encode("utf-8") if has_body else None
        origin = self._origin
        for _hop in range(_MAX_REDIRECTS + 1):
            headers = {"Accept": "application/json", "Accept-Encoding": "identity"}
            if content is not None:
                headers["Content-Type"] = "application/json"
            authorization = await self._tokens.header()
            if authorization is not None:
                headers["Authorization"] = authorization
            try:
                request = self._http().build_request(method, url, headers=headers, content=content)
                response = await self._http().send(request, stream=True)
            except httpx.HTTPError as error:
                raise self._transport_error(error) from None
            try:
                status = response.status_code
                if 300 <= status < 400:
                    location = response.headers.get("location")
                    target = self._follow(url, location, origin, status, method)
                    if target is None:
                        raise RemoteError(
                            f"the server redirected to another origin or in a way this client does not "
                            f"follow (HTTP {status}); the token was not sent there",
                            code="REDIRECT_REFUSED",
                            status=status,
                        )
                    url = target
                    continue
                payload = await self._read(response)
            except httpx.HTTPError as error:
                raise self._transport_error(error) from None
            finally:
                await response.aclose()
            return self._envelope(status, payload)
        raise RemoteError("too many redirects", code="REDIRECT_REFUSED")

    def _follow(self, current: str, location: str | None, origin: Origin, status: int, method: str) -> str | None:
        """The same-origin target of a redirect, or ``None`` when it is not to be followed."""
        if location is None or status not in (301, 302, 303, 307, 308):
            return None
        if status in (301, 302, 303) and method != "GET":
            return None
        from urllib.parse import urljoin

        target = urljoin(current, location)
        parts = urlsplit(target)
        if parts.hostname is None or parts.username is not None or parts.password is not None:
            return None
        port = parts.port or (443 if parts.scheme == "https" else 80)
        if Origin(parts.scheme, parts.hostname.lower(), port) != origin:
            return None
        return target

    async def _read(self, response: httpx.Response) -> bytes:
        encoding = response.headers.get("content-encoding", "identity").lower()
        if encoding not in ("", "identity"):
            raise RemoteError("the server compressed a response that was asked in the clear", code="BAD_RESPONSE")
        declared = response.headers.get("content-length")
        if declared is not None and declared.isdigit() and int(declared) > self._max:
            raise RemoteError(
                f"the response is {declared} bytes; this client reads at most {self._max}",
                code="RESPONSE_TOO_LARGE",
                status=response.status_code,
            )
        chunks: list[bytes] = []
        total = 0
        async for chunk in response.aiter_raw():
            total += len(chunk)
            if total > self._max:
                raise RemoteError(
                    f"the response exceeds {self._max} bytes; it was not read further",
                    code="RESPONSE_TOO_LARGE",
                    status=response.status_code,
                )
            chunks.append(chunk)
        return b"".join(chunks)

    def _envelope(self, status: int, payload: bytes) -> JsonValue:
        def refuse_constant(name: str) -> object:
            raise ValueError(name)

        try:
            document = json.loads(payload.decode("utf-8"), parse_constant=refuse_constant) if payload else None
        except (ValueError, UnicodeDecodeError, RecursionError):
            document = None
        if isinstance(document, dict) and document.get("success") is True and 200 <= status < 300:
            return document.get("data")
        if isinstance(document, dict) and isinstance(document.get("error"), dict):
            error = document["error"]
            code = error.get("code")
            message = error.get("message")
            raise RemoteError(
                (message if isinstance(message, str) else "the server refused the request")[:300],
                code=code if isinstance(code, str) and code.isupper() else "REMOTE",
                status=status,
            )
        raise RemoteError(
            f"the server answered HTTP {status} with something other than the route's envelope",
            code="BAD_RESPONSE",
            status=status,
        )

    def _transport_error(self, error: BaseException) -> RemoteError:
        """A failure to talk to the server, named by its kind and the origin, never by its text."""
        kind = type(error).__name__
        if _is_tls_failure(error):
            return RemoteError(
                f"the TLS handshake with {self._origin} failed ({kind}): this client requires TLS 1.3 "
                "and a certificate it can verify (pass ca_file= for a private CA)",
                code="TLS",
            )
        return RemoteError(f"could not complete the request to {self._origin} ({kind})", code="TRANSPORT")
