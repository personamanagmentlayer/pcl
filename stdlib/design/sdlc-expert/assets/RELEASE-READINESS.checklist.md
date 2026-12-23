# Release readiness — <service> <version> → <environment>

> **What this is.** The long form of gate 6, _Deployed_. `references/release-deploy.md` §10 is the
> short table; this is the form you actually sign. One per release at R2 and above; R0–R1 use the
> short table in `assets/PHASE-GATE.checklist.md`.
>
> **How to use it.** Run `python scripts/audit_sdlc.py . --risk <class>` first and paste the run
> id below. The harness decides `RD001`–`RD014` mechanically wherever it can; where a row is
> marked _(claim)_ the harness read the charter, not the repository, so a human must confirm the
> claim is still true. Tick nothing you have not seen.
>
> **Sign-off is a name, not a role.** "The team approved" is not an approval. A person who can be
> asked, afterwards, why they signed.
>
> **`RD011` is the row that gets waived under time pressure and the one whose absence you discover
> at 02:00.** If you waive it, record the waiver with a name against it. That is what L2 means.

**How to fill this in.** Replace every `<placeholder>`. Delete the _italic_ guidance lines.
Keep the waiver block even when empty — an empty waiver block and a missing one say different things.

---

## Release header

| Field                        | Value                                                 |
| ---------------------------- | ----------------------------------------------------- |
| Service                      | `<invoice-service>`                                   |
| Version                      | `<4.7.0>`                                             |
| **Artefact digest**          | `<sha256:…>` _the identity. A tag is not an identity_ |
| Source commit range          | `<abc1234..def5678>`                                  |
| Risk class                   | `<R2>` _the maximum of any system touched_            |
| Target environment           | `<production>`                                        |
| Promoted from                | `<staging, by digest, with no build step>`            |
| Strategy                     | `<canary>`                                            |
| Release manager              | `<name>`                                              |
| Date                         | `<2026-09-12>`                                        |
| Harness run                  | `<CI run id / audit_sdlc.py output link>`             |
| Findings at `--fail-on warn` | `<0 error · 0 warn>`                                  |

---

## 1. The artefact (`RD001`, `RD002`)

- [ ] **`RD001`** One artefact, **built by the pipeline**, promoted **by digest** from an
      environment it was tested in. _(L3, L10)_
      _The test: could you promote the digest now in staging to production with no build step?
      If not, you have build-per-environment with extra YAML._
- [ ] **`RD001`** No environment-specific build exists anywhere in the pipeline.
- [ ] **`RD002`** An **SBOM** for this digest exists, generated **at build**, attached to the
      digest as an attestation — not a CI job artefact that expires in 90 days. _(L5)_
- [ ] **`RD002`** A **provenance attestation** for this digest exists and is published. _(L4)_
- [ ] **`RD002`** The artefact is **signed**. _(L5)_
- [ ] **`RD002`** Verification runs **in the deployment path** and **fails closed**, asserting all
      four of: subject digest · signer identity · `builder.id` · `externalParameters`.
      _Skip the last and anyone who can open a pull request can produce provenance that passes
      the other three._ _(L3, L4)_
- [ ] The declared **SLSA build level is the one the platform actually provides**, not the one
      anybody wants. _(claim → `SC010`)_

**Digest verified by**: `<name>` · **Date**: `<date>`

---

## 2. Version and notes (`RD003`, `RD004`)

- [ ] **`RD003`** The version reflects **compatibility impact**, not the roadmap. _(L16)_
      _A release numbered to match a marketing narrative tells consumers nothing, and the first
      time a "minor" breaks them they stop believing the number entirely._
- [ ] **`RD003`** Every breaking change to a published interface carries a **deprecation window
      already declared and communicated**, and is classed at least R3. _(L16)_
- [ ] **`RD004`** Release notes are **generated from the change record**, with breaking changes
      hoisted to the top and a human-written summary above the generated list. _(L9)_
- [ ] The pre-release **channel is stated** (`alpha` may vanish · `beta` API frozen · `rc`
      shippable unless a defect is found · `stable`), and promotion is **by digest, never by
      rebuild**.

**Breaking changes in this release**: `<none | list with the window declared for each>`

---

## 3. Strategy and flags (`RD005`, `RD006`)

- [ ] **`RD005`** The strategy was chosen against the workload — stateful? double capacity cost?
      traffic volume? required speed of reversal? — not by habit. _(L8)_
- [ ] **`RD005`** For a canary or progressive rollout, the **metric, threshold and bake window are
      written down here, before the rollout**. _(L8)_

