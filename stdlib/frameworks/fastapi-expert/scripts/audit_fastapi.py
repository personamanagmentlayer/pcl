#!/usr/bin/env python3
# audit-fastapi: ignore-file[FA-U06] the catalogue names the deprecated worker class it detects
"""audit_fastapi -- audit a FastAPI codebase against the fastapi-expert invariants (F1-F16).

Three sources, one report:

  static    Python sources, parsed with `ast` -- nothing is imported or executed.
  config    pyproject.toml, requirements*.txt, lockfiles, Dockerfile, compose, Procfile, k8s YAML.
  openapi   an exported OpenAPI document (--openapi FILE), or the one produced by --app.
  runtime   the live application object (--app module:attr) -- imports your code.

Usage:
  python3 scripts/audit_fastapi.py PATH [PATH ...]               # scan source trees
  python3 scripts/audit_fastapi.py PATH --json                   # machine-readable, for CI
  python3 scripts/audit_fastapi.py PATH --fail-on warn           # stricter gate
  python3 scripts/audit_fastapi.py PATH --only FA-U,FA-V         # upgrade inventory
  python3 scripts/audit_fastapi.py --openapi openapi.json        # audit an exported OpenAPI document
  python3 scripts/audit_fastapi.py PATH --app app.asgi:app       # also import the app and audit it live
  python3 scripts/audit_fastapi.py PATH --app app.asgi:app --export-openapi openapi.json
  python3 scripts/audit_fastapi.py --list-checks

Exit codes: 0 = nothing at or above --fail-on, 1 = findings at or above it, 2 = usage error or
nothing auditable. Standard library only; --app also needs the application's dependencies.

Suppress a finding on one line with a justification:   # audit-fastapi: ignore[FA-A01] <reason>
Suppress a check for a whole file (first 20 lines):      # audit-fastapi: ignore-file[FA-O01] <reason>
"""
from __future__ import annotations

import argparse
import ast
import fnmatch
import importlib
import json
import os
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from collections.abc import Callable, Iterable, Iterator

TOOL_VERSION = "1.0.0"
SEVERITIES = ("info", "warn", "error")
RANK = {name: i for i, name in enumerate(SEVERITIES)}


# --------------------------------------------------------------------------------------------
# Check catalogue
# --------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Check:
    id: str
    severity: str
    invariant: str
    kind: str  # static | config | openapi | runtime
    title: str
    fix: str


_CATALOGUE = [
    # F3 -- nothing blocks the event loop
    Check("FA-A01", "error", "F3", "static", "Blocking call inside `async def`",
          "Use the async client (httpx.AsyncClient, asyncpg, redis.asyncio, anyio.sleep), declare the "
          "function `def` so FastAPI runs it in the threadpool, or wrap the call in `run_in_threadpool`."),
    Check("FA-A02", "warn", "F3", "static", "Synchronous file I/O inside `async def`",
          "Use `anyio.Path` / `await anyio.to_thread.run_sync(...)`, or make the function `def`."),
    Check("FA-A03", "error", "F3", "static", "Event loop started inside a request path",
          "Never call `asyncio.run()` / `run_until_complete()` in a handler: `await` the coroutine, or "
          "make the handler `async def`."),
    Check("FA-A04", "warn", "F3", "static", "Fire-and-forget task (result discarded)",
          "Keep a reference and own its lifetime: a TaskGroup started in lifespan, `BackgroundTasks` for "
          "best-effort post-response work, or a durable queue for work that must not be lost."),
    Check("FA-A05", "error", "F3", "static", "Legacy `session.query()` inside `async def`",
          "`AsyncSession` has no `.query()`, and a sync `Session` here blocks the loop: use "
          "`await session.execute(select(...))` / `await session.scalars(...)`."),
    # F4 / F5 -- resources and sessions have an owner and a lifetime
    Check("FA-R01", "warn", "F4", "static", "Network client or engine created at import time",
          "Create it in the lifespan (one per worker process), expose it through a dependency, close it "
          "on shutdown. Import-time clients bind to the wrong event loop in tests and are never closed."),
    Check("FA-R02", "warn", "F5", "static", "Async session factory without `expire_on_commit=False`",
          "Pass `expire_on_commit=False`: after commit, attribute access would otherwise trigger implicit "
          "I/O, which raises `MissingGreenlet` under asyncio."),
    Check("FA-R03", "warn", "F15", "static", "SQL echo hard-wired on the engine",
          "Remove `echo=True`: it logs every statement with its bound parameters (PII, secrets). Configure "
          "the `sqlalchemy.engine` logger per environment instead."),
    # F1 / F2 / F11 -- the contract is declared, bounded and separate from storage
    Check("FA-C01", "warn", "F1", "static", "Path operation without a declared response schema",
          "Annotate the return type with a Pydantic model (or set `response_model=`). Undeclared "
          "responses are unvalidated, undocumented and serialized on the slow path."),
    Check("FA-C02", "error", "F2", "static", "ORM entity used as a wire schema",
          "Declare a Pydantic Read/Create model and map to it. Exposing the table model leaks columns and "
          "makes every migration a breaking API change; accepting it as a body enables mass assignment."),
    Check("FA-C03", "warn", "F11", "static", "Collection endpoint without paging parameters",
          "Accept a bounded page size (`limit: Annotated[int, Query(ge=1, le=100)] = 20`) plus a cursor, "
          "and return a page envelope."),
    Check("FA-C04", "warn", "F11", "static", "Page-size parameter without an upper bound",
          "Add `le=` to the parameter (`Query(ge=1, le=100)`). An unbounded limit is a denial-of-service "
          "parameter."),
    Check("FA-C05", "warn", "F2", "static", "Framework import in the domain or persistence layer",
          "Keep FastAPI/Starlette in the HTTP layer (routers, dependencies, handlers). Services and "
          "repositories raise domain exceptions and take plain values."),
    # F7 -- one error contract
    Check("FA-E01", "warn", "F7", "static", "`HTTPException` raised outside the HTTP layer",
          "Raise a domain exception and map it once, in an exception handler, to the error format."),
    Check("FA-E02", "warn", "F7", "static", "Explicit 500 raised by application code",
          "Let unexpected failures reach the global handler (500 problem + trace id, logged with "
          "traceback). Raise a specific domain error for anything you can name."),
    Check("FA-E03", "warn", "F7", "static", "Exception text returned to the client",
          "Log the exception server-side; return a stable error code and a support-safe trace id. "
          "`str(exc)` leaks SQL, paths, hostnames and library internals."),
    Check("FA-E04", "warn", "F7", "static", "Broad exception swallowed silently",
          "Catch the specific exception, or log and re-raise. A silent `except Exception: pass` turns "
          "defects into wrong answers."),
    Check("FA-E05", "error", "F7", "static", "Yield dependency swallows the endpoint's exception",
          "Re-raise inside the `except` block (or raise a mapped exception). Otherwise the client gets a "
          "500 and the server logs nothing."),
    # F8 / F9 / F10 -- authentication, secrets, browser surface
    Check("FA-S01", "error", "F8", "static", "JWT decoded without pinned algorithms or with verification off",
          "Call `jwt.decode(token, key, algorithms=[...], audience=..., issuer=...)` with an explicit "
          "allow-list; never disable signature verification to read claims."),
    Check("FA-S02", "warn", "F8", "static", "Dormant or superseded auth library",
          "Use PyJWT (`jwt`) for JWT and `pwdlib[argon2]` for password hashing, as the FastAPI docs do; "
          "migrate stored bcrypt hashes by rehashing on successful login."),
    Check("FA-S03", "error", "F10", "static", "CORS wildcard origin combined with credentials",
          "List the allowed origins explicitly. With `*` and credentials, Starlette reflects any Origin, "
          "so every website can make authenticated requests on the user's behalf."),
    Check("FA-S04", "error", "F9", "static", "Secret literal in source",
          "Load it from the environment through pydantic-settings as `SecretStr`, with no default; rotate "
          "the exposed value."),
    Check("FA-S05", "warn", "F9", "static", "Debug or auto-reload hard-wired in code",
          "Drive it from settings. `debug=True` returns tracebacks to clients; `reload=True` is a dev-only "
          "file watcher."),
    Check("FA-S06", "info", "F10", "static", "Interactive docs exposure not decided explicitly",
          "Pass `openapi_url` / `docs_url` / `redoc_url` from settings (None where the schema must not be "
          "public)."),
    Check("FA-S07", "warn", "F10", "static", "Strict JSON Content-Type checking disabled",
          "Keep `strict_content_type` on (default since FastAPI 0.132): it blocks simple cross-site JSON "
          "posts. Fix the clients instead, or document why they cannot send a Content-Type."),
    Check("FA-S08", "warn", "F8", "static", "Authorization decided on the raw URL path in middleware",
          "Put authentication and authorization in dependencies attached to routers. Path matching in "
          "middleware diverges from routing (encoding, trailing slashes, mounts, root_path, Host header)."),
    Check("FA-S09", "warn", "F8", "static", "Secret compared with `==`",
          "Use `secrets.compare_digest()` (constant time) for tokens, API keys, signatures and digests; "
          "use the password hasher's `verify()` for passwords."),
    # F12 / F13 -- canonical data, Pydantic v2 only
    Check("FA-P01", "warn", "F12", "static", "Naive UTC timestamp (`datetime.utcnow`)",
          "Use `datetime.now(timezone.utc)`; `utcnow()` returns a naive value and is deprecated since "
          "Python 3.12."),
    Check("FA-P02", "warn", "F12", "static", "Money typed as float",
          "Use `Decimal` (serialized as a string) or integer minor units plus an ISO 4217 currency code."),
    # Upgrade inventory
    Check("FA-U01", "warn", "F13", "static", "Pydantic v1 API or deprecated parameter",
          "Migrate to the v2 API (see references/upgrade.md): model_config/ConfigDict, field_validator, "
          "model_validator, model_dump, model_validate, pattern=, min_length/max_length, examples=."),
    Check("FA-U02", "error", "F13", "static", "`pydantic.v1` import",
          "FastAPI >= 0.128 no longer supports `pydantic.v1` models. Port the models to Pydantic v2."),
    Check("FA-U03", "warn", "F4", "static", "Startup/shutdown event handlers instead of lifespan",
          "Move the logic into a `lifespan` async context manager: Starlette 1.0 removed these APIs and "
          "FastAPI only keeps a deprecated compatibility shim."),
    Check("FA-U04", "error", "F14", "static", "HTTPX client given `app=` (removed in httpx 0.28)",
          "Use `AsyncClient(transport=ASGITransport(app=app), base_url=\"http://testserver\")`, and run "
          "the lifespan (asgi-lifespan's LifespanManager) if the app needs it."),
    Check("FA-U05", "warn", "F1", "static", "`ORJSONResponse` / `UJSONResponse` (deprecated in 0.131)",
          "Declare a Pydantic return type or response_model: FastAPI then serializes in Rust via "
          "Pydantic, which is faster than both."),
    Check("FA-U06", "warn", "F15", "config", "Deprecated `uvicorn.workers.UvicornWorker`",
          "Use the `uvicorn-worker` package (`uvicorn_worker.UvicornWorker`), or `fastapi run --workers N`, "
          "or one process per container scaled by replicas."),
    Check("FA-U07", "info", "F5", "static", "SQLAlchemy 1.x-style construct",
          "Use `DeclarativeBase` + `Mapped[...]` + `mapped_column()`, and `async_sessionmaker` for async "
          "sessions."),
    Check("FA-U08", "info", "F6", "static", "Parameters declared with default-value style",
          "Prefer `Annotated[T, Depends(...)]` / `Annotated[int, Query(...)]`: reusable aliases, correct "
          "types for checkers, and callable outside FastAPI."),
    Check("FA-U09", "error", "F16", "static", "API removed in Starlette 1.0",
          "Starlette 1.0 removed `@app.route`, `@app.websocket_route`, `add_event_handler` and "
          "`TemplateResponse(name, context)`: use path-operation decorators, lifespan and "
          "`TemplateResponse(request, name, context)`."),
    # F14 -- tests
    Check("FA-T01", "warn", "F14", "static", "`TestClient` created at module level",
          "Create it in a fixture as a context manager (`with TestClient(app) as client: yield client`) "
          "so the lifespan runs and state does not leak between tests."),
    Check("FA-T02", "warn", "F14", "static", "Dependency overrides never cleared",
          "Clear them in fixture teardown (`app.dependency_overrides.clear()`), or build a fresh app per "
          "test with the factory."),
    # F15 -- operations
    Check("FA-O01", "info", "F15", "static", "`print()` in application code",
          "Use `logging` (structured, with the request id) so output reaches the log pipeline with a level."),
    Check("FA-O02", "info", "F15", "static", "`BaseHTTPMiddleware`-style middleware",
          "Prefer a pure ASGI middleware for anything on the hot path or touching streaming responses; "
          "keep `@app.middleware(\"http\")` for simple, non-streaming concerns."),
    Check("FA-O03", "warn", "F15", "config", "Forwarded headers trusted from any address",
          "Set `--forwarded-allow-ips` to the proxy's addresses. `*` is acceptable only when network "
          "policy guarantees that nothing but the proxy can reach the process."),
    Check("FA-O04", "warn", "F15", "config", "Development server in a deployment artifact",
          "Use `fastapi run` (or uvicorn without `--reload`) in images, Procfiles and manifests."),
    # F16 -- versions
    Check("FA-V01", "warn", "F16", "config", "FastAPI not bounded to a minor version and no lockfile",
          "FastAPI is 0.x: minor releases carry breaking changes. Pin `fastapi>=0.M,<0.M+1` or commit a "
          "lockfile (uv.lock, poetry.lock, pylock.toml) and upgrade deliberately."),
    Check("FA-V02", "warn", "F16", "config", "Locked version below a known security floor",
          "Upgrade the dependency (for Starlette, upgrade FastAPI so a fixed Starlette resolves) and run "
          "`pip-audit` in CI for the authoritative advisory list."),
    Check("FA-V03", "warn", "F16", "config", "Deprecated or dropped package declared",
          "Replace it (python-jose -> PyJWT, passlib -> pwdlib, fastapi-slim -> fastapi, pydantic<2 -> "
          "pydantic v2)."),
    Check("FA-V04", "warn", "F16", "config", "`requires-python` allows interpreters FastAPI no longer supports",
          "Raise `requires-python` to `>=3.10`: current FastAPI requires it, so older interpreters resolve "
          "an old, unmaintained FastAPI."),
    # OpenAPI / runtime
    Check("FA-X01", "error", "F1", "openapi", "Duplicate operationId",
          "Give every operation a unique id (`generate_unique_id_function=`): generated clients collide "
          "otherwise."),
    Check("FA-X02", "warn", "F1", "openapi", "Success response without a schema",
          "Declare the return type or response_model so the 2xx body has a schema."),
    Check("FA-X03", "info", "F8", "openapi", "Operation without a security requirement",
          "Confirm it is meant to be public (health, login, public catalogue); otherwise add the auth "
          "dependency at router level."),
    Check("FA-X04", "warn", "F7", "openapi", "Error responses not documented",
          "Declare the 4xx responses the operation can return (`responses={401: ..., 404: ...}`), with the "
          "problem schema, so clients can handle them."),
    Check("FA-X05", "error", "F10", "runtime", "CORS wildcard origin combined with credentials (live config)",
          "List origins explicitly in settings; see FA-S03."),
    Check("FA-X06", "info", "F10", "runtime", "Interactive docs served by this instance",
          "Confirm the environment is meant to publish /docs and /openapi.json."),
    Check("FA-X07", "info", "F7", "runtime", "Validation errors use FastAPI's default body",
          "Register a `RequestValidationError` handler that renders your error format (RFC 9457)."),
    Check("FA-X08", "warn", "F11", "openapi", "Array response without a page-size parameter",
          "Paginate: bounded `limit` + cursor, page envelope."),
    Check("FA-X09", "warn", "F11", "openapi", "Page-size parameter without `maximum`",
          "Add `le=` to the parameter so the schema declares a maximum."),
    Check("FA-Z01", "warn", "F16", "static", "File could not be parsed by this interpreter",
          "Run the audit with the project's Python version (the file may use newer syntax), or fix the "
          "syntax error."),
]
CHECKS: dict[str, Check] = {c.id: c for c in _CATALOGUE}


