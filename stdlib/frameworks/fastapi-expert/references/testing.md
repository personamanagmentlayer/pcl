# Testing — through ASGI, with the lifespan, one clean state per test (F14)

Read this when setting up a test suite, when tests pass alone and fail together, when async tests hang or
complain about event loops, or when deciding what to test at which layer. The working suite is
`assets/service-starter/tests/`. For the test-first loop itself, see tdd-workflow.

## 1. Layers

| Layer           | What it proves                                                  | Speed    | How                                                      |
| --------------- | --------------------------------------------------------------- | -------- | -------------------------------------------------------- |
| Units           | rules in services, pure helpers, settings validation            | ms       | plain pytest, no app                                     |
| API             | routing, validation, auth, error contract, headers, persistence | 10–50 ms | app factory + ASGI transport + lifespan + real database  |
| Contract        | the generated OpenAPI says what the API does                    | ms       | assertions on `app.openapi()`; diff against the baseline |
| Property / fuzz | the API survives inputs nobody thought of                       | seconds  | schemathesis against the OpenAPI                         |
| Load            | no loop stalls, no pool exhaustion at 2× peak                   | minutes  | k6 / Locust against a deployed build                     |

Most confidence per minute comes from API tests that go through the whole stack with a real database.

## 2. The client: async, in-process, lifespan running

```python
from asgi_lifespan import LifespanManager

try:                      # Starlette's TestClient prefers httpx2 (Pydantic's maintained fork, same API)
    import httpx2 as httpx
except ModuleNotFoundError:
    import httpx

@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"

@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    return Settings(_env_file=None, environment="test",
                    database_url=f"sqlite+aiosqlite:///{tmp_path / 'test.db'}", db_create_schema=True,
                    jwt_issuer=ISSUER, jwt_audience=AUDIENCE, jwt_algorithms=["HS256"], jwt_secret=SECRET)

@pytest.fixture
async def client(settings: Settings) -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(settings)
    async with LifespanManager(app) as manager:
        transport = httpx.ASGITransport(app=manager.app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as c:
            yield c
```

Why each piece:

- **A fresh app per test** from the factory, with test settings — no global state, no overrides to leak.
- **`LifespanManager`**: `ASGITransport` does not run the lifespan, so without it there is no engine, no
  lifespan state, and `request.state.sessionmaker` fails. `manager.app` passes the lifespan state to
  requests.
- **`ASGITransport(app=...)`**, not `AsyncClient(app=...)` — the `app=` shortcut was removed in httpx 0.28
  (FA-U04).
- **Async tests with the AnyIO pytest plugin** (`pytest.mark.anyio`, bundled with AnyIO): the test, the
  app and the database driver share one event loop. Mixing pytest-asyncio and anyio markers in one suite
  invites "event loop is closed" and "attached to a different loop" errors — pick one.
- `TestClient` (sync) is fine for tests that only speak HTTP: use it **as a context manager**
  (`with TestClient(app) as c:`) so the lifespan runs, and never at module level (FA-T01). It runs the app
  in its own thread and loop, so do not share async resources (engines, clients) between the test body and
  the app.

## 3. The database per test

| Strategy                                                            | Isolation | Cost   | Use                                            |
| ------------------------------------------------------------------- | --------- | ------ | ---------------------------------------------- |
| Fresh SQLite file per test (`tmp_path`) + `create_all`              | total     | low    | request plumbing, most API tests (the starter) |
| PostgreSQL container per session + transaction rolled back per test | total     | medium | anything depending on PostgreSQL semantics     |
| PostgreSQL + truncate between tests                                 | total     | medium | code that commits and opens its own sessions   |
| Shared database, no cleanup                                         | none      | —      | never                                          |

Transaction-per-test with code that commits: bind the session to an outer connection and let SQLAlchemy
turn the code's commits into savepoints:

```python
@pytest.fixture
async def db_session(engine: AsyncEngine) -> AsyncIterator[AsyncSession]:
    async with engine.connect() as conn:
        outer = await conn.begin()
        session = AsyncSession(bind=conn, expire_on_commit=False,
                               join_transaction_mode="create_savepoint")
        try:
            yield session
        finally:
            await session.close()
            await outer.rollback()
```

Then provide that session to the app through `app.dependency_overrides[get_session]` (cleared at teardown,
FA-T02) — the one place an override is the right tool.

## 4. Authentication in tests

Mint **real tokens** with a test key and let the real verifier check them:

```python
@pytest.fixture
def make_token() -> Callable[..., str]:
    def make(sub: str = "user-1", **overrides: Any) -> str:
        now = datetime.now(timezone.utc)
        claims = {"sub": sub, "iss": ISSUER, "aud": AUDIENCE, "iat": now,
                  "exp": now + timedelta(minutes=5), **overrides}
        return jwt.encode(claims, SECRET, algorithm="HS256")
    return make
```

