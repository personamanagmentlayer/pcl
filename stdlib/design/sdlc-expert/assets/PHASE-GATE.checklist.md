# Phase-gate checklist — <product or service name>

> **Who this is for.** The reviewer at a gate, not the author. Every item is a **binary
> question**: the answer is yes or no, never "mostly". A "no" is a finding that holds the gate.
>
> **How to read a row.** `Inv` is the invariant it enforces (SKILL.md, L1–L17). `Check` is the
> audit check that decides it mechanically — run `python scripts/audit_sdlc.py . --risk <class>`
> **first** and let the harness answer those. Spend your attention on the rows with no check ID,
> because those are the ones only a human can answer.
> `R0–R4` says at which risk classes the item is **mandatory**: `●` required, `○` recommended,
> `—` not expected. Risk classes are defined in `references/lifecycle-models.md` §5.
>
> **Gates are informational, not bureaucratic.** A gate is a named point where an artefact is
> good enough to proceed from, or is not. Its purpose is to surface what is missing while it is
> still cheap. **The test of a real gate is that it has sent something back.** Record, per gate,
> the proportion of passes that were not first-time passes; a 0% return rate over a quarter
> means the gate measures nothing. Delete it or repair it; do not keep it as reassurance.
>
> **Ceremony is a property of the change, not of the team or the quarter.** Read down the
> risk-class column you are actually in. A typo fix that takes three weeks and four approvals is
> a failure of this document, not a success.
>
> **Half of what the harness checks is a claim.** Checks marked `charter` in `--list-checks` read
> `sdlc.charter.yaml`, not the repository. A clean run means nothing is mechanically wrong and
> the charter does not contradict the files. It does not mean the claims are true.

**How to fill this in.** Replace `<product or service name>`. Delete the _italic_ guidance lines.
Rewrite the risk-class columns only if your organisation's classes genuinely differ — and if you
change them, change `sdlc.charter.yaml` in the same commit. Delete no rows: a row you do not need
is answered "n/a, because …", which is different from a row nobody asked.

---

## Before the review

- [ ] Have you run the harness and read its output?
      `python scripts/audit_sdlc.py . --risk <class> --fail-on warn`
- [ ] Is the risk class assigned, and assigned by someone other than the author at R3–R4? (L2)
- [ ] Is `sdlc.charter.yaml` inside its review period? (L1 → `CH006`)
- [ ] Are you reviewing the gate the work is actually at? _Find the first phase whose "owes the
      next phase" contract is unsatisfied — that is the real phase, whatever the board says._

---

## Gate 1 — Committed (phase 1, Intake)

_Entry condition: a demand exists, from somewhere, in writing._
_Owes the next phase: a demand with a named owner, an assigned risk class and a traceable origin._
_Entitled to refuse: anonymous work; "the CEO mentioned it"; anything with no requester to go back to._

| #   | Question                                                                                                                                                                 | Inv | Check    | R0  | R1  | R2  | R3  | R4  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --- | -------- | --- | --- | --- | --- | --- |
| 1.1 | Does the demand name **one accountable person**, not a team or a queue?                                                                                                  | L1  | `SEC001` | ●   | ●   | ●   | ●   | ●   |
| 1.2 | Does it state the **problem and its evidence** — support volume, a lost deal, an incident id, a regulation — rather than a solution?                                     | L1  | —        | ○   | ●   | ●   | ●   | ●   |
| 1.3 | Is there a **requester who will answer questions** during Specify and accept the outcome?                                                                                | L1  | —        | —   | ●   | ●   | ●   | ●   |
| 1.4 | Is a **risk class R0–R4 assigned**, by the property that sets it, not by how fast someone wants it?                                                                      | L2  | `SEC001` | ●   | ●   | ●   | ●   | ●   |
| 1.5 | At R3–R4, did **a second reader** confirm the class? _Self-classification with no second reader is how every organisation's R4 population mysteriously reaches zero._    | L2  | —        | —   | —   | —   | ●   | ●   |
| 1.6 | Are **all affected systems** named, and is the class the maximum of any system touched?                                                                                  | L2  | —        | ○   | ●   | ●   | ●   | ●   |
| 1.7 | Is the **data classification** recorded, and does it set the ASVS level rather than the other way round?                                                                 | L1  | `SEC005` | ○   | ●   | ●   | ●   | ●   |
| 1.8 | Is it in **regulated scope**, and if so under which obligation? _Counsel's determination, not engineering's._                                                            | L13 | `CM002`  | —   | ○   | ●   | ●   | ●   |
| 1.9 | Has an **autonomy envelope** been assigned if an agent will do the work? _The common failure is not an agent exceeding its envelope; it is an envelope nobody assigned._ | L17 | `AG002`  | ●   | ●   | ●   | ●   | ●   |

