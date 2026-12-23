"""Pure ASGI middleware: request id and access log (F15).

Pure ASGI rather than BaseHTTPMiddleware: no per-request task, no body buffering, streaming responses
pass through untouched, and context variables set here are visible to the endpoint.
"""
from __future__ import annotations

import logging
import re
import time
import uuid

from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.observability import request_id_var

access_log = logging.getLogger("app.access")
_SAFE_ID = re.compile(r"[A-Za-z0-9._-]{1,128}")


class RequestContextMiddleware:
    """Accept a well-formed inbound X-Request-ID or mint one; expose it to logs, handlers and the client."""

    def __init__(self, app: ASGIApp, header: str = "x-request-id") -> None:
        self.app = app
        self.header = header.lower().encode("latin-1")

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return
        inbound = next((v for k, v in scope.get("headers", []) if k == self.header), b"")
        candidate = inbound.decode("latin-1")
        request_id = candidate if _SAFE_ID.fullmatch(candidate) else uuid.uuid4().hex
        # Copy, never mutate: the server may hand every request the same lifespan-state dict.
        scope["state"] = {**scope.get("state", {}), "request_id": request_id}  # read by problem handlers
        token = request_id_var.set(request_id)
        started = time.perf_counter()
        status = 500  # if nothing is sent, the server answers 500

        async def send_with_id(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
                MutableHeaders(scope=message).setdefault("X-Request-ID", request_id)
            await send(message)

        try:
            await self.app(scope, receive, send_with_id)
        finally:
            if scope["type"] == "http":
                access_log.info(
                    "request",
                    extra={"method": scope.get("method"), "path": scope.get("path"), "status": status,
                           "duration_ms": round((time.perf_counter() - started) * 1000, 2)},
                )
            request_id_var.reset(token)