| Canary field                                                    | Value                                                   |
| --------------------------------------------------------------- | ------------------------------------------------------- |
| Metric                                                          | `<invoice_issue_errors_total error ratio, per version>` |
| Threshold                                                       | `<> 1% aborts>`                                         |
| Bake window                                                     | `<20 minutes>`                                          |
| Does the metric **move** within that window at current traffic? | `<yes — 140 rps at peak>`                               |

_A canary at 5% of 200 requests/hour is 10 requests — statistically nothing. Without a metric
that moves, a canary is a slow rolling deploy with extra steps._

- [ ] **`RD006`** Every new flag has an **owner**, an **expiry** (release and experiment flags),
      and a **default that is safe if the provider is down**. _(L1)_
- [ ] Flags are evaluated on a **stable bucket key** and once per unit of work, so a decision
      cannot flip mid-session.
- [ ] Any flag controlling a **destructive path** has been classed **R3** and carries its own
      named approver and rollback trigger. _The flag flip has the blast radius, so it gets the
      ceremony._

| Flag                   | Kind      | Owner         | Expiry       | Default if provider is down |
| ---------------------- | --------- | ------------- | ------------ | --------------------------- |
| _`invoice_export_csv`_ | _release_ | _Priya Raman_ | _2026-11-30_ | _off_                       |
|                        |           |               |              |                             |

---

## 4. Data and migrations (`RD007`, `RD008`, `RD009`)

- [ ] **`RD007`** Migrations in this deploy are **expand-only**; the contract step is a separate,
      later deploy. _(L8)_
- [ ] **`RD007`** Old and new instances can run **simultaneously** against this schema (N+1
      compatibility).
- [ ] Reconciliation proving the backfill is complete has **run to completion and is recorded**.
      _The commonest expand/contract failure is switching reads over a backfill that silently
      skipped rows._
- [ ] **`RD008`** Backfills are **separate jobs**: batched by primary-key range (not `OFFSET`),
      rate-limited against replication lag, **idempotent**, **resumable from a persisted cursor**,
      and emitting progress an operator can read without writing a query. _(L8)_
- [ ] A short **`lock_timeout`** sits in front of every migration, so a blocked one fails fast
      instead of queueing every query behind it.
- [ ] **`RD009`** Every **irreversible** step is identified, with a **verified backup taken
      immediately before**, a **restore rehearsed on a copy with a measured duration**, and a
      **named person who decides to invoke it**. _(L8)_

| Irreversible step              | Destroys                  | Backup verified                 | Restore measured                     | Decider       |
| ------------------------------ | ------------------------- | ------------------------------- | ------------------------------------ | ------------- |
| _Drop `invoices.amount_cents`_ | _the original USD amount_ | _2026-09-11, checksum recorded_ | _41 min on a production-shaped copy_ | _Priya Raman_ |
|                                |                           |                                 |                                      |               |

---

## 5. Rollback (`RD010`, `RD011`) — **L8**

> Every deployment has a tested rollback, or it is not a deployment. A plan missing any one of
> these five fields is prose.

| Field                          | This release                                                                |
| ------------------------------ | --------------------------------------------------------------------------- |
| **Trigger**                    | `<error ratio > 2% over 5 min, or p99 > 3 s, or any failed reconciliation>` |
| **Who decides**                | `<the on-call engineer, alone, without escalation>`                         |
| **The command**                | `<kubectl rollout undo deploy/invoice-service --to-revision=N>`             |
| **Expected time to safe**      | `<90 s flag flip · 4 min rollout>`                                          |
| **What cannot be rolled back** | `<rows written into total_minor; emails sent; webhooks delivered>`          |

_That last row is the one people skip and the one that matters. Writing it is how you discover,
in advance, that the change is actually forward-fix-only._

- [ ] **`RD010`** All five fields above are filled in with specifics, not intentions.
- [ ] Is this change **forward-fix-only**? `<no>` _It is, when it destroyed information, when the
      new version wrote data the old cannot read, when an external party already consumed the
      output, or when the old artefact no longer passes a security gate. Everything else is
      rollbackable — say which, here, before deploying._

### Rollback rehearsal record (`RD011`)

| Field                                | Value                                                                         |
| ------------------------------------ | ----------------------------------------------------------------------------- |
| **Rehearsed on**                     | `<2026-08-28>`                                                                |
| **Environment**                      | `<staging>` _(never production — that is an incident with a rehearsal label)_ |
| **Executed by**                      | `<name>`                                                                      |
| **Measured time to safe**            | `<3 min 52 s>`                                                                |
| **What went wrong in the rehearsal** | `<revision history had been pruned to 3; raised to 10>`                       |
| **Rehearsal period**                 | `<every 90 days>` · **Next due** `<2026-11-26>`                               |