@dataclass
class Finding:
    check: str
    path: str
    line: int
    message: str
    severity: str = ""
    invariant: str = ""
    fix: str = ""

    def __post_init__(self) -> None:
        meta = CHECKS[self.check]
        self.severity = self.severity or meta.severity
        self.invariant = meta.invariant
        self.fix = meta.fix


# --------------------------------------------------------------------------------------------
# Vocabularies
# --------------------------------------------------------------------------------------------

HTTP_METHODS = {"get", "post", "put", "patch", "delete", "head", "options", "trace", "api_route"}
SAFE_METHODS = {"get", "head"}

_REQUESTS_FUNCS = ["get", "post", "put", "patch", "delete", "head", "options", "request",
                   "Session", "session"]
_HTTPX_SYNC = ["get", "post", "put", "patch", "delete", "head", "options", "request", "stream",
               "Client"]
BLOCKING_CALLS: dict[str, str] = {
    "time.sleep": "use `await anyio.sleep()`",
    "urllib.request.urlopen": "use a shared `httpx.AsyncClient`",
    "subprocess.run": "use `await anyio.run_process()`",
    "subprocess.call": "use `await anyio.run_process()`",
    "subprocess.check_call": "use `await anyio.run_process()`",
    "subprocess.check_output": "use `await anyio.run_process()`",
    "os.system": "use `await anyio.run_process()`",
    "os.popen": "use `await anyio.run_process()`",
    "psycopg2.connect": "use asyncpg or psycopg's AsyncConnection",
    "psycopg.connect": "use `await psycopg.AsyncConnection.connect()`",
    "sqlite3.connect": "use aiosqlite, or make the function `def`",
    "pymysql.connect": "use asyncmy/aiomysql, or make the function `def`",
    "MySQLdb.connect": "use asyncmy/aiomysql, or make the function `def`",
    "mysql.connector.connect": "use asyncmy/aiomysql, or make the function `def`",
    "pymongo.MongoClient": "use the async driver (pymongo AsyncMongoClient / motor)",
    "redis.Redis": "use `redis.asyncio.Redis`",
    "redis.StrictRedis": "use `redis.asyncio.Redis`",
    "redis.from_url": "use `redis.asyncio.from_url`",
    "boto3.client": "boto3 is synchronous: use a `def` endpoint, `run_in_threadpool`, or aioboto3",
    "boto3.resource": "boto3 is synchronous: use a `def` endpoint, `run_in_threadpool`, or aioboto3",
    "smtplib.SMTP": "use aiosmtplib, or send from a worker",
    "smtplib.SMTP_SSL": "use aiosmtplib, or send from a worker",
    "socket.create_connection": "use `await anyio.connect_tcp()`",
}
for _f in _REQUESTS_FUNCS:
    BLOCKING_CALLS[f"requests.{_f}"] = "use a shared `httpx.AsyncClient` created in the lifespan"
for _f in _HTTPX_SYNC:
    BLOCKING_CALLS[f"httpx.{_f}"] = "sync httpx API: use a shared `httpx.AsyncClient`"

FILE_IO_METHODS = {"read_text", "write_text", "read_bytes", "write_bytes"}
SHUTIL_CALLS = {"shutil.copy", "shutil.copy2", "shutil.copyfile", "shutil.copytree", "shutil.move",
                "shutil.rmtree"}

RESOURCE_PACKAGES = {"sqlalchemy", "sqlmodel", "httpx", "httpx2", "aiohttp", "redis", "motor",
                     "pymongo", "boto3", "aioboto3", "elasticsearch", "openai", "anthropic", "asyncpg"}
RESOURCE_LEAVES = {"create_async_engine", "create_engine", "AsyncClient", "Client", "ClientSession",
                   "AsyncIOMotorClient", "MongoClient", "AsyncMongoClient", "AsyncElasticsearch",
                   "AsyncOpenAI", "OpenAI", "AsyncAnthropic", "Anthropic", "Redis", "from_url",
                   "client", "resource", "Session"}

LIMIT_NAMES = {"limit", "pagesize", "page_size", "perpage", "per_page", "size", "first", "last",
               "top", "maxresults", "max_results", "take", "pagelimit", "page_limit"}
PROBE_SEGMENTS = {"health", "healthz", "livez", "readyz", "live", "ready", "liveness", "readiness", "ping",
                  "metrics", "status", "version"}
PAGING_HINTS = ("page", "paging", "pagination", "cursor", "limit", "params")
LIST_TYPES = {"list", "List", "typing.List", "Sequence", "typing.Sequence",
              "collections.abc.Sequence", "set", "Set", "typing.Set", "frozenset", "FrozenSet"}
STREAM_TYPES = {"Iterable", "AsyncIterable", "Iterator", "AsyncIterator", "Generator",
                "AsyncGenerator"}
RAW_RESPONSE_NAMES = {"Response", "JSONResponse", "HTMLResponse", "PlainTextResponse",
                      "RedirectResponse", "StreamingResponse", "FileResponse", "EventSourceResponse",
                      "ORJSONResponse", "UJSONResponse"}

DOMAIN_SEGMENTS = {"domain", "domains", "services", "service", "repositories", "repository",
                   "use_cases", "usecases", "core_domain"}
DOMAIN_SUFFIXES = ("_service", "_services", "_repository", "_repositories", "_repo")
SCRIPT_SEGMENTS = {"scripts", "script", "bin", "tools", "cli", "migrations", "alembic"}

SECRET_NAME = re.compile(
    r"(?i)(?:^|_)(secret|secret_key|password|passwd|pwd|api_?key|apikey|access_?key|private_?key|"
    r"signing_?key|jwt_?key|jwt_?secret|client_?secret|auth_?token|bearer_?token|access_?token|"
    r"refresh_?token|token|webhook_?secret|hmac_?key|encryption_?key)(?:$|_)")
SECRET_NAME_EXCLUDED_SUFFIXES = (
    "_url", "_uri", "_path", "_header", "_headers", "_name", "_prefix", "_type", "_field", "_env",
    "_file", "_alg", "_algorithm", "_algorithms", "_id", "_length", "_len", "_min", "_max", "_ttl",
    "_expire", "_expires", "_expiry", "_minutes", "_seconds", "_hint", "_policy", "_pattern",
    "_regex", "_scheme", "_param", "_label", "_help", "_description", "_endpoint", "_location",
    "_cookie", "_query")
COMPARE_SECRET_NAME = re.compile(
    r"(?i)(api_?key|apikey|token|secret|password|passwd|signature|hmac|digest|otp)")
MONEY_NAME = re.compile(
    r"(?i)^(amount|price|cost|total|subtotal|balance|fee|fees|tax|salary|payment|refund|discount|"
    r"charge|payout|revenue)(_[a-z0-9_]*)?$|_(amount|price|cost|total|balance|fee|tax)$")

PYDANTIC_V1_METHODS = {"parse_obj", "parse_raw", "parse_file", "from_orm", "update_forward_refs",
                       "schema_json"}
PARAM_FACTORIES = {"Field", "Query", "Path", "Body", "Header", "Cookie", "Form", "File"}
DEPRECATED_PARAM_KWARGS = {
    "regex": "`regex=` -> `pattern=`",
    "min_items": "`min_items=` -> `min_length=`",
    "max_items": "`max_items=` -> `max_length=`",
    "const": "`const=` was removed -> use `Literal[...]`",
    "allow_mutation": "`allow_mutation=` -> `frozen=`",
    "example": "`example=` -> `examples=[...]`",
    "unique_items": "`unique_items=` was removed -> use `set[...]`",
}
V1_CONFIG_KEYS = {"orm_mode": "from_attributes", "schema_extra": "json_schema_extra",
                  "allow_population_by_field_name": "populate_by_name",
                  "anystr_strip_whitespace": "str_strip_whitespace",
                  "max_anystr_length": "str_max_length", "min_anystr_length": "str_min_length",
                  "validate_all": "validate_default", "underscore_attrs_are_private": "(default)",
                  "copy_on_model_validation": "revalidate_instances"}
FASTAPI_PARAM_CALLS = {"Depends", "Security", "Query", "Path", "Body", "Header", "Cookie", "Form",
                       "File"}

CONFIG_TEXT_GLOBS = ("Dockerfile", "Dockerfile.*", "*.dockerfile", "Containerfile", "Procfile",
                     "docker-compose*.yml", "docker-compose*.yaml", "compose*.yml", "compose*.yaml",
                     "*.sh", "*.yaml", "*.yml", "*.ini", "*.cfg", "*.conf", "*.service", "Makefile",
                     "justfile", "fly.toml", "render.yaml", "app.yaml", "*.env")
DEPENDENCY_FILES = ("pyproject.toml", "setup.cfg")
LOCKFILES = ("uv.lock", "poetry.lock", "pdm.lock", "Pipfile.lock", "pylock.toml")
DEFAULT_EXCLUDES = {".git", ".hg", ".svn", ".venv", "venv", "env", ".env", ".tox", ".nox",
                    "node_modules", "__pycache__", "build", "dist", ".mypy_cache", ".pytest_cache",
                    ".ruff_cache", "site-packages", ".eggs", ".idea", ".vscode", "htmlcov"}

