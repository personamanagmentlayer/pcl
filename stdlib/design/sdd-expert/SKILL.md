---
name: sdd-expert
version: 1.0.0
category: design
description: >-
  Runs Spec-Driven Development end to end — an executable specification, not a chat transcript, is
  the source of truth a coding agent builds from. Covers the six-gate loop (constitution → spec →
  clarify → plan → tasks → implement → converge), EARS requirement syntax, the ISO/IEC/IEEE 29148
  quality characteristics, acceptance criteria that become the test list, file-disjoint parallel
  task waves, ID-based traceability from user story to commit, agent guardrails enforced by hooks,
  and an executable audit harness. Use when the user mentions a spec.md, a PRD, requirements,
  acceptance criteria, EARS, traceability, a constitution, GitHub Spec Kit or AWS Kiro, or when the
  task involves writing, reviewing, clarifying, planning, decomposing, tracing or auditing a
  specification, reconciling code that has drifted from its spec, or handing a capability to agents
  to build.
license: Apache-2.0
tags:
  [
    spec-driven-development,
    sdd,
    requirements,
    ears,
    acceptance-criteria,
    traceability,
    spec-kit,
    kiro,
    agent-orchestration,
    governance,
  ]
allowed-tools:
  - Read
  - Write
  - Edit
  - Grep
  - Glob
  - Bash(python:*, python3:*, git:*)
dependencies: [tdd-expert, api-design-expert]
author: pcl-stdlib
---

# Spec-Driven Development Expert

An agent will build whatever you describe, at the speed you describe it, including the wrong thing.
The bottleneck in agent-assisted engineering has moved: it is no longer typing the code, it is
stating precisely enough what the code must do that a reviewer can tell whether it does it. SDD is
the discipline that makes that statement a durable, versioned, machine-checkable artefact instead of
a paragraph in a chat window that nobody can find next month.

The inversion that gives the method its name: **code serves the specification, not the reverse.** A
specification that cannot be disagreed with, tested against, or traced into the diff is not a
specification — it is a wish. Everything below exists to make disagreement, testing and tracing
mechanical.

## Rule 0 — when a process already exists, it is the process

If the repository already has `specs/`, `.specify/`, `.kiro/`, ADRs, a PRD template, or a team
convention for writing requirements, **that is the convention**. Extend it, fill its gaps, and make
its existing gates work before proposing anything from this skill. A team with a mediocre process it
actually follows beats a team with an excellent process it abandoned in week three.

Changing a process is a **costed proposal**, never a decision taken inside a task: name what the
current convention costs (with an example from their own repo), what changing it costs (migration of
existing specs, retraining, tooling), and let the team decide. Read `references/governance.md` §7
before proposing any process change, and `references/toolchain.md` §1 before proposing a tool.

The one thing to import unilaterally, because it is additive and reversible: the ID scheme (§4). It
costs nothing and it is what makes everything else checkable.

## 1. Pick a mode

| Mode          | Trigger                                                                               | Output                                                                                                          |
| ------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| **DISCOVER**  | A request, a roadmap line, an idea — before anyone knows whether it is worth building | `problem-brief.md` — problem, evidence `EV-###`, size, reversibility, `SC-001`, and a decision that may be _no_ |
| **SPECIFY**   | New capability, vague ask, "build me X", a PRD to sharpen                             | `spec.md` — user stories, `FR`/`NFR`, acceptance criteria, success criteria, open questions                     |
| **PLAN**      | An approved spec, a technical approach to settle                                      | `plan.md`, `research.md`, `data-model.md`, `contracts/`                                                         |
| **DECOMPOSE** | An approved plan, work to hand to agents or people                                    | `tasks.md` — traced, ordered, waved                                                                             |
| **EXECUTE**   | A task list and agents (or people) to run it                                          | Code, tests, commits, an updated traceability matrix                                                            |
| **AUDIT**     | "Review this spec", inherited artefacts, a pre-merge check, suspected drift           | Findings ranked by gate, each with the concrete repair                                                          |
| **GOVERN**    | Several teams, a constitution to write, "our specs are inconsistent"                  | Constitution, review process, spec registry, metrics                                                            |