---

## Gate 2 — Specified (phase 2, Specify)

_Entry condition: gate 1 passed. R0 skips this gate; R1's spec is one paragraph._
_Owes the next phase: a testable statement of behaviour and quality attributes, with acceptance criteria attached and open questions marked rather than guessed._
_Entitled to refuse: a spec naming the technology; criteria that cannot fail._

| #   | Question                                                                                                                                                                                                                                | Inv | Check    | R0  | R1  | R2  | R3  | R4  |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- | -------- | --- | --- | --- | --- | --- |
| 2.1 | Could a tester write a **pass/fail test from every requirement without asking a question**? _(The one that matters. No check ID can answer it.)_                                                                                        | L14 | —        | —   | ○   | ●   | ●   | ●   |
| 2.2 | Does every requirement carry a **stable identifier** the change record can cite?                                                                                                                                                        | L1  | —        | —   | ○   | ●   | ●   | ●   |
| 2.3 | Are the **quality attributes specified with a metric, a target and an owner**? _A characteristic without those three is a preference._                                                                                                  | L14 | —        | —   | ○   | ●   | ●   | ●   |
| 2.4 | Are **abuse cases and security requirements** written alongside the functional ones?                                                                                                                                                    | L14 | —        | —   | ○   | ●   | ●   | ●   |
| 2.5 | Is the **ASVS level derived from the data classification**, and written down with its reason?                                                                                                                                           | L14 | `SEC005` | —   | ○   | ●   | ●   | ●   |
| 2.6 | Are **open questions marked as open** rather than guessed?                                                                                                                                                                              | L14 | —        | —   | ○   | ●   | ●   | ●   |
| 2.7 | Does the capability declare a **measurable success criterion** somebody will actually measure in phase 8? _Almost always missing. A capability shipped with a criterion and never measured against it is a change nobody learned from._ | L15 | —        | —   | —   | ●   | ●   | ●   |
| 2.8 | Depth: `sdd-expert` owns the method. Has its own review run?                                                                                                                                                                            | L14 | —        | —   | ○   | ●   | ●   | ●   |

---

## Gate 3 — Designed (phase 3, Design)

_Entry condition: gate 2 passed. R1 folds this into review; R0 skips it._
_Owes the next phase: a decided architecture with rejected alternatives recorded, a threat model, and a declared contract for every boundary crossed._
_Entitled to refuse: a design with no rejected alternative — that was a default, not a decision._

