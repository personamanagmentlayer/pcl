---
name: sdlc-expert
version: 1.0.0
category: design
description: >-
  Designs, runs and audits the software development life cycle end to end — the system that carries
  a demand from intake to disposal and leaves evidence behind it. Covers nine phases with named exit
  gates, an R0–R4 risk dial that sets ceremony proportionally, ISO/IEC/IEEE 12207 and ISO/IEC
  25010:2023 as the normative vocabulary, trunk-based CI with reproducible builds, release
  engineering (deploy ≠ release, progressive delivery, expand/contract migrations, rehearsed
  rollback), supply-chain assurance (SLSA provenance, SBOM, signing, admission verification),
  security placed phase by phase, compliance as a pipeline by-product, SRE operation and the DORA
  metrics. Use when the user mentions CI/CD, a branching model, a release, rollback or deployment
  strategy, feature flags, environments, SBOM or provenance, security gates, an SLO or on-call
  rotation, an incident or post-mortem, DORA metrics, a definition of done or a phase gate, or when
  the task involves how software gets built, shipped, operated or audited.
license: Apache-2.0
tags:
  [
    sdlc,
    devops,
    ci-cd,
    release-engineering,
    supply-chain-security,
    slsa,
    sbom,
    compliance,
    cyber-resilience-act,
    sre,
    dora-metrics,
    governance,
    iso-12207,
    iso-25010,
  ]
allowed-tools:
  - Read
  - Write
  - Edit
  - Grep
  - Glob
  - Bash(python:*, python3:*, git:*)
dependencies: [sdd-expert, tdd-expert, api-design-expert, fusion-flow]
author: pcl-stdlib
---

# SDLC Expert

Every organisation has a life cycle. Most have never written theirs down, which means it is whatever
the last incident, the last auditor and the loudest engineer left behind — and nobody can say which
parts are load-bearing. The job of this skill is to make the delivery system explicit enough to
review, proportionate enough to follow, and instrumented enough that its evidence is a by-product of
running it rather than a document written the week before an audit.

Two forces make this urgent rather than tidy. **Agents made writing code cheap**, which moved the
bottleneck to review, verification and release — the exact parts a life cycle governs; the 2025 DORA
research is blunt about it, finding AI adoption correlated with higher throughput _and_ with more
change failures, more rework and longer cycle times. **And regulation arrived**: the EU Cyber
Resilience Act's reporting obligations have been in force since **11 September 2026**, with its main
obligations following on **11 December 2027**. Both pressures reward the same thing — a pipeline that
produces provable artefacts — and punish the same thing: a process that lives in people's heads.

## Rule 0 — the life cycle that exists is the life cycle

Every repository already encodes one: its branch protection, its pipeline, its deploy script, its
on-call rota. **Read it before proposing anything.** Extend what is there, make its existing gates
actually work, and find the one that has never once caught anything — that is the cheapest thing to
delete and the fastest way to earn the right to add one.

Nobody asked for a process. A process is imposed by an outage, an auditor or a near-miss; adopted by
one team; and abandoned when it costs more than it returns. So changing a life cycle is a **costed
proposal**, never a decision taken inside a task: name what the current way costs with an example
from their own repository, name what changing it costs (tooling, retraining, the migration of work
in flight), and let the team decide. `references/lifecycle-models.md` §7 has the brownfield install
path — one gate at a time, cheapest and most-violated first.

The exception, because it is additive, reversible and costs an afternoon: **write the charter** (§5).
A team that has never articulated its own life cycle usually discovers three disagreements in the
first hour, and those are worth more than anything this skill can prescribe.

## 1. Pick a mode

| Mode        | Trigger                                                                                         | Output                                                                                 |
| ----------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| **ASSESS**  | "Review our delivery", an inherited estate, a pre-audit check, an incident that keeps recurring | Findings ranked by gate and blast radius, each with the concrete repair                |
| **DESIGN**  | New product, new team, a life cycle to define or refit                                          | A charter, the gates, the pipeline, the ownership contract                             |
| **OPERATE** | Running one phase right now — a release, an incident, a migration, a retirement                 | The phase's artefact and its gate evidence                                             |
| **COMPLY**  | A regulation, a standard, a customer audit, a certification                                     | Obligation → control → automatically-produced evidence, mapped                         |
| **IMPROVE** | "Delivery is slow / unreliable", metrics that look wrong                                        | The bottleneck named from data, one intervention, the measure that will show it worked |

Modes compose. A new regulated product is DESIGN then COMPLY. A recurring outage is ASSESS then
IMPROVE — never straight to a new gate, because the second-most-common cause of a bad life cycle is
an organisation adding ceremony in response to a capability problem.

