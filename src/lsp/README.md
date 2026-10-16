# src/lsp

> The PCL Language Server (`vscode-languageserver` protocol): completion, hover, diagnostics, formatting, rename, definition/references, document symbols. 27 files; six of them (the `skill-*` providers plus the module's own `index.ts`) are not wired into the server that actually runs.

## Role in the pipeline

Editor tooling, not part of the compile/execute pipeline — it calls `src/loader`'s `parseSource` and `src/semantic`'s `analyze` per document edit and turns the results into LSP notifications/responses. Published as its own binary (`pcl-lsp`), independent of the `pcl` CLI.

## Entry points

`src/lsp/server.ts`: `PCLLanguageServer`, and the script entry that starts it (the `pcl-lsp` bin target). It statically imports the providers it actually wires up: `capabilities`, `code-actions`, `completion`, `connection`, `definition`, `diagnostics`, `document-manager`, `document-symbols`, `formatting`, `hover`, `references`, `rename`, `types`.

## Consumed by

Nothing in `src/` imports this module — it is a leaf, reached only by running the `pcl-lsp` binary directly (there is no `pcl lsp` subcommand on the `pcl` CLI; checked `src/cli/index.ts` 2026-10-11). Internally, `server.ts`'s thirteen direct imports pull in the rest of the directory transitively: `completion.ts` → `completion-items.ts` → `completion-types.ts`/`keywords.ts`/`snippets.ts`; `hover.ts` → `hover-docs.ts`/`keywords.ts`/`symbol-index.ts`; `diagnostics.ts` → `error-converter.ts`; `document-manager.ts` → `document-cache.ts`; `definition.ts`/`document-symbols.ts` → `symbol-index.ts`.

## Depends on

`src/loader` (document parsing for all four formats), `src/semantic` (`analyze`, `SymbolTable`, `AnalysisResult`), `src/parser` (`parse`, used directly by `code-actions.ts` and `rename.ts`), `src/ast`, `src/types`, `src/lexer` (`KEYWORDS`/`RESERVED`, checked for drift — see `src/lexer/README.md`), and `src/skills` (via the six files listed below, which the running server does not currently load).

## Key files

Grouped by concern:

| group                                   | files                                                                                                                                                                                          | notes                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Server + protocol**                   | `server.ts` (308), `connection.ts` (24), `capabilities.ts` (126), `types.ts` (68)                                                                                                              | The process entry, the `vscode-languageserver` connection wrapper, and the capabilities the server advertises.                                                                                                                                                                                                                                                                |
| **Document lifecycle**                  | `document-manager.ts` (224), `document-cache.ts` (109)                                                                                                                                         | Tracks open documents, debounced reparse/reanalyze, cached `AnalysisResult` per document.                                                                                                                                                                                                                                                                                     |
| **Completion**                          | `completion.ts` (225), `completion-items.ts` (328), `completion-types.ts` (122), `keywords.ts` (366), `snippets.ts` (244)                                                                      | `keywords.ts` is checked against `src/lexer`'s `KEYWORDS`/`RESERVED` by `tests/lsp/vocabulary-agreement.test.ts` so the two never drift apart.                                                                                                                                                                                                                                |
| **Hover / diagnostics / symbols**       | `hover.ts` (260), `hover-docs.ts` (135), `diagnostics.ts` (162), `error-converter.ts` (87), `document-symbols.ts` (113), `symbol-index.ts` (104), `definition.ts` (105), `references.ts` (116) | `error-converter.ts` turns a `PCLError` into an LSP `Diagnostic`; `symbol-index.ts` is the shared lookup `definition.ts`, `document-symbols.ts` and `hover.ts` all query rather than each walking the AST themselves.                                                                                                                                                         |
| **Editing**                             | `formatting.ts` (100), `rename.ts` (761), `code-actions.ts` (810)                                                                                                                              | `rename.ts` and `code-actions.ts` both parse directly via `src/parser`, independent of `document-manager.ts`'s cached analysis, where a rename/fix needs a fresh tree.                                                                                                                                                                                                        |
| **Skill-aware providers (unreachable)** | `skill-completions.ts` (380), `skill-diagnostics.ts` (333), `skill-hover.ts` (141), `skill-integration.ts` (379), `skill-navigation.ts` (327)                                                  | Each is a complete provider over `src/skills` (SKILL.md completion, diagnostics, hover docs, go-to-definition into a skill file) and each has its own test (`tests/lsp/skill-*.test.ts`), but none is imported by `server.ts` — the running language server does not offer skill-aware completion, diagnostics, hover or navigation despite all four being fully implemented. |
| **Module re-export (unreachable)**      | `index.ts` (25)                                                                                                                                                                                | Not imported by `server.ts` or anything else in `src/`; the module has no public re-export surface that is actually used.                                                                                                                                                                                                                                                     |

## Declared but unconsumed

`index.ts` and all five `skill-*.ts` files (checked 2026-10-11 via `node C:/tmp/who.mjs lsp` and a direct check of `server.ts`'s import list) — six complete, individually-tested providers with no path from the running `pcl-lsp` process to any of them. This is the same shape of gap as `src/skills/runtime-integration.ts` (see `src/skills/README.md`): skill-awareness was built for the language server and never wired into the server's own startup. Wiring these in (adding the five providers to `server.ts`'s construction, and deciding what `index.ts` should re-export if anything) is the natural next step, not a speculative one — the code and its tests already exist.

## Published surface

A `tsup` build entry and the `pcl-lsp` bin entry (`package.json`'s `bin["pcl-lsp"]` → `dist/lsp/server.js`) — reachable by running the installed binary, independent of the `exports` map (there is no `./lsp` subpath, so a package consumer cannot `import 'pcl-lite/lsp'`; they can only run `pcl-lsp`).

## Tests

`tests/lsp/*`: one file per provider (`code-actions`, `completion`, `completion-items`, `formatting`, `keywords`, `rename`, `snippets`), plus `document-lifecycle.test.ts`, `esm-discipline.test.ts`, `import-test.test.ts`, `server-protocol.test.ts`, `language-surface.test.ts`, `vocabulary-agreement.test.ts`, `stdlib-skills.test.ts`, and the five `skill-*.test.ts` files that exercise the unreachable skill providers directly (proving they work in isolation, not that the server offers them).

## Invariants and gotchas

- `keywords.ts` must track `src/lexer`'s `KEYWORDS`/`RESERVED` exactly — `tests/lsp/vocabulary-agreement.test.ts` fails the build if they drift, which is the point: a keyword the lexer accepts but the LSP doesn't know about (or vice versa) is a user-visible inconsistency between "what highlights as a keyword" and "what actually is one."
- `rename.ts` and `code-actions.ts` deliberately re-parse via `src/parser` rather than trusting `document-manager.ts`'s cached `AnalysisResult`, because a rename/fix operation needs a tree guaranteed fresh at the moment of the edit, not the last-debounced one.
- A `const` case in `document-symbols.ts` was dead until 2026-10-04 (per the file's own comment) — when touching symbol-kind switches in this directory, check for other cases that look handled but are unreachable from the actual AST shapes the analyzer produces.
- The five `skill-*` providers and `index.ts` are fully built and tested but not wired into `server.ts` — do not assume a user running `pcl-lsp` gets skill-aware completion, diagnostics, hover or navigation just because the provider files exist and pass their own tests.