| #    | Question                                                                                                                                                                                                           | Inv | Check    | R0  | R1  | R2  | R3  | R4  |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --- | -------- | --- | --- | --- | --- | --- |
| 3.1  | Is there an **ADR recording at least one rejected alternative** and why?                                                                                                                                           | L14 | —        | —   | ○   | ●   | ●   | ●   |
| 3.2  | Does **every boundary crossed have a declared contract**? _Two services written against each other's guesses is a Design failure that surfaces at Build._                                                          | L14 | —        | —   | ○   | ●   | ●   | ●   |
| 3.3  | Does a **threat model exist and is it current** against its re-run triggers?                                                                                                                                       | L14 | `SEC006` | —   | ○   | ●   | ●   | ●   |
| 3.4  | Does every **accepted risk name an owner** and either a task id or an expiry? _A threat model that produced only a diagram produced documentation._                                                                | L14 | `SEC006` | —   | ○   | ●   | ●   | ●   |
| 3.5  | Was the threat model **facilitated by someone outside the team** (R3) and **independently reviewed with sign-off** (R4)?                                                                                           | L13 | `SEC014` | —   | —   | —   | ●   | ●   |
| 3.6  | Is **authorisation designed at the object, not the route**?                                                                                                                                                        | L14 | `SEC007` | —   | ○   | ●   | ●   | ●   |
| 3.7  | Are **secrets designed to come from the manager**, short-lived, never from the image, the environment dump or the log?                                                                                             | L11 | `SEC003` | ●   | ●   | ●   | ●   | ●   |
| 3.8  | Do **environments differ only in configuration and data** under this design? _A code path that only exists in production is untested by definition._                                                               | L10 | `BP007`  | ○   | ●   | ●   | ●   | ●   |
| 3.9  | Is the **delete path designed**, not only the create path? _An erasure request you cannot honour because the data sits in a backup nobody can selectively purge is a finding you designed in here, years earlier._ | L16 | `CM003`  | —   | ○   | ●   | ●   | ●   |
| 3.10 | For a schema change: is the **expand/contract sequence** written down, with the contract step in a later deploy?                                                                                                   | L8  | `RD007`  | —   | —   | ●   | ●   | ●   |

---

## Gate 4 — Merged (phase 4, Build)

_Entry condition: gate 3 passed, or folded in at R0–R1._
_Owes the next phase: a reviewed change on a green trunk, behind a flag if the release decision is not yet taken._
_Entitled to refuse: a long-lived branch; a red trunk; an unreviewed agent-authored diff._

| #    | Question                                                                                                                                                                    | Inv | Check   | R0  | R1  | R2  | R3  | R4  |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- | ------- | --- | --- | --- | --- | --- |
| 4.1  | Is the branch **younger than the declared cap**, and is any branch over the defect threshold filed as a defect with an owner and a date?                                    | L6  | `BP001` | ●   | ●   | ●   | ●   | ●   |
| 4.2  | Does the trunk ruleset enforce **linear history, no force-push and signed commits**, as code in the repository?                                                             | L1  | `BP002` | ●   | ●   | ●   | ●   | ●   |
| 4.3  | Is every **bypass actor named automation**, reviewed this quarter, and not holding an always-bypass? _A human in the bypass list is a standing exception with no expiry._   | L2  | `BP003` | ●   | ●   | ●   | ●   | ●   |
| 4.4  | Are **approvals scaled by risk class** and written down?                                                                                                                    | L2  | `BP004` | ●   | ●   | ●   | ●   | ●   |
| 4.5  | Did the change get **the approvals its class requires**, from the reviewers its class requires?                                                                             | L2  | `BP004` | ●   | ●   | ●   | ●   | ●   |
| 4.6  | Is **every touched path owned in `CODEOWNERS`** by something other than the catch-all?                                                                                      | L1  | `BP005` | ●   | ●   | ●   | ●   | ●   |
| 4.7  | Is **trunk green**, and was the change green against _current_ trunk, not against the trunk it branched from?                                                               | L6  | —       | ●   | ●   | ●   | ●   | ●   |
| 4.8  | Is **p90 PR-to-mergeable under 15 minutes**, charted, and a breach treated as a defect?                                                                                     | L6  | `BP006` | ○   | ●   | ●   | ●   | ●   |
| 4.9  | Is unfinished work **behind a flag with an owner and an expiry**, defaulting safe if the provider is down?                                                                  | L7  | `RD006` | —   | ●   | ●   | ●   | ●   |
| 4.10 | Is the diff **small enough to review** — one task, one reviewable change? _Review capacity is now the binding constraint on delivery; this is where it is spent or wasted._ | L17 | —       | ○   | ●   | ●   | ●   | ●   |
| 4.11 | If agent-authored: is the change **attributed**, and did a human review the **scope, the tests, the error paths and the added dependencies** specifically?                  | L17 | `AG001` | ●   | ●   | ●   | ●   | ●   |
| 4.12 | Were **any tests weakened, skipped or had assertions loosened** in this diff? _(A "yes" is the finding. `git diff -- tests/` is always a separate read.)_                   | L17 | —       | ●   | ●   | ●   | ●   | ●   |
| 4.13 | Does the **PR description match the diff**? _A confident summary of work not done is a known failure mode, designed to be believed._                                        | L17 | —       | ○   | ●   | ●   | ●   | ●   |

