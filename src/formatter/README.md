# src/formatter

> A standalone PCL source-code formatter — `format`, `isFormatted`, `getFormattingEdits` — usable from the CLI or programmatically, independent of the LSP's own `formatting.ts`.

## Role in the pipeline

Off to the side of the four compiler phases: it formats source text, it does not compile it. Intended to be callable both from `pcl format` (via `cli/index.ts`'s lazy import) and directly by an embedding host.

## Entry points

`src/formatter/index.ts`: `format(source, options?)` (returns reformatted source text), `isFormatted(source, options?)` (a boolean check used to implement `--check` style behavior without producing a diff), `getFormattingEdits(source, options?)` (returns `FormattingEdit[]` — the edit-list shape an editor integration or the LSP could apply instead of replacing the whole document).

## Consumed by

`src/cli/index.ts` (lazily imported — see `src/cli/README.md`'s note on dynamic subcommand loading) and `src/index.ts` (`export { format, isFormatted, getFormattingEdits } from './formatter'`).

## Depends on

Nothing outside itself — a single self-contained file with no imports from `src/parser`, `src/lexer` or `src/ast`; it appears to re-derive the structure it needs to format directly from source text rather than reusing the compiler's own tokenizer/parser. Confirm this is intentional (a formatter deliberately independent of the parser so it can format slightly-invalid-but-recoverable source) rather than an accidental second lexical pass before extending it.

## Key files

| file       | lines | what it does                                                                                                                                                     |
| ---------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.ts` | 180   | `FormatOptions` (`tabSize`, `insertSpaces`, `maxLineLength`, `trailingComma`, spacing options), `format`, `isFormatted`, `FormattingEdit`, `getFormattingEdits`. |

## Declared but unconsumed

None of the three functions are unreferenced — all are re-exported from `src/index.ts` and reachable from the CLI. The gap is test coverage: **no test file anywhere in `tests/` exercises `format`, `isFormatted` or `getFormattingEdits`** (checked 2026-10-11 — no `tests/formatter/` directory and no test file imports from `'../formatter'` or `'../../src/formatter'`). This is a shipped, publicly re-exported capability with zero automated verification.

## Published surface

`format`, `isFormatted`, `getFormattingEdits` and the `FormatOptions`/`FormattingEdit` types are re-exported from `src/index.ts` (the `.` entry). Not an independent exports subpath or build entry — only reachable through the main package entry or bundled into `cli`.

## Tests

None found (checked 2026-10-11). This is the most significant test-coverage gap found while documenting the tooling layer: a function that round-trips arbitrary PCL source and is part of the main published API surface, with no test asserting it produces correct output, is idempotent (`format(format(x)) === format(x)`), or agrees with `isFormatted`.

## Invariants and gotchas

- There is no reference test proving `format`'s output actually re-parses to the same AST it started from (a fixed-point property the loader's own `writer.ts` enforces for JSON/YAML — see `src/loader/README.md`). Before trusting this module for anything beyond cosmetic whitespace changes, verify that property directly rather than assuming it from the module's name.
- Confirm whether this formatter is meant to converge with, or stay independent of, `src/lsp/formatting.ts` (the LSP's own formatting provider) before changing either — a persona-visible formatting difference between `pcl format` and an editor's format-on-save would be a user-facing inconsistency, and nothing currently guards against that drift.
