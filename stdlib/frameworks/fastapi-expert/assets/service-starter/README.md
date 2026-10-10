# Service starter

A small FastAPI service that is correct before it is clever: one resource (`projects`), owned per user,
with pagination, optimistic concurrency, RFC 9457 errors, JWT resource-server auth, probes, structured
logs and a test suite that drives the app through ASGI with its lifespan running. Copy it, rename
`projects`, keep the plumbing.

Targets FastAPI 0.141 · Starlette 1.x · Pydantic 2 · SQLAlchemy 2.0 async · Python 3.10+.

## Run

```bash
uv lock && uv sync                  # resolve and install (commit uv.lock)
cp .env.example .env                # then fill APP_JWT_SECRET
uv run fastapi dev                  # reload, 127.0.0.1:8000, /docs when APP_PUBLIC_DOCS=true
uv run pytest                       # SQLite per test, no services needed
uv run ruff check . && uv run mypy app
python3 <skill>/scripts/audit_fastapi.py . --fail-on info   # must report nothing
```

Production: `docker build -t service .` — the image runs `fastapi run` as a non-root user, one process
per container. Point `APP_DATABASE_URL` at PostgreSQL, set `APP_JWT_JWKS_URL`, and replace
`db_create_schema` with Alembic migrations (`references/data-sqlalchemy.md` in the skill).

## Layout

```
app/
  asgi.py            process entry point ([tool.fastapi]); the only module with global side effects
  main.py            create_app(settings): lifespan, middleware order, handlers, routers
  settings.py        pydantic-settings; incoherent or unsafe production config fails at boot
  errors.py          domain errors -- framework-free, stable codes
  problems.py        the only error -> HTTP mapping; RFC 9457 bodies; OpenAPI documents problem+json
  security.py        token verification (PyJWT) -- framework-free
  auth.py            bearer dependency -> Principal
  db.py              DeclarativeBase, UTC type, engine/session factories, session-per-request dependency
  pagination.py      bounded limit, opaque versioned cursor, Page[T]
  middleware.py      pure ASGI request id + access log
  observability.py   JSON log formatter, request-id context variable
  health.py          /livez (process) and /readyz (dependencies)
  projects/
    models.py        storage (ORM) -- never on the wire
    schemas.py       wire (Create / Update / Read)
    repository.py    queries, every one scoped to its owner
    service.py       use cases -- framework-free; constraint violations become domain errors
    router.py        thin handlers: parse, call, map
tests/               conftest (app factory + LifespanManager + ASGITransport), behaviour, platform, units
```

## Where each invariant lives

| Invariant                                 | Where                                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------------------- |
| F1 contract from types                    | every handler returns a Pydantic model; `test_openapi_describes_the_contract_we_send` |
| F2 storage is not the wire                | `models.py` vs `schemas.py`; `service.py`/`repository.py` import no FastAPI           |
| F3 nothing blocks the loop                | async drivers only; JWKS refresh goes through `run_in_threadpool` in `auth.py`        |
| F4 resources live in the lifespan         | `main.py` lifespan creates and disposes the engine; nothing at import time            |
| F5 one session, one unit of work          | `db.get_session` with `scope="function"`: commit before the response leaves           |
| F6 dependencies are the seams             | `SessionDep`, `PrincipalDep`; tests build the app with their own `Settings`           |
| F7 one error format                       | `problems.py`; 401/404/409/412/422/428/500 all tested as `application/problem+json`   |
| F8 authn at the edge, authz on the object | `auth.py` once; `repository.py` scopes by owner; 404 across tenants                   |
| F9 config from the environment            | `settings.py`, `SecretStr`, production validator                                      |
| F10 explicit browser surface              | CORS allow-list, TrustedHost, docs off unless `APP_PUBLIC_DOCS`                       |
| F11 bounded collections                   | `Limit` (le=100) + keyset cursor; the maximum is tested                               |
| F12 canonical scalars                     | `UTCDateTime`, `AwareDatetime`, opaque string ids                                     |
| F13 Pydantic v2 at the boundary           | `extra="forbid"`, PATCH null vs absent                                                |
| F14 tests through ASGI                    | `tests/conftest.py`: fresh app, lifespan running, no overrides to leak                |
| F15 observable and operable               | request id, JSON logs, probes, non-root image, proxy trust range                      |
| F16 versions under control                | FastAPI bounded to one minor, lockfile, audit harness in CI                           |

## Adapting

- Add a resource: copy `projects/`, keep the five files, add its router in `main.py`.
- Add an error: subclass `DomainError` in `errors.py` with a new `code` and a `kind`; nothing else.
- Background work that must not be lost does not belong in `BackgroundTasks`: use a queue or an outbox.
- Replace `PROBLEM_TYPE_BASE` in `problems.py` with the URL of your published error catalogue.
