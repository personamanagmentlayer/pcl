# src/loader

> Multi-format front end (ADR-006): turns `.pcl`, `.yaml`, `.yml`, `.json` and `.md` source into the same `AST.Program`, and writes a persona back out to the native document schema. Owns the resolution of `import` (ADR-037) and hot reload.

## Role in the pipeline

Sits beside the parser as an alternate entry into the pipeline. A `.pcl` file goes straight to `src/parser`; the other four formats go through a generic document reader (`document.ts`) and then a format-agnostic builder (`persona-builder.ts`, `capability-builder.ts`, `skill-builder.ts`) that produces the identical AST node shapes the parser would have produced, so every downstream phase — semantic, codegen, runtime — is unaware of which format a persona arrived in. `writer.ts` is the inverse direction: AST back to the plain-object native document schema, shared with `src/codegen` so JSON/YAML emission is a round trip rather than a second, independently-maintained mapping.

## Entry points

`src/loader/index.ts`: `parseSource(source, format, options?)` — the single front door, returning the same `Result<ParseResult, PCLError[]>` every caller already expects from `parse`. Re-exports selected names from the sibling files (`buildPersona`, `buildCapability`, `buildSkill`, `detectSchema`, `toIdentifier`, `splitFrontmatter`, `CAPABILITY_KEYS`, `SKILL_KEYS`, `NATIVE_PERSONA_KEYS`, `HotReloadRefusal` type, among others — see `src/loader/index.ts:300-361` for the exact re-export list). `hot-reload.ts`'s `createHotReloader` is the live-reload entry used by `pcl session`. `program-loader.ts`'s `loadProgramFile(file, source, options?)` loads a file **with everything it imports** (ADR-037): each file parsed and analysed for itself, imports confined to the project, cycles refused, and one merged program — dependencies first, imports removed — for the runtime and the targets.

## Consumed by

`src/cli/commands/{build,check,run,serve,session}.ts`, `pcl gen` (`src/cli/index.ts`), `src/lsp/document-manager.ts` and `hot-reload.ts` load files through `program-loader.ts`; `src/commands/families/{ecosystem,orchestration}.ts` parse through `loader/index.ts` and analyse without a loader, so an `import` there is refused (`E_SEMANTIC_110`); `src/codegen/index.ts` imports `loader/writer.ts` directly for its JSON/YAML emission; `src/cli/commands/session.ts` imports `loader/hot-reload.ts` directly.

## Depends on

