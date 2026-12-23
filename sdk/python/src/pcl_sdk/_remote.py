"""``RemoteRuntime``, ``RegistryClient`` and the ``Runner`` protocol (ADR-073 D1, D4 amended E, P14).

``RemoteRuntime`` speaks the body of ``POST /api/v1/execute`` exactly: ``{kind,
target, input, request?, images?}`` (``src/http/routes/execute.ts``, ADR-049 B4).
There is no ``caller``: the server takes the subject from the token, and a client
that asserted one would impersonate. There is no extension point: they live in the
server's process. A method that needs one does not exist here (absent, not
refusing), so the type checker says it.

What a remote answer is, honestly: the route returns the answer's text, the
tokens used and the duration, not a ``Response`` (no id, no confidence, no tool
calls). :class:`RemoteAnswer` carries what the route carries; ``pcl_sdk.Runner``
is the intersection of the two runtimes, whose answer is anything with
``.content``.
"""

from __future__ import annotations

import os
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import timedelta
from types import TracebackType
from typing import Any, Literal, Protocol, Self, cast, runtime_checkable

from pcl_sdk._errors import RemoteError, UsageError
from pcl_sdk._generated_protocol import MessageMetadata, RequestMetadata
from pcl_sdk._http import DEFAULT_MAX_RESPONSE_BYTES, HttpClient, Token
from pcl_sdk._program import I, JsonValue, O, Persona, Team, Workflow
from pcl_sdk._types import Image

_EXECUTE = "/api/v1/execute"


@dataclass(frozen=True, slots=True)
class RemoteUsage:
    """Tokens a remote execution spent, as the route reports them."""

    input: int
    output: int
    total: int


@dataclass(frozen=True, slots=True)
class RemoteAnswer:
    """The answer of a persona or a team through the remote route."""

    kind: Literal["persona", "team"]
    target: str
    content: str
    usage: RemoteUsage
    duration_ms: int


@runtime_checkable
class Answer(Protocol):
    """What both runtimes' answers have: the text."""

    @property
    def content(self) -> str: ...


class Runner(Protocol):
    """What ``pcl_sdk.Runtime`` and ``pcl_sdk.RemoteRuntime`` share (ADR-073 D4 amended E).

    Exactly what the remote route carries: a target, a text or an input, request
    metadata and images. ``args``, ``caller``, routers, streaming, events and the
    extension points are the local runtime's alone. Application code written
    against ``Runner`` moves between the two without change.
    """

    async def send(
        self, target: str, text: str, *, metadata: MessageMetadata | None = None, images: Sequence[Image] = ()
    ) -> Answer: ...

    async def send_to_team(
        self, team: str, text: str, *, metadata: MessageMetadata | None = None, images: Sequence[Image] = ()
    ) -> Answer: ...

    async def run_workflow(
        self,
        workflow: str,
        input: JsonValue,
        *,
        request: RequestMetadata | None = None,
        images: Sequence[Image] = (),
    ) -> JsonValue: ...


def _request_of(metadata: MessageMetadata | RequestMetadata | None) -> JsonValue:
    return None if metadata is None else metadata.to_wire()


