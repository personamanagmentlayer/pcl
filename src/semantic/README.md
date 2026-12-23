# src/semantic

> Type checker, symbol table, scope management, and the ARAL-aware enforcement/carriage classification for persona declarations.

## Role in the pipeline

Third compiler phase: semantic analysis. Walks the AST, resolves names and scopes, checks types (`TypeChecker`), resolves persona inheritance and interfaces via `src/compose/persona-inheritance.ts`, and — through `aral-persona.ts` — determines for each declared key whether it is **applied** (enforced by the runtime), **published** (surfaced in output but not enforced) or merely **carried** (transported without being read by anything). This applied/carried split is the thing `pcl explain` reports per key and the thing `docs/` must never flatten into a blanket "supported."

## Entry points

`src/semantic/index.ts`: `analyze(program, options?)` (not shown above the fold but the conventional entry — see `SemanticAnalyzer` class), `SemanticAnalyzer`, the `Type` hierarchy (`PrimitiveType`, `ObjectType`, `UnionType`, `PersonaType`, `TeamType`, `WorkflowType`, `SkillType`, etc.), `TypeChecker`, `SymbolTable`/`Scope`/`Symbol`, and `AnalysisResult`. `src/semantic/aral-persona.ts`: `ARAL_PERSONA_SECTIONS`, `ARAL_ENUMS`, `ARAL_REQUIRED_METADATA`, `extractAralEnforcement`, `unreadableAppliedKeys`, `aralKeyStatus`, `isAralSection`, `isAralDiscriminator`.

## Consumed by

`src/compose/persona-inheritance.ts` (imports `extractAralEnforcement` and the Aral constraint types), `src/loader/{persona-builder,writer}.ts`, `src/runtime/{capabilities,index}.ts`, `src/cli/commands/{check,run,session,sign}.ts`, `src/commands/families/{ecosystem,orchestration}.ts`, `src/eval/harness.ts`, `src/lsp/{document-manager,symbol-index,types}.ts`, and `src/index.ts` (re-exports `analyze`, `SemanticAnalyzer`, and the `ConstraintExpression`/`PersonaType`/`Type` type-only exports).

## Depends on

`src/ast` (the nodes it walks), `src/types` (`Result`, `PCLError`, `Span`), and its own sibling `src/semantic/aral-persona.ts`. No dependency on `src/codegen`, `src/runtime` or `src/loader` — correct direction.

## Key files

| file                    | lines | what it does                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.ts`              | 6312  | `Type` class hierarchy and `TypeChecker`; `SymbolTable`/`Scope`/`Symbol`; `SemanticAnalyzer` (the bulk of the file — persona/team/workflow/skill validation, constraint-field tracking, diagnostics emission).                                                                                                                                                                                        |
| `aral-persona.ts`       | 658   | ARAL section/discriminator/enum tables; `extractAralEnforcement` (reads a persona's declared `verify`/tool-policy constraints into a structured `AralEnforcement`); `unreadableAppliedKeys` and `aralKeyStatus` (the applied/published/carried classification itself).                                                                                                                                |
| `imperative-surface.ts` | 300   | ADR-025 D2: `findImperativeConstructs` walks every node of a program and returns each outermost construct the grammar parses and nothing consumes (`try`, `if`/`for` statements, functions, assignments, ternaries, index access, `let`…) with its span, reason and declarative replacement; `isRefusedImperative` lets inference and the workflow-condition check skip what is already refused.      |
| `loop-iterable.ts`      | 195   | `loop … for` against a workflow's declared input: `loopsFedByWorkflowInput` (the `for` loops whose incoming value is the run's checked input, following the executor's data flow), `iterableType` / `iterableSource` (the type and text of `input`, `result` or a field chain, read on the shared `InputType` of `workflowInputReader`), `admitsList`. Consumed by `checkForIterable` (`E_TYPE_001`). |

## Declared but unconsumed

None at the export level (checked 2026-10-11) — every exported type and function here has a consumer. The `skills { }` gap once described here is closed: the analyzer, the runtime and every target read a skill item through `AST.skillItemName()`, and the third item kind, `@lib::review`, is refused at parse (E_SEMANTIC_128, ADR-039) instead of being skipped by everyone. The five forms ADR-039 refuses are found by `src/compose/refused-forms.ts`, which the analyzer turns into E_SEMANTIC_124…128 and `Runtime.load` and the targets turn into a thrown refusal.

## Published surface

`analyze` and `SemanticAnalyzer` are re-exported from `src/index.ts` (the `.` entry) along with the `ConstraintExpression`/`PersonaType`/`Type` types; the full module is also reachable via the `./semantic` exports subpath (`dist/semantic/index.js`). `src/semantic/index.ts` imports `aral-persona.ts`'s functions and tables for internal use only — it contains no `export … from './aral-persona'` re-export (checked 2026-10-11), so none of `ARAL_PERSONA_SECTIONS`, `ARAL_ENUMS`, `ARAL_REQUIRED_METADATA`, `extractAralEnforcement`, `unreadableAppliedKeys`, `aralKeyStatus`, `isAralSection` or `isAralDiscriminator` is reachable by a consumer of the published package at all, through either the `.` entry or the `./semantic` subpath. They are visible only to other `src/` modules that import `../semantic/aral-persona` directly and get bundled at build time (`compose`, `loader/persona-builder.ts`, `loader/writer.ts`, `runtime/capabilities.ts`, `runtime/index.ts`).

## Tests

`tests/semantic/*`: `imperative-surface-refused.test.ts`, `aral-persona.test.ts`, `aral-unreadable-keys.test.ts`, `constraint-binding.test.ts`, `constraint-verification.test.ts`, `declared-capabilities.test.ts`, `governed-workflows.test.ts`, `loop-control.test.ts`, `persona-contract.test.ts`, `persona-inheritance.test.ts`, `persona-properties.test.ts`, `persona-providers.test.ts`, `semantic-edge-cases.test.ts`, `team-diagnostics.test.ts`, `workflow-iteration-bounds.test.ts`, `workflow-loop-diagnostics.test.ts`, `workflow-for-input-and-composition-cycles.test.ts`.

## Invariants and gotchas

- A property read by a `verify` constraint must be tracked as "read" even when the runtime does not itself read it — otherwise the analyzer would wrongly report it as an unused/unread field (`src/semantic/index.ts:1540-1551`, the `constrainedFields` set). Breaking this produces false "unread property" diagnostics on perfectly legitimate constraint-only usage.
- Silent degradation on a type-checking failure is explicitly refused as a defect class here (`src/semantic/index.ts:3253`) — a type error must surface as a diagnostic, never as a fallback to `any` or a swallowed exception.
- `aral-persona.ts`'s `SectionStatus` (`'applied' | 'published' | 'carried'`) is the vocabulary `pcl explain` and any documentation must use verbatim when describing what PCL does with a declared key — flattening it to a blanket "supported" is the exact failure mode this project's documentation discipline exists to prevent.
- ARAL conformance: PCL implements ARAL-shaped persona sections for its own semantics but claims **no ARAL conformance profile** (ADR-004 + Amendment A1, ARAL-CF-003 forbids partial conformance). Nothing in this module or its documentation may imply otherwise.
