# Async and concurrency — what runs where (F3)

Read this before writing any `async def`, when latency spikes under load, when a background job goes
missing, or when adding streaming (SSE, JSON Lines, WebSockets).

## 1. The execution model in one table

| Code                                           | Runs on                                                                              | A blocking call there…                                    |
| ---------------------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------- |
| `async def` path operation / dependency        | the event loop (one per worker process)                                              | **stalls every request in the process**                   |
| `def` path operation / dependency              | AnyIO threadpool (default **40** tokens, shared)                                     | occupies one thread; when all 40 are busy, requests queue |
| `def` generator for SSE / JSON Lines (≥ 0.134) | iterated in the threadpool                                                           | same as `def`                                             |
| `BackgroundTasks`                              | same process, after the response is sent (async on the loop, sync in the threadpool) | same rules; lost if the process dies                      |
| Lifespan                                       | once per worker process, before serving                                              | delays readiness                                          |
| Module import                                  | before the event loop exists                                                         | must do no I/O at all                                     |

The 40 threadpool tokens are shared by **every** sync endpoint, sync dependency, `run_in_threadpool`
call, `UploadFile` operation and sync streaming generator in the process. Raise the limit in the lifespan
if you have measured that you need it:

```python
@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[State]:
    anyio.to_thread.current_default_thread_limiter().total_tokens = 100
    yield {...}
```

## 2. The decision rule

1. **Everything awaited is async-native end to end** (asyncpg/psycopg async, `httpx.AsyncClient`,
   `redis.asyncio`, `aiofiles`/`anyio.Path`) → `async def`.
2. **Any call blocks** (sync ORM session, `requests`, `boto3`, a sync SDK, heavy file I/O) → `def`, and
   let FastAPI run it in the threadpool. A `def` endpoint doing blocking I/O is _correct_; an
   `async def` endpoint doing it is the most expensive bug in FastAPI.
3. **Mixed**: stay `async def` and push only the blocking call off the loop:

```python
from fastapi.concurrency import run_in_threadpool

@router.post("/reports")
async def create_report(payload: ReportIn, session: SessionDep) -> ReportRead:
    report = await service.create_report(session, payload.model_dump())
    await run_in_threadpool(legacy_pdf.render, report.id)        # sync library, off the loop
    return ReportRead.model_validate(report)
```

4. **CPU-bound** (image processing, big JSON transforms, ML inference, password hashing at volume) →
   neither the loop nor the threadpool (the GIL serializes Python bytecode): a process pool for short
   work, a worker queue for long work.

```python
executor = ProcessPoolExecutor(max_workers=2)     # create in the lifespan, shut down on exit

async def thumbnail(data: bytes) -> bytes:
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(executor, make_thumbnail, data)
```

## 3. Blocking calls and their async replacements

| Blocking (FA-A01 / FA-A02 / FA-A05)                      | Async replacement                                                              |
| -------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `time.sleep(s)`                                          | `await anyio.sleep(s)`                                                         |
| `requests.*`, `urllib.request.urlopen`, `httpx.get`      | shared `httpx.AsyncClient` from the lifespan                                   |
| `psycopg2`, sync SQLAlchemy `Session`, `session.query()` | `asyncpg`/psycopg async + `AsyncSession`, `await session.execute(select(...))` |
| `redis.Redis`                                            | `redis.asyncio.Redis`                                                          |
| `pymongo.MongoClient`                                    | PyMongo's async client / motor                                                 |
| `boto3`                                                  | `aioboto3`, or `run_in_threadpool` around the call                             |
| `open()`, `Path.read_text()`, `shutil.*`                 | `await anyio.Path(p).read_text()`, `anyio.to_thread.run_sync`                  |
| `subprocess.run`                                         | `await anyio.run_process([...])`                                               |
| `smtplib`                                                | `aiosmtplib`, or hand off to a worker                                          |
| `asyncio.run()` inside a handler (FA-A03)                | `await` the coroutine                                                          |

Ruff's `ASYNC` rules catch many of these at lint time; the audit harness catches them per endpoint.

## 4. One client per process, not per request

```python
@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[State]:
    async with httpx.AsyncClient(
        timeout=httpx.Timeout(5.0, connect=2.0),
        limits=httpx.Limits(max_connections=100, max_keepalive_connections=20),
    ) as http:
        yield {"http": http}
```

Creating an `AsyncClient` per request throws away connection pooling and TLS sessions; creating it at
import time binds it to no loop and never closes it (FA-R01). Always set timeouts — the default of
waiting forever turns a slow dependency into exhausted workers.

## 5. Timeouts, cancellation, limits

- **Bound every outbound call**: client timeouts, plus `anyio.fail_after(seconds)` around multi-step
  operations (it raises `TimeoutError`).
- **Do not rely on a disconnect to stop work, nor on completion for side effects.** A client that goes
  away does not stop an ordinary handler (the response is simply discarded), while timeouts, shutdown
  and disconnects during streaming _do_ cancel — and code after an `await` then never runs. Put cleanup
  in `finally` / context managers and commit before responding (see `dependencies.md`).
- **Limit fan-out.** A handler that calls 200 downstream endpoints concurrently is a denial-of-service
  against your dependencies:

