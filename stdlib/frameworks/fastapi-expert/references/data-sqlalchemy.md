# Data — async SQLAlchemy 2, sessions, transactions, migrations (F4, F5, F12)

Read this when adding persistence, when you meet `MissingGreenlet`, `QueuePool limit reached`,
`DetachedInstanceError`, N+1 queries, or lost updates. The working version is `assets/service-starter/app/db.py`
and `app/projects/`. For PostgreSQL itself (indexes, locking, plans), see postgresql-expert.

**Versions.** SQLAlchemy 2.0 is the stable line; 2.1 is in release candidates (September 2026) and requires
Python ≥ 3.11 and the `sqlalchemy[asyncio]` extra, because greenlet is no longer installed by default.
Declare `sqlalchemy[asyncio]` now — it works on both.

## 1. Engine and session factory: one per process, from the lifespan

```python
def make_engine(settings: Settings) -> AsyncEngine:
    return create_async_engine(
        settings.database_url,            # postgresql+asyncpg://... or postgresql+psycopg://...
        pool_size=settings.db_pool_size,
        max_overflow=settings.db_max_overflow,
        pool_timeout=settings.db_pool_timeout_s,
        pool_pre_ping=True,               # survive DB restarts and idle-connection reaping
        pool_recycle=1800,                # below the server / proxy idle timeout
    )

def make_sessionmaker(engine: AsyncEngine) -> async_sessionmaker[AsyncSession]:
    return async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
```

- **Created in the lifespan, disposed on shutdown** (`await engine.dispose()`). An engine created at
  import time (FA-R01) binds connections to whichever event loop touches it first — the classic
  "Future attached to a different loop" in tests.
- **`expire_on_commit=False` is mandatory with `AsyncSession`** (FA-R02). With the default, every
  attribute access after `commit()` triggers a refresh — implicit I/O that raises `MissingGreenlet` in
  async code.
- `sessionmaker(class_=AsyncSession)` and `declarative_base()` are 1.x idioms (FA-U07); use
  `async_sessionmaker` and `class Base(DeclarativeBase)`.
- Never `echo=True` in code (FA-R03): it logs statements _with bound parameters_. Configure the
  `sqlalchemy.engine` logger per environment instead.

### Pool budget

```
connections needed = (pool_size + max_overflow) × worker processes × replicas (+ migrations, cron, admin)
                     must stay below the database's max_connections (minus superuser reserve)
```

Four replicas × two workers × (5 + 5) = 80 connections. Behind PgBouncer in transaction mode, follow
SQLAlchemy's asyncpg notes — `?prepared_statement_cache_size=0` on the URL and a unique
`prepared_statement_name_func` in `connect_args`, with `poolclass=NullPool` — or use psycopg, and let the
bouncer own the pool. `pool_timeout` should be short
(a few seconds): queuing behind an exhausted pool only converts a capacity problem into timeouts upstream.

## 2. Models

```python
class Base(DeclarativeBase):
    metadata = MetaData(naming_convention={
        "ix": "ix_%(column_0_label)s",
        "uq": "uq_%(table_name)s_%(column_0_name)s",
        "ck": "ck_%(table_name)s_%(constraint_name)s",
        "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
        "pk": "pk_%(table_name)s",
    })

class Project(Base):
    __tablename__ = "projects"
    __table_args__ = (UniqueConstraint("owner_id", "name"),)

    pk: Mapped[int] = mapped_column(BigInteger().with_variant(Integer(), "sqlite"), primary_key=True)
    id: Mapped[str] = mapped_column(String(36), unique=True, default=lambda: str(uuid.uuid4()))
    owner_id: Mapped[str] = mapped_column(String(255), index=True)
    name: Mapped[str] = mapped_column(String(120))
    price: Mapped[Decimal] = mapped_column(Numeric(18, 2))          # never Float for money (FA-P02)
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)

    __mapper_args__ = {"version_id_col": version}
```

- **Naming convention** gives constraints deterministic names, so Alembic can drop and alter them.
- **Internal `pk` + public `id`**: an integer key orders rows for keyset pagination and keeps joins cheap;
  the opaque public id is what URLs carry (non-enumerable). SQLite only autoincrements a column typed
  exactly `INTEGER`, hence the variant.
