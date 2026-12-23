# src/security

> Signed persona identity (ADR-012, roadmap phase 11): answers "is the persona that loaded the one that was approved?" — a question distinct from everything else the language governs about what a persona _does_.

## Role in the pipeline

Off to the side of compilation and execution: this is an integrity/provenance layer, not a semantic or runtime concern. It signs and verifies a **manifest of digests** covering a persona's own declaration, every ancestor, and every composed fragment — not just the file bytes — because a parent or a fragment can change a child's effective behavior while the child's own source stays byte-identical.

## Entry points

`src/security/signature.ts`: `buildManifest` (assembles the digest manifest from caller-supplied ancestry and fragments), `digestDeclaration` (SHA-256 of the AST with spans excluded, so reformatting does not break a signature), `signManifest`/`verifySignature`, `generateSigningKey`, `algorithmAvailable`, `describeFailure` (turns a `VerificationFailure` into a message) and `describeAstVersion` (an AST version mismatch, with the command that re-signs), `canonicalBytes` (canonical serialization a signature is computed over), `migrateSignature` (re-signs a superseded AST version's signature with the original signer's keys, refusing unless the old signature verifies under them and every component it covered is unchanged) and `migrationCommand` (the `pcl sign --migrate` command line).

## Consumed by

`src/cli/commands/sign.ts` (the `pcl sign` command), `src/commands/families/security.ts`, `src/registry/interfaces.ts` and `src/registry/provenance.ts` (the registry's provenance metadata carries a signature in this module's shape), `src/runtime/index.ts` (hot-swap and load-time signature verification).

## Depends on

`src/ast` (the declarations and fragments it digests) and `src/types` (`Span`, for the span-exclusion rule), plus Node's `node:crypto`. No dependency on `src/compose` for ancestry/fragment resolution — see Invariants: the caller must supply that, resolved through the one path ADR-010 D7 already established, so this module does not grow a second resolution of its own.

## Key files

| file           | lines | what it does                                                                  |
| -------------- | ----- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `signature.ts` | 411   | `SIGNATURE_SCHEMA` (`'pcl.signature.v1'`), `SIGNATURE_ALGORITHMS` (`'ed25519' | 'ml-dsa-65'`— classical and post-quantum, hybrid), manifest construction, digesting, signing, verification, and the closed`VerificationFailure` vocabulary with its message renderer. |

## Declared but unconsumed

None found (checked 2026-10-11) — every exported function has at least one consumer among the CLI, the command families, the registry, or the runtime.

## Published surface

Not independently published: no `package.json` exports subpath, not a `tsup` build entry. Reachable only as source bundled into whichever build entry pulls it in (`cli/index.ts` via `sign.ts`; the `.` entry via `runtime`/`registry`). A package consumer cannot `import 'pcl-lite/security'` directly.

## Tests

Covered through `src/cli/commands/sign.ts`'s own tests and the registry/runtime suites that exercise provenance and hot-swap signature checks, rather than a dedicated `tests/security/` unit suite for `signature.ts` in isolation — confirm the current test layout before assuming full line coverage, since this module's correctness (a forged signature verifying, or a tampered manifest passing) is exactly the kind of claim that needs a named test, not an inference from "it's used elsewhere."

## Invariants and gotchas

- What is signed is a **manifest of digests**: the persona's own declaration _and_ every ancestor _and_ every composed fragment (ADR-012 D1) — never the declaration alone. Signing only the child would leave exactly the hole that matters: changing a parent's values/constraints/ARAL boundary, or a fragment's verifiers, changes the child's effective behavior while the child's file stays byte-identical and would otherwise still verify.
- **Both signatures must verify** in hybrid mode (D3). A runtime without ML-DSA support must fail, never silently check only the classical half and report success — that silent downgrade is the exact failure hybrid mode exists to prevent. Do not add a code path that treats a missing post-quantum verifier as "pass."
- **A missing key is an error, never a skip** (D4) — "nothing to check" must never be read as "nothing wrong." A verification call with no key configured must fail closed.
- The digest excludes AST spans (`declarationDigest`, SHA-256 of the AST shape) so that reformatting a file does not invalidate its signature while a genuine value change does. This also means the payload must carry an `astVersion`, and a version mismatch is a _named_ failure — a parser upgrade must not look like tampering, but must also not be silently waved through as equivalent.
- `buildManifest` takes ancestry and fragments as caller-supplied input rather than resolving them itself (`src/security/signature.ts:194`) — resolution is the analyzer's and runtime's job, through the single effective-persona resolution of ADR-010 D7 (`src/compose/persona-inheritance.ts`). This module must not acquire a second resolution path; if you need ancestry here, get it from the same place the semantic analyzer and runtime already get it.