---

## Gate 5 — Releasable (phase 5, Verify)

_Entry condition: merged on a green trunk. R0 skips this gate._
_Owes the next phase: test evidence against the acceptance criteria, scan results, and a named acceptance decision._
_Entitled to refuse: "it works on my machine"; scans that ran but were not read._

| #    | Question                                                                                                                          | Inv | Check    | R0  | R1  | R2  | R3  | R4  |
| ---- | --------------------------------------------------------------------------------------------------------------------------------- | --- | -------- | --- | --- | --- | --- | --- |
| 5.1  | Does **test evidence map to the acceptance criteria**, at the right level?                                                        | L14 | —        | —   | ●   | ●   | ●   | ●   |
| 5.2  | Did the **secret scan, licence check, SBOM, provenance and signature all block** rather than warn?                                | L5  | `BP010`  | ●   | ●   | ●   | ●   | ●   |
| 5.3  | Is the **secret scan running on full history**, not only on the diff?                                                             | L11 | `SEC002` | ●   | ●   | ●   | ●   | ●   |
| 5.4  | Did **SCA run**, and do its findings have an owner and an SLA?                                                                    | L12 | `SEC004` | ○   | ●   | ●   | ●   | ●   |
| 5.5  | Do **IaC and image scanning gate on a defined critical rule set**?                                                                | L14 | `SEC008` | —   | ○   | ●   | ●   | ●   |
| 5.6  | Is there an **ASVS verification record for the declared level, dated this release cycle**?                                        | L13 | `SEC010` | —   | —   | ●   | ●   | ●   |
| 5.7  | Is there a **penetration test within the cadence for this class**, with findings tracked or accepted with an expiry?              | L14 | `SEC011` | —   | —   | ○   | ●   | ●   |
| 5.8  | Is **fuzzing running continuously** against every external-input parser?                                                          | L14 | `SEC013` | —   | —   | ○   | ●   | ●   |
| 5.9  | Were the scan results **read by a person**, or only produced? _A scanner whose findings nobody triages is worse than no scanner._ | L14 | —        | —   | ○   | ●   | ●   | ●   |
| 5.10 | Is **every cache key derived from a lockfile or source hash**, unwritable by an untrusted run?                                    | L4  | `BP011`  | ●   | ●   | ●   | ●   | ●   |
| 5.11 | Is the **reproducibility rung stated honestly**, with the rebuild-and-compare that earns it if claimed above rung 3?              | L4  | `BP009`  | ○   | ●   | ●   | ●   | ●   |
| 5.12 | Is there a **named acceptance decision** — a person, not a status field?                                                          | L1  | —        | —   | ●   | ●   | ●   | ●   |

---

## Gate 6 — Deployed (phase 6, Release)

_Entry condition: Releasable. The long form of this gate, with sign-off boxes and a waiver
block, is `assets/RELEASE-READINESS.checklist.md` — use it for anything R2 and above._
_Owes the next phase: a signed, SBOM-bearing artefact built by the pipeline with attested provenance, a change record, and a rollback executed at least once._
_Entitled to refuse: a hand-built artefact; an untested rollback plan._