SECURITY_FLOORS = {
    # package: (minimum fixed version, what it fixes) -- a floor, not an advisory database
    "starlette": ((1, 0, 1), "malformed Host header could change request.url.path (fixed in 1.0.1); "
                             "earlier multipart and Range-header DoS fixes"),
    "python-multipart": ((0, 0, 18), "multipart boundary parsing DoS"),
    "h11": ((0, 16, 0), "chunked-encoding request smuggling"),
}

IGNORE_LINE = re.compile(r"#\s*audit-fastapi:\s*ignore\[([A-Z0-9,\s-]+)\]")
IGNORE_FILE = re.compile(r"#\s*audit-fastapi:\s*ignore-file\[([A-Z0-9,\s-]+)\]")


# --------------------------------------------------------------------------------------------
# AST helpers
# --------------------------------------------------------------------------------------------


def dotted(node: ast.AST | None) -> str | None:
    """`a.b.c` for Name/Attribute chains; None otherwise."""
    parts: list[str] = []
    while isinstance(node, ast.Attribute):
        parts.append(node.attr)
        node = node.value
    if isinstance(node, ast.Name):
        parts.append(node.id)
        return ".".join(reversed(parts))
    return None


def kwarg(call: ast.Call, name: str) -> ast.expr | None:
    for k in call.keywords:
        if k.arg == name:
            return k.value
    return None


def is_const(node: ast.AST | None, value: Any) -> bool:
    if not isinstance(node, ast.Constant):
        return False
    if value is True or value is False or value is None:
        return node.value is value
    return type(node.value) is type(value) and node.value == value


def const_str(node: ast.AST | None) -> str | None:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    return None


def walk_shallow(nodes: Iterable[ast.AST]) -> Iterator[ast.AST]:
    """Walk statements without descending into nested functions, lambdas or classes."""
    stack = list(nodes)
    while stack:
        n = stack.pop()
        yield n
        for child in ast.iter_child_nodes(n):
            if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda, ast.ClassDef)):
                continue
            stack.append(child)


def contains_name(node: ast.AST, name: str) -> bool:
    return any(isinstance(n, ast.Name) and n.id == name for n in ast.walk(node))


def leaf(name: str | None) -> str:
    return (name or "").rsplit(".", 1)[-1]


def is_main_guard(node: ast.stmt) -> bool:
    if not isinstance(node, ast.If) or not isinstance(node.test, ast.Compare):
        return False
    t = node.test
    names = [t.left, *t.comparators]
    return any(isinstance(n, ast.Name) and n.id == "__name__" for n in names) and \
        any(const_str(n) == "__main__" for n in names)


def module_level_statements(body: list[ast.stmt]) -> Iterator[ast.stmt]:
    """Top-level statements, entering if/try/with blocks but not the __main__ guard."""
    for stmt in body:
        if is_main_guard(stmt):
            continue
        yield stmt
        if isinstance(stmt, ast.If):
            yield from module_level_statements(stmt.body)
            yield from module_level_statements(stmt.orelse)
        elif isinstance(stmt, ast.Try):
            for block in (stmt.body, stmt.orelse, stmt.finalbody):
                yield from module_level_statements(block)
            for h in stmt.handlers:
                yield from module_level_statements(h.body)
        elif isinstance(stmt, (ast.With, ast.AsyncWith)):
            yield from module_level_statements(stmt.body)


def parse_version(text: str) -> tuple[int, ...]:
    out: list[int] = []
    for seg in text.strip().split("."):
        m = re.match(r"\d+", seg)
        if not m:
            break
        out.append(int(m.group()))
    return tuple(out)


