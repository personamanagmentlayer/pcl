# src/verifiers

> Three built-in `Verifier` implementations the runtime's gate mechanism can evaluate: a sandboxed process/container verifier, a secret-leak scanner, and a tool-call allowlist enforcer.

## Role in the pipeline

Not a compiler phase — these are concrete implementations of the `Verifier` contract defined in `src/runtime/gates/index.ts`, registered by a host (typically via the CLI's `pcl run`) to gate a persona's output or tool calls before they are accepted. They are reference implementations a host can use as-is or replace.

## Entry points

`src/verifiers/index.ts`: `createProcessVerifier` (runs an arbitrary command and inspects its exit code/output), `createContainerVerifier` (same, inside a container runtime — Docker/Podman), `buildContainerRunArgs` (pure helper that assembles the container-run argv, exported specifically so its shape can be unit-tested without a container engine), `runProcess` (the default `ProcessRunner`, overridable for testing). `src/verifiers/no-secrets.ts`: `createNoSecretsVerifier`, `findSecrets`, `SECRET_RULES`, `assertBoundedRules`. `src/verifiers/tool-allowlist.ts`: `createToolAllowlistVerifier`, `findForbiddenToolCalls`, `assertEnforceablePolicy`, `buildToolPolicyPrompt`.

## Consumed by

`src/cli/commands/run.ts` (`createProcessVerifier`, `createContainerVerifier` — the `pcl run` command wires these to `verify { }` blocks that request a process/container check). `src/commands/families/security.ts` imports `no-secrets.ts` directly. `src/runtime/index.ts` imports both `no-secrets.ts` and `tool-allowlist.ts` directly (type-only/policy-building use, distinct from the CLI's verifier-construction use). `src/codegen/index.ts` imports `tool-allowlist.ts` (to emit the tool-policy prompt text a generated document carries).

## Depends on

`src/runtime/gates/index.ts` (`Verifier`, `GateOutcome`, the contract these implement), Node's `child_process`/`node:fs` (for `runProcess` and container invocation). No dependency on `src/semantic` or `src/codegen`.

## Key files

| file                | lines | what it does                                                                                                                                                                                                                                                                                                                                                    |
| ------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.ts`          | 619   | `createProcessVerifier`/`createContainerVerifier` and their option interfaces; `buildContainerRunArgs`; the default `runProcess` runner; re-exports of `no-secrets.ts` and `tool-allowlist.ts`'s verifier factories at the bottom of the file.                                                                                                                  |
| `no-secrets.ts`     | 177   | `SECRET_RULES` (the closed, length-bounded pattern list — `MAX_MATCH_LENGTH = 512`), `findSecrets`, `assertBoundedRules` (a guard that a rule set cannot be unboundedly expensive to run), `createNoSecretsVerifier`.                                                                                                                                           |
| `tool-allowlist.ts` | 222   | `ToolPolicy`/`ToolFinding`, `findForbiddenToolCalls`, `assertEnforceablePolicy` (refuses a policy that cannot actually be enforced, e.g. an unbounded tool-id length), `buildToolPolicyPrompt`, `createToolAllowlistVerifier`. `MAX_TOOL_ID_LENGTH` and `TOOL_ANNOUNCEMENT_PATTERN` bound what a tool-call announcement can look like before it is even parsed. |

## Declared but unconsumed

None found (checked 2026-10-11) — every exported factory and helper has a consumer in `src/` and/or a direct test.

## Published surface

A `tsup` build entry and `./verifiers` exports subpath (`dist/verifiers/index.js`). Directly importable by a package consumer who wants these reference verifiers without going through the CLI.

## Tests

`tests/verifiers/verifiers.test.ts` (process and container verifier construction and behavior, including the `buildContainerRunArgs` shape), `tests/verifiers/container-integration.test.ts` (gated behind a runtime-availability check — `describeMaybe` — since it needs a real container engine to run meaningfully).

## Invariants and gotchas

- `SECRET_RULES` and `assertBoundedRules` exist specifically to keep the secret scanner's cost and match length bounded (`MAX_MATCH_LENGTH = 512`) — an unbounded regex or an unbounded match is a denial-of-service surface on arbitrary model output, not a theoretical concern for a scanner that runs on every verified response.
- `assertEnforceablePolicy` in `tool-allowlist.ts` refuses a policy it cannot actually enforce rather than accepting it and failing open at check time — a policy that cannot be checked must not be accepted as if it could be.
- The container verifier needs a real container engine to be meaningfully tested; `container-integration.test.ts`'s `describeMaybe` guard means a CI or local environment without Docker/Podman silently skips the real-engine assertions. Do not read a passing suite in that environment as proof the container path works end to end.
- These are reference implementations, not the only way to gate a persona — `Verifier` is an interface in `src/runtime/gates`, and a host may supply its own. Nothing here should become a hidden dependency of the gate mechanism itself.
