# src/grammar

> One file: `pcl.ebnf`, a complete EBNF specification of the PCL grammar, maintained as documentation alongside the hand-written recursive-descent parser in `src/parser` — not as a generator input.

## Role in the pipeline

Reference only. `src/parser/index.ts` is hand-written; nothing in this repository generates a parser, lexer, or any other code from `pcl.ebnf`. The file exists so the grammar has one authoritative written form independent of reading 5298 lines of parser implementation — it is documentation of the language, not a build artifact or a build input.

## Entry points

`src/grammar/pcl.ebnf` — the whole directory.

## Consumed by

No `.ts` file anywhere in `src/` or `tests/` (checked 2026-10-11 — no tool reads this file at build or test time). It is referenced from `docs/`: `docs/api/PARSER-QUICK-REFERENCE.md`, `docs/CLAUDE-QUICK-REFERENCE.md`, `docs/COPILOT-QUICK-REFERENCE.md`, `docs/guides/GRAMMAR-UPDATES.md`, `docs/quickref/QUICKSTART.md`, `docs/reference/SYNTAX.md` — all human-facing documentation.

## Depends on

Nothing — a static text file.

## Key files

| file       | lines | what it does                                                                                                                                                                                                                                                                               |
| ---------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pcl.ebnf` | 1103  | Full EBNF grammar: lexical grammar (comments, identifiers, literals), declarations (persona, team, skill, workflow, interface, module), expressions, statements, command-statement syntax, and a closing "Utilities" section (`qualified_id`, `comparator`, `command_name`/`command_arg`). |

## Declared but unconsumed

Not applicable in the usual sense — this file is meant to be read by humans, not imported by code, so "no `.ts` consumer" is expected rather than a defect. The risk here is different: **staleness**. Because nothing mechanically checks `pcl.ebnf` against `src/parser/index.ts`, a grammar change that lands in the parser (a new keyword, a new block, a changed precedence) has no automated signal telling an author this file now disagrees with the implementation. Any change to `src/parser` or `src/lexer`'s `KEYWORDS`/`RESERVED` tables should be checked against this file by hand until such a check exists.

## Published surface

Published as a raw file: `package.json`'s `files` array includes `src/grammar` directly (alongside `dist`, `docs/examples`, `README.md`, `LICENSE`) — so `pcl.ebnf` ships in the npm package as source, not compiled, independent of the `exports` map (which has no subpath for it; a consumer would read it as a file inside the installed package, not `import` it).

## Tests

None, and none would apply in the usual sense — there is no mechanism in this repository that checks `pcl.ebnf` against the parser's actual accepted grammar. This is worth closing: a grammar-conformance test (generate sentences from the EBNF, or walk the parser's accepted token sequences against it) would catch the staleness risk named above before a document, not a test, catches it.

## Invariants and gotchas

- The file's header dates it 2025-01-15 and version 1.0.0 — check it against the parser's current grammar before citing it as current in any user-facing document; it is not mechanically kept in sync.
- The header's subtitle calls PCL "The World's First Programming Language for AI Persona Management." This is a superlative claim with no verification mechanism and no citation — exactly the kind of unverifiable assertion this project's documentation discipline (`.claude/CLAUDE.md`, the 165-document deletion of 2026-09-25) exists to catch. It should not be repeated in any `docs/` page or external-facing material without a source; if a `docs/` page already repeats it, that page inherited an unverified claim from this file rather than from independent research.
- This file documents syntax, not semantics — it says nothing about which declared keys are applied versus merely carried (`src/semantic/aral-persona.ts`'s `SectionStatus`). A reader using this file alone to understand "what PCL does" with a construct will not learn the applied/carried distinction; point them at `docs/reference/LANGUAGE.md` and `pcl explain` for that.
