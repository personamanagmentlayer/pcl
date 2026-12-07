# src/skills

> The Claude Code `SKILL.md` system: loading, compiling, resolving (`@org/package/skill` references), merging, and provider-specific prompt formatting. One half (loader/compiler/discovery/resolver) is wired into the CLI and LSP; the other half (prompt integration, context management, runtime integration) is built and tested in isolation but has no path into an actual persona execution.

## Role in the pipeline

Off to the side of the compiler phases — a `SKILL.md` file is a separate artifact format from a `.pcl` persona, resolved and attached by the CLI (`pcl skill ...`) rather than by the parser. The directory's own header (`src/skills/index.ts:6-13`) describes a complete pipeline: loading, compilation, merging, resolution, prompt integration, context management, and **runtime integration (persona execution)** — the last of which is the piece with no caller.

## Entry points

`src/skills/index.ts` re-exports the whole module. The live half: `parseSkillMd`/`toSkillMd`/`loadSkillFromFile`/`saveSkillToFile` (`skill-loader.ts`), `SkillCompiler` (`skill-compiler.ts`), skill discovery (`skill-discovery.ts`), and `@org/package/skill` reference resolution (`skill-resolver.ts`). The built-but-unwired half: `PromptIntegration`/`PromptProvider`/`PromptSection` (`prompt-integration.ts`), `SkillContext` (`skill-context.ts`), `SkillMerger`/`ConflictStrategy`/`ProviderFormat` (`skill-merger.ts`), and the runtime-integration entry point itself (`runtime-integration.ts`).

## Consumed by

The live half, externally: `src/cli/commands/skills.ts`, `src/cli/commands/skills/{compile,create,install,lint,optimize,publish,search,test,wizard}.ts`, `src/lsp/skill-{completions,diagnostics,hover,navigation}.ts` (the LSP skill providers that are themselves not wired into `lsp/server.ts` — see `src/lsp/README.md`). The built-but-unwired half, externally: **nothing** (checked 2026-10-11). `prompt-integration.ts`, `skill-context.ts` and `skill-merger.ts` are consumed only by `runtime-integration.ts` and by `src/skills/index.ts`'s wholesale re-export; `runtime-integration.ts` itself — despite importing `src/runtime/index.ts` directly to do real work — has zero consumers anywhere in `src/`.

## Depends on

`src/types`, `src/runtime/index.ts` (type-only and value imports, via `runtime-integration.ts`), `src/registry/manager.ts` (via `skill-resolver.ts`). No dependency on the compiler phases — skills are a document format parsed independently of `.pcl` grammar.

## Key files

| group                                                   | files                                                    | notes                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Live: loading + compilation**                         | `skill-loader.ts`, `skill-compiler.ts`                   | `SKILL.md` parse/serialize (the Claude Code writer, `toSkillMd`, and the Agent Skills rules, `agentSkillsProblems`) and validation+hashing+metadata; the two most externally-consumed files in the directory.                                                                                                                                                                                                             |
| **Live: document formats**                              | `skill-formats.ts`                                       | `writeSkill(skill, 'claude-code' \| 'agentskills' \| 'pcl')`, each writer returning the fields its format has no spelling for, and `readPclSkill`/`loadSkillDocument`, which read a `.pcl` file declaring one skill. Not re-exported by `index.ts` and loaded lazily by `pcl skill export`: it imports the parser and the analyzer. Tests: `tests/skills/skill-formats.test.ts` (golden files in `tests/skills/golden/`). |
| **Live: discovery + resolution**                        | `skill-discovery.ts` (87), `skill-resolver.ts` (528)     | Finding skills on disk and resolving `@org/package/skill` references against `src/registry`.                                                                                                                                                                                                                                                                                                                              |
| **Built, partially wired: merging + prompt formatting** | `skill-merger.ts` (486), `prompt-integration.ts` (458)   | `SkillMerger` combines multiple skills under a conflict strategy; `PromptIntegration` formats a skill for a specific provider. Both are exercised by `tests/skills/skill-integration.test.ts` and by each other, but have no consumer in `src/cli` or `src/runtime` — nothing in the shipped CLI actually merges skills or formats one for a provider using these classes.                                                |
| **Built, unwired: context + runtime integration**       | `skill-context.ts` (528), `runtime-integration.ts` (291) | `SkillContext` (lazy loading/caching) and the runtime-integration entry point that would attach a persona's resolved skills to its execution — imports `src/runtime/index.ts` directly but is never itself imported, and has no dedicated test file (checked 2026-10-11: `tests/skills/` has no `runtime-integration.test.ts`).                                                                                           |

## Declared but unconsumed

`runtime-integration.ts` has zero consumers anywhere in `src/` or `tests/` (checked 2026-10-11) despite being built directly against `src/runtime`'s real types — this is the file that would make a persona's `skills { }` declarations actually reach the runtime through this subsystem, and it is not called from anywhere. `skill-merger.ts`, `prompt-integration.ts` and `skill-context.ts` are one step less dead (tested via `skill-integration.test.ts` and consumed by `runtime-integration.ts`), but share the same ultimate problem: no path from a real `pcl run` invocation reaches any of the three. This is the same wiring gap documented from the runtime side in `src/runtime/README.md`'s note on `src/semantic/index.ts:1558` and `src/runtime/index.ts:5551`: the runtime's actual skill handling reads only the `StringSkill` AST item kind directly, bypassing this entire subsystem rather than using `SkillContext`/`PromptIntegration`/`SkillMerger` to assemble a persona's effective skill set.

## Published surface

Not independently published: no `./skills` exports subpath, not a `tsup` build entry. Reachable only as source bundled into `cli` and `lsp`.

## Tests

`tests/skills/*`: `skill-compiler.test.ts`, `skill-context.test.ts`, `skill-discovery.test.ts`, `skill-integration.test.ts` (the one file that exercises `SkillMerger` and `PromptIntegration` together), `skill-loader.test.ts`/`.mjs`, `skill-merger.test.ts`, `skill-resolver.test.ts`, `stdlib-resolution.test.ts`, plus `simple-skill-test.mjs`/`skill-parsing.test.mjs`. No test exercises `runtime-integration.ts`.

## Invariants and gotchas

- This directory's loader/compiler/discovery/resolver half is genuinely live — it is what `pcl skill compile|lint|optimize|publish|test|wizard` and the LSP's skill providers run on. Do not assume the whole directory is dead because part of it is; check which file before drawing that conclusion.
- The merger/prompt-integration/context/runtime-integration half is complete code with no caller, not a stub — each class has real logic and (except `runtime-integration.ts`) a direct test. Wiring it in means deciding how a persona's declared skills should flow from `SkillContext`/`SkillMerger`/`PromptIntegration` into what the runtime and semantic analyzer currently do by reading `StringSkill` items directly (`src/semantic/index.ts:1558`, `src/runtime/index.ts:5551`) — these are two competing mechanisms for the same job, and only one of them currently runs.
- `skill-resolver.ts` depends on `src/registry/manager.ts` directly (not through `src/registry/index.ts`'s public surface) — be aware of that when reasoning about the registry's public API versus what this module actually reaches into.