```python
limiter = anyio.CapacityLimiter(10)

async def fetch_all(http: httpx.AsyncClient, urls: list[str]) -> list[bytes]:
    results: list[bytes] = [b""] * len(urls)

    async def one(i: int, url: str) -> None:
        async with limiter:
            results[i] = (await http.get(url)).content

    async with anyio.create_task_group() as tg:
        for i, url in enumerate(urls):
            tg.start_soon(one, i, url)
    return results
```

- **Structured concurrency, not fire-and-forget.** `asyncio.create_task(...)` without keeping and
  awaiting the task (FA-A04) loses exceptions, may be garbage-collected mid-flight, and is killed silently
  on shutdown. Use a task group scoped to the request, or one started in the lifespan for app-long work.
- **Process-level backpressure**: uvicorn `--limit-concurrency N` answers 503 beyond N concurrent
  connections instead of letting latency grow without bound.

## 6. Background work: pick by what losing it costs

| Mechanism                                                         | Durability                                      | Use for                                                       |
| ----------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------- |
| `BackgroundTasks`                                                 | none — dies with the process, a deploy, an OOM  | best-effort, idempotent, cheap: cache warm-up, a metrics ping |
| Task group in the lifespan                                        | none                                            | periodic refreshes owned by the app                           |
| Queue (Celery, Dramatiq, ARQ, Taskiq, a cloud queue)              | at-least-once with retries                      | emails, webhooks, reports, anything a user expects to happen  |
| Transactional outbox (row in the same transaction, relayed later) | exactly-once _effect_ with idempotent consumers | events that must match committed data                         |

```python
@router.post("/signups", status_code=201)
async def signup(payload: SignupIn, session: SessionDep, tasks: BackgroundTasks) -> UserRead:
    user = await service.register(session, payload.email)
    tasks.add_task(analytics.track, "signup", user.id)   # losing it is acceptable
    await outbox.enqueue(session, "send_welcome_email", {"user_id": user.id})  # committed with the user
    return UserRead.model_validate(user)
```

Background tasks run after the response, so they cannot use a session from a `scope="function"`
dependency (already closed) — open their own session from the sessionmaker in lifespan state.

## 7. Streaming

**JSON Lines (≥ 0.134)** — yield items from a path operation with a declared item type; FastAPI sends
`application/jsonl`, one object per line, serialized by Pydantic:

```python
StreamSessionDep = Annotated[AsyncSession, Depends(get_session)]   # default scope="request": the
                                                                    # generator runs after the handler returns
@router.get("/events/export")
async def export_events(session: StreamSessionDep) -> AsyncIterable[EventRead]:
    async for row in await session.stream_scalars(select(Event).order_by(Event.pk)):
        yield EventRead.model_validate(row)
```

**Server-Sent Events (≥ 0.135)** — `response_class=EventSourceResponse` from `fastapi.sse`; FastAPI sets
`Cache-Control: no-cache`, `X-Accel-Buffering: no` and sends a keep-alive comment every 15 s:

```python
from fastapi.sse import EventSourceResponse, ServerSentEvent

@router.get("/jobs/{job_id}/events", response_class=EventSourceResponse)
async def job_events(job_id: str, last_event_id: Annotated[int | None, Header()] = None
                     ) -> AsyncIterable[ServerSentEvent]:
    async for seq, update in jobs.updates(job_id, after=last_event_id):
        yield ServerSentEvent(data=update, event="progress", id=str(seq))
```

Use `Last-Event-ID` to resume after reconnects, cap stream duration, and remember each open stream holds
a connection and, if you are not careful, a database session: fetch in short transactions, never hold one
transaction for the life of the stream. A streaming endpoint that depends on a session needs the default
`scope="request"`, because the generator runs after the handler returns.

**Binary** — `StreamingResponse(async_iterator, media_type=...)` or a `response_class` with `yield`
(see the FastAPI "Stream Data" guide); `FileResponse` for files on disk (Range support is built in).

## 8. WebSockets

- One connection = one long-lived task holding memory; set a maximum message size and idle timeout.
- Authenticate during the handshake (see `dependencies.md` §7), re-check authorization per message that
  touches a new resource.
- Handle `WebSocketDisconnect` and clean up subscriptions in `finally`.
- Broadcasting across **several worker processes or replicas** needs a pub/sub backbone (Redis, NATS,
  Postgres `LISTEN/NOTIFY`); an in-memory set of connections only reaches clients of the same process.

## 9. Diagnosing a stalled loop

Symptoms: p99 latency jumps for _all_ endpoints at once, health checks time out under load, CPU is low.

1. Run the audit harness: `FA-A01`–`FA-A05` list blocking calls in async code.
2. Enable asyncio debug in a staging run (`PYTHONASYNCIODEBUG=1`): callbacks slower than 100 ms are
   logged with their location.
3. `py-spy dump --pid <worker>` during the stall shows the frame holding the loop.
4. Threadpool exhaustion looks similar but only affects `def` endpoints and dependencies: count
   concurrent sync work against the 40 tokens.

## Review questions

1. For each `async def`, is every call inside it non-blocking or explicitly offloaded?
2. Which `def` endpoints exist, and can 40 of them be busy at once?
3. Does any work that users would miss run in `BackgroundTasks`?
4. Is every outbound call bounded by a timeout, and every fan-out by a limiter?
5. Do streams hold a database transaction open for their whole duration?
6. Would broadcasting still work with four worker processes?
