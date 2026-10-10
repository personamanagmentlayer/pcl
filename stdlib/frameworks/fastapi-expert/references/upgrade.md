# Upgrading legacy FastAPI code (F13, F16)

Read this in UPGRADE mode: an old codebase, a version bump, a pile of deprecation warnings, or code
generated from pre-2025 tutorials (the previous version of this skill included). Start with the audit
harness — `python3 scripts/audit_fastapi.py . --only FA-U,FA-V,FA-S02 --json` is the inventory.

## 1. What changed, and when

Versions are the ones that introduced the change; "breaking" follows FastAPI's own release notes.

| Version       | Change                                                                                                | Impact                                                                       |
| ------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| 0.89          | Return type annotation used as the response model                                                     | `-> Model` replaces `response_model=` in most cases                          |
| 0.93          | `lifespan` context manager                                                                            | `on_event` becomes legacy                                                    |
| 0.95          | `Annotated` dependencies and parameters                                                               | recommended style                                                            |
| 0.100         | Pydantic v2 support                                                                                   | v1 still allowed then                                                        |
| 0.106         | `yield` dependency teardown before the response (breaking)                                            | background tasks can no longer use yielded sessions                          |
| 0.111 / 0.112 | `fastapi` CLI (`dev`, `run`); `fastapi[standard]` extra                                               | `uvicorn.run` in `__main__` becomes unnecessary                              |
| 0.115         | Query / header / cookie parameter models, `extra="forbid"` for them                                   | group parameters in Pydantic models                                          |
| 0.118         | `yield` teardown back **after** the response (for streaming)                                          | commits after `yield` run after the client got its answer                    |
| 0.121         | `Depends(..., scope="function" \| "request")`                                                         | put commits in `scope="function"` dependencies                               |
| 0.122         | Security classes answer **401** + `WWW-Authenticate` when credentials are missing (was 403)           | update clients and tests                                                     |
| 0.125         | Python 3.8 dropped (breaking)                                                                         |                                                                              |
| 0.126         | Pydantic v1 dropped, `pydantic>=2.7` (breaking)                                                       |                                                                              |
| 0.127         | `pydantic.v1` imports warn                                                                            |                                                                              |
| 0.128         | `pydantic.v1` support removed (breaking)                                                              | FA-U02                                                                       |
| 0.129         | Python 3.9 dropped (breaking); `fastapi-slim` no longer published (0.129.2)                           | FA-V03, FA-V04                                                               |
| 0.130         | JSON responses serialized by Pydantic (Rust) when a Pydantic return type / response model is declared | declare return types                                                         |
| 0.131         | `ORJSONResponse`, `UJSONResponse` deprecated                                                          | FA-U05                                                                       |
| 0.132         | Strict `Content-Type` checking for JSON bodies, on by default (breaking)                              | clients must send `application/json`; `strict_content_type=False` to opt out |
| 0.134         | JSON Lines streaming and binary streaming with `yield`                                                | replaces hand-rolled `StreamingResponse` generators                          |
| 0.135         | Server-Sent Events (`fastapi.sse.EventSourceResponse`, `ServerSentEvent`)                             | replaces sse-starlette in many cases                                         |
| 0.137         | Router internals refactored: `router.routes` is a tree, routes are no longer cloned (breaking)        | code iterating `router.routes`, some instrumentation libraries               |
| 0.138 / 0.139 | `app.frontend()` / `router.frontend()`, with dependencies                                             | serve SPAs without manual `StaticFiles`                                      |
| 0.141         | `frontend(check_dir="auto")` and `FASTAPI_ENV`                                                        |                                                                              |

Adjacent libraries:

| Library                  | Change                                                                                                                                                                                                                            | Impact                                                          |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Starlette 1.0 (Mar 2026) | removed `on_startup`/`on_shutdown`, `add_event_handler`, `@app.route`, `@app.websocket_route`, `@app.exception_handler`/`@app.middleware` _on Starlette apps_, `TemplateResponse(name, context)`; Jinja2 autoescape on by default | FA-U09; FastAPI keeps its own decorators and an `on_event` shim |
| Starlette 1.0.1 / 1.3.1  | Host-header `request.url` fix; multipart limit enforcement                                                                                                                                                                        | security floors (FA-V02)                                        |
| Starlette ≥ 1.2          | `TestClient` prefers `httpx2`; plain `httpx` deprecated for it                                                                                                                                                                    | add `httpx2` to dev dependencies                                |
| httpx 0.28               | `AsyncClient(app=...)` removed                                                                                                                                                                                                    | `ASGITransport(app=app)` (FA-U04)                               |
| uvicorn                  | `uvicorn.workers` deprecated                                                                                                                                                                                                      | `uvicorn-worker` package (FA-U06)                               |
| SQLAlchemy 2.0           | 2.0-style API; 1.x `Query`, `declarative_base` legacy                                                                                                                                                                             | FA-U07, FA-A05                                                  |
| SQLAlchemy 2.1 (RC)      | Python ≥ 3.11; greenlet only with `sqlalchemy[asyncio]`                                                                                                                                                                           | declare the extra now                                           |
| Python 3.12              | `datetime.utcnow()` deprecated                                                                                                                                                                                                    | FA-P01                                                          |
| Python 3.13              | `crypt` module removed                                                                                                                                                                                                            | another reason passlib breaks                                   |

