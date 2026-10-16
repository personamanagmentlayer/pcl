# src/transactions

> Git-backed transactional isolation for changes a persona produces (ADR-003 D6): a dedicated branch and worktree, gated verification, atomic fast-forward integration, and automatic rollback on failure. Kept deliberately out of the compiler and runtime entry points because it shells out to `git`.

## Role in the pipeline

Off to the side of the compiler pipeline entirely — this is a safety mechanism for a host that lets a persona modify files, not something the compiler or runtime calls during normal execution. It is a standalone capability: isolate a model's file changes in their own branch/worktree, run the host's gates against them, and integrate only on a fast-forward that cannot silently clobber concurrent changes to the base branch.

## Entry points

`src/transactions/index.ts` re-exports everything from `git.ts`: `GitTransaction` (the class — `begin`, commit, integrate, abort), `runInGitTransaction` (the function wrapper that begins, runs a callback, and integrates or rolls back), `parseCheckedOutBranch` (a pure helper that parses `git worktree list --porcelain` output to detect whether the base branch is checked out elsewhere), `GitTransactionError`, and the associated option/state/result types.

## Consumed by

Nothing in `src/` (checked 2026-10-11 via `node C:/tmp/who.mjs transactions` and a direct grep across `src/cli` and `src/commands` for `Transaction`). The only caller anywhere in the repository is its own test file, `tests/transactions/git-transaction.test.ts`. No CLI subcommand (`pcl run`, `pcl session`, or any other) constructs a `GitTransaction` or calls `runInGitTransaction`.

## Depends on

Node's `child_process` (`execFile`, no shell) and `node:fs`/`node:path`. No dependency on `src/runtime`, `src/semantic` or any compiler phase — it operates purely on the file system and git, independent of what produced the changes it isolates.

## Key files

| file       | lines | what it does                                                                                                                                                                                                                                             |
| ---------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `git.ts`   | 546   | `GitTransaction` class (branch/worktree creation, commit, gate-checked integration via atomic ref compare-and-swap, cleanup on failure); `runInGitTransaction`; `parseCheckedOutBranch`; the full set of invariants documented in the file's own header. |
| `index.ts` | 19    | Pure re-export surface.                                                                                                                                                                                                                                  |

## Declared but unconsumed

The entire module, from the perspective of this repository's own code: it is complete, documented, tested, and has **zero callers** in `src/`. It is a `tsup` build entry and has a `./transactions` exports subpath, so it is fully reachable by an external package consumer — the gap is that nothing inside PCL itself (the CLI's `run`/`session` commands, which are the natural place a persona's file changes would need exactly this isolation) wires it in. This is the kind of built-but-unwired capability the project's own discipline treats as a defect to close, not a status quo to document quietly: either a CLI command should construct a `GitTransaction` around persona-driven file changes, or the roadmap should explain why this exists as a library-only primitive for hosts to use themselves.

## Published surface

A `tsup` build entry (`src/transactions/index.ts`) and a `./transactions` exports subpath (`dist/transactions/index.js`) — fully importable by a package consumer, independent of whether PCL's own CLI uses it.

## Tests

`tests/transactions/git-transaction.test.ts` — exercises `GitTransaction.begin`, `runInGitTransaction` (success, failure, and gate-rejection paths), ref-name validation (rejects a branch name shaped like a git option, e.g. `--upload-pack=evil`), and `parseCheckedOutBranch` against literal `git worktree list --porcelain` output. This test suite is the only thing currently exercising the module.

## Invariants and gotchas

- The user's working copy and index are never touched — all work happens in a separate worktree (`src/transactions/git.ts:9-10`).
- Integration is an atomic compare-and-swap of the base branch ref, not a merge commit — if the base moved while the transaction was open, nothing is silently rebased or overwritten; integration is simply refused.
- Integration is also refused when the base branch is checked out in another worktree, because updating its ref there would desynchronize that checkout — the verified branch is kept for a manual merge rather than forcing a stale working copy.
- Repository hooks never run for transaction commits (`core.hooksPath` is not trusted), because the worktree content was produced by a model and could have redirected it.
- `git` is invoked through `execFile` without a shell, and branch/ref names are validated with `git check-ref-format` before use — this is the line that stops a persona-controlled string like `--upload-pack=evil` from being interpreted as a git option instead of a literal name; `tests/transactions/git-transaction.test.ts:210` is the regression test for exactly that.
- Effects outside the repository (API calls sent, messages delivered) are explicitly out of scope and cannot be rolled back by this mechanism (`src/transactions/git.ts:22-23`) — do not represent this module as a general undo facility.
