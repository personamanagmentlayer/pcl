# The sealed audit log

A PCL runtime can keep an **audit log**: one entry for every governed effect —
a capability call, an access decision, a handover, a hook, a custom merge, a
refused change to a locked persona — written **before** the effect happens,
chained so that any later change is visible, and sealed with the signing keys
`pcl sign` already uses.

This guide covers what is recorded, what the seal guarantees and what it does
not, and the three `pcl audit` commands.

## Turning it on

The host creates the log and hands it to the runtime:

```typescript
import { createAuditLog, createRuntime, DirectoryAuditSink } from '@pcl/sdk';

const audit = createAuditLog({
  sink: new DirectoryAuditSink('/var/log/pcl/audit'),
  level: 'standard', // the floor: 'none' | 'standard' | 'full'
  // retentionDays: 365, // optional — see "Retention"
  // subjectSalt: process.env.PCL_AUDIT_SALT, // optional — see "Who did it"
});

const runtime = createRuntime({ audit });
```

From the CLI, `pcl run`, `pcl repl` and `pcl cmd` take `--audit <dir>`: a
`DirectoryAuditSink` log at the `standard` floor, with no retention. With the
terminal approver, the session first writes an `approval:approver-declared`
intent — the approver's pseudonym, the roles declared with `--approver-role`
and `attestation: "self"` — once, before anything runs; a session whose
declaration cannot be written does not start.

`DirectoryAuditSink` writes one file per segment (`segment-000001.jsonl`, …).
A host can pass its own `AuditSink` instead — for example one that writes to
storage that enforces immutability (a WORM volume, an object store with a
retention lock). PCL detects alteration; such storage prevents it.

## What a persona declares

A persona says what it needs journalled with the ARAL `audit` section, which
PCL **applies**:

```pcl
persona Reviewer {
  intent: "review a diff"
  audit: { auditability: { audit_level: "full", record_tool_calls: true } }
}
```

