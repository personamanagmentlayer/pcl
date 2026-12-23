# The registry: recording, publishing and installing artifacts

The registry stores personas, teams, workflows and skills as **artifacts**: the
PCL source of one declaration, its metadata, and an immutable snapshot of every
version you publish. You record artifacts from `.pcl` files with
`pcl registry`, install them into a project with `pcl install`, install skills
with `pcl skill install`, and serve the same store over HTTP with
`pcl serve http`.

This page covers the command line. The TypeScript API (`RegistryManager`,
the backends, caches and search engines) is in
[the registry API reference](../api/REGISTRY-SYSTEM.md); every option of every
subcommand is in `pcl registry --help` and the
[command reference](../reference/COMMANDS.md#the-shell-command-line); a
one-page summary is [the registry quick reference](../quickref/REGISTRY-QUICK-REF.md).

Every command on this page was run on 2026-12-20 against a JSON-file registry
in a throwaway project, with the `dist/` build of this branch.

---

## 1. Set up a registry

A registry is a **backend** named in a configuration file. Without one, PCL
uses a JSON file at `~/.pcl/registry.json`. To configure one explicitly:

```bash
pcl registry init --backend json-file
```

`init` tests the connection before it saves anything, then writes the
configuration and prints it. Two scopes:

| Scope                      | Written to                   | Read by                                   |
| -------------------------- | ---------------------------- | ----------------------------------------- |
| `--scope global` (default) | `~/.pcl/config.json`         | every command, everywhere                 |
| `--scope local`            | `<project>/.pcl/config.json` | commands run anywhere inside that project |

A project is the nearest directory, walking up from where you run the command,
that holds a `pcl.json` or a `.pcl/` folder (your home directory never counts).
Both files are read, global first, and the project's keys override the global
ones. `init` refuses to overwrite an existing configuration of the same scope
without `--force`.

`init` names the backend it configures `local` and makes it the default; it
also adds a backend named `memory`. Every other command takes
`--backend <name>` — a **name** from the configuration, not a backend type.

### The five backends

| Type        | `init` options                                                                                | Needs                              | Notes                                                                                                                                                                            |
| ----------- | --------------------------------------------------------------------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `json-file` | `--db <path>` (default `~/.pcl/registry.json`)                                                | nothing                            | One readable file, written under an exclusive lock                                                                                                                               |
| `memory`    | none                                                                                          | nothing                            | Lives as long as the process. **Each CLI command is a new process, so nothing survives from one command to the next** — useful in tests and the TypeScript API, not at the shell |
| `sqlite`    | `--db <path>` (default `~/.pcl/registry.db`)                                                  | `npm install better-sqlite3`       | Schema applied by the first connection                                                                                                                                           |
| `postgres`  | `--host`, `--database` (required), `--port` (5432), `--user` (`pcl_user`), `--pool-size` (20) | `npm install pg` and a server      | You apply the schema yourself (below)                                                                                                                                            |
| `mongodb`   | `--uri`, `--database` (required), `--user`, `--collection-prefix`                             | `npm install mongodb` and a server | Indexes applied by the first connection                                                                                                                                          |

The drivers are optional peer dependencies. Without one, `init` stops and names
the package to install:

```text
✗ Failed to connect to backend
The SQLite registry backend needs the package 'better-sqlite3', an optional peer dependency that is not installed: run `npm install better-sqlite3` to use it.
```

**Passwords are never options and never stored.** A PostgreSQL or MongoDB
password is read from the `PCL_REGISTRY_PASSWORD` environment variable when the
backend connects; a configuration file that contains one is refused, as is a
MongoDB URI with credentials in it.

**PostgreSQL schema.** `PostgreSQLBackend` connects only to a database at schema
version 19: apply `scripts/migrations/postgresql/001_initial_schema.sql` and
then every odd-numbered migration through `019_artifact_reports.sql`, in order
(the even-numbered files are their rollbacks). A database at an earlier version
is refused with the list of migrations it still needs. The details are in
[the API reference](../api/REGISTRY-SYSTEM.md#migration-scripts).

**What has been verified.** The JSON-file and memory backends run in this
repository's tests and in the commands above. `SQLiteBackend`'s SQL runs in the
tests against Node's built-in SQLite engine placed behind the `better-sqlite3`
interface; `better-sqlite3` itself is not installed on the development host, so
the binding has not been exercised there. `PostgreSQLBackend` has only run against a mock
connection pool, and `MongoDBBackend` against a hand-written fake driver: no
real PostgreSQL or MongoDB server has run either. See
[the API reference](../api/REGISTRY-SYSTEM.md#backends) per backend.

---

## 2. Record an artifact

```bash
pcl registry create reviewer.pcl
```

`create` checks the file as `pcl check` does, and refuses a file that does not
pass. The artifact is the file's persona — or, if it declares none, its team,
then workflow, then skill; an `export`ed declaration is the one published. Its
name is the declaration's name, and its metadata comes from properties written
in the declaration:

```pcl
persona CodeReviewer {
  intent: "Review a patch for correctness and security"
  tone: rigorous
  version: "1.1.0"
  slug: "codereviewer"
  description: "Reviews patches"
  skills {
    "security review"
    "TypeScript"
  }
}
```

`version`, `description`, `author`, `authorEmail`, `organization`, `license`,
`slug` and the display `name` are read from the file; a file without `version`
is recorded as `1.0.0`, and a missing slug is generated from the name. The
`skills { }` items are recorded as the artifact's skills. A persona with a
`skills: [ … ]` reference list is refused: those references are resolved from a
project, and a published artifact has none (compose the skill inline with
`skill Name { … }` and `requires(Name)`, or describe it with `skills { "…" }`).

Options: `--publish` records and publishes in one step, `--dry-run` prints what
would be recorded, `--force` overwrites a **draft** at the same version.

### A new version

`create` records a new version of an existing artifact **only when the file
declares its `slug:`** — that is how the command finds the artifact again.
Without it, a second `create` of the same file is refused with
`Artifact with slug "codereviewer" already exists`.

With `slug:` declared and `version` raised:

- a draft is updated in place (`--force` is needed only to overwrite the same
  version);
- a **published** artifact cannot change at a version it already published, and
  a new version of it must be published as it is recorded:

```text
✗ CodeReviewer is published at 1.0.0; recording 1.1.0 publishes it. Rerun with --publish.
```

```bash
pcl registry create reviewer.pcl --publish
```

```text
Recording CodeReviewer 1.1.0 (was 1.0.0)...
✓ Artifact published successfully
```

When the file is inside a project whose `pcl.json` declares `main` or an entry
point list, only an entry point may be published, and the `dependencies` and
`peerDependencies` of that `pcl.json` are frozen with the version — see
[the build system](../BUILD-SYSTEM.md#pcl-entry-points).

---

## 3. Find artifacts

```bash
pcl registry list
pcl registry list --type persona --sort downloads --order desc
pcl registry search security
pcl registry search reviewer --field name
pcl registry info codereviewer --show-source
pcl registry info codereviewer --artifact-version 1.0.0
```

- **`list`** shows every live artifact, drafts included. `--published`,
  `--include-deleted` and `--include-yanked` change what it covers.
- **`search`** ranks **published** artifacts only, most relevant first: a draft
  is never found. `--field` limits the match to `name`, `description`, `tags`,
  `skills`, `keywords` or `source` (repeatable; by default all but `source`).
  How words match on each backend is in
  [the command reference](../reference/COMMANDS.md#the-shell-command-line).
- **`info`** takes an id or a slug; `--artifact-version` shows one recorded
  version (not `--version`, which prints `pcl`'s own).

Every listing takes `-f json`, `yaml`, `table` (default), `list` or `pretty`.
With `json` or `yaml`, stdout holds the document alone and progress goes to
stderr, so the output can be piped.

---

## 4. Publish, withdraw, delete

```bash
pcl registry publish codereviewer
pcl registry yank codereviewer@1.0.0 --reason "superseded by 1.1.0"
pcl registry yank codereviewer@1.0.0 --unyank
pcl registry delete codereviewer
pcl registry restore codereviewer
pcl registry delete codereviewer --purge --force
```

- **`publish`** records the current version as a published snapshot. A
  published version never changes; republishing it is refused without
  `--force`.
- **`yank`** withdraws a published version from new installs and keeps it
  readable: `pcl install` never resolves a range to it and refuses it named
  exactly, while a `pcl-lock.json` that already pins it still installs it, with
  a warning. `list` and `search` leave out an artifact whose current version is
  yanked unless `--include-yanked` is given.
- **`delete`** is a soft delete, undone by `restore`. `--purge` deletes for
  good; `--force` skips the confirmation.

---

## 5. Install into a project

A project's `pcl.json` names the artifacts it depends on by name or slug, with
a version range:

```json
{
  "name": "consumer",
  "version": "1.0.0",
  "dependencies": { "codereviewer": "^1.0.0" }
}
```

```bash
pcl install
```

```text
✓ codereviewer@1.1.0

Installation: 1 succeeded, 0 failed
✓ Updated pcl-lock.json
```

`pcl install` resolves against the configured default registry, only among
published, non-yanked versions; writes each package to
`pcl_modules/<name>/` (its source and a `pcl.json`); and records the version and
the SHA-256 of its source in `pcl-lock.json`, which later installs verify.
Ranges, the lock, drafts (`--env`, `--allow-unpublished`) and dependency
resolution are described in [the build system](../BUILD-SYSTEM.md#package-management).

Skills have their own installer, `pcl skill install`, which writes to
`.claude/skills/` — see [the skills CLI](../skills/CLI-USAGE.md). Remote skills
composed by `skills: [ … ]` come from the registry named by `pcl.json`'s
`skillSources`, a separate opt-in described in
[the skills guide](../skills/SKILLS_INTEGRATION_GUIDE.md).

---

## 6. Share and back up a registry

**In a repository.** A JSON-file registry is one file you can commit:

```bash
pcl registry init --backend json-file --db ./.pcl/registry.json --scope local
```

`init` stores the path **absolute** in `.pcl/config.json`. Before committing
that configuration for others, replace it with a relative path: a relative
`filePath` in a configuration file is resolved against the folder that holds the
file, so `"filePath": "registry.json"` means `.pcl/registry.json` on every
machine. The registry file also holds the registry's audit trail, whose entries
name the operating-system user each command ran as (`local:<user>`); commit it
knowing that.

**Between backends.** `export` and `import` move a whole registry, from and to
any backend:

```bash
pcl registry export backup.json --include-versions --pretty
pcl registry import backup.json --db ./other/registry.json
```

`--db` reads or writes a JSON-file registry directly instead of a configured
backend. `import` adds the exported artifacts and keeps their ids, so a
`pcl-lock.json` that recorded `resolved: registry:<id>` still names them. An id
the target already holds is reported as a duplicate and not imported, unless
`--merge` (overwrite it with the exported copy) or `--skip-duplicates` (skip it
without an error) is given. Nothing already in the target is removed.

---

## 7. Administration

These act on the shared store `pcl serve http` serves. The CLI always acts as
`local:<os user>`, an administrator of the registry: whoever can open the
storage could change it directly anyway.

| Command                                                              | Does                                                                                                             |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `pcl registry org show <org>` / `org set <org> <id>...`              | Who may publish under `@org/`. The first skill published under an organisation claims it                         |
| `pcl registry account list` / `account delete <id>`                  | The HTTP server's accounts; deleting one moves the artifacts it owns (`--reassign-to`)                           |
| `pcl registry audit list` / `audit purge`                            | The audit trail, newest first, and removal past the retention window (`auditRetentionDays`, default 90)          |
| `pcl registry report list` / `report resolve <id>` / `report forget` | Abuse reports filed over HTTP; resolving one changes nothing about the artifact (withdraw a version with `yank`) |

What each records and keeps is in [the API reference](../api/REGISTRY-SYSTEM.md#audit-trail).

---

## 8. An external search engine: Elasticsearch, OpenSearch or Meilisearch

By default `search` uses the backend's own full-text index. To answer it from
an external engine instead, add a `search` entry to the registry
configuration. `type` is `elasticsearch`, `opensearch` or `meilisearch`:

```json
{
  "registry": {
    "search": {
      "type": "opensearch",
      "node": "https://search.internal:9200",
      "index": "pcl-artifacts"
    }
  }
}
```

| `type`          | Package to install               | Credentials (environment only)                                                           |
| --------------- | -------------------------------- | ---------------------------------------------------------------------------------------- |
| `elasticsearch` | `@elastic/elasticsearch`         | `PCL_REGISTRY_ES_API_KEY`, or `PCL_REGISTRY_ES_USERNAME` with `PCL_REGISTRY_ES_PASSWORD` |
| `opensearch`    | `@opensearch-project/opensearch` | `PCL_REGISTRY_OPENSEARCH_USERNAME` with `PCL_REGISTRY_OPENSEARCH_PASSWORD` (HTTP basic)  |
| `meilisearch`   | `meilisearch`                    | `PCL_REGISTRY_MEILISEARCH_API_KEY`                                                       |

Each engine reads only its own variables: a credential is never sent to a
server of another kind. Credentials never go in the file — a key such as
`apiKey`, `masterKey` or `password`, or a URL with `user:password@`, is
refused. `node` must be `https://` (`http://` only to a loopback host).
`index` defaults to `pcl-artifacts`. When the engine is configured and
unusable — package missing, server unreachable, index not created by PCL —
commands fail instead of falling back to the native search. After adopting
it, build its index from the registry once:

```bash
pcl registry reindex
```

Until that has run, and whenever a write could not reach the index, searches
are refused with `SEARCH_INDEX_NOT_BUILT` rather than answered from an index
out of step with the registry.

**Elasticsearch and OpenSearch** behave the same way: the configured `index`
is an alias PCL creates, over an index on PCL's mapping; `reindex` builds a
fresh index and switches the alias in one step. An existing index of that
name that is not PCL's alias is refused — delete it first. OpenSearch has no
API keys; Amazon OpenSearch Service's AWS request signing is not supported.

**Meilisearch** keeps a small second index, `<index>__pcl_state`, recording
that the artefact index was built by PCL and is in step. `reindex` fills a
fresh index and swaps it in atomically. An existing index of the configured
name without that state is refused — delete it first. The API key needs the
`indexes.*`, `documents.*`, `settings.*`, `search` and `tasks.get` actions.
Two differences from the other engines:

- A fuzzy search (`fuzzy=true` over HTTP, `criteria.fuzzy` in the API) is
  refused: Meilisearch's typo tolerance is a setting of the whole index, so
  PCL keeps it off, and every other search matches exactly as on the other
  engines.
- A count beyond 10 000 matches is refused (Meilisearch stops counting
  exactly there), and a filter value holding `"`, `\` or a control character
  is refused rather than escaped.

**What has been verified.** Each engine is tested against a mocked client.
A live suite exists for each, run only when `PCL_TEST_ELASTICSEARCH_URL`,
`PCL_TEST_OPENSEARCH_URL` or `PCL_TEST_MEILISEARCH_URL` names a server, and
none of the three has yet run against a real server. See
[the API reference](../api/REGISTRY-SYSTEM.md#what-is-implemented-as-of-this-verification).

---

## Troubleshooting

**`A global configuration already exists. Use --force to overwrite.`** — `init`
does not replace a configuration silently; pass `--force`, or use
`--scope local` for a project registry.

**`Artifact with slug "…" already exists`** — the file was already recorded and
does not declare `slug:`. Add `slug: "<the slug>"` to record a new version.

**`search` finds nothing** — it only searches published artifacts; `list` shows
drafts.

**`The registry backend … is unreachable: it did not connect`** — the backend
did not connect. The driver's own message is not printed, because for a network
backend it can carry a connection string; check the configuration and that the
server is running. A **JSON-file registry that is not valid JSON** gives this
same message: the file is left as it is, never replaced. Restore it from version
control or an `export`, or move it aside — a missing file is created empty by the
next command.
