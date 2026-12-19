# src/codegen

> Final compiler phase: `AST.Program` to one of six targets — system prompt, TypeScript, JavaScript, JSON, YAML, Markdown. The `prompt` target writes the prompt the runtime sends (ADR-045). The JavaScript target is the TypeScript module with its types erased, by the same generator.

## Role in the pipeline

Fourth and last compiler phase. Does not execute anything; it emits text. For the `prompt` target it is also the thing a host embeds directly into a model call, so correctness here is user-visible in the literal words a persona receives. That text is not written here: this phase derives the inputs from the declaration and calls `buildSystemPrompt` (`src/runtime/system-prompt.ts`), the function the runtime calls (ADR-045). JSON/YAML emission is lossless by delegating to the loader's own document writer (`src/loader/writer.ts`) rather than keeping a second, independently-drifting mapping.

## Entry points

`src/codegen/index.ts`: `generate(program, options)` is the dispatcher over `GeneratorOptions.target` (`'prompt' | 'typescript' | 'javascript' | 'json' | 'yaml' | 'markdown'`); `generatePrompt`, `generateJSON`, `generateYAML`, `generateTypeScript`, `generateJavaScript`, `generateMarkdown` are the six target-specific generators `generate` dispatches to and that a caller can also call directly. `generateTypeScript` and `generateJavaScript` are one class, `ModuleGenerator`, in two dialects: every type-level spelling goes through a helper (`ann`, `as`, `generic`, `field`, `typedef`) that writes it in TypeScript and erases it — or moves it into a JSDoc `@typedef`/`@param` — in JavaScript, and the JavaScript module imports only the runtime functions it calls. `tests/codegen/javascript-target.test.ts` holds it to `node --check`, to TypeScript's own erasure of the TypeScript target (token for token), and to the same behaviour against the real runtime. `generatePromptInstances(persona, context?)` returns one `{ key, prompt, template }` per instance (a persona, or each variant of one with identity parameters; a template's holes are typed) and `framedPromptInstance` puts one under its `#` box; `generatePrompt` is the bare text of a single plain instance, else the framed instances joined. There is no `generateTeamPrompt`: a team has no system prompt, and the Markdown target documents it. `collectGenerationContext` builds the shared `GenerationContext` (personas, skills, fragments, approval deciders) consumed by every target. `GeneratorOptions` has `target`, `minify`, `includeComments`, `includeMetadata` and `indentSize`; the prompt functions take no options, and passing an options object as `generatePrompt`'s second argument throws a `TypeError` naming the fix.

## Consumed by

`src/cli/commands/build.ts` (`pcl build -t prompt`: one file per instance, via `generatePromptInstances`), `src/cli/index.ts` (`pcl gen`), `src/cli/surface.ts`, `src/commands/families/state.ts`, `src/index.ts` (re-exports `generate`, the five generators and `generatePromptInstances`). The runtime does not import this directory: both sides import `src/runtime/system-prompt.ts`, so the compiled prompt and the executed prompt are one function (`tests/codegen/compiled-prompt-is-executed.test.ts` compares them byte for byte).

## Depends on

`src/ast`, `src/loader/writer.ts` (shared JSON/YAML native-object mapping — `capabilityToNative`, `expressionToPlain`, `personaToNative`), the `yaml` npm package for YAML stringification, and `src/compose/persona-inheritance.ts` for effective-persona resolution (composed fragments, interfaces, inherited constraints). It imports **pure** runtime modules — `src/runtime/system-prompt.ts` (`buildSystemPrompt`, `offeredCapabilityNames`, `capabilityRoundsOf`), `src/runtime/persona-config.ts` (`declaredPersonaConfig`, `composeFragments`, `withPersonaDefaults`) and `src/runtime/debate.ts` (`debateWorstCaseCalls`) — never `PersonaInstance`, so no I/O, clock or provider is involved. No dependency on `src/semantic`, since codegen runs after semantic analysis has already validated the program.

## Key files