def norm_pkg(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


# --------------------------------------------------------------------------------------------
# Project model
# --------------------------------------------------------------------------------------------


@dataclass
class ClassInfo:
    module: str
    name: str
    node: ast.ClassDef
    bases: list[str]  # resolved dotted names
    table_kw: bool


@dataclass
class Module:
    path: Path
    rel: str
    qualname: str
    tree: ast.Module
    lines: list[str]
    is_test: bool
    is_domain: bool
    is_script: bool
    imports: dict[str, str] = field(default_factory=dict)
    file_ignores: set[str] = field(default_factory=set)
    route_owners: set[str] = field(default_factory=set)
    aliases: dict[str, ast.expr] = field(default_factory=dict)  # module-level Name = <expr>
    declarative_bases: set[str] = field(default_factory=set)  # names bound to declarative_base()

    def resolve(self, name: str | None) -> str | None:
        if not name:
            return None
        head, _, rest = name.partition(".")
        if head in self.imports:
            base = self.imports[head]
            return f"{base}.{rest}" if rest else base
        return name

    def call_name(self, call: ast.Call) -> str | None:
        return self.resolve(dotted(call.func))

    def ignored(self, line: int, check: str) -> bool:
        """Suppressed by a trailing comment on the line, or by a comment-only line right above it."""
        if check in self.file_ignores:
            return True
        for ln in (line, line - 1):
            if not 1 <= ln <= len(self.lines):
                continue
            text = self.lines[ln - 1]
            if ln == line - 1 and not text.lstrip().startswith("#"):
                continue
            m = IGNORE_LINE.search(text)
            if m and check in {c.strip() for c in m.group(1).split(",")}:
                return True
        return False


def module_qualname(path: Path) -> str:
    parts = [path.stem] if path.stem != "__init__" else []
    parent = path.parent
    while (parent / "__init__.py").exists():
        parts.insert(0, parent.name)
        if parent.parent == parent:
            break
        parent = parent.parent
    return ".".join(parts) or path.stem


def classify(rel_parts: tuple[str, ...], stem: str) -> tuple[bool, bool, bool]:
    lowered = [p.lower() for p in rel_parts]
    is_test = "tests" in lowered[:-1] or "test" in lowered[:-1] or stem.startswith("test_") \
        or stem.endswith("_test") or stem == "conftest"
    is_domain = not is_test and (any(p in DOMAIN_SEGMENTS for p in lowered[:-1])
                                 or stem.lower() in DOMAIN_SEGMENTS
                                 or stem.lower().endswith(DOMAIN_SUFFIXES))
    is_script = any(p in SCRIPT_SEGMENTS for p in lowered[:-1]) or stem in {"__main__", "cli", "manage"}
    return is_test, is_domain, is_script


def build_imports(mod: Module) -> None:
    pkg = mod.qualname.split(".")
    is_pkg_init = mod.path.name == "__init__.py"
    for node in ast.walk(mod.tree):
        if isinstance(node, ast.Import):
            for a in node.names:
                if a.asname:
                    mod.imports[a.asname] = a.name
                else:
                    head = a.name.split(".")[0]
                    mod.imports[head] = head
        elif isinstance(node, ast.ImportFrom):
            if node.level:
                base_parts = pkg if is_pkg_init else pkg[:-1]
                up = node.level - 1
                base_parts = base_parts[: len(base_parts) - up] if up else base_parts
                base = ".".join(base_parts + ([node.module] if node.module else []))
            else:
                base = node.module or ""
            for a in node.names:
                if a.name == "*":
                    continue
                mod.imports[a.asname or a.name] = f"{base}.{a.name}" if base else a.name


def build_module_facts(mod: Module) -> None:
    for node in ast.walk(mod.tree):
        if isinstance(node, ast.Assign) and isinstance(node.value, ast.Call):
            fq = leaf(mod.call_name(node.value))
            for t in node.targets:
                if isinstance(t, ast.Name):
                    if fq in {"FastAPI", "APIRouter"}:
                        mod.route_owners.add(t.id)
                    if fq in {"declarative_base", "generate_base"}:
                        mod.declarative_bases.add(t.id)
    for stmt in mod.tree.body:
        if isinstance(stmt, ast.Assign) and len(stmt.targets) == 1 and isinstance(stmt.targets[0], ast.Name):
            mod.aliases[stmt.targets[0].id] = stmt.value
        elif isinstance(stmt, ast.AnnAssign) and isinstance(stmt.target, ast.Name) and stmt.value is not None:
            mod.aliases[stmt.target.id] = stmt.value
        elif sys.version_info >= (3, 12) and type(stmt).__name__ == "TypeAlias":
            mod.aliases[stmt.name.id] = stmt.value  # type: ignore[attr-defined]


class Project:
    def __init__(self) -> None:
        self.modules: list[Module] = []
        self.classes: dict[tuple[str, str], ClassInfo] = {}
        self.by_simple: dict[str, list[ClassInfo]] = {}
        self.modules_by_name: dict[str, Module] = {}
        self._orm: dict[tuple[str, str], bool] = {}
        self._pyd: dict[tuple[str, str], bool] = {}

    def add(self, mod: Module) -> None:
        self.modules.append(mod)
        self.modules_by_name[mod.qualname] = mod

    def index_classes(self) -> None:
        for mod in self.modules:
            for node in ast.walk(mod.tree):
                if isinstance(node, ast.ClassDef):
                    bases = []
                    for b in node.bases:
                        target = b.value if isinstance(b, ast.Subscript) else b
                        if isinstance(target, ast.Call):
                            target = target.func
                        name = dotted(target)
                        if name and name in mod.declarative_bases:
                            bases.append("__declarative_base__")
                        elif name:
                            bases.append(self._class_ref(mod, name))
                    table = any(k.arg == "table" and is_const(k.value, True) for k in node.keywords)
                    info = ClassInfo(mod.qualname, node.name, node, bases, table)
                    self.classes[(mod.qualname, node.name)] = info
                    self.by_simple.setdefault(node.name, []).append(info)

    def _class_ref(self, mod: Module, name: str) -> str:
        head = name.split(".")[0]
        if head not in mod.imports and "." not in name:
            return f"{mod.qualname}.{name}"
        return mod.resolve(name) or name

    def lookup(self, ref: str) -> list[ClassInfo]:
        modname, _, cname = ref.rpartition(".")
        hit = self.classes.get((modname, cname))
        if hit:
            return [hit]
        # `import pkg.models as m; m.Item` or re-exports: fall back to simple name if unambiguous
        candidates = self.by_simple.get(cname, [])
        return candidates

    def _is(self, key: tuple[str, str], cache: dict, roots: Callable[[str, ClassInfo], bool],
            seen: set | None = None) -> bool:
        """True when some ancestor of `key` is a root; ambiguous names must all agree."""
        if key in cache:
            return cache[key]
        seen = set() if seen is None else seen
        if key in seen:
            return False
        seen.add(key)
        info = self.classes[key]
        result = False
        for base in info.bases:
            if roots(base, info):
                result = True
                break
            cands = [c for c in self.lookup(base) if (c.module, c.name) != key]
            if cands and all(self._is((c.module, c.name), cache, roots, seen) for c in cands):
                result = True
                break
        cache[key] = result
        return result

    def is_orm(self, key: tuple[str, str]) -> bool:
        def roots(base: str, info: ClassInfo) -> bool:
            return base == "__declarative_base__" or leaf(base) in {"DeclarativeBase", "DeclarativeBaseNoMeta"}
        if self.classes[key].table_kw:  # SQLModel `table=True`
            return True
        return self._is(key, self._orm, roots)

    def is_pydantic(self, key: tuple[str, str]) -> bool:
        def roots(base: str, info: ClassInfo) -> bool:
            return leaf(base) in {"BaseModel", "BaseSettings", "RootModel", "SQLModel", "GenericModel"}
        return self._is(key, self._pyd, roots)

    def resolve_class(self, mod: Module, expr: ast.AST) -> list[ClassInfo]:
        name = dotted(expr)
        if not name:
            return []
        if name.split(".")[0] not in mod.imports and "." not in name:
            local = self.classes.get((mod.qualname, name))
            if local:
                return [local]
        resolved = mod.resolve(name) or name
        modname, _, cname = resolved.rpartition(".")
        hit = self.classes.get((modname, cname))
        if hit:
            return [hit]
        # `from app import models` -> models.Item resolves to app.models.Item (handled above);
        # unresolved: use the simple name only if every candidate agrees.
        return self.by_simple.get(cname, [])


# --------------------------------------------------------------------------------------------
# Static checks
# --------------------------------------------------------------------------------------------


@dataclass
class Route:
    func: ast.FunctionDef | ast.AsyncFunctionDef
    method: str
    path: str | None
    call: ast.Call


def find_routes(mod: Module) -> list[Route]:
    routes: list[Route] = []
    for node in ast.walk(mod.tree):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        for dec in node.decorator_list:
            if not (isinstance(dec, ast.Call) and isinstance(dec.func, ast.Attribute)):
                continue
            method = dec.func.attr
            if method not in HTTP_METHODS:
                continue
            owner = dotted(dec.func.value) or ""
            path = const_str(dec.args[0]) if dec.args else const_str(kwarg(dec, "path"))
            owner_leaf = owner.split(".")[-1]
            looks_like_owner = owner_leaf in mod.route_owners or owner_leaf in {"app", "api", "router"} \
                or owner_leaf.endswith(("router", "_app"))
            if looks_like_owner or (path is not None and (path == "" or path.startswith("/"))):
                routes.append(Route(node, method, path, dec))
    return routes


def annotation_names(mod: Module, ann: ast.AST | None) -> list[str]:
    if ann is None:
        return []
    return [mod.resolve(dotted(n)) or "" for n in ast.walk(ann) if isinstance(n, (ast.Name, ast.Attribute))
            and dotted(n)]


def top_type_name(mod: Module, ann: ast.AST | None) -> str | None:
    if ann is None:
        return None
    target = ann.value if isinstance(ann, ast.Subscript) else ann
    if isinstance(ann, ast.Subscript) and leaf(dotted(target)) == "Annotated":
        sl = ann.slice
        first = sl.elts[0] if isinstance(sl, ast.Tuple) else sl
        return top_type_name(mod, first)
    if isinstance(ann, ast.Constant) and isinstance(ann.value, str):
        try:
            return top_type_name(mod, ast.parse(ann.value, mode="eval").body)
        except SyntaxError:
            return None
    return dotted(target)


def params_of(fn: ast.FunctionDef | ast.AsyncFunctionDef) -> list[tuple[ast.arg, ast.expr | None]]:
    a = fn.args
    positional = a.posonlyargs + a.args
    defaults: list[ast.expr | None] = [None] * (len(positional) - len(a.defaults)) + list(a.defaults)
    out = list(zip(positional, defaults, strict=True))
    out += list(zip(a.kwonlyargs, a.kw_defaults, strict=True))
    return out


def _bound_in_call(call: ast.Call) -> bool:
    return any(k.arg in {"le", "lt"} for k in call.keywords)


def _is_int_param(arg: ast.arg, default: ast.expr | None) -> bool:
    if arg.annotation is not None and any(isinstance(n, ast.Name) and n.id in {"int", "conint", "PositiveInt",
                                                                               "NonNegativeInt"}
                                          for n in ast.walk(arg.annotation)):
        return True
    for node in (default, kwarg(default, "default") if isinstance(default, ast.Call) else None):
        if isinstance(node, ast.Constant) and type(node.value) is int:
            return True
    return False


def weak_annotation(ann: ast.AST | None) -> bool:
    """Annotations that produce no useful response schema: dict, Any, object, dict[str, Any]."""
    if ann is None:
        return True
    if isinstance(ann, (ast.Name, ast.Attribute)):
        return leaf(dotted(ann)) in {"dict", "Dict", "Any", "object", "JSONable", "Mapping"}
    if isinstance(ann, ast.Subscript) and leaf(dotted(ann.value)) in {"dict", "Dict", "Mapping"}:
        sl = ann.slice
        values = sl.elts[1:] if isinstance(sl, ast.Tuple) else []
        return any(leaf(dotted(v)) in {"Any", "object"} for v in values)
    return False


def param_has_upper_bound(mod: Module, project: Project, arg: ast.arg, default: ast.expr | None,
                          depth: int = 0) -> bool:
    if isinstance(default, ast.Call) and _bound_in_call(default):
        return True
    ann = arg.annotation
    return _annotation_bounded(mod, project, ann, depth)


def _annotation_bounded(mod: Module, project: Project, ann: ast.AST | None, depth: int = 0) -> bool:
    if ann is None or depth > 3:
        return False
    for n in ast.walk(ann):
        if isinstance(n, ast.Call) and (leaf(dotted(n.func)) in {"Query", "Field", "Path", "conint"}
                                        or leaf(dotted(n.func)) == "Interval") and _bound_in_call(n):
            return True
        if isinstance(n, ast.Call) and leaf(dotted(n.func)) in {"Le", "Lt"}:
            return True
    name = dotted(ann)
    if name:
        alias = mod.aliases.get(name)
        if alias is not None:
            return _annotation_bounded(mod, project, alias, depth + 1)
        resolved = mod.resolve(name) or name
        modname, _, aname = resolved.rpartition(".")
        other = project.modules_by_name.get(modname)
        if other is not None and aname in other.aliases:
            return _annotation_bounded(other, project, other.aliases[aname], depth + 1)
    return False


def _is_depends_param(mod: Module, arg: ast.arg, default: ast.expr | None) -> bool:
    if isinstance(default, ast.Call) and leaf(mod.call_name(default)) in {"Depends", "Security"}:
        return True
    for n in ast.walk(arg.annotation) if arg.annotation is not None else []:
        if isinstance(n, ast.Call) and leaf(mod.call_name(n)) in {"Depends", "Security", "Query"}:
            if leaf(mod.call_name(n)) == "Query" and not n.args and not n.keywords:
                return True  # Annotated[Model, Query()] -- query parameter model
            if leaf(mod.call_name(n)) in {"Depends", "Security"}:
                return True
    ann_name = dotted(arg.annotation) if arg.annotation is not None else None
    if ann_name:
        alias = mod.aliases.get(ann_name)
        if alias is not None and any(isinstance(n, ast.Call) and leaf(dotted(n.func)) in {"Depends", "Security"}
                                     for n in ast.walk(alias)):
            return True
        if ann_name.endswith(("Dep", "Deps")):
            return True
    return False


class StaticAuditor:
    def __init__(self, project: Project, emit: Callable[[Module, str, int, str], None]) -> None:
        self.project = project
        self.emit = emit

    def run(self) -> None:
        for mod in self.project.modules:
            self.check_module(mod)

    # -- per module -------------------------------------------------------------------------
    def check_module(self, mod: Module) -> None:
        routes = find_routes(mod)
        route_funcs = {id(r.func) for r in routes}
        for node in ast.walk(mod.tree):
            if isinstance(node, ast.AsyncFunctionDef):
                self.check_async_body(mod, node)
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                self.check_generator_dependency(mod, node)
                if id(node) in route_funcs and isinstance(node, ast.FunctionDef):
                    self.check_loop_start(mod, node, "sync path operation")
            if isinstance(node, ast.Call):
                self.check_call(mod, node)
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                self.check_import(mod, node)
            if isinstance(node, ast.ExceptHandler):
                self.check_except(mod, node)
            if isinstance(node, ast.ClassDef):
                self.check_class(mod, node)
            if isinstance(node, ast.Compare):
                self.check_compare(mod, node)
            if isinstance(node, ast.Expr) and isinstance(node.value, ast.Call):
                self.check_fire_and_forget(mod, node.value)
            if isinstance(node, (ast.Assign, ast.AnnAssign)):
                self.check_secret_assignment(mod, node)
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                self.check_middleware_auth(mod, node)
                self.check_decorators(mod, node)
            if isinstance(node, ast.Constant) and isinstance(node.value, str) \
                    and "uvicorn.workers.UvicornWorker" in node.value:
                self.emit(mod, "FA-U06", node.lineno,
                          "`uvicorn.workers.UvicornWorker` is deprecated (uvicorn warns on import)")
        for r in routes:
            self.check_route(mod, r)
        self.check_module_level(mod)
        if mod.is_test:
            self.check_test_module(mod)

    # -- F3 -----------------------------------------------------------------------------------
    def check_async_body(self, mod: Module, fn: ast.AsyncFunctionDef) -> None:
        nodes = list(walk_shallow(fn.body))
        awaited = {id(n.value) for n in nodes if isinstance(n, ast.Await)}
        for n in nodes:
            if not isinstance(n, ast.Call):
                continue
            name = mod.call_name(n)
            if name in BLOCKING_CALLS:
                self.emit(mod, "FA-A01", n.lineno,
                          f"blocking call `{name}()` inside `async def {fn.name}` stalls every request "
                          f"in this process; {BLOCKING_CALLS[name]}")
                continue
            if name == "open" and "open" not in mod.imports:
                self.emit(mod, "FA-A02", n.lineno, f"`open()` inside `async def {fn.name}`")
            elif name in SHUTIL_CALLS:
                self.emit(mod, "FA-A02", n.lineno, f"`{name}()` inside `async def {fn.name}`")
            elif isinstance(n.func, ast.Attribute) and n.func.attr in FILE_IO_METHODS and id(n) not in awaited:
                self.emit(mod, "FA-A02", n.lineno, f"synchronous `.{n.func.attr}()` inside `async def {fn.name}`")
            elif isinstance(n.func, ast.Attribute) and n.func.attr == "query":
                receiver = (dotted(n.func.value) or "").split(".")[-1].lower()
                if receiver in {"session", "db", "db_session", "dbsession", "sess", "s"} and id(n) not in awaited:
                    self.emit(mod, "FA-A05", n.lineno,
                              f"`{dotted(n.func.value)}.query()` inside `async def {fn.name}`")
        self.check_loop_start(mod, fn, "async def")

    def check_loop_start(self, mod: Module, fn: ast.FunctionDef | ast.AsyncFunctionDef, where: str) -> None:
        for n in walk_shallow(fn.body):
            if isinstance(n, ast.Call):
                name = mod.call_name(n) or ""
                if name in {"asyncio.run", "anyio.run", "asyncio.new_event_loop"} or \
                        (isinstance(n.func, ast.Attribute) and n.func.attr == "run_until_complete"):
                    self.emit(mod, "FA-A03", n.lineno, f"`{dotted(n.func) or name}()` inside {where} `{fn.name}`")

    def check_fire_and_forget(self, mod: Module, call: ast.Call) -> None:
        if mod.is_test:
            return
        name = mod.call_name(call) or ""
        if name in {"asyncio.create_task", "asyncio.ensure_future"}:
            self.emit(mod, "FA-A04", call.lineno, f"`{name}()` result discarded")
        elif isinstance(call.func, ast.Attribute) and call.func.attr == "create_task":
            recv = call.func.value
            recv_name = (dotted(recv) or "").lower()
            if "loop" in recv_name or (isinstance(recv, ast.Call) and leaf(mod.call_name(recv)) in
                                       {"get_running_loop", "get_event_loop"}):
                self.emit(mod, "FA-A04", call.lineno, "`loop.create_task()` result discarded")

    # -- calls ----------------------------------------------------------------------------------
    def check_call(self, mod: Module, call: ast.Call) -> None:
        name = mod.call_name(call) or ""
        lf = leaf(name)
        root = name.split(".")[0]

        # FA-R02 / FA-U07 session factories
        if lf in {"async_sessionmaker", "AsyncSession"} and root in {"sqlalchemy", "sqlmodel", lf}:
            if not is_const(kwarg(call, "expire_on_commit"), False) and not mod.is_test:
                self.emit(mod, "FA-R02", call.lineno, f"`{lf}(...)` without `expire_on_commit=False`")
        if lf == "sessionmaker" and root in {"sqlalchemy", "sessionmaker"}:
            cls = kwarg(call, "class_")
            if cls is not None and leaf(dotted(cls)) == "AsyncSession":
                self.emit(mod, "FA-U07", call.lineno, "`sessionmaker(class_=AsyncSession)` -> `async_sessionmaker`")
                if not is_const(kwarg(call, "expire_on_commit"), False) and not mod.is_test:
                    self.emit(mod, "FA-R02", call.lineno, "`sessionmaker(class_=AsyncSession)` without "
                                                          "`expire_on_commit=False`")
        if lf == "declarative_base" and root in {"sqlalchemy", "declarative_base"}:
            self.emit(mod, "FA-U07", call.lineno, "`declarative_base()` -> `class Base(DeclarativeBase)`")
        # FA-R03
        if lf in {"create_engine", "create_async_engine"} and is_const(kwarg(call, "echo"), True) \
                and not mod.is_test:
            self.emit(mod, "FA-R03", call.lineno, f"`{lf}(..., echo=True)`")

        # FA-P01 naive UTC
        if name in {"datetime.datetime.utcnow", "datetime.datetime.utcfromtimestamp"}:
            self.emit(mod, "FA-P01", call.lineno, f"`{name.split('.', 1)[1]}()` returns a naive datetime")

        # FA-S01 JWT
        if lf == "decode" and (name in {"jwt.decode", "jose.jwt.decode"} or name.endswith(".jwt.decode")):
            algs = kwarg(call, "algorithms")
            opts = kwarg(call, "options")
            if algs is None and len(call.args) < 3:
                self.emit(mod, "FA-S01", call.lineno, "`jwt.decode()` without `algorithms=[...]`")
            if isinstance(algs, (ast.List, ast.Tuple)) and any(
                    (const_str(e) or "").lower() == "none" for e in algs.elts):
                self.emit(mod, "FA-S01", call.lineno, "`jwt.decode()` accepts the `none` algorithm")
            if isinstance(opts, ast.Dict):
                for k, v in zip(opts.keys, opts.values, strict=True):
                    if const_str(k) == "verify_signature" and is_const(v, False):
                        self.emit(mod, "FA-S01", call.lineno, "`jwt.decode()` with `verify_signature: False`")
            if is_const(kwarg(call, "verify"), False):
                self.emit(mod, "FA-S01", call.lineno, "`jwt.decode(verify=False)`")

        # FA-S03 CORS
        cors_kwargs: list[ast.keyword] | None = None
        if lf == "add_middleware" and call.args and leaf(mod.resolve(dotted(call.args[0]))) == "CORSMiddleware":
            cors_kwargs = call.keywords
        if lf == "Middleware" and call.args and leaf(mod.resolve(dotted(call.args[0]))) == "CORSMiddleware":
            cors_kwargs = call.keywords
        if cors_kwargs is not None:
            kws = {k.arg: k.value for k in cors_kwargs if k.arg}
            origins = kws.get("allow_origins")
            wildcard = False
            if isinstance(origins, (ast.List, ast.Tuple, ast.Set)):
                wildcard = any(const_str(e) == "*" for e in origins.elts)
            elif const_str(origins) == "*":
                wildcard = True
            regex = const_str(kws.get("allow_origin_regex"))
            if regex in {".*", "^.*$", ".+", "^.+$", "(.*)", "https?://.*"}:
                wildcard = True
            if wildcard and is_const(kws.get("allow_credentials"), True):
                self.emit(mod, "FA-S03", call.lineno, "CORS allows any origin *and* credentials")

        # FastAPI()/APIRouter() constructor options
        if lf in {"FastAPI", "APIRouter", "Starlette"} and root in {"fastapi", "starlette", lf}:
            if is_const(kwarg(call, "debug"), True) and not mod.is_test:
                self.emit(mod, "FA-S05", call.lineno, f"`{lf}(debug=True)`")
            if is_const(kwarg(call, "strict_content_type"), False):
                self.emit(mod, "FA-S07", call.lineno, f"`{lf}(strict_content_type=False)`")
            if lf == "FastAPI" and not mod.is_test and kwarg(call, "openapi_url") is None \
                    and kwarg(call, "docs_url") is None:
                self.emit(mod, "FA-S06", call.lineno, "`FastAPI(...)` without explicit `openapi_url`/`docs_url`")
            for ev in ("on_startup", "on_shutdown"):
                if kwarg(call, ev) is not None:
                    self.emit(mod, "FA-U03", call.lineno, f"`{lf}({ev}=...)`")
            for rc in ("default_response_class",):
                v = kwarg(call, rc)
                if v is not None and leaf(dotted(v)) in {"ORJSONResponse", "UJSONResponse"}:
                    self.emit(mod, "FA-U05", call.lineno, f"`{rc}={leaf(dotted(v))}`")
        if lf == "run" and root == "uvicorn" and not mod.is_test:
            if is_const(kwarg(call, "reload"), True):
                self.emit(mod, "FA-S05", call.lineno, "`uvicorn.run(..., reload=True)`")
        if not mod.is_test and "forwarded_allow_ips" in {k.arg for k in call.keywords}:
            if const_str(kwarg(call, "forwarded_allow_ips")) == "*":
                self.emit(mod, "FA-O03", call.lineno, "`forwarded_allow_ips=\"*\"`")
        if lf == "ProxyHeadersMiddleware" and const_str(kwarg(call, "trusted_hosts")) == "*":
            self.emit(mod, "FA-O03", call.lineno, "`ProxyHeadersMiddleware(trusted_hosts=\"*\")`")

        # FA-E02 / FA-E03 / FA-E01 HTTPException
        if lf == "HTTPException":
            status_node = kwarg(call, "status_code") or (call.args[0] if call.args else None)
            if is_const(status_node, 500) or leaf(dotted(status_node)) == "HTTP_500_INTERNAL_SERVER_ERROR":
                self.emit(mod, "FA-E02", call.lineno, "`HTTPException(status_code=500)`")

        # FA-U04 httpx app=
        if lf in {"AsyncClient", "Client"} and root in {"httpx", "httpx2"} and kwarg(call, "app") is not None:
            self.emit(mod, "FA-U04", call.lineno, f"`{root}.{lf}(app=...)`")

        # FA-U01 Pydantic v1 methods / deprecated kwargs
        if isinstance(call.func, ast.Attribute):
            attr = call.func.attr
            if attr in PYDANTIC_V1_METHODS:
                self.emit(mod, "FA-U01", call.lineno, f"`.{attr}()` is Pydantic v1 API")
            elif attr == "dict" and not call.args and all(
                    k.arg in {"exclude_unset", "exclude_none", "exclude", "include", "by_alias",
                              "exclude_defaults"} for k in call.keywords):
                recv = (dotted(call.func.value) or "").lower()
                if recv not in {"os.environ", "environ"}:
                    self.emit(mod, "FA-U01", call.lineno, "`.dict()` -> `.model_dump()`")
        if lf in PARAM_FACTORIES and root in {"pydantic", "fastapi", "sqlmodel", lf}:
            for k in call.keywords:
                if k.arg in DEPRECATED_PARAM_KWARGS:
                    self.emit(mod, "FA-U01", call.lineno, f"{lf}(): {DEPRECATED_PARAM_KWARGS[k.arg]}")
        if lf == "ConfigDict":
            for k in call.keywords:
                if k.arg in V1_CONFIG_KEYS:
                    self.emit(mod, "FA-U01", call.lineno, f"`{k.arg}` -> `{V1_CONFIG_KEYS[k.arg]}`")
        # FA-U09 Starlette 1.0 removals
        if isinstance(call.func, ast.Attribute):
            if call.func.attr == "TemplateResponse" and call.args and const_str(call.args[0]) is not None:
                self.emit(mod, "FA-U09", call.lineno,
                          "`TemplateResponse(name, context)` -> `TemplateResponse(request, name, context)`")
            if call.func.attr == "add_event_handler":
                self.emit(mod, "FA-U09", call.lineno, "`add_event_handler()` was removed -> lifespan")

        # FA-O01 print
        if name == "print" and "print" not in mod.imports and not mod.is_test and not mod.is_script:
            self.emit(mod, "FA-O01", call.lineno, "`print()` in application code")

    # -- imports ---------------------------------------------------------------------------------
    def check_import(self, mod: Module, node: ast.Import | ast.ImportFrom) -> None:
        names: list[str] = []
        if isinstance(node, ast.Import):
            names = [a.name for a in node.names]
        elif node.level == 0 and node.module:
            names = [node.module] + [f"{node.module}.{a.name}" for a in node.names]
        for n in names:
            if n == "pydantic.v1" or n.startswith("pydantic.v1."):
                self.emit(mod, "FA-U02", node.lineno, f"`{n}`")
                break
        if isinstance(node, ast.ImportFrom) and node.module == "pydantic" and any(a.name == "v1" for a in node.names):
            self.emit(mod, "FA-U02", node.lineno, "`from pydantic import v1`")
        tops = {n.split(".")[0] for n in names}
        if "jose" in tops:
            self.emit(mod, "FA-S02", node.lineno,
                      "python-jose: long dormant, had 2024 algorithm-confusion and JWE DoS CVEs (fixed only in "
                      "3.4.0); the FastAPI docs moved to PyJWT")
        if "passlib" in tops:
            self.emit(mod, "FA-S02", node.lineno,
                      "passlib: unmaintained since 2020 and broken with bcrypt >= 4.1; the FastAPI docs moved "
                      "to pwdlib")
        if mod.is_domain and tops & {"fastapi", "starlette"}:
            self.emit(mod, "FA-C05", node.lineno, f"`{names[0]}` imported in a domain/persistence module")
        if isinstance(node, ast.ImportFrom) and node.module in {"fastapi.responses", "fastapi"}:
            for a in node.names:
                if a.name in {"ORJSONResponse", "UJSONResponse"}:
                    self.emit(mod, "FA-U05", node.lineno, f"`{a.name}`")
        if isinstance(node, ast.ImportFrom) and node.module == "uvicorn.workers":
            self.emit(mod, "FA-U06", node.lineno, "`from uvicorn.workers import ...`")

    # -- exceptions ------------------------------------------------------------------------------
    def check_except(self, mod: Module, h: ast.ExceptHandler) -> None:
        broad = h.type is None or leaf(dotted(h.type)) in {"Exception", "BaseException"}
        body_trivial = all(isinstance(s, (ast.Pass, ast.Continue)) or
                           (isinstance(s, ast.Expr) and isinstance(s.value, ast.Constant)) for s in h.body)
        if broad and body_trivial and not mod.is_test:
            self.emit(mod, "FA-E04", h.lineno, "broad `except` with an empty body")
        for n in walk_shallow(h.body):
            if not (isinstance(n, ast.Call) and leaf(mod.call_name(n)) in {"HTTPException", "JSONResponse"}):
                continue
            detail = kwarg(n, "detail") or kwarg(n, "content")
            if detail is None and len(n.args) >= 2:
                detail = n.args[1]
            if detail is None:
                continue
            leaks_name = h.name is not None and contains_name(detail, h.name)
            leaks_trace = any(isinstance(x, ast.Call) and leaf(mod.call_name(x)) in {"format_exc", "format_exception"}
                              for x in ast.walk(detail))
            if leaks_name or leaks_trace:
                what = f"exception `{h.name}`" if leaks_name else "a traceback"
                self.emit(mod, "FA-E03", n.lineno, f"{what} rendered into the response")

    def check_generator_dependency(self, mod: Module, fn: ast.FunctionDef | ast.AsyncFunctionDef) -> None:
        body_nodes = list(walk_shallow(fn.body))
        if mod.is_domain:
            for n in body_nodes:
                if isinstance(n, ast.Raise) and n.exc is not None:
                    target = n.exc.func if isinstance(n.exc, ast.Call) else n.exc
                    if leaf(mod.resolve(dotted(target))) == "HTTPException":
                        self.emit(mod, "FA-E01", n.lineno, f"`HTTPException` raised in `{fn.name}`")
        if not any(isinstance(n, (ast.Yield, ast.YieldFrom)) for n in body_nodes):
            return
        if mod.is_test:
            return
        for t in (n for n in body_nodes if isinstance(n, ast.Try)):
            yields_in_try = any(isinstance(x, (ast.Yield, ast.YieldFrom)) for x in walk_shallow(t.body))
            if not yields_in_try:
                continue
            for h in t.handlers:
                if leaf(dotted(h.type)) == "GeneratorExit":
                    continue
                if not any(isinstance(x, ast.Raise) for x in walk_shallow(h.body)):
                    self.emit(mod, "FA-E05", h.lineno,
                              f"`{fn.name}` catches around `yield` without re-raising")

    # -- classes ---------------------------------------------------------------------------------
    def check_class(self, mod: Module, node: ast.ClassDef) -> None:
        key = (mod.qualname, node.name)
        if key not in self.project.classes:
            return
        is_pyd = self.project.is_pydantic(key)
        is_orm = self.project.is_orm(key)
        base_leaves = {leaf(dotted(b.value if isinstance(b, ast.Subscript) else b)) for b in node.bases}
        if base_leaves & {"BaseHTTPMiddleware"}:
            self.emit(mod, "FA-O02", node.lineno, f"`{node.name}(BaseHTTPMiddleware)`")
        for stmt in node.body:
            if is_pyd and isinstance(stmt, ast.ClassDef) and stmt.name == "Config":
                self.emit(mod, "FA-U01", stmt.lineno,
                          f"`class Config` in `{node.name}` -> `model_config = ConfigDict(...)`")
                for inner in stmt.body:
                    if isinstance(inner, ast.Assign):
                        for t in inner.targets:
                            if isinstance(t, ast.Name) and t.id in V1_CONFIG_KEYS:
                                self.emit(mod, "FA-U01", inner.lineno, f"`{t.id}` -> `{V1_CONFIG_KEYS[t.id]}`")
            if (is_pyd or is_orm) and isinstance(stmt, ast.AnnAssign) and isinstance(stmt.target, ast.Name):
                fname = stmt.target.id
                if MONEY_NAME.search(fname):
                    ann_names = {leaf(n) for n in annotation_names(mod, stmt.annotation)}
                    float_col = isinstance(stmt.value, ast.Call) and any(
                        isinstance(a, (ast.Name, ast.Attribute)) and leaf(dotted(a)) in {"Float", "REAL", "DOUBLE"}
                        for a in stmt.value.args)
                    if "float" in ann_names or float_col:
                        self.emit(mod, "FA-P02", stmt.lineno, f"`{node.name}.{fname}` is a float")
            if isinstance(stmt, ast.Assign) and is_orm:
                for t in stmt.targets:
                    if isinstance(t, ast.Name) and MONEY_NAME.search(t.id) and isinstance(stmt.value, ast.Call) \
                            and any(leaf(dotted(a)) in {"Float", "REAL", "DOUBLE"} for a in stmt.value.args
                                    if isinstance(a, (ast.Name, ast.Attribute))):
                        self.emit(mod, "FA-P02", stmt.lineno, f"`{node.name}.{t.id}` is a Float column")
        for dec in [d for f in node.body if isinstance(f, (ast.FunctionDef, ast.AsyncFunctionDef))
                    for d in f.decorator_list]:
            target = dec.func if isinstance(dec, ast.Call) else dec
            full = mod.resolve(dotted(target)) or ""
            if full in {"pydantic.validator", "pydantic.root_validator", "pydantic.class_validators.validator",
                        "pydantic.class_validators.root_validator"} or \
                    (leaf(full) in {"validator", "root_validator"} and is_pyd and "." not in (dotted(target) or ".")):
                self.emit(mod, "FA-U01", dec.lineno, f"`@{leaf(full)}` -> `@field_validator` / `@model_validator`")

    # -- comparisons -------------------------------------------------------------------------------
    def check_compare(self, mod: Module, node: ast.Compare) -> None:
        if mod.is_test or not any(isinstance(op, (ast.Eq, ast.NotEq)) for op in node.ops):
            return
        operands = [node.left, *node.comparators]
        if any(isinstance(o, ast.Constant) and o.value in (None, "", 0) for o in operands):
            return
        if any(isinstance(o, ast.Constant) and isinstance(o.value, (int, float, bool)) for o in operands):
            return
        for o in operands:
            ident = None
            if isinstance(o, (ast.Name, ast.Attribute)):
                ident = leaf(dotted(o))
            elif isinstance(o, ast.Subscript):
                ident = const_str(o.slice)
            if not ident:
                continue
            low = ident.lower()
            if low.endswith(SECRET_NAME_EXCLUDED_SUFFIXES + ("_count", "_version", "_kind", "_scope", "_scopes")):
                continue
            if COMPARE_SECRET_NAME.search(low) and not low.startswith(("is_", "has_", "len")):
                if any(isinstance(x, ast.Constant) and isinstance(x.value, str) and len(x.value) < 16
                       and x.value.isalpha() for x in operands):
                    return  # comparing a *kind* ("bearer", "basic"), not a secret
                self.emit(mod, "FA-S09", node.lineno, f"`{ident}` compared with `==`")
                return

    # -- assignments (secrets) --------------------------------------------------------------------
    def check_secret_assignment(self, mod: Module, node: ast.Assign | ast.AnnAssign) -> None:
        if mod.is_test:
            return
        targets = node.targets if isinstance(node, ast.Assign) else [node.target]
        value = node.value
        if value is None:
            return
        literal = const_str(value)
        if literal is None and isinstance(value, ast.Call):
            lf = leaf(mod.call_name(value))
            if lf in {"SecretStr", "SecretBytes"} and value.args:
                literal = const_str(value.args[0])
            elif lf == "Field":
                literal = const_str(kwarg(value, "default")) or (const_str(value.args[0]) if value.args else None)
        if literal is None or not _looks_like_secret_value(literal):
            return
        for t in targets:
            ident = leaf(dotted(t)) if isinstance(t, (ast.Name, ast.Attribute)) else None
            if ident and _is_secret_name(ident):
                self.emit(mod, "FA-S04", node.lineno, f"`{ident}` is assigned a literal")
                return

    # -- middleware / decorators -------------------------------------------------------------------
    def check_middleware_auth(self, mod: Module, fn: ast.FunctionDef | ast.AsyncFunctionDef) -> None:
        mw_decorators = [d for d in fn.decorator_list if isinstance(d, ast.Call)
                         and isinstance(d.func, ast.Attribute) and d.func.attr == "middleware"]
        if fn.name != "dispatch" and not mw_decorators:
            return
        nodes = list(walk_shallow(fn.body))

        def reads_path(n: ast.AST) -> bool:
            return any(isinstance(x, ast.Attribute) and (dotted(x) or "").endswith("url.path") for x in ast.walk(n))

        uses_path = any(
            (isinstance(n, (ast.If, ast.Compare)) or (isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute)
                                                      and n.func.attr in {"startswith", "endswith", "match",
                                                                          "fullmatch"}))
            and reads_path(n) for n in nodes)
        denies = any(
            (isinstance(n, ast.Constant) and type(n.value) is int and n.value in (401, 403)) or
            (isinstance(n, ast.Attribute) and n.attr in {"HTTP_401_UNAUTHORIZED", "HTTP_403_FORBIDDEN"})
            for n in nodes)
        if uses_path and denies:
            self.emit(mod, "FA-S08", fn.lineno, f"`{fn.name}` authorizes on `request.url.path`")
        if mw_decorators:
            self.emit(mod, "FA-O02", fn.lineno, f"`@{dotted(mw_decorators[0].func)}(\"http\")` on `{fn.name}`")

    def check_decorators(self, mod: Module, fn: ast.FunctionDef | ast.AsyncFunctionDef) -> None:
        for d in fn.decorator_list:
            if isinstance(d, ast.Call) and isinstance(d.func, ast.Attribute):
                if d.func.attr == "on_event":
                    event = ast.unparse(d.args[0]) if d.args else ""
                    self.emit(mod, "FA-U03", d.lineno, f"`@{dotted(d.func)}({event})`")
                if d.func.attr in {"route", "websocket_route"} and (dotted(d.func.value) or "").split(".")[-1] in \
                        (mod.route_owners | {"app"}):
                    self.emit(mod, "FA-U09", d.lineno, f"`@{dotted(d.func)}()` was removed in Starlette 1.0")

    # -- routes ----------------------------------------------------------------------------------
    def check_route(self, mod: Module, r: Route) -> None:
        fn, call = r.func, r.call
        response_model = kwarg(call, "response_model")
        response_class = kwarg(call, "response_class")
        status_code = kwarg(call, "status_code")
        include = kwarg(call, "include_in_schema")
        returns = fn.returns
        top = leaf(top_type_name(mod, returns))

        # FA-C01
        declared = response_model is not None or not weak_annotation(returns)
        if isinstance(response_model, ast.Constant) and response_model.value is None:
            declared = True  # explicit, deliberate opt-out
        raw = response_class is not None or top in RAW_RESPONSE_NAMES or top in STREAM_TYPES
        no_body = is_const(status_code, 204) or leaf(dotted(status_code)) in {"HTTP_204_NO_CONTENT",
                                                                              "HTTP_304_NOT_MODIFIED"}
        if not declared and not raw and not no_body and not is_const(include, False) and r.method != "api_route":
            self.emit(mod, "FA-C01", fn.lineno, f"`{fn.name}` ({r.method.upper()} {r.path or '?'}) declares no "
                                                f"return type or response_model")

        # FA-C02 ORM as wire (response or body)
        schema_nodes: list[tuple[str, ast.AST]] = []
        if response_model is not None:
            schema_nodes.append(("response", response_model))
        elif returns is not None:
            schema_nodes.append(("response", returns))
        for arg, default in params_of(fn):
            if arg.annotation is not None and not _is_depends_param(mod, arg, default):
                schema_nodes.append((f"parameter `{arg.arg}`", arg.annotation))
        for role, node in schema_nodes:
            for n in ast.walk(node):
                if isinstance(n, (ast.Name, ast.Attribute)):
                    cands = self.project.resolve_class(mod, n)
                    if cands and all(self.project.is_orm((c.module, c.name)) for c in cands):
                        self.emit(mod, "FA-C02", fn.lineno,
                                  f"`{fn.name}` uses ORM entity `{cands[0].name}` as its {role} schema")
                        break

        # FA-C03 / FA-C04 paging
        params = params_of(fn)
        limit_params = [(a, d) for a, d in params if a.arg.replace("_", "").lower() in
                        {n.replace("_", "") for n in LIMIT_NAMES} and _is_int_param(a, d)]
        for a, d in limit_params:
            if not param_has_upper_bound(mod, self.project, a, d):
                self.emit(mod, "FA-C04", a.lineno, f"`{a.arg}` in `{fn.name}` has no upper bound")
        if r.method in SAFE_METHODS:
            list_node = response_model if response_model is not None else returns
            target = list_node
            if isinstance(target, ast.Subscript) and leaf(dotted(target.value)) == "Annotated":
                sl = target.slice
                target = sl.elts[0] if isinstance(sl, ast.Tuple) else sl
            is_list = isinstance(target, ast.Subscript) and (dotted(target.value) or "") in LIST_TYPES or \
                (isinstance(target, ast.Name) and target.id in {"list", "List"})
            paging_dep = any(
                any(h in (a.arg.lower() + " " + (ast.unparse(a.annotation).lower() if a.annotation is not None else "")
                          + " " + (ast.unparse(d).lower() if d is not None else ""))
                    for h in PAGING_HINTS)
                for a, d in params if _is_depends_param(mod, a, d))
            if is_list and not limit_params and not paging_dep:
                self.emit(mod, "FA-C03", fn.lineno, f"`{fn.name}` returns a list and takes no page-size parameter")

        # FA-U08 default-value style
        legacy = [a.arg for a, d in params if isinstance(d, ast.Call) and leaf(mod.call_name(d)) in FASTAPI_PARAM_CALLS]
        if legacy:
            self.emit(mod, "FA-U08", fn.lineno, f"`{fn.name}`: {', '.join(legacy)}")

        # FA-U05 response_class
        if response_class is not None and leaf(dotted(response_class)) in {"ORJSONResponse", "UJSONResponse"}:
            self.emit(mod, "FA-U05", call.lineno, f"`response_class={leaf(dotted(response_class))}`")

    # -- module level ----------------------------------------------------------------------------
    def check_module_level(self, mod: Module) -> None:
        if mod.is_test:
            return
        for stmt in module_level_statements(mod.tree.body):
            value = getattr(stmt, "value", None)
            if not isinstance(stmt, (ast.Assign, ast.AnnAssign, ast.Expr)) or not isinstance(value, ast.Call):
                continue
            name = mod.call_name(value) or ""
            parts = name.split(".")
            if parts[0] in RESOURCE_PACKAGES and (parts[-1] in RESOURCE_LEAVES or
                                                  (len(parts) > 1 and parts[-2] in RESOURCE_LEAVES)):
                if parts[-1] in {"client", "resource", "Session"} and parts[0] not in {"boto3", "aioboto3", "requests"}:
                    continue
                self.emit(mod, "FA-R01", stmt.lineno, f"`{name}()` at import time")

    def check_test_module(self, mod: Module) -> None:
        for stmt in module_level_statements(mod.tree.body):
            value = getattr(stmt, "value", None)
            if isinstance(stmt, (ast.Assign, ast.AnnAssign)) and isinstance(value, ast.Call) and \
                    leaf(mod.call_name(value)) == "TestClient":
                self.emit(mod, "FA-T01", stmt.lineno, "`TestClient(...)` at module level")
        sets, clears = [], False
        for n in ast.walk(mod.tree):
            if isinstance(n, ast.Assign):
                for t in n.targets:
                    if isinstance(t, ast.Subscript) and (dotted(t.value) or "").endswith("dependency_overrides"):
                        sets.append(n.lineno)
            if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr in {"clear", "pop"} \
                    and (dotted(n.func.value) or "").endswith("dependency_overrides"):
                clears = True
            if isinstance(n, ast.Delete) and any((dotted(getattr(t, "value", None)) or "").endswith(
                    "dependency_overrides") for t in n.targets):
                clears = True
            if isinstance(n, (ast.With, ast.AsyncWith)) and any(
                    "dependency_overrides" in ast.unparse(i.context_expr) for i in n.items):
                clears = True
        if sets and not clears:
            self.emit(mod, "FA-T02", sets[0], "`dependency_overrides[...] = ...` with no cleanup in this file")