Modes compose and they iterate. A new capability runs DISCOVER → SPECIFY → PLAN → DECOMPOSE →
EXECUTE, with AUDIT at every gate. **Never skip SPECIFY because the request sounds small** — "just
add a CSV export" is where NFR-006 (what happens to 500k rows?) and FR-012 (who is allowed to export
whose invoices?) live, and both of them are load-bearing.

The reverse error is just as expensive. §12 says when not to run this at all.

## 2. The invariants

These are the rules the rest of the skill enforces. Each one is cited by ID wherever it is applied,
and most are checked mechanically by `scripts/audit_spec.py`.

|         | Invariant                                                                                                                             | Checked by                |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| **S1**  | One capability → one spec folder → one number → one branch.                                                                           | `ST002`                   |
| **S2**  | The spec states WHAT and WHY, never HOW. No framework, library, database, endpoint or class name in `spec.md`.                        | `RQ006`                   |
| **S3**  | Every requirement is singular, verifiable, and carries a stable ID.                                                                   | `RQ001`–`RQ008`           |
| **S4**  | Unknowns are marked `[NEEDS CLARIFICATION: <question>]`, never guessed.                                                               | `CL001`–`CL003`, `RQ009`  |
| **S5**  | Success criteria are measurable and technology-agnostic.                                                                              | `AC003`–`AC005`           |
| **S6**  | Gates are sequential: no plan before the spec passes G1, no code before the plan passes G2.                                           | `ST003`, `ST004`, `CL001` |
| **S7**  | Every task cites the requirement IDs it satisfies; every requirement is cited by at least one task.                                   | `TR001`–`TR004`           |
| **S8**  | Every acceptance criterion has an automated test that fails before the task and passes after.                                         | `AC001`, `TR005`          |
| **S9**  | The constitution outranks the plan. A violation is removed, or recorded in Complexity Tracking with a named owner and an expiry date. | `PL001`–`PL003`           |
| **S10** | When code and spec disagree, one of the two is a defect. Decide which, in writing.                                                    | — (procedure, §9)         |
| **S11** | Change goes through the spec first. Never straight to code.                                                                           | — (procedure, §5)         |
| **S12** | Artefacts are versioned with the code and reviewed like code.                                                                         | `ST005`, `GV002`          |
| **S13** | Contracts are generated artefacts of the plan, never improvised in the implementation.                                                | `ST006`, `PL005`          |
| **S14** | Scope deltas are recorded, never silently absorbed.                                                                                   | — (procedure, §8)         |

Three of these are the ones people abandon first under deadline pressure, and they are the three
that cost the most: **S2** (the spec quietly becomes a design doc and nobody can review intent any
more), **S4** (the agent guesses, plausibly, and is wrong in a way nobody notices for a month), and
**S7** (the traceability chain breaks, and "is this built?" becomes unanswerable).

## 3. The gates

A gate is a named point where an artefact is either good enough to proceed from, or it is not. Gates
are **informational, not bureaucratic**: their purpose is to surface what is missing while it is
still cheap, not to make people wait for a meeting.

| Gate   | Passes when                                                                                                                                                                  | Proof                                                              | Blocks           |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ---------------- |
| **G0** | A constitution exists and is current.                                                                                                                                        | `constitution.md` with version + ratification metadata             | Everything       |
| **GD** | A problem is worth specifying: stated without a solution, evidence counted, reversibility classified, `SC-001` allocated, and a decision recorded that could have been _no_. | `problem-brief.md` + its checklist, `references/discovery.md` §9.4 | SPECIFY          |
| **G1** | Spec is complete: checklist passes, zero open `[NEEDS CLARIFICATION]`, every FR has an AC, success criteria measurable.                                                      | `audit_spec.py --fail-on error` clean on `spec.md`                 | PLAN             |
| **G2** | Plan conforms: constitution check filled, every violation justified with owner + expiry, contracts and data model exist for the entities the spec names.                     | Clean plan audit + a human review                                  | DECOMPOSE        |
| **G3** | Tasks complete and traced: every FR covered by ≥1 task, every task cites ≥1 FR, no `[P]` file collisions.                                                                    | `TR001`–`TR004`, `TK002` clean                                     | EXECUTE          |
| **G4** | Implementation verified: every AC has a test, the suite is green, the diff matches the tasks.                                                                                | `TR005` clean + green suite + review                               | Merge            |
| **G5** | Converged: no forward or backward drift between spec and code.                                                                                                               | Converge report, `references/traceability.md` §6                   | Closing the spec |