class RemoteRuntime:
    """A governed execution route of a ``pcl serve http`` (ADR-049), called over HTTPS.

    ``token`` is the bearer token of an account that holds the ``executor`` role: a
    ``str``, a :class:`~pcl_sdk.Secret`, or a callable returning one (called for each
    request, so a short-lived token can be refreshed). It appears in no ``repr``,
    exception or log. ``http://`` is accepted for ``localhost`` only; TLS is 1.3 with a
    verified certificate (``ca_file`` names a private CA); a redirect to another
    origin is refused and nothing is sent to it. Requires ``pcl-sdk[remote]``.
    """

    def __init__(
        self,
        url: str,
        *,
        token: Token | None = None,
        ca_file: str | os.PathLike[str] | None = None,
        timeout: timedelta = timedelta(seconds=120),
        max_response_bytes: int = DEFAULT_MAX_RESPONSE_BYTES,
    ) -> None:
        self._http = HttpClient(
            url, token=token, ca_file=ca_file, timeout=timeout, max_response_bytes=max_response_bytes
        )

    def __repr__(self) -> str:
        return f"RemoteRuntime({self._http!r})"

    async def aclose(self) -> None:
        await self._http.aclose()

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(
        self, exc_type: type[BaseException] | None, exc: BaseException | None, tb: TracebackType | None
    ) -> None:
        await self.aclose()

    async def _execute(
        self,
        kind: Literal["persona", "team", "workflow"],
        target: str,
        input: JsonValue,
        request: JsonValue,
        images: Sequence[Image],
    ) -> Mapping[str, JsonValue]:
        body: dict[str, JsonValue] = {"kind": kind, "target": target, "input": input}
        if request is not None:
            body["request"] = request
        if images:
            body["images"] = [image.to_input().to_wire() for image in images]
        data = await self._http.request("POST", _EXECUTE, body=body, has_body=True)
        if not isinstance(data, dict):
            raise RemoteError("the route answered without a data object", code="BAD_RESPONSE")
        return data

    async def _answer(
        self,
        kind: Literal["persona", "team"],
        target: str,
        text: str,
        metadata: MessageMetadata | None,
        images: Sequence[Image],
    ) -> RemoteAnswer:
        data = await self._execute(kind, target, text, _request_of(metadata), images)
        output, usage, duration = data.get("output"), data.get("usage"), data.get("durationMs")
        if not isinstance(output, str) or not isinstance(usage, dict) or not isinstance(duration, int):
            raise RemoteError("the route's answer is not the shape it documents", code="BAD_RESPONSE")
        counts = [usage.get(key) for key in ("input", "output", "total")]
        if not all(isinstance(n, int) and not isinstance(n, bool) for n in counts):
            raise RemoteError("the route's usage is not the shape it documents", code="BAD_RESPONSE")
        used = cast("list[int]", counts)
        return RemoteAnswer(
            kind=kind,
            target=target,
            content=output,
            usage=RemoteUsage(input=used[0], output=used[1], total=used[2]),
            duration_ms=duration,
        )

    async def send(
        self,
        target: str | Persona[Any],
        text: str,
        *,
        metadata: MessageMetadata | None = None,
        images: Sequence[Image] = (),
    ) -> RemoteAnswer:
        """Sends ``text`` to a persona the server lists. ``metadata`` travels as the route's ``request``."""
        name = target if isinstance(target, str) else target.name
        return await self._answer("persona", name, text, metadata, images)

    async def send_to_team(
        self,
        team: str | Team,
        text: str,
        *,
        metadata: MessageMetadata | None = None,
        images: Sequence[Image] = (),
    ) -> RemoteAnswer:
        name = team if isinstance(team, str) else team.name
        return await self._answer("team", name, text, metadata, images)

    async def run_workflow(
        self,
        workflow: str | Workflow[I, O],
        input: I | JsonValue,
        *,
        request: RequestMetadata | None = None,
        images: Sequence[Image] = (),
    ) -> O | JsonValue:
        """Runs a workflow the server lists; returns its output."""
        name = workflow if isinstance(workflow, str) else workflow.name
        if not isinstance(input, (str, dict)):
            raise UsageError("the remote route takes a workflow input that is a string or an object")
        data = await self._execute("workflow", name, cast(JsonValue, input), _request_of(request), images)
        return data.get("output")


