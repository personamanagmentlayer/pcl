# src/build

> Package-manifest validation/merging, semver-range satisfaction, and dependency-graph resolution for PCL's own package format (`PCLPackage`/`PCLLockFile`) — the machinery behind `pcl init`, `pcl build` and `pcl install`.

## Role in the pipeline

Off to the side of the compiler: this is package-management support, not language processing. `package-format.ts` defines what a PCL package manifest looks like; `semver-range.ts` and `dependency-resolver.ts` are what `pcl install` uses to resolve a dependency tree against version constraints.

## Entry points

`package-format.ts`: `PCLPackage`/`PCLLockFile`/`BuildConfig`/`BuildTarget`, `DEFAULT_PACKAGE`, `validatePackage`, `mergePackages`. `semver-range.ts`: `parseVersion`, `compareVersions`, `parseRange`, `satisfies`, `maxSatisfying`, `InvalidRangeError`. `dependency-resolver.ts`: `resolveDependencies`, `checkDependencyConflicts`, `validateDependencyTree`, `calculateInstallOrder`, `UnresolvableDependencyError`, and the `VersionSource` interface a caller supplies to look up available versions.

## Consumed by

`package-format.ts`: `src/cli/commands/{build,init,install}.ts`, `src/commands/families/state.ts`. `semver-range.ts`: `src/cli/commands/install.ts`. `dependency-resolver.ts`: `src/cli/registry-version-source.ts` (which supplies the `VersionSource` implementation `resolveDependencies` needs).

## Depends on

Nothing outside itself and `src/types` implicitly through shared primitives. No dependency on `src/registry`, `src/ast` or any compiler phase — `VersionSource` is an interface the caller (`cli/registry-version-source.ts`) implements against the registry, keeping this directory itself registry-agnostic.

## Key files

| file                     | lines | what it does                                                                                                                                                                                        |
| ------------------------ | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `package-format.ts`      | 224   | The `PCLPackage` manifest shape, `validatePackage` (structural + semantic checks on a manifest), `mergePackages` (combining a base manifest with overrides), `DEFAULT_PACKAGE`.                     |
| `semver-range.ts`        | 233   | A self-contained semver-range implementation: parsing, comparison, range satisfaction (`satisfies`), and picking the best match from a candidate list (`maxSatisfying`).                            |
| `dependency-resolver.ts` | 410   | Dependency-graph resolution: builds a `DependencyTree` from a package's declared dependencies and a supplied `VersionSource`, detects conflicts, validates the tree, and computes an install order. |

## Declared but unconsumed

None of the exports are unreferenced (checked 2026-10-11) — every public function has a CLI consumer. The gap is in test coverage, not wiring: `validatePackage`, `mergePackages` and `DEFAULT_PACKAGE` have **no** direct test anywhere in `tests/` (checked 2026-10-11 — no `tests/build/package-format.test.ts` and no other test file imports these three names), unlike `semver-range.ts` (`tests/build/semver-range.test.ts`) and `dependency-resolver.ts` (`tests/build/dependency-tree.test.ts`), which are both directly tested.

## Published surface

Not independently published: no exports subpath, not a `tsup` build entry. Reachable only as source bundled into `cli`.

## Tests

`tests/build/dependency-tree.test.ts`, `tests/build/semver-range.test.ts`. No test file exercises `package-format.ts` directly — its behavior is currently verified only indirectly, through whatever `cli/commands/{build,init,install}.ts` tests happen to exercise the manifest path.

## Invariants and gotchas

- `dependency-resolver.ts` takes its version-lookup capability as an injected `VersionSource` rather than depending on `src/registry` directly — do not short-circuit this by importing the registry here; a new consumer with a different version source (e.g. a different registry backend) should be able to implement `VersionSource` without this directory changing.
- `package-format.ts`'s `validatePackage` and `mergePackages` have no dedicated test. Before relying on either's correctness for a new feature, write the missing test rather than assuming existing CLI integration tests cover the cases that matter (manifest merge precedence, validation error messages, etc.).