**A gate you always pass is not a gate.** If G1 has never once sent a spec back, it is a rubber
stamp; read `references/anti-patterns.md` § _The rubber-stamp gate_.

## 4. The artefact set and the ID scheme

```
.specify/memory/constitution.md        # or docs/constitution.md, or CONSTITUTION.md
specs/
  042-invoice-export/
    spec.md            # WHAT and WHY      — the only artefact a non-engineer must be able to read
    plan.md            # HOW               — the only artefact where technology is named
    research.md        # resolved unknowns — decision, rationale, rejected alternatives
    data-model.md      # entities, invariants, state machines
    contracts/         # openapi.yaml | schema.graphql | *.proto | events/*.json
    tasks.md           # T-### with requirement refs, dependencies, [P] waves
    traceability.md    # the matrix (or traceability.csv)
```

One folder per capability (S1). The number is allocated once and never reused; the branch is
`042-invoice-export`.

| ID         | Is                                                                  | Lives in                 |
| ---------- | ------------------------------------------------------------------- | ------------------------ |
| `US-#`     | User story, priority P1/P2/P3, independently shippable              | `spec.md`                |
| `FR-###`   | Functional requirement — singular, verifiable, EARS-shaped          | `spec.md`                |
| `NFR-###`  | Non-functional requirement — with metric, method, target, condition | `spec.md`                |
| `AC-###.#` | Acceptance criterion, child of the requirement with the same number | `spec.md`                |
| `SC-###`   | Success criterion — the measurable outcome of the capability        | `spec.md`                |
| `ASM-###`  | Assumption, with the name of who is wrong if it is wrong            | `spec.md`                |
| `OQ-###`   | Open question, with an owner and a needed-by date                   | `spec.md`                |
| `RISK-###` | Risk, with likelihood, impact, mitigation, trigger                  | `plan.md`                |
| `ADR-###`  | Architecture decision                                               | `plan.md` or `docs/adr/` |
| `T-###`    | Task — one agent session, one reviewable diff, one green run        | `tasks.md`               |

IDs are **stable forever**. A withdrawn requirement is tombstoned, never deleted and never renumbered:

```
FR-014  [WITHDRAWN — superseded by FR-021, 2026-08-14]
```

`references/traceability.md` §1 has the full stability rules and the three ways to encode the links.

## Step 0 — DISCOVER: is there a problem worth specifying?

Everything below makes you build the right thing **correctly**. None of it has an opinion on whether
the thing is worth building: `audit_spec.py` will pass a flawless `spec.md` for a capability nobody
needed, and so will G1, because both of its reviewers check intent _as stated_. Discovery is the
step that decides whether there is an intent worth stating.

Its artefact is `problem-brief.md` — one page, from `assets/PROBLEM-BRIEF.template.md`, 30–90
minutes — and its gate is **GD**. The section numbers below are unchanged: renumbering a document
people cite by section is the same defect as renumbering a requirement (§4), so discovery is Step 0,
sitting before §5, and G0–G5 keep their meanings.

1. **State the problem with no solution in it.** Who, what they do today, what that costs, how we
   know, what changes if it stops. Any of _build, add, integrate, migrate, automate_ in the
   statement means you wrote the answer rather than the question — the same leak S2 forbids, one
   stage earlier. Then ask the two questions that close a surprising share of requests: **who can do
   this today, and what stops the requester from asking them?** If the answer is a permission, a
   role or a queue, the work is an access change, not a capability.
2. **Get evidence, and count it.** Every claim cites an `EV-###` carrying source, date, kind, and
   what would falsify it. Below **three independent** sources — different accounts, not the same
   person in two roles — delete the word "users" from the brief and write the requester's name
   instead; that substitution ends most arguments by itself. Three cases where n=1 decides: a
   contractual commitment, a cited regulatory clause, and an incident — and an incident leaves
   discovery immediately for `references/workflow.md` §6.
3. **Size it to an order of magnitude.** population × frequency × unit cost × realistic capture,
   written as a band and not a point, then name the one input that flips the decision if it is wrong
   by 10× and go and measure that one. Size the **carry** as well: support, on-call, a deployable
   unit, a published contract. Build cost is paid once; carry is paid forever, and carry is what a
   small team actually runs out of.
