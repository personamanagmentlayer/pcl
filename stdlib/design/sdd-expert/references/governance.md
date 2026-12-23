# Governance

_Read when writing the constitution, setting up spec review, or scaling SDD past one team._

## 1. The constitution: what it is

A small set of numbered, non-negotiable articles that outrank every plan, spec and deadline (S9). It exists so that an agent — or an engineer at 6pm on a Friday — cannot quietly trade away a property the organisation decided it will not trade. It is checked at G2 as a gate in the plan template: a violating plan is rewritten, or the violation is recorded in **Complexity Tracking** with a written justification and an expiry.

Lives in `.specify/memory/constitution.md`, versioned with the code, reviewed like code (S12).

| Belongs in the constitution                     | Does not                              |
| ----------------------------------------------- | ------------------------------------- |
| Properties whose loss costs more than a rewrite | Formatting, naming, import order      |
| Rules you will actually enforce at a gate       | Aspirations ("we value quality")      |
| Rules stable for years                          | The current framework, cloud or queue |
| ≤10 articles, ≤2 pages                          | A 40-page engineering handbook        |
| Statements a reviewer can test in a minute      | Judgement calls nobody can lose       |

**Not a style guide** (that is a linter), **not a tech stack list** (that is an ADR), **not a wish list** (that is a roadmap). The test: if violating the article would not block a merge, it is not an article — delete it or move it to the handbook. Every article is injected into every agent session (`references/agent-loop.md` §5) and read at every G2; length has a running cost.

## 2. Article format

```markdown
## Article V — Simplicity Budget

**Statement.** A capability MUST be implemented with at most three deployable
projects and at most one new persistent datastore. A fourth project or a second
datastore requires a Complexity Tracking entry.

**Rationale.** Every project is a build, a deploy, a pager rotation and an
upgrade path, forever. Complexity added during one feature is paid for by
every later feature.

**Verification.** At G2 the reviewer counts deployable units in plan.md §3 and
datastores in data-model.md. >3 or >1 without an entry blocks the gate.

**Exceptions.** Complexity Tracking entry: the violation, why the simpler
design fails, what would have to be true to remove it, an expiry (≤2 quarters),
an owner. An expired entry is spec debt and surfaces in the quarterly review.
```

Four fields, always: **Statement** in MUST form, **Rationale**, **Verification** (who checks what, at which gate), **Exceptions** (a procedure, never a list of permanent carve-outs). An article without a Verification field is decoration.

## 3. A reference constitution — nine articles

Adapt; do not copy blindly. Articles I, II, III, V, VII and VIII below are adapted from GitHub Spec Kit's constitution, written for a library-first, CLI-exposing, strict-TDD posture: I and II are loosened (too severe for most product teams), the rest kept close to the original. Articles IV, VI and IX are mine — Spec Kit leaves those slots project-defined.

| #    | Title                     | Statement (abbreviated)                                                                                                                                            | Verified at | Adapted from Spec Kit?                                                                 |
| ---- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------- | -------------------------------------------------------------------------------------- |
| I    | Library-First Boundaries  | Every capability MUST sit behind a module boundary with an explicit public interface, testable without the delivery layer (HTTP, UI, cron).                        | G2          | Yes — Spec Kit requires a _standalone library_; loosened to a module boundary          |
| II   | Observable Interfaces     | Every capability MUST be exercisable outside its UI — CLI, script, test harness — with structured input and output.                                                | G2          | Yes — Spec Kit's "libraries expose a CLI, text in / text out", generalised beyond text |
| III  | Test-First                | No implementation code before a test exists that fails for the stated reason. The failing output MUST appear in the PR or transcript.                              | G4          | Yes — Article III, kept strict                                                         |
| IV   | Contract-First            | Every cross-boundary interface (HTTP, event, queue, externally-consumed view) MUST be declared in `contracts/`, generated from the plan, before any handler (S13). | G2, G4      | No — mine                                                                              |
| V    | Simplicity Budget         | ≤3 deployable projects, ≤1 new persistent datastore per capability.                                                                                                | G2          | Yes — Article VII, max three projects                                                  |
| VI   | Observability             | Structured logs with a correlation ID, and ≥1 metric per `SC-###`.                                                                                                 | G2, G4      | No — mine                                                                              |
| VII  | Anti-Abstraction          | Framework features MUST be used directly. A wrapper needs a Complexity Tracking entry naming the second implementation it enables.                                 | G2          | Yes — Article VIII                                                                     |
| VIII | Integration-First Testing | Contract and integration tests MUST run against real dependencies (real DB, real broker, containerised). Mocking what you own needs justification.                 | G4          | Yes — Article IX                                                                       |
| IX   | Reversibility             | Every migration MUST be forward-compatible for one release with a tested rollback. Destructive migrations require a two-release deprecation.                       | G2, G4      | No — mine                                                                              |