def _is_secret_name(ident: str) -> bool:
    low = ident.lower()
    if low.endswith(SECRET_NAME_EXCLUDED_SUFFIXES):
        return False
    return bool(SECRET_NAME.search(low))


def _looks_like_secret_value(value: str) -> bool:
    if len(value) < 8 or any(c.isspace() for c in value):
        return False
    if re.fullmatch(r"[A-Z][A-Z0-9_]+", value):  # an environment variable *name*
        return False
    if value.startswith(("/", "http://", "https://", "${", "{{", "<", "$", "%(", "env:", "vault:", "sm://",
                         "arn:", "projects/")):
        return False
    return True


# --------------------------------------------------------------------------------------------
# Config checks
# --------------------------------------------------------------------------------------------


@dataclass
class ConfigFile:
    path: Path
    rel: str
    text: str
    lines: list[str]


REQ_LINE = re.compile(r"^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(\[[^\]]*\])?\s*([^;#]*)")


def parse_requirement(req: str) -> tuple[str, str] | None:
    m = REQ_LINE.match(req)
    if not m:
        return None
    return norm_pkg(m.group(1)), m.group(3).strip().replace(" ", "")


def specs(spec: str) -> list[tuple[str, tuple[int, ...], str]]:
    out = []
    for part in spec.split(","):
        m = re.match(r"(===|==|~=|!=|<=|>=|<|>|\^|~)?\s*([0-9][0-9A-Za-z.*+!-]*)", part.strip())
        if m:
            out.append((m.group(1) or "==", parse_version(m.group(2)), m.group(2)))
    return out


