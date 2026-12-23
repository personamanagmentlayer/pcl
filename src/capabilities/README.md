# src/capabilities

> Where a declared capability's **shape** meets the project code that honours it (ADR-026 D4, D6, D7): a declared name becomes one file in the project's implementation folder, and that file becomes a `CapabilityHandler` — an in-process ESM module or a subprocess speaking one JSON-over-stdio protocol.

## Role in the pipeline

Not a compiler phase and not the runtime. `capability` and `fn` declare a signature (ADR-013, ADR-026 D1–D3); the runtime validates arguments before an invocation and the result after it (`validateShape`), applies the tool policy, bounds the rounds and delimits the result. What it never did was find the implementation: `RuntimeConfig.capabilities` was wired by hand by the host. This module is the second provenance ADR-026 D4 adds — the **project**, read off the disk by the CLI — and it converges on the same `ReadonlyMap<string, CapabilityHandler>`.

Two consumers, two moments:

- **compile time** — the semantic analyzer asks an injected `CapabilityImplementationResolver` (`src/types`) whether a `fn` is implemented, and refuses it with `E_SEMANTIC_061` when it is not (D5). `implementationsFrom` builds that resolver for a file's directory; the analyzer itself never touches the disk.
- **run time** — `pcl run` and `pcl session` call `openProjectCapabilities` (`src/cli/utils/project-capabilities.ts`), which loads the implementations and unions them with the host's handlers. **The library never reads the disk on its own**: an embedding host passes `createRuntime({ capabilities })` and decides what may run.

`pcl eval` resolves (D5 still applies — a replay describes a file that must exist) but never **invokes**: its results stay scripted (ADR-013 D9, ADR-026 D8), so a replay stays offline, keyless and deterministic.

## Merge strategies share the folder (ADR-028)

A team's `merge: custom(Name)` names a strategy implemented here exactly as a `fn` is: same folder, same suffixes, same confinement, same ambiguity refusal, same handler map. The analyzer refuses a strategy without exactly one implementation with `E_SEMANTIC_080`; `pcl run` loads the strategies a program names beside its capabilities and nothing else; the runtime calls the handler with `{ team, strategy, responses, absent }` and validates `{ content, attribution }` (`src/runtime/custom-merge.ts`). One name carries one role: a strategy may not also be a declared capability (`E_SEMANTIC_081`).

## Entry points

| export                                                               | file                   | what it decides                                                                        |
| -------------------------------------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------- |
| `ProjectCapabilityResolver`, `createProjectCapabilityResolver(from)` | `project-resolver.ts`  | declared name → file(s), confined; `null` outside a project                            |
| `resolveImplementationDir(root)`                                     | `project-resolver.ts`  | the folder: `capabilities/`, or `capabilities.dir` from `pcl.json`, inside the project |
| `implementationsFrom(directory)`                                     | `analysis-resolver.ts` | what the analyzer is told: a resolver, none, or the manifest's error                   |
| `loadEsmCapability(name, file)`                                      | `esm-loader.ts`        | `.ts` / `.js` / `.mjs` → handler; every defect at load                                 |
| `readSubprocessDescriptor`, `createSubprocessCapability`             | `subprocess.ts`        | `<Name>.cap.json` → bounded stdio handler                                              |
| `loadProjectCapabilities`, `unionCapabilities`                       | `load.ts`              | the folder → the handler map; collisions refused                                       |
| `declaredCapabilityNames(program)`                                   | `declared-names.ts`    | which names a program declares, after `fn` desugaring                                  |
| `declaredMergeStrategyNames(program)`                                | `declared-names.ts`    | which strategies a program's `merge: custom(Name)` names (ADR-028)                     |
| `CapabilityImplementationError`                                      | `errors.ts`            | one closed taxonomy of load refusals and invocation failures                           |

## Consumed by

- `src/cli/utils/project-capabilities.ts` — the one CLI path from disk to handler map, called by `src/cli/commands/run.ts` and `src/cli/commands/session.ts`.
- `analysis-resolver.ts` (`implementationsFrom`) — imported directly by every surface that analyses a file from a place: `src/cli/commands/{build,check,run,session,sign}.ts`, `src/commands/families/{ecosystem,orchestration}.ts`, `src/eval/harness.ts`, `src/loader/hot-reload.ts`, `src/lsp/document-manager.ts`.

## Depends on

`src/types` (`CapabilityImplementationResolver`, `CAPABILITY_IMPLEMENTATION_DIR`), `src/runtime/capabilities` (the `CapabilityHandler` type only), `src/runtime/gates` (`sanitizeUntrustedText`, for stderr and a reported error), `src/ast` (the `Program` type), `src/compose/capability-desugar` (so a `fn` counts as a declaration), `src/build/package-format` (the `PCLPackage` manifest type) and `src/cli/config/project-root` (`findProjectRoot`).

The last one points from a library module into `src/cli`. It is a read-only filesystem walk with no CLI state, but it means `src/loader`, `src/lsp` and `src/eval` now reach `src/cli/config` transitively through `implementationsFrom`. Moving `project-root.ts` out of `src/cli` is a structural decision for the software-architect, not something this module should do on its own.

## The security conditions of ADR-026, and where each is enforced

The Security Analyst approved ADR-026 under four conditions, with a veto if any is missing. Each is enforced in code here and pinned by a test in `tests/capabilities/`:

