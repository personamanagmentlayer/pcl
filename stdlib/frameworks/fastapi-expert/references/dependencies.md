# Dependencies — the seams of the application (F6)

Read this when designing `Depends` graphs, sessions, authentication, per-request context, or when a
dependency runs at the wrong time, runs twice, or cannot be replaced in tests.

## 1. Declare with `Annotated`, alias once

```python
SessionDep = Annotated[AsyncSession, Depends(get_session, scope="function")]
PrincipalDep = Annotated[Principal, Depends(current_principal)]

@router.get("/{project_id}")
async def get_project(project_id: ProjectId, principal: PrincipalDep, session: SessionDep) -> ProjectRead:
    ...
```

`Annotated` (FastAPI ≥ 0.95) is the recommended form (FA-U08 flags the default-value style
`session: AsyncSession = Depends(get_session)`):

- the alias is **defined once** and reused, so a change of scope or implementation is one edit;
- type checkers see the real type (`AsyncSession`), not `Depends`;
- the function stays callable outside FastAPI (a default of `Depends(...)` is a lie to every other caller);
- no `...` (Ellipsis) defaults are needed for required parameters.

## 2. Resolution rules you must know

- **Per-request cache.** Within one request, a dependency used several times in the graph runs **once**
  and its value is shared. `Depends(dep, use_cache=False)` opts out — rarely correct.
- **`def` dependencies run in the threadpool**, exactly like `def` path operations. A trivial dependency
  that does no I/O costs a thread hop per request: declare it `async def` even if it awaits nothing.
  A dependency that blocks (sync driver, `PyJWKClient` refresh) must be `def` or wrap the call in
  `run_in_threadpool` (see `async-concurrency.md`).
- **Order.** Sub-dependencies resolve before the dependency; siblings resolve in declaration order.
  Do not rely on side-effect ordering between siblings.
- **Router- and app-level dependencies** (`APIRouter(dependencies=[...])`) run for every route but their
  return values are discarded — use them for checks (authentication, feature flags, rate limits), not for
  values the handler needs.
- **Security dependencies** (`HTTPBearer`, `OAuth2PasswordBearer`, `APIKeyHeader`, …) also document the
  security scheme in OpenAPI. Since FastAPI 0.122 they answer **401 with `WWW-Authenticate`** (not 403)
  when credentials are missing; with `auto_error=False` they return `None` and you decide.

## 3. Dependencies with `yield`: lifetime and scope

A `yield` dependency is setup, the value, then teardown:

```python
async def get_session(request: Request) -> AsyncIterator[AsyncSession]:
    sessions: async_sessionmaker[AsyncSession] = request.state.sessionmaker
    async with sessions() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise          # never swallow: FA-E05
```

**When does the teardown run?** It has changed across versions — know which you run:

| FastAPI       | Teardown of a `yield` dependency                                                                                                                     |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| < 0.106       | after the response is sent                                                                                                                           |
| 0.106 – 0.117 | before the response is sent                                                                                                                          |
| ≥ 0.118       | after the response is sent (default) — needed for `StreamingResponse`                                                                                |
| ≥ 0.121       | `Depends(dep, scope="function")`: right after the path operation returns, **before** the response is sent; `scope="request"` (default) keeps "after" |

This matters for **transactions**. With the default `scope="request"`, a commit placed after `yield`
runs _after the client already received 201_: if it fails, the client was told a lie. Use
`scope="function"` for the session dependency (the starter does), so a failed commit becomes an error
response. The price: the session is closed when the handler returns, so map ORM objects to wire models
inside the handler, and do not return lazy ORM objects for FastAPI to serialize later.

Keep `scope="request"` when the value must outlive the handler — a resource consumed by a
`StreamingResponse` generator or used by a background task.

**Scope rule for sub-dependencies**: a `scope="request"` dependency may only depend on `scope="request"`
dependencies; a `scope="function"` dependency may depend on both. The simplest way to stay inside the
rule is to inject `SessionDep` directly into path operations and pass the session to services as an
argument, rather than wrapping it in further dependencies.