def fastapi_minor_bounded(spec: str) -> bool:
    for op, ver, _raw in specs(spec):
        if op in {"==", "==="}:
            return True
        if op in {"<", "<="} and ver and ver[0] == 0:
            return True
        if op == "~=" and len(ver) >= 3:
            return True
        if op in {"^", "~"} and ver and ver[0] == 0:
            return True
    return False


def _poetry_req(pkg: str, val: Any) -> str:
    ver = val if isinstance(val, str) else (val.get("version", "") if isinstance(val, dict) else "")
    if ver and ver[0] in "<>=!~^":
        return f"{pkg}{ver}"
    return f"{pkg}=={ver}" if ver and ver != "*" else pkg


def _toml_string_array(text: str, start: int) -> list[str]:
    """Strings inside the TOML array opening at text[start] == '[' (nested brackets, quotes, comments)."""
    items: list[str] = []
    depth, i, quote, cur = 0, start, "", []
    while i < len(text):
        ch = text[i]
        if quote:
            if ch == quote:
                items.append("".join(cur))
                cur, quote = [], ""
            else:
                cur.append(ch)
        elif ch in "\"'":
            quote = ch
        elif ch == "#":
            nl = text.find("\n", i)
            i = len(text) if nl < 0 else nl
            continue
        elif ch == "[":
            depth += 1
        elif ch == "]":
            depth -= 1
            if depth == 0:
                break
        i += 1
    return items


