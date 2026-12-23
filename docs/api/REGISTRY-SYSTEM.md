# PCL Registry System

**Multi-Backend Registry for AI Personas**

**Verified against:** `src/registry/` (2026-12-20)

## Overview

`RegistryManager` is a storage layer for publishing and discovering personas,
teams, workflows and skills, over a pluggable `IBackend`. The CLI is built on
it (every `pcl registry …`, `pcl skill …` and `pcl install` command, and the
store `pcl serve http` serves); this page is its TypeScript API. Using the
registry from the command line is [the registry guide](../guides/REGISTRY-USAGE.md).

The whole registry is exported by the `@pcl/sdk/registry` subpath. The main
entry, `@pcl/sdk`, exports it too, except `RedisCache`,
`ElasticsearchBackend`, `OpenSearchBackend` and `MeilisearchBackend`, whose
clients are optional packages.

### Drivers

The SQL and network backends each need a driver of their own, an optional peer
dependency that a plain install leaves out, loaded only when that backend is
used:

| Class                                                                | Install                                      |
| -------------------------------------------------------------------- | -------------------------------------------- |
| `MemoryBackend`, `JSONFileBackend`, `MemoryCache`, `MultiLayerCache` | nothing more                                 |
| `SQLiteBackend`                                                      | `npm install better-sqlite3`                 |
| `PostgreSQLBackend`                                                  | `npm install pg`                             |
| `MongoDBBackend`                                                     | `npm install mongodb`                        |
| `RedisCache`                                                         | `npm install redis`                          |
| `ElasticsearchBackend`                                               | `npm install @elastic/elasticsearch`         |
| `OpenSearchBackend`                                                  | `npm install @opensearch-project/opensearch` |
| `MeilisearchBackend`                                                 | `npm install meilisearch`                    |

Used without its driver, a class fails on its first operation with
`OptionalDependencyError` (`code: 'OPTIONAL_DEPENDENCY_MISSING'`), naming the
package to install — never with a silent cache miss or an empty search.
`RedisCache` returns it as the `cause` of an `Err` carrying that code; the
other classes throw it or return it as the cause of a `CONNECTION_ERROR`.

## What is implemented, as of this verification

- **Five storage backends**, all implementing the whole `IBackend` contract:
  `MemoryBackend`, `JSONFileBackend` (file-locked, optionally encrypted), `SQLiteBackend`
  (migrated automatically at `connect()`), `PostgreSQLBackend` (its SQL is
  checked against a mock pool only — no PostgreSQL server is reachable from
  this development host, so it has never run against a real one),
  `MongoDBBackend` (verified against an in-memory fake driver only, not a
  real MongoDB server).
- **An optional cache layer** (`ICache`, ADR-047): `MemoryCache`,
  `MultiLayerCache`, and `RedisCache` (`@pcl/sdk/registry`, needs the `redis`
  package). No CLI command wires a cache into `createRegistry` — the cache
  layer exists and is tested, but nothing in the shipped CLI path constructs
  one.
