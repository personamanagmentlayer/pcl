# Governance Model: what PCL enforces on a persona

How a persona is governed: the controls it declares (tool policy, resource
access, risk level, approval, contracts, the lock), where each is checked —
`pcl check` or the runtime — and what stays the host's job. It describes the
controls PCL enforces today; PCL makes no system compliant with any standard or
regulation, and claims no conformance (see
[Compliance and evidence](#compliance-and-evidence)).

Skills fit under this model, not beside it: a skill a persona composes grants
nothing, and is held to the persona's controls (see
[Tool Permission Model](#tool-permission-model) and the
[Skills Integration Guide](skills/SKILLS_INTEGRATION_GUIDE.md#risk-and-governance)).

## Table of Contents

1. [Governance Overview](#governance-overview)
2. [Risk Classification Framework](#risk-classification-framework)
3. [Approval and Required Controls](#approval-and-required-controls)
4. [Compliance and evidence](#compliance-and-evidence)
5. [Tool Permission Model](#tool-permission-model)
6. [Audit and Monitoring](#audit-and-monitoring)
7. [Data and Secrets](#data-and-secrets)
8. [Separation of Duties](#separation-of-duties)
9. [Implementation Guidelines](#implementation-guidelines)

## Governance Overview

### Why Governance Matters

AI personas with expert capabilities require robust governance to:

- **Prevent unauthorized actions** - Ensure personas only perform permitted operations
- **Produce evidence** - Provide controls and records an assessor can inspect (PCL makes no system compliant with any standard or regulation)
- **Enable audit trails** - Record decisions as content-free events (see [the event stream](api/EVENTS.md))
- **Manage risk** - Classify and control based on potential impact
- **Enforce separation of duties** - Prevent single-persona execution of critical workflows

### Governance Principles

1. **Least Privilege**: a persona declares the capabilities it may invoke and the resources it may touch; anything not declared is refused
2. **Defense in Depth**: tool policy, resource access, approval and a sealed audit log are independent layers, not one setting
3. **Fail Closed**: a resource with no `access { }` rule is refused by default, an unregistered verifier refuses the file at load, a missing audit entry stops the effect
4. **Transparency**: every governed event reaches the audit log as content-free data (see [the sealed audit log](#the-sealed-audit-log))
5. **Accountability**: `approval { }` names who decides and within what time, per capability

### What PCL enforces today, with the code that does it

- **Tool permissions are enforced.** A persona's `tools: { allowlist: [...], denylist: [...] }` becomes a contract (`buildManifestContracts` → `createToolAllowlistVerifier`, `src/verifiers/tool-allowlist.ts`), and composition may never widen it: `assertFragmentToolsAllowed` refuses a fragment whose tools fall outside the persona's policy. Along an inheritance chain, allowlists are **narrowed** and denylists **unioned** ([E_SEMANTIC_034](reference/ERROR-CODES.md#e_semantic_034-widened-inherited-policy)).
- **A capability outside the policy is never offered to the model** (`offeredTools`, ADR-013). `declared` and `offered` are reported separately, so a capability the policy withholds is visible as withheld rather than silently absent.
- **The honest limit**, which the verifier's own header states: PCL invokes the capabilities a persona _declares_ and governs those directly. For anything outside them, the check is over what the output **announces** (`[[tool:<id>]]`), so a pass means "this output announced no forbidden tool", never "this persona used no forbidden tool".
- **Resource access is enforced per rule, fail closed.** `access { path { } / url { } / topic { } }` decides what a declared capability's resource-typed argument may be called with (ADR-015); a resource with no rule is refused. See [Access control](guides/ACCESS-CONTROL.md).
- **Risk classification carries required controls.** `risk: high|critical because "…"` ties mandatory controls, checked by the semantic analyzer ([E_SEMANTIC_091](reference/ERROR-CODES.md#e_semantic_091-risk-requirement-unmet), ADR-030): `high` requires `because`, resource access covering the governed arguments, a configured audit, and approval on every capability that writes to a governed resource; `critical` additionally requires `lock`, a `verify { }` contract and a signed persona identity (ADR-012). What the file declares is checked by `pcl check`; the audit log and the signature are supplied by the host, so the runtime checks them when it loads the persona and refuses it with the same code — verified against this build on 2026-12-18: `pcl check --strict` passes a `critical` persona with `lock` and `verify { }`, and `pcl run` refuses it at load as unsigned. See [Risk Classification Framework](#risk-classification-framework).
- **`approval { }` is enforced at runtime.** Nothing it gates happens without a decision from the named decider, within the named time; no answer within the time is a refusal, never a yes (ADR-031, ADR-038). See [Approval and Required Controls](#approval-and-required-controls).
- **Expression constraints** (`max_tokens <= 8000`) are verified by the compiler against the persona's literal values; what it cannot verify is reported ([E_SEMANTIC_014](reference/ERROR-CODES.md#e_semantic_014-constraint-not-enforced)).
- **String constraints** are guidance injected into the system prompt, and the prompt says which constraints are verified and which are not.
- **Workflow iteration is bounded** — `A <->(3) B`, with the bound required.
- **Deterministic gates** (`gates { tests: "typescript.test" }`, `gate(tests)`) run host-registered verifiers in an isolated container. They fail closed and cannot be bypassed by `retry` or `fallback`.
- **Failure policies** (`retry`, `on_failure: escalate(P, N)`, `timeout`, `fallback`, `when`) are enforced by the runtime, with compile-time bounds.
- **A sealed, hash-chained audit log** records every governed event before the effect happens; see [Audit and Monitoring](#audit-and-monitoring).
- **Signed persona identity** (ADR-012) — hybrid Ed25519 + ML-DSA-65 over a manifest. Off by default for a runtime as a whole (`requireSignatures`), but **always required at load for a `risk: critical` persona**, whatever the host sets; the keys and the detached signatures are the host's (see [Risk Classification Framework](#risk-classification-framework)).
- **Composed skills cannot widen anything, and their text is pinned.** A skill's tools are checked against the persona's policy, never added to it (`E_SEMANTIC_184`); an installed SKILL.md must match its install pin at every load (`E_SEMANTIC_225`); a registry skill is pinned by SHA-256 in `pcl-lock.json`; and a persona signature covers the text of every skill it composes (ADR-012 A2). See the [Skills Integration Guide](skills/SKILLS_INTEGRATION_GUIDE.md).
- **Model and provider.** `tier: fast | balanced | deep` is a model class the host maps. A persona **does** choose its provider — `provider:` for one, `providers { }` for several (ADR-011, ADR-023) — and the runtime refuses to carry a tier's model across that choice.

See the [governed execution guide](guides/GOVERNED-EXECUTION.md).

What still belongs to the host: the decision an `approval { }` entry asks for (who actually clicks approve or refuse — the runtime only enforces that the decision happened), and where the audit log and event stream are read from. Everything listed above is enforced by PCL itself.

### Governance Architecture

```
┌─────────────────────────────────────────────────────────┐
│                    Persona Definition                    │
│  - capabilities (what it may invoke)                      │
│  - tools (allowlist / denylist over those capabilities)    │
│  - access (what resource each capability call may touch)  │
│  - risk (required controls for this level)                │
│  - approval (who decides, within what time)                │
└────────────────────┬────────────────────────────────────┘
                     │
                     ▼
┌─────────────────────────────────────────────────────────┐
│              Pre-Execution Validation (compile time)      │
│  1. risk: required controls present (E_SEMANTIC_091)      │
│  2. tools: capability offered only if inside the allowlist │
│  3. access: every resource argument covered by a rule      │
│  4. approval: decider and timeout resolved for every entry │
└────────────────────┬────────────────────────────────────┘
                     │
                     ▼
┌─────────────────────────────────────────────────────────┐
│                 Runtime Enforcement                       │
│  - offer only capabilities the tool policy allows          │
│  - refuse a resource call outside its access rule           │
│  - hold a gated action until approval decides or times out │
│  - run gates/verifiers in an isolated container            │
└────────────────────┬────────────────────────────────────┘
                     │
                     ▼
┌─────────────────────────────────────────────────────────┐
│              Sealed Audit Log                              │
│  - one content-free entry per governed event, written       │
│    before the effect, hash-chained, sealed and verifiable   │
└─────────────────────────────────────────────────────────┘
```

## Risk Classification Framework

### Risk Levels

A member `risk` on persona, team and workflow declares one of a closed vocabulary (`low`, `medium`, `high`, `critical`), and ties the controls below (ADR-030, D23). There is no separate "governance level" distinct from `risk:` — a reader reaching for one is this document's own mistake to avoid.

| Level        | Required controls                                                                                                                                                 |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Low**      | none beyond the tool policy and access rules every persona already carries                                                                                        |
| **Medium**   | same as low; `risk: medium` documents intent without adding a compile-time requirement                                                                            |
| **High**     | `because "…"` mandatory, `access { }` covering every governed argument, a configured audit, `approval { }` on every capability that writes to a governed resource |
| **Critical** | everything `high` requires, plus `lock`, a `verify { }` contract, and a signed persona identity (ADR-012)                                                         |

A composite is never quieter than its loudest part: a team's level is at least that of its riskiest declared member, and a workflow's at least that of what it invokes ([E_SEMANTIC_092](reference/ERROR-CODES.md#e_semantic_092-risk-below-composed)). An entity with no `risk:` carries no requirement (ADR-030, D25) — the level is a declared opt-in, not an inferred floor. `risk: unacceptable` is refused by name as an EU AI Act Article 5 prohibited practice, not a level ([E_SEMANTIC_093](reference/ERROR-CODES.md#e_semantic_093-risk-prohibited)).

Each control is checked where it can be proved ([E_SEMANTIC_091](reference/ERROR-CODES.md#e_semantic_091-risk-requirement-unmet)). What the file declares — `because`, `access { }`, `approval { }`, `lock`, `verify { }` — is checked by `pcl check`. What only the host holds — the audit log, and at `critical` the detached signature and the keys it is verified against — is checked when the runtime loads the persona, which refuses it with the same code. So `pcl check` passing on a `critical` persona does not mean it will load: unsigned, or signed by a key the runtime does not trust, or edited after signing, it is refused before any provider is called. On the command line, `pcl run`, `pcl eval`, `pcl repl`, `pcl cmd`, `pcl serve mcp` and `pcl serve http --program` take the signature `pcl sign` wrote and the public key to check it against — `--signatures <file.sig> --trusted-signer <label>=<public-key.pem>` — and, given them, verify every persona they load; an embedding host passes `createRuntime({ signatures, trustedSigners })`. Each of those commands also takes `--audit <dir>`, which every level from `high` up needs at load. Over MCP, where stdio is the protocol, an approval is put to the client's user only with `--approve-via-client` (an MCP elicitation, self-attested); without it a program that needs a human decision is refused at load.

There is no automatic risk-scoring formula in PCL — no code sums "skill categories" into a level. The illustrative sketch below is a sketch a host integration could implement to _decide what `risk:` to write_, not something PCL runs:

```python
# Illustrative only — PCL has no risk-scoring algorithm; a team writes
# `risk: <level> because "…"` itself, by hand, in the .pcl file.
def suggested_risk_level(capability_names):
    weight = {"read": 1, "write": 2, "deploy": 4, "delete": 4}
    score = sum(weight.get(classify(name), 1) for name in capability_names)
    if score < 4:
        return "low"
    if score < 8:
        return "medium"
    if score < 16:
        return "high"
    return "critical"
```

### Risk Classification Examples

Every example below was checked with `pcl check --strict` against the current parser (verified 2026-12-18, commit range `feat/bounded-iteration-verified-constraints`).

**Low risk persona** — no governed writes, no `risk:` requirement:

```pcl
capability ReadFile {
  input { path: Path<read> }
  output { content: String }
}

persona DocumentationWriter {
  intent: "write and maintain project documentation"
  skills { "Technical writing" }
  tools: {
    allowlist: [{ id: "ReadFile", purpose: "read source files to document" }]
  }
}
```

**Medium risk persona** — writes to its own workspace, no governed-resource writes outside it:

```pcl
capability ReadFile {
  input { path: Path<read> }
  output { content: String }
}
capability WriteFile {
  input { path: Path<write>, content: String }
  output { ok: Bool }
}
capability RunShellCommand {
  input { command: String }
  output { exitCode: Int }
}

persona WebDeveloper {
  intent: "build and test the web application"
  skills { "TypeScript", "React", "Git" }
  risk: medium because "writes application code and runs project scripts"
  capabilities: [ReadFile, WriteFile, RunShellCommand]
  access {
    path {
      platform: posix
      allow read under "/srv/project"
      allow write under "/srv/project/src" resolve_with "fs.realpath-inside-root"
    }
  }
  tools: {
    allowlist: [
      { id: "ReadFile", purpose: "inspect project files" },
      { id: "WriteFile", purpose: "edit source files" },
      { id: "RunShellCommand", purpose: "run npm and git commands" }
    ]
  }
}
```

**High risk persona** — `because`, access, and `approval { }` on the governed write are all required ([E_SEMANTIC_091](reference/ERROR-CODES.md#e_semantic_091-risk-requirement-unmet)):

```pcl
capability ReadFile {
  input { path: Path<read> }
  output { content: String }
}
capability Migrate {
  input { target: String }
  output { ok: Bool }
}

persona DatabaseAdministrator {
  intent: "operate the production database"
  risk: high because "runs migrations against the production database"
  capabilities: [Migrate, ReadFile]
  access {
    path {
      platform: posix
      allow read under "/var/lib/postgresql/logs"
    }
  }
  tools: {
    allowlist: [
      { id: "ReadFile", purpose: "read query plans and logs" },
      { id: "Migrate", purpose: "apply reviewed migrations" }
    ]
  }
  approval {
    role("dba-lead")
    capability Migrate within 15m
  }
}
```

The audit requirement is satisfied by the host, not the file: `createRuntime({ audit })`, or `pcl run --audit <dir>` on the command line — see [the sealed audit log](#the-sealed-audit-log).

**Critical risk persona** — adds `lock`, a `verify { }` contract, and a signature checked at load:

```pcl
capability ReadFile {
  input { path: Path<read> }
  output { content: String }
}
capability WriteFile {
  input { path: Path<write>, content: String }
  output { ok: Bool }
}
capability RunShellCommand {
  input { command: String }
  output { exitCode: Int }
}

persona ProductionInfrastructureOps {
  intent: "operate production infrastructure"
  risk: critical because "can change live production infrastructure"
  lock: "production seal — frame fixed for the life of the runtime"
  capabilities: [RunShellCommand, ReadFile]
  access {
    path {
      platform: posix
      allow read under "/var/log"
    }
  }
  tools: {
    allowlist: [
      { id: "ReadFile", purpose: "read cluster state" },
      { id: "RunShellCommand", purpose: "kubectl get/describe only" }
    ]
    denylist: [
      { id: "WriteFile", reason: "this persona never writes files" }
    ]
  }
  approval {
    capability RunShellCommand within 30m role("sre-lead")
  }
  verify {
    secrets: "output.no-secrets"
  }
}
```

`pcl check` accepts this file; the runtime does not load it until it is signed. `risk: critical` is what requires the signature — the host does not have to turn `requireSignatures` on — and the host supplies what the file cannot: its keys (`pcl keygen`), the detached signature (`pcl sign`), and both at load — `pcl run … --signatures <file.sig> --trusted-signer <label>=<public-key.pem>`, or `createRuntime({ signatures, trustedSigners })` in an embedding host. An edit to the persona, its parents, its fragments or its capabilities after signing makes the signature fail, and the persona is refused (see the note above).

## Approval and Required Controls

`approval { }` names the actions a persona may not take until someone decides, who decides, and how long they have (ADR-031, ADR-038). Nothing it gates happens without a decision; no answer within the time is a refusal, never a yes. The full grammar — what can be gated, the three deciders (`role("…")`, `requester`, `agent(Persona)`), inheritance narrowing, and the workflow step form `approval("reason", within, decider)` — is in [LANGUAGE.md: Approval](reference/LANGUAGE.md#approval).

There is **no dual-authorization (two-human-signoff) primitive**: an entry carries at most one decider. Separation of duties, including a "second pair of eyes" requirement, is built out of this single-decider mechanism rather than a built-in two-signer feature — see [Separation of Duties](#separation-of-duties).

At the command line, `pcl run --approver-role <role>` self-attests a role for the run, `--allow-agent-approval` opts into `agent(Persona)` deciders, and `PCL_AUDIT_SALT` plus an interactive terminal makes the terminal the approver. See [Governed execution: running from the command line](guides/GOVERNED-EXECUTION.md#running-from-the-command-line).

## Compliance and evidence

**PCL makes no system compliant; it provides mechanisms whose evidence is
verifiable.** It holds no certification and claims conformance to no standard or
regulation — not ISO/IEC 27001, 42001 or 23894, not SOC 2, not HIPAA, not the
GDPR, not the EU AI Act, not an OWASP list, and no ARAL conformance profile. A
framework names outcomes for an organisation and its processes; a language can
only supply controls that an assessor can inspect and test.

An earlier version of this section listed those frameworks and showed
`compliance { frameworks = [...] }` blocks. That syntax was never accepted by the
parser, and listing a framework in a persona's file would have enforced nothing:
a declaration that sounds like conformance and checks nothing is the failure this
repository removed.

The mechanisms that exist, and the document that states each one's limits:

- **Resource access rules** — [Access control](guides/ACCESS-CONTROL.md)
- **The lock** — [The lock](reference/LANGUAGE.md#the-lock)
- **Contracts and constraints** — [Constraint Block](reference/LANGUAGE.md#constraint-block)
- **Declared capabilities and tool policy** — [Declared capabilities](reference/LANGUAGE.md#declared-capabilities)
- **Risk and approval** — [Risk Classification Framework](#risk-classification-framework), [LANGUAGE.md: Approval](reference/LANGUAGE.md#approval)
- **Deterministic gates and run records** — [Governed execution](guides/GOVERNED-EXECUTION.md)
- **The event stream** — [Events](api/EVENTS.md)

The same list, with what each gives an assessor, is in
[Standards and compliance](FEATURES.md#standards-and-compliance).

## Tool Permission Model

PCL has no `allowed_tools`/`prohibited_tools` constraint keys and no
`Bash(cmd:subcmd:*)` pattern language — ADR-015 refuses a shell-command
pattern as a tool identifier: a persona names the **capabilities** it may
invoke (`capabilities: [...]`, each a declared `capability` the host
implements), and a `tools: { }` block states which of those names are
allowed or denied, each as `{ id, purpose }` (allow) or `{ id, reason }`
(deny). A denylist entry always wins over an allowlist entry.

### Permission Syntax

**Basic permissions:**

```pcl
capability ReadFile {
  input { path: Path<read> }
  output { content: String }
}
capability WriteFile {
  input { path: Path<write>, content: String }
  output { ok: Bool }
}
capability EditFile {
  input { path: Path<write>, find: String, replace: String }
  output { ok: Bool }
}
capability RunShellCommand {
  input { command: String }
  output { exitCode: Int }
}

persona DevAssistant {
  intent: "help write and run project code"
  capabilities: [ReadFile, WriteFile, EditFile, RunShellCommand]
  access {
    path {
      platform: posix
      allow read under "/srv/project"
      allow write under "/srv/project" resolve_with "fs.realpath-inside-root"
    }
  }
  tools: {
    allowlist: [
      { id: "ReadFile", purpose: "inspect project files" },
      { id: "WriteFile", purpose: "create files" },
      { id: "EditFile", purpose: "modify files" },
      { id: "RunShellCommand", purpose: "run project scripts" }
    ]
  }
}
```

**Denying a capability the persona never declares** — a denylist entry can
only name an id outside the persona's own `capabilities` list
([E_SEMANTIC_045](reference/ERROR-CODES.md#e_semantic_045-capability-outside-the-tool-policy)):
a capability the persona both declares _and_ denylists is refused as
self-contradictory — "a persona that lists a capability it may never use is
describing something it cannot do." The denylist instead blocks an id a
later `extends` or composed fragment could otherwise add:

```pcl
capability ReadFile {
  input { path: Path<read> }
  output { content: String }
}
capability EditFile {
  input { path: Path<write>, find: String, replace: String }
  output { ok: Bool }
}
capability RunShellCommand {
  input { command: String }
  output { exitCode: Int }
}

persona StagingAssistant {
  intent: "deploy to staging, never touch production"
  capabilities: [ReadFile, EditFile]
  access {
    path {
      platform: posix
      allow read under "/srv/project"
      allow write under "/srv/project/staging" resolve_with "fs.realpath-inside-root"
    }
  }
  tools: {
    allowlist: [
      { id: "ReadFile", purpose: "inspect project files" },
      { id: "EditFile", purpose: "prepare a staging config" }
    ]
    denylist: [
      { id: "RunShellCommand", reason: "a destructive invocation is a human decision; refused before any fragment could add it" }
    ]
  }
}
```

A host-implemented `RunShellCommand` capability decides for itself which
underlying command it will actually execute — PCL never parses or matches a
shell command string; it only decides whether the capability may be invoked
at all. Scoping "which kubectl subcommands" or "which npm scripts" is the
capability implementation's job, not the `.pcl` file's.

### Permission Hierarchies

**Development environment** — everything a developer persona needs:

```pcl
capability ReadFile {
  input { path: Path<read> }
  output { content: String }
}
capability WriteFile {
  input { path: Path<write>, content: String }
  output { ok: Bool }
}

persona DevEnvironment {
  intent: "iterate on the project locally"
  capabilities: [ReadFile, WriteFile]
  access {
    path {
      platform: posix
      allow read under "/srv/project"
      allow write under "/srv/project" resolve_with "fs.realpath-inside-root"
    }
  }
  tools: {
    allowlist: [
      { id: "ReadFile", purpose: "inspect files" },
      { id: "WriteFile", purpose: "create files" }
    ]
  }
}
```

**Staging environment** — same capabilities, a narrower place to write.
`extends DevEnvironment` needs `DevEnvironment` declared in the same file,
so it is repeated below. An inherited `capabilities`/`tools` boundary can
only narrow, never widen
([E_SEMANTIC_034](reference/ERROR-CODES.md#e_semantic_034-widened-inherited-policy)),
and a child cannot drop an inherited capability from its own `tools.denylist`
either ([E_SEMANTIC_045](reference/ERROR-CODES.md#e_semantic_045-capability-outside-the-tool-policy)) — narrowing _where_ an inherited capability may act is
`access { }`'s job, not `tools { }`'s:

```pcl
capability ReadFile {
  input { path: Path<read> }
  output { content: String }
}
capability WriteFile {
  input { path: Path<write>, content: String }
  output { ok: Bool }
}

persona DevEnvironment {
  intent: "iterate on the project locally"
  capabilities: [ReadFile, WriteFile]
  access {
    path {
      platform: posix
      allow read under "/srv/project"
      allow write under "/srv/project" resolve_with "fs.realpath-inside-root"
    }
  }
  tools: {
    allowlist: [
      { id: "ReadFile", purpose: "inspect files" },
      { id: "WriteFile", purpose: "create files" }
    ]
  }
}

persona StagingEnvironment extends DevEnvironment {
  intent: "prepare a staging deployment, write only under staging/"
  access {
    path {
      platform: posix
      allow write under "/srv/project/staging" resolve_with "fs.realpath-inside-root"
    }
  }
}
```

**Production environment** — read-only observability, nothing destructive:

```pcl
capability ReadFile {
  input { path: Path<read> }
  output { content: String }
}
capability WriteFile {
  input { path: Path<write>, content: String }
  output { ok: Bool }
}
capability EditFile {
  input { path: Path<write>, find: String, replace: String }
  output { ok: Bool }
}
capability RunShellCommand {
  input { command: String }
  output { exitCode: Int }
}

persona ProductionObserver {
  intent: "read production state, change nothing"
  risk: critical because "reads live production systems"
  lock: "read-only production seal"
  capabilities: [ReadFile, RunShellCommand]
  access {
    path {
      platform: posix
      allow read under "/var/log"
    }
  }
  approval {
    capability RunShellCommand within 30m role("sre-lead")
  }
  verify {
    secrets: "output.no-secrets"
  }
  tools: {
    allowlist: [
      { id: "ReadFile", purpose: "read logs and configuration" },
      { id: "RunShellCommand", purpose: "kubectl get/describe/logs only" }
    ]
    denylist: [
      { id: "WriteFile", reason: "production is never written by this persona" },
      { id: "EditFile", reason: "production is never written by this persona" }
    ]
  }
}
```

A host may additionally require signed persona identity (ADR-012) for every
persona it loads (`requireSignatures`), set up outside the `.pcl` file. A
`risk: critical` persona requires one at load in any case (see the note in
[Risk Classification Framework](#risk-classification-framework)).

### Permission Enforcement

There is no separate "permission enforcer" layered on top of the tool policy
— the code path that decides is the one already named above: a capability
outside `tools.allowlist` (or inside `tools.denylist`) is never added to
`offeredTools` (`src/verifiers/tool-allowlist.ts`), so the model is never
given it to call, and a fragment composed onto the persona cannot widen the
policy (`assertFragmentToolsAllowed`). For the announcement-based check over
tools PCL does not itself invoke, see
[the honest limit](#what-pcl-enforces-today-with-the-code-that-does-it)
above. There is no pattern-matching engine over tool/argument strings
(`Bash(npm:*)` and similar) anywhere in this path — matching is by
capability id only.

## Audit and Monitoring

### The sealed audit log

What exists, and is applied: a hash-chained audit log the runtime writes
**before** each governed effect, sealed by `pcl audit seal` with the persona
signing keys and checked by `pcl audit verify`. A persona declares what it
needs journalled with the ARAL section
`audit: { auditability: { audit_level, record_tool_calls } }`:

| `audit_level` | Journalled                                                                                                                                                                                                                                 |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `"none"`      | nothing the persona asks for itself (the host's floor still applies)                                                                                                                                                                       |
| `"standard"`  | capability calls, access decisions, lock refusals, handovers, contract failures, approval decisions, gates, hooks, custom merges, commands, lifecycle, workflow ends, memory writes, erasures and `share { }` publications (counters only) |
| `"full"`      | every event but `error`, model calls and messages included — as digests                                                                                                                                                                    |

```pcl
capability Deploy {
  input { target: String }
  output { ok: Bool }
}

persona Deployer {
  intent: "deploy reviewed changes to production"
  risk: high because "deploys to production"
  capabilities: [Deploy]
  approval {
    capability Deploy within 30m role("release-manager")
  }
  audit: {
    auditability: { audit_level: "full", record_tool_calls: true }
  }
}
```

An entry never carries a prompt, a response, a capability's arguments or
result, or a user id in clear (a user is a keyed pseudonym). When an entry
cannot be written, the effect does not happen. The full description — fail
closed, what the seal guarantees and what it does not, retention — is the
[audit log guide](guides/AUDIT-LOG.md).

### Monitoring: the event stream, not a `monitoring { }` block

PCL has no `governance { monitoring { } }` block, no `stream_to`, no
`alerts: [...]` with severities and notification lists, and no built-in
Kafka, Grafana or Datadog integration. What exists is the
[event stream](api/EVENTS.md): the runtime emits typed, content-free events
(`capability:called`, `approval:decided`, `gate:ran`, `workflow:end`, …) that
a host subscribes to with `runtime.on(eventName, handler)`. Wiring those
events to a metrics pipeline, an alerting system or a dashboard is host
integration code — outside any `.pcl` file — not a declared PCL construct.

## Data and Secrets

PCL has no `data_governance { }` or `pii_handling { }` block, no declared
data-classification levels (`"public"`/`"pii"`/`"restricted"`, …), and no
built-in PII pattern detector. Detecting and classifying data inside a
capability's own inputs or outputs is the capability implementation's job —
PCL governs _whether a capability may be called_, not the content that
flows through it, with one exception:

**Secrets in the output.** A persona's `verify { secrets: "output.no-secrets" }`
binds a contract to the `output.no-secrets` verifier, which the runtime runs
against the model's output. An ARAL manifest's
`policies.privacy_policies.credential_exposure: "forbidden"` binds the same
verifier on its own, with no `verify { }` block needed. Either path is the
same check:

```pcl
persona PIIAwareDev {
  intent: "handle customer records without leaking secrets in the output"
  verify {
    secrets: "output.no-secrets"
  }
}
```

Registering the verifier for a run needs `pcl run --verifiers output.no-secrets=builtin`
(or a host's `RuntimeConfig.verifiers`) — see
[Governed execution: verifiers](guides/GOVERNED-EXECUTION.md#running-from-the-command-line).
There is no `encryption_at_rest`, `data_retention_days` or `secure_deletion`
key: storage, retention and encryption of whatever a capability reads or
writes are the host's and the capability's responsibility, not the
language's.

## Separation of Duties

PCL has no `governance { can_deploy / can_approve / dual_authorization }`
flags. Separation of duties is expressed with the mechanisms already
covered: distinct personas, each declaring only the capabilities its role
needs, and an `approval { }` entry whose decider is a role distinct from the
persona being gated.

```pcl
capability Deploy {
  input { target: String }
  output { ok: Bool }
}

persona Developer {
  intent: "write and test application code"
  risk: low
}

persona Reviewer {
  intent: "review changes before they ship"
  risk: low
}

persona Deployer {
  intent: "deploy reviewed changes to production"
  risk: high because "deploys to production"
  capabilities: [Deploy]
  approval {
    capability Deploy within 30m role("release-manager")
  }
}
```

`Developer` and `Reviewer` carry no capability that writes to production;
only `Deployer` does, and every call of `Deploy` is held until
`role("release-manager")` decides. There is **no two-human-signoff
("dual authorization") primitive** — an `approval { }` entry has exactly one
decider (see [Approval and Required Controls](#approval-and-required-controls)).
A process that genuinely needs two independent human signoffs on the same
action is not expressible in one `approval { }` entry today; the nearest
approximation is a workflow step that chains two personas, each gating on a
different role, with the second step only reachable once the first's
approval has resolved — and that remains a workflow design choice, not a
built-in "dual authorization" keyword.

## Implementation Guidelines

There is no external `governance-policy.yaml`, no `GovernanceEngine.from_file(...)`,
and no separate `monitoring-config.py` — the governed controls are declared
directly in the `.pcl` file (`risk:`, `tools: { }`, `access { }`,
`approval { }`, `audit: { }`, `verify { }`), and what a host configures lives
in code that calls the PCL runtime, not in a YAML policy document PCL reads.

**Step 1 — declare the controls in the persona file**, as shown throughout
this document: `risk: <level> because "…"`, `tools: { allowlist, denylist }`,
`access { }` for every resource-typed argument, `approval { }` for every
capability that writes to a governed resource.

**Step 2 — verify before shipping**, with `pcl check --strict` (warnings
fail too) against every persona file.
[E_SEMANTIC_168](reference/ERROR-CODES.md#e_semantic_168-skill-source-not-applied)
is the one warning `--strict` never escalates — a skill's own `SKILL.md`
declares what it carries and PCL does not apply, which a persona composing it
cannot act on (every skill of the standard library raises it; its own quick
fix says "Nothing is required").

**Step 3 — wire the host**, by configuring the runtime the file's
declarations ask for:

```bash
pcl run release.pcl --workflow Release \
  --audit ./audit-log \
  --approver-role release-manager \
  --verifiers output.no-secrets=builtin
```

- `--audit <dir>` turns on the sealed, hash-chained audit log a `risk: high`
  or `critical` persona requires; without it, such a persona is refused at
  load.
- `--approver-role <role>` self-attests, for this run, a role an
  `approval { }` entry's `role("…")` may ask for.
- `--verifiers <id>=builtin[:args]` registers a reference verifier
  (`output.no-secrets`, `output.tool-allowlist`) a `verify { }` contract
  binds to.

A long-running host does the same through `createRuntime({ audit, approvals,
verifiers })` instead of CLI flags — see
[Governed execution](guides/GOVERNED-EXECUTION.md). Consuming the event
stream (`runtime.on(eventName, handler)`) for a dashboard or an alert is
ordinary host integration code, with no PCL-side configuration file.

## Next Steps

- [Access control](guides/ACCESS-CONTROL.md), [The sealed audit log](guides/AUDIT-LOG.md) and [Governed execution](guides/GOVERNED-EXECUTION.md) — each control in depth
- [Skills Integration Guide](skills/SKILLS_INTEGRATION_GUIDE.md) — what a composed skill may and may not change
- [Persona Building Guide](PERSONA_BUILDING_GUIDE.md) — choosing a persona's skills and controls
- [Example Personas](../examples/personas/) — governance implementations, each checked by the test suite

To report a vulnerability, see the [security policy](../SECURITY.md).