A tenth is worth adding if your domain warrants it — **Security Baseline**: authorisation enforced at the data-access layer rather than the handler; secrets never in source; every new external call reviewed against the egress policy. Verified at G2 and G4. Keep it if it will block a merge; drop it if your security review already does.

Nine is close to the ceiling. Twelve articles is a document people skim.

## 4. Amendment and versioning

The constitution is semantically versioned:

| Bump      | When                                                                                 | Effect on existing specs                                                                     |
| --------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| **MAJOR** | An article changes meaning, is removed, or a new article invalidates in-flight plans | In-flight specs past G2 must be re-checked at G2; shipped specs are grandfathered but listed |
| **MINOR** | An article is added and does not invalidate in-flight plans                          | New specs only                                                                               |
| **PATCH** | Wording, examples, typos; no change in what passes                                   | None                                                                                         |

Every amendment records, in an `## Amendments` log at the foot of the file:

```markdown
### 2.1.0 — 2026-08-14 — Article IX Reversibility added — R. Okafor

Rationale: INC-2026-31, a destructive migration with no rollback, cost 4h of
invoice-issuance downtime.
Invalidates: none in flight. specs/038 and specs/041 shipped under 2.0.x,
grandfathered, both listed in the Q4 debt review.
```

Date, author, rationale, and **the specs it invalidates** — the last field is what makes an amendment real. An amendment that invalidates nothing and changes nobody's behaviour was a PATCH pretending to be a MINOR.

Procedure: a PR against `constitution.md` alone (never bundled with feature work), a fixed review window, sign-off from CODEOWNERS. An article may only be added by someone willing to enforce it at a gate.

## 5. Spec review: who reviews what, at which gate

A spec reviewed by nobody is a draft, whatever the file is called. Gates without reviewers are `references/anti-patterns.md`'s _rubber-stamp gate_.

| Gate   | Artefact                                 | Reviewer                                                  | Checks                                                                                                                             | Timebox   |
| ------ | ---------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | --------- |
| **G0** | `constitution.md` exists and is current  | Tech lead / architect                                     | Version, amendments log, ≤10 articles                                                                                              | one-off   |
| **G1** | `spec.md`                                | Product owner (intent) **and** one engineer (feasibility) | Zero `[NEEDS CLARIFICATION]` (S4); every FR singular and verifiable (S3); no HOW (S2); SCs measurable and technology-agnostic (S5) | 30 min    |
| **G2** | `plan.md`, `data-model.md`, `contracts/` | Engineer off the implementation + architect               | Every article checked; Complexity Tracking entries justified with expiries (S9); contracts generated, not hand-written (S13)       | 45 min    |
| **G3** | `tasks.md`                               | Implementing engineer or lead agent handler               | Every task cites requirement IDs, every requirement cited (S7); `[P]` markers file-disjoint; one task fits one commit              | 20 min    |
| **G4** | code + tests + `traceability.md`         | Code reviewer + the four coverage metrics                 | Every AC has a test that failed before (S8); no drift in `specs/` paths; audit clean                                               | normal PR |
| **G5** | merged state vs artefacts                | Spec owner                                                | No drift; scope deltas logged (S14); spec marked shipped                                                                           | 15 min    |

**Two reviewers at G1 or none.** A spec reviewed only by engineers drifts into HOW; one reviewed only by product drifts into the unbuildable. The pairing is the mechanism.

**Timeboxes are upper bounds and they are diagnostic.** A `spec.md` that cannot be reviewed in 30 minutes violates S1 — it is more than one capability. Split it. Cheapest sizing signal you will get.

### The reviewer's question at each gate

- G1: _"If I built exactly this and nothing else, would you be satisfied — and where could I be wrong about what you meant?"_
- G2: _"Which article does this plan come closest to violating, and where is that written down?"_
- G3: _"Pick a requirement at random. Which tasks build it?"_
- G4: _"Show me one test failing before its implementation."_
- G5: _"What shipped that isn't in the spec, and what's in the spec that didn't ship?"_

## 6. The spec as a pull request