- **Aware UTC timestamps on every backend**: a `TypeDecorator` that rejects naive values on the way in
  and attaches UTC on the way out (SQLite drops offsets) — see `UTCDateTime` in the starter.
- **`version_id_col`** turns every UPDATE into `... WHERE version = :expected` and raises `StaleDataError`
  when another transaction got there first: optimistic concurrency without explicit locks. Expose the
  version as the `ETag` (see `http-contract.md`).

## 3. One session per request, one unit of work (F5)

```python
async def get_session(request: Request) -> AsyncIterator[AsyncSession]:
    sessions: async_sessionmaker[AsyncSession] = request.state.sessionmaker
    async with sessions() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise

SessionDep = Annotated[AsyncSession, Depends(get_session, scope="function")]
```

- `scope="function"` (FastAPI ≥ 0.121) commits **before the response is sent**; with the default scope
  the commit would run after the client already has its 201. See `dependencies.md` §3.
- **Map to wire models inside the handler.** The session closes when the handler returns.
- Never share an `AsyncSession` between concurrent tasks (it is not safe for concurrent use), across
  requests, or with background tasks — those open their own session from the sessionmaker.
- Services **flush** to surface constraint violations where they have meaning, and leave the commit to
  the unit of work:

```python
async def create_project(session: AsyncSession, *, owner_id: str, name: str) -> Project:
    project = Project(owner_id=owner_id, name=name)
    session.add(project)
    try:
        await session.flush()
    except IntegrityError as exc:
        raise Conflict("you already have a project with this name") from exc
    return project
```

Uniqueness is enforced by the database constraint, mapped to a 409 — a "check then insert" in Python
races under concurrency.

**Explicit transactions** for multi-step work that must be atomic independently of the request:

```python
async with session.begin_nested():      # SAVEPOINT: roll back this step only
    ...
async with sessions.begin() as session: # a separate unit of work (background job, script)
    ...
```

## 4. Async loading: no lazy loads (the `MissingGreenlet` family)

Under asyncio, accessing an unloaded relationship or an expired attribute needs I/O that cannot happen
implicitly. Load what the response needs in the query:

```python
stmt = (select(Project)
        .where(Project.owner_id == owner_id)
        .options(selectinload(Project.members), joinedload(Project.owner))
        .order_by(Project.pk)
        .limit(limit))
projects = (await session.scalars(stmt)).all()
```

- `selectinload` for collections (one extra `IN` query), `joinedload` for many-to-one.
- Declare relationships `lazy="raise"` so an accidental lazy load fails loudly in tests instead of
  becoming `MissingGreenlet` in production.
- `AsyncAttrs` mixin + `await project.awaitable_attrs.members` when you truly need on-demand loading.
- N+1 shows up as query count growing with page size: assert the query count in a test (event listener on
  `before_cursor_execute`) for list endpoints.
- `session.query()` does not exist on `AsyncSession` (FA-A05): use `select()` with `execute`/`scalars`.

## 5. Queries, scoped by tenant (F8)

The repository owns the tenancy rule, once:

```python
async def get_owned(session: AsyncSession, owner_id: str, project_id: str) -> Project | None:
    stmt = select(Project).where(Project.owner_id == owner_id, Project.id == project_id)
    return (await session.scalars(stmt)).one_or_none()
```

"Load by id, then check the owner in the handler" works until someone forgets the check in the next
endpoint. For multi-tenant data at scale, add PostgreSQL row-level security with the tenant set per
transaction (`SET LOCAL app.tenant_id = ...`) as a second line of defence.

## 6. Pagination

| Scheme                     | Query                                                        | Use                                                                          |
| -------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| Keyset (default)           | `WHERE pk > :after ORDER BY pk LIMIT :n+1`                   | stable under inserts, O(page) cost at any depth                              |
| Keyset on a business order | `WHERE (created_at, pk) > (:t, :pk) ORDER BY created_at, pk` | "newest first" feeds; needs a composite index                                |
| Offset                     | `OFFSET :k LIMIT :n`                                         | small admin tables only: rows shift under concurrent writes, deep pages scan |

