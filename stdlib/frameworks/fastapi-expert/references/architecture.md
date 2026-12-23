# Architecture — layout, factory, lifespan, settings, layering

Read this when starting a service, restructuring one, or reviewing where things live. The runnable
version of everything below is `assets/service-starter/`.

## 1. The shape of a service

Organize by **feature**, not by technical kind. A `routers/`, `models/`, `schemas/`, `services/` split
scatters one change across four directories and invites cross-feature imports; a feature package keeps a
change local and makes ownership obvious.

```
app/
  asgi.py            entry point for servers; the only module with process-global side effects
  main.py            create_app(settings) -> FastAPI: lifespan, middleware, handlers, routers
  settings.py        pydantic-settings, validated at boot
  errors.py          domain errors (framework-free)
  problems.py        error -> HTTP mapping (RFC 9457), OpenAPI error documentation
  db.py              DeclarativeBase, engine/session factories, session dependency
  auth.py            security dependencies -> Principal
  <feature>/
    models.py        storage (ORM)
    schemas.py       wire (Pydantic Create / Update / Read)
    repository.py    queries (scoped by tenant/owner)
    service.py       use cases (framework-free)
    router.py        HTTP mapping (thin)
tests/
```

**Import direction is the architecture.** `router -> service -> repository -> models`, and every layer
may import `errors`. Nothing imports `router`. `service` and `repository` never import `fastapi` or
`starlette` (the audit flags it as FA-C05) — that is what lets you call a use case from a CLI, a worker or a
test without an HTTP request, and what keeps HTTP decisions (status codes, headers) in one layer.

When the service is small, a single `app/main.py` with a few routes is fine. The rule that survives at every
size: storage models and wire schemas are different classes (F2).

## 2. The application factory

```python
def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[State]:
        engine = make_engine(settings)
        try:
            yield State(settings=settings, engine=engine,
                        sessionmaker=make_sessionmaker(engine),
                        token_verifier=TokenVerifier(settings))
        finally:
            await engine.dispose()

    app = FastAPI(
        title=settings.service_name,
        lifespan=lifespan,
        openapi_url="/openapi.json" if settings.public_docs else None,
        docs_url="/docs" if settings.public_docs else None,
        redoc_url=None,
        middleware=[...],                 # first item = outermost
        exception_handlers=EXCEPTION_HANDLERS,
        generate_unique_id_function=lambda route: route.name,
    )
    app.include_router(projects_router)
    return app
```

Why a factory rather than a module-level `app = FastAPI()` with globals:

- **Tests build a fresh app per test** with their own settings — no global to patch, no
  `dependency_overrides` to forget to clear (FA-T02), no state leaking between tests.
- **Import has no side effects.** Importing `app.main` does not read the environment, connect to anything
  or configure logging. `app/asgi.py` does that, once, for the server process:

```python
# app/asgi.py -- referenced by [tool.fastapi] entrypoint = "app.asgi:app"
settings = Settings()
configure_logging(settings.log_level)
app = create_app(settings)
```

`fastapi run` / `fastapi dev` read the entry point from `pyproject.toml`:

```toml
[tool.fastapi]
entrypoint = "app.asgi:app"
```

## 3. The lifespan is where resources live (F4)

Everything with a connection, a pool, a file handle or a background loop is created in the lifespan,
**once per worker process**, and closed on shutdown. Never at import time (FA-R01): an import-time client is
created before the event loop exists, is shared by every test's event loop ("attached to a different loop"),
is never closed, and cannot be configured per test.

Two ways to hand resources to requests:

| Mechanism                      | How                                                 | Use when                                                                  |
| ------------------------------ | --------------------------------------------------- | ------------------------------------------------------------------------- |
| **Lifespan state** (preferred) | `yield {"engine": engine}` → `request.state.engine` | Per-app resources; typed with a `TypedDict`; copied shallowly per request |
| `app.state`                    | `app.state.engine = engine` in the lifespan         | Legacy code; mutable global attribute bag                                 |

Lifespan state requires the server (uvicorn) or the test harness to run the lifespan. `httpx.ASGITransport`
alone does **not** — use `asgi_lifespan.LifespanManager` (see `testing.md`).

`@app.on_event("startup")` is deprecated (FA-U03): Starlette 1.0 removed the underlying API and FastAPI
keeps a compatibility shim only. Worse, `on_event` handlers are silently ignored when a `lifespan` is also
passed.

Start background loops that must live as long as the app inside the lifespan with a task group, so they
are cancelled and awaited on shutdown:

```python
@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[State]:
    async with anyio.create_task_group() as tg:
        tg.start_soon(refresh_feature_flags, settings)
        yield {...}
        tg.cancel_scope.cancel()
```

## 4. Settings (F9)

```python
class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="APP_", env_file=".env", extra="ignore", frozen=True)

    environment: Literal["development", "test", "staging", "production"] = "development"
    database_url: str
    jwt_secret: SecretStr | None = None   # no default value for anything secret

    @model_validator(mode="after")
    def _coherent(self) -> "Settings":
        if self.environment == "production" and self.database_url.startswith("sqlite"):
            raise ValueError("use a server database in production")
        return self
```