4. **Prioritise on three checkable facts, not a score.** The _shape_ of the cost of delay — flat ·
   deadline with a date · decaying · step — orders better than its size. **Reversibility is an axis,
   not a tiebreaker:** required evidence scales with irreversibility rather than with size, so a
   one-way bet on weak evidence is not built at any expected value. And ask _what breaks if we do
   nothing_ — the answer "nothing" closes most roadmap items on the spot.
5. **Decide, and let the decision be able to be no.** Five legal outcomes: BUILD · BUY · CHANGE A
   PROCESS · DECLINE · DEFER WITH A TRIGGER. A deferral with no observable trigger is a decline
   nobody had the nerve to say. Declines go into a register with the condition that would reverse
   them, and are never deleted — otherwise the same idea returns each quarter and is re-litigated
   from zero.
6. **Hand off.** On BUILD, allocate the number (S1), create `specs/NNN-<slug>/`, move the brief in
   as `problem-brief.md`, and open `spec.md`. The field-by-field mapping is
   `references/discovery.md` §9.1: problem and why-now → `spec.md` §1 · affected population → §3 ·
   each `EV-###` → the **Source** column of the requirements it justifies · the workaround's
   measured cost → the baseline of `SC-001` · boundary non-goals → §2.2 · `ASM-###` and `OQ-###` →
   §§10–11 with their IDs unchanged. The sizing arithmetic and the evidence corpus stay in the
   brief; `spec.md` is a definition, not a business case.

**`SC-001` is allocated in the brief, before any requirement exists.** That single sequencing rule
is the whole defence against a retrofitted success criterion: by G1 the shape of the solution is
known, and the easiest measurable number is an output of the thing just built, which rises whether
or not anyone is better off (`references/acceptance.md` §7).

**A GD that never says no is not a gate** (§3). Skip it outright for a defect, an incident, a
one-line fix or a behaviour-preserving refactor — `references/discovery.md` §8 — and never skip it
for anything that publishes a contract, moves money, touches PII or migrates data.

## 5. SPECIFY — intent to specification

The mode that pays for the whole method. The agent's job here is **not** to write the spec the user
would have written; it is to surface every decision the user has not yet made.

1. **Frame.** Answer these seven before writing a requirement. Anything you cannot answer is an
   `OQ-###`, not a blank you improvise (S4).
   1. What is the user trying to accomplish, and what do they do today instead?
   2. Who are the actors, including the ones who are not users (operators, auditors, the batch job)?
   3. What is explicitly **out** of scope? (Write this before what is in scope — it is shorter and it
      is the part that gets forgotten.)
   4. What must remain true that is true today? (Existing behaviour that must not break.)
   5. What is the blast radius if this is wrong — money, data loss, privacy, reputation, a support ticket?
   6. What does "done" look like, measured, from outside the system?
   7. Who signs off, and when do they have time to?
2. **Write the user stories.** Each `US-#` is an independently testable, independently shippable
   slice with a priority. If US-2 cannot ship without US-1, that is a dependency worth stating; if
   nothing can ship without everything, the spec is too big (`references/workflow.md` §8).
3. **Derive the requirements.** EARS shapes, one behaviour each, IDs assigned. `references/requirements.md`
   is the authority: the five EARS patterns, the ISO 29148 characteristics turned into ten-second
   checks, the banned-word repair table, and the modal vocabulary (`shall`/`MUST` bind; `should` and
   `will` are not requirements and must not appear in a numbered FR).
4. **Attach acceptance criteria.** Every FR gets at least one `AC-###.#`, declarative, in business
   language, with no UI control, URL, selector or table name in it (S2, S8).
   `references/acceptance.md` covers Given/When/Then done declaratively, Example Mapping as the
   generation technique, and the edge-case checklist.
5. **Write success criteria.** Measurable, technology-agnostic, with a baseline, a target, an
   instrument and a window (S5). "Faster exports" is not one. "P95 export completion for a 50k-row
   account drops from 90 min to under 10 min, measured by the `export.duration` histogram, over a
   rolling 7 days" is one.