| condition                                                                                                                                                                                                                                                                                                                                                                                                                                               | enforced in                                              | test                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **No `.pcl` string in a path** (D4). The folder comes from the manifest, never the `.pcl`; the file is the implementation key plus a fixed suffix list — `name`, or `Owner::name` → `<Owner>/<name>` for an interface's `fn` and an override (ADR-040); each segment that is not `^[A-Za-z_][A-Za-z0-9_]*$`, or is a Windows device name, is refused before any filesystem call. An owner folder is an exact entry whose real path stays in the folder. | `ProjectCapabilityResolver.requireKey`                   | `project-resolver.test.ts` — `../secret`, `a/b`, `a\b`, `""`, … refused with `invalid-name` while a real file sits where the traversal would land |
| **Confinement after the real path** (D7). A file whose real path (symlinks followed) leaves the folder is refused; so is a folder whose real path leaves the project; `capabilities.dir` may not be absolute or climb out.                                                                                                                                                                                                                              | `resolve`, `resolveImplementationDir`                    | `project-resolver.test.ts` — `D7:` block (skipped cleanly where the host refuses symlinks)                                                        |
| **`argv` is an array, no shell** (D6). `run` must be a non-empty array of non-empty strings; `spawn(executable, argv, { shell: false })`.                                                                                                                                                                                                                                                                                                               | `readSubprocessDescriptor`, `createSubprocessCapability` | `subprocess.test.ts` — `a; echo pwned`, `$(id)`, `%PATH% & ver` reach the child literally                                                         |
| **Minimal, explicit environment** (D6). Never `process.env`: only `PATH` (POSIX) or a short platform list (Windows), plus the descriptor's own `env`.                                                                                                                                                                                                                                                                                                   | `PLATFORM_ENV_ALLOWLIST`                                 | `subprocess.test.ts` — a `PCL_TEST_SECRET` set in the parent is not seen by the child                                                             |

On Windows, libuv adds `HOMEDRIVE`, `HOMEPATH`, `LOGONSERVER`, `USERDOMAIN`, `USERNAME` and `USERPROFILE` to **every** child, even one spawned with an empty environment (probed 2026-10-17, Node 26.8.1). They identify the user and carry no credential, and `spawn` offers no way to withhold them; the test's allowlist names them explicitly rather than hiding them.

Beyond the four conditions, the protocol is **bounded twice** — time (default 30 s, ceiling 10 min) and stdout size (default 1 MiB, ceiling 16 MiB) — and a bound reached kills the process (SIGTERM, then SIGKILL after a 2 s grace). Every failure is classified (`timeout`, `output-too-large`, `exit-code`, `unparsable-output`, `reported-failure`, `cancelled`, `spawn-failed`), names the capability, and never carries the process's stdout; `stderr` is sanitized, logged through a required callback, and never read as a result. The caller's `AbortSignal` kills the process. The returned value still crosses `validateShape`: the project is trusted to run, not to return the declared shape.

## Tests

`tests/capabilities/` — one file per source file, plus `project-capabilities.test.ts` for the CLI helper. Everything runs against real temporary directories and real `node` child processes (`process.execPath`); nothing is mocked, because a mocked `existsSync` or `spawn` agrees with any theory.

One POSIX-only test (a child that ignores SIGTERM is SIGKILLed after the grace period) is skipped on Windows, where `kill('SIGTERM')` is already `TerminateProcess`.

## Invariants and gotchas

- **Exactly one file per name.** Two (`analyze.ts` and `analyze.cap.json`) are both returned by `resolve` and refused by the analyzer and by `loadProjectCapabilities` — never arbitrated. A project handler and a host handler of the same name are refused the same way by `unionCapabilities`.
- **Names match exactly**, case included, against the folder's directory entries. On Windows and macOS a stat-based lookup found `Analyze.mjs` for a declared `analyze`; the same project then passed D5 on one machine and failed it on Linux.
- **Every top-level file with a known suffix is an implementation** when no names are given (`pcl session`, whose files load after the runtime exists). A helper script for a `.cap.json` — say `scan.mjs` next to `scan.cap.json` — would be loaded as an ESM implementation and refused for lack of a default export, or collide as an ambiguity. Shared code and subprocess scripts belong in a **subfolder** (`capabilities/bin/`, `capabilities/lib/`), which no folder scan reads. An owner's folder (`capabilities/Searchable/`, ADR-040) is read only for the keys a program declares: `pcl run` passes them up front, and `pcl session` loads them with `loadDeclaredCapabilities` before each file it loads.
- **`.ts` implementations are imported by Node itself.** Under Node 24+ type stripping is on by default and erasable TypeScript loads; under Node `22.13`–`22.17` (inside this package's `engines` range) it needs `--experimental-strip-types`, and without it the import fails at load as `not-a-module` — fail-closed, naming the file. Syntax that is not erasable (`enum`, parameter properties, `namespace`) fails the same way on every version.
- **An imported module stays imported.** ESM caches by URL, so editing an implementation during a `pcl session` takes effect at the next process, not at the next hot reload.
- **Load failures are collected, not thrown one at a time**, and the CLI refuses to start a run while any exists: a broken implementation found mid-run would reach the model as a capability refusal instead of reaching the author as a defect in their file.
