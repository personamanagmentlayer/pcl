# src/lexer

> Hand-written tokenizer: source text to a flat `Token[]`, with the keyword/reserved-word tables and operator-precedence helpers the parser depends on.

## Role in the pipeline

First compiler phase: lexical analysis. Takes raw PCL source text and produces tokens; reports lexical errors (unterminated strings, invalid escapes, invalid numeric literals) through the shared `Result<T, PCLError>` from `src/types`. Has no knowledge of grammar — it recognizes tokens, not statements.

## Entry points

`src/lexer/index.ts` — single file. `tokenize(source: string)` is the function callers actually use; `Lexer` is the class it wraps. `TokenType` (enum), `KEYWORDS`/`RESERVED` (sets), `Token`/`createToken`, and the token-classification helpers (`isKeyword`, `isIdentifier`, `isLiteral`, `isBinaryOperator`, `isAssignmentOperator`, `getOperatorPrecedence`) are the pieces the parser imports directly.

## Consumed by

`src/parser/index.ts:14` (`Lexer`, `Token`, `TokenType`, `getOperatorPrecedence`, `isAssignmentOperator`, `isIdentifier`), `src/cli/index.ts`, `src/commands/index.ts`, `src/commands/parse.ts`, and `src/index.ts` (re-exports `Lexer`, `tokenize`, `TokenType`). Also exercised directly by `tests/pcl.test.ts` and the LSP vocabulary-agreement tests (`tests/lsp/language-surface.test.ts`, `tests/lsp/vocabulary-agreement.test.ts`), which check the LSP's keyword list against this module's `KEYWORDS`/`RESERVED` tables rather than keeping a second copy.

## Depends on

`src/types` only (`PCLError`, `Position`, `Result`, `Span`, `ErrorCode`, `ErrorCodeType`). Correct layering — no dependency on `parser` or anything above it.

## Key files

| file       | lines | what it does                                                                                                                                                                                                                                                                  |
| ---------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.ts` | 1552  | `TokenType` enum, `KEYWORDS`/`RESERVED` vocabulary sets, `Token` interface, the `Lexer` class (character-by-character scanning, string/number/duration literal recognition, escape-sequence validation), `tokenize`, `tokenStream`, and operator/precedence helper functions. |

## Declared but unconsumed

`tokenStream` (`src/lexer/index.ts:1374`, a generator alternative to `tokenize`) has no consumer anywhere in `src/` or `tests/` (checked 2026-10-11 via `node C:/tmp/who.mjs lexer` and a direct grep for `tokenStream`). Every caller uses `tokenize`, which returns the full array. This is exactly the declared-but-inert pattern the project's own discipline forbids (`.claude/CLAUDE.md`, "No declared-inert surface"); it should gain a consumer (e.g. a streaming mode for the LSP or large-file incremental lexing) or be deleted.

## Published surface

Reachable via `src/index.ts`'s `export { Lexer, tokenize, TokenType } from './lexer'` (the `.` entry) and directly via the `./lexer` exports subpath (`dist/lexer/index.js`). `KEYWORDS`, `RESERVED` and the classification helpers are **not** re-exported from `src/index.ts`, so a package consumer reaching them must import the `./lexer` subpath directly.

## Tests

No dedicated `tests/lexer/` directory. Lexing is exercised end-to-end through `tests/pcl.test.ts` and transitively through every `tests/parser/*` test (a parse failure one layer up is often a lexer behavior being asserted). The keyword/reserved-word tables are checked for drift against the LSP by `tests/lsp/vocabulary-agreement.test.ts`.

## Invariants and gotchas

- Unknown escape sequences are a refusal (`E_PARSE_004`), not a silent pass-through. The comment at `src/lexer/index.ts:19` and the refusal site at `src/lexer/index.ts:1098` document the regression this guards: `\q` used to silently become `q`, so a typo in an escape sequence changed a persona's prompt with nothing reported. `VALID_ESCAPES` (near the top of the file) is the closed list a refusal names.
- A bare number before a duration unit is also refused rather than defaulted — see the parallel note at `src/parser/index.ts:3408` (duration-unit parsing is split between lexer-level literal recognition and parser-level unit binding; a bare number used to be silently read as seconds).
- `KEYWORDS` and `RESERVED` are the single source of truth for what counts as a keyword in PCL. Do not let the LSP (`src/lsp/keywords.ts`) or any other consumer maintain its own copy — `tests/lsp/vocabulary-agreement.test.ts` exists specifically to catch that drift.