| file       | lines | what it does                                                                                                                                                                                                                           |
| ---------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.ts` | 6136  | `generate` dispatcher; the five target generators; `collectGenerationContext`; persona/team/skill/workflow emission logic shared across targets (notably `addPersona`, which delegates to the loader's writer for lossless JSON/YAML). |

## Declared but unconsumed

None known. `prompt-enhancements.ts` (`getLocalizations`, `PromptLocalizations`, `PromptLanguage`, `estimateTokenCount`, `countTokensBySection`, `optimizePromptLength`, `TokenCounterConfig`, `TokenCount`) was deleted by ADR-045: it localised and budgeted the headings of prompt styles no code executed, and was consumed only by its own test. `GeneratorOptions.provider`, `.language`, `.maxTokens` and `.lineWidth` and the `PromptProvider` type went with it.

## Published surface

The whole module is a build entry point and an `./codegen` exports subpath (`dist/codegen/index.js`), and is also re-exported wholesale from `src/index.ts` (the `.` entry). This is one of the most directly consumer-facing modules in the published package.

## Tests

`tests/codegen/*`: `bound-constraint.test.ts`, `codegen.test.ts`, `codegen-edge-cases.test.ts`, `declared-capabilities.test.ts`, `document-fixed-point.test.ts` (JSON/YAML round-trip to a fixed point via the loader), `effective-persona.test.ts`, `governed-workflow-codegen.test.ts`, `compiled-prompt-is-executed.test.ts` (the compiled prompt equals the one a provider receives, byte for byte), `target-coverage.test.ts` (exercises all five targets), `team-order-and-attribution.test.ts`, `workflow-operators.test.ts`.

## Invariants and gotchas

- **No system-prompt prose lives in this directory.** The sentences a model receives are written once, in `src/runtime/system-prompt.ts` (ADR-045); this phase only derives the inputs (`systemPromptInputFor`) and frames instances. A new prompt section is added there, not here — adding it here recreates the second builder the ADR removed. `tests/codegen/compiled-prompt-is-executed.test.ts` compares the compiled text with what a provider receives, byte for byte.
- A `requires(...)` fragment the program does not declare makes `generatePromptInstances` throw, naming it, rather than returning a prompt without its sentences.
- The Markdown target, not the prompt target, documents what a model never receives: the persona's name, its ancestry and tags, and a team (members, merge mode, debate rounds and worst case).
- `generate` with `target: 'prompt'` **refuses** a program containing more than one persona rather than silently returning the first one's prompt or concatenating them (the `prompt` case of `generate`). A concatenation of two system prompts is not a system prompt; the caller is told to use the call that does what they actually want. Do not "fix" an ambiguous-program error here by picking one persona — that is the exact regression this refusal exists to prevent.
- A composed fragment's constraints must appear in the `prompt` target's output (ADR-009 D4) — omitting them was a real defect (`--target prompt` silently dropped sentences a required fragment contributed). When adding a new emission path, check that fragment constraints flow through it.
- JSON/YAML emission for a persona delegates to `src/loader/writer.ts`'s `personaToNative` rather than a second, codegen-local mapping (`addPersona` in `index.ts`). A previous emitter carried a fixed subset of fields and silently dropped `verify`, `on_violation`, `tier` and the ARAL sections — tolerable while those formats were output-only, a silent data-loss bug the moment they became valid inputs to the loader (ADR-006). Any new persona field must be added to the writer's mapping, not to a codegen-local one.
- `extends`, `implements` and `requires` are written as structure (not a flattened copy of the resolved parent) so the document loader can read them back and reproduce the same effective persona (ADR-010).
- A workflow emitted by the TypeScript/JavaScript targets **has no executor of its own.** `ModuleGenerator` embeds the loaded program once per module (`$pclProgram`, JSON text, file paths removed; a value JSON would alter refuses the generation in `embeddableValue`), and `execute()` loads it into the host's runtime (`$pclLoad`, once per runtime) and delegates to `Runtime.runWorkflow`. Until 2026-12-17 `execute()` was a `// TODO` returning its input. Do not write steps into the generated class: a second executor is a second place for failure policies, gates and bounds to disagree with `pcl run`. `tests/codegen/generated-workflow-execution.test.ts` runs both dialects with a scripted provider and type-checks the TypeScript module against the SDK's `Runtime`.
- Every target reads a skill item through `skillItemName()`, as the analyzer and the runtime do, so the document and the executing prompt agree on skills. Every target also refuses a program carrying a form ADR-039 refuses — through `programAsLoaded` and `desugarPersona` — rather than emitting it with the form dropped.
