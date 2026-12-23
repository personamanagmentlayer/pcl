# PCL Registry - Quick Reference

One page of `pcl registry` commands. The explanations — what each step does,
what it refuses, how versions and installs work — are in
[the registry guide](../guides/REGISTRY-USAGE.md); every option is in
`pcl registry --help`.

## Set up

```bash
pcl registry init --backend json-file
pcl registry init --backend json-file --db ./.pcl/registry.json --scope local
pcl registry init --backend sqlite --db ./registry.db
pcl registry init --backend postgres --host localhost --database pcl --user pcl_user
pcl registry init --backend mongodb --uri mongodb://localhost:27017 --database pcl
```

| Backend     | Extra package           | Persists between commands                                     |
| ----------- | ----------------------- | ------------------------------------------------------------- |
| `json-file` | none                    | yes, one file (default `~/.pcl/registry.json`)                |
| `memory`    | none                    | **no** — each command is a new process                        |
| `sqlite`    | `better-sqlite3`        | yes, one file (default `~/.pcl/registry.db`)                  |
| `postgres`  | `pg`, and a server      | yes; apply `scripts/migrations/postgresql/` through 019 first |
| `mongodb`   | `mongodb`, and a server | yes                                                           |

Database passwords come from `PCL_REGISTRY_PASSWORD`, never from an option or
the configuration file. `--backend <name>` on every other command is a name
from the configuration (`init` creates `local`, the default, and `memory`).

## Record and version

```bash
pcl registry create reviewer.pcl
pcl registry create reviewer.pcl --dry-run
pcl registry create reviewer.pcl --publish
pcl registry create reviewer.pcl --force
```

A new version needs `slug:` and a raised `version:` in the file; a new version
of a published artifact needs `--publish`. `--force` overwrites a draft at the
same version.

## Find

```bash
pcl registry list
pcl registry list --type persona --sort downloads --order desc
pcl registry list --include-deleted --include-yanked
pcl registry search "code review"
pcl registry search reviewer --field name
pcl registry info codereviewer --show-source
pcl registry info codereviewer --artifact-version 1.0.0
```

`search` covers published artifacts only. Output: `-f table` (default), `json`,
`yaml`, `list`, `pretty`.

## Publish, withdraw, delete

```bash
pcl registry publish codereviewer
pcl registry yank codereviewer@1.0.0 --reason "superseded"
pcl registry yank codereviewer@1.0.0 --unyank
pcl registry delete codereviewer
pcl registry restore codereviewer
pcl registry delete codereviewer --purge --force
```

## Move a registry

```bash
pcl registry export backup.json --include-versions --pretty
pcl registry export backup.json.gz --compress
pcl registry import backup.json --merge
pcl registry import backup.json --db ./other/registry.json --skip-duplicates
```

## Administer

```bash
pcl registry org show @acme
pcl registry org set @acme local:ada local:bob
pcl registry account list
pcl registry audit list --limit 20
pcl registry report list --status open
pcl registry reindex
```

## Install what you published

```bash
pcl install
pcl install codereviewer@1.1.0 --save
```

See [the build system](../BUILD-SYSTEM.md#package-management) for `pcl.json`,
`pcl-lock.json` and version ranges.
