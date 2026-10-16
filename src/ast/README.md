# src/ast

> AST node interfaces for every PCL construct (persona, team, skill, workflow, command, expression, type) plus a small factory helper object.

## Role in the pipeline

The shape the parser produces and every later phase (semantic, codegen, loader, runtime) consumes. Purely structural — no behavior beyond the `AST` factory helpers at the bottom of the file. Sits directly above `src/types` and is imported by name (`import type * as AST from '../ast'`) throughout the rest of the compiler.

## Entry points

`src/ast/index.ts` — single file. Exports the `Node` union, `ASTNode` base interface, and one interface per construct (`PersonaDeclaration`, `TeamDeclaration`, `WorkflowDeclaration`, `CommandStatement`, `DebugCommand`, `SecurityCommand`, expression and type nodes, etc. — 231 top-level `export interface`/`export type` declarations). The `AST` object at the end provides a handful of node-construction factories (`identifier`, `stringLiteral`, `numberLiteral`, …) used mostly by tests and tooling rather than the parser itself, which constructs node literals directly.

## Consumed by

Essentially every compiler and runtime module. `node C:/tmp/who.mjs ast` lists 38 external importers, including `src/parser/index.ts`, `src/semantic/index.ts`, `src/codegen/index.ts`, `src/compose/persona-inheritance.ts`, `src/loader/*`, `src/runtime/index.ts`, `src/runtime/capabilities.ts`, `src/runtime/providers/declared-{chain,ensemble,route}.ts`, `src/runtime/workflow/{executor,expression-evaluator,policies}.ts`, `src/lsp/{code-actions,rename,types}.ts`, `src/security/signature.ts`, and `src/commands/*`.

## Depends on

`src/types` only (`Span`, `MergeMode`, `HookType`, `ComparisonOp`, `DeclaredBackoffStrategy`). No dependency on `lexer`, `parser` or anything above it in the pipeline — correct direction, since AST nodes must be definable before anything parses into them.

## Key files

| file       | lines | what it does                                                                                                                                                                                                                                                                |
| ---------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.ts` | 2150  | Every AST node interface, grouped by construct (program/statement, expression, declaration — persona/team/skill/workflow/interface/module —, type nodes, command statements including `DebugCommand` and `SecurityCommand`), followed by the `AST` factory-function object. |

## Declared but unconsumed

None found at the interface level (checked 2026-10-11) — every node kind here has a corresponding parser production and at least one semantic/codegen/runtime consumer, since the five targets and the semantic analyzer are driven by exhaustive `kind` switches over this union. The one caveat is at the semantic/runtime boundary, not here: a persona's `skills { }` block parses three item kinds (plain string, declared block, inline capability), all represented in this AST, but `src/semantic/index.ts:1558` and `src/runtime/index.ts:5551` only read the `StringSkill` case — the AST nodes exist and are produced, but two of the three are not read downstream of parsing. See `src/semantic/README.md` and `src/runtime/README.md` for that gap; it is not a defect of this directory, which correctly represents what the grammar accepts.

## Published surface

Reachable two ways: wholesale via `src/index.ts`'s `export * as AST from './ast'` (the `.` entry), and directly via the `./ast` exports subpath (`dist/ast/index.js`).

## Tests

`tests/ast/ast-node-creation.test.ts` covers the `AST` factory object. Node-shape correctness is exercised indirectly and far more thoroughly by `tests/parser/*` (every construct a parser test asserts against is one of these interfaces) and by the codegen round-trip tests in `tests/codegen/*`.

## Invariants and gotchas

- `DebugCommand.action` and `SecurityCommand.action` are deliberately typed identically (`'add' | 'remove' | 'list' | null`) rather than each inventing its own vocabulary for the same three operations — see the comment at `src/ast/index.ts:1917`. Do not add a fourth spelling of this tri-state when adding a new command kind; reuse the existing one.
- This file has no logic to break, but it has a large exhaustiveness surface: every node kind added here obliges a matching arm in the parser, the semantic analyzer, all five codegen targets, and (where the runtime executes it) the runtime — an AST node with no consuming arm anywhere downstream is exactly the "declared but unconsumed" pattern this project treats as a defect, even though the node itself lives in this directory cleanly.