- **One object, validated at boot.** A missing or incoherent variable kills the process at startup,
  not the first request that happens to need it.
- **`SecretStr`** for secrets: they do not appear in `repr`, logs or tracebacks; call
  `.get_secret_value()` at the point of use only.
- **Lists and dicts are JSON in the environment**: `APP_CORS_ORIGINS='["https://app.example.com"]'`.
- **Pass settings in; do not read the environment in handlers.** If you need settings in a dependency,
  put them in lifespan state or inject the factory argument; `@lru_cache def get_settings()` plus a
  dependency override is the pattern for codebases without a factory.
- Validate _combinations_ (algorithm vs key material, environment vs debug flags), not just types.

## 5. Routers

```python
router = APIRouter(
    prefix="/v1/projects",
    tags=["projects"],
    dependencies=[Depends(require_scope("projects"))],   # applies to every route in the router
    responses=problem_responses(401, 422),               # documented on every route
)
```

- Put **cross-cutting requirements at router level** — authentication, common error responses, tags —
  so a new route cannot forget them.
- **Version in the prefix** only when you actually run two versions side by side; the prefix is not a
  compatibility policy (see api-design-expert).
- **Operation ids** come from `generate_unique_id_function`. The default concatenates name, path and
  method — unstable under refactors and ugly in generated clients. Use the handler name (unique across
  the app) or `f"{route.tags[0]}-{route.name}"` when every route has a tag. Duplicates are FA-X01.
- Since FastAPI 0.137, `router.routes` is a tree of internal objects, not a flat list of `APIRoute`. Code
  (or a third-party library) that iterates it directly breaks; pass routers to FastAPI APIs only.
- Do not mix methods in one function (`@app.api_route(methods=["GET", "POST"])`): one operation, one
  function, one schema.

### Middleware order

`FastAPI(middleware=[...])`: the **first** item is the **outermost**. `app.add_middleware()` inserts at
the outside, so the **last added** runs first — prefer the constructor list, which reads top-down.

```
ServerErrorMiddleware        (Starlette; runs the Exception handler -> 500)
  TrustedHostMiddleware      reject bad Host early
    RequestContextMiddleware request id, access log
      CORSMiddleware         preflight answers carry the request id
        ExceptionMiddleware  (Starlette; runs your other exception handlers)
          router
```

Responses produced by `ServerErrorMiddleware` (unhandled 500s) bypass every user middleware: no CORS
headers, no request-id header — add what you need in the 500 handler itself (the starter does).

## 6. Layering in practice (F2)

| Layer           | Knows                                                          | Must not know                                 |
| --------------- | -------------------------------------------------------------- | --------------------------------------------- |
| `router.py`     | HTTP: paths, status codes, headers, wire schemas, dependencies | SQL, business rules                           |
| `service.py`    | Rules, invariants, transactions' meaning, domain errors        | `Request`, status codes, Pydantic wire models |
| `repository.py` | Queries, tenant scoping, eager loading                         | HTTP, business rules                          |
| `models.py`     | Tables, constraints, relationships                             | Anything above                                |

The handler is the translator:

```python
@router.patch("/{project_id}", responses=problem_responses(404, 409, 412, 428))
async def update_project(project_id: ProjectId, payload: ProjectUpdate, principal: PrincipalDep,
                         session: SessionDep, response: Response, if_match: IfMatch = None) -> ProjectRead:
    project = await service.update_project(
        session,
        owner_id=principal.subject,
        project_id=project_id,
        expected_version=required_version(if_match),
        changes=payload.model_dump(exclude_unset=True),   # wire -> plain values
    )
    response.headers["ETag"] = etag(project.version)
    return ProjectRead.model_validate(project)            # storage -> wire, while the session is open
```

Return a Pydantic instance from the handler (explicit mapping), or return the ORM object and set
`response_model=` — both validate. Explicit mapping inside the handler is safer with a session dependency
that closes before serialization (see `dependencies.md`, `scope="function"`).

## 7. Serving a frontend

FastAPI 0.138+ serves built single-page apps with `app.frontend("/", directory="dist")` (0.139 added
dependencies, e.g. cookie authentication; 0.141 `check_dir="auto"` only warns when `FASTAPI_ENV=development`,
which `fastapi dev` sets). Path operations always win over frontend files, and `fallback="index.html"`
serves the SPA shell only for HTML navigations. Prefer it to hand-mounted `StaticFiles`; prefer a CDN when
the frontend has its own release cycle.

## Review questions

1. Can the domain layer be imported and exercised without FastAPI installed?
2. Does importing the application module perform any I/O or read the environment?
3. Is every resource with a connection created in the lifespan and closed on shutdown?
4. Would a missing environment variable fail the process at boot, or a request at 3 a.m.?
5. Can a new route in this router forget authentication or error documentation?
6. Are operation ids stable across a rename of the path?
