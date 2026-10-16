# src/eval

> Deterministic, offline evaluation harness: parses and analyzes a PCL program, runs it through a scripted provider and scripted verifiers, and reports outcome, persona invocations, tokens (cache included), cost, retries, escalations and gate results — with no network access and no wall-clock waits.

## Role in the pipeline

Sits above the full compiler+runtime stack as a test-harness consumer: it calls `parse`, `analyze`, and `createRuntime` itself, end to end, the way a real host would, but substitutes a scripted provider for a live model so results are exactly reproducible. Reports carry no timestamps or run identifiers, so two runs of the same suite produce byte-identical JSON — this is the property `pcl eval` and `eval suite run` (see `src/commands/families/ecosystem.ts`) depend on for CI-grade determinism.

## Entry points

`src/eval/index.ts`: `runEvalCase`/`runEvalSuite` (the two execution entry points), `EvalCase`/`EvalSuite`/`EvalReport`/`EvalExpectations` (the input/output shapes), `ScriptedProvider`/`Script`/`ScriptedTurn` (the deterministic provider substitute), `loadEvalSuite`/`parseEvalSuite`/`EvalSuiteError` (suite-file loading).

## Consumed by

`src/cli/commands/eval.ts` (the `pcl eval` command), `src/commands/families/ecosystem.ts` (the `eval suite ...` command family, including its watch mode).

## Depends on

`src/parser` (`parse`), `src/semantic` (`analyze`), `src/runtime` (`createRuntime`, `PersonaInstance`, `TeamInstance`, `WorkflowExecutor`, `RuntimeEvent`, `TierModels`, and the gate/verifier types from `runtime/gates`), `src/types` (`PersonaTier`). This is the one module outside `src/runtime` itself that touches the full pipeline end to end.

## Key files

| file                   | lines | what it does                                                                                                                                                                                                                                               |
| ---------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `harness.ts`           | 607   | `runEvalCase`/`runEvalSuite` — parses, analyzes, constructs a runtime, drives execution with retry delays recorded rather than slept and fixed jitter, and collects the `EvalReport` (outcome, token totals including cache, cost, gate results).          |
| `scripted-provider.ts` | 292   | `ScriptedProvider implements AIProvider` — returns pre-scripted turns keyed by persona rather than calling a real model; `estimateTokens` for offline token accounting; `RecordedRequest` captures what the harness sent, for assertions on request shape. |
| `suite.ts`             | 205   | `loadEvalSuite`/`parseEvalSuite` — reads an eval-suite file (JSON) from disk into the `EvalSuite` shape `harness.ts` consumes; `EvalSuiteError` for malformed suite files.                                                                                 |
| `index.ts`             | 28    | Pure re-export surface.                                                                                                                                                                                                                                    |

## Declared but unconsumed

None found (checked 2026-10-11) — every exported function and type is consumed by the CLI or the `eval` command family.

## Published surface

A `tsup` build entry and `./eval` exports subpath (`dist/eval/index.js`). Not re-exported from the `.` entry. A package consumer who wants to run a PCL program deterministically offline (e.g. in their own CI) imports `pcl-lite/eval` directly.

## Tests

`tests/eval/harness.test.ts` covers `runEvalCase`/`runEvalSuite` directly; `tests/commands/ecosystem.test.ts` exercises the `eval suite ...` command family built on top of this module.

## Invariants and gotchas

- Determinism is the entire point: no network access, no wall-clock sleeps (retry/backoff delays are recorded as data, not actually waited out), fixed jitter, and reports with no timestamps or run identifiers (`src/eval/harness.ts:9-13`). Any change that introduces real time, real randomness, or a real network call into this path breaks the "two runs produce identical JSON" guarantee the harness exists to provide — treat that as a regression, not a minor behavior change.
- `ScriptedProvider` is keyed per persona (`Script = Readonly<Record<string, readonly ScriptedTurn[]>>`) — a suite that does not script a turn for a persona the workflow actually invokes should fail loudly (check the harness's behavior on an exhausted or missing script) rather than falling back to a default response that would mask a workflow bug.
- Because this module drives the full `parse` → `analyze` → `createRuntime` pipeline for real, a bug introduced anywhere in those three phases will usually surface here first, in a way that looks like an eval-harness failure. Check the pipeline phase before assuming the harness itself regressed.
