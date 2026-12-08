# Events API Reference

> **Status**: Implemented
> **Last Updated**: 2026-10-18

Complete reference for the PCL Runtime event system: the `RuntimeEvent` union
actually emitted by `Runtime`, how handlers are dispatched, the optional
`EventEmitter` utility, the
built-in loggers, and the analytics/error-tracking/database adapters.

This document only describes behavior found in
`src/runtime/index.ts` and `src/runtime/events/**`. For the semantics of
governed-execution events (gates, retries, escalation, fallback, iteration
limits) in the context of running a workflow, see
[Governed Execution](../guides/GOVERNED-EXECUTION.md#running-a-workflow),
which this reference links to rather than duplicates.

---

## Table of Contents

1. [Overview](#overview)
2. [The `RuntimeEvent` union](#the-runtimeevent-union)
3. [Event summaries (`describeRuntimeEvent`)](#event-summaries-describeruntimeevent)
4. [Core types](#core-types)
5. [`EventEmitter`](#eventemitter)
6. [`dispatchRuntimeEvent`](#dispatchruntimeevent)
7. [Loggers](#loggers)
8. [Adapters](#adapters)
9. [Data minimization](#data-minimization)
10. [Migration from the previous event names](#migration-from-the-previous-event-names)

---

## Overview

`Runtime` (from `src/runtime/index.ts`) emits a single, closed union of
events — `RuntimeEvent` — to the handlers registered with `runtime.on()`. There is no
`EventEmitter`-style string/args API (`runtime.on('name', (...args) => …)`);
handlers always receive one fully-typed event object.

```typescript
import type { RuntimeEvent } from '@pcl/sdk/runtime';

runtime.on((event: RuntimeEvent) => {
  if (event.type === 'workflow:failed') {
    console.error(`Workflow "${event.workflow.name}" failed: ${event.error}`);
  }
});
```

`runtime.on(handler)` returns an unsubscribe function. Handlers are called
through [`dispatchRuntimeEvent`](#dispatchruntimeevent): a handler that throws
or rejects never affects the emitting run. `Runtime` reports the failure as an
`error` event (`context: { event: <original type> }`); a handler failing on an
`error` event is only logged, so failures cannot recurse.

`Runtime` has no `onType`/`onFiltered`. For typed or filtered subscriptions,
feed an [`EventEmitter`](#eventemitter):

```typescript
import { createEventEmitter } from '@pcl/sdk/runtime';

const emitter = createEventEmitter();
runtime.on((event) => emitter.emit(event));
emitter.onType('workflow:gate', (event) =>
  console.log(event.gate, event.status)
);
```

---

## The `RuntimeEvent` union

`RuntimeEvent` is declared in `src/runtime/index.ts` as a closed discriminated
union of 49 members. `RuntimeEventType` (from
`src/runtime/events/types.ts`) is `RuntimeEvent['type']` — the union of all
49 discriminant strings. `tests/docs/events-complete.test.ts` fails if a
member is missing from the table below, so this page cannot silently fall behind
the type.

"Emitted by" names the function that calls `emit`, in `src/runtime/index.ts`
(`index.ts`), `src/runtime/workflow/executor.ts` (`executor.ts`),
`src/runtime/hooks.ts` (`hooks.ts`) or `src/runtime/approval.ts`
(`approval.ts`). A field written `name?` may be absent.
`ApprovalKind` is `'capability' | 'rule' | 'handover'`; `ApprovalFailure` is
`'refused' | 'timeout' | 'role-mismatch' | 'malformed' | 'failed' |
'no-approver' | 'audit-unavailable'`; `RiskLevel` is `'low' | 'medium' |
'high' | 'critical'`; `RiskRequirement` is `'because' | 'audit' | 'approval' |
'lock' | 'verify' | 'signature'`.
`PersonaState`, `TeamState`, `WorkflowState`, `WorkflowStepState`, `Message` and
`Response` are the runtime's state types (see [Core types](#core-types));
`PauseReason` is `'pause' | 'breakpoint' | 'step'`; `HookEntityKind` is
`'persona' | 'team' | 'workflow'`; `HookOutcome` is `'served' | 'failed' |
'invalid-arguments' | 'invalid-result' | 'timeout' | 'suppressed'`;
`HandoverStats` is `{ messagesProcessed, tokensUsed }`; `RightsDelta` is
`{ gained, lost, unchanged, undecided }`, each a sorted list of names.

| `type`                         | Payload fields (beyond `type`)                                                                                                                                                                                                                                                                                                                                                                                                 | Emitted when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Emitted by                                                                                                                                                 |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `persona:activated`            | `persona: PersonaState`                                                                                                                                                                                                                                                                                                                                                                                                        | A persona is activated.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | index.ts: `PersonaInstance.activate`                                                                                                                       |
| `persona:deactivated`          | `persona: PersonaState`                                                                                                                                                                                                                                                                                                                                                                                                        | A persona is deactivated.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | index.ts: `PersonaInstance.deactivate`                                                                                                                     |
| `persona:spawned`              | `persona: string`, `count: number`, `instances: readonly string[]`                                                                                                                                                                                                                                                                                                                                                             | `spawn N x P` created extra instances of `P`; `instances` names them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | index.ts: `Runtime.spawn`                                                                                                                                  |
| `persona:despawned`            | `persona: string`, `count: number`                                                                                                                                                                                                                                                                                                                                                                                             | The extra instances of a spawned persona were removed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | index.ts: `Runtime.despawn`                                                                                                                                |
| `persona:variant-selected`     | `persona: string`, `declared: string`, `bindings: Readonly<Record<string, string>>`, `promptDigest: string`                                                                                                                                                                                                                                                                                                                    | A persona that declares parameters is about to answer (ADR-043 D9): `persona` is the instance key (`Reviewer[language=Python,rigor=Audit]`), `bindings` the member **name** of every open parameter — identity and function — and `promptDigest` a SHA-256 of the system prompt that variant runs. No content.                                                                                                                                                                                                                                                                                                                                        | index.ts: `PersonaInstance.processMessage`                                                                                                                 |
| `persona:args-refused`         | `persona: string`, `parameter: string \| null`, `reason: "not-an-object" \| "unknown" \| "missing" \| "not-a-string" \| "not-a-member"`                                                                                                                                                                                                                                                                                        | A call's persona arguments were refused before any model call, memory write or audit intent (ADR-043 D5, D9) — a selection outside the declared set is a security signal. Never the value received, never an unknown key: `parameter` is null for an unknown key or a non-object. `persona` is the declared persona, or the workflow for a run argument no step declares.                                                                                                                                                                                                                                                                             | index.ts: `Runtime.send`, `sendVia`, `runWorkflow`, `PersonaInstance.process`                                                                              |
| `persona:swapped`              | `persona: string`, `from: string \| null`, `to: string`, `changed: readonly string[]`, `preserved: readonly string[]`, `overridden: readonly string[]`, `teams: readonly string[]`, `children: readonly string[]`, `messagesKept: number`, `active: boolean`, `instances?: { kept, created, retired }`                                                                                                                         | A loaded persona was replaced by a new declaration (hot swap). Carries what the file changed and which session settings survived. For a persona with parameters (ADR-043 D10), `instances` names the variants that kept their state, those created empty and those retired — deactivated, their state kept by `Runtime.getRetiredInstances()`.                                                                                                                                                                                                                                                                                                        | index.ts: `Runtime.replacePersonas`                                                                                                                        |
| `persona:message`              | `persona: PersonaState`, `message: Message`                                                                                                                                                                                                                                                                                                                                                                                    | A persona receives a message.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | index.ts: `PersonaInstance.processMessage`, `processStream`                                                                                                |
| `persona:response`             | `persona: PersonaState`, `response: Response`                                                                                                                                                                                                                                                                                                                                                                                  | A persona produces a response.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | index.ts: `PersonaInstance.processMessage`, `processStream`                                                                                                |
| `persona:contract-failed`      | `persona: PersonaState`, `contract: string`, `verifier: string`, `status: "fail" \| "error"`, `attempt: number`, `maxAttempts: number`, `willRegenerate: boolean`, `evidenceDigest: string \| null`, `durationMs: number`                                                                                                                                                                                                      | A generation failed the persona's `verify` contract; one event per attempt, and `willRegenerate` says whether another follows. No `persona:response` is emitted for the rejected output.                                                                                                                                                                                                                                                                                                                                                                                                                                                              | index.ts: `PersonaInstance.generateVerified`, `assertPrefixSatisfiesContract`                                                                              |
| `command:executed`             | `command: string`, `summary: string`, `changed: boolean`                                                                                                                                                                                                                                                                                                                                                                       | A `/persona` command was carried out; `changed` is false when it left the runtime as it was.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | index.ts: `Runtime.execute`                                                                                                                                |
| `command:failed`               | `command: string`, `summary: string`                                                                                                                                                                                                                                                                                                                                                                                           | A command that could not be carried out. A refusal is an event, not a silence.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | index.ts: `Runtime.execute`                                                                                                                                |
| `persona:stream-mode`          | `persona: PersonaState`, `mode: "incremental" \| "buffered"`, `reason: "streaming" \| "contract" \| "regenerate" \| "declared" \| "capabilities" \| "provider" \| "no-provider"`, `holdBackChars?: number \| undefined`                                                                                                                                                                                                        | Announces which streaming regime `processStream` ran in: `incremental`, or `buffered` (one chunk), and why. `capabilities`: the persona declares a capability, and its answer exists only once the capability rounds are served.                                                                                                                                                                                                                                                                                                                                                                                                                      | index.ts: `PersonaInstance.processStream`                                                                                                                  |
| `persona:capability`           | `persona: string`, `capability: string`, `implementation: string \| null`, `outcome: string`, `argumentsDigest: string`, `resultDigest: string \| null`, `durationMs: number`, `bound?: Readonly<Record<string, string>>`                                                                                                                                                                                                      | A capability was served, or refused. One record per invocation, with digests of the arguments and the result. `capability` is the tool name the model called; `implementation` is which code ran — `search`, `Searchable::search` for an interface's `fn`, `Archivist::search` for an override (ADR-040) — or null for a tool the persona does not declare. `bound` names the member of each argument a persona parameter binds (ADR-043 D3), withheld from the model. Also emitted with outcome `undeclared` for each tool a model asks of a persona that declares no capability — just before that send fails closed with `WORKFLOW_CONFIGURATION`. | index.ts: `PersonaInstance.serveCapability`, `generateWithCapabilities`                                                                                    |
| `persona:access`               | `persona: string`, `capability: string`, `argument: string`, `kind: string`, `rule: string \| null`, `outcome: "allowed" \| "denied-rule" \| "denied-default" \| "denied-resolver" \| "denied-budget" \| "denied-invalid" \| "denied-subject"`, `valueDigest: string`, `resolver: string \| null`, `evidenceDigest: string \| null`, `durationMs: number`, `value?: string \| number \| undefined`                             | One access decision: a resource argument of a capability call, or a request checked by a `subject:` verifier (`kind: 'subject'`). The value itself is present only under `audit_values: true`.                                                                                                                                                                                                                                                                                                                                                                                                                                                        | index.ts: `PersonaInstance.serveCapability`, `checkRequestScope`                                                                                           |
| `persona:lock-refused`         | `persona: string`, `reason: string \| null`, `path: string`, `team: string \| null`                                                                                                                                                                                                                                                                                                                                            | A mutation of a locked persona, or of a team a locked member seals, was refused. `path` names what was attempted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | index.ts: `PersonaInstance.lockRefusal`, `TeamInstance.refuseIfSealed`, `Runtime.lockRefusal`, `Runtime.sealRefusal`                                       |
| `persona:handover`             | `handoverId: string`, `locked: false`, `fromStats: HandoverStats`, `toStats: HandoverStats`, `teams: readonly string[]`, `durationMs: number`, `from: string`, `to: string`, `memoryMessages: 0`, `droppedMessages: 0`, `contextKeys: number`, `factKeys: number`, `rights: RightsDelta`, `approval: { decider: ApprovalDecider \| null, withinMs: number \| null } \| null`                                                   | A persona handed over to another, keeping its judgements (`context`, `facts`). The conversation itself is never moved (decided 2026-12-07, ADR-020 D4/D12) — `memoryMessages`/`droppedMessages` are always 0, kept on the type for compatibility. Counters, names and the rights delta; never a message. `approval` is the decision the handover needed (ADR-031) and who decides it (ADR-038: `{ kind: "role", role }`, `{ kind: "requester" }` or `{ kind: "agent", persona }`), or `null`. Also emitted once per moved member of a team handover.                                                                                                  | index.ts: `Runtime.handover`, `Runtime.handoverTeam`                                                                                                       |
| `team:handover`                | `handoverId: string`, `moved: readonly Handover[]`, `durationMs: number`, `from: string`, `to: string`, `kept: readonly string[]`, `dropped: readonly string[]`, `started: readonly string[]`                                                                                                                                                                                                                                  | A team handed over to another.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | index.ts: `Runtime.handoverTeam`                                                                                                                           |
| `persona:context-trimmed`      | `persona: string`, `dropped: number`, `kept: number`, `estimatedTokens: number`, `window: number`                                                                                                                                                                                                                                                                                                                              | History was trimmed to fit the provider's context window: how many turns went and against which window, never their content.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | index.ts: `PersonaInstance.buildRequest`                                                                                                                   |
| `team:formed`                  | `team: TeamState`                                                                                                                                                                                                                                                                                                                                                                                                              | A team is created (`Runtime.load()` creates the declared ones; register handlers before loading to receive them).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | index.ts: `Runtime.loadTeam`, `registerTeam`                                                                                                               |
| `team:disbanded`               | `team: TeamState`                                                                                                                                                                                                                                                                                                                                                                                                              | A team is removed: `Runtime.reset()` clears each team, or the team is unloaded.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | index.ts: `Runtime.reset`, `Runtime.unloadTeam`                                                                                                            |
| `team:delegated`               | `team: TeamState`, `topic: string`, `member: string`                                                                                                                                                                                                                                                                                                                                                                           | A declared `delegate` routed one subject to a single member, so no merge happened. Emitted instead of `team:merge`, never beside it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | index.ts: `TeamInstance.answer`                                                                                                                            |
| `team:merge`                   | `team: TeamState`, `responses: Response[]`, `merged: Response`                                                                                                                                                                                                                                                                                                                                                                 | A team merges member responses into one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | index.ts: `TeamInstance.answer`                                                                                                                            |
| `team:debate-round`            | `team: string`, `round: number`, `rounds: number`, `responses: number`, `agreement: number`, `consensusReached: boolean`                                                                                                                                                                                                                                                                                                       | One round of a declared `merge: debate(rounds: N)`: counters only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | index.ts: `TeamInstance.runDebate`                                                                                                                         |
| `team:custom-merge`            | `team: string`, `strategy: string`, `outcome: string`, `responses: number`, `absent: number`, `inputDigest: string`, `resultDigest: string \| null`, `attribution: readonly string[]`, `durationMs: number`                                                                                                                                                                                                                    | A team's `merge: custom(Name)` strategy was called. One record per call, success or failure; `outcome` is `merged`, a failure code, or `cancelled`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | index.ts: `TeamInstance.mergeCustom`                                                                                                                       |
| `router:selected`              | `router: string`, `target: string`, `targetKind: "persona" \| "team"`, `rule: number \| null`, `runId?: string \| undefined`, `stepId?: string \| undefined`                                                                                                                                                                                                                                                                   | A router chose a target. `rule` is the index of the deciding rule, or `null` for the fallback. `runId` and `stepId` are set when a workflow's `route(R)` step decided.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | index.ts: `Runtime.sendVia`; executor.ts: `WorkflowExecutor.runStep`                                                                                       |
| `team:member-failed`           | `team: TeamState`, `member: string`, `attempt: number`, `maxRetries: number`, `willRetry: boolean`, `delayMs: number`, `errorCode: string`                                                                                                                                                                                                                                                                                     | One team member did not answer. Emitted for every failed attempt; `willRetry` says whether the member is tried again after `delayMs`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | index.ts: `TeamInstance.collectFromMember`                                                                                                                 |
| `workflow:started`             | `workflow: WorkflowState`                                                                                                                                                                                                                                                                                                                                                                                                      | A workflow run starts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | executor.ts: `WorkflowExecutor.execute`                                                                                                                    |
| `workflow:step`                | `workflow: WorkflowState`, `step: WorkflowStepState`                                                                                                                                                                                                                                                                                                                                                                           | A workflow step changes state (started, succeeded, failed, skipped).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | executor.ts: `WorkflowExecutor.recordStep`                                                                                                                 |
| `workflow:completed`           | `workflow: WorkflowState`                                                                                                                                                                                                                                                                                                                                                                                                      | A workflow run completes successfully.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | executor.ts: `WorkflowExecutor.execute`                                                                                                                    |
| `workflow:failed`              | `workflow: WorkflowState`, `error: string`, `errorCode?: string \| undefined`                                                                                                                                                                                                                                                                                                                                                  | A workflow run fails without a usable fallback.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | executor.ts: `WorkflowExecutor.execute`                                                                                                                    |
| `workflow:skipped`             | `workflow: WorkflowState`                                                                                                                                                                                                                                                                                                                                                                                                      | A workflow run is skipped because its `when` condition is false.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | executor.ts: `WorkflowExecutor.execute`                                                                                                                    |
| `workflow:gate`                | `workflow: WorkflowState`, `stepId: string`, `gate: string`, `verifier: string`, `status: "fail" \| "error" \| "pass"`, `durationMs: number`, `evidenceDigest: string \| null`                                                                                                                                                                                                                                                 | A verifier gate is evaluated. See [Governed Execution](../guides/GOVERNED-EXECUTION.md#running-a-workflow).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | executor.ts: `WorkflowExecutor.executeGate`                                                                                                                |
| `workflow:retry`               | `workflow: WorkflowState`, `stepId: string`, `attempt: number`, `maxRetries: number`, `delayMs: number`, `errorCode: string`                                                                                                                                                                                                                                                                                                   | A failed persona or team step is retried after `delayMs`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | executor.ts: `WorkflowExecutor.withRetry`                                                                                                                  |
| `workflow:escalation`          | `workflow: WorkflowState`, `stepId: string`, `persona: string`, `round: number`, `maxRounds: number`, `errorCode: string`                                                                                                                                                                                                                                                                                                      | A failed step is handed to the `on_failure` diagnosis persona.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | executor.ts: `WorkflowExecutor.runStep`                                                                                                                    |
| `workflow:fallback`            | `workflow: WorkflowState`, `persona: string`, `errorCode: string`                                                                                                                                                                                                                                                                                                                                                              | The run failed and the declared `fallback` persona takes over.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | executor.ts: `WorkflowExecutor.execute`, `executeNestedWorkflow`                                                                                           |
| `workflow:paused`              | `workflow: WorkflowState`, `step: string`, `reason: PauseReason`                                                                                                                                                                                                                                                                                                                                                               | A run is held at a step boundary (`pause`, an armed `breakpoint`, or a single `step`). Emitted **before** the step runs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | executor.ts: `WorkflowExecutor.runStep`                                                                                                                    |
| `workflow:iteration-limit`     | `workflow: WorkflowState`, `operator: "<->" \| "loop"`, `limit: number`                                                                                                                                                                                                                                                                                                                                                        | A bounded feedback loop (`<->`) or `loop` stopped because it reached its bound.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | executor.ts: `WorkflowExecutor.emitIterationLimit`                                                                                                         |
| `session:marker`               | `name: string`                                                                                                                                                                                                                                                                                                                                                                                                                 | A marker an operator placed in the stream (`/persona event emit x`). Nothing but a session produces it: the command language may not forge a runtime event.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | index.ts: `Runtime.emitMarker`                                                                                                                             |
| `approval:requested`           | `id: string`, `persona: string \| null`, `workflow: string \| null`, `kind: ApprovalKind \| "step"`, `target: string`, `decider: "human" \| "requester" \| "agent"`, `role: string \| null`, `agent: string \| null`, `withinMs: number`, `subjectDigest: string`                                                                                                                                                              | A decision was asked for (ADR-031, ADR-038): a capability call, a rule, a handover or a workflow `approval` step. `decider` says of whom: a human holding `role`, the `requester`, or the persona `agent` — a filter, not a human. The subject travels as a digest only.                                                                                                                                                                                                                                                                                                                                                                              | approval.ts: `obtainApproval`, called from index.ts: `PersonaInstance.obtain`, `Runtime.approveHandovers`; executor.ts: `WorkflowExecutor.executeApproval` |
| `approval:decided`             | `id: string`, `persona: string \| null`, `workflow: string \| null`, `kind: ApprovalKind \| "step"`, `target: string`, `decider: "human" \| "requester" \| "agent" \| "autonomous"`, `role: string \| null`, `agent: string \| null`, `outcome: "approved" \| "bypassed" \| ApprovalFailure`, `approver: string \| null`, `attestation: "host" \| "self" \| null`, `rationaleDigest: string \| null`, `durationMs: number`     | The request was decided, bypassed under autonomous mode, or not obtained. One per `approval:requested`. `decider` is who decided — `autonomous` when both autonomous keys bypassed it. `approver` is a 64-hex pseudonym, never an identity, and null unless a human decided; `rationaleDigest` is the SHA-256 of an agent's rationale, never its text.                                                                                                                                                                                                                                                                                                | approval.ts: `obtainApproval` (same callers as `approval:requested`)                                                                                       |
| `persona:autonomous`           | `persona: string`, `level: RiskLevel`, `written: string`, `waived: readonly RiskRequirement[]`                                                                                                                                                                                                                                                                                                                                 | A persona loaded under autonomous mode (ADR-030 D24): both keys turned. `waived` lists the requirements of its risk level it runs without.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | index.ts: `Runtime.recordRisk`                                                                                                                             |
| `persona:requirement-bypassed` | `persona: string`, `level: RiskLevel`, `requirement: RiskRequirement`, `capability: string \| null`                                                                                                                                                                                                                                                                                                                            | One requirement an autonomous persona runs without, at load (`capability: null`) or for one capability call its level puts under approval. Written to the audit log before the effect.                                                                                                                                                                                                                                                                                                                                                                                                                                                                | index.ts: `Runtime.recordRisk`                                                                                                                             |
| `persona:memory-view`          | `persona: string`, `layer: "exclude" \| "threads" \| "dedupe" \| "compress" \| "prioritize" \| "window" \| "shared"`, `dropped: number`, `added: number`                                                                                                                                                                                                                                                                       | A declared memory layer changed what the model sees (ADR-020 D6): entries left out, deduplicated, compressed into a fabricated summary, or shared entries brought in. Counters only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | index.ts: `PersonaInstance.emitView`                                                                                                                       |
| `persona:cache-hit`            | `persona: string`, `key: string`, `ageMs: number`                                                                                                                                                                                                                                                                                                                                                                              | `cache: exact(…)` answered without a model call (ADR-020 D9). `key` is the SHA-256 of the request, never the request.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | index.ts: `PersonaInstance.generateResponse`                                                                                                               |
| `knowledge:shared`             | `persona: string`, `topic: string`, `source: "model" \| "host"`, `id: string`                                                                                                                                                                                                                                                                                                                                                  | An entry was published to `share { }` (ADR-020 D7), by the model through `share_knowledge` or by the host through `runtime.share`. Identifiers only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | index.ts: `Runtime.publishKnowledge`                                                                                                                       |
| `session:forgotten`            | `scope: "persona" \| "session"`, `persona: string \| null`, `conversation: number`, `judgements: number`, `sessionEntries: number`, `sharedEntries: number`, `cachedResponses: number`                                                                                                                                                                                                                                         | An erasure ran (ADR-020 D8, GDPR art. 17): what went, counted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | index.ts: `Runtime.forget`                                                                                                                                 |
| `hook:invoked`                 | `entityKind: HookEntityKind`, `entity: string`, `hook: "onActivate" \| "onDeactivate" \| "onError" \| "onMessage" \| "onStep" \| "onComplete" \| "beforeMerge" \| "afterMerge" \| "onSpawn" \| "onDespawn" \| "onTimeout" \| "onRetry"`, `capability: string`, `timing: "pre" \| "post"`, `outcome: HookOutcome`, `errorCode: string \| null`, `durationMs: number`, `argumentsDigest: string`, `resultDigest: string \| null` | A lifecycle hook ran its capability, or was refused. Digests only. See [Lifecycle Hooks](../reference/LANGUAGE.md#lifecycle-hooks).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | hooks.ts: `HookRunner.invoke`                                                                                                                              |
| `error`                        | `error: Error`, `context?: Record<string, unknown> \| undefined`                                                                                                                                                                                                                                                                                                                                                               | An unhandled runtime error: a handler that threw or rejected (reported with `context: { event: <original type> }`), or the right-hand side of an async pipe (`~>`) that rejected.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | index.ts: `Runtime.emit`; executor.ts: `WorkflowExecutor.executeAsyncPipe`                                                                                 |

### `RuntimeEventHandler`

```typescript
export type RuntimeEventHandler = (event: RuntimeEvent) => void | Promise<void>;
```

A handler may be synchronous or return a `Promise`. A handler that throws, or
whose returned promise rejects, is isolated by the dispatcher — see
[`dispatchRuntimeEvent`](#dispatchruntimeevent) — and never interrupts the
runtime or other handlers.

---

## Event summaries (`describeRuntimeEvent`)

`describeRuntimeEvent(event: RuntimeEvent): RuntimeEventSummary`
(`src/runtime/events/summary.ts`) converts any `RuntimeEvent` into a
content-free summary used by every built-in logger and adapter.

```typescript
export type EventLevel = 'debug' | 'info' | 'warn' | 'error';

export interface RuntimeEventSummary {
  readonly level: EventLevel;
  readonly message: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export const MAX_SUMMARY_ERROR_CHARS = 500;
```

Error text embedded in `message`/`data` (from `error.message`, `workflow:failed`'s
`error`, etc.) is truncated to `MAX_SUMMARY_ERROR_CHARS` characters.

| `type`                         | `level`                                                                                    | `message`                                                                                                                                                                                                      |
| ------------------------------ | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `persona:activated`            | `info`                                                                                     | `Persona "<name>" activated`                                                                                                                                                                                   |
| `persona:deactivated`          | `info`                                                                                     | `Persona "<name>" deactivated`                                                                                                                                                                                 |
| `persona:message`              | `debug`                                                                                    | `Persona "<name>" received a message`                                                                                                                                                                          |
| `persona:response`             | `info`                                                                                     | `Persona "<name>" responded` (or `... in <ms>ms` when `response.metadata.duration` is set)                                                                                                                     |
| `team:formed`                  | `info`                                                                                     | `Team "<name>" formed`                                                                                                                                                                                         |
| `team:disbanded`               | `info`                                                                                     | `Team "<name>" disbanded`                                                                                                                                                                                      |
| `team:merge`                   | `info`                                                                                     | `Team "<name>" merged <n> responses`                                                                                                                                                                           |
| `workflow:started`             | `info`                                                                                     | `Workflow "<name>" started`                                                                                                                                                                                    |
| `workflow:step`                | `warn` if `step.status === 'failed'`, else `debug`                                         | `Workflow "<name>" <step.type> step "<step.name>" <step.status>`                                                                                                                                               |
| `workflow:completed`           | `info`                                                                                     | `Workflow "<name>" completed` (with a duration suffix when known)                                                                                                                                              |
| `workflow:failed`              | `error`                                                                                    | `Workflow "<name>" failed (<errorCode ?? 'UNCLASSIFIED'>)`                                                                                                                                                     |
| `workflow:skipped`             | `info`                                                                                     | `Workflow "<name>" skipped: its when condition is false`                                                                                                                                                       |
| `workflow:gate`                | `info` if `status === 'pass'`, else `warn`                                                 | `Gate "<gate>" (<verifier>) <status>`                                                                                                                                                                          |
| `workflow:retry`               | `warn`                                                                                     | `Retrying step after <errorCode> (attempt <attempt>/<maxRetries>, in <delayMs>ms)`                                                                                                                             |
| `workflow:escalation`          | `warn`                                                                                     | `Escalating failed step to "<persona>" (round <round>/<maxRounds>)`                                                                                                                                            |
| `workflow:fallback`            | `warn`                                                                                     | `Workflow "<name>" failed (<errorCode>); fallback "<persona>" runs`                                                                                                                                            |
| `workflow:iteration-limit`     | `warn`                                                                                     | `Workflow "<name>": <operator> stopped at its bound of <limit>`                                                                                                                                                |
| `hook:invoked`                 | `info` if `outcome === 'served'`, else `warn`                                              | `@<hook>(<capability>) on <entityKind> "<entity>": <outcome>` (with ` (<errorCode>)` when set)                                                                                                                 |
| `error`                        | `error`                                                                                    | `Runtime error: <message, truncated>`                                                                                                                                                                          |
| `persona:spawned`              | `info`                                                                                     | Spawned <count> extra instance(s) of "<persona>"                                                                                                                                                               |
| `persona:despawned`            | `info`                                                                                     | Removed <count> extra instance(s) of "<persona>"                                                                                                                                                               |
| `persona:variant-selected`     | `info`                                                                                     | Persona "<instance key>" answers as its variant                                                                                                                                                                |
| `persona:args-refused`         | `warn`                                                                                     | Persona "<persona>" refused its arguments (<reason>: parameter "<parameter>")                                                                                                                                  |
| `persona:swapped`              | `info`                                                                                     | Persona "<persona>" swapped: <changed> changed; session <overridden> overridden by the file; session <preserved> kept; rebuilt <children> (each clause only when non-empty)                                    |
| `persona:contract-failed`      | `warn` if `willRegenerate`, else `error`                                                   | Persona "<name>" violated contract "<contract>" (<verifier>) on attempt <attempt>/<maxAttempts>                                                                                                                |
| `command:executed`             | `info`                                                                                     | Command <command>: <summary, truncated>                                                                                                                                                                        |
| `command:failed`               | `warn`                                                                                     | Command <command> refused: <summary, truncated>                                                                                                                                                                |
| `persona:stream-mode`          | `info`                                                                                     | Persona "<name>" streamed in <mode> mode (<reason>)                                                                                                                                                            |
| `persona:capability`           | `info` if `served`, else `warn`                                                            | Persona "<persona>" capability "<capability>": <outcome> (<ms>ms)                                                                                                                                              |
| `persona:access`               | `info` if `allowed`, else `warn`                                                           | Persona "<persona>" <capability>.<argument> (<kind>) or `request scope`: <outcome>, plus ` by "<rule>"` when a rule decided (<ms>ms)                                                                           |
| `persona:lock-refused`         | `warn`                                                                                     | Persona "<persona>" is locked: <path> refused, with ` on team "<team>"` and ` (<reason>)` when set                                                                                                             |
| `persona:handover`             | `warn` if `rights.gained` or `rights.undecided` is non-empty, else `info`                  | Persona "<from>" handed over to "<to>": <n> message(s) moved; rights gained <n>, lost <n>                                                                                                                      |
| `team:handover`                | `warn` if any moved member gained or has undecided rights, else `info`                     | Team "<from>" handed over to "<to>": <n> kept, <n> moved, <n> dropped, <n> started empty                                                                                                                       |
| `persona:context-trimmed`      | `warn`                                                                                     | Persona "<persona>" dropped <dropped> older turn(s) to fit a <window>-token window                                                                                                                             |
| `team:delegated`               | `info`                                                                                     | Team "<name>" delegated "<topic>" to <member>                                                                                                                                                                  |
| `team:debate-round`            | `info`                                                                                     | Team "<team>" debate round <round>/<rounds>: <responses> answered, agreement <agreement>                                                                                                                       |
| `team:custom-merge`            | `info` if `merged`, `warn` if `cancelled`, else `error`                                    | Team "<team>" merge strategy "<strategy>": <outcome> (<responses> responses, <ms>ms)                                                                                                                           |
| `router:selected`              | `info`                                                                                     | Router "<router>" selected <target> (rule <n+1>, or `fallback: no rule matched`)                                                                                                                               |
| `team:member-failed`           | `warn` if `willRetry`, else `error`                                                        | Team "<name>" member "<member>" failed, retrying in <delayMs>ms (or `failed and will not be retried`)                                                                                                          |
| `workflow:paused`              | `info`                                                                                     | Workflow "<name>" held before "<step>" (<reason>)                                                                                                                                                              |
| `session:marker`               | `info`                                                                                     | Marker "<name>"                                                                                                                                                                                                |
| `approval:requested`           | `info`                                                                                     | Approval of <kind> <target> (for "<persona>", in workflow "<workflow>" when set) requested from role "<role>", the person driving the session, or agent "<agent>" (a persona — not a human) (<withinMs/1000>s) |
| `approval:decided`             | `info` if `approved`, else `warn` (a refusal, a failure and an autonomous bypass all warn) | Approval of <kind> <target> (for "<persona>" when set): <outcome> (by agent "<agent>" when an agent decided) (<ms>ms)                                                                                          |
| `persona:autonomous`           | `warn`                                                                                     | Persona "<persona>" is autonomous at risk <level>: waives <waived, or `approval at run time`>                                                                                                                  |
| `persona:requirement-bypassed` | `warn`                                                                                     | Persona "<persona>" runs without <requirement> (for "<capability>" when set) (risk <level>, autonomous)                                                                                                        |
| `persona:memory-view`          | `info` if `layer === 'shared'`, else `warn`                                                | Persona "<persona>" received <added> shared entr(y/ies), or Persona "<persona>" memory <layer>: <dropped> message(s) left out (plus `, <added> fabricated summary added`)                                      |
| `persona:cache-hit`            | `info`                                                                                     | Persona "<persona>" answered from its cache (<ageMs>ms old), no model call                                                                                                                                     |
| `knowledge:shared`             | `info`                                                                                     | Persona "<persona>" shared to "<topic>" (<source>)                                                                                                                                                             |
| `session:forgotten`            | `warn`                                                                                     | Session memory erased, or Persona "<persona>" memory erased                                                                                                                                                    |

`data` carries only identifiers, counts, statuses, timings and (for
`persona:response`) token usage — never message/response content, workflow
`input`/`output`, or persona configuration/memory. Per type:

| `type`                                      | `data` fields                                                                                                                                                                                                         |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `persona:activated` / `persona:deactivated` | `personaId`, `persona` (name)                                                                                                                                                                                         |
| `persona:message`                           | `personaId`, `persona`, `messageId`, `from`                                                                                                                                                                           |
| `persona:response`                          | `personaId`, `persona`, `responseId`, `runId?`, `stepId?`, `provider?`, `model`, `durationMs`, `tokens?` (`{ prompt, completion, cacheRead, cacheWrite, total }` or just `{ total }` when only `tokensUsed` is known) |
| `team:formed` / `team:disbanded`            | `teamId`, `team` (name), `members` (count)                                                                                                                                                                            |
| `team:merge`                                | `teamId`, `team`, `mergeMode`, `responses` (count)                                                                                                                                                                    |
| `workflow:started` / `workflow:skipped`     | `runId`, `workflow` (name)                                                                                                                                                                                            |
| `workflow:step`                             | `runId`, `workflow`, `stepId`, `stepType`, `step` (name), `status`, `errorCode?`, `durationMs?`                                                                                                                       |
| `workflow:completed`                        | `runId`, `workflow`, `durationMs?`, `fallbackUsed?`                                                                                                                                                                   |
| `workflow:failed`                           | `runId`, `workflow`, `status`, `errorCode`, `error` (truncated), `durationMs?`                                                                                                                                        |
| `workflow:gate`                             | `runId`, `workflow`, `stepId`, `gate`, `verifier`, `status`, `durationMs`, `evidenceDigest`                                                                                                                           |
| `workflow:retry`                            | `runId`, `workflow`, `stepId`, `attempt`, `maxRetries`, `delayMs`, `errorCode`                                                                                                                                        |
| `workflow:escalation`                       | `runId`, `workflow`, `stepId`, `persona`, `round`, `maxRounds`, `errorCode`                                                                                                                                           |
| `workflow:fallback`                         | `runId`, `workflow`, `persona`, `errorCode`                                                                                                                                                                           |
| `workflow:iteration-limit`                  | `runId`, `workflow`, `operator`, `limit`                                                                                                                                                                              |
| `hook:invoked`                              | `entityKind`, `entity`, `hook`, `capability`, `timing`, `outcome`, `errorCode`, `durationMs` (the digests stay on the event)                                                                                          |
| `error`                                     | `errorName`, `error` (truncated), `context?`                                                                                                                                                                          |
| `persona:spawned`                           | `persona`, `count`, `instances`                                                                                                                                                                                       |
| `persona:despawned`                         | `persona`, `count`                                                                                                                                                                                                    |
| `persona:variant-selected`                  | `persona` (the instance key), `declared`, `bindings` (member names), `promptDigest`                                                                                                                                   |
| `persona:args-refused`                      | `persona`, `parameter?`, `reason` — never the value                                                                                                                                                                   |
| `persona:swapped`                           | `persona`, `from?`, `to`, `changed`, `preserved`, `overridden`, `teams`, `children`, `messagesKept`, `active`, `instances?`                                                                                           |
| `persona:contract-failed`                   | `personaId`, `persona`, `contract`, `verifier`, `status`, `attempt`, `maxAttempts`, `willRegenerate`, `evidenceDigest?`, `durationMs`                                                                                 |
| `command:executed`                          | `command`, `changed`                                                                                                                                                                                                  |
| `command:failed`                            | `command`                                                                                                                                                                                                             |
| `persona:stream-mode`                       | `personaId`, `persona`, `mode`, `reason`                                                                                                                                                                              |
| `persona:capability`                        | `persona`, `capability`, `implementation?`, `outcome`, `argumentsDigest`, `resultDigest?`, `durationMs`, `bound?` (member names)                                                                                      |
| `persona:access`                            | `persona`, `capability?`, `argument`, `kind`, `rule?`, `outcome`, `valueDigest`, `resolver?`, `evidenceDigest?`, `durationMs` (never the value)                                                                       |
| `persona:lock-refused`                      | `persona`, `path`, `team?`, `reason?` (truncated)                                                                                                                                                                     |
| `persona:handover`                          | `handoverId`, `from`, `to`, `memoryMessages`, `droppedMessages`, `contextKeys`, `factKeys`, `gained`, `undecided`, `lost` (count), `unchanged` (count), `durationMs`                                                  |
| `team:handover`                             | `handoverId`, `from`, `to`, `kept`, `moved` (`"from→to"` strings), `dropped`, `started`, `durationMs`                                                                                                                 |
| `persona:context-trimmed`                   | `persona`, `dropped`, `kept`, `estimatedTokens`, `window`                                                                                                                                                             |
| `team:delegated`                            | `teamId`, `team`, `topic`, `member`                                                                                                                                                                                   |
| `team:debate-round`                         | `team`, `round`, `rounds`, `responses`, `agreement`, `consensusReached`                                                                                                                                               |
| `team:custom-merge`                         | `team`, `strategy`, `outcome`, `responses`, `absent`, `inputDigest`, `resultDigest?`, `attribution`, `durationMs`                                                                                                     |
| `router:selected`                           | `router`, `target`, `targetKind`, `persona` or `team` (the target, so its audit policy applies — ADR-043 D9), `rule`, `runId?`, `stepId?`                                                                             |
| `team:member-failed`                        | `teamId`, `team`, `member`, `attempt`, `maxRetries`, `delayMs`, `errorCode`                                                                                                                                           |
| `workflow:paused`                           | `runId`, `workflow`, `step`, `reason`                                                                                                                                                                                 |
| `session:marker`                            | `marker`                                                                                                                                                                                                              |
| `approval:requested`                        | `id`, `persona?`, `workflow?`, `kind`, `target`, `decider`, `role?`, `agent?`, `withinMs`, `subjectDigest`                                                                                                            |
| `approval:decided`                          | `id`, `persona?`, `workflow?`, `kind`, `target`, `decider`, `role?`, `agent?`, `outcome`, `approver?` (pseudonym), `attestation?`, `rationaleDigest?`, `durationMs`                                                   |
| `persona:autonomous`                        | `persona`, `level`, `written`, `waived`                                                                                                                                                                               |
| `persona:requirement-bypassed`              | `persona`, `level`, `requirement`, `capability?`                                                                                                                                                                      |
| `persona:memory-view`                       | `persona`, `layer`, `dropped`, `added`                                                                                                                                                                                |
| `persona:cache-hit`                         | `persona`, `key` (request digest), `ageMs`                                                                                                                                                                            |
| `knowledge:shared`                          | `persona`, `topic`, `source`, `id`                                                                                                                                                                                    |
| `session:forgotten`                         | `scope`, `persona?`, `conversation`, `judgements`, `sessionEntries`, `sharedEntries`, `cachedResponses`                                                                                                               |

`undefined` fields are omitted from `data` rather than serialized as `null`.

---

## Core types

From `src/runtime/events/types.ts`:

```typescript
export type { RuntimeEvent, RuntimeEventHandler } from '../index.js';

/** The discriminant of RuntimeEvent, e.g. 'workflow:failed'. */
export type RuntimeEventType = RuntimeEvent['type'];

/** Predicate used by EventEmitter#onFiltered. */
export type EventFilter = (event: RuntimeEvent) => boolean;

/** A handler narrowed to a single event type, used by EventEmitter#onType. */
export type TypedEventHandler<T extends RuntimeEventType> = (
  event: Extract<RuntimeEvent, { type: T }>
) => void | Promise<void>;
```

`TypedEventHandler<T>` is how you get a fully-typed payload for one event
without a manual type guard:

```typescript
import type { TypedEventHandler } from '@pcl/sdk/runtime';

const onGate: TypedEventHandler<'workflow:gate'> = (event) => {
  // event.status, event.gate, event.verifier, event.durationMs are all typed
  if (event.status !== 'pass') {
    console.warn(`gate ${event.gate} ${event.status}`);
  }
};

emitter.onType('workflow:gate', onGate);
```

---

## `EventEmitter`

`src/runtime/events/emitter.ts`. Construct with the factory:

```typescript
export function createEventEmitter(): EventEmitter;
```

### Methods

| Method       | Signature                                                                                                                 | Behavior                                                                                        |
| ------------ | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `on`         | `on(handler: RuntimeEventHandler): () => void`                                                                            | Subscribes to every event. Returns an unsubscribe function.                                     |
| `onFiltered` | `onFiltered(filter: EventFilter, handler: RuntimeEventHandler): () => void`                                               | Subscribes only to events for which `filter(event)` is `true`. Returns an unsubscribe function. |
| `onType`     | `onType<T extends RuntimeEventType>(type: T, handler: TypedEventHandler<T>): () => void`                                  | Subscribes to one event type with a narrowed payload. Returns an unsubscribe function.          |
| `off`        | `off(handler: RuntimeEventHandler): void`                                                                                 | Removes a handler previously added with `on`.                                                   |
| `clear`      | `clear(): void`                                                                                                           | Removes every handler (all subscription kinds).                                                 |
| `emit`       | `emit(event: RuntimeEvent): void`                                                                                         | Synchronous fan-out to all matching handlers; each call is isolated (see below).                |
| `emitAsync`  | `emitAsync(event: RuntimeEvent): Promise<void>`                                                                           | Same fan-out, but awaits every handler's returned promise (via `Promise.all`) before resolving. |
| `getStats`   | `getStats(): { handlerCount: number; emitCount: number; errorCount: number; typedHandlerCounts: Record<string, number> }` | Snapshot of emitter usage.                                                                      |
| `resetStats` | `resetStats(): void`                                                                                                      | Resets `emitCount` and `errorCount` to `0`. Does not remove handlers.                           |

### Error isolation

Every handler invocation — sync or async — is wrapped individually. A
throwing handler, or a handler whose promise rejects, does not stop the
other handlers or the emit call. `errorCount` is incremented, the error is
logged (`console.error('[PCL EventEmitter] Handler error:', error)`), and a
synthetic event is re-emitted:

```typescript
{
  type: 'error',
  error, // the thrown/rejected value
  context: { event: event.type, handler: handler.name },
}
```

This re-emission is guarded so that a failure inside an `error`-type
handler cannot recurse.

### Example

```typescript
import { createEventEmitter } from '@pcl/sdk/runtime';

const emitter = createEventEmitter();

const unsubscribe = emitter.on((event) => {
  console.log(event.type);
});

emitter.onType('workflow:failed', (event) => {
  console.error(event.workflow.name, event.errorCode);
});

emitter.onFiltered(
  (event) => event.type.startsWith('workflow:'),
  (event) => recordWorkflowEvent(event)
);

emitter.emit({ type: 'workflow:started', workflow });

unsubscribe();
console.log(emitter.getStats());
```

---

## `dispatchRuntimeEvent`

`src/runtime/events/dispatch.ts`:

```typescript
export function dispatchRuntimeEvent(
  handlers: Iterable<RuntimeEventHandler>,
  event: RuntimeEvent,
  onError: (error: unknown, event: RuntimeEvent) => void
): void;
```

Iterates `handlers`, invoking each with `event`. A handler that throws
synchronously is caught immediately; a handler that returns a thenable has
`.then(undefined, (err) => onError(err, event))` attached so a later
rejection is also routed to `onError`. `Runtime`, `PersonaInstance`,
`TeamInstance` and the workflow executor emit through it; `EventEmitter` has
its own equivalent loop. Use it directly only when writing a custom emitter.

---

## Loggers

All loggers consume `describeRuntimeEvent` output — they never see raw
`persona:message`/`persona:response` content, workflow `input`/`output`, or
persona memory/configuration.

### `createConsoleLogger`

```typescript
export function createConsoleLogger(
  config?: ConsoleLoggerConfig
): RuntimeEventHandler;

export interface ConsoleLoggerConfig {
  readonly level?: LogLevel; // default: 'info'
  readonly timestamps?: boolean; // default: true
  readonly colors?: boolean; // default: true
  readonly pretty?: boolean; // default: false
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
```

Events below the configured `level` (using the `debug < info < warn < error`
ordering) are dropped. Each line is `[timestamp?] [LEVEL] [type] message[context]`,
written with `console.error` for `level: 'error'` and `console.log`
otherwise.

```typescript
import { createConsoleLogger } from '@pcl/sdk/runtime';

runtime.on(createConsoleLogger({ level: 'warn', colors: false }));
```

### `createStructuredLogger`

```typescript
export function createStructuredLogger(
  config?: StructuredLoggerConfig
): RuntimeEventHandler;

export interface StructuredLoggerConfig {
  readonly metadata?: Record<string, unknown>; // default: {}
  readonly includeStack?: boolean; // default: true
  readonly output?: (entry: StructuredLogEntry) => void; // default: console.log(JSON.stringify(entry))
  readonly now?: () => Date; // default: () => new Date()
}

export interface StructuredLogEntry {
  readonly timestamp: string; // ISO 8601, from config.now()
  readonly level: EventLevel;
  readonly event: string; // RuntimeEventType
  readonly message: string;
  readonly data: Record<string, unknown>;
  readonly metadata?: Record<string, unknown>;
  readonly error?: {
    readonly message: string;
    readonly stack?: string; // present only when includeStack is true
    readonly name: string;
  };
}
```

`error` is populated for `type: 'error'` events (from the `Error` object)
and for `workflow:failed` (`name` is the `errorCode`, `message` is the
summary's `error` text). A throwing `output` function is not caught inside
the logger itself; it propagates to whatever dispatches the handler, which
isolates it (`Runtime` reports it as an `error` event, see
[Overview](#overview)).

```typescript
import { createStructuredLogger } from '@pcl/sdk/runtime';

runtime.on(
  createStructuredLogger({
    metadata: { service: 'pcl-runtime', env: process.env.NODE_ENV },
    output: (entry) => logStream.write(JSON.stringify(entry) + '\n'),
  })
);
```

### `createFileLogger`

```typescript
export function createFileLogger(config?: FileLoggerConfig): {
  handler: RuntimeEventHandler;
  close: () => Promise<void>;
};

export interface FileLoggerConfig {
  readonly directory?: string; // default: './logs'
  readonly filename?: string; // default: 'pcl-runtime'
  readonly maxSize?: number; // default: 10 * 1024 * 1024 (10 MiB)
  readonly maxFiles?: number; // default: 5
  readonly timestamps?: boolean; // default: true
  readonly pretty?: boolean; // default: false
}
```

Appends one JSON line per event to `<directory>/<filename>.log`:
`{ timestamp?, level, event, message, data }` (the same content-free summary
shape). Writes are batched with a 100 ms debounce (`flush()`); when the
buffered-plus-incoming size would exceed `maxSize`, the file is rotated
(`file` → `file.1` → `file.2` …, deleting the oldest file beyond `maxFiles`).
Call `close()` on shutdown to flush pending writes and close the stream —
failing to do so can lose the last (debounced) batch.

```typescript
import { createFileLogger } from '@pcl/sdk/runtime';

const fileLogger = createFileLogger({ directory: './logs', maxFiles: 10 });
runtime.on(fileLogger.handler);

process.on('beforeExit', () => void fileLogger.close());
```

---

## Adapters

### Analytics — `createAnalyticsAdapter`

```typescript
export function createAnalyticsAdapter(
  config: AnalyticsAdapterConfig
): RuntimeEventHandler;

export interface AnalyticsAdapterConfig {
  readonly provider: AnalyticsProvider; // required
  readonly userId?: string; // default: 'anonymous'
  readonly globalProperties?: Record<string, unknown>; // default: {}
  readonly filter?: (event: RuntimeEvent) => boolean;
}

export interface AnalyticsProvider {
  track(
    event: string,
    properties: Record<string, unknown>
  ): void | Promise<void>;
  identify?(
    userId: string,
    traits: Record<string, unknown>
  ): void | Promise<void>;
}
```

`ANALYTICS_EVENT_NAMES: Readonly<Record<RuntimeEventType, string>>` maps
every event type to a human-readable analytics event name (this mapping is
typed against `Record<RuntimeEventType, string>`, so it cannot silently omit
a member of the union):

| `RuntimeEventType`         | Analytics event name       |
| -------------------------- | -------------------------- |
| `persona:activated`        | `Persona Activated`        |
| `persona:deactivated`      | `Persona Deactivated`      |
| `persona:message`          | `Persona Message Received` |
| `persona:response`         | `Persona Responded`        |
| `team:formed`              | `Team Formed`              |
| `team:disbanded`           | `Team Disbanded`           |
| `team:merge`               | `Team Responses Merged`    |
| `workflow:started`         | `Workflow Started`         |
| `workflow:step`            | `Workflow Step`            |
| `workflow:completed`       | `Workflow Completed`       |
| `workflow:failed`          | `Workflow Failed`          |
| `workflow:skipped`         | `Workflow Skipped`         |
| `workflow:gate`            | `Gate Evaluated`           |
| `workflow:retry`           | `Step Retry Scheduled`     |
| `workflow:escalation`      | `Step Escalated`           |
| `workflow:fallback`        | `Workflow Fallback Used`   |
| `workflow:iteration-limit` | `Iteration Limit Reached`  |
| `hook:invoked`             | `Lifecycle Hook Invoked`   |
| `error`                    | `Runtime Error`            |

The handler calls
`provider.track(ANALYTICS_EVENT_NAMES[event.type], { ...globalProperties, ...summary.data, eventType: event.type, userId, timestamp })`.
`provider.track` failures are caught and logged
(`console.error('[AnalyticsAdapter] Failed to track event:', error)`), never
thrown back into the runtime.

```typescript
import { createAnalyticsAdapter } from '@pcl/sdk/runtime';

runtime.on(
  createAnalyticsAdapter({
    provider: segmentProvider,
    userId: currentUser.id,
    filter: (event) => event.type !== 'persona:message',
  })
);
```

### Error tracking — `createErrorTrackingAdapter`

```typescript
export function createErrorTrackingAdapter(
  config: ErrorTrackingAdapterConfig
): RuntimeEventHandler;

export interface ErrorTrackingAdapterConfig {
  readonly provider: ErrorTrackingProvider; // required
  readonly environment?: string; // default: 'development'
  readonly release?: string; // default: 'unknown'
  readonly globalTags?: Record<string, string>; // default: {}
  readonly captureBreadcrumbs?: boolean; // default: true
}

export interface ErrorTrackingProvider {
  captureException(
    error: Error,
    context?: Record<string, unknown>
  ): string | Promise<string>;
  captureMessage?(message: string, level: EventLevel): string | Promise<string>;
  setUser?(user: Record<string, unknown>): void;
  setContext?(key: string, context: Record<string, unknown>): void;
}

export interface Breadcrumb {
  readonly type: string;
  readonly timestamp: Date;
  readonly message: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export function getBreadcrumbs(): readonly Breadcrumb[];
export function clearBreadcrumbs(): void;
```

`type: 'error'` events are captured with `event.error` directly.
`workflow:failed` events are captured by synthesizing an `Error` (`name`:
`errorCode ?? 'WorkflowError'`, `message`: the summary's `error` text) —
there is no separate `workflow:error` event; see
[Migration](#migration-from-the-previous-event-names).

Every other event, when `captureBreadcrumbs` is `true`, is appended as a
breadcrumb (ring buffer of `MAX_BREADCRUMBS = 50`, oldest dropped first);
the most recent `BREADCRUMBS_PER_ERROR = 10` breadcrumbs are attached to the
`context` passed to `captureException`. Capture failures are caught and
logged (`console.error('[ErrorTrackingAdapter] Failed to capture error:', captureError)`).

```typescript
import { createErrorTrackingAdapter } from '@pcl/sdk/runtime';

runtime.on(
  createErrorTrackingAdapter({
    provider: sentryProvider,
    environment: process.env.NODE_ENV ?? 'development',
    release: process.env.GIT_SHA,
  })
);
```

### Database — `createDatabaseAdapter`

```typescript
export function createDatabaseAdapter(config: DatabaseAdapterConfig): {
  handler: RuntimeEventHandler;
  close: () => Promise<void>;
};

export interface DatabaseAdapterConfig {
  readonly provider: DatabaseProvider; // required
  readonly eventsTable?: string; // default: 'pcl_events'
  readonly personaExecutionsTable?: string; // default: 'pcl_persona_executions'
  readonly workflowExecutionsTable?: string; // default: 'pcl_workflow_executions'
  readonly costsTable?: string; // default: 'pcl_costs'
  readonly batchSize?: number; // default: 10
  readonly flushInterval?: number; // default: 1000 (ms)
  readonly maxBufferedEvents?: number; // default: 1000
  readonly filter?: (event: RuntimeEvent) => boolean;
  readonly costCalculator?: CostCalculator;
}

export interface DatabaseProvider {
  insert(table: string, data: Record<string, unknown>): Promise<void>;
  insertMany?(
    table: string,
    data: readonly Record<string, unknown>[]
  ): Promise<void>;
  close?(): Promise<void>;
}
```

`getDroppedEventCount(): number` returns how many events were discarded
because the in-memory retry buffer exceeded `maxBufferedEvents` while
inserts kept failing.

**Buffering:** every matching event is added to a batch; the batch flushes
either when it reaches `batchSize` or every `flushInterval` ms (a `setInterval`
that is `.unref()`'d, so it never keeps the process alive). A failed flush
re-queues the batch at the front for the next attempt; once the buffer would
exceed `maxBufferedEvents`, the oldest buffered events are dropped instead
(counted by `getDroppedEventCount()`). `provider.insertMany` is used when
available, otherwise `provider.insert` is called once per row. All flush and
per-table write failures are caught and logged
(`console.error('[DatabaseAdapter] Failed to flush events:', ...)` /
`'Failed to store specialized record:'`), never thrown. `close()` stops the
flush timer, flushes once more, and calls `provider.close?.()`.

**Tables written** (column lists, not full schemas — types are whatever the
`DatabaseProvider` implementation persists them as):

| Table (config key, default)                           | Written on                                                                                                            | Columns                                                                                                                                                                                                                                  |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `eventsTable` (`pcl_events`)                          | every event that passes `filter`                                                                                      | `type`, `level`, `message`, `timestamp`, `data` (JSON string)                                                                                                                                                                            |
| `personaExecutionsTable` (`pcl_persona_executions`)   | `persona:response`                                                                                                    | `personaId`, `personaName`, `responseId`, `runId`, `stepId`, `model`, `durationMs`, `promptTokens`, `completionTokens`, `cacheReadTokens`, `cacheWriteTokens`, `totalTokens`, `timestamp` (missing numeric fields are written as `null`) |
| `costsTable` (`pcl_costs`)                            | `persona:response`, only when `usage`, `model`, and `costCalculator` are all present and the calculated cost is known | `provider`, `model`, `personaId`, `runId`, `stepId`, `promptTokens`, `completionTokens`, `cacheReadTokens`, `cacheWriteTokens`, `cost`, `timestamp`                                                                                      |
| `workflowExecutionsTable` (`pcl_workflow_executions`) | `workflow:completed`, `workflow:failed`, `workflow:skipped`                                                           | `runId`, `workflow`, `status`, `durationMs`, `errorCode`, `fallbackUsed`, `timestamp`                                                                                                                                                    |

```typescript
import { createDatabaseAdapter } from '@pcl/sdk/runtime';

const db = createDatabaseAdapter({
  provider: postgresProvider,
  costCalculator: myCostCalculator,
  batchSize: 25,
});
runtime.on(db.handler);

process.on('beforeExit', () => void db.close());
```

---

## Data minimization

Every built-in logger and adapter in this document is built on
`describeRuntimeEvent`, which never includes prompt or response content,
workflow `input`/`output`, persona memory, or persona configuration —
only identifiers (`personaId`, `runId`, `stepId`, …), names, statuses,
durations, and token/cost counts. This is a deliberate choice, not an
omission: shipping content-free summaries to loggers/analytics/error
tracking/databases by default avoids leaking sensitive data into systems
that were not necessarily provisioned to hold it (GDPR art. 5(1)(c), data
minimization).

A host application that genuinely needs message or response content —
for debugging, audit, or product features — should subscribe to
`runtime.on(handler)` directly and read the full, typed `RuntimeEvent`
payload (e.g. `event.message.content`, `event.response.content`,
`event.workflow.input`/`output`) itself; the built-in handlers documented
above intentionally do not expose it. That host is then responsible for its
own redaction and retention policy.

Two building blocks in `@pcl/sdk/observability` help with this:

- `redact(text, options?)` (`src/observability/redaction.ts`) — best-effort
  masking of secrets (private keys, JWTs, bearer tokens, API keys, AWS/GitHub
  tokens) and personal data (emails, IBANs, payment card numbers) in a
  string. It is pattern matching, not anonymization — treat redacted output
  as reduced risk, not as safe to retain indefinitely (GDPR recital 26).
- `traceWorkflows(runtime, options?)` (`src/observability/workflow-tracing.ts`)
  — subscribes to `RuntimeEvent`s and emits OpenTelemetry spans (one per
  workflow run, one child span per step) with no prompt/response/input/output
  captured unless `{ captureContent: true }` is set, in which case content is
  redacted via `redact()` and truncated to `maxContentLength`. See
  [Governed Execution → Tracing](../guides/GOVERNED-EXECUTION.md#tracing) for
  the full span/attribute layout.

---

## Migration from the previous event names

An earlier draft of this document (and of `docs/guides/EVENT-SYSTEM.md`)
described a second, incompatible event union — `persona:before`,
`persona:after`, `persona:error`, `workflow:start`, `workflow:step` (with
`stepName`/`stepIndex`/`totalSteps`), `workflow:complete`, `workflow:error`,
`llm:call`, `llm:response`, `llm:error`, a `timestamp` field on every event,
and exported types like `PersonaBeforeEvent`/`LLMResponseEvent`/`WorkflowCompleteEvent`
— that the runtime never actually emitted. That union has been removed. The
table below maps each removed name to what to use instead.

| Removed                                                                                                                                                                                                              | Replacement                                                                                                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `persona:before`                                                                                                                                                                                                     | `persona:message` (fired when the persona receives the message that will drive its response; there is no separate "about to execute" event)                                                                                                  |
| `persona:after`                                                                                                                                                                                                      | `persona:response` — duration is `response.metadata.duration` (ms), not a `timestamp` diff                                                                                                                                                   |
| `persona:error`                                                                                                                                                                                                      | No equivalent event. A persona/provider failure surfaces as `workflow:step` with `status: 'failed'`, then `workflow:retry` (if retries remain) or `workflow:failed` with `errorCode: 'PROVIDER_INVOCATION'` (or another provider error code) |
| `workflow:start`                                                                                                                                                                                                     | `workflow:started`                                                                                                                                                                                                                           |
| `workflow:step` (old shape: `stepName`, `stepIndex`, `totalSteps`)                                                                                                                                                   | `workflow:step` (new shape: `step: WorkflowStepState` with `id`, `name`, `type`, `status`, `error`; use `workflow.steps.length` for a total and `workflow.currentStep` for the index)                                                        |
| `workflow:complete`                                                                                                                                                                                                  | `workflow:completed`                                                                                                                                                                                                                         |
| `workflow:error`                                                                                                                                                                                                     | `workflow:failed` (`error: string`, `errorCode?: string`)                                                                                                                                                                                    |
| `llm:call`                                                                                                                                                                                                           | No equivalent event. There is no pre-call hook; instrument the `Provider` implementation directly if you need this, or use `traceWorkflows` for span-level visibility                                                                        |
| `llm:response`                                                                                                                                                                                                       | `persona:response` — model is `response.metadata.model`, token usage is `response.metadata.usage` (`TokenUsage`)                                                                                                                             |
| `llm:error`                                                                                                                                                                                                          | No equivalent event; see `persona:error` row above — provider failures surface through the workflow step lifecycle, not a dedicated LLM event                                                                                                |
| `timestamp` field on every event                                                                                                                                                                                     | Removed. `RuntimeEvent` members carry no `timestamp` field; handlers that need one should read their own clock (`Date.now()`) when the event is received, or use `StructuredLoggerConfig.now` for logger output                              |
| `PersonaBeforeEvent`, `PersonaAfterEvent`, `PersonaErrorEvent`, `WorkflowStartEvent`, `WorkflowCompleteEvent`, `WorkflowErrorEvent`, `LLMCallEvent`, `LLMResponseEvent`, `LLMErrorEvent` (exported types)            | Removed. Use `Extract<RuntimeEvent, { type: '...' }>`, or the `TypedEventHandler<T>` helper documented above                                                                                                                                 |
| `PersonaBeforeListener`, `WorkflowCompleteListener`, `LLMResponseListener`, etc. (listener aliases)                                                                                                                  | Removed. Use `RuntimeEventHandler` or `TypedEventHandler<T>`                                                                                                                                                                                 |
| `runtime.once(event, listener)` / `runtime.off(event, listener)` / `runtime.listeners(event)` / `runtime.listenerCount(event)` / `runtime.removeAllListeners(event)` (Node `EventEmitter`-style, per-event-name API) | Removed. `runtime.on(handler)` returns an unsubscribe function in place of `off`; for per-type or filtered subscriptions and `clear()`, feed an `EventEmitter` (`runtime.on((event) => emitter.emit(event))`)                                |