`src/parser` (`.pcl` branch), `src/ast`, `src/types`, and `src/semantic/aral-persona.ts` (via `persona-builder.ts` and `writer.ts`, for ARAL section/discriminator tables when reading or writing a manifest-shaped document). `program-loader.ts` and `hot-reload.ts` also depend on `src/semantic` (each file is analysed), `src/capabilities` (the project's implementations, and `confineToProject`, the path confinement shared with capability implementations) and `src/compose/loaded-program.ts`. No dependency on `src/codegen` or `src/runtime` — codegen depends on the loader's writer, not the other way around.

## Key files

| file                                          | lines | what it does                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `document.ts`                                 | 566   | Generic reader for YAML/JSON/Markdown-with-frontmatter into a format-neutral `DocMap`/`DocSeq`/`DocScalarValue` tree; enforces `MAX_DOCUMENT_BYTES` (2 MiB) and `MAX_DOCUMENT_DEPTH` (32); `splitFrontmatter` for `.md` files; YAML aliases are explicitly refused (`ALIASES_SUPPORTED = false`).                                                                                      |
| `persona-builder.ts`                          | 1336  | The largest builder: turns a `DocMap` into `AST.PersonaDeclaration`, dispatching between the native PCL-key schema and the ARAL manifest schema (`detectSchema`); `readSharedBlocks` factors out the header clauses (name, extends, implements) shared with skills; `toIdentifier` is the name-to-identifier normalizer used throughout the builders.                                  |
| `capability-builder.ts`                       | 330   | Builds a capability from a document — its key `name` or `Owner::name` re-homed to an owner the document declares, `spelling: fn` and `owner:` read back (ADR-040); `CAPABILITY_KEYS` is the closed field vocabulary — an unknown key is refused with the message "a capability carries a shape, and nothing that could execute" (`src/loader/capability-builder.ts:82`).               |
| `interface-builder.ts`                        | 200   | Builds an interface from a program document's `interfaces:` map (ADR-040): `extends`, `properties` (types read back through the parser inside a fixed wrapper) and `verify`; its `fn`s are the `Interface::name` capability entries. `INTERFACE_KEYS` is closed.                                                                                                                       |
| `skill-builder.ts`                            | 320   | Builds skill declarations from a document, reusing `persona-builder.ts`'s `readSharedBlocks`/`toIdentifier` rather than a second parallel reader.                                                                                                                                                                                                                                      |
| `document.ts` (format detection) / `index.ts` | 361   | `parseSource` dispatch across the four `.pcl`/yaml/json/md front ends; the public re-export surface.                                                                                                                                                                                                                                                                                   |
| `hot-reload.ts`                               | 203   | File-watch-driven reload (`createHotReloader`, `HOT_RELOAD_DEBOUNCE_MS = 50`) with an explicit refusal channel (`HotReloadRefusal`, `HotReloadOutcome`) rather than silently swallowing a reload-time parse failure.                                                                                                                                                                   |
| `program-loader.ts`                           | ~520  | `loadProgramFile`: one resolver of `import` for every surface (ADR-037). Relative `.pcl` paths only, confined to the project by `confineToProject` (real path, exact case); a cycle refused by the stack of files being loaded; exports and closure handed to the importer's analysis; name collisions across the closure refused; the merged program built through `programAsLoaded`. |
| `writer.ts`                                   | 435   | The inverse of the builders: `personaToNative`, `capabilityToNative`/`capabilityToDocument`, `expressionToPlain` — the one mapping `src/codegen` shares for JSON/YAML, so the emitted document and the loader's own reader agree by construction.                                                                                                                                      |

## Declared but unconsumed

`isManifestKey` (`src/loader/writer.ts:433`) has no consumer anywhere in `src/` or `tests/` (checked 2026-10-11) — not called, not re-exported from `loader/index.ts`, not tested. It should either gain a use (e.g. in `unwritableMembers` or the ARAL-manifest write path it reads like it was meant for) or be deleted.

## Published surface

Not independently published: `src/loader` has no `package.json` `exports` subpath of its own and is not a `tsup` build entry. It is reachable only as source consumed by other build entries (`cli/index.ts`, the main `.` entry via `codegen`/`runtime`), so a consumer of the npm package cannot `import 'pcl-lite/loader'` — they get its effects only through `compile`/`execute`/`transpile` in `src/index.ts` or through the `pcl` CLI.

## Tests

`tests/loader/*`: `program-loader.test.ts` (every import refusal with its code and span, a multi-file round trip, a team with an imported member under the runtime), `hot-reload-imports.test.ts`, `aral-manifest.test.ts`, `formats.test.ts` (all four document formats), `hot-reload.test.ts`, `hot-reload-inheritance.test.ts`, `program-fixed-point.test.ts`, `round-trip.test.ts` (read-then-write-then-read fixed point against `writer.ts`), `threat-model.test.ts` (the size/depth/alias refusals in `document.ts`).

## Invariants and gotchas

- YAML aliases are refused outright (`ALIASES_SUPPORTED = false`), not partially supported — a document using an alias fails to load rather than loading with the alias silently unresolved or expanded unexpectedly.
- `MAX_DOCUMENT_BYTES` (2 MiB) and `MAX_DOCUMENT_DEPTH` (32) are fail-closed limits against untrusted documents, covered by `tests/loader/threat-model.test.ts` — do not relax them without updating that test's expectations deliberately.
- `toIdentifier` and `readSharedBlocks` exist specifically so skills and personas do not each carry their own copy of header-clause parsing (`src/loader/skill-builder.ts:24-26`, `src/loader/persona-builder.ts:173-174`): "a second copy of that code would be a second thing to forget." Any new document-level construct that shares a header shape (name/extends/implements) should reuse these, not reimplement them.
- `requires` (interface/contract binding) is written and read back by the same mechanism in both directions so export-then-import is a fixed point (`src/loader/persona-builder.ts:210`) — it used to be written by a different code path than the one that read it, and the two drifted.
- `writer.ts`'s `personaToNative` is the **only** JSON/YAML mapping for a persona; `src/codegen` must not grow a second one (see `src/codegen/README.md`'s note on the same invariant from the other side).
- A document loader failure is always a `Result` error, never a thrown exception a caller must remember to catch — consistent with the fail-closed discipline applied throughout this pipeline.