| #    | Question                                                                                                                                                                                | Inv | Check           | R0  | R1  | R2  | R3  | R4  |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- | --------------- | --- | --- | --- | --- | --- |
| 6.1  | Is this **one artefact, built by the pipeline, promoted by digest** from a tested environment?                                                                                          | L3  | `RD001`         | ●   | ●   | ●   | ●   | ●   |
| 6.2  | Can production run an artefact **the pipeline did not build** — break-glass included? _(A "yes" is the finding. Answer this one last and most carefully.)_                              | L3  | `BP012`         | ●   | ●   | ●   | ●   | ●   |
| 6.3  | Are **SBOM, provenance and signature present and verified for that digest**, in the deployment path, failing closed?                                                                    | L5  | `RD002` `SC004` | ○   | ●   | ●   | ●   | ●   |
| 6.4  | Does the **version reflect compatibility impact**, with a declared deprecation window for anything breaking?                                                                            | L16 | `RD003`         | ○   | ●   | ●   | ●   | ●   |
| 6.5  | Are **release notes generated from the change record**, breaking changes first?                                                                                                         | L9  | `RD004`         | ○   | ●   | ●   | ●   | ●   |
| 6.6  | Is the **strategy chosen against the workload**, with the canary metric, threshold and bake window named in advance?                                                                    | L8  | `RD005`         | —   | ●   | ●   | ●   | ●   |
| 6.7  | Are **migrations expand-only for this deploy**, with the contract step separate and later?                                                                                              | L8  | `RD007`         | —   | —   | ●   | ●   | ●   |
| 6.8  | Are **backfills separate jobs** — batched, idempotent, resumable, emitting progress?                                                                                                    | L8  | `RD008`         | —   | —   | ●   | ●   | ●   |
| 6.9  | Are **irreversible steps identified**, each with a verified backup and a **timed** restore?                                                                                             | L8  | `RD009`         | —   | —   | ●   | ●   | ●   |
| 6.10 | Does the rollback plan state **trigger, decider, command, time-to-safe, and what cannot be undone**?                                                                                    | L8  | `RD010`         | ○   | ●   | ●   | ●   | ●   |
| 6.11 | Has the **rollback been executed at least once outside production** within the rehearsal period? _The one waived under time pressure, and the one whose absence you discover at 02:00._ | L8  | `RD011`         | —   | ●   | ●   | ●   | ●   |
| 6.12 | Does the pipeline **emit a change record** with before/after digests, the actor and the authorship class?                                                                               | L9  | `RD012`         | ●   | ●   | ●   | ●   | ●   |
| 6.13 | Do **SLO, alert, runbook and owner exist** for what is being deployed?                                                                                                                  | L12 | `RD013`         | —   | ●   | ●   | ●   | ●   |
| 6.14 | Are **support and end-of-life dates declared** before the first release?                                                                                                                | L16 | `RD014`         | —   | ○   | ●   | ●   | ●   |
| 6.15 | At R4: is there a **recorded change-authority decision**, dual approval and a production-like dry run?                                                                                  | L2  | —               | —   | —   | —   | —   | ●   |

---

## Gate 7 — Supported (phase 7, Operate)

_Entry condition: running in production. Run this as a production-readiness review **before**
first deploy, not after the first incident. It is short and evidence-based: each row is a link,
or a "no" with a date._
_Owes the next phase: a service with an owner, an SLO, an alert wired to a human, a runbook and a declared support period._
_Entitled to refuse: ownership by "the team that wrote it"; an SLO with no error budget._