| `audit_level` | Journalled for this persona                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"none"`      | nothing it asks for itself                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `"standard"`  | capability calls (`persona:capability`, unless `record_tool_calls: false`), access decisions (`persona:access`), lock refusals (`persona:lock-refused`), an escalation on low confidence, or an answer whose confidence was not measured so none could be decided (`persona:escalation`, ADR-067), a program a host loaded without `analyze()` (`runtime:load-unanalysed`, ADR-080), an inline workflow analysed or saved (`workflow:inline`), the images sent to a provider, by digest (`persona:images`, ADR-063), handovers (`persona:handover`, `team:handover`), contract failures (`persona:contract-failed`), approval decisions (`approval:decided`, a refusal included), gates (`workflow:gate`), hooks (`hook:invoked`), custom merges (`team:custom-merge`), commands (`command:executed`, `command:failed`), persona lifecycle (`persona:activated`, `persona:deactivated`, `persona:swapped`), the variant a parameterised persona answers as and a refused argument (`persona:variant-selected`, `persona:args-refused`, ADR-043), the target a router selects (`router:selected`), a declared state machine's transitions and outcome (`state_machine:transition`, `state_machine:completed`, `state_machine:failed`, ADR-052), workflow start and end (`workflow:started`, `workflow:completed`, `workflow:failed`), and every write to a persona's memory — a judgement set or replaced, a snapshot put back, entries retention removed (`persona:memory-written`), an operation of its own `memory { manage }` (`persona:memory-managed`), a publication to `share { }` (`knowledge:shared`) and an erasure (`session:forgotten`), as counters, never a key or a value (ADR-083) |
| `"full"`      | every event except `error` — model calls and messages included, as digests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

An agent's instantiation, a refused one and its retirement
(`persona:instantiated`, `persona:slot-refused`, `persona:retired`, ADR-044)
are journalled at every level, `"none"` included.

`record_tool_calls` (default: on unless the level is `"none"`) covers
capability calls.

- The **host's level is a floor**: a persona can raise it, never lower it. The
  strictest of the two applies.
- A persona that declares `"standard"` or `"full"` in a runtime with **no**
  audit log is refused at load: its file promises a journal nothing would keep.
- A child persona inherits its parent's audit and can only tighten it
  ([E_SEMANTIC_089](../reference/ERROR-CODES.md#e_semantic_089-audit-relaxed-by-a-child)).
- A malformed declaration is refused
  ([E_SEMANTIC_087](../reference/ERROR-CODES.md#e_semantic_087-audit-declaration-malformed),
  [E_SEMANTIC_088](../reference/ERROR-CODES.md#e_semantic_088-audit-declaration-contradicts-itself)).

## What an entry carries — and never carries

```json
{
  "at": "2026-10-18T10:30:45.123Z",
  "data": {
    "argumentsDigest": "9f2c…",
    "capability": "Search",
    "persona": "Reviewer"
  },
  "entity": "Reviewer",
  "hash": "…",
  "kind": "intent",
  "log": "…",
  "prev": "…",
  "schema": "pcl.audit.v1",
  "segment": 1,
  "seq": 41,
  "subject": null,
  "type": "capability"
}
```

An entry carries names, statuses, codes, durations and **SHA-256 digests**. It
never carries a prompt, a response, a message, a capability's arguments or
result, or memory content — the same minimisation every PCL logger applies. An
access decision carries a value in clear only when the persona declares
`audit_values: true` in its `access { }` block.

**Agents of a template** (ADR-044). An instantiation is journalled — intent
before the agent exists, then `persona:instantiated` — and so are a refused
instantiation (`persona:slot-refused`) and a retirement (`persona:retired`),
**whatever the declared or host level**, `"none"` included. A slot value is
never in an entry, under any setting: `persona:instantiated` carries, for each
slot, its name, its length and **HMAC-SHA-256 of the NFC value under
`subjectSalt`**, over a label of its own — so a customer named like a user id
does not share its pseudonym. The host, which keeps the salt, checks that a
value is an agent's by recomputing it:

```typescript
const digest = audit.slotDigest('Acme Corp'); // equals the journalled digest
```

Without the salt, the digest cannot be recomputed, so guessing values and
hashing them matches nothing. The same holds for the **digest of an agent's
prompt** (in `persona:instantiated`, `persona:variant-selected` and the handle
`instantiate` returns): it is an HMAC too, since a plain SHA-256 of a public
template filled with a guessed value would confirm the guess. Each purpose
derives its own key from the salt (HKDF-SHA-256), so a slot digest never equals
a prompt digest or a subject. Instantiating an agent therefore requires a log
created with a `subjectSalt`; without one, nothing is instantiated. The agent's
**name** is written in clear, as every persona's is, and the journal is
append-only: give agents opaque names, never personal data.

**What to alert on.** `persona:slot-refused` is a security signal: a burst of
`forbidden-character` or `shape` from one subject is someone probing the
validator; `template` refusals (an HTTP caller asking for a template outside
the route's allow-list) are a probe of the allow-list; `instance-limit` means
the cap is being exhausted. Each refusal is attributed to its caller's keyed
subject when the host names an `owner`.

`kind` is `intent` (written before the effect), `event` (the outcome) or
`segment:open` (the first entry of each file). Order is given by `seq`, never
by `at`, which is the host's clock.

## When the log cannot be written

**Fail closed.** The entry is written before the effect; when it cannot be
written, the effect does not happen and the operation fails with
`AuditUnavailableError` (code `AUDIT_UNAVAILABLE`):

- a capability call is not made, and the send fails;
- a model call (under `"full"`) is not made;
- a handover is refused and moves nothing;
- a `pre` hook (`onMessage`, `beforeMerge`) closes the flow; a `post` hook does
  not run and is recorded as `audit-unavailable`;
- a custom merge strategy is not called;
- an agent is not instantiated, and a retirement erases nothing (ADR-044).

If an outcome entry is lost after its effect, the log stays **failed**: every
later audited effect is refused until the storage is restored and the log is
checked with `pcl audit verify`. `AUDIT_UNAVAILABLE` is never retried, escalated
or recovered by a workflow `fallback`.

## Who did it

When the host knows the user behind a request, it attributes the entries to
them:

```typescript
await audit.runAs(userId, () =>
  runtime.getPersona('Reviewer')!.process(message)
);
```

The log never holds the id: `subject` is HMAC-SHA-256 of the id under
`subjectSalt`, a key the host keeps (at least 16 bytes, never in the log, never
in code). The same user gets the same pseudonym, so their entries can be found
by recomputing it; without the key, the pseudonym does not reveal the id.

## Sealing

The runtime holds **no private key** — the rule ADR-012 set for persona
signatures. The chain needs none: each entry carries the SHA-256 of the one
before it. Sealing is a separate act of the CLI, which holds the keys:

```bash
pcl keygen ops                                   # once
pcl audit seal /var/log/pcl/audit --signer ops \
  --key-ed25519 ops.ed25519.key --key-ml-dsa-65 ops.ml-dsa-65.key
