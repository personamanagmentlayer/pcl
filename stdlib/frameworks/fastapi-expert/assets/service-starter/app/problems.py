"""Every error leaves as RFC 9457 problem details -- one format for the whole surface (F7).

This is the only module that maps errors to HTTP statuses, and the only place that decides what an error
body may reveal: a stable `code`, a human `title`/`detail`, and a support-safe `trace_id`. Never the
exception text, the SQL, or the input that failed validation.
"""
from __future__ import annotations

import logging
from collections.abc import Callable
from http import HTTPStatus
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.errors import DomainError, ErrorKind
from app.observability import request_id_var

logger = logging.getLogger("app.errors")

PROBLEM_JSON = "application/problem+json"
PROBLEM_TYPE_BASE = "https://problems.example.com/"  # point at your published error catalogue

STATUS: dict[ErrorKind, int] = {
    ErrorKind.INVALID: 400,
    ErrorKind.UNAUTHENTICATED: 401,
    ErrorKind.FORBIDDEN: 403,
    ErrorKind.NOT_FOUND: 404,
    ErrorKind.CONFLICT: 409,
    ErrorKind.PRECONDITION_FAILED: 412,
    ErrorKind.PRECONDITION_REQUIRED: 428,
    ErrorKind.UNAVAILABLE: 503,
}


class FieldIssue(BaseModel):
    loc: list[str | int]
    msg: str
    type: str


class Problem(BaseModel):
    type: str = "about:blank"
    title: str
    status: int
    detail: str | None = None
    code: str | None = None
    trace_id: str | None = None
    errors: list[FieldIssue] | None = None


def problem_response(
    request: Request,
    *,
    status: int,
    title: str,
    type_: str = "about:blank",
    detail: str | None = None,
    code: str | None = None,
    errors: list[FieldIssue] | None = None,
    headers: dict[str, str] | None = None,
) -> JSONResponse:
    trace_id = getattr(request.state, "request_id", None)
    body = Problem(type=type_, title=title, status=status, detail=detail, code=code,
                   trace_id=trace_id, errors=errors)
    out_headers = dict(headers or {})
    if trace_id:
        out_headers.setdefault("X-Request-ID", trace_id)
    return JSONResponse(body.model_dump(mode="json", exclude_none=True), status_code=status,
                        headers=out_headers, media_type=PROBLEM_JSON)


async def handle_domain_error(request: Request, exc: DomainError) -> JSONResponse:
    status = STATUS[exc.kind]
    headers = {"WWW-Authenticate": "Bearer"} if exc.kind is ErrorKind.UNAUTHENTICATED else None
    return problem_response(request, status=status, title=exc.title, type_=PROBLEM_TYPE_BASE + exc.code,
                            detail=exc.detail, code=exc.code, headers=headers)


async def handle_http_exception(request: Request, exc: StarletteHTTPException) -> JSONResponse:
    """Routing errors (404, 405) and any HTTPException raised by FastAPI internals or security classes."""
    try:
        title = HTTPStatus(exc.status_code).phrase
    except ValueError:
        title = "HTTP error"
    detail = exc.detail if isinstance(exc.detail, str) and exc.detail != title else None
    return problem_response(request, status=exc.status_code, title=title, detail=detail,
                            headers=dict(exc.headers) if exc.headers else None)


async def handle_validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
    """422 with the location and reason of each issue -- but not `input` or `ctx`, which echo user data."""
    issues = [
        FieldIssue(loc=[p if isinstance(p, int) else str(p) for p in err.get("loc", ())],
                   msg=str(err.get("msg", "")), type=str(err.get("type", "")))
        for err in exc.errors()
    ]
    return problem_response(request, status=422, title="The request is not valid",
                            type_=PROBLEM_TYPE_BASE + "validation", code="validation", errors=issues)


async def handle_unexpected(request: Request, exc: Exception) -> JSONResponse:
    """Last resort. Runs outside every user middleware (Starlette's ServerErrorMiddleware), after the request
    context was reset -- so restore the request id for the log line. Starlette re-raises afterwards."""
    token = request_id_var.set(getattr(request.state, "request_id", None))
    try:
        logger.error("unhandled %s", type(exc).__name__, exc_info=exc)
    finally:
        request_id_var.reset(token)
    return problem_response(request, status=500, title="Internal error", code="internal",
                            detail="The error was logged; quote the trace_id when contacting support.")


EXCEPTION_HANDLERS: dict[Any, Callable[..., Any]] = {
    DomainError: handle_domain_error,
    StarletteHTTPException: handle_http_exception,
    RequestValidationError: handle_validation_error,
    Exception: handle_unexpected,
}


def problem_responses(*statuses: int) -> dict[int | str, dict[str, Any]]:
    """OpenAPI documentation for error statuses, all described by the Problem schema."""
    return {s: {"model": Problem, "description": HTTPStatus(s).phrase} for s in statuses}


def install_problem_openapi(app: FastAPI) -> None:
    """Document 4xx/5xx bodies under application/problem+json -- the media type actually sent."""
    generate = app.openapi

    def openapi() -> dict[str, Any]:
        if app.openapi_schema:
            return app.openapi_schema
        schema = generate()
        for item in schema.get("paths", {}).values():
            for operation in item.values():
                if not isinstance(operation, dict):
                    continue
                for code, response in operation.get("responses", {}).items():
                    content = response.get("content", {})
                    if str(code)[:1] in {"4", "5"} and "application/json" in content:
                        response["content"] = {PROBLEM_JSON: content["application/json"]}
        return schema

    app.openapi = openapi  # type: ignore[method-assign]