| #    | Question                                                                                                                                                                | Inv | Check            | R0  | R1  | R2  | R3  | R4  |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- | ---------------- | --- | --- | --- | --- | --- |
| 7.1  | Are **all seven ownership artefacts** present and answerable **by a query**, not a wiki page?                                                                           | L12 | `OP001`          | —   | ●   | ●   | ●   | ●   |
| 7.2  | Is every **SLI measured close to the user**, on a rolling window, with exclusions written down?                                                                         | L14 | `OP002`          | —   | ●   | ●   | ●   | ●   |
| 7.3  | Was the **first SLO set from measurement** rather than aspiration?                                                                                                      | L14 | `OP003`          | —   | ●   | ●   | ●   | ●   |
| 7.4  | Is there a **written error-budget policy** saying what stops when the budget is gone?                                                                                   | L14 | `OP004`          | —   | ●   | ●   | ●   | ●   |
| 7.5  | **Has it ever actually stopped feature work** — or is it a dashboard with a paragraph?                                                                                  | L15 | `OP005`          | —   | —   | ●   | ●   | ●   |
| 7.6  | Is **every page actionable, with its runbook linked from the alert payload**?                                                                                           | L12 | `OP006`          | —   | ●   | ●   | ●   | ●   |
| 7.7  | Is **alert actionability reviewed on a cadence**, with sub-threshold rules repaired or deleted? _Not silenced — a muted alert is a control you still believe you have._ | L12 | `OP007`          | —   | ●   | ●   | ●   | ●   |
| 7.8  | Are **deploy and flag-change markers** on the primary dashboards? _The first question in every incident is "what changed?"._                                            | L9  | `OP008`          | —   | ●   | ●   | ●   | ●   |
| 7.9  | Do logs carry **correlation ids** and provably **no secrets or personal data**?                                                                                         | L11 | `OP009`          | ●   | ●   | ●   | ●   | ●   |
| 7.10 | Are **metric labels bounded sets**, with identifiers on traces instead?                                                                                                 | L14 | `OP010`          | —   | —   | ●   | ●   | ●   |
| 7.11 | Is the rotation **at least six people**, with a second tier that is used, real compensation and a written handover?                                                     | L12 | `OP011`          | —   | ●   | ●   | ●   | ●   |
| 7.12 | Do **security alerts exist with runbooks** for the minimum signal set?                                                                                                  | L12 | `SEC009`         | —   | ○   | ●   | ●   | ●   |
| 7.13 | Is **`security.txt` published and unexpired**, with a monitored intake and a live disclosure policy?                                                                    | L12 | `SEC012` `CM005` | —   | ○   | ●   | ●   | ●   |
| 7.14 | Is **compliance evidence emitted by the pipeline** rather than written for the audit?                                                                                   | L13 | `CM001`          | —   | ○   | ●   | ●   | ●   |
| 7.15 | Does every obligation name an **evidence artefact with a retention period**?                                                                                            | L13 | `CH009` `CM004`  | —   | ○   | ●   | ●   | ●   |

---

## Gate 8 — Learned (phase 8, Learn)

_Entry condition: the change is running, or the incident is closed._
_Owes the next phase: the measured outcome against the success criterion, and post-incident actions filed with owners and dates._
_Entitled to refuse: a post-mortem with no change attached._

| #    | Question                                                                                                                                                                                       | Inv | Check   | R0  | R1  | R2  | R3  | R4  |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- | ------- | --- | --- | --- | --- | --- |
| 8.1  | Were the **three incident roles named and separate** at Sev 1, and did the IC stay out of the debugging?                                                                                       | L15 | `OP012` | —   | —   | ●   | ●   | ●   |
| 8.2  | Does every post-incident review carry the **five fields** — timeline, contributing factors, what went well, **what was luck**, actions?                                                        | L15 | `OP013` | —   | ●   | ●   | ●   | ●   |
| 8.3  | Does **every action have an owner, a date and a tracking id in the same backlog as feature work**? _An action without an owner and a date is a wish._                                          | L15 | `OP013` | —   | ●   | ●   | ●   | ●   |
| 8.4  | **What share of incident actions is overdue**, and who is escalated to? _A team whose actions are 60% overdue is not learning, it is writing documents._                                       | L15 | `OP014` | —   | —   | ●   | ●   | ●   |
| 8.5  | Did the review **change a control**, not produce a note?                                                                                                                                       | L15 | —       | —   | ●   | ●   | ●   | ●   |
| 8.6  | Were **counterfactuals replaced with mechanisms**? _"If only they had checked the dashboard" describes a world that did not occur. Ask instead: what would have made checking it unnecessary?_ | L15 | —       | —   | ●   | ●   | ●   | ●   |
| 8.7  | Was the **capability measured against its success criterion**, and did the answer re-enter intake? _The stream almost always missing — and the one that kills features honestly._              | L15 | —       | —   | —   | ●   | ●   | ●   |
| 8.8  | Is **every throughput metric reported beside its instability pair**?                                                                                                                           | L14 | `MX001` | —   | ●   | ●   | ●   | ●   |
| 8.9  | Does **at least one measure come from a perception survey**? _No system of record contains "staging is broken twice a week so I batch my changes"._                                            | L14 | `MX005` | —   | ●   | ●   | ●   | ●   |
| 8.10 | Is **change failure rate cross-tabulated by risk class**? _If R1 fails as often as R3, the classification is decorative._                                                                      | L2  | `MX006` | —   | —   | ●   | ●   | ●   |
| 8.11 | Are **AI-authorship share, review time, failure rate and rework rate** all tracked by class?                                                                                                   | L17 | `MX007` | ●   | ●   | ●   | ●   | ●   |
| 8.12 | Are **any individual-level productivity metrics published**? _(A "yes" is the finding.)_                                                                                                       | L14 | `MX008` | ●   | ●   | ●   | ●   | ●   |
| 8.13 | Does **every live metric name the decision it is allowed to drive**?                                                                                                                           | L14 | `MX009` | —   | ●   | ●   | ●   | ●   |