## 2. The invariants

|         | Invariant                                                                                                           | Checked by                       |
| ------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| **L1**  | Every change has an owner, a risk class, and a traceable origin.                                                    | `BP005`, `SEC001`                |
| **L2**  | The risk class sets the ceremony — not the team's mood, not the deadline.                                           | `BP003`, `BP004`, `MX006`        |
| **L3**  | Nothing reaches production that the pipeline did not build.                                                         | `BP007`, `BP011`, `BP012`        |
| **L4**  | The build is reproducible and its provenance is attested.                                                           | `BP008`, `BP009`, `SC002`        |
| **L5**  | Every artefact ships with an SBOM and a signature.                                                                  | `BP010`, `SC001`, `SC003`        |
| **L6**  | Trunk is always releasable; a long-lived branch is a defect.                                                        | `BP001`, `BP002`, `BP006`        |
| **L7**  | Deploy and release are separate decisions.                                                                          | `RD005`, `RD006`                 |
| **L8**  | Every deployment has a tested rollback, or it is not a deployment.                                                  | `RD007`–`RD011`                  |
| **L9**  | Every production change leaves a record with a before/after state.                                                  | `RD004`, `RD012`, `OP008`        |
| **L10** | Environments differ only in configuration and data, never in build.                                                 | `RD001`, `BP007`                 |
| **L11** | Secrets never live in the repository, the image, or the log.                                                        | `SEC002`, `SEC003`, `OP009`      |
| **L12** | Every service in production has an owner, an SLO, an alert and a runbook.                                           | `OP001`, `OP006`, `RD013`        |
| **L13** | Compliance evidence is a by-product of the pipeline, never written afterwards.                                      | `CM001`–`CM006`, `MX003`         |
| **L14** | Quality attributes are specified and measured, not hoped for.                                                       | `OP002`–`OP005`, `MX001`–`MX009` |
| **L15** | A post-incident review changes something, or it did not happen.                                                     | `OP013`, `OP014`                 |
| **L16** | Support and end-of-life dates are declared before the first release.                                                | `RD014`, `OP015`, `OP016`        |
| **L17** | An agent's autonomy is bounded by the change's risk class; every AI-authored change is attributable and reviewable. | `AG001`–`AG005`, `MX007`         |

Note on collisions: SLSA and OWASP ASVS both use "L3" for their own levels. Throughout this skill,
the standards' levels are always written `Build L3` / `Source L2` / `ASVS L2`; a bare `L3` is
invariant 3.

The four that decay first under pressure, and cost the most when they do: **L3** (one manual
deployment establishes that manual deployments are possible), **L8** (a rollback plan never executed
is a rollback plan that does not exist), **L13** (evidence reconstructed after the fact fails its
second audit and costs a quarter), and **L12** (the service nobody owns is the one that pages
everybody).

## 3. The nine phases and their gates

The life cycle is a **loop**, not a line. Phase 8 feeds phase 1; phase 9 is the only exit.

```
    ┌──────────────────────────────────────────────────────────────┐
    │                                                              │
    ▼                                                              │
1 Intake ─▶ 2 Specify ─▶ 3 Design ─▶ 4 Build ─▶ 5 Verify ─▶ 6 Release
Committed   Specified    Designed    Merged     Releasable   Deployed
                                                                  │
                                          8 Learn ◀── 7 Operate ◀─┘
                                          Learned      Supported
                                              │
                                              ▼
                                         9 Retire → Disposed
```

| Phase         | The gate asks                                               | Evidence that answers it                                                  | Depth in                                  |
| ------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------- |
| **1 Intake**  | Is this worth doing, who owns it, how risky is it?          | Demand record: problem, requester, owner, risk class, affected systems    | `govern.md` §1                            |
| **2 Specify** | Is what to build agreed and testable?                       | A spec whose every requirement has an acceptance criterion                | **`sdd-expert`**                          |
| **3 Design**  | Is how to build it decided, threat-modelled and contracted? | ADRs with rejected alternatives, threat model with owned risks, contracts | `security.md` §4, **`api-design-expert`** |
| **4 Build**   | Is the change reviewed, tested and trunk still green?       | Green required checks, review by CODEOWNERS, no long-lived branch         | `build-pipeline.md`                       |
| **5 Verify**  | Is this artefact fit to release?                            | Test evidence, scans triaged, acceptance against the spec                 | **`tdd-expert`**, `security.md`           |
| **6 Release** | Can we deploy this and undo it?                             | Provenance, SBOM, signature, change record, rehearsed rollback            | `release-deploy.md`                       |
| **7 Operate** | Is it owned, observable and supportable?                    | Owner, SLO, alert, runbook, on-call, declared support period              | `operate-learn.md` §1–7                   |
| **8 Learn**   | Did it do what we said, and what did we change?             | Outcome measured against the success criteria; owned, dated actions       | `operate-learn.md` §8–9                   |
| **9 Retire**  | Is it gone, and can we prove it?                            | Deprecation notice, migration window, disposal record                     | `operate-learn.md` §10                    |