## 2. Code migrations (old → new)

### Pydantic v1 → v2 (FA-U01, FA-U02)

| v1                                             | v2                                                                                  |
| ---------------------------------------------- | ----------------------------------------------------------------------------------- |
| `class Config: orm_mode = True`                | `model_config = ConfigDict(from_attributes=True)`                                   |
| `class Config: schema_extra = {...}`           | `model_config = ConfigDict(json_schema_extra={...})`                                |
| `allow_population_by_field_name`               | `populate_by_name` (2.11+: `validate_by_name`)                                      |
| `anystr_strip_whitespace`, `max_anystr_length` | `str_strip_whitespace`, `str_max_length`                                            |
| `@validator("x")`                              | `@field_validator("x")` + `@classmethod`                                            |
| `@validator("x", pre=True)`                    | `@field_validator("x", mode="before")`                                              |
| `@root_validator`                              | `@model_validator(mode="after")` (instance method) or `mode="before"` (classmethod) |
| `.dict()`, `.json()`                           | `.model_dump()`, `.model_dump_json()`                                               |
| `.parse_obj(d)`, `.parse_raw(s)`               | `.model_validate(d)`, `.model_validate_json(s)`                                     |
| `.from_orm(o)`                                 | `.model_validate(o)` with `from_attributes=True`                                    |
| `.copy(update=...)`                            | `.model_copy(update=...)`                                                           |
| `.schema()`                                    | `.model_json_schema()`                                                              |
| `__fields__`                                   | `model_fields` (on the class)                                                       |
| `Field(regex=...)`, `Query(regex=...)`         | `pattern=...`                                                                       |
| `Field(min_items=, max_items=)`                | `min_length=`, `max_length=`                                                        |
| `Field(const=True)`                            | `Literal[...]`                                                                      |
| `Field(example=...)`                           | `examples=[...]`                                                                    |
| `Optional[X]` meaning "not required"           | v2: `Optional[X]` is required unless it has a default — write `X \| None = None`    |
| `conint(ge=1)`                                 | `Annotated[int, Field(ge=1)]`                                                       |
| `pydantic.BaseSettings`                        | `pydantic_settings.BaseSettings` (separate package)                                 |
| `GenericModel`                                 | `BaseModel, Generic[T]`                                                             |

`bump-pydantic` automates much of this; review its output and run the tests. Behaviour differences to
test for: stricter coercion (`int` no longer truncates `1.5`, `str` no longer accepts numbers), `Decimal`
serialized as a string, URLs as `Url` objects (use `str(url)`), and `Optional` requiredness.

### FastAPI

| Old                                                        | New                                                                    |
| ---------------------------------------------------------- | ---------------------------------------------------------------------- |
| `@app.on_event("startup")` / `("shutdown")` (FA-U03)       | `lifespan` async context manager; resources in lifespan state          |
| `x: T = Depends(dep)` (FA-U08)                             | `x: Annotated[T, Depends(dep)]`, aliased once                          |
| `response_model=Model` + returning a dict                  | `-> Model` return annotation, return a model instance                  |
| `ORJSONResponse` default / response class (FA-U05)         | declared return types; default `JSONResponse`                          |
| `if __name__ == "__main__": uvicorn.run(app, reload=True)` | `fastapi dev` / `fastapi run` + `[tool.fastapi] entrypoint`            |
| commit after `yield` in a default-scope dependency         | `Depends(get_session, scope="function")`                               |
| relying on 403 for missing credentials                     | 401 + `WWW-Authenticate` (0.122+)                                      |
| iterating `app.router.routes` for introspection            | `app.openapi()` or public APIs; routes are a tree since 0.137          |
| `sse_starlette.EventSourceResponse`                        | `fastapi.sse.EventSourceResponse` (≥ 0.135) where its features suffice |
| manual `StaticFiles` mount + catch-all route for a SPA     | `app.frontend("/", directory="dist")` (≥ 0.138)                        |

### Security libraries (FA-S02, FA-V03)

**python-jose → PyJWT**

