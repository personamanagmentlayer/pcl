# src/commands

> The PCL command language (ADR-007): `@command`/`/command` statements a user types, parsed once by this module and executed against a live `Runtime`. Separate from the compiler's own command-statement grammar hook in `src/parser`.

## Role in the pipeline

Sits beside the runtime, not inside the compiler's own four phases. `src/parser` delegates command-body parsing here (`parseCommandBody`, via `src/commands/parse.ts`) so the 4700-line grammar file does not grow a second language inside itself. `CommandExecutor` then runs a parsed `CommandStatement` against a `Runtime` instance. The whole module exists under one explicit boundary (ADR-007 D7): PCL never reads commands out of model output — a host parses what a _user_ typed and hands it over; the executor has no wiring to a provider response at all.

## Entry points

`src/commands/index.ts` re-exports: `parseCommand`/`parseCommandBody`/`identifierOf`/`IMPLEMENTED_FAMILIES` (from `parse.ts`), `CommandExecutor`/`SPAWN_LIMITS` (from `executor.ts`), `CommandSession`/`SESSION_LIMITS` (from `session.ts`), `MAX_ROWS`/`MAX_WORKING_ROWS` (from `families/query.ts`, declared in `pql/schema.ts`).

## Consumed by

`src/parser/index.ts` imports `parseCommandBody` directly (the compiler-side hook). `src/runtime/index.ts` imports `CommandExecutor`/`CommandResult` type-only and lazily, specifically so a host that never runs a command pays no cost for the command language (`src/runtime/index.ts:33-35`). `src/cli/commands/session.ts` imports `commands/index.ts` for the REPL and `pcl <command>` wrapper.

## Depends on

`src/ast`, `src/lexer` (`tokenize`, `TokenType`), `src/types`. `executor.ts` additionally depends on `src/runtime` (the `Runtime`/`PersonaInstance`/`TeamInstance` it operates on) and `src/registry/interfaces.ts`.

## Key files

| group                  | files                                                                                                               | notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Grammar + dispatch** | `parse.ts` (2470), `target.ts` (48), `result.ts` (48)                                                               | `parse.ts` is the command-body grammar the parser delegates to; `target.ts` is a declared-once helper for resolving a command's target persona/team, moved out of being a module-private helper inside `parse.ts` so it has one definition rather than risking a second.                                                                                                                                                                                                                                                                                                                                                                                     |
| **Execution**          | `executor.ts` (798), `session.ts` (182)                                                                             | `CommandExecutor` — one executor, three entry points (`Runtime.execute`, `pcl repl`, `pcl <command>`), so no surface can acquire behaviour the others lack; `CommandSession` wraps a `CommandExecutor` for the REPL's session state.                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **PQL (ADR-036)**      | `pql/parse.ts` (1068), `pql/analyze.ts` (981), `pql/execute.ts` (536), `pql/schema.ts` (509), `pql/render.ts` (149) | The query language behind the `query` family, in phases: `parse.ts` is syntax only (and refuses by name every SQL construct PQL does not carry); `analyze.ts` resolves tables, CTEs, aliases, columns, types and JOIN relations against the closed schema before a row is read; `execute.ts` computes the worst-case row bound from table sizes, then evaluates (hash joins, three-valued WHERE, GROUP BY, windows, stable ordering); `schema.ts` is the single declaration of tables, column types, keys, relations and bounds; `render.ts` prints the canonical spelling. `parse.ts` (the command parser) calls `pql/parse.ts` from the same token stream. |
| **Command families**   | `families/{debug,ecosystem,observability,orchestration,query,security,state}.ts`, `families/paths.ts`               | One file per command family (`debug`, `ecosystem`/registry+eval commands, `observability`/events+profiling, `orchestration`/team+workflow, `query`, `security`, `state`/snapshot+persistence); `paths.ts` is a shared path-confinement helper (`confine`) used by `ecosystem.ts`, `orchestration.ts` and `state.ts` so file-path handling in command execution has one guard, not three.                                                                                                                                                                                                                                                                     |

## Declared but unconsumed

None found (checked 2026-10-11) — every family module is imported by `executor.ts`, and `paths.ts`'s `confine` is consumed by the three families that touch the filesystem.

## Published surface

Not independently published: no `package.json` exports subpath, not a `tsup` build entry. Reachable only as source bundled into `cli` (via `session.ts`) and the runtime's lazy `CommandExecutor` import.

## Tests

`tests/commands/*`: `command-language.test.ts`, `coverage.test.ts`, `ecosystem.test.ts`, `observability.test.ts`, `orchestration.test.ts`, `query.test.ts`, `state.test.ts`.

## Invariants and gotchas

- A command may never change a persona's `verify`, `on_violation` or `on_stream` (ADR-007 D7, `src/commands/executor.ts:13-17`). A contract is declared in a file and altered by editing that file — a session must never be able to quietly ungovern a persona. `security allowlist add` is refused for the identical reason: a command may not grant a capability either.
- Every command returns a `CommandResult` saying **what changed**, even when the answer is "nothing" (`src/commands/executor.ts:9-11`) — a command that silently reports generic success on a no-op is how an operator's mental model of a session drifts from its actual state. Do not add a command path that returns success without stating what it did.
- `CommandExecutor` is the **only** executor; `Runtime.execute`, `pcl repl` and `pcl <command>` are thin wrappers over it, not three independent implementations (ADR-007 D2) — a new entry surface must call into the existing executor, never reimplement dispatch.
- `target.ts` exists because a module-private target-resolution helper inside `parse.ts` was found to need a single declaration, not a second one living with whichever family needed it next (`src/commands/target.ts:8`).
- PQL has no unbounded construct (ADR-036): no recursive CTE, a worst-case row bound computed before evaluation (`MAX_WORKING_ROWS`), a result cap refused rather than truncated without `LIMIT` (`MAX_ROWS`), JOINs only along `RELATIONS` in `pql/schema.ts`. A new table goes in `TABLES` with its column types and key, and `tests/commands/query.test.ts` checks every row it produces against them. A SQL construct PQL does not carry is refused in `pql/parse.ts` by name — never parsed and dropped.
- PCL never reads commands out of model output — the executor has no code path that accepts a provider response as a command source. Any change that would let generated text be parsed as a command is a direct violation of ADR-007 D7 and a prompt-injection surface, not a convenience feature.