---

## Gate 9 — Disposed (phase 9, Retire)

_Entry condition: the EOL date declared at launch has arrived, or the capability was measured and
is not worth keeping._
_Owes: deprecation notice served, consumers migrated, data disposed per its retention rule, EOL recorded._
_Entitled to refuse: a shutdown with no notice period and no disposal evidence._

| #   | Question                                                                                                                                                                                                                         | Inv | Check           | R0  | R1  | R2  | R3  | R4  |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- | --------------- | --- | --- | --- | --- | --- |
| 9.1 | Were **support and EOL dates declared at launch**, not when someone wanted the service gone?                                                                                                                                     | L16 | `OP015` `CH008` | —   | ○   | ●   | ●   | ●   |
| 9.2 | Was a **dated deprecation notice** delivered where consumers actually are — response headers, changelog, account contact — not only a blog post?                                                                                 | L16 | —               | —   | ○   | ●   | ●   | ●   |
| 9.3 | Was the **migration window long enough** for a consumer on a quarterly release train, with usage telemetry showing who had not moved?                                                                                            | L16 | —               | —   | ○   | ●   | ●   | ●   |
| 9.4 | Were the **named holdouts chased**? _The announcement is not a migration plan._                                                                                                                                                  | L16 | —               | —   | ○   | ●   | ●   | ●   |
| 9.5 | Was shutdown **staged** — stop new signups, brownout, read-only, off, artefacts archived? _The brownout is what surfaces the dependents monitoring never found._                                                                 | L16 | —               | —   | ○   | ●   | ●   | ●   |
| 9.6 | Was the data **classified and disposed per its retention rule**, knowing the law first? _For a billing system, "delete everything" can itself be a breach._                                                                      | L16 | `CM003`         | —   | ●   | ●   | ●   | ●   |
| 9.7 | Were **backups and analytics copies** enumerated? _That is where "deleted" data survives._                                                                                                                                       | L16 | —               | —   | ●   | ●   | ●   | ●   |
| 9.8 | Was **every credential revoked**, and DNS, certificates and dependencies cleaned up? _The most common unowned attack surface in any organisation is a service "turned off" three years ago that still holds a valid credential._ | L11 | —               | ●   | ●   | ●   | ●   | ●   |
| 9.9 | Is there a **disposal record** naming what was deleted, what was retained and under which obligation, when, by whom and verified how?                                                                                            | L16 | `OP016`         | —   | ○   | ●   | ●   | ●   |

---

## After the review

- [ ] Did this gate **send anything back**? Record it — the return rate is the only evidence the
      gate is real.
- [ ] Is every "no" either **fixed, or waived with a name and an expiry against it**? _That is
      what L2 means. A waiver with no name is a decision nobody made._
- [ ] Did the review cost **minutes at R1 and days at R4**, rather than the same at both? _If
      ceremony costs the same at every class, the dial is decorative._
- [ ] Is anything you found here a **repeat**? A repeat is a pipeline gap, not a review finding —
      move it into `scripts/audit_sdlc.py` or into the pipeline and stop asking humans.

### Waivers

_One row per "no" you are proceeding past. A waiver with no expiry is a policy change nobody voted on._

| Gate | Item                          | Waived by (name) | Reason                                            | Expires      | Compensating control                           |
| ---- | ----------------------------- | ---------------- | ------------------------------------------------- | ------------ | ---------------------------------------------- |
| _6_  | _6.11 rollback not rehearsed_ | _Priya Raman_    | _Hotfix for an active Sev 1; rehearsal scheduled_ | _2026-09-19_ | _Flag flip tested in staging; on-call briefed_ |
|      |                               |                  |                                                   |              |                                                |