**Exceptions in `yield` dependencies**:

- An exception raised by the handler is thrown into the dependency at `yield`. If you `except` it, you
  **must re-raise** (or raise a mapped exception). Swallowing it produces a 500 with nothing in the logs
  (FA-E05).
- Raising `HTTPException` (or a domain error) _before_ `yield` aborts the request normally.
- After the response is sent (`scope="request"` teardown), nothing you raise can change the response —
  it can only be logged.

## 4. Where values come from

| Value                              | Source                            | Pattern                                               |
| ---------------------------------- | --------------------------------- | ----------------------------------------------------- |
| Settings                           | factory argument / lifespan state | `request.state.settings` or a closure in `create_app` |
| Engine, sessionmaker, HTTP clients | lifespan state                    | `request.state.<name>` inside a dependency            |
| Session                            | `yield` dependency                | `SessionDep`                                          |
| Current principal                  | security dependency               | `PrincipalDep`                                        |
| Request id                         | middleware → `scope["state"]`     | `request.state.request_id`                            |

Never read module globals for anything a test would want to replace. A global `settings = Settings()`
imported everywhere is the classic trap: tests must patch it before import, and forget.

## 5. Parameterized dependencies

A callable instance or a factory returning a dependency:

```python
def require_scope(scope: str) -> Callable[[Principal], Awaitable[Principal]]:
    async def check(principal: PrincipalDep) -> Principal:
        if not principal.has_scope(scope):
            raise Forbidden(f"missing scope {scope}")
        return principal
    return check

router = APIRouter(prefix="/v1/admin", dependencies=[Depends(require_scope("admin"))])
```

FastAPI's `Security(dep, scopes=[...])` with `SecurityScopes` does the same and documents the OAuth2
scopes in OpenAPI; use it when you publish OAuth2 scopes, a plain factory otherwise.

Class dependencies (`Depends(Paginator)`) instantiate the class per request from its `__init__`
parameters — convenient for grouping query parameters; since 0.115 a Pydantic parameter model
(`Annotated[Filters, Query()]`) is usually clearer.

## 6. Replacing dependencies in tests

Two approaches, in order of preference:

1. **Build the app with test configuration** (factory + `Settings(...)`, real SQLite/PostgreSQL, real
   tokens signed with a test key). Nothing to override, nothing to leak — the starter works this way.
2. **`app.dependency_overrides[dep] = fake`** for collaborators you cannot run (a payment provider, an
   external IdP). The key is the original function object; the override has the same signature (or none).
   Clear it in teardown (FA-T02):

```python
@pytest.fixture
def app_with_fake_payments(settings: Settings) -> Iterator[FastAPI]:
    app = create_app(settings)
    app.dependency_overrides[get_payment_client] = lambda: FakePayments()
    yield app
    app.dependency_overrides.clear()
```

Overriding `current_principal` to return a fixed user is tempting and hides authentication bugs; mint real
tokens with a test key instead, and override only to reach states a token cannot express.

## 7. WebSockets

Dependencies work on WebSocket endpoints, but security classes read HTTP headers — browsers cannot set
`Authorization` on a WebSocket handshake. Authenticate with a short-lived ticket in the query string or a
cookie, validate it in a dependency, and refuse with policy-violation code 1008 on failure:

```python
async def ws_principal(ticket: Annotated[str, Query()]) -> Principal:
    principal = await redeem_ticket(ticket)          # single-use, 30-second ticket
    if principal is None:
        raise WebSocketException(code=status.WS_1008_POLICY_VIOLATION)
    return principal
```

Tickets in URLs land in access logs: make them single-use and short-lived, and keep them out of your
own log lines.

## Review questions

1. Does any commit run after the response has been sent?
2. Does any `yield` dependency catch an exception without re-raising?
3. Which dependencies are `def` and do they actually block? Which are `async def` and secretly block?
4. Could a test replace every external collaborator without patching a module global?
5. Are overrides cleared after each test?
6. Do router-level dependencies carry the checks a new route must not forget?