```

`seal` signs the current head of the chain with the same hybrid Ed25519 +
ML-DSA-65 signature `pcl sign` produces, and appends the **anchor** to
`anchors.jsonl`. Run it as often as the exposure you accept: at the end of a
session, from a scheduler, on rotation.

## Verifying

```bash
pcl audit verify /var/log/pcl/audit --signer ops \
  --key-ed25519 ops.ed25519.pub --key-ml-dsa-65 ops.ml-dsa-65.pub [--require-sealed]
```

Exit 0 when the log verifies, 1 when it does not, 2 on a bad invocation. Each
fault names the entry it is about:

| Fault                   | Means                                                                                        |
| ----------------------- | -------------------------------------------------------------------------------------------- |
| `modified`              | an entry no longer matches its own hash                                                      |
| `chain-broken`          | an entry does not chain to the one before it: one was rewritten, inserted or removed         |
| `missing`               | sequence numbers jump: entries were removed                                                  |
| `reordered`             | sequence numbers go backwards or repeat                                                      |
| `truncated-head`        | the log starts mid-segment: its beginning was cut                                            |
| `unsigned-purge`        | segments are gone from a log that declares a retention, and no signed purge record covers it |
| `anchor-mismatch`       | an entry covered by a seal changed since it was sealed                                       |
| `truncated-after-seal`  | entries covered by a seal were removed                                                       |
| `bad-signature`         | an anchor or purge record does not verify against the keys given                             |
| `unreadable`, `foreign` | a line is not an entry, or belongs to another log                                            |

Reported without failing: the number of entries written after the last anchor
(the **unsealed tail**; `--require-sealed` makes it a failure), a purge covered
by a signed record, and — for a log that declares no retention — earlier
segments the host removed (`gap-before`).

## What the seal guarantees, and what it does not

**Guaranteed**, against anyone without the private key: every entry up to the
last anchor is exactly as written — none modified, removed, reordered or
inserted, and none cut from the end.

**Not guaranteed**:

- the **unsealed tail**: someone who can write the log files can rewrite the
  entries written since the last seal, consistently, without detection. Seal
  often, or use storage that forbids rewriting;
- that an effect the runtime never saw was journalled: work a host does outside
  PCL is not in the log;
- the timestamps: `at` is the host's clock;
- confidentiality: entries are minimised, not encrypted — encryption at rest is
  the storage's;
- any regulatory compliance. The log is evidence a reviewer can check; PCL
  claims no certification.

## Retention

By default **PCL never deletes anything**. If the host removes old segment
files under its own storage policy, `verify` reports the gap (`gap-before`) and
does not call it tampering.

A log created with `retentionDays` can be purged by the CLI:

```bash
pcl audit purge /var/log/pcl/audit --signer ops --key-ed25519 ops.ed25519.key
```

`purge` removes, oldest first, every closed segment whose last entry is older
than the retention, after appending a **signed purge record** of what it
removes. The open segment is never removed. The retention is recorded in every
segment, so `verify` knows the rule: in a log that declares one, segments that
disappear without a signed purge record are reported as `unsigned-purge` —
tampering.

Retention is set on the log (`createAuditLog({ retentionDays })`), not in a
persona: one log serves every persona of a runtime, and two personas declaring
two retentions for the same file would contradict each other.
