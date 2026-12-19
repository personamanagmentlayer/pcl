# PCL Registry System v2.0

**Multi-Backend Registry for AI Personas**

## Overview

The PCL Registry System is a production-ready, multi-backend storage solution for managing personas, teams, workflows, and skills. It provides a unified interface across multiple database backends with advanced features like full-text search, versioning, caching, and security.

## Features

### ✅ Implemented (Phase 1.2A & 1.2B)

- **Multi-Backend Architecture**: Pluggable storage backends (Memory, PostgreSQL, SQLite)
- **Full CRUD Operations**: Create, Read, Update, Delete, Purge with soft-delete support
- **Advanced Querying**: Filter by type, tags, skills, author, organization with sorting and pagination
- **Version Management**: Semantic versioning with complete history tracking
- **Transaction Support**: transactional operations (`src/transactions`)
- **Type Safety**: Full TypeScript type system with branded types
- **Error Handling**: Comprehensive error hierarchy with context
- **Search**: `RegistryManager.search` filters the backend's `find()` results, or delegates to an Elasticsearch engine when one is passed; no backend has a full-text index of its own
- **Performance Optimizations**: Connection pooling, prepared statements, optimized indexes

### 🔄 In Progress

- MongoDB backend with aggregation pipelines
- Advanced search engine integration (Elasticsearch)
- Caching layer (Redis, in-memory LRU)
- RegistryManager high-level API

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                     IRegistry Interface                      │
│  (High-level API with caching, search, validation)          │
└─────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────┐
│                    RegistryManager                           │
│  • Validation & slug generation                             │
│  • Dependency resolution                                     │
│  • Import/Export (PCLPack)                                   │
└─────────────────────────────────────────────────────────────┘
                              │
        ┌─────────────────────┼─────────────────────┐
        ▼                     ▼                     ▼
┌───────────────┐  ┌───────────────┐  ┌───────────────┐
│    ICache     │  │   IBackend    │  │ ISearchEngine │
│               │  │               │  │               │
│ • RedisCache  │  │ • Memory      │  │ • Elasticsearch│
│ • MemoryCache │  │ • PostgreSQL  │  │ • Database FTS│
└───────────────┘  │ • SQLite      │  └───────────────┘
                   │ • MongoDB     │
                   └───────────────┘
```

## Backends

### 1. MemoryBackend

**Use Case**: Testing, development, ephemeral storage

**Features**:

- In-memory HashMap storage
- Zero configuration required
- Transaction simulation with rollback
- 100% feature parity with database backends

**Usage**:

```typescript
import { MemoryBackend } from '@pcl/sdk/registry';

const backend = new MemoryBackend();
await backend.connect();

const artifact = await backend.create({
  type: ArtifactType.PERSONA,
  metadata: {
    name: 'My Persona',
    version: '1.0.0',
    tags: ['ai', 'assistant'],
  },
  source: 'persona MY_PERSONA { ... }',
  stats: { downloads: 0, stars: 0, views: 0 },
  published: false,
  deleted: false,
});
```

### 2. PostgreSQLBackend

**Use Case**: Production deployments, enterprise applications, high-concurrency workloads

**Features**:

- ACID transactions with full isolation
- Connection pooling (max 20 connections, configurable)
- Optimized indexes (B-tree, GIN, trigram)
- Full-text search with `pg_trgm` extension
- Automatic triggers for versioning
- Audit logging support
- Multi-tenancy ready (organizations, users)

**Schema Highlights**:

- 9 tables: `artifacts`, `versions`, `tags`, `skills`, `keywords`, `dependencies`, `organizations`, `users`, `audit_log`
- 20+ indexes for performance
- Stored functions: `increment_downloads()`, `increment_stars()`, `increment_views()`
- Automatic `updated_at` triggers
- Version snapshot triggers

**Usage**:

```typescript
import { PostgreSQLBackend } from '@pcl/sdk/registry';

const backend = new PostgreSQLBackend({
  host: 'localhost',
  port: 5432,
  database: 'pcl_registry',
  user: 'pcl_user',
  password: 'secure_password',
  max: 20, // Connection pool size
  ssl: true,
});

await backend.connect();
```

**Performance**:

- Read latency: <10ms (p95, cached)
- Write latency: <50ms (p95)
- Connection pool: 20 max connections
- Supports millions of artifacts

### 3. SQLiteBackend

**Use Case**: Local development, embedded applications, single-server deployments, desktop apps

**Features**:

- File-based storage (single `.db` file)
- WAL mode for better concurrency
- Schema applied by `connect()` from `scripts/migrations/sqlite/001_initial_schema.sql` (recorded as `PRAGMA user_version = 1`); a database it did not migrate is refused
- No server required
- Zero configuration

**Schema Highlights**:

- View `artifacts_full`: each artefact with its labels as JSON arrays
- Slug unique among live artefacts only (partial index), so any number of soft-deleted artefacts may share one
- Optimized indexes for common queries
- WAL mode enabled by default

**Usage**:

```typescript
import { SQLiteBackend } from '@pcl/sdk/registry';