```python
# before
from jose import JWTError, jwt
claims = jwt.decode(token, key, algorithms=["RS256"], audience="api")
# after
import jwt
from jwt import InvalidTokenError          # base class: jwt.PyJWTError
claims = jwt.decode(token, key, algorithms=["RS256"], audience="api", issuer=ISSUER,
                    options={"require": ["exp", "sub"]})
```

Differences: exceptions (`JWTError` → `PyJWTError`/`InvalidTokenError`), JWKS handling
(`jwt.PyJWKClient`), and PyJWT warns on HMAC keys shorter than the algorithm's recommended length. JWE
(encrypted tokens) is not in PyJWT — use `joserfc` or `authlib` if you need it.

**passlib → pwdlib** (`pwdlib[argon2,bcrypt]`)

```python
password_hash = PasswordHash((Argon2Hasher(), BcryptHasher()))    # verify old bcrypt, write argon2
valid, new_hash = password_hash.verify_and_update(password, stored_hash)
if valid and new_hash:
    user.password_hash = new_hash
```

Hashes migrate on each user's next successful login; no bulk rehash (you do not have the passwords).

### Tests (FA-U04, FA-T01, FA-T02)

| Old                                                 | New                                                                                |
| --------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `client = TestClient(app)` at module level          | fixture: `with TestClient(app) as c: yield c`, or async client + `LifespanManager` |
| `AsyncClient(app=app, base_url=...)`                | `AsyncClient(transport=ASGITransport(app=app), base_url=...)`                      |
| `app.dependency_overrides[...] = ...` never cleared | clear in teardown, or app factory per test                                         |
| `httpx` for `TestClient`                            | `httpx2` (Starlette ≥ 1.2)                                                         |

### SQLAlchemy 1.x → 2.0 (FA-U07, FA-A05)

| 1.x                                         | 2.0                                                      |
| ------------------------------------------- | -------------------------------------------------------- |
| `Base = declarative_base()`                 | `class Base(DeclarativeBase): ...`                       |
| `id = Column(Integer, primary_key=True)`    | `id: Mapped[int] = mapped_column(primary_key=True)`      |
| `sessionmaker(engine, class_=AsyncSession)` | `async_sessionmaker(engine, expire_on_commit=False)`     |
| `session.query(User).filter(...).all()`     | `(await session.scalars(select(User).where(...))).all()` |
| `session.query(User).get(id)`               | `await session.get(User, id)`                            |
| implicit lazy loading                       | `selectinload`/`joinedload`; `lazy="raise"`              |

### Deployment

| Old                                                  | New                                                                                           |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `gunicorn -k uvicorn.workers.UvicornWorker` (FA-U06) | `-k uvicorn_worker.UvicornWorker`, or `fastapi run --workers N`, or one process per container |
| `tiangolo/uvicorn-gunicorn-fastapi` base image       | official `python:3.x-slim` + uv (that image is deprecated by its author)                      |
| `--forwarded-allow-ips "*"` everywhere (FA-O03)      | the proxy's CIDR range                                                                        |

## 3. Procedure

1. **Freeze a baseline.** Lock current versions, get the suite green, export the OpenAPI document and
   commit it. Add the audit harness to CI in report-only mode.
2. **Python first**: move to a supported interpreter (≥ 3.10; 3.12–3.13 recommended), fix
   `datetime.utcnow` and anything the new interpreter warns about.
3. **Pydantic v2** while still on a FastAPI that supports both (≥ 0.100, < 0.126): `bump-pydantic`,
   then fix by hand, then the tests. This is usually the biggest step.
4. **FastAPI in steps that cross one breaking change at a time**, with the full suite and an OpenAPI diff
   at each: → 0.121 (adopt `scope="function"` for transactional dependencies) → 0.122 (401 vs 403) →
   0.128 (no `pydantic.v1` left) → 0.132 (content type) → 0.137 (router internals, instrumentation
   libraries) → latest.
5. **Deprecations to zero**: `--only FA-U` must report nothing. Replace libraries (jose, passlib,
   uvicorn workers, httpx `app=`).
6. **Turn the harness into a gate** (`--fail-on warn`), with waivers recorded in the service spec.
7. **Roll out** behind the usual canary; watch 4xx rates per status (a jump in 401/422 after 0.122/0.132
   is a client compatibility issue, not an outage).

Each step is a pull request small enough to revert. An upgrade that changes the public contract (status
codes, error bodies, field names) is an API change: announce it (api-design-expert, deprecation policy).

## Review questions

1. What does `--only FA-U,FA-V` report today, and who owns each line?
2. Which clients send JSON without `Content-Type`, or depend on 403 for missing credentials?
3. Where do transactions commit relative to the response?
4. Does any code or library iterate `router.routes`?
5. Is the upgrade path one reviewable pull request per breaking change?