6. **Mark what you do not know.** `[NEEDS CLARIFICATION: which timezone do exported dates use — the
account's, the viewer's, or UTC?]`. A good clarification names the options; a bad one says
   "clarify timezone handling". **An agent never resolves its own clarification** — that is
   `references/anti-patterns.md` § _Clarification laundering_, and it is how a plausible wrong answer
   becomes a shipped wrong answer.
7. **Run the checklist.** `assets/SPEC.template.md` §13, then `python scripts/audit_spec.py specs/042-invoice-export --fail-on error`.

Start from `assets/SPEC.template.md`. Do not invent a different spec shape per feature.

**The hardest discipline in this mode is S2.** The moment you write "store the export in S3 and
return a presigned URL", you have made a decision nobody reviewed and closed off three alternatives.
The spec says: _the system shall make the completed export available to the requester for at least
7 days without re-running it_. Where it lives is `plan.md`'s problem.

## 6. PLAN — specification to technical plan

This is the only artefact where technology is named, and every name in it is a decision with a
rejected alternative (S13).

Mandatory sections, in `assets/PLAN.template.md`: context and constraints · **constitution check** ·
architecture and boundaries · decisions (`ADR-###`) · data model · contracts · cross-cutting
(authn/authz, error model, observability, migration, rollback) · testing strategy per level ·
risks · **complexity tracking** · open technical questions.

Two mechanisms carry the weight:

**The constitution check (S9).** A table with one row per article: `Article | Verdict | Evidence`.
Run it twice — once when the plan is drafted, once when it is finished, because the second pass is
where the violations actually appear. A `violated` verdict has exactly two legal resolutions: change
the plan, or file a Complexity Tracking entry naming the simpler alternative you rejected, why it
does not work, **who owns the debt, and when it expires**. An unowned, unexpiring exception is not an
exception; it is the constitution quietly being repealed.

**`research.md`.** One entry per resolved unknown: Decision / Rationale / Alternatives rejected /
Consequence. The rule that makes this real: **a technology choice with no rejected alternative was
not a decision, it was a default.** Write the alternative down even when the choice is obvious — in
eight months the obvious will have changed and the next person needs to know what you knew.

`references/design-plan.md` has the section-by-section treatment, the simplicity and anti-abstraction
gates, the data-model conventions, and the reviewer's checklist.

## 7. DECOMPOSE — plan to tasks

A task is **one agent session, one reviewable diff, one green test run**. Every task carries: an ID,
an imperative title, the requirement IDs it satisfies (S7), the files it will touch, its
dependencies, the command that verifies it, and a done condition.

Ordering: setup → contracts and tests → models → services → interfaces → integration → polish. Test
tasks precede implementation tasks, because that is what S8 and the constitution's test-first article
mean in practice. Slice by user story, not by layer: a story-sliced list ships P1 on its own, a
layer-sliced list ships nothing until everything is done.

**Parallelism.** `[P]` means exactly one thing: _this task touches no file that another `[P]` task in
the same wave touches._ Build the dependency graph, group the file-disjoint tasks into waves, and run
a wave at a time. The failure mode that this prevents — two agents editing the same file and one
silently winning the merge — is the single most common way a parallel agent run produces a codebase
nobody can explain.

`references/tasks.md` has the task contract, the sizing rules, wave construction, the `[HUMAN]` task
classes (credentials, production data migration, anything irreversible), and a worked 16-task list.

## 8. EXECUTE — tasks to code

The division of labour: **the human owns intent and gates, the agent owns transformation.**

Give an implementing agent a bounded context: the constitution, the spec, the plan, the data model,
its own task, and the contracts it touches. Not the whole repository — an unbounded context does not
make an agent more informed, it makes it less precise.

Five things an implementing agent may not do, each with the mechanism that enforces it:

| Prohibited                                    | Enforced by                                                           |
| --------------------------------------------- | --------------------------------------------------------------------- |
| Edit `spec.md`                                | `PreToolUse` hook denying writes to `specs/**/spec.md`; CI diff check |
| Resolve a `[NEEDS CLARIFICATION]`             | Escalation protocol; `CL001` blocks the gate anyway                   |
| Widen scope beyond its task's requirement IDs | Review of the diff against `Satisfies:`; S14 delta log                |
| Change a contract                             | `PreToolUse` hook on `contracts/**`; contract review                  |
| Delete or weaken a test                       | `git diff -- tests/` check in CI; see `tdd-expert`                    |