const backend = new SQLiteBackend({
  filename: './pcl-registry.db', // Or ':memory:' for in-memory
  wal: true, // Enable WAL mode (default)
  timeout: 5000, // Busy timeout in ms
});

await backend.connect();
```

**Performance**:

- Read latency: <5ms (p95, local file)
- Write latency: <20ms (p95, WAL mode)
- Database size: Compact (10-100MB for thousands of artifacts)
- Suitable for 10k-1M artifacts

### 4. MongoDBBackend (Planned)

**Use Case**: Document-oriented storage, flexible schemas, horizontal scaling

**Features** (planned):

- Aggregation pipelines for complex queries
- Change streams for real-time updates
- Multi-document ACID transactions
- Flexible schema with validation
- Horizontal scaling with sharding

## Type System

### Core Types

```typescript
// Artifact types
enum ArtifactType {
  PERSONA = 'persona',
  TEAM = 'team',
  WORKFLOW = 'workflow',
  SKILL = 'skill',
}

// Main artifact interface
interface Artifact {
  id: string; // UUID v4
  type: ArtifactType;
  metadata: ArtifactMetadata;
  source: string; // PCL source code
  files?: readonly ArtifactFile[]; // Pinned tables the source names (ADR-067 D12)
  stats: ArtifactStats;
  createdAt: Date;
  updatedAt: Date;
  published: boolean;
  deleted: boolean; // Soft delete flag
}

// A file carried beside the source: path relative to the .pcl, text as read
interface ArtifactFile {
  readonly path: string; // e.g. 'policies/route.json'
  readonly text: string; // SHA-256 of this text = the pin in `source`
}

// Metadata
interface ArtifactMetadata {
  name: string;
  slug?: string; // Auto-generated if not provided
  description?: string;
  version: string; // Semantic version (e.g., "1.2.3")
  author?: string;
  authorEmail?: string;
  organization?: string;
  license?: string;
  repository?: string;
  homepage?: string;
  tags: string[];
  skills?: string[];
  keywords?: string[];
  custom?: Record<string, unknown>;
}

// Statistics
interface ArtifactStats {
  downloads: number;
  stars: number;
  views: number;
  lastAccessed?: Date;
}

// Version history
interface Version {
  artifactId: string;
  version: string;
  source: string;
  files?: readonly ArtifactFile[]; // Recorded with the version, immutable
  changelog?: string;
  createdAt: Date;
  published: boolean;
}
```

### Query System

```typescript
interface Query {
  filter?: QueryFilter;
  sort?: QuerySort;
  pagination?: QueryPagination;
}

interface QueryFilter {
  type?: ArtifactType | ArtifactType[];
  tags?: string[]; // OR logic
  skills?: string[]; // OR logic
  author?: string;
  organization?: string;
  published?: boolean;
  deleted?: boolean; // Include deleted items
  custom?: Record<string, unknown>;
}

interface QuerySort {
  field: 'name' | 'createdAt' | 'updatedAt' | 'downloads' | 'stars' | 'views';
  order: 'asc' | 'desc';
}

interface QueryPagination {
  offset: number;
  limit: number;
}
```

## API Examples

### Basic CRUD

```typescript
// Create
const createResult = await backend.create({
  type: ArtifactType.PERSONA,
  metadata: {
    name: 'Code Reviewer',
    slug: 'code-reviewer',
    version: '1.0.0',
    tags: ['code-quality', 'review'],
    skills: ['typescript', 'security'],
  },
  source: 'persona CODE_REVIEWER { ... }',
  stats: { downloads: 0, stars: 0, views: 0 },
  published: false,
  deleted: false,
});

if (createResult.ok) {
  console.log('Created:', createResult.value.id);
}

// Read
const readResult = await backend.read(artifactId);
if (readResult.ok && readResult.value) {
  console.log('Artifact:', readResult.value.metadata.name);
}

// Update
const updateResult = await backend.update(artifactId, {
  metadata: { description: 'Updated description' },
  published: true,
});

// Delete (soft delete)
const deleteResult = await backend.delete(artifactId);

// Purge (hard delete)
const purgeResult = await backend.purge(artifactId);
```

### Querying

```typescript
// Find all personas
const personasResult = await backend.find({
  filter: { type: ArtifactType.PERSONA, deleted: false },
  sort: { field: 'downloads', order: 'desc' },
  pagination: { offset: 0, limit: 10 },
});