- **One branch per spec**, named for the folder: `042-invoice-export` (S1). Branch name, folder name and number are the same string — that is what makes `git log` traceable.
- **Artefacts land in the same PR as the code, or in a preceding PR.** Preceding is better above ~15 requirements: G1 and G2 get their own review, uncontaminated by diff noise. Same-PR is fine for small capabilities if the reviewer reads `spec.md` first — enforce with a PR template that puts the spec checklist above the code checklist.
- **Review comments on a spec are resolved as clarifications, not as edits in the thread.** A reviewer's question becomes an `OQ-###`; the answer becomes an amendment to the requirement text; the thread is closed by pointing at the commit. Answering in-thread and leaving the spec unchanged is how specs go stale on day one.
- **`specs/**` gets CODEOWNERS.\*\* The spec owner approves; agents cannot self-approve.
- **Never squash a spec PR into a feature commit.** The artefact history is the audit trail (S12).

## 7. Multi-team scaling

| Concern                     | Rule                                                                                                                                                                                 |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Ownership**               | One owning team per spec folder, named in an `Owner:` field in `spec.md`. Unowned specs become nobody's debt.                                                                        |
| **Shared contracts**        | Every contract file is owned by exactly one spec (S13). Consumers reference it; they never copy it and never edit it. The owning spec's CODEOWNERS gates changes.                    |
| **Cross-spec dependencies** | Declared in `spec.md`: `DEP: specs/031-billing-ledger — consumes contracts/ledger.events.yaml v2`. Declared dependencies are reviewable; implicit ones are discovered in production. |
| **Entity ownership**        | Every entity in `data-model.md` names an owning spec. Many specs may read it; exactly one defines and migrates it.                                                                   |
| **Registry**                | `specs/README.md` is a generated index: number, name, owner, status (`DRAFT`/`ACTIVE`/`SHIPPED`/`ARCHIVED`), owned contracts, owned entities. Regenerated in CI.                     |
| **Numbering**               | Monotonic across the repo, tool-allocated, never reused. Collisions become a merge conflict on `specs/README.md` — exactly where you want to notice them.                            |

**Avoiding two specs that own the same entity:** the registry is the check. CI fails when two `data-model.md` files declare ownership of `Invoice`. Without it, the collision surfaces as two incompatible migrations in one release — the most expensive multi-team failure, and the one SDD is genuinely good at preventing.

**Dependency direction.** A `DEP:` edge means "we consume their contract". Needing a change in _their_ contract is a type-2 escalation into their spec (`references/agent-loop.md` §7), not a local fix. Forking the contract is the beginning of two systems.

## 8. Spec debt

Four kinds, each measurable, each with a different remedy.

| Kind                          | Definition                                      | Measure                                                                                          | Remedy                                                             |
| ----------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| **Unspecified code**          | Shipped behaviour with no requirement behind it | % of modules unreachable from any task list; orphan endpoints vs `contracts/`                    | Retro-spec **only when next touched**, never a big-bang sweep      |
| **Stale spec**                | Spec describes behaviour the code no longer has | Specs whose audit reports drift; age of last spec commit vs last source commit in the same paths | Converge procedure (`references/traceability.md` §7)               |
| **Unresolved clarifications** | Open `[NEEDS CLARIFICATION]` / `OQ-###` past G1 | Absolute count; 0 by construction (S4)                                                           | Close it or withdraw the requirement; non-zero means a gate leaked |
| **Untraced requirements**     | Requirements with no task, ACs with no test     | The four coverage metrics                                                                        | Add tasks/tests, or tombstone with a recorded scope delta (S14)    |

**Quarterly reduction ritual**, 90 minutes, fixed agenda:

1. Regenerate the registry, run the audit across `specs/**`, read the four totals.
2. List every expired Complexity Tracking entry. Each is removed, renewed with a new expiry and a named owner, or promoted to a constitution amendment.
3. List drifted specs, oldest first. Assign the top three to the converge procedure.
4. Rank modules with no owning spec — do not fix them; attach the top ones to whatever capability touches that code next quarter.
5. Publish one number: **% of active requirements verified by a passing test.**

Nothing is fixed during the ritual. It assigns; the work happens in normal spec flow (S11).

## 9. Adoption path

| Step              | Do                                                                                                                  | Duration     | Exit criterion                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------------------- | ------------ | ----------------------------------------------------------------- |
| 1. Pilot          | One real mid-size capability, willing owner, full artefact set, no tooling changes                                  | 1 capability | The team answers "which task builds FR-012?" without reading code |
| 2. Advisory audit | `audit_spec.py --fail-on none` in CI, report only                                                                   | 2–4 weeks    | Everyone has seen their own numbers                               |
| 3. Blocking audit | `--fail-on error` on `specs/**`; cheapest rules first (ID format, zero clarification markers), coverage rules after | 1 sprint     | CI green, job not disabled                                        |
| 4. Constitution   | ≤6 articles drawn from what the pilot actually argued about; G2 conformance in review                               | 1 week       | One plan rewritten because of an article                          |
| 5. Scale          | Registry, CODEOWNERS on `specs/**`, `DEP:` declarations, quarterly ritual                                           | ongoing      | Two teams share a contract without copying it                     |