- **An optional full-text search engine** (`ISearchEngine`), all three in
  `@pcl/sdk/registry`: `ElasticsearchBackend` (needs
  `@elastic/elasticsearch`) and `OpenSearchBackend` (needs
  `@opensearch-project/opensearch`) share one implementation — an alias over
  an index on versioned mapping v3, rebuilt by switching the alias;
  `MeilisearchBackend` (needs `meilisearch`) keeps a registry-state index
  beside the artefact index and rebuilds by an atomic index swap. The CLI and
  `pcl serve http` construct the one the registry configuration's `search`
  entry names (`configuredSearchEngine`, `src/cli/config/registry.ts`; see
  [the registry guide](../guides/REGISTRY-USAGE.md#8-an-external-search-engine-elasticsearch-opensearch-or-meilisearch)).
  `RegistryManager.search` uses the backend's own full-text search when no
  engine is passed, and delegates to the engine when one is. None of the
  three has run against a real server from this development host (no network
  route, no container runtime): each is tested against a mocked client, and a
  live suite runs when `PCL_TEST_ELASTICSEARCH_URL`,
  `PCL_TEST_OPENSEARCH_URL` or `PCL_TEST_MEILISEARCH_URL` names a server.
  The OpenSearch and Meilisearch clients are not even installed here: their
  request shapes are written from the clients' documented APIs, unchecked by
  their type declarations.
- **Full CRUD** with soft delete (`delete`/`restore`) and hard delete
  (`purge`), object-level access control (ADR-059, below), immutable version
  snapshots, a dependency manifest (ADR-077, below), pinned files travelling
  with a version (ADR-067 D12, below), an audit trail (ADR-075, below) and
  abuse reports (below).
- **Result-based error handling** — see [Error handling](#error-handling)
  below; there is no thrown error class hierarchy.

There is **no branded-identifier type system**. An earlier revision of this
page claimed "Full TypeScript type system with branded types"; a repository
search for `__brand`, `Brand<` or `unique symbol` under `src/registry` on
this branch, and on `main`, returns nothing. Identifiers (`Artifact.id`,
`Account.id`, …) are plain `string`. What the registry does have, and what
this claim was presumably reaching for, is the `IBackend`/`Result`-based
typing described under [Error handling](#error-handling): every operation's
success and failure shapes are typed per method, not by the identifiers.

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                     RegistryManager                          │
│  • Object-level authorization (access.ts, ADR-059)           │
│  • Validation & slug generation                              │
│  • Version snapshots recorded at publish                     │
│  • Cache mediation, search-index mediation                   │
│  • Audit trail (audit.ts, ADR-075)                            │
│  • Whole-registry export/import (transfer.ts)                 │
└─────────────────────────────────────────────────────────────┘
                              │
        ┌─────────────────────┼─────────────────────┐
        ▼                     ▼                     ▼
┌───────────────┐  ┌───────────────────┐  ┌───────────────────┐
│    ICache     │  │     IBackend       │  │   ISearchEngine   │
│  (optional)   │  │                    │  │    (optional)     │
│ • MemoryCache │  │ • MemoryBackend    │  │ • ElasticsearchBackend │
│               │  │                    │  │ • OpenSearchBackend    │
│               │  │                    │  │ • MeilisearchBackend   │
│ • MultiLayerCache │ • JSONFileBackend │  │   (@pcl/sdk/registry) │
│ • RedisCache  │  │ • SQLiteBackend    │  └───────────────────┘
│   (@pcl/sdk/registry) │ • PostgreSQLBackend │
└───────────────┘  │ • MongoDBBackend   │
                    └────────────────────┘
```

## Backends

### 1. MemoryBackend

**Use case:** tests, ephemeral storage. No persistence across process
restarts.

```typescript
import { MemoryBackend, ArtifactType } from '@pcl/sdk/registry';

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

**Measured** 2026-12-20, this host, `tests/registry/benchmarks.test.ts`
(`ENABLE_BENCHMARKS=true npx vitest run tests/registry/benchmarks.test.ts`),
single run, not a committed SLA: bulk create of 100 artifacts, 2.05 ms total
(≈ 0.021 ms/op); 100 random reads, 0.23 ms total (≈ 0.023 ms/op); 100
filtered queries, 0.76 ms total (≈ 0.252 ms/op).

### 2. JSONFileBackend

**Use case:** local development, a registry an author wants to read and diff
in git. Writes under an exclusive file lock (`file-lock.ts`, ADR-057). It can
encrypt the file (`json-encryption.ts`, ADR-058) when constructed with
`encrypt: true` and an `encryptionKey`; it does not by default, and the CLI's
registry configuration has no option for it, so a registry the CLI writes is
plain JSON.

```typescript
import { JSONFileBackend } from '@pcl/sdk/registry';

const backend = new JSONFileBackend({ filePath: './pcl-registry.json' });
await backend.connect();
```

Options: `filePath` (required), `pretty` (pretty-printed JSON, default
`true`), `autoSave` (write on every change, default `true`), `encrypt` and
`encryptionKey`. Beyond the `IBackend` contract it has four methods:

- **`exists(id)`** → `Result<boolean>`, after a fresh read from disk.
- **`search(criteria)`** → `Result<SearchResult[]>`: full-text search over
  `name`, `description`, `tags`, `skills` and `source` (or `criteria.fields`),
  scored 0–1, with optional `criteria.fuzzy` and `criteria.highlight`;
  `criteria.filter`, `sort` and `pagination` apply on top, as in `Query`.
- **`getFileSize()`** → the file's size in bytes (`0` before it exists), read
  synchronously, no connection needed.
- **`getArtifactCount()`** → the artifacts held in memory, synchronous.

**Measured** 2026-12-20, same run as above: bulk create of 100 artifacts,
6801 ms total (≈ 68 ms/op — each create rewrites the whole locked file); 100
random reads after that, 0.69 ms total (≈ 0.069 ms/op, read from the
in-memory copy the backend keeps between writes); 10 filtered queries, 0.81
ms total. Write cost grows with file size, which is the backend's known
trade-off for being a single readable file rather than a database.

### 3. SQLiteBackend

**Use case:** local development, embedded applications, single-server
deployments. File-based (single `.db` file), WAL mode by default, no server
required.

Schema applied automatically by `connect()` from
`scripts/migrations/sqlite/001_initial_schema.sql` (recorded as `PRAGMA
user_version = 1`), then `002_object_access.sql` through
`010_artifact_reports.sql` as later ADRs add columns and tables (object
access, artefact stars, accounts and version yanks, artefact files, the
audit trail, organisations, the package manifest, full-text search, abuse
reports — `PRAGMA user_version = 10`); a database at a version `connect()`
does not recognise is refused rather than silently migrated further or
ignored. View `artifacts_full` reads each artefact with its labels as JSON
arrays; slugs are unique among live artefacts only (partial index), so any
number of soft-deleted artefacts may share one.

```typescript
import { SQLiteBackend } from '@pcl/sdk/registry';

const backend = new SQLiteBackend({
  filename: './pcl-registry.db', // or ':memory:'
  wal: true, // default
  timeout: 5000, // busy timeout, ms
});

await backend.connect();
```

**How it is verified:** its SQL runs against Node's built-in SQLite engine
placed behind the `better-sqlite3` interface
(`tests/registry/backends/node-sqlite-driver.ts`, `contract.test.ts`,
`sqlite-engine.test.ts`); `better-sqlite3` itself is not installed on the
development host.

**No measurement in this session.** `tests/registry/benchmarks.test.ts`
times only `MemoryBackend` and `JSONFileBackend`; it has no SQLite suite. A
number for SQLite would have to be measured with a dedicated benchmark
before being published here — none is run today, so none is claimed.

### 4. PostgreSQLBackend

**Use case:** production deployments with a shared PostgreSQL server,
multi-tenant organisations, full-text search over `pg_trgm`.

**Schema:** 9 tables (`artifacts`, `versions`, `tags`, `skills`, `keywords`,
`dependencies`, `organizations`, `users`, `audit_log`). No trigger and no
stored function the backend relies on at runtime: versions are recorded by
`RegistryManager` (migration 003 dropped the snapshot trigger), `updated_at`
is set by every write path (005 dropped its trigger), and the counters are
one `UPDATE … RETURNING` (011 dropped the unused `increment_downloads()`,
`increment_stars()` and `increment_views()`). Migrations `001` through `019`
are described under [Migration scripts](#migration-scripts) below; `019` is
the schema version this backend connects to, and it refuses an older one,
naming every migration still needed.

```typescript
import { PostgreSQLBackend } from '@pcl/sdk/registry';

const backend = new PostgreSQLBackend({
  host: 'localhost',
  port: 5432,
  database: 'pcl_registry',
  user: 'pcl_user',
  password: process.env.PCL_REGISTRY_PASSWORD ?? '', // never a literal in source
  max: 20, // connection pool size
  ssl: true,
});

await backend.connect();
```

**Not reachable from this development host.** `PostgreSQLBackend`'s SQL is
checked against a mock `pg` pool only (`tests/registry/backends/postgresql*`);
no PostgreSQL server is reachable here, so migrations `009` through `019` and
every latency figure that would come from running against a real server are
unverified. Do not quote a latency number for this backend without measuring
it against an actual server.

### 5. MongoDBBackend

**Use case:** document-oriented storage, a deployment already standardised
on MongoDB. Implements the whole `IBackend` contract (ADR-060) — this is not
a partial or planned backend.

```typescript
import { MongoDBBackend } from '@pcl/sdk/registry';

const backend = new MongoDBBackend({
  uri: 'mongodb://db.internal:27017/?replicaSet=rs0',
  database: 'pcl_registry',
  collectionPrefix: 'pcl_', // default
});

await backend.connect(); // applies scripts/migrations/mongodb/001…006 to a database at schema 1–5
```

**Verified against an in-memory fake driver only.**
`tests/registry/backends/mongodb-fake-driver.ts` is a hand-written stand-in
for the `mongodb` package — not a real MongoDB server and not
`mongodb-memory-server` — reproducing the query operators and index
semantics `MongoDBBackend` relies on; `mongodb` itself is an optional peer
dependency not installed on this development host, and no MongoDB server is
reachable from it. No real MongoDB server has run this backend in this
repository's test history as of this verification; treat its behaviour
against a production MongoDB cluster as unverified until it is.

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
  manifest?: PackageManifest; // What the head declares it needs (ADR-077)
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
  manifest?: PackageManifest; // Frozen with the version; {} = declares nothing, absent = recorded before ADR-077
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
  readableBy?: string; // ADR-059: only what this principal id may read, applied before pagination by every backend
  yanked?: boolean; // ADR-065: `false` (default listings) leaves out an artefact whose head version is yanked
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

## The manager: principal, cache and search engine

`RegistryManager` takes the backend, the principal it acts for (required —
see [access control](#object-level-access-control-adr-059)), and optionally a
cache and a search engine:

```typescript
import {
  ElasticsearchBackend,
  MemoryCache,
  MultiLayerCache,
  PostgreSQLBackend,
  RedisCache,
  RegistryManager,
} from '@pcl/sdk/registry';

const backend = new PostgreSQLBackend({
  /* config */
});

const redis = new RedisCache({ url: process.env.REDIS_URL });
const connected = await redis.connect();
if (!connected.ok) throw new Error(connected.error.message);

const searchEngine = new ElasticsearchBackend({
  nodes: process.env.ELASTICSEARCH_URL, // e.g. 'https://localhost:9200'
  auth: { username: 'elastic', password: process.env.ES_PASSWORD! },
  indexName: 'pcl-artifacts', // default
});

const registry = new RegistryManager({
  backend,
  principal: { id: 'user:ada' },
  // L1 in this process, L2 shared by every process using the registry.
  cache: new MultiLayerCache({
    l1: new MemoryCache({ maxSize: 1000 }),
    l2: redis,
  }),
  cacheTTL: 3600, // seconds
  searchEngine,
  autoGenerateSlugs: true,
  validateArtifacts: true,
});

// Build the index from what the backend already holds, once, when adopting
// the engine: until rebuild() has run, search() refuses with
// SEARCH_INDEX_NOT_BUILT. create() and update() keep it current afterwards.
const existing = await backend.find({});
if (existing.ok) await searchEngine.rebuild(existing.value);
```

`OpenSearchBackend` takes the same options, with HTTP basic `auth` only
(`{ username, password }`). `MeilisearchBackend` takes `host`, `apiKey`,
`indexName` and `taskTimeoutMs` (how long a write waits for its Meilisearch
task, 30 000 ms by default). All three answer every operation with a
`Result`, and `close()` releases the client.

**What a cache failure means** is fixed by the `ICache` contract, not left to
each cache:

- A read the cache fails to answer is a miss to the manager: it reads the
  backend, which is authoritative.
- A write whose cache **invalidation** failed returns `CACHE_ERROR` with
  `details.committed: true` — the backend write happened — and the manager
  stops reading the cache until `registry.clearCache()` succeeds, so it never
  serves the copy it could not drop. Another process sharing the cache may
  still serve it until then or until the entry expires.
- A cache answers `Ok(null)` for a miss and `Err` for a failure — never a miss
  for a failure. A `ttl` is in seconds; `0` means no expiry.

A host cache over another client implements the same six methods (`get`,
`set`, `delete`, `invalidate`, `clear`, `stats`), each answering a `Result`.

**Search.** With a search engine, `registry.search()` queries it; without one,
the backend's own full-text index. Either way it searches published, live
artifacts only, narrowed to what the principal may read.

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
the `files` JSONB column of `artifacts` and `versions` and records 9.
`011_audit_trail.sql` (rollback `012_rollback_011.sql`) rebuilds `audit_log`
for the audit trail and drops the three unused counter functions; it records 11. `013_organizations.sql` (rollback `014_rollback_013.sql`, ADR-079) records
13, `015_full_text.sql` (rollback `016_rollback_015.sql`, ADR-074) records 15,
`017_package_manifest.sql` (rollback `018_rollback_017.sql`, ADR-077) adds
the `manifest` JSONB column of `artifacts` and `versions` and records 17, and
`019_artifact_reports.sql` (rollback `020_rollback_019.sql`, which loses every
report) adds the `artifact_reports` table of abuse reports and records 19, the
only version `PostgreSQLBackend` connects to — a database at an earlier
version is refused with the names of every migration it still needs. `012` refuses to run while the trail holds
entries: export them (`pcl registry audit list -f json`) and empty the table
first. SQLite applies the same changes itself, as its migrations
`003_artifact_stars.sql`, `004_accounts_and_yank.sql`,
`005_artifact_files.sql` and `006_audit_trail.sql` (user_version 6). The
PostgreSQL SQL is checked against a mock pool only: no PostgreSQL server is
reachable from the development host, so 009 to 019 have not run against one.
SQLite's `008_package_manifest.sql` (user_version 8) adds the same `manifest`
columns; MongoDB stores it as a document field, with no index and so no
schema-version change. SQLite's `010_artifact_reports.sql` (user_version 10)
adds `artifact_reports`; MongoDB's schema 6 (`006_artifact_reports.json`) adds
the `reports` and `report_quota` collections and their indexes, created by
`connect()` on a database at 1 to 5.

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

## Audit trail

`RegistryManager` records every change it is asked for, on every backend
(ADR-075): creating, updating, publishing, deleting, restoring and purging
an artefact, changing its access list, starring and unstarring it, yanking
and unyanking a version, filing and resolving an abuse report and forgetting
reporters past their retention (by report id, never by reason or note), and
creating, changing (password), erasing an account or revoking its sessions. Each change writes an `authorized` entry
**before** it happens — if that entry cannot be stored, the change is refused
(`REGISTRY_ERROR`) — then `completed` or `failed`. A change the access check
refuses is one `denied` entry. Counting a view or a download is not recorded.

An entry holds the principal, the action, the outcome, the artefact id, the
time, and for a request served by `pcl serve http` the client's address (the
socket's: no proxy header is trusted) and user agent (256 characters at
most). Its `details` hold identifiers, versions and reasons — never an
artefact's source or description, a password hash, a token or a session.

Entries older than the retention window are removed on every write (at most
100 per write) and by `purgeAudit()`. The window is `auditRetentionDays` —
1 to 3650 days, default 90 — on `RegistryManager`, or on a backend in the
CLI's registry configuration:

```json
{
  "registry": {
    "backends": {
      "local": {
        "type": "sqlite",
        "path": "~/.pcl/registry.db",
        "auditRetentionDays": 30
      }
    }
  }
}
```

Only an administrator principal reads or purges the trail
(`registry.queryAudit({ offset, limit, artifactId?, principal?, action?,
since?, until? })`, `registry.purgeAudit()`); no HTTP route exposes it. Where
it is stored: the `audit_log` table (PostgreSQL 011, SQLite 006), the
`<prefix>audit` collection (MongoDB, schema version 3), an `audit` list in the
registry file (JSON-file), and the process memory (`MemoryBackend`).

## Abuse reports

An account reports an artifact it may read and holds no write grant on;
administrators read every report and resolve it. A report changes nothing
about the artifact — withdrawing a version stays `yank`, an administrator's
or owner's decision.

```typescript
// Filed by the principal the registry acts for (never an administrator,
// never the artifact's owner or an editor).
const filed = await registry
  .withPrincipal({ id: 'user_bob' })
  .report(artifactId, { reason: 'Ships a hard-coded token', version: '1.0.0' });

// What this principal may see: everything for an administrator; its own
// reports; with artifactId, an owner's or editor's reports on it, reporter
// and resolver set to null.
const page = await registry.listReports({
  artifactId,
  status: 'open',
  limit: 50,
});

// Administrators only; the artifact is not touched.
await admin.resolveReport(reportId, 'Version 1.0.0 yanked');
await admin.countOpenReports();
await admin.forgetReporters();
```

The backend decides, atomically, one open report per reporter, artifact and
version (`DUPLICATE`) and at most 20 per reporter in any 24 hours
(`QUOTA_EXCEEDED`); a refusal stores nothing. The reporter is personal data:
it is set to null — never hashed — 180 days after resolution (before every
report operation, and by `forgetReporters`) and when its account is deleted.
A report has no link to the artifact row, so purging the artifact leaves it.
The rules are written once, in `src/registry/reports.ts`. Over HTTP:
`POST /api/v1/artifacts/:id/reports` and `GET /api/v1/reports`; no route
resolves a report (`pcl registry report resolve` does).

## Performance

See the measured numbers (and the honest statement of what has _not_ been
measured) under each backend in [Backends](#backends) above — Memory and
JSONFile were run through `tests/registry/benchmarks.test.ts` on 2026-12-20;
SQLite has no benchmark suite; PostgreSQL and MongoDB have never run against
a real server in this repository, so no latency number for either is
published. An earlier revision of this page carried a table of target
latencies (`<50ms` for PostgreSQL, `<20ms` for SQLite, `TBD` for MongoDB)
presented without a date or a run that produced them; it is removed rather
than repeated, per this project's rule that no number is published without
the date (and ideally the commit) it was measured on.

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
Elasticsearch and OpenSearch only inside the unindexed `artifact` copy of
mapping v3, Meilisearch only inside the `artifact` JSON text, which is not a
searchable attribute — so no search matches a table's text.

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

## Dependency manifest (ADR-077)

What an artifact declares it needs, as
`{ dependencies?, peerDependencies? }`: each a map of artifact name (or slug)
to a version range (`^1.2.0`, `~2.0.0`, `>=1.0.0 <2.0.0`, `1.2.3`, `*`).

```typescript
interface PackageManifest {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
}
```

**Validated when written** (`src/registry/manifest.ts`, by `RegistryManager`
and by every backend on every write and every read): only those two keys;
names non-empty, without leading or trailing space, at most 255 characters, no control character;
ranges `src/build/semver-range.ts` can read; no dependency on the artifact
itself (its name or slug, any case); at most 256 entries. A refusal is
`VALIDATION_ERROR` with `details.field: 'manifest'`. A stored manifest that
breaks the rule is refused when read, never served. A head manifest that
declares nothing is stored as none.

**Frozen with the version.** Publishing copies the head's manifest into the
version's snapshot. A published version's manifest never changes: republishing
its number with another manifest is refused, as with other source or files. A
version recorded under ADR-077 always carries one — `{}` when it declares
nothing — so a version without `manifest` was recorded before, and its
dependencies are **unknown**, never read as "none".

**No dependency on a draft.** A version is published only when every range in
its `dependencies` and `peerDependencies` is satisfied by a **published,
non-yanked** version of a live artifact of that name or slug (any case);
otherwise the publication is refused, naming each requirement — and the
versions that do exist, only for an artifact the caller may read. Since each
published version passed this check and never changes, no published version
depends on a draft, directly or transitively.

**What installs read.** `pcl install` resolves against the manifest of each
version's published snapshot only — never the head, never a draft
(`registryVersionSource().manifestOf`: `null` for a version recorded before
ADR-077).

**Storage.** Memory and JSON-file keep `manifest` in the object; SQLite and
PostgreSQL in a `manifest` column of `artifacts` and `versions` (JSON text /
JSONB, migrations 008 and 017); MongoDB in the document. Registry export and
import carry it.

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

Verified against the code on 2026-12-20: the PostgreSQL, SQLite and MongoDB
backends, `RegistryManager`, the Redis cache layer and the Elasticsearch
search integration are all implemented (`src/registry/manager.ts`,
`src/registry/backends/`, `src/registry/cache/redis-cache.ts`,
`src/registry/search/elasticsearch.ts`). The OpenSearch and Meilisearch
engines (`src/registry/search/opensearch.ts`, `meilisearch.ts`) were added
on 2026-12-20 and verified against mocked clients only. Every code example on this page
that does not say otherwise was run in this session against this branch's
built `dist/` (`MemoryBackend` CRUD, querying, transactions and versioning,
under [API Examples](#api-examples)). The Memory and JSONFile latency figures
under [Backends](#backends) were measured in this session
(`ENABLE_BENCHMARKS=true npx vitest run tests/registry/benchmarks.test.ts`);
SQLite, PostgreSQL and MongoDB have no latency figures published here
because none has been measured against a real server or a dedicated
benchmark — see each backend's own section for exactly what was and was not
verified. There is no branded-identifier type system (checked by searching
`src/registry` for `__brand`, `Brand<` and `unique symbol`: zero matches, on
this branch and on `main`).

## License

Apache 2.0 - See [LICENSE](../../LICENSE)