Prompt rules are suggestions; **hooks are deterministic**. `references/agent-loop.md` has the real
`.claude/settings.json` snippets, the task-prompt template, the four-case escalation protocol, the
long-run context-decay countermeasures, and the verification you must perform yourself rather than
trusting the agent's report.

When a task discovers work that is not in the spec, the task does **not** expand (S14). It files a
delta: a new requirement, or a note in the delta log, and the loop re-enters at SPECIFY (S11). This
one rule is the difference between a spec that stays true and a spec that becomes archaeology.

## 9. AUDIT — finding what is wrong before it ships

Three inputs, three procedures.

**Auditing a spec.** Run the harness, then read for what a harness cannot see:

```bash
python scripts/audit_spec.py specs/ --fail-on error          # all specs, errors only
python scripts/audit_spec.py specs/042-invoice-export --ears --fail-on warn
python scripts/audit_spec.py specs/ --tests tests/ --json > spec-audit.json
python scripts/audit_spec.py --list-checks
```

43 checks across eight groups (`structure`, `requirements`, `acceptance`, `clarification`,
`traceability`, `plan`, `tasks`, `governance`), each citing the invariant it enforces. Exit 0 = clean
at the chosen threshold, 1 = findings, 2 = usage error. Then read for the three things the script
cannot judge: is this the right problem, is the scope honest, and would a stranger reach the same
understanding of each requirement as the author?

**Auditing a codebase against its spec (drift, S10).** Forward drift is code with no requirement
behind it; backward drift is a requirement with no code. Both are findings, and both have the same
resolution shape: _one of the two is a defect — say which, in writing, and file the fix._ The
converge procedure is in `references/traceability.md` §7.

**Auditing inherited artefacts.** Do not retro-spec the whole system. Retro-spec the seam you are
about to change, mark its requirements `[AS-BUILT]` with the evidence you derived them from, and
leave the rest alone. `references/workflow.md` §5 has the brownfield path; the failure mode is
`references/anti-patterns.md` § _The retro-spec marathon_.

**Report findings ranked by gate, then by blast radius** — a G1 finding (an ambiguous requirement)
outranks a G3 finding (an untraced task), because the G1 finding will produce wrong code and the G3
finding will only produce unverifiable code. Every finding names its check ID or invariant, quotes
the offending text, and states the repair.

## 10. GOVERN — the constitution and the process around it

The constitution is a **small** set of numbered, non-negotiable articles that outrank every plan
(S9). It is not a style guide, not a tech stack list, and not a wish list — if an article has never
once blocked a plan, delete it.

Article format: statement in MUST form, rationale, **verification** (how a gate checks it), and the
exceptions procedure. Nine articles is a good number; twenty is a style guide wearing a costume.
`assets/CONSTITUTION.template.md` has adoptable default text for nine — library-first, contract-first,
test-first, observability, simplicity budget, anti-abstraction, integration-first testing,
reversibility and migration, security baseline — and `references/governance.md` says which are
adapted from GitHub Spec Kit's articles and which are original.

The constitution is semantically versioned: MAJOR when an article changes meaning or is removed,
MINOR when one is added, PATCH for wording. Every amendment records date, author, rationale, **and
the specs it invalidates** — that last field is what stops a constitution change from silently
un-approving six plans.

`references/governance.md` also covers per-gate review roles and timeboxes, the spec-as-pull-request
workflow, multi-team ownership (a shared contract is owned by exactly one spec), the four kinds of
spec debt and how to measure them, a five-step adoption path with the realistic objections answered,
and the metrics that show the method is working versus the vanity ones that do not.

## 11. Tooling

Three viable implementations, and the third is right more often than people expect:

| Option                         | Choose when                                                                                                 | Cost                                                 |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| **GitHub Spec Kit**            | You want the slash-command workflow and templates out of the box, across many agents                        | A tool-specific directory layout and upgrade cadence |
| **AWS Kiro**                   | The team lives in the IDE and wants approval gates and task waves built in                                  | IDE coupling                                         |
| **Minimal in-repo convention** | You want the artefacts and none of the tooling: `specs/`, the templates in `assets/`, `audit_spec.py` in CI | You wire the CI yourself (one workflow file)         |