Do not reorder. Constitution before pilot produces articles nobody has tested; blocking audit before advisory produces a disabled CI job.

**Objections, and the honest answers:**

| Objection                           | Answer                                                                                                                                                                                                                                                                               |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| "This is waterfall."                | Gates are per-capability (1–3 weeks), not per-project. You iterate by writing the next spec and by amending this one (S11); what you stop doing is changing the target silently. Gates that block rather than inform are _waterfall cosplay_ — a defect in the practice, not in SDD. |
| "It's slower."                      | Slower to first commit, faster to correct behaviour, much faster when an agent implements. Measure rework, not throughput. For small well-understood changes it genuinely is slower — see §11.                                                                                       |
| "We already write tickets."         | A ticket is a request; a spec is a testable definition with stable IDs. If your tickets carry `FR-###`, measurable ACs and a matrix, you already do this.                                                                                                                            |
| "The agent writes the spec anyway." | It drafts; the human owns intent and every gate (`references/agent-loop.md` §1). A spec nobody reviewed is a draft (§5).                                                                                                                                                             |
| "Our domain changes too fast."      | Then your specs are small and short-lived — the correct adaptation. Fast change argues for S1 and S11, not against them.                                                                                                                                                             |
| "We'll never keep them updated."    | Correct, unless the audit blocks. That is why step 3 exists.                                                                                                                                                                                                                         |

## 10. Metrics

| Worth tracking                                                       | Why                                            | Vanity                       |
| -------------------------------------------------------------------- | ---------------------------------------------- | ---------------------------- |
| % of active requirements verified by a passing test                  | The one number meaning "we built what we said" | Number of specs written      |
| Rework rate: PRs reverting or replacing work merged <30 days earlier | SDD's actual value proposition                 | Lines of spec                |
| Clarifications raised per spec before G1                             | Healthy and _should be non-zero_               | Spec-to-code ratio           |
| Time from G1 to G4                                                   | Detects specs sized as projects                | % of tasks completed         |
| Count of drifted specs                                               | Leading indicator of total failure             | Constitution page count      |
| Expired Complexity Tracking entries                                  | Where the erosion is                           | Gates passed (they all pass) |

A spec that generated zero clarifications was either trivial or unread. Track the distribution, not the average, and investigate the zeros.

## 11. When not to apply full SDD

| Situation                                                            | Apply                                                      | Skip                                                                                                                                                                 |
| -------------------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New capability, >1 week, multiple consumers or an agent implementing | Everything: G0–G5                                          | —                                                                                                                                                                    |
| Bug fix with a known root cause                                      | Defect record, failing test, traced task                   | `spec.md`, `plan.md`, contracts. Spec Kit's `bug` extension (`/speckit.assess`, `/speckit.fix`, `/speckit.validate`, artefacts under `.specify/bugs/`) is this shape |
| Spike with a throwaway outcome                                       | One-paragraph question and a kill date                     | All artefacts. Keeping the code means specifying it first (S11)                                                                                                      |
| Refactor, no behaviour change                                        | Existing tests as the spec; an ADR if architecture changes | New requirements — by definition there are none                                                                                                                      |
| Copy change, config, flag flip                                       | Nothing beyond the PR                                      | All of it                                                                                                                                                            |
| Demo prototype with a deletion date                                  | Nothing, plus the date in the calendar                     | All of it — if it ships, it is unspecified code and enters §8                                                                                                        |
| Incident mitigation                                                  | Ship the fix, retro-spec within a week, traced             | Gates during the incident                                                                                                                                            |
| Legacy system you are about to change                                | A spec for **the capability you are changing**             | Specifying the whole system first                                                                                                                                    |

The failure is symmetric at both ends: skipping SDD on a three-week multi-consumer capability produces untraceable work; applying it to a copy change produces _spec theatre_, which discredits the practice faster than any argument against it.

Related: `references/workflow.md` (modes and gates in sequence), `references/requirements.md` (reviewable requirements), `references/traceability.md` (the audit and its metrics), `references/agent-loop.md` (constitution injection, gate enforcement), `references/toolchain.md` (CODEOWNERS, CI, registry), `references/anti-patterns.md`.