def pyproject_requirements(text: str) -> tuple[list[str], str | None]:
    """Declared requirements and requires-python, with tomllib/tomli when available, else a small reader."""
    try:
        try:
            import tomllib as toml  # type: ignore[import-not-found]
        except ModuleNotFoundError:  # Python 3.10
            import tomli as toml  # type: ignore[import-not-found,no-redef]
        data = toml.loads(text)
    except Exception:  # noqa: BLE001 -- no TOML parser available, or invalid TOML
        data = None
    reqs: list[str] = []
    if data is not None:
        proj = data.get("project", {})
        reqs += list(proj.get("dependencies", []))
        for group in proj.get("optional-dependencies", {}).values():
            reqs += list(group)
        for group in data.get("dependency-groups", {}).values():
            reqs += [g for g in group if isinstance(g, str)]
        poetry = data.get("tool", {}).get("poetry", {})
        sections = [poetry.get("dependencies", {})] + [g.get("dependencies", {}) for g in
                                                      poetry.get("group", {}).values()]
        for sect in sections:
            reqs += [_poetry_req(pkg, val) for pkg, val in sect.items() if pkg != "python"]
        return reqs, proj.get("requires-python") or poetry.get("dependencies", {}).get("python")
    section, poetry_python = "", None
    pattern = re.compile(r'(?m)^[ \t]*\[([^\[\]]+)\][ \t]*$|^[ \t]*("[^"]+"|[A-Za-z0-9_.-]+)[ \t]*=[ \t]*'
                         r'(\[|"[^"\n]*"|\{[^}\n]*\})')
    for m in pattern.finditer(text):
        if m.group(1):
            section = m.group(1).strip()
            continue
        key, val = m.group(2).strip('"'), m.group(3)
        if val == "[":
            if (section == "project" and key == "dependencies") or section in {"project.optional-dependencies",
                                                                                "dependency-groups"}:
                reqs += _toml_string_array(text, m.end() - 1)
        elif section.startswith("tool.poetry") and section.endswith("dependencies"):
            spec = val.strip('"') if val.startswith('"') else (
                (re.search(r'version\s*=\s*"([^"]*)"', val) or re.match("", "")).group(1) or "")
            if key == "python":
                poetry_python = spec
            else:
                reqs.append(_poetry_req(key, spec))
    rp = re.search(r'(?m)^[ \t]*requires-python[ \t]*=[ \t]*"([^"]+)"', text)
    return reqs, (rp.group(1) if rp else poetry_python)


class ConfigAuditor:
    def __init__(self, files: list[ConfigFile], emit: Callable[[ConfigFile, str, int, str], None]) -> None:
        self.files = files
        self.emit = emit

    def run(self) -> None:
        for cf in self.files:
            name = cf.path.name
            if name == "pyproject.toml":
                self.check_pyproject(cf)
            elif (name.startswith("requirements") and name.endswith((".txt", ".in"))) \
                    or cf.path.parent.name == "requirements":
                self.check_requirements(cf)
            elif name in LOCKFILES:
                self.check_lockfile(cf)
            elif name == "setup.cfg":
                self.check_requirement_lines(cf, has_lock=self.has_lock(cf))
            if name not in LOCKFILES and name != "pyproject.toml":
                self.check_text(cf)

    def has_lock(self, cf: ConfigFile) -> bool:
        return any((cf.path.parent / lf).exists() for lf in LOCKFILES)

    def _line_of(self, cf: ConfigFile, needle: str) -> int:
        pat = re.compile(r"""(^|["'\s])""" + re.escape(needle) + r"""($|[\s\[<>=~!^;,"'])""", re.I)
        for i, ln in enumerate(cf.lines, 1):
            if pat.search(ln):
                return i
        return 1

    def check_pyproject(self, cf: ConfigFile) -> None:
        reqs, requires_python = pyproject_requirements(cf.text)
        self.evaluate_requirements(cf, reqs, has_lock=self.has_lock(cf))
        declared = {p for p, _ in filter(None, (parse_requirement(r) for r in reqs))}
        if requires_python and "fastapi" in declared:
            lows = [v for op, v, _ in specs(str(requires_python)) if op in {">=", ">", "~=", "^", "=="}]
            if lows and lows[0][:2] < (3, 10):
                self.emit(cf, "FA-V04", self._line_of(cf, "requires-python") if "requires-python" in cf.text
                          else self._line_of(cf, "python"), f"requires-python `{requires_python}`")

    def check_requirements(self, cf: ConfigFile) -> None:
        self.check_requirement_lines(cf, has_lock=self.has_lock(cf) or "--hash" in cf.text)
        for i, ln in enumerate(cf.lines, 1):
            parsed = parse_requirement(ln.split("#")[0])
            if parsed and parsed[1].startswith("==") and len(specs(parsed[1])) == 1:
                self.check_locked(cf, parsed[0], specs(parsed[1])[0][1], i)

    def check_requirement_lines(self, cf: ConfigFile, has_lock: bool) -> None:
        reqs = [ln.split("#")[0].strip() for ln in cf.lines if ln.strip() and not ln.strip().startswith(("#", "-"))]
        self.evaluate_requirements(cf, reqs, has_lock)

    def evaluate_requirements(self, cf: ConfigFile, reqs: list[str], has_lock: bool) -> None:
        for req in reqs:
            parsed = parse_requirement(req)
            if not parsed:
                continue
            pkg, spec = parsed
            needle = pkg if pkg in cf.text.lower() else req.split("[")[0].split("=")[0].strip()
            line = self._line_of(cf, needle)
            if pkg == "fastapi" and not has_lock and not fastapi_minor_bounded(spec):
                self.emit(cf, "FA-V01", line, f"`{req.strip()}`")
            if pkg == "python-jose":
                self.emit(cf, "FA-V03", line, "python-jose declared -> PyJWT")
            elif pkg == "passlib":
                self.emit(cf, "FA-V03", line, "passlib declared -> pwdlib[argon2]")
            elif pkg == "fastapi-slim":
                self.emit(cf, "FA-V03", line, "fastapi-slim is no longer published (dropped in 0.129.2) -> fastapi")
            elif pkg == "pydantic":
                for op, ver, _ in specs(spec):
                    if (op in {"<", "<="} and ver and ver[0] <= 2 and (op == "<=" or ver <= (2,))) or \
                            (op in {"==", "~="} and ver and ver[0] < 2):
                        self.emit(cf, "FA-V03", line, f"`{req.strip()}` pins Pydantic v1", )
                        break

    def check_lockfile(self, cf: ConfigFile) -> None:
        if cf.path.name == "Pipfile.lock":
            try:
                data = json.loads(cf.text)
            except ValueError:
                return
            for section in ("default", "develop"):
                for pkg, meta in data.get(section, {}).items():
                    ver = str(meta.get("version", "")).lstrip("=")
                    if ver:
                        self.check_locked(cf, norm_pkg(pkg), parse_version(ver), self._line_of(cf, pkg))
            return
        for m in re.finditer(r'name\s*=\s*"([^"]+)"\s*\n\s*version\s*=\s*"([^"]+)"', cf.text):
            line = cf.text.count("\n", 0, m.start()) + 1
            self.check_locked(cf, norm_pkg(m.group(1)), parse_version(m.group(2)), line)

    def check_locked(self, cf: ConfigFile, pkg: str, ver: tuple[int, ...], line: int) -> None:
        if pkg in SECURITY_FLOORS and ver:
            floor, what = SECURITY_FLOORS[pkg]
            if ver < floor:
                self.emit(cf, "FA-V02", line, f"{pkg} {'.'.join(map(str, ver))} < {'.'.join(map(str, floor))} ({what})")
        if pkg == "pydantic" and ver and ver[0] < 2:
            self.emit(cf, "FA-V02", line, f"pydantic {'.'.join(map(str, ver))}: Pydantic v1 is not supported by "
                                          f"FastAPI >= 0.126", )

    def check_text(self, cf: ConfigFile) -> None:
        deploy_like = cf.path.suffix.lower() not in {".cfg", ".ini"} or "gunicorn" in cf.path.name
        for i, ln in enumerate(cf.lines, 1):
            s = ln.strip()
            if s.startswith("#"):
                continue
            if "uvicorn.workers.UvicornWorker" in ln:
                self.emit(cf, "FA-U06", i, "`uvicorn.workers.UvicornWorker`")
            if re.search(r"forwarded[-_]allow[-_]ips['\"]?\s*[=:,\s]\s*['\"]?\*", ln, re.I):
                self.emit(cf, "FA-O03", i, "forwarded headers trusted from `*`")
            dev_file = cf.path.name.lower() in {"makefile", "justfile"} or any(
                w in cf.path.name.lower() for w in ("dev", "local", "override", "debug", ".env"))
            dev_server = (deploy_like and re.search(r"\b(uvicorn|gunicorn|hypercorn)\b.*--reload\b", ln)) or \
                re.search(r"\bfastapi\s+dev\b", ln)
            if dev_server and not dev_file:
                self.emit(cf, "FA-O04", i, f"`{s[:80]}`")


# --------------------------------------------------------------------------------------------
# OpenAPI and runtime checks
# --------------------------------------------------------------------------------------------


def _schema_is_array(schema: dict[str, Any], components: dict[str, Any], depth: int = 0) -> bool:
    if not isinstance(schema, dict) or depth > 5:
        return False
    if schema.get("type") == "array":
        return True
    ref = schema.get("$ref")
    if isinstance(ref, str) and ref.startswith("#/components/schemas/"):
        return _schema_is_array(components.get(ref.rsplit("/", 1)[-1], {}), components, depth + 1)
    return False