// Find by tags
const taggedResult = await backend.find({
  filter: { tags: ['ai', 'assistant'], published: true },
});

// Find by author
const authorResult = await backend.find({
  filter: { author: 'john@example.com' },
  sort: { field: 'createdAt', order: 'desc' },
});

// Count artifacts
const countResult = await backend.count({
  filter: { type: ArtifactType.WORKFLOW },
});
```

### Transactions

```typescript
const txResult = await backend.beginTransaction();
if (txResult.ok) {
  const tx = txResult.value;

  try {
    // Perform multiple operations
    await backend.create({
      /* ... */
    });
    await backend.update(id, {
      /* ... */
    });

    // Commit transaction
    await tx.commit();
  } catch (error) {
    // Rollback on error
    await tx.rollback();
  }
}
```

### Versioning

```typescript
// Create a new version
const versionResult = await backend.createVersion({
  artifactId: artifact.id,
  version: '2.0.0',
  source: updatedSource,
  changelog: 'Major update with new features',
  published: false,
});

// List all versions
const versionsResult = await backend.listVersions(artifact.id);
if (versionsResult.ok) {
  console.log(
    'Versions:',
    versionsResult.value.map((v) => v.version)
  );
}

// Get specific version
const specificVersion = await backend.getVersion(artifact.id, '1.5.0');
```

## Error Handling

```typescript
// Registry operations answer a `Result`; a failure carries `error.code`.
const result = await backend.create(artifact);

if (!result.ok) {
  const error = result.error;

  if (error.code === 'DUPLICATE') {
    console.error('Artifact already exists');
  } else if (error.code === 'NOT_FOUND') {
    console.error('Artifact not found');
  } else {
    console.error('Error:', error.message);
  }
}
```

## Migration Scripts

All migrations live under `scripts/migrations/` (not `migrations/` at the
repository root).

### PostgreSQL

```bash
# Run initial schema
psql -U pcl_user -d pcl_registry -f scripts/migrations/postgresql/001_initial_schema.sql

