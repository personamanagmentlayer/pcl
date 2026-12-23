# src/types

> Core type vocabulary shared by every compiler phase and the runtime: `Result`, `Position`/`Span`, `PCLError`, `ErrorCode`, and the small set of shared domain types that do not belong to a single phase.

## Role in the pipeline

Sits below everything else. Every phase — lexer, parser, semantic, codegen, loader, runtime — imports from here rather than redefining `Result`, error shapes or source-location types. It is published wholesale as the `./types` package subpath and re-exported from `src/index.ts`, so anything declared here is part of the public API surface, not an implementation detail.

## Entry points

`src/types/index.ts` — a single file, no sub-modules. Key exports: `Result<T, E>` / `Ok` / `Err`, `Position` / `Span`, `PCLError` (interface and constructor function sharing one name), `ErrorCode` (the closed vocabulary of diagnostic codes) and `ErrorCodeType`.

## Consumed by

Nearly every other `src/` directory. Representative call sites: `src/lexer/index.ts:12` (`PCLError`, `Position`, `Result`, `Span`), `src/parser/index.ts:23` (`PCLError`, `Position`, `Result`, `Span`), `src/runtime/index.ts`, `src/semantic/index.ts`, `src/codegen/index.ts`, `src/loader/*`, `src/registry/interfaces.ts`. `node C:/tmp/who.mjs types` lists over 45 importing files across `ast`, `cli`, `codegen`, `commands`, `compose`, `eval`, `lexer`, `loader`, `lsp`, `parser`, `registry`, `runtime`, `semantic`, `skills`.

## Depends on

Nothing in `src/`. This is the dependency root; any import of a sibling module here would be a layering violation (none found — checked 2026-10-11).

## Key files

| file       | lines | what it does                                                                                                                                                                                     |
| ---------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `index.ts` | 746   | `Result`/`Ok`/`Err`; `Position`/`Span`; `PCLError` interface + factory; the closed `ErrorCode` map and `ErrorCodeType`; a handful of shared domain types consumed by signature only (see below). |

## Declared but unconsumed

None found (checked 2026-10-11, via `tests/public-surface.test.ts`'s own importer scan plus a manual read). The file carries a standing comment (`src/types/index.ts:13-28`) documenting that a branded-identifier section (`PersonaId`, `TeamId`, `WorkflowId`, `SkillId`, `SemVer`, `UUID`, four brand constructors, a `Brand` helper) was deleted on 2026-09-30 for having exactly one pair of consumers, both since removed — left as a warning against reinstating unconsumed exports here. `tests/public-surface.test.ts` enforces this for the whole file at test time: on 2026-09-30 it caught 96 of 143 exports with zero importers (a duplicate runtime-state model, a second entity model, duplicate registry/pack/provider subsystems, a second `Option` idiom, six unused utilities) before they could ship. `DurationUnit` is the one deliberate exception, consumed only as the parameter type of `durationToMs` rather than by an `import` statement, and is listed in that test's `INTERNAL_ONLY` set with its reason.

## Published surface

Part of the public package surface twice over: wholesale via `src/index.ts`'s `export * from './types'` (the `.` entry), and directly via the `./types` exports subpath (`dist/types/index.js`, per `package.json`). A consumer of the npm package can import either way.

## Tests

No dedicated `tests/types/` directory. Coverage is indirect — every test file that exercises `Result`, `PCLError` or `ErrorCode` through the phases above exercises this module — plus the direct guard in `tests/public-surface.test.ts`, which specifically targets this file's export list against its importers.

## Invariants and gotchas

- `ErrorCode` is a closed vocabulary. `tests/error-vocabulary.test.ts` (outside this directory but normative for it) requires every diagnostic code ever emitted by the compiler to appear here, and every code here to actually be emitted somewhere — the vocabulary is closed in both directions.
- `PCLError` used to have an open `code: string` (`src/types/index.ts:578` carries the note); a typo in a diagnostic code produced a new, silent, unenforced error class rather than a compile error. It is now constrained to `ErrorCodeType`.
- Do not add a type here speculatively. The file's own comment block and `tests/public-surface.test.ts` both exist specifically to stop that: a type added here without a same-change consumer is counted as a regression of the 2026-09-30 incident, not a placeholder.
- `WorkflowErrorCode` (`src/runtime/workflow/errors.ts`) and the registry's own error codes are deliberately **separate** vocabularies from `ErrorCode` here — see the comment at `src/types/index.ts:390`. Do not assume one subsumes the other.
