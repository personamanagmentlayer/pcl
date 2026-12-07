# src/cli

> The `pcl` command-line tool: 36 subcommand files dispatched from one entry point, every one of them loaded lazily so `pcl version` does not pull in the whole compiler.

## Role in the pipeline

The primary way a human runs PCL. Not a compiler phase itself — it is the host that calls `parse`/`analyze`/`generate`/`createRuntime` on a user's behalf, with argument parsing, diagnostic formatting and terminal output on top.

## Entry points

`src/cli/index.ts` is the `pcl` bin entry (`package.json`'s `bin.pcl`). It statically imports only `./utils/colors`, `./utils/diagnostics`, `./surface` and `./help` — the last two hold the command-line table and the help texts, and `surface.ts` has nothing but `import type` at its top — and dynamically `await import()`s every subcommand module and every compiler phase (`parser`, `lexer`, `codegen`, `formatter`, `observability/telemetry`) at the moment a specific command actually runs.

## Consumed by

Nothing in `src/` — this is a leaf. Every file under `src/cli/commands/` is consumed exclusively by `src/cli/index.ts`'s dynamic `await import()` dispatch (`node C:/tmp/who.mjs cli` reports "no importer outside module" for all of them, which is expected here: the one consumer, `cli/index.ts`, is itself inside the `cli` directory, so an importer-outside-module scan correctly reports none while the files are very much in active use).

## Depends on

Lazily, on nearly everything: `src/parser`, `src/lexer`, `src/codegen`, `src/loader`, `src/registry`, `src/runtime`, `src/eval`, `src/observability/telemetry`, `src/skills`, `src/security/signature.ts`, `src/formatter`. Statically, almost nothing — by design.

## Key files

Grouped by concern (36 files):

| group                        | files                                                                                                               | notes                                                                                                                                                                                                                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Entry + static utils**     | `index.ts`, `utils/{colors,diagnostics,output,table}.ts`                                                            | `index.ts` maps each command of the table to its handler; `tsc` requires exactly one handler per command (`Record<CommandName, Handler>`).                                                                                                                                                      |
| **Command line**             | `surface.ts`, `help.ts`                                                                                             | `surface.ts`: every command, sub-command, positional argument and option, with its value kind and closed value set, and `parseArgv`, the pure function that reads `argv` against them (refusals exit 2). `help.ts`: what `--help` prints. `src/grammar/commands.ebnf` is their written grammar. |
| **Compiler-facing commands** | `commands/{check,build,run,eval,session,sign}.ts`                                                                   | `check.ts` (parse+analyze), `build.ts` (full codegen), `run.ts` (runtime execution, including wiring the verifiers from `src/verifiers`), `eval.ts` (the eval harness), `session.ts` (REPL / hot-reload / command language), `sign.ts` (persona signing via `src/security/signature.ts`).       |
| **Project scaffolding**      | `commands/{init,install,completion}.ts`, `config/registry.ts`, `registry-version-source.ts`                         | `init.ts`/`install.ts` use `src/build/package-format.ts`; `config/registry.ts`'s `createRegistry`/`createBackend` is the shared registry-client constructor eight `commands/registry/*.ts` files and `install.ts` all call rather than each constructing one.                                   |
| **Registry subcommands**     | `commands/registry/{create,delete,export,import,index,info,init,list,publish,search}.ts`                            | `pcl registry <verb>` — a thin CLI layer over `src/registry`.                                                                                                                                                                                                                                   |
| **Skill subcommands**        | `commands/skills.ts` (814) + `commands/skills/{compile,create,install,lint,optimize,publish,search,test,wizard}.ts` | `pcl skill <verb>` — a thin CLI layer over `src/skills` and `src/registry`.                                                                                                                                                                                                                     |

## Declared but unconsumed

None found (checked 2026-10-11) — every subcommand file is reachable from `cli/index.ts`'s command dispatch, confirmed by direct grep for each `await import(...)` target against the file list.

## Published surface

The `pcl` bin entry (`package.json`'s `bin.pcl` → `dist/cli/index.js`) and a `tsup` build entry. Not an `exports` subpath — a package consumer reaches this only by running the installed binary, not by `import`ing `pcl-lite/cli`.

## Tests

`tests/cli/*`: `tests/cli/commands/*` (one file per major subcommand group) and `tests/cli/{config,utils}/*`. The lazy-loading property itself has a dedicated regression test (referenced in the comment at `src/cli/index.ts:19-26`) asserting `pcl version` does not time out under load — do not reintroduce a static top-level import of the parser/runtime/registry stack without checking that test.

## Invariants and gotchas

- An argument is read by the command it is given to, or refused with exit 2 — never dropped. Adding an option means adding it to `OPTIONS` and to the commands that read it in `surface.ts`, to their usage in `help.ts`, and to `src/grammar/commands.ebnf`; `tests/grammar/commands-ebnf-conformance.test.ts` fails until the four agree, and until the handler reads it is a defect the test cannot see — wire it in the same change.
- Every subcommand module is loaded with `await import()` at the moment it runs, never at the top of `index.ts` (`src/cli/index.ts:19-29`). The regression this prevents is named in the file's own comment: a prior version statically imported the parser, lexer, codegen, loader, registry, runtime and eval harness, so `pcl version` loaded the entire compiler to print a number, and the timing test caught it. Adding a new subcommand means adding a new dynamic import, not a new static one — including when the command language adds a sub-family to an existing file.
- Colour comes from `./utils/colors`, never from a second local colour table (`src/cli/index.ts:269` and the matching notes in `commands/build.ts:23`, `commands/init.ts:16`, `commands/install.ts:21`, `commands/skills.ts:17`). At least four command files previously carried their own ad hoc `color()` with no way to disable it together with the rest; `setColorEnabled` in `utils/colors.ts` is now the single switch (e.g. for `--no-color` or a non-TTY stream) and must stay that way.
- The published CLI version string is read from the package manifest at runtime, not pinned as a source constant (`src/cli/index.ts:34-38`) — a hardcoded copy drifts from what actually shipped, and `pcl --version` is the string a user quotes in a bug report.
- `createRegistry`/`createBackend` in `cli/config/registry.ts` is the one registry-client constructor every `registry` and `skills`/`install` subcommand uses — do not let a new subcommand construct a registry client ad hoc.
- A usage error and a different kind of CLI error used to have two different spellings of "usage error" (`src/cli/index.ts:1011`) — keep exit-code and message vocabulary centralized rather than letting each subcommand invent its own.