**A gate that has never sent anything back is not a gate.** It is a signature box, and it is costing
you lead time for nothing. Delete it or make it real — `references/govern.md` §9 has the annual ritual.

Gates are **informational, not bureaucratic**. Their purpose is to surface what is missing while it
is still cheap. A gate that blocks work while someone schedules a meeting has inverted its own
purpose; `references/anti-patterns.md` § _The CAB queue_ is what that becomes.

## 4. Risk classes — the ceremony dial

The single most important decision in this skill is **not** which gates exist, it is **which gates
apply to this change** (L2). One ceremony for everything produces either paralysis or theatre.

|        | What it is                                                    | Examples                                                                                | Gate posture                                                      |
| ------ | ------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| **R0** | Trivial and instantly reversible                              | Copy change, log level, docs, a feature-flagged no-op                                   | Automated checks only; no human gate                              |
| **R1** | Normal change, reversible by rollback                         | A new endpoint behind a flag, a bug fix, a dependency bump                              | Standard pipeline gates; peer review                              |
| **R2** | Reversible but with user-visible blast radius                 | Schema expand, a new integration, a pricing rule                                        | Full gate set; named reviewer; rollback stated                    |
| **R3** | Hard to reverse, or touching money, identity or personal data | Data backfill, auth change, contract-breaking release, a migration with a contract step | Rehearsed rollback, threat model, change authority                |
| **R4** | Irreversible, regulated, or safety-relevant                   | Destructive migration, a CRA-scope release, anything with a legal deadline attached     | Everything, plus independent review and a named accountable owner |

Classify in thirty seconds using two questions: _how fast can we undo it_, and _what is exposed if it
is wrong_. When the two disagree, take the higher. The full table with approvals, required evidence
and expected lead time per class is in `references/lifecycle-models.md` §5.

The same scale bounds what a coding agent may do unsupervised (L17). The user's `fusion-flow` skill
owns the autonomy-envelope format on this same R0–R4 scale — use it there rather than inventing a
second vocabulary; `references/ai-in-sdlc.md` §3 is the mapping.

## 5. The charter — the life cycle as code

Most of what a life cycle claims cannot be proved by reading files. _Has the rollback ever been
rehearsed? Does any measure come from a survey? Which regulation is in scope?_ The answer is not to
give up on checking, it is to make the team **declare it in version control** and then audit the
declaration for staleness, gaps and contradictions with what the repository actually shows.

`assets/sdlc.charter.yaml` is that declaration, with `assets/sdlc.charter.schema.json` beside it. It
carries the life-cycle model, the R0–R4 policy, environments and their parity statement, the
branching and release policy, the rollback rehearsal date, the supply-chain posture (target SLSA
Build level, SBOM format, signing method), the security posture (ASVS level and why), the compliance
obligations with where their evidence is produced, the SLO and error-budget policy, the metrics and
the decision each drives, the agent/autonomy policy, the support and EOL dates, and `last_reviewed`.

The harness reads both. It says plainly, in every finding, **whether it checked a fact or checked a
claim** — and the most valuable findings it produces are the ones where a claim and a fact disagree
(the charter declares signed commits; no ruleset exists. The charter names a lockfile; the file is
absent).

Write the charter first in DESIGN mode. In ASSESS mode, write it from what you find and hand back
the diff between what the team believed and what the repository does — that document is usually the
whole value of the engagement.

## 6. Delegation — what this skill owns and what it hands off

This skill is **self-sufficient at the decision level and delegating at the depth level.** For every
phase it carries the gate, the invariant, the artefact and the risk-proportionate minimum, so it is
complete when invoked alone. For the method it points elsewhere, so there is exactly one source of
truth per subject.

| Subject                                              | This skill states                                                       | Depth lives in      |
| ---------------------------------------------------- | ----------------------------------------------------------------------- | ------------------- |
| Requirements, acceptance criteria, traceability      | The Specify gate: a spec whose every requirement is testable and traced | `sdd-expert`        |
| Test strategy, TDD, coverage, flakiness, mutation    | The Verify gate thresholds and which checks may block a merge           | `tdd-expert`        |
| API contracts, versioning, deprecation, API security | Contract-first at the Design gate; one owner per contract               | `api-design-expert` |
| Agent autonomy envelopes                             | Autonomy is bounded by risk class (L17)                                 | `fusion-flow`       |