The artefacts are plain Markdown in the repository; the tool is replaceable and should be treated
that way. `references/toolchain.md` has the concept portability table across all three, the complete
CI workflow, the pre-commit config, and a **"verify, don't remember"** rule: do not quote a version
number from memory — check the release, or say "check the lockfile".

## 12. When not to do this

SDD is not free. It costs an hour or two of thinking before the first line of code, and it earns that
back only when someone other than the author has to understand, review, extend, or be held
accountable for the result.

| Situation                                                            | Do                                                                              |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| A spike to learn whether something is possible                       | No spec. Timebox it, write `research.md` when it ends, throw the code away      |
| A one-line fix with an obvious cause                                 | No spec. A test that reproduces it (see `tdd-expert`, T13) and a commit message |
| A prototype for a demo, explicitly disposable                        | No spec. Say out loud that it is disposable, and mean it                        |
| Exploratory UI or creative work where "correct" is not yet knowable  | Spec the constraints only; iterate on the artefact itself                       |
| Anything a second person reviews, extends, operates or is audited on | Full loop                                                                       |
| Anything handed to an agent to build unattended                      | Full loop, no exceptions — the spec _is_ the context                            |

The honest failure mode of this skill is applying it to the first four rows. That produces
`references/anti-patterns.md` § _Spec theatre_, and it discredits the method for everyone who watches.

## 13. Reference map

| Read                          | When                                                                                                                                                           |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `references/fundamentals.md`  | Arriving cold, or orienting someone else: the thirteen core concepts, the practices, the named anti-patterns and the primary sources, on one page              |
| `references/discovery.md`     | Before a spec exists: framing the problem, evidence and sample size, sizing, cost of delay, reversibility, the decision not to build, the handoff to `spec.md` |
| `references/workflow.md`      | Running the loop; greenfield, brownfield, bug-fix and change paths; sizing a capability                                                                        |
| `references/requirements.md`  | Writing or reviewing requirement statements; EARS; ISO 29148; the banned-word table                                                                            |
| `references/acceptance.md`    | Acceptance vs success criteria; declarative Given/When/Then; Example Mapping; edge cases                                                                       |
| `references/design-plan.md`   | Writing `plan.md`, `research.md`, `data-model.md`, `contracts/`; constitution check; complexity tracking                                                       |
| `references/tasks.md`         | Task contract, sizing, ordering, `[P]` waves, Definition of Done                                                                                               |
| `references/traceability.md`  | The ID chain, encodings, coverage metrics, drift detection, converge, CI enforcement                                                                           |
| `references/agent-loop.md`    | Handing a spec to agents; context contract; hooks; escalation; parallel waves                                                                                  |
| `references/governance.md`    | Constitution authoring and amendment; review roles; multi-team; spec debt; adoption                                                                            |
| `references/toolchain.md`     | Spec Kit vs Kiro vs minimal; CI wiring; version verification discipline                                                                                        |
| `references/anti-patterns.md` | When the process is producing worse results than none; 22 named failure modes                                                                                  |

Templates in `assets/`: `PROBLEM-BRIEF.template.md`, `SPEC.template.md`, `PLAN.template.md`,
`TASKS.template.md`, `CONSTITUTION.template.md`, `SPEC-REVIEW.checklist.md`,
`traceability.template.csv`.
Harness: `scripts/audit_spec.py` (43 checks, standard library only, no network).

## 14. What "done" looks like

Whatever mode you ran, the deliverable is not prose in a chat window. It is:

- **Files in the repository**, in the layout of §4, on the capability's branch.
- **Every claim in them traceable** — every requirement to a task, every task to a test, every test
  to a commit (S7, S8).
- **Zero unresolved `[NEEDS CLARIFICATION]`** at the gate you claim to have passed, or an explicit
  statement of which gate is blocked and on whose answer (S4, S6).
- **A clean audit** at the threshold you state: `python scripts/audit_spec.py specs/<n>-<slug> --fail-on error`.
- **An honest statement of what you assumed** — every `ASM-###` names who is wrong if it is wrong.

And one sentence, in the reply, saying what the capability does and which gate it currently sits at.
Not a summary of the documents; the person can read those.
