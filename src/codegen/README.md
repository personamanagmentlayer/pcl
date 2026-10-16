# src/codegen

> Final compiler phase: `AST.Program` to one of five targets — system prompt, TypeScript, JSON, YAML, Markdown — plus prompt-localization and token-estimation helpers.

## Role in the pipeline

Fourth and last compiler phase. Does not execute anything; it emits text. For the `prompt` target it is also the thing a host embeds directly into a model call, so correctness here is user-visible in the literal words a persona receives. JSON/YAML emission is lossless by delegating to the loader's own document writer (`src/loader/writer.ts`) rather than keeping a second, independently-drifting mapping — see `src/codegen/index.ts:19-20`.

## Entry points

`src/codegen/index.ts`: `generate(program, options)` is the dispatcher over `GeneratorOptions.target` (`'prompt' | 'typescript' | 'json' | 'yaml' | 'markdown'`); `generatePrompt`, `generateTeamPrompt`, `generateJSON`, `generateYAML`, `generateTypeScript`, `generateMarkdown` are the five target-specific generators `generate` dispatches to and that a caller can also call directly. `collectGenerationContext` builds the shared `GenerationContext` (skills, fragments, provider bindings) consumed by all five. `src/codegen/prompt-enhancements.ts` is re-exported wholesale (`export * from './prompt-enhancements.js'` at `src/codegen/index.ts:4695`): `getLocalizations`, `estimateTokenCount`, `countTokensBySection`, `optimizePromptLength`.

## Consumed by

`src/cli/commands/build.ts`, `src/cli/index.ts`, `src/commands/families/state.ts`, `src/index.ts` (re-exports the whole module), and — for the runtime's own prompt construction — `src/runtime/capabilities.ts` and `src/eval/harness.ts` import from `runtime/capabilities.ts`'s own re-export path, not directly; the runtime's live prompt assembly is a separate code path from this directory's `generatePrompt` (see Invariants).

## Depends on

`src/ast`, `src/loader/writer.ts` (shared JSON/YAML native-object mapping — `capabilityToNative`, `expressionToPlain`, `personaToNative`), the `yaml` npm package for YAML stringification, and `src/compose/persona-inheritance.ts` for effective-persona resolution (composed fragments, interfaces, inherited constraints). No dependency on `src/runtime` or `src/semantic` beyond type-only AST shapes — correct direction, since codegen runs after semantic analysis has already validated the program.

## Key files

| file                     | lines | what it does                                                                                                                                                                                                                           |
| ------------------------ | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.ts`               | 4695  | `generate` dispatcher; the five target generators; `collectGenerationContext`; persona/team/skill/workflow emission logic shared across targets (notably `addPersona`, which delegates to the loader's writer for lossless JSON/YAML). |
| `prompt-enhancements.ts` | 616   | Prompt localization tables (`PromptLocalizations`, `getLocalizations`) and token-budget helpers (`estimateTokenCount`, `countTokensBySection`, `optimizePromptLength`) used when assembling a prompt target under a length constraint. |

## Declared but unconsumed

None found (checked 2026-10-11) — every exported generator and helper has a consumer, either in `src/` or in the extensive round-trip test suite below.

## Published surface

The whole module is a build entry point and an `./codegen` exports subpath (`dist/codegen/index.js`), and is also re-exported wholesale from `src/index.ts` (the `.` entry). This is one of the most directly consumer-facing modules in the published package.

## Tests

`tests/codegen/*`: `bound-constraint.test.ts`, `codegen.test.ts`, `codegen-edge-cases.test.ts`, `declared-capabilities.test.ts`, `document-fixed-point.test.ts` (JSON/YAML round-trip to a fixed point via the loader), `effective-persona.test.ts`, `governed-workflow-codegen.test.ts`, `prompt-enhancements.test.ts`, `target-coverage.test.ts` (exercises all five targets), `team-order-and-attribution.test.ts`, `workflow-operators.test.ts`.

## Invariants and gotchas

- `generate` with `target: 'prompt'` **refuses** a program containing more than one persona rather than silently returning the first one's prompt or concatenating them (`src/codegen/index.ts:4644-4654`). A concatenation of two system prompts is not a system prompt; the caller is told to use the call that does what they actually want. Do not "fix" an ambiguous-program error here by picking one persona — that is the exact regression this refusal exists to prevent.
- A composed fragment's constraints must appear in the `prompt` target's output (`src/codegen/index.ts:1101-1103`, ADR-009 D4) — omitting them was a real defect (`--target prompt` silently dropped sentences a required fragment contributed). When adding a new emission path, check that fragment constraints flow through it.
- JSON/YAML emission for a persona delegates to `src/loader/writer.ts`'s `personaToNative` rather than a second, codegen-local mapping (`src/codegen/index.ts:1536-1541`, `src/codegen/index.ts:2609`). A previous emitter carried a fixed subset of fields and silently dropped `verify`, `on_violation`, `tier` and the ARAL sections — tolerable while those formats were output-only, a silent data-loss bug the moment they became valid inputs to the loader (ADR-006). Any new persona field must be added to the writer's mapping, not to a codegen-local one.
- `extends`, `implements` and `requires` are written as structure (not a flattened copy of the resolved parent) so the document loader can read them back and reproduce the same effective persona (ADR-010) — see `src/codegen/index.ts:1546-1548`.
- The generated document and the executing prompt can diverge for a persona's declared skills: codegen (via `collectGenerationContext`) emits all three `SkillBlock` item kinds (`StringSkill`, declared skill blocks, inline capability skills), while the semantic analyzer and the runtime only read `StringSkill` (`src/semantic/index.ts:1558`, `src/runtime/index.ts:5551`). This directory is not where that gap originates, but any change here that increases the divergence between "what the document says" and "what the runtime does" should be treated as making a known defect worse, not as a new feature.