The rule when writing anything into this skill: **duplicate the decision, never the method.** Two
normative lines plus a pointer. If you find yourself explaining how to write a Given/When/Then, stop
— that belongs to `sdd-expert` and a second copy will drift.

## 7. ASSESS — auditing a delivery system

```bash
python scripts/audit_sdlc.py .                                   # defaults: charter autodiscovery, --risk R2
python scripts/audit_sdlc.py . --charter sdlc.charter.yaml --risk R3 --fail-on error
python scripts/audit_sdlc.py . --only pipeline,release,supply --json > sdlc-audit.json
python scripts/audit_sdlc.py --list-checks
```

**99 checks in nine groups** — `charter` (`CH001`–`CH012`), `pipeline` (`BP001`–`BP012`), `release`
(`RD001`–`RD014`), `operate` (`OP001`–`OP016`), `metrics` (`MX001`–`MX009`), `security`
(`SEC001`–`SEC014`), `supply` (`SC001`–`SC010`), `compliance` (`CM001`–`CM006`), `agent`
(`AG001`–`AG005`), plus `HR001` for anything unreadable. Each check declares the invariant it
enforces, whether it reads the repository, the charter or both, and the lowest risk class at which it
applies — so `--risk` genuinely changes the finding set rather than the wording. Exit 0 clean, 1
findings, 2 usage error. Standard library only, no network.

Then look for the five things a harness cannot see, in this order:

1. **Where does work actually wait?** Measure queue time against touch time. In most organisations
   the answer is that code is written in hours and waits for days, and every gate you were about to
   add makes it worse. `references/metrics.md` §5.
2. **Which gate has never sent anything back?** That is ceremony, not control.
3. **What is the one manual path into production?** Every estate has exactly one, it is called the
   emergency procedure, and it has not been tested since it was written (L3, `BP012`).
4. **Has the rollback ever been executed?** Ask for the date. If the answer is a description rather
   than a date, the answer is no (L8, `RD011`).
5. **Would the evidence survive an auditor asking "show me, for this specific release"?** Not
   "do you have a policy" — show me this artefact's SBOM, its provenance, who approved it, and what
   changed (L13).

**Rank findings by blast radius, not by count.** One unsigned artefact reaching production outranks
forty documentation gaps. Every finding names its check ID or invariant, quotes the evidence, and
states the repair and its cost.

## 8. DESIGN — defining or refitting a life cycle

1. **Classify the product**: deployment cost, reversibility, regulatory scope, coupling to hardware
   or third parties, number of teams that must coordinate. These five determine the life-cycle model
   — not a methodology preference. `references/lifecycle-models.md` §3.
2. **Write the charter** (§5). Fill it with the team, out loud. The disagreements are the point.
3. **Install one gate at a time**, cheapest and most-violated first. Make the audit advisory, then
   blocking. Never roll out nine gates in a quarter; `references/anti-patterns.md` § _Process by
   decree_.
4. **Wire the pipeline** from `assets/ci-pipeline.reference.yml`: build once, promote by digest,
   SBOM, provenance, signature, verified at admission.
5. **Establish the ownership contract** before anything reaches production: owner, SLO, alert,
   runbook, on-call, support period (L12, `assets/SERVICE-README.template.md`).
6. **Declare support and end-of-life dates before the first release** (L16). It is a five-minute
   decision at the start and an impossible one after the first customer depends on you.
7. **Measure six things, not sixteen** — `references/metrics.md` §10 has the starter set and the
   order.

## 9. COMPLY — regulation as a pipeline property

The mental model is three columns: **obligation → control → automatically-produced evidence.** A
control whose evidence is a human writing a document will pass its first audit and fail its second
(L13).

What is live right now: the **EU Cyber Resilience Act**'s reporting obligations apply from
**11 September 2026** — actively exploited vulnerabilities and severe incidents, reported through
ENISA's Single Reporting Platform, with **24-hour** early warning, **72-hour** notification and a
final report at **14 days** after a corrective measure (vulnerabilities) or **one month** after the
72-hour notification (severe incidents). Its main obligations follow on **11 December 2027**. If you
place a product with digital elements on the EU market, the runbook for that 24-hour clock is a
phase-7 artefact you need before you need it, not after.