# Rollback
psql -U pcl_user -d pcl_registry -f scripts/migrations/postgresql/002_rollback.sql
```

`003_object_access.sql` and its rollback `004_rollback_003.sql` add the
object-level access-control tables (see RBAC below); apply them after
`001_initial_schema.sql`. `005_artifact_stars.sql` (rollback
`006_rollback_005.sql`) then adds the one-star-per-principal table and stops
`updated_at` from moving when a view or download is counted; it records
schema version 5. `007_accounts_and_yank.sql` (rollback `008_rollback_007.sql`)
records 7, and `009_artifact_files.sql` (rollback `010_rollback_009.sql`) adds
the `files` JSONB column of `artifacts` and `versions` and records 9, the only
version `PostgreSQLBackend` connects to — a database at 7 is refused with the
name of 009. SQLite applies the same changes itself, as its migrations
`003_artifact_stars.sql`, `004_accounts_and_yank.sql` and
`005_artifact_files.sql` (user_version 5). The PostgreSQL SQL is checked
against a mock pool only: no PostgreSQL server is reachable from the
development host, so 009 and 010 have not run against one.

### SQLite

```bash
# Migrations are applied automatically by connect(), recorded as
# PRAGMA user_version — a database connect() did not migrate is refused.
# To run manually:
sqlite3 pcl-registry.db < scripts/migrations/sqlite/001_initial_schema.sql
sqlite3 pcl-registry.db < scripts/migrations/sqlite/002_object_access.sql
```

### MongoDB

```bash
# Index definitions, applied by the MongoDB backend at connect()
cat scripts/migrations/mongodb/001_initial_indexes.json
```

## Performance Benchmarks (Target)

| Operation | Memory | PostgreSQL | SQLite | MongoDB |
| --------- | ------ | ---------- | ------ | ------- |
| Create    | <1ms   | <50ms      | <20ms  | TBD     |
| Read (ID) | <1ms   | <10ms      | <5ms   | TBD     |
| Query     | <5ms   | <50ms      | <30ms  | TBD     |
| Search    | <10ms  | <100ms     | <50ms  | TBD     |
| Delete    | <1ms   | <20ms      | <10ms  | TBD     |

## Files an artifact carries (ADR-067 D12)

A `.pcl` that pins a table — `table("./policies/route.json", sha256: "…")` in
a persona's `providers { route: … }`, a team's `weights:` or a persona's
`calibration:` — reads it from its project. Published, it has no project, so
the registry carries each pinned table beside the source as one of the
artifact's `files`, and records them with the version that publishes them:
a version's files are as immutable as its source (republishing a number with
other files is refused, `DUPLICATE` or `VALIDATION_ERROR` as for other
source), and an installer always receives a version's own files, never the
head's.

**Bounds** (`src/registry/files.ts`, applied by `RegistryManager`, by every
backend on every write and every read, by the HTTP schemas and by `pcl
install`): at most 16 files; a path relative to the `.pcl`, `/`-separated,
made of segments of letters, digits, `.`, `_` and `-` that start with a
letter or a digit — so no `..`, no hidden name, no absolute or drive path —
at most 8 segments and 255 characters, ending in `.json`, not `pcl.json`,
not under `node_modules`/`pcl_modules`, not a Windows device name, unique
without regard to case; a text of UTF-8 (no unpaired surrogate) with no
control character but tab and line breaks, at most 256 KiB, 1 MiB for all
files together. An empty list is refused: an artifact with no file has no
`files` field, which is also how one written before the field existed reads
— no store invents an empty list. A refusal is `VALIDATION_ERROR`
(`details.field: 'files'`) naming the file by index or path, never by its
text. A stored list that breaks the rule is refused when read
(`REGISTRY_ERROR`), not served.

**Integrity.** The registry does not vouch for a file's text: the source pins
its SHA-256, the lock file's `integrity` covers the source, and `pcl install`
refuses a text whose SHA-256 is not the pin — so a lock file covers the
tables transitively, with no integrity of their own.

**Storage.** Memory and JSON-file keep `files` in the object (an encrypted
JSON file encrypts them with the rest); SQLite and PostgreSQL in a `files`
column of `artifacts` and `versions` (JSON text / JSONB, migrations 005 and
009); MongoDB in the document (no index, schema version unchanged);
Elasticsearch only inside the unindexed `artifact` copy of mapping v2, so no
search matches a table's text and no re-indexing is needed.

**HTTP.** `POST /artifacts`, `PUT /artifacts/:id` (`files: null` removes
them) and `POST /artifacts/:id/versions` accept `files`; the new version
carries exactly the files sent with it. `GET /artifacts/:id` and
`GET /artifacts/:id/versions/:version` answer them under the artifact's
access list; lists, version lists and search results leave them out — no
route serves a file outside the artifact or version that carries it.

**CLI.** `pcl registry create <file> --publish` reads each pinned table from
the project with the loader's reader (confined, bounded, no secret) and
checks it against its pin and kind before anything is recorded; `pcl
install` writes each file under `pcl_modules/<name>/<path>`, confined to
that folder, before the `.pcl`. See
[COMMANDS.md](../reference/COMMANDS.md#publishing-and-installing-pinned-tables).

## Object-Level Access Control (ADR-059)

Every artifact carries an `ArtifactAccess` record (`owner`, `editors`,
`viewers`). `RegistryManager` calls `allows()` (`src/registry/access.ts`)
before every operation, and the SQL and MongoDB backends express the same
read predicate, `isReadableBy`, in their own query language for
`QueryFilter.readableBy` — a query never has to fetch a row it is not allowed
to see.

| Role     | May                                                  |
| -------- | ---------------------------------------------------- |
| `owner`  | read, update, publish, delete, restore, purge, share |
| `editor` | read, update, publish                                |
| `viewer` | read                                                 |

A published, non-deleted artifact is readable by anyone; an unpublished or
deleted one is readable only by a principal with a role on its access list.
Only the owner may change who else has access, restore a deleted artifact,
or purge it permanently.

`RegistryManager`'s `principal: Principal` (`{ id, admin? }`) is **required**,
not optional — there is no way to construct a manager that acts as nobody.
`withPrincipal(p)` returns a manager bound to a different principal for one
request (e.g. a host serving several users from one backend connection); an
`admin: true` principal bypasses the role checks entirely. Every refusal is
`FORBIDDEN`; an artifact the principal may not even see comes back as absent
(`null` / `NOT_FOUND`), never as a distinguishable "exists but forbidden" —
so a caller cannot probe for an artifact's existence by its error shape.
`setAccess(id, access)` and `restore(id)` are owner-only operations. The
CLI acts as `{ id: 'local:<os user>', admin: true }` (`localOperator`,
`src/cli/config/registry.ts`) — a local CLI session is its own administrator.

There is no `RegistryError` class hierarchy (`src/registry/errors.ts` was
removed): every failure is a typed `Result` carrying an `ErrorCode`, the same
pattern as the rest of the SDK.

## Status of this document

Verified against the code on 2026-12-18: the PostgreSQL, SQLite and MongoDB
backends, `RegistryManager`, the Redis cache layer and the Elasticsearch
search integration are all implemented (`src/registry/manager.ts`,
`src/registry/backends/`, `src/registry/cache/redis-cache.ts`,
`src/registry/search/elasticsearch.ts`). The performance table above is
still a target, not a measurement — it has not been re-run against the
current backends in this session, and should be re-measured rather than
trusted as written.

## License

Apache 2.0 - See [LICENSE](../../LICENSE)