class RegistryClient:
    """A client of the registry's HTTP API (ADR-056): artifacts, versions, search.

    The same rules as :class:`RemoteRuntime` (HTTPS beyond loopback, TLS 1.3, token
    never shown, bounded responses, no redirect with the token to another origin).
    The server enforces authorization object by object as the token's subject; a
    read of what that subject may not see is answered as if it did not exist.
    Responses are the server's JSON objects, returned as dictionaries.
    """

    def __init__(
        self,
        url: str,
        *,
        token: Token | None = None,
        ca_file: str | os.PathLike[str] | None = None,
        timeout: timedelta = timedelta(seconds=30),
        max_response_bytes: int = DEFAULT_MAX_RESPONSE_BYTES,
    ) -> None:
        self._http = HttpClient(
            url, token=token, ca_file=ca_file, timeout=timeout, max_response_bytes=max_response_bytes
        )

    def __repr__(self) -> str:
        return f"RegistryClient({self._http!r})"

    async def aclose(self) -> None:
        await self._http.aclose()

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(
        self, exc_type: type[BaseException] | None, exc: BaseException | None, tb: TracebackType | None
    ) -> None:
        await self.aclose()

    async def _get(self, path: str, query: Mapping[str, str] | None = None) -> Mapping[str, JsonValue]:
        data = await self._http.request("GET", path, query=query)
        if not isinstance(data, dict):
            raise RemoteError("the registry answered without a data object", code="BAD_RESPONSE")
        return data

    async def search(
        self,
        query: str,
        *,
        type: Literal["persona", "skill", "workflow", "team"] | None = None,  # noqa: A002 - the API's name
        fuzzy: bool | None = None,
        include_yanked: bool | None = None,
    ) -> Mapping[str, JsonValue]:
        """``GET /api/v1/search``: artifacts matching ``query``, ranked."""
        params: dict[str, str] = {"q": query}
        if type is not None:
            params["type"] = type
        if fuzzy is not None:
            params["fuzzy"] = "true" if fuzzy else "false"
        if include_yanked is not None:
            params["includeYanked"] = "true" if include_yanked else "false"
        return await self._get("/api/v1/search", params)

    async def list(
        self,
        *,
        type: Literal["persona", "skill", "workflow", "team"] | None = None,  # noqa: A002
        tags: Sequence[str] | None = None,
        author: str | None = None,
        published: bool | None = None,
        include_yanked: bool | None = None,
        limit: int | None = None,
        offset: int | None = None,
    ) -> Mapping[str, JsonValue]:
        """``GET /api/v1/artifacts``."""
        params: dict[str, str] = {}
        if type is not None:
            params["type"] = type
        if tags:
            params["tags"] = ",".join(tags)
        if author is not None:
            params["author"] = author
        if published is not None:
            params["published"] = "true" if published else "false"
        if include_yanked is not None:
            params["includeYanked"] = "true" if include_yanked else "false"
        if limit is not None:
            params["limit"] = str(limit)
        if offset is not None:
            params["offset"] = str(offset)
        return await self._get("/api/v1/artifacts", params)

    async def get(self, artifact_id: str) -> Mapping[str, JsonValue]:
        """``GET /api/v1/artifacts/{id}``."""
        return await self._get(f"/api/v1/artifacts/{_segment(artifact_id)}")

    async def versions(self, artifact_id: str) -> Mapping[str, JsonValue]:
        """``GET /api/v1/artifacts/{id}/versions``."""
        return await self._get(f"/api/v1/artifacts/{_segment(artifact_id)}/versions")

    async def latest(self, artifact_id: str) -> Mapping[str, JsonValue]:
        """``GET /api/v1/artifacts/{id}/versions/latest``."""
        return await self._get(f"/api/v1/artifacts/{_segment(artifact_id)}/versions/latest")

    async def version(self, artifact_id: str, version: str) -> Mapping[str, JsonValue]:
        """``GET /api/v1/artifacts/{id}/versions/{version}``."""
        return await self._get(f"/api/v1/artifacts/{_segment(artifact_id)}/versions/{_segment(version)}")


def _segment(value: str) -> str:
    """A value as one URL path segment: no ``/``, ``?`` or ``#`` can leave it."""
    from urllib.parse import quote

    if not value:
        raise UsageError("an identifier is not empty")
    return quote(value, safe="")