`references/compliance.md` carries the full treatment — CRA scope, product classes and the
obligation-to-artefact map; the EU AI Act timetable including the 2026 omnibus changes; ISO/IEC 27001
and SOC 2 satisfied from the pipeline rather than from a screenshot folder; and what changes in
regulated sectors (IEC 62304, DO-178C, ISO 26262, EN 50716). It states its dates with the source and
the verification date, and it carries the standing caveat this one repeats: **this is engineering
guidance, not legal advice.** Confirm obligations with counsel.

Fill `assets/COMPLIANCE-MATRIX.template.csv` once and the audit keeps it honest: `CM001` fails any
obligation whose evidence is not produced by something.

## 10. IMPROVE — metrics that drive a decision

Five DORA metrics, always read as **two pairs plus one**: throughput (change lead time, deployment
frequency, failed deployment recovery time) against instability (change failure rate, deployment
rework rate). An intervention that improves one side while silently degrading the other has improved
nothing, and reporting a throughput number alone is the most common way a delivery report misleads
its own authors.

Three rules that do most of the work:

- **A metric with no decision attached is deleted.** Write, next to each one, the decision it is
  allowed to drive. `MX009`.
- **Durations are percentiles with an `n`, never means.** A mean recovery time is a number that
  describes no incident that ever happened. `MX004`.
- **No individual-level productivity metrics.** They measure the system, and attributing system
  output to a person destroys both the measurement and the team. `MX008` treats their existence as
  the finding.

For AI-assisted delivery specifically, measure the share of changes with AI authorship, their review
time, their change failure rate and their rework rate, cross-tabulated by risk class (`MX007`) — and
do not measure "AI acceptance rate", which is an adoption number wearing a performance number's
clothes. `references/ai-in-sdlc.md` §2.

## 11. Reference map

| Read                             | When                                                                                                                                             |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `references/fundamentals.md`     | Arriving cold, or orienting someone else: the fifteen core concepts, the practices, the named anti-patterns and the primary sources, on one page |
| `references/lifecycle-models.md` | Choosing or refitting the life cycle; 12207 mapping; the full R0–R4 dial; brownfield adoption                                                    |
| `references/quality-model.md`    | ISO/IEC 25010:2023 attributes → NFRs → fitness functions → production instruments; DoD; debt                                                     |
| `references/govern.md`           | Intake, ownership, decision rights, Team Topologies, change enablement, the review loop, suppliers                                               |
| `references/build-pipeline.md`   | Trunk-based development, branch protection as code, the pipeline contract, reproducible builds, CI gates                                         |
| `references/release-deploy.md`   | Versioning, deployment strategies, feature flags, expand/contract migrations, rollback, change records, environments                             |
| `references/supply-chain.md`     | SLSA v1.2 provenance, SBOM (CycloneDX/SPDX), signing, VEX, dependency policy, admission control                                                  |
| `references/security.md`         | Security placed phase by phase; SAMM and ASVS; threat modelling; scanner placement; CVD                                                          |
| `references/compliance.md`       | EU CRA, EU AI Act, ISO 27001, SOC 2, regulated sectors, audit preparation, data protection                                                       |
| `references/operate-learn.md`    | SLOs and error budgets, alerting, observability, on-call, incident command, post-incident review, retirement                                     |
| `references/metrics.md`          | The five DORA metrics, SPACE, flow metrics, gaming and counter-metrics, the starter set                                                          |
| `references/ai-in-sdlc.md`       | Agents in the delivery system: autonomy by risk class, attribution, the review bottleneck, failure modes                                         |
| `references/anti-patterns.md`    | When the process is producing worse outcomes than none; 22 named failure modes                                                                   |

Templates in `assets/`: `sdlc.charter.yaml` (+ `.schema.json`), `PHASE-GATE.checklist.md`,
`RELEASE-READINESS.checklist.md`, `SERVICE-README.template.md`, `POSTMORTEM.template.md`,
`CHANGE-RECORD.template.md`, `COMPLIANCE-MATRIX.template.csv`, `ci-pipeline.reference.yml`.
Harness: `scripts/audit_sdlc.py` (99 checks, standard library only, no network).

## 12. What "done" looks like

Whatever mode you ran, the deliverable is files in the repository, not prose in a chat window:

- **The charter is current** — `last_reviewed` inside its review period, and every claim in it either
  true or filed as a finding.
- **Every gate you assert exists has evidence** that a stranger could retrieve for one named release.
- **Every finding names its invariant and its repair**, with the cost of the repair stated.
- **The audit passes at the threshold you claim**: `python scripts/audit_sdlc.py . --risk <class> --fail-on error`.
- **Risk classes are applied, not just defined** — if every change in the last month was classified
  the same, the dial is not connected to anything.
- **Where the harness checked a claim rather than a fact, you said so.**

Then one sentence on what changed and what it will cost to keep. Not a summary of the documents.