- [ ] **`RD011`** The rollback has been **executed at least once outside production** within the
      rehearsal period, by a person, on this artefact's deployment path.

_An untested rollback path is a hypothesis. Production rollbacks fail because of a step nobody had
run: a missing image, an unwritten revision history, a migration that had already contracted, a
flag that defaulted the wrong way._

---

## 6. Record and ownership (`RD012`, `RD013`, `RD014`)

- [ ] **`RD012`** The **change record is emitted by the pipeline**, not typed by a human, and
      carries digest before and after, the commit range, the environment, the risk class, the
      **actor and whether authorship was human, agent-assisted or agent-authored**, the approver
      identities, both timestamps, the strategy and final weight, the verification result, the
      rollback outcome if invoked, and any linked incident. _(L9, L17)_
      _A record someone fills in afterwards records what they remember, which is precisely the
      discrepancy an auditor looks for. Shape: `assets/CHANGE-RECORD.template.md`._
- [ ] **`RD012`** The record is registered with the platform's deployment API, so the
      environment's current state is **queryable rather than remembered**.
- [ ] **`RD013`** **SLO, alert, runbook and owner** all exist for what is being deployed, and the
      on-call for the next 24 hours knows this is going out. _(L12)_
- [ ] **`RD014`** **Support and end-of-life dates** are declared and carried in the release
      metadata. _(L16)_

| Field           | Value                                |
| --------------- | ------------------------------------ |
| Supported until | `<2031-04-01>`                       |
| End of life     | `<2031-10-01>`                       |
| Declared on     | `<2026-04-01, before first release>` |

---

## 7. Compliance and evidence

- [ ] Evidence for this release is a **by-product of the pipeline**, retrievable by a query, not
      assembled for anyone. _(L13)_
- [ ] If an obligation applies, its **evidence artefact exists for this digest** and has a
      retention period that outlives the artefact.
- [ ] If CRA reporting is in scope, the **reporting runbook is current and has been exercised**.

---

## 8. Sign-off

> Scale by risk class: R1 one name · R2 code owner + service owner · R3 + architect + security
> owner · R4 + a named change authority accountable for the risk, not the schedule, with one
> reviewer independent of delivery.

| Role                    | Name     | Date     | Signed on the evidence, or on the assurance? |
| ----------------------- | -------- | -------- | -------------------------------------------- |
| Release manager         | `<name>` | `<date>` | `<evidence>`                                 |
| Service owner           | `<name>` | `<date>` | `<evidence>`                                 |
| Code owner              | `<name>` | `<date>` | `<evidence>`                                 |
| Security owner _(R3+)_  | `<name>` | `<date>` | `<evidence>`                                 |
| Architect _(R3+)_       | `<name>` | `<date>` | `<evidence>`                                 |
| Change authority _(R4)_ | `<name>` | `<date>` | `<evidence>`                                 |

_The last column exists because "I signed because someone told me it was fine" is a real and
common answer, and it is worth knowing which signatures are of that kind._

---

## 9. Waivers

> One row per unticked box you are proceeding past. **A waiver with no name is a decision nobody
> made; a waiver with no expiry is a policy change nobody voted on.**

| Item                                         | Waived by (name) | Reason                                                           | Compensating control                                                               | Expires      | Follow-up ticket |
| -------------------------------------------- | ---------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------ | ---------------- |
| _`RD011` rollback not rehearsed this period_ | _Priya Raman_    | _Hotfix for an active Sev 1; rehearsal scheduled for 2026-09-19_ | _Flag flip tested in staging 2026-09-10; on-call briefed; canary at 5% for 30 min_ | _2026-09-19_ | _BILL-2418_      |
|                                              |                  |                                                                  |                                                                                    |              |                  |

**Waivers open against this service right now**: `<count>` ·
**Oldest waiver**: `<date>` _(a waiver older than a quarter is not a waiver, it is the policy)_

---

## 10. After the release

- [ ] Did the canary analysis **abort anything**, ever? _A gate that has never aborted is not a gate._
- [ ] Was the rollback **invoked**? If so, record the outcome on the change record and open the
      post-incident review — an invoked rollback is a change failure, and it belongs in the
      instability half of the metric pair.
- [ ] Is the **flag removal** scheduled for every release flag in section 3?
- [ ] Is this release's **change record** visible in the same place the metrics are derived from?