Overriding `current_principal` to return a fixed user skips exactly the code most likely to be wrong.
Parametrize the negative cases — wrong audience, wrong issuer, expired, unsigned, algorithm not allowed —
each must be a 401 problem with `WWW-Authenticate`.

For an asymmetric production setup, generate an RSA key pair in a session fixture, serve its JWKS from a
local `httpx.MockTransport` or a tiny ASGI app, and point `APP_JWT_JWKS_URL` at it.

## 5. What every API suite should contain

- Each operation's happy path, asserting **status, headers (`Location`, `ETag`, `Content-Type`) and the
  exact set of response fields** (a new field appearing is a contract change, and a leaked column is F2).
- **Every error in the catalogue**, asserting the problem media type and `code`: 401, 404 across tenants,
  409, 412, 422 (with `errors[]` and no echoed input), 428, 500.
- **The unexpected-error path** with `ASGITransport(app=..., raise_app_exceptions=False)` — otherwise the
  test client re-raises the exception instead of returning the 500 your users see. Assert that the body
  does not contain the exception text.
- **Limits**: `limit=max+1` is rejected; oversized bodies are rejected.
- **Pagination**: pages do not overlap or skip under inserts; a garbage cursor is a 400.
- **Concurrency**: stale `If-Match` → 412, missing → 428.
- **Probes**: `/livez` without dependencies, `/readyz` fails when the database is unreachable.

## 6. The contract test

```python
def test_openapi_describes_the_contract_we_send(settings: Settings) -> None:
    doc = create_app(settings).openapi()
    ops = [(p, m, op) for p, item in doc["paths"].items() for m, op in item.items()]
    assert len({op["operationId"] for *_, op in ops}) == len(ops)
    for path, method, op in ops:
        for code, resp in op["responses"].items():
            if code[0] in "45":
                assert list(resp.get("content", {})) == ["application/problem+json"], (method, path, code)
        if path.startswith("/v1/"):
            assert op.get("security") and "401" in op["responses"], (method, path)
```

Run the audit harness on the exported document too (`audit_fastapi.py --openapi openapi.json`), and diff
it against the published baseline so breaking changes are reviewed, not discovered by clients.

**Property-based**: `schemathesis run openapi.json --url http://localhost:8000` (or its pytest
integration against the ASGI app) generates requests from the schema and flags 500s, schema violations and
undocumented status codes — cheap and brutally effective on validation and error handling.

## 7. Streams, WebSockets, background tasks

- **JSON Lines / SSE**: `async with client.stream("GET", "/events") as r:` then iterate
  `r.aiter_lines()`; assert the media type (`application/jsonl`, `text/event-stream`) and parse each
  line or event.
- **WebSockets**: `TestClient(app).websocket_connect("/ws?ticket=...")` (sync client); test the refused
  handshake too.
- **Background tasks** run after the response inside the same ASGI call, so they have completed when the
  in-process client returns: assert their effect directly. Queue-based jobs: assert the enqueued message
  (or the outbox row), and test the worker separately.

## 8. Hygiene

- **No network** in tests: external services behind dependencies or clients you can replace; fail the run
  on real outbound connections if you can (a socket-blocking plugin).
- **Freeze time** where logic depends on it (`time-machine`), and use aware datetimes throughout.
- **Warnings as errors** for your own packages (`filterwarnings = ["error::DeprecationWarning:app.*"]`)
  so deprecations surface in CI rather than in the next upgrade.
- **Assert query counts** on list endpoints to catch N+1 regressions.
- Tests that pass alone and fail together share state: a module-level client (FA-T01), a leaked override
  (FA-T02), an import-time engine (FA-R01), or a database not reset between tests.

## Troubleshooting

| Symptom                                                                      | Cause                                                                    | Fix                                          |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------ | -------------------------------------------- |
| `AttributeError: 'State' object has no attribute 'sessionmaker'`             | lifespan did not run                                                     | `LifespanManager` / `with TestClient(app)`   |
| `RuntimeError: ... attached to a different loop`                             | engine or client created at import time, or pytest-asyncio + anyio mixed | create resources per app; one async plugin   |
| `TypeError: AsyncClient.__init__() got an unexpected keyword argument 'app'` | httpx ≥ 0.28                                                             | `transport=ASGITransport(app=app)`           |
| Test hangs at teardown                                                       | background loop not cancelled in the lifespan                            | cancel the task group before `yield` returns |
| The 500 test raises instead of returning 500                                 | transport re-raises app exceptions                                       | `raise_app_exceptions=False`                 |
| `StarletteDeprecationWarning` about httpx                                    | Starlette ≥ 1.2 prefers httpx2 for `TestClient`                          | add `httpx2` to the dev dependencies         |
| Tests green, production 401s                                                 | tests override authentication                                            | mint real tokens; test the verifier          |

## Review questions

1. Does every test get a fresh app, a running lifespan and a clean database?
2. Is every error in the catalogue exercised, including the 500 path?
3. Does any test override authentication instead of presenting a token?
4. Would a new field leaking into a response make a test fail?
5. Is the OpenAPI document asserted, audited and diffed?