Fetch `limit + 1` rows to know whether there is a next page without a `COUNT(*)`. Encode the position in
an opaque, versioned cursor (the starter's `app/pagination.py`). Total counts are expensive on large
tables — offer them only when needed, and cache or estimate.

## 7. Concurrency control

| Need                                    | Mechanism                                                                  |
| --------------------------------------- | -------------------------------------------------------------------------- |
| Client edits a resource it read earlier | `version_id_col` + `ETag`/`If-Match` → 412/428                             |
| Two server-side writers on one row      | `version_id_col` → `StaleDataError` → retry or 409                         |
| Read-modify-write of a counter          | `UPDATE ... SET n = n + 1` (atomic in SQL)                                 |
| Exclusive work on a row                 | `select(...).with_for_update(skip_locked=True)` (job claiming)             |
| Idempotent POST                         | idempotency-key table with a unique constraint (see `http-contract.md` §5) |

## 8. Migrations with Alembic

- `alembic init -t async migrations` generates an async `env.py`; point `target_metadata` at
  `Base.metadata` and read the URL from your settings, not from `alembic.ini`.
- **Autogenerate is a draft**, never the migration: review every operation, especially renames (seen as
  drop + add) and type changes.
- **Expand / contract** for zero downtime: add nullable column → deploy code that writes both → backfill in
  batches → deploy code that reads the new column → make it non-null / drop the old one. Never rename or
  drop in the same release that stops using a column.
- Run migrations as a **separate step** (job / init container) before the new version serves traffic —
  not in the lifespan of every replica, where they race.
- `db_create_schema`-style `create_all` is for tests and throwaway databases only; the starter's settings
  refuse it in production.

## 9. SQLModel

SQLModel combines Pydantic and SQLAlchemy models in one class — convenient for small CRUD services. The
invariant still holds: keep **separate** classes for the table (`table=True`) and for each wire shape
(`ProjectCreate`, `ProjectRead`), which SQLModel's own tutorial recommends. Returning the table model
from a path operation is FA-C02.

## 10. Testing the data layer

- One database per test run and a clean state per test: a fresh SQLite file per test (the starter), or a
  PostgreSQL container (testcontainers) with each test inside a transaction rolled back at teardown —
  bind the session with `join_transaction_mode="create_savepoint"` so the code under test can commit.
- Test against the database you run in production for anything involving locking, JSON operators,
  collations or constraint behaviour; SQLite is fine for request plumbing.

## Troubleshooting

| Symptom                                               | Cause                                                                                                | Fix                                                                              |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `MissingGreenlet: greenlet_spawn has not been called` | lazy load / expired attribute in async code                                                          | eager-load; `expire_on_commit=False`; `lazy="raise"`                             |
| `DetachedInstanceError`                               | attribute read after the session closed                                                              | map to wire inside the handler; load what you need first                         |
| `QueuePool limit ... reached, connection timed out`   | pool too small for concurrency, or sessions held too long (streams, slow calls inside a transaction) | shorter transactions; size the pool; no network calls while holding a connection |
| `Future attached to a different loop` in tests        | engine/client created at import time or shared across tests                                          | create per app in the lifespan                                                   |
| `StaleDataError`                                      | concurrent update on a versioned row                                                                 | map to 412/409; retry if server-side                                             |
| Slow list endpoint that grows with page size          | N+1                                                                                                  | `selectinload`/`joinedload`; query-count test                                    |
| `IntegrityError` becomes a 500                        | constraint violation discovered at commit                                                            | `flush()` in the service and map to a domain error                               |

## Review questions

1. Is every engine created in the lifespan and every async session `expire_on_commit=False`?
2. Does the commit happen before the response leaves?
3. Can any request trigger a lazy load?
4. Is every query that reads tenant data scoped by tenant in the repository?
5. Does every list query have a stable order and a bounded limit?
6. Would two concurrent updates of the same row lose one silently?
7. Can a migration in this release run while the previous release still serves traffic?
