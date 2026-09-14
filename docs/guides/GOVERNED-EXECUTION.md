# Governed Execution: Host Integration Guide

This guide shows how a host application runs PCL workflows whose progress
depends on objective checks, whose failures are handled declaratively, whose
model costs are controlled, and whose changes to a repository are isolated
until verified.

It complements the [language reference](../reference/LANGUAGE.md#deterministic-gates),
which describes what PCL files can declare.

- [Division of responsibilities](#division-of-responsibilities)
- [Registering verifiers](#registering-verifiers)
- [Mapping tiers to models](#mapping-tiers-to-models)
- [Running a workflow](#running-a-workflow)
- [Running from the command line](#running-from-the-command-line)
- [Evaluating workflows offline](#evaluating-workflows-offline)
- [Tracing](#tracing)
- [Isolating repository changes](#isolating-repository-changes)
- [Security notes](#security-notes)

---

## Division of responsibilities

| A PCL file declares                                  | The host application provides                  |
| ---------------------------------------------------- | ---------------------------------------------- |
| Gate names bound to verifier identifiers             | The verifier implementations (allowlist)       |
| `retry`, `on_failure`, `timeout`, `fallback`, `when` | — (enforced by the runtime)                    |
| `tier`, `prompt_cache`                               | Providers, API keys and the model of each tier |
| Workflow steps                                       | Where changes produced by personas are written |

A PCL file never contains a command, a path to execute, an API key or a
concrete model name that the runtime would act on.

---

## Registering verifiers

A verifier receives the gate step's input (`subject`, produced by a model and
therefore untrusted), an optional `workspace` directory and an `AbortSignal`.
It returns `pass`, `fail` or `error`, a human-readable `summary`, and optional
structured `evidence`.

```typescript
import { createRuntime, VerifierRegistry } from '@pcl/sdk/runtime';
import {
  createContainerVerifier,
  createProcessVerifier,
} from '@pcl/sdk/verifiers';

const verifiers = new VerifierRegistry([
  // Isolated: no network, read-only filesystem, no capabilities, limits.
  createContainerVerifier({
    id: 'typescript.test',
    image: 'registry.example.com/ci/node@sha256:<64 hex digits>',
    command: ['npm', 'test', '--', '--run'],
    timeoutMs: 300_000,
  }),

  // Not a sandbox: runs with the host's privileges, without a shell.
  createProcessVerifier({
    id: 'typescript.typecheck',
    command: process.execPath,
    args: ['node_modules/typescript/bin/tsc', '--noEmit'],
    cwd: 'workspace',
  }),
]);

const runtime = createRuntime({ verifiers });
```

Rules enforced by the runtime:

- A workflow that references an unregistered verifier is refused before its
  first step, including workflows composed by name.
- Thrown exceptions, malformed results, timeouts (default 120 s per verifier)
  and cancellation fail the gate.
- Events carry the SHA-256 digest of the evidence, never the evidence itself.
- A gate failure is never recovered by `retry` or `fallback`. With
  `on_failure: escalate(P, N)`, the diagnosis persona receives the verifier
  summary in a section marked untrusted, and the gate runs again.

Reference verifiers:

|              | `createProcessVerifier`                     | `createContainerVerifier`                                          |
| ------------ | ------------------------------------------- | ------------------------------------------------------------------ |
| Shell        | never                                       | never                                                              |
| Environment  | allowlist (`PATH`, `SystemRoot` by default) | engine variables only                                              |
| Network      | host network                                | `--network=none`                                                   |
| Filesystem   | host filesystem                             | read-only root, workspace mounted read-only, `/tmp` tmpfs `noexec` |
| Privileges   | host user                                   | `--cap-drop=ALL`, `no-new-privileges`, uid 65534                   |
| Limits       | timeout (process tree killed), output cap   | timeout (`<engine> kill`), output cap, memory, CPU, PIDs           |
| Supply chain | —                                           | image pinned by digest unless `allowUnpinnedImage`                 |

On Windows, batch files (`.cmd`, `.bat`) cannot run without a shell and are
refused: invoke the underlying executable (for example `node` with a script
path).

---

## Mapping tiers to models

```typescript
import { AnthropicProvider } from '@pcl/sdk';

const anthropic = new AnthropicProvider({
  apiKey: process.env.ANTHROPIC_API_KEY!,
});

const runtime = createRuntime({
  verifiers,
  tierModels: {
    fast: { model: 'claude-haiku-4-5' },
    balanced: { model: 'claude-sonnet-5' },
    deep: { model: 'claude-opus-5' },
  },
});
runtime.setDefaultProvider(anthropic);
```

- Resolution order: `setPersonaProvider(name, provider)` > tier mapping
  (`provider` in the binding, or the default provider) > default provider.
- A persona declaring a tier the host did not map fails when invoked.
- Adapters created with `createProviderAdapter(provider)` require either a
  tier model or `{ defaultModel }`: they never send a placeholder model name.

**Prompt caching.** `prompt_cache: true` places a cache breakpoint on the
persona's system prompt (Anthropic). Usage reports all input tokens in
`promptTokens`, with `cacheReadTokens` and `cacheWriteTokens` broken out, and
`CostCalculator` prices each part at its own rate. Prompts below the model's
minimum cacheable length are not cached by the provider.

---

## Running a workflow

```typescript
import { parse } from '@pcl/sdk/parser';
import { analyze } from '@pcl/sdk/semantic';

const parsed = parse(source);
if (!parsed.ok || parsed.value.errors.length > 0)
  throw new Error('parse errors');
const analysis = analyze(parsed.value.program);
if (!analysis.ok || analysis.value.errors.length > 0)
  throw new Error('semantic errors');

runtime.load(parsed.value.program);

const controller = new AbortController();
const result = await runtime.runWorkflow('SafeRefactor', task, {
  signal: controller.signal,
  workspace: '/path/to/checkout', // handed to verifiers
});

if (!result.ok) {
  // result.error is a WorkflowError subclass when the runtime can classify it:
  // GateFailedError, ProviderInvocationError, TeamQuorumError,
  // WorkflowTimeoutError, WorkflowCancelledError, WorkflowConfigurationError.
}
```

Always check `value.errors` after `parse()` and `analyze()`: both return `Ok`
with diagnostics.

Events to monitor (`runtime.on(handler)`):

| Event                      | Meaning                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------- |
| `workflow:step`            | a persona, team or gate step started, completed or failed (`step.id` = `runId:index`) |
| `workflow:gate`            | outcome of one verifier, with evidence digest                                         |
| `workflow:retry`           | a failed model call is retried after `delayMs`                                        |
| `workflow:escalation`      | a failed step is handed to the diagnosis persona                                      |
| `workflow:fallback`        | the run failed and the fallback persona takes over                                    |
| `workflow:skipped`         | `when` was false                                                                      |
| `workflow:failed`          | the run failed; `errorCode` classifies the failure                                    |
| `workflow:iteration-limit` | a loop stopped at its bound                                                           |

Step records and workflow events contain no step input or output.

---

## Running from the command line

`pcl run` compiles a file and runs one of its workflows with the SDK
providers:

```bash
export ANTHROPIC_API_KEY=...   # or OPENAI_API_KEY
pcl run review.pcl --workflow SafeRefactor \
  --input-file task.md \
  --tier fast=claude-haiku-4-5 --tier deep=claude-opus-5 \
  --verifiers verifiers.json --workspace ./checkout
```

- **Workflow**: the only workflow of the file, or `--workflow <name>`.
- **Input**: `--input <text>` or `--input-file <path>` (empty by default).
- **Provider**: API keys are read only from `ANTHROPIC_API_KEY` or
  `OPENAI_API_KEY`, never from arguments. With both set, Anthropic is used
  unless `--provider openai`. `--model` sets the provider's default model;
  `--tier <tier>=<model>` maps a tier (repeatable).
- **Verifiers**: `--verifiers` names a JSON allowlist. Unknown keys are
  rejected; relative process `cwd` values resolve against the file's
  directory, and `"cwd": "workspace"` uses `--workspace`.

  ```json
  {
    "verifiers": [
      {
        "id": "typescript.typecheck",
        "type": "process",
        "command": "node",
        "args": ["node_modules/typescript/bin/tsc", "--noEmit"],
        "cwd": "workspace"
      },
      {
        "id": "typescript.test",
        "type": "container",
        "image": "registry.example.com/ci/node@sha256:<64 hex digits>",
        "command": ["npm", "test", "--", "--run"],
        "timeoutMs": 300000
      }
    ]
  }
  ```

  The fields are those of `createProcessVerifier` and
  `createContainerVerifier`. Process verifiers run with the privileges of the
  user running `pcl run`: review the file like a script.

- **Output**: progress (content-free event summaries) on stderr, the workflow
  output on stdout. `--json` prints `{ workflow, status, runId, output,
errorCode, error, fallbackUsed, tokens }` and no progress; `--quiet` hides
  progress. `--strict` refuses a file with compiler warnings.
- **Cancellation**: Ctrl+C aborts in-flight model calls and verifiers.
- **Exit codes**: `0` completed or skipped, `1` compile error or failed run,
  `2` usage or configuration error (missing key, unknown workflow, unmapped
  tier, unregistered verifier), `130` cancelled.

---

## Evaluating workflows offline

The evaluation harness runs workflows against scripted model responses and
scripted verifier outcomes. It needs no network and no API key, never waits
for retry delays, and produces the same report on every run.

```json
{
  "name": "governed-review",
  "cases": [
    {
      "name": "a failing test is fixed within the escalation bound",
      "file": "governed-review.pcl",
      "workflow": "GovernedReview",
      "input": "Add input validation",
      "script": {
        "Developer": [{ "content": "patch v1" }],
        "Debugger": [{ "content": "patch v2" }]
      },
      "verifiers": {
        "typescript.test": [{ "status": "fail" }, { "status": "pass" }]
      },
      "tierModels": { "deep": "claude-opus-5" },
      "expect": {
        "status": "completed",
        "eventCounts": { "workflow:escalation": 1 }
      }
    }
  ]
}
```

```bash
pcl eval examples/eval/suite.json
pcl eval examples/eval/suite.json --json
```

Exit codes: `0` all cases pass, `1` a case fails, `2` invalid suite. Suites are
validated strictly (unknown keys are errors) and case files must stay inside
the suite's directory. A complete example lives in
[`examples/eval`](../../examples/eval).

Reported metrics per case: status, error code, invocations per persona, tokens
(prompt, completion, cache read, cache write), cost (or unknown when a model
has no pricing), retries and recorded retry delays, escalations, gate results,
event counts.

Use the harness to compare variants — caching on and off, tier mappings,
escalation bounds — before changing production configuration.

The same harness is available programmatically:

```typescript
import { loadEvalSuite, runEvalSuite } from '@pcl/sdk/eval';

const report = await runEvalSuite(await loadEvalSuite('suite.json'));
```

---

## Tracing

```typescript
import { traceWorkflows } from '@pcl/sdk/observability';

const stop = traceWorkflows(runtime); // uses the global OpenTelemetry tracer
```

- One span per run (`invoke_workflow <name>`), one child span per step
  (`invoke_agent <persona>`, `pcl.team <name>`, `pcl.gate <names>`).
- Model usage on step spans: `gen_ai.usage.input_tokens`, `output_tokens`,
  `cache_read.input_tokens`, `cache_creation.input_tokens`, `gen_ai.response.model`.
- Gate results, retries, escalations, fallbacks and iteration limits are span
  events. Failed runs carry `error.type` (the error code) and no message.
- **No prompt, response, input or output is captured by default.** With
  `{ captureContent: true }`, content is redacted (secrets, tokens, e-mail
  addresses, payment cards, IBANs) and truncated. Redaction is best effort:
  do not enable content capture for data you are not allowed to export.

The package only uses the OpenTelemetry API; configure the SDK and exporters in
the host. `initTelemetry()` registers no trace exporter when tracing is
disabled.

**Audit records.** For retention and review, `createRunRecorder` builds one
record per finished run: steps with durations, statuses and error codes, model
usage (cache included), retries, escalations and gate results with evidence
digests. Records contain no prompt, response, input or output; with
`{ digestContent: true }` they add SHA-256 digests of inputs, outputs and
responses, still without the content itself.

```typescript
import { createRunRecorder } from '@pcl/sdk/observability';

const recorder = createRunRecorder(runtime, {
  onRecord: (record) => auditLog.write(JSON.stringify(record)),
});
```

---

## Isolating repository changes

`runInGitTransaction` runs work in a dedicated branch and worktree, commits it,
verifies it with registered verifiers, and integrates it only when every gate
passes.

```typescript
import { runInGitTransaction } from '@pcl/sdk/transactions';

const outcome = await runInGitTransaction(
  {
    repository: '/path/to/repo',
    baseBranch: 'main',
    name: 'signup-validation',
    verifiers,
    gates: ['typescript.typecheck', 'typescript.test'],
    commitMessage: 'feat(signup): validate input',
  },
  async (worktree) => {
    // Apply the workflow's output to files under `worktree`.
  }
);

switch (outcome.status) {
  case 'integrated': // main fast-forwarded to outcome.commit
  case 'pending-merge': // verified; main is checked out, merge outcome.branch manually
  case 'rolled-back': // outcome.reason: no changes, or which gate failed
}
```

Guarantees:

- The user's working copy and index are never modified.
- Integration is a fast-forward performed by an atomic compare-and-swap of the
  base branch reference: if `main` moved meanwhile, integration fails and
  nothing changes.
- If the base branch is checked out in a worktree, integration is refused and
  the verified branch is kept for a manual merge.
- Failures and exceptions remove the worktree and the branch.
- Repository hooks never run for transaction commits.
- `git` runs without a shell; branch names are validated with
  `git check-ref-format`.

**Limit**: effects outside the repository — API calls, messages, deployments —
cannot be rolled back. Keep them out of the transaction, or behind an
approval step in the host.

---

## Security notes

- **Untrusted model output.** Gate subjects, verifier output and escalation
  reports contain text produced by models. Verifiers must treat the subject as
  data. Escalation reports delimit and escape untrusted sections, which
  reduces but does not eliminate prompt injection; the re-run gate remains the
  authority.
- **Process verifiers are not sandboxes.** Use container verifiers, preferably
  with a rootless engine, for code produced by models.
- **Pin verifier images by digest** and review them like any other
  dependency.
- **Content capture** in traces is off by default for data minimization
  (GDPR art. 5(1)(c)); redaction is best effort.
- **Fail closed** everywhere: unregistered verifiers, unmapped tiers,
  unsupported conditions and invalid bounds stop the run with a
  `WorkflowConfigurationError` instead of degrading silently.
