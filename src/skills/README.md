# src/skills

> The Claude Code `SKILL.md` system: loading, compiling, resolving (`@org/package/skill` references), discovery and document formats, plus a context cache. Loader, compiler, discovery, resolver and formats are wired into the CLI and LSP; the context cache is built and tested in isolation. Nothing here writes or rewrites a persona's system prompt (ADR-045).

## Role in the pipeline

Off to the side of the compiler phases — a `SKILL.md` file is a separate artifact format from a `.pcl` persona, resolved and attached by the CLI (`pcl skill ...`) rather than by the parser. A skill's prose reaches a persona's system prompt in exactly one way: `requires(...)` composes the fragment's instructions into the persona's configuration, and `buildSystemPrompt` (`src/runtime/system-prompt.ts`) writes them. Until ADR-045 this directory also held a third prompt builder (`prompt-integration.ts`, `runtime-integration.ts`, `skill-merger.ts`) that no runtime or CLI path called; those files are deleted.

## Entry points

`src/skills/index.ts` re-exports: `parseSkillMd`/`toSkillMd`/`loadSkillFromFile`/`saveSkillToFile` (`skill-loader.ts`), `SkillCompiler` (`skill-compiler.ts`), and `SkillResolver`/`SkillRefType` (`skill-resolver.ts`). Discovery (`skill-discovery.ts`, `findSkillFiles`) and document formats (`skill-formats.ts`) are imported by file path and are not re-exported by `index.ts`.

## Consumed by

`src/cli/commands/skills.ts`, `src/cli/commands/skills/{compile,create,install,lint,optimize,publish,search,test,wizard}.ts`, `src/cli/index.ts` and `src/cli/surface.ts` (type-only, `SkillFormat`), `src/lsp/skill-{completions,diagnostics,hover,navigation}.ts` (the LSP skill providers, themselves not wired into `lsp/server.ts` — see `src/lsp/README.md`).

## Depends on

`src/types`, `src/registry/manager.ts` (type-only, via `skill-resolver.ts`), and — for `skill-formats.ts` only — `src/ast`, `src/compose/loaded-program`, `src/lexer`, `src/parser` and `src/semantic` (it reads a `.pcl` file declaring a skill). No dependency on `src/runtime` since ADR-045 deleted `runtime-integration.ts`.

## Key files

| group                                   | files                                                | notes                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Live: loading + compilation**         | `skill-loader.ts`, `skill-compiler.ts`               | `SKILL.md` parse/serialize (the Claude Code writer, `toSkillMd`, and the Agent Skills rules, `agentSkillsProblems`) and validation+hashing+metadata; the two most externally-consumed files in the directory.                                                                                                                                                                                                             |
| **Live: document formats**              | `skill-formats.ts`                                   | `writeSkill(skill, 'claude-code' \| 'agentskills' \| 'pcl')`, each writer returning the fields its format has no spelling for, and `readPclSkill`/`loadSkillDocument`, which read a `.pcl` file declaring one skill. Not re-exported by `index.ts` and loaded lazily by `pcl skill export`: it imports the parser and the analyzer. Tests: `tests/skills/skill-formats.test.ts` (golden files in `tests/skills/golden/`). |
| **Live: discovery + resolution**        | `skill-discovery.ts`, `skill-resolver.ts`            | Finding skills on disk and resolving `@org/package/skill` references against `src/registry`.                                                                                                                                                                                                                                                                                                                              |

## Declared but unconsumed

`skill-context.ts` (`SkillContext`, lazy loading and caching) was deleted on 2026-12-08 with ADR-045: once the runtime integration that constructed it was gone, its only consumer was its own test.

## Published surface

Not independently published: no `./skills` exports subpath (so `@pcl/sdk/skills` does not resolve), not a `tsup` build entry. Reachable only as source bundled into `cli` and `lsp`.

## Tests

`tests/skills/*`: `skill-compiler.test.ts`, `skill-discovery.test.ts`, `skill-formats.test.ts`, `skill-loader.test.ts`/`.mjs`, `skill-resolver.test.ts`, `stdlib-resolution.test.ts`, plus `simple-skill-test.mjs`/`skill-parsing.test.mjs`. `skill-integration.test.ts`, `skill-merger.test.ts` and `skill-context.test.ts` were deleted with the code they tested.

## Invariants and gotchas

- This directory's loader/compiler/discovery/resolver half is what `pcl skill compile|lint|optimize|publish|test|wizard` and the LSP's skill providers run on. Every module left in it has a consumer.
- Do not add prompt assembly here. A skill's instructions are composed through `requires(...)` (`composeFragments`, `src/runtime/persona-config.ts`) and written by the one builder; a module in this directory that formats or merges prompt text recreates the third builder ADR-045 deleted.
- `skill-resolver.ts` depends on `src/registry/manager.ts` directly (not through `src/registry/index.ts`'s public surface) — be aware of that when reasoning about the registry's public API versus what this module actually reaches into.