def audit_openapi(doc: dict[str, Any], source: str, emit: Callable[[str, str, int, str], None]) -> None:
    """OpenAPI-derived checks. An operation may opt out with `x-audit-fastapi-ignore: [FA-X03]`."""
    outer_emit = emit
    components = doc.get("components", {}).get("schemas", {})
    global_security = doc.get("security")
    seen: dict[str, str] = {}
    for path, item in (doc.get("paths") or {}).items():
        if not isinstance(item, dict):
            continue
        path_params = [p for p in item.get("parameters", []) if isinstance(p, dict) and p.get("in") == "path"]
        for method, op in item.items():
            if method not in {"get", "put", "post", "delete", "options", "head", "patch", "trace"} or \
                    not isinstance(op, dict):
                continue
            where = f"{method.upper()} {path}"
            ignored = set(op.get("x-audit-fastapi-ignore") or [])

            def emit(src: str, check: str, line: int, message: str, _ignored: set = ignored) -> None:
                if check not in _ignored:
                    outer_emit(src, check, line, message)

            op_id = op.get("operationId")
            if op_id:
                if op_id in seen:
                    emit(source, "FA-X01", 0, f"operationId `{op_id}` used by {seen[op_id]} and {where}")
                else:
                    seen[op_id] = where
            responses = op.get("responses") or {}
            for code, resp in responses.items():
                if not str(code).startswith("2") or str(code) in {"204", "205"} or not isinstance(resp, dict):
                    continue
                content = resp.get("content") or {}
                json_ct = content.get("application/json")
                if json_ct is not None and not (json_ct.get("schema") or {}):
                    emit(source, "FA-X02", 0, f"{where} -> {code} application/json has an empty schema")
            security = op.get("security", global_security)
            last_segment = path.rstrip("/").rsplit("/", 1)[-1].lower()
            is_probe = last_segment in PROBE_SEGMENTS or path.startswith("/.well-known/")
            if not security and not is_probe:
                emit(source, "FA-X03", 0, f"{where} has no security requirement")
            params = [p for p in op.get("parameters", []) if isinstance(p, dict)] + path_params
            has_path = any(p.get("in") == "path" for p in params)
            documented_4xx = {str(c) for c in responses if str(c).startswith("4") and str(c) != "422"}
            if (security or has_path) and not documented_4xx and "default" not in responses:
                emit(source, "FA-X04", 0, f"{where} documents no 4xx response besides 422")
            limit_params = [p for p in params if p.get("in") == "query" and
                            str(p.get("name", "")).replace("_", "").replace("-", "").lower() in
                            {n.replace("_", "") for n in LIMIT_NAMES} and p.get("name") != "count"]
            for p in limit_params:
                sch = p.get("schema") or {}
                variants = [sch] + [s for s in sch.get("anyOf", []) if isinstance(s, dict)]
                if not any("maximum" in v or "exclusiveMaximum" in v for v in variants):
                    emit(source, "FA-X09", 0, f"{where} query parameter `{p.get('name')}` has no maximum")
            if method == "get" and not limit_params:
                for code, resp in responses.items():
                    if str(code).startswith("2") and isinstance(resp, dict):
                        sch = ((resp.get("content") or {}).get("application/json") or {}).get("schema") or {}
                        if _schema_is_array(sch, components):
                            emit(source, "FA-X08", 0, f"{where} returns an array without a page-size parameter")
                            break


def audit_runtime(app: Any, source: str, emit: Callable[[str, str, int, str], None]) -> None:
    """Checks that need the live object: middleware options, handlers, docs exposure."""
    for mw in getattr(app, "user_middleware", []) or []:
        cls = getattr(mw, "cls", None)
        kwargs = getattr(mw, "kwargs", None) or getattr(mw, "options", None) or {}
        if cls is not None and getattr(cls, "__name__", "") == "CORSMiddleware":
            origins = kwargs.get("allow_origins") or ()
            wildcard = "*" in origins or kwargs.get("allow_origin_regex") in {".*", "^.*$", ".+"}
            if wildcard and kwargs.get("allow_credentials"):
                emit(source, "FA-X05", 0, "CORSMiddleware: allow_origins contains '*' and allow_credentials=True")
    if getattr(app, "openapi_url", None) and (getattr(app, "docs_url", None) or getattr(app, "redoc_url", None)):
        emit(source, "FA-X06", 0, f"docs at {getattr(app, 'docs_url', None) or getattr(app, 'redoc_url', None)}, "
                                  f"schema at {app.openapi_url}")
    handlers = getattr(app, "exception_handlers", {}) or {}
    if not any(getattr(k, "__name__", "") == "RequestValidationError" for k in handlers):
        emit(source, "FA-X07", 0, "no RequestValidationError handler registered")


def load_app(spec: str, app_dir: str | None, factory: bool) -> Any:
    if ":" not in spec:
        raise SystemExit(f"--app expects module:attribute, got {spec!r}")
    module_name, attr = spec.split(":", 1)
    sys.path.insert(0, os.path.abspath(app_dir or os.getcwd()))
    module = importlib.import_module(module_name)
    obj: Any = module
    for part in attr.split("."):
        obj = getattr(obj, part)
    if factory:
        obj = obj()
    if not hasattr(obj, "openapi"):
        raise SystemExit(f"{spec} is not a FastAPI application (no .openapi())")
    return obj


# --------------------------------------------------------------------------------------------
# Discovery and reporting
# --------------------------------------------------------------------------------------------


def discover(paths: list[Path], excludes: list[str]) -> tuple[list[Path], list[Path]]:
    py: list[Path] = []
    cfg: list[Path] = []

    def excluded(p: Path, root: Path) -> bool:
        rel = p.relative_to(root).as_posix()
        return any(fnmatch.fnmatch(rel, pat) or fnmatch.fnmatch(p.name, pat) for pat in excludes)

    def classify_file(p: Path) -> None:
        name = p.name
        if name.endswith(".py"):
            py.append(p)
        else:
            requirements = name.endswith((".txt", ".in")) and (
                name.startswith("requirements") or p.parent.name == "requirements")
            if name in DEPENDENCY_FILES or name in LOCKFILES or requirements or any(
                    fnmatch.fnmatch(name, g) for g in CONFIG_TEXT_GLOBS):
                cfg.append(p)

    for root in paths:
        if root.is_file():
            classify_file(root)
            continue
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames if d not in DEFAULT_EXCLUDES and not d.endswith(".egg-info")]
            for fname in filenames:
                p = Path(dirpath) / fname
                if not excluded(p, root):
                    classify_file(p)
    return sorted(set(py)), sorted(set(cfg))


def selected(check: str, only: list[str], skip: list[str]) -> bool:
    if only and not any(check.startswith(o) for o in only):
        return False
    return not any(check.startswith(s) for s in skip)


def run(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="audit_fastapi", description=__doc__.split("\n\n")[0],
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("paths", nargs="*", help="files or directories to scan")
    ap.add_argument("--json", action="store_true", help="machine-readable report on stdout")
    ap.add_argument("--fail-on", choices=SEVERITIES, default="error", help="exit 1 at or above this severity")
    ap.add_argument("--only", default="", help="comma-separated check ids or prefixes (e.g. FA-U,FA-V)")
    ap.add_argument("--skip", default="", help="comma-separated check ids or prefixes to skip")
    ap.add_argument("--exclude", action="append", default=[], help="glob to exclude (repeatable)")
    ap.add_argument("--openapi", help="audit an exported OpenAPI JSON document")
    ap.add_argument("--app", help="import module:attr and audit the live FastAPI app (executes your code)")
    ap.add_argument("--factory", action="store_true", help="with --app: the attribute is a factory to call")
    ap.add_argument("--app-dir", help="with --app: directory to put on sys.path (default: cwd)")
    ap.add_argument("--export-openapi", help="with --app: write app.openapi() to this file")
    ap.add_argument("--list-checks", action="store_true", help="print the check catalogue and exit")
    ap.add_argument("--version", action="version", version=f"audit_fastapi {TOOL_VERSION}")
    args = ap.parse_args(argv)

    if args.list_checks:
        width = max(len(c.title) for c in _CATALOGUE)
        print(f"{'ID':7} {'SEV':5} {'INV':4} {'KIND':7} {'TITLE':{width}}")
        for c in _CATALOGUE:
            print(f"{c.id:7} {c.severity:5} {c.invariant:4} {c.kind:7} {c.title}")
        return 0
    if not args.paths and not args.openapi and not args.app:
        ap.print_usage(sys.stderr)
        print("audit_fastapi: give at least one PATH, --openapi FILE or --app module:attr", file=sys.stderr)
        return 2

    only = [s.strip() for s in args.only.split(",") if s.strip()]
    skip = [s.strip() for s in args.skip.split(",") if s.strip()]
    findings: list[Finding] = []
    cwd = Path.cwd()

    def display(p: Path) -> str:
        try:
            return p.resolve().relative_to(cwd.resolve()).as_posix()
        except ValueError:
            return p.as_posix()

    def emit_mod(mod: Module, check: str, line: int, message: str) -> None:
        if selected(check, only, skip) and not mod.ignored(line, check):
            findings.append(Finding(check, mod.rel, line, message))

    def emit_cfg(cf: ConfigFile, check: str, line: int, message: str) -> None:
        text = cf.lines[line - 1] if 1 <= line <= len(cf.lines) else ""
        m = IGNORE_LINE.search(text)
        if selected(check, only, skip) and not (m and check in m.group(1)):
            findings.append(Finding(check, cf.rel, line, message))

    def emit_src(source: str, check: str, line: int, message: str) -> None:
        if selected(check, only, skip):
            findings.append(Finding(check, source, line, message))

    roots = [Path(p) for p in args.paths]
    missing = [str(p) for p in roots if not p.exists()]
    if missing:
        print(f"audit_fastapi: no such file or directory: {', '.join(missing)}", file=sys.stderr)
        return 2
    py_files, cfg_files = discover(roots, args.exclude)

    project = Project()
    for p in py_files:
        try:
            text = p.read_text(encoding="utf-8", errors="replace")
        except OSError as exc:
            print(f"audit_fastapi: cannot read {p}: {exc}", file=sys.stderr)
            continue
        base = next((r for r in roots if r in p.parents or r == p), roots[0] if roots else p.parent)
        rel_parts = p.relative_to(base).parts if base in p.parents else (p.name,)
        # the scan root's own name counts: scanning `tests/` or `app/services/` directly must classify
        root_name = base.resolve().name if base.is_dir() else base.resolve().parent.name
        is_test, is_domain, is_script = classify((root_name, *rel_parts), p.stem)
        try:
            tree = ast.parse(text, filename=str(p))
        except SyntaxError as exc:
            if selected("FA-Z01", only, skip):
                findings.append(Finding("FA-Z01", display(p), exc.lineno or 1,
                                        f"{exc.msg} (Python {sys.version_info.major}.{sys.version_info.minor})"))
            continue
        lines = text.splitlines()
        mod = Module(p, display(p), module_qualname(p.resolve()), tree, lines, is_test, is_domain, is_script)
        for ln in lines[:20]:
            m = IGNORE_FILE.search(ln)
            if m:
                mod.file_ignores |= {c.strip() for c in m.group(1).split(",")}
        build_imports(mod)
        build_module_facts(mod)
        project.add(mod)
    project.index_classes()
    StaticAuditor(project, emit_mod).run()

    configs = []
    for p in cfg_files:
        try:
            text = p.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        configs.append(ConfigFile(p, display(p), text, text.splitlines()))
    ConfigAuditor(configs, emit_cfg).run()

    if args.openapi:
        try:
            doc = json.loads(Path(args.openapi).read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            print(f"audit_fastapi: cannot read OpenAPI document {args.openapi}: {exc}", file=sys.stderr)
            return 2
        audit_openapi(doc, display(Path(args.openapi)), emit_src)
    if args.app:
        try:
            app = load_app(args.app, args.app_dir, args.factory)
            doc = app.openapi()
        except SystemExit as exc:
            print(f"audit_fastapi: {exc}", file=sys.stderr)
            return 2
        except Exception as exc:  # noqa: BLE001 -- report any import-time failure as a usage error
            print(f"audit_fastapi: cannot load {args.app}: {type(exc).__name__}: {exc}", file=sys.stderr)
            return 2
        if args.export_openapi:
            Path(args.export_openapi).write_text(json.dumps(doc, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        audit_openapi(doc, f"{args.app} (openapi)", emit_src)
        audit_runtime(app, f"{args.app} (runtime)", emit_src)

    # de-duplicate (same check, place and message) and order
    uniq: dict[tuple[str, str, int, str], Finding] = {}
    for f in findings:
        uniq.setdefault((f.check, f.path, f.line, f.message), f)
    ordered = sorted(uniq.values(), key=lambda f: (f.path, f.line, -RANK[f.severity], f.check))
    counts = {s: sum(1 for f in ordered if f.severity == s) for s in SEVERITIES}
    threshold = RANK[args.fail_on]
    failed = any(RANK[f.severity] >= threshold for f in ordered)
    audited = len(project.modules) + len(configs) + (1 if args.openapi else 0) + (1 if args.app else 0)
    if audited == 0:
        print("audit_fastapi: nothing auditable found (no .py, dependency or deployment files)", file=sys.stderr)
        return 2

    if args.json:
        report = {
            "tool": "audit_fastapi", "version": TOOL_VERSION,
            "files": {"python": len(project.modules), "config": len(configs)},
            "fail_on": args.fail_on, "failed": failed,
            "summary": counts,
            "findings": [f.__dict__ for f in ordered],
        }
        print(json.dumps(report, indent=2))
    else:
        current = None
        for f in ordered:
            if f.path != current:
                current = f.path
                print(current)
            loc = f"{f.line}" if f.line else "-"
            print(f"  {loc:>5}  {f.severity:5}  {f.check}  [{f.invariant}] {f.message}")
            print(f"         {'':5}  fix: {f.fix}")
        print(f"\naudit_fastapi {TOOL_VERSION}: {len(project.modules)} Python file(s), {len(configs)} config file(s)"
              + (", OpenAPI" if args.openapi or args.app else "") + (", runtime" if args.app else ""))
        print(f"  {counts['error']} error, {counts['warn']} warn, {counts['info']} info"
              f" -- fail-on {args.fail_on}: {'FAIL' if failed else 'pass'}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(run())
