# src/compose

> Two pure resolutions shared by the semantic analyzer, the runtime and all five codegen targets: `resolveEffectivePersona`, what a persona effectively is once its parent and interfaces are taken into account (ADR-010), and `desugarCapabilities`, which turns every `fn` into the capability declaration it means (ADR-026).

## Role in the pipeline

Not a phase of its own — a shared resolution step three different consumers would otherwise each reimplement. Persona inheritance (`extends`), interface implementation (`implements`) and contract binding (`requires`) all converge here into one `EffectivePersona` shape. The module is deliberately pure: every lookup (`PersonaLookup`, `InterfaceLookup`) is supplied by the caller, so there is no I/O, no scope and no runtime state — the analyzer and the runtime cannot disagree about what a declaration means, because they call the same function with the same inputs.

## Entry points

`src/compose/persona-inheritance.ts`: `resolveEffectivePersona(decl, personaLookup, interfaceLookup)` is the one entry point that matters; `effectiveProviders`, `isEnsemble`, `effectiveProperty`, `unboundInheritedContracts`, `checkImplementedInterfaces` are the supporting queries callers run against the resulting `EffectivePersona`.

`src/compose/capability-desugar.ts`: `desugarCapabilities(program, implementations?)` returns the rewritten program and every `FnProblem` (a body, a signature that is not a shape, a collision, a missing or ambiguous implementation). A top-level `fn` becomes a `CapabilityDeclaration` with `spelling: 'fn'`; a persona's `fn` is hoisted before the persona and its name added to that persona's `capabilities: [...]`. `desugarPersona(decl)` applies the same rewrite to a single persona, for a caller that holds no program (the prompt target).

## Consumed by

`src/semantic/index.ts` (imports `checkImplementedInterfaces`, `effectiveProperty`, `effectiveProviders`, `isEnsemble`, `resolveEffectivePersona`, `unboundInheritedContracts`, and the `EffectivePersona` type), `src/codegen/index.ts` (effective-persona resolution for prompt/document generation), `src/runtime/index.ts` (same resolution at execution time), and `src/cli/commands/sign.ts`.

`desugarCapabilities` is called by `src/semantic/index.ts` (before the first pass, with the project resolver, so it is the one place `fn` diagnostics come from), `src/runtime/index.ts` (`load`, failing closed on a structural problem), every program-level entry of `src/codegen/index.ts` and `collectGenerationContext`, `src/loader/hot-reload.ts`, `src/cli/commands/sign.ts` and `src/capabilities/declared-names.ts`. `desugarPersona` is called by `generatePrompt` and `generateTeamPrompt`.

## Depends on

`src/ast` (the declarations it resolves), `src/types` (`Span`; and for the rewrite, `CAPABILITY_SCALAR_TYPES` and the `CapabilityImplementationResolver` contract — the resolver is **injected**, so this module never touches a disk), and `src/semantic/aral-persona.ts` (`extractAralEnforcement` and the `AralConstraint`/`AralEnforcement`/`AralToolPolicy` types, for carrying a persona's ARAL-shaped enforcement through inheritance). This is the one place `src/compose` reaches into `src/semantic` — acceptable because `aral-persona.ts` has no dependency back on this module, so there is no cycle.

## Key files

| file                     | lines | what it does                                                                                                                                                                                                                                       |
| ------------------------ | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `capability-desugar.ts`  | 850   | `fn` → `CapabilityDeclaration` (ADR-026 D1–D3): signature to input/output shapes through `type` aliases, persona hoisting and grant, `export` wrappers, collision and implementation checks returned as data. Idempotent, never mutates its input. |
| `persona-inheritance.ts` | 712   | `EffectivePersona` and the problem-reporting types (`InheritanceProblem`, `InterfaceProblem`); `resolveEffectivePersona` (parent-chain walk, member merging, contract binding); the query functions consumers run against the result.              |

## Declared but unconsumed

None found (checked 2026-10-11) — `ownContractNames` is exported but used only internally by `resolveEffectivePersona` itself (`src/compose/persona-inheritance.ts:452`), which is a legitimate internal-helper export pattern (consistent with the rest of this module's style of exporting its own building blocks), not a dead one; every other export has an external consumer.

## Published surface

Not independently published: no `package.json` exports subpath, not a `tsup` build entry. Reachable only as source bundled into whichever build entry pulls it in transitively (`runtime`, `codegen`, the main `.` entry, `cli`) — a package consumer cannot `import 'pcl-lite/compose'`.

## Tests

`tests/compose/capability-desugar.test.ts` holds every rule of the `fn` rewrite on the pure function. Persona inheritance has no dedicated test file: it is covered through the three consumers' own suites: `tests/semantic/persona-inheritance.test.ts`, `tests/runtime/inheritance.test.ts`, `tests/runtime/inheritance-swap.test.ts`, `tests/loader/hot-reload-inheritance.test.ts`. The lack of a direct unit-test directory for a module this central is worth flagging to the test-authoring persona rather than silently accepting — the function is exercised only through its callers' scenarios, not against its own input space directly.

## Invariants and gotchas

- This is the **single** resolution path for "what is a persona, given its parent and interfaces" (ADR-010 D7) — do not let the semantic analyzer, runtime or codegen grow their own second implementation. The comment at the top of the file (`src/compose/persona-inheritance.ts:1-13`) names the regression this prevents: a previous state had three merge implementations, and the one that got forgotten was always a target — concretely, `pcl gen --target prompt` once omitted composed fragments that the runtime included.
- Purity is load-bearing, not a style preference: every lookup is a function parameter, never a closure over module state or a direct AST/registry traversal. Adding a cache or memoization inside this module would need to preserve that callers supply fresh lookups and get consistent results — do not reach for module-level mutable state to "speed it up."
- `desugarCapabilities` is the **single** reading of `fn` (ADR-026 D2): no consumer may branch on `CapabilityDeclaration.spelling` for behaviour — it exists for diagnostics only. After the rewrite no `FunctionDeclaration` and no persona `MethodDeclaration` remains, which is why the analyzer, the runtime and the targets carry no `fn` code of their own.
- `unboundInheritedContracts` exists to catch a contract (`requires`) that a persona inherited but never bound — an unbound contract failing silently at runtime, rather than being caught here at resolution time, is exactly the defect class this project treats as unacceptable.
