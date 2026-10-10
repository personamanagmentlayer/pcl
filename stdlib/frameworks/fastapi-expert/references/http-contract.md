# HTTP contract in FastAPI — errors, statuses, headers, pagination, idempotency, OpenAPI (F1, F7, F11)

Read this when implementing the contract an API design specifies. _What_ the contract should be
(resource model, status semantics, compatibility policy) is api-design-expert's job; this file is _how_
FastAPI expresses it faithfully — including in the OpenAPI document it generates.

## 1. One error format: RFC 9457 problem details (F7)

Every error — domain, routing (404/405), validation (422), security (401), unexpected (500) — leaves as
`application/problem+json`:

```json
{
  "type": "https://problems.example.com/version_mismatch",
  "title": "The resource changed since you read it",
  "status": 412,
  "detail": "current version is 4; re-read before updating",
  "code": "version_mismatch",
  "trace_id": "8f14e45fceea167a5a36dedd4bea2543"
}
```

Architecture (the starter's `app/errors.py` + `app/problems.py`):

1. **Domain errors are framework-free** — a class per condition with a stable `code` and a `kind`
   (not_found, conflict, precondition_failed…). Services raise them (FA-E01 flags `HTTPException` in
   services).
2. **One module maps kinds to statuses** and renders problems. Adding an error is one subclass.
3. **Four handlers** cover everything:

```python
EXCEPTION_HANDLERS = {
    DomainError: handle_domain_error,              # your errors -> status by kind
    StarletteHTTPException: handle_http_exception, # 404/405 from routing, FastAPI internals, security classes
    RequestValidationError: handle_validation_error,  # 422 with errors[] (loc, msg, type)
    Exception: handle_unexpected,                  # 500, logged with traceback, trace_id in body
}
app = FastAPI(exception_handlers=EXCEPTION_HANDLERS)   # plus the factory's other options
```

Register the handler on `starlette.exceptions.HTTPException`, not `fastapi.HTTPException`: routing 404s
are raised as the Starlette class. FastAPI installs its defaults with `setdefault`, so yours win.

What an error body may contain: a stable `code`, a human `title` and `detail`, the `trace_id`, and for 422
the location and type of each issue. What it must never contain (FA-E03): exception text (`str(exc)`),
SQL, stack traces, hostnames, the rejected input values (Pydantic's `input`/`ctx`).

**The 500 path.** The `Exception` handler runs in Starlette's `ServerErrorMiddleware`, outside every user
middleware — so add the request id to the body and headers yourself, and do not expect CORS headers.
Starlette re-raises after sending the response, so the server logs the traceback too. Never raise
`HTTPException(500)` yourself (FA-E02): let unexpected failures reach this handler.

**Swallowed exceptions.** `except Exception: pass` (FA-E04) and `yield` dependencies that catch without
re-raising (FA-E05) turn failures into wrong answers or silent 500s.

## 2. Documenting errors in OpenAPI

Clients can only handle what the schema declares (FA-X04):

```python
def problem_responses(*statuses: int) -> dict[int | str, dict[str, Any]]:
    return {s: {"model": Problem, "description": HTTPStatus(s).phrase} for s in statuses}

router = APIRouter(prefix="/v1/projects", responses=problem_responses(401, 422))

@router.patch("/{project_id}", responses=problem_responses(404, 409, 412, 428))
async def update_project(project_id: ProjectId, payload: ProjectUpdate) -> ProjectRead: ...
```

- Declaring `422` yourself stops FastAPI from documenting its default `HTTPValidationError` shape, which
  your handler no longer sends.
- FastAPI documents additional responses under the route's media type (`application/json`). Rewrite
  4xx/5xx content to `application/problem+json` once, in a wrapped `app.openapi` (the starter's
  `install_problem_openapi`), so the document matches the wire.
- Router-level `responses=` applies to every route in the router — put 401 and 422 there.

## 3. Status codes and headers the handler must set

```python
@router.post("", status_code=status.HTTP_201_CREATED, responses=problem_responses(409))
async def create_project(payload: ProjectCreate, principal: PrincipalDep, session: SessionDep,
                         request: Request, response: Response) -> ProjectRead:
    project = await service.create_project(session, owner_id=principal.subject, name=payload.name,
                                           description=payload.description)
    response.headers["Location"] = str(request.url_for("get_project", project_id=project.id))
    response.headers["ETag"] = f'"{project.version}"'
    return ProjectRead.model_validate(project)
```

| Operation                         | Status                            | Headers / body                                             |
| --------------------------------- | --------------------------------- | ---------------------------------------------------------- |
| Create                            | `201`                             | `Location` of the new resource, `ETag`, the representation |
| Read                              | `200`                             | `ETag`, `Cache-Control` decision                           |
| Update (PATCH/PUT)                | `200` with body (or `204`)        | new `ETag`                                                 |
| Delete                            | `204`                             | no body — declare `status_code=204` and return `None`      |
| Accepted long-running work        | `202`                             | `Location` of an operation resource to poll                |
| Validation                        | `422`                             | problem with `errors[]`                                    |
| Missing / invalid credentials     | `401`                             | `WWW-Authenticate: Bearer`                                 |
| Not yours                         | `404` (not `403`) for tenant data | no existence oracle                                        |
| Constraint conflict               | `409`                             | problem with a stable `code`                               |
| Stale `If-Match`                  | `412`                             | problem                                                    |
| Missing `If-Match` where required | `428`                             | problem                                                    |
| Rate limited                      | `429`                             | `Retry-After`                                              |
| Dependency unavailable            | `503`                             | `Retry-After` when known                                   |

- Inject `response: Response` to set headers on the default response while still returning a model.
- `request.url_for(...)` builds absolute URLs that honour `root_path` and the forwarded scheme/host —
  which is why proxy headers must be configured correctly (see `deployment-ops.md`).
- Returning a `Response` subclass bypasses the response model: validation, filtering and documentation
  are yours to maintain. Do it for files, streams and redirects, not for JSON.

## 4. Conditional requests and optimistic concurrency (I10)

```python
IfMatch = Annotated[str | None, Header(description='ETag from your last read, e.g. "3"')]

def required_version(if_match: str | None) -> int:
    if if_match is None:
        raise VersionRequired('send If-Match: "<version>" from your last read')     # 428
    tag = if_match.strip().removeprefix("W/").strip('"')
    if not tag.isdigit():
        raise VersionMismatch("If-Match does not carry a version this API issued")  # 412
    return int(tag)
```

- Emit **strong** ETags (`"3"`). RFC 9110 requires strong comparison for `If-Match`; accept the weak form
  too, because proxies weaken ETags when they compress and clients echo what they received.
- The version lives in the database row (`version_id_col`), so two replicas agree and a concurrent
  UPDATE fails with `StaleDataError` → 412 even between the check and the write.
- `If-None-Match` on GET → `304 Not Modified` saves bandwidth for polling clients; compare before
  serializing.
- Header parameters: FastAPI converts `if_match` to the `if-match` header automatically.

## 5. Idempotent POST (I3)

Retried POSTs (timeouts, mobile networks) must not create twice. Accept an `Idempotency-Key` header and
store the outcome:

```python
IdempotencyKey = Annotated[str | None, Header(max_length=64, pattern=r"^[A-Za-z0-9_-]{8,64}$")]

@router.post("/payments", status_code=201, responses=problem_responses(409, 422))
async def create_payment(payload: PaymentCreate, principal: PrincipalDep, session: SessionDep,
                         response: Response, idempotency_key: IdempotencyKey = None) -> PaymentRead:
    if idempotency_key:
        previous = await idempotency.find(session, principal.subject, idempotency_key)
        if previous is not None:
            if previous.request_hash != payload_hash(payload):
                raise Conflict("idempotency key reused with a different request")
            response.status_code = previous.status_code
            return PaymentRead.model_validate_json(previous.body)
    payment = await service.create_payment(session, principal.subject, payload)
    body = PaymentRead.model_validate(payment)
    if idempotency_key:
        await idempotency.store(session, principal.subject, idempotency_key, payload_hash(payload),
                                201, body.model_dump_json())     # same transaction as the payment
    return body
```

The key table has a unique constraint on `(principal, key)`: two concurrent first attempts cannot both
insert; the loser gets a 409 or waits and replays. Retain keys for a stated window (24 h is common) and
document it.

## 6. Pagination (F11)

Keyset pagination with a bounded page size and an opaque cursor — the starter's `app/pagination.py`:

```python
Limit = Annotated[int, Query(ge=1, le=100, description="Page size")]
Cursor = Annotated[str | None, Query(max_length=64, description="Opaque cursor from `next_cursor`")]

@router.get("")
async def list_projects(principal: PrincipalDep, session: SessionDep, limit: Limit = 20,
                        cursor: Cursor = None) -> Page[ProjectRead]:
    rows, next_position = await service.list_projects(session, owner_id=principal.subject,
                                                      after=decode_cursor(cursor), limit=limit)
    return Page[ProjectRead](items=[ProjectRead.model_validate(r) for r in rows],
                             next_cursor=encode_cursor(next_position) if next_position is not None else None)
```

- The maximum must be enforced and appear in the schema (`maximum: 100`) — FA-C04/FA-X09.
- Return an envelope (`items`, `next_cursor`), never a bare list you cannot extend (FA-C03/FA-X08).
- Version the cursor format so a change never silently mis-pages old cursors; reject unknown versions
  with a 400 problem.
- Stable total order: order by a unique key (or a unique tuple).

## 7. Caching decisions (I9)

Set `Cache-Control` explicitly on every GET that could be cached: `no-store` for personal data,
`private, max-age=N` for per-user data that may be cached by the browser, `public, max-age=N` plus
`ETag` for shared resources. Personalised responses behind a shared cache also need `Vary: Authorization`
(or `Cache-Control: private`).

## 8. Long-running operations (I14)

Return `202 Accepted` with `Location: /v1/operations/{id}` and a body describing the operation; the
client polls (or subscribes via SSE). The work runs in a queue worker, not in `BackgroundTasks`, when
losing it matters (see `async-concurrency.md` §6).

## 9. OpenAPI hygiene

- **Operation ids**: `generate_unique_id_function=lambda route: route.name` — unique, stable,
  readable in generated clients (FA-X01).
- **Tags** per router; `summary` from the handler name, `description` from its docstring — write both
  for humans.
- **Examples** with `examples=[...]` on fields (`example=` is v1-era: FA-U01) or `openapi_examples=` on
  `Body()`/`Query()` for named examples.
- **Separate input and output schemas** is the default (`separate_input_output_schemas=True`): a field
  with a default is optional on input and required on output. Keep it.
- **Commit the generated document** (`python -c "import json; from app.main import create_app; ..."` or
  `audit_fastapi.py --app app.asgi:app --export-openapi openapi.json`) and diff it against the published
  baseline in CI (oasdiff or api-design-expert's breaking-change check) — F1, I16.
- **Deprecation**: `@router.get(..., deprecated=True)` marks the operation in the schema; also send
  `Deprecation` and `Sunset` headers with a documented date (api-design-expert, I8).
- `openapi_url=None` disables the schema endpoint but `app.openapi()` still works for tests and exports.

## Review questions

1. Is there any path — 404, 405, 401 from a security class, 422, 500 — that does not answer
   `application/problem+json`?
2. Does the OpenAPI document declare every error status the operation can return, with the problem schema?
3. Does any error body contain exception text, SQL, input values or a traceback?
4. Can a retried POST create a second resource?
5. Can two clients overwrite each other's update without either noticing?
6. Is every list bounded, enveloped and stably ordered?
7. Is the generated OpenAPI committed and diffed in CI?
