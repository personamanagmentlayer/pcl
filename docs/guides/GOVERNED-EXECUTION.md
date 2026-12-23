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
- [Sealing a persona, and handing over](#sealing-a-persona-and-handing-over)
- [Approvals: who decides](#approvals-who-decides) — including
  [an agent is not human oversight](#an-agent-is-not-human-oversight)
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
- **Request**: `--request <key>=<value>`, repeatable, gives the run the request
  metadata its `route(R)` steps dispatch on: `topic=<text>`,
  `priority=low|normal|high|urgent`, and `tags=<tag>` once per tag. It
  overrides the workflow's `request { }` field by field, and is checked —
  unknown key, priority outside the vocabulary — before any step runs, by the
  same validation `runWorkflow(…, { request })` applies (exit code 2).
- **Provider**: API keys are read only from `ANTHROPIC_API_KEY` or
  `OPENAI_API_KEY`, never from arguments. With both set, Anthropic is used
  unless `--provider openai`. `--model` sets the provider's default model;
  `--tier <tier>=<model>` maps a tier (repeatable).
- **Verifiers**: `--verifiers` is repeatable, and each entry is one of two
  things.

  A path names a JSON allowlist. Unknown keys are rejected; relative process
  `cwd` values resolve against the file's directory, and `"cwd": "workspace"`
  uses `--workspace`.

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

  `<id>=builtin[:<args>]` registers one of PCL's reference verifiers
  (`src/verifiers`) without writing a file at all:

  ```bash
  pcl run review.pcl --workflow SafeRefactor \
    --verifiers output.no-secrets=builtin \
    --verifiers output.tool-allowlist=builtin:ReadFile,WriteFile
  ```

  `output.no-secrets=builtin` takes no arguments. `output.tool-allowlist`
  takes either a bare comma list (read as the allowlist, matching a persona's
  own `tools.allowlist` shorthand) or `allow=<ids>` and/or `deny=<ids>`
  joined by `;` — e.g. `output.tool-allowlist=builtin:allow=ReadFile,WriteFile;deny=Deploy`.
  This verifier decides a _claim_ the output makes about itself (ADR-005
  D6): the policy named here is the host's own, independent of any `tools {
}` block a loaded persona declares, so keep the two in agreement by hand.

  Entries from every `--verifiers` given are merged into one registry; two
  entries naming the same id (whichever source) are refused.

  A persona's `verify { secrets: "output.no-secrets" }` block binds a
  contract name to a verifier id and needs it registered here (or by `pcl
serve`'s equivalent flag, or a host's own `RuntimeConfig.verifiers`) —
  independently of `policies.privacy_policies.credential_exposure` and
  `tools.allowlist`/`tools.denylist`, which the runtime binds to
  `output.no-secrets` and `output.tool-allowlist` on their own the moment a
  persona's manifest declares them, with no `--verifiers` entry needed.

- **Output**: progress (content-free event summaries) on stderr, the workflow
  output on stdout. `--json` prints `{ workflow, status, runId, output,
errorCode, error, fallbackUsed, tokens }` and no progress; `--quiet` hides
  progress. `--strict` refuses a file with compiler warnings.
- **Approvals**: at an interactive terminal with `PCL_AUDIT_SALT` set, the
  terminal is the approver. `--approver-role <role>` (repeatable) declares a
  role you hold for this run, self-attested, before anything runs — an
  approval naming `role("<role>")` is asked of you, any other role is refused
  without a prompt. An approval naming `requester` needs no role: whoever
  drives the run confirms. `--allow-agent-approval` is the host's opt-in to
  `agent(Persona)` deciders; without it a file naming one is refused at load
  (exit code 2). See [Approvals: who decides](#approvals-who-decides).
  `pcl repl` and `pcl cmd` ship the same terminal approver and take the same
  `--approver-role` and `--allow-agent-approval`. In the REPL, a pending
  approval takes exclusive control of the prompt: the next line typed decides
  it, never the next command, and the REPL resumes reading commands once the
  decision is made.
- **Audit log**: `--audit <dir>` writes the [sealed audit log](AUDIT-LOG.md)
  in `<dir>`, created or continued, verifiable with `pcl audit verify <dir>`.
  With the terminal approver, the run first writes who answers its approvals
  — the pseudonym, the declared roles, `attestation: "self"` — once, after
  the program is accepted and before any step runs; if that entry cannot be
  written, nothing runs (exit code 2). Every decision follows as
  `approval:decided`. Without `--audit` the run keeps no log, and a persona
  whose file asks for an audit (`audit_level`, risk `high` or above,
  `autonomous`) is refused at load.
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

**A caller in a replay.** A case may name the authenticated caller it runs as
— `"caller": "user-123"` — which every capability handler reads and an
[experiment](../reference/LANGUAGE.md#experiments) assigns by. A replay of a
program that reaches an experiment names one, so the arm it takes is the arm
that caller takes in every run; without one, such a run is refused before its
first step, exactly as a live one.

**Approvals in a replay.** No human is at a replay, so a case that reaches an
approval scripts the decision, in the order the approvals are asked; each
entry may pin the `kind` and `target` it answers:

```json
"approvals": [{ "verdict": "approved", "kind": "step", "target": "release" }]
```

A scripted decision is a **fixture, never a human approval**: the
`approval:decided` event and the audit entry say `decider: "scripted"`,
`attestation: "scripted-fixture"`, and the `approver` field is the digest of
the case, not of a person. Only the harness can produce one: `pcl run`,
`pcl serve`, a session and any host's approver that answers with a scripted
decision are refused, with that reason. A case without `approvals` has no
decider, so a program that declares an approval is refused at load; a case
that scripts more decisions than its run asks for fails.

**What a level requires, a replay requires.** A `risk: critical` case loads
only with the proofs a real run needs: `pcl eval … --audit <dir> --signatures
<file.sig> --trusted-signer <label>=<public-key.pem>`. `/persona test run`
in a session passes the session's own signatures, keys and audit log.

The same harness is available programmatically:

```typescript
import { loadEvalSuite, runEvalSuite } from '@pcl/sdk/eval';

const report = await runEvalSuite(await loadEvalSuite('suite.json'), {
  // Optional: the proofs a real run's host would give (EvalHost).
  runtime: { requireSignatures: true, signatures, trustedSigners, audit },
});
```

---

## Tracing

```typescript
import { traceWorkflows } from '@pcl/sdk/observability';

const stop = traceWorkflows(runtime); // uses the global OpenTelemetry tracer
```

- One span per run (`invoke_workflow <name>`), one child span per step
  (`invoke_agent <persona>`, `pcl.team <name>`, `pcl.gate <names>`).
- Every other persona answer is an `invoke_agent <persona>` span of its own:
  each member of a team step (child of the step's span), a routed or forked
  call, and a persona or team the host calls outside any workflow (a team so
  called gets a `pcl.team <name>` span). Its start is its end minus the
  answer's measured duration.
- Model usage: a step's span totals every call made under it
  (`gen_ai.usage.input_tokens`, `output_tokens`, `cache_read.input_tokens`,
  `cache_creation.input_tokens`); `gen_ai.provider.name` and
  `gen_ai.response.model` are on the span of the call that used them.
- There is no separate span for the provider request alone: the event stream
  carries the duration of a persona's answer, not of the HTTP call inside it.
- `pcl run` and `pcl serve http` subscribe the runtime themselves; spans
  reach an exporter only once a tracer provider is registered
  (`initTelemetry`).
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

## Sealing a persona, and handing over

A host that hands its runtime to code it does not fully trust — a plug-in, a
tool loop, an agent framework — can seal a persona in the file:

```pcl
persona Assistant {
  intent: "Answer support questions"
  lock: "production seal"
}
```

From the moment the runtime installs it, every mutation path refuses with a
`LockedPersonaError` carrying the reason: `configure` and the setters,
`restore`, `activate` / `deactivate`, `spawn`, re-declaration and hot reload,
`reset`, a handover away from it, and every `/persona` command that would
touch it. A team containing it is sealed as well. Each refusal is emitted as
`persona:lock-refused` — a warning in the event summaries — so the operator who
sealed the persona sees every attempt to change it. Nothing lifts a lock at run
time: build a runtime from another file.

Set the provider **before** loading a file with a locked persona:
`setDefaultProvider` after `load` would give the sealed persona a provider, and
is refused before anything changes. `pcl repl --watch` warns at start that
saves to a file declaring a locked persona will be refused.

**Handing over.** The sideways move a name-keyed swap cannot make: keep the
session, change the persona.

```typescript
const plan = runtime.canHandover('Assistant', 'PrivilegedAssistant');
if (plan.ok && plan.value.rights.gained.length > 0) {
  // An escalation: ask a human before going on.
}
const handed = runtime.handover('Assistant', 'PrivilegedAssistant');
```

The receiver keeps its own declaration — nothing governing travels with the
memory — and receives the history marked as a record of another persona's
conversation. Statistics are not merged: each persona keeps the cost it
incurred, and `persona:handover` carries both. A receiver that already holds
judgements (facts/context) is refused rather than overwritten; the
conversation itself is never copied (decided 2026-12-07), so holding one's
own history is no longer a reason to refuse. `handoverTeam('Review',
'Audit', { map: { Auditor: 'Reviewer' } })` maps members only as stated; a
member left out of the receiving team has its judgements discarded, never
spread over the others. Both are refused whole — nothing changed — with a
`HandoverRefusedError` naming the step (`locked`, `team-sealed`,
`target-holds-judgements`, `unknown`, `unknown-member`, `invalid-mapping`,
`same`).

The rights delta lists, in both directions, the tools and access rules that
change; an escalating handover is permitted and emitted as a warning, so an
alert on `persona:handover` with a non-empty `gained` list is the control a
deployment that wants observability configures. A deployment that wants
prevention locks the source.

---

## Approvals: who decides

A file puts actions under approval with `approval { }` and workflow
`approval(...)` steps ([language reference](../reference/LANGUAGE.md#approval)).
The host supplies what decides them. Every decision goes through one function,
`obtainApproval`; no answer within the declared time is a refusal.

| Decider in the file             | What the host provides                                                                      | What the audit records                                                                                                           |
| ------------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `role("release-manager")`       | `createRuntime({ approvals })` — an `Approver` that asks a human holding the role           | `decider: "human"`, the role, the approver's pseudonym, `attestation`                                                            |
| `requester`                     | the same `Approver`; the request carries `decider: "requester"` and `role: null`            | `decider: "requester"`, the pseudonym, `attestation`                                                                             |
| `agent(Gatekeeper)`             | `createRuntime({ allowAgentApproval: true })` — nothing else: the runtime calls the persona | `decider: "agent"`, the persona, the digest of its definition, the provider and model that answered, the digest of its rationale |
| any, under both autonomous keys | `allowAutonomous: true` and an audit log                                                    | an `approval:bypassed` intent with `decider: "autonomous"` and `waived`: the decider not asked                                   |

Each row is written to the audit log **before** the effect; a row that
cannot be written means the approval was not obtained. Every decision — a
refusal, a timeout, a failed decider and a bypass included — is also
journalled as an `approval:decided` event at the `standard` level, with the
decider, the role, the pseudonym and the attestation: a "no" is attributable
too.

### The CLI's approver

`pcl run`, `pcl repl` and `pcl cmd` register the terminal as the approver
when stdin and stdout are a terminal and `PCL_AUDIT_SALT` is set (at least 16
bytes). The approver is the OS user, recorded only as an HMAC-SHA-256 under
that salt; the roles are those given with `--approver-role`, self-attested,
so every decision says `attestation: "self"`. With `--audit <dir>`, the
session writes that declaration — pseudonym, roles, `attestation: "self"` —
to the log once, before anything runs, so each later decision can be read
against the roles its approver claimed. In the REPL the question is asked at
its own prompt, and the next line typed answers it.

### The host's approver

```ts
import { createRuntime } from '@pcl/sdk/runtime';

const runtime = createRuntime({
  approvals: {
    async decide(request, signal) {
      // request.decider: "human" (request.role names the role) or
      // "requester" (request.role is null). Never "agent": the runtime
      // decides those itself.
      const answer = await askSomeone(request, signal); // your UI, SSO, chat…
      return {
        verdict: answer.approved ? 'approved' : 'refused',
        decider: 'human', // required: you attest a human decided
        role: request.role, // the role you verified, or null for requester
        approver: answer.pseudonym, // 64-hex HMAC, never an identity
        attestation: 'host', // you verified the role; 'self' if declared
      };
    },
  },
  approvalWithinMs: 15 * 60_000, // pcl.json's approval.within, if any
});
```

A decision without `decider: "human"`, with another role than the request's,
or with a role on a `requester` request is refused (`malformed`,
`role-mismatch`) — and the reason says which. An approver written before
ADR-038 returns no `decider` and therefore refuses everything, loudly: see
the migration note in the CHANGELOG.

### An agent is not human oversight

`agent(P)` lets a declared persona decide an approval. It is a **filter**: an
automated check another model performs. It is not a person reviewing the
action, and nothing in PCL presents it as one — the requester's prompt calls
it "a reviewing persona — an automated check, not a human", the targets title
its entries "approval", never "human approval", `explain` calls it a filter,
and the audit records `decider: "agent"`. Do not describe it to anyone — a
regulator, an auditor, a user — as human oversight.

What bounds it (ADR-038):

| Guard                    | Holds by                                                                                                                                                        |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G1 — not its own judge   | `P` is not the requester, an ancestor, a descendant, or a persona of the same workflow (`E_SEMANTIC_121`)                                                       |
| G2 — it only decides     | no capabilities, access, approval, autonomous, hooks, share, memory, cache or verify on `P` (`E_SEMANTIC_122`), re-checked at load                              |
| G3 — no history          | each decision is a fresh call: empty history, nothing remembered, never served from a cache; `P` reads kind, target, reason and subject only, as delimited JSON |
| G4 — a closed verdict    | exactly `{"verdict", "rationale"}`, one turn, output capped at 512 tokens, rationale at 1000 characters; anything else refuses                                  |
| G5 — pinned              | the digest of `P`'s effective definition is taken when it is named; a swap changing it, and any handover to or from `P`, is refused                             |
| G6 — fails closed        | a provider failure, a timeout, a malformed answer or a cancellation refuses; nothing falls back to a human or to a bypass                                       |
| G7 — its own audit row   | persona, definition digest, provider and model, rationale digest — never the rationale's text                                                                   |
| G8 — inheritance narrows | a child may replace an agent by `requester` or a role, never the reverse (`E_SEMANTIC_096`)                                                                     |
| G10 — the host opts in   | `allowAgentApproval: true`, else the file is refused at load                                                                                                    |

**Threat model, stated plainly.** The subject — the arguments the requester's
model chose — reaches `P` as data. Delimiting it, escaping `<` and `>`,
showing `P` nothing else, giving it no tool and accepting only a closed
verdict limit what a hostile subject can do; they do **not** make prompt
injection impossible. A subject crafted to persuade `P` can still produce an
`approved`. That is why an agent decision is a filter in front of an effect,
and why the effect it guards must still be bounded by `access { }`, the lock,
contracts and gates, which no decider waives. Where a wrong approval is not
acceptable, name a role.

Further points a host should weigh:

- **One model judging itself.** When `P` and the requester declare the same
  provider and tier, the compiler warns (`E_SEMANTIC_123`); the audit records
  the provider and model of every agent decision either way.
- **Risk levels.** By the user's decision (ADR-038 Q4), an agent decision
  satisfies the approval that `risk: high` and `risk: critical` require. A
  host whose obligations demand a human for those levels should refuse files
  that name `agent(…)` — by leaving `allowAgentApproval` unset.
- **Autonomous mode.** With both autonomous keys turned for the requester,
  no decider is asked, the agent included (D34). The bypass is audited.
- **Cost.** Each agent decision is one model call, counted against the token
  budget and refused before it is made if it would exceed it.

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
- **An agent decider is a filter, not human oversight.** A subject can still
  persuade it; bound the effect with access rules, the lock and gates, and
  name a role where a wrong approval is not acceptable
  ([details](#an-agent-is-not-human-oversight)).
- **Fail closed** everywhere: unregistered verifiers, unmapped tiers,
  unsupported conditions and invalid bounds stop the run with a
  `WorkflowConfigurationError` instead of degrading silently.
