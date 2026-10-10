# Problem brief — <problem, in the words the people with it would use>

> **What this is.** One page, written **before** anyone knows what to build, deciding whether
> anything should be. It is the input to `spec.md`, not a smaller version of it.
>
> **What this is not.** A spec, a design, or a business case for a decision already taken. No
> `FR-###`, no `NFR-###`, no `AC-###.#`, no entities, no edge cases — those are SPECIFY's output
> and this document must not pre-empt them. If § 1 names a solution, start again (§ 2.1 of
> `references/discovery.md`).
>
> **Gate GD** passes when § 7 records one of the five decisions and the checklist at the foot is
> ticked. GD blocks SPECIFY; it renumbers nothing.
>
> **How to use it.** Copy to `specs/_discovery/<slug>.problem-brief.md`. Fill top to bottom; it
> should take 30–90 minutes. On a **BUILD** decision, allocate the spec number (S1), create
> `specs/NNN-<slug>/`, and move this file in as `problem-brief.md`. On any other decision it
> stays here and § 7 is copied into the declined register. Delete every _italic_ line and every
> row marked `— example, delete —`.
>
> Read `references/discovery.md` alongside it; the § numbers below point into it.

| Field         | Value                                                                       |
| ------------- | --------------------------------------------------------------------------- |
| **Slug**      | `<kebab-slug>` — becomes `NNN-<slug>` if this is built                      |
| **Author**    | `<person, not a team alias>`                                                |
| **Raised by** | `<who asked, and on what date>`                                             |
| **Decider**   | `<who takes the § 7 decision — named, not a forum>`                         |
| **Date**      | `YYYY-MM-DD`                                                                |
| **Decision**  | `pending` \| `build` \| `buy` \| `change a process` \| `decline` \| `defer` |

---

## 1. The problem, with no solution in it

_Five fields, one paragraph: **who** · **what they do today** · **what that costs** · **how we know**
· **what changes if it stops**. No verb that builds anything — build, add, integrate, migrate,
automate, expose, sync. No solution noun — dashboard, API, export, portal. Cite `EV-###` from § 3._

_If deleting the solution noun leaves nothing behind, there was no problem, only an idea._

>

**Who can do this today?** _A role, a team, or "nobody"._

**What stops the requester from asking them?** _If the answer is a permission, a role, a config
value or a queue, the work is an access change and this brief ends here (`references/discovery.md`
§ 7)._

---

## 2. Why now

_The cost of waiting, and its **shape** — flat/standing · deadline (give the date) · decaying (say
when the option closes) · step (name the threshold and the current distance to it). The shape
decides the ordering more than the size does (§ 5.1)._

**What breaks if we do nothing?** _One of: nothing · a slow bleed at `<rate>` · a cliff on `<date>` ·
it is already broken (→ this is a defect, `references/workflow.md` § 6) · a competitor claim
(→ name the evidence class) · we cannot say yes to `<account>` (→ a commercial decision, label it)._

---

## 3. Evidence

_Every claim above cites a row here. Source, date, kind, and **what would falsify it** — a claim
nobody can imagine being wrong is a belief. Below three independent sources, delete the word "users"
and write the requester's name (§ 3.3)._

| ID       | Claim                                                                     | Source & date                         | Kind                      | Falsified by                     |
| -------- | ------------------------------------------------------------------------- | ------------------------------------- | ------------------------- | -------------------------------- |
| `EV-001` | _— example, delete —_ Close reconciliation takes 6h 10m median per period | Finance ops lead, time log 2026-07-02 | Self-reported measurement | An instrumented measure under 2h |
| `EV-002` |                                                                           |                                       |                           |                                  |

**Independent sources:** `<n>` — _accounts, not seats; three users at one customer is n=1._

---

## 4. Size — order of magnitude, not a point

_One line of arithmetic: population × frequency × unit cost × realistic capture. Each input carries
its `EV-###` or a visible `?`. Write a band ("tens, not hundreds, of analyst-hours a year"), never a
point estimate. If you cannot size it, say so — unsizeable is not small (§ 4.5)._

**Arithmetic:**

**Band:**

**The input that flips the decision if it is wrong by 10×:** _— go and measure this one (§ 4.3)._

**Carrying cost** _— what is paid forever, not once:_

| Carry                                                                           | Answer |
| ------------------------------------------------------------------------------- | ------ |
| Support / interrupt                                                             |        |
| On-call surface                                                                 |        |
| New deployable unit or datastore? _(Article V, `references/governance.md` § 3)_ |        |
| Contract published to an external consumer? _(S13 — one-way)_                   |        |

---

## 5. Reversibility and the outcome we would measure

**Reversibility:** `one-way` \| `two-way` — _why (§ 5.2). One-way + weak evidence = do not build,
at any expected value._

**Blast radius:** _money · data loss · privacy · a published contract · reputation · a support
ticket. This chooses the loop depth at handoff (`references/workflow.md` § 11)._

_The success criterion is allocated **here**, before any requirement exists — that is what stops it
being retrofitted to whatever gets built (`references/discovery.md` § 7). It carries into
`spec.md` § 8 with its ID unchanged; complete it to the six parts there
(`references/acceptance.md` § 6)._

| ID       | Outcome (no technology, S5)                                                 | Baseline                 | Target   | Instrument             | Window           |
| -------- | --------------------------------------------------------------------------- | ------------------------ | -------- | ---------------------- | ---------------- |
| `SC-001` | _— example, delete —_ Analysts close a period without requesting an extract | 6h 10m median (`EV-001`) | ≤ 30 min | Finance close time log | 2 release cycles |

_If the baseline is unknown, write `unknown — measure before launch` and make measuring it `T-001`._

---

## 6. Alternatives, non-goals, and what we are assuming

_At least two alternatives genuinely considered, each with the reason it was rejected. A choice with
no rejected alternative was a default, not a decision._

| Alternative response                                        | Rejected because                                  |
| ----------------------------------------------------------- | ------------------------------------------------- |
| _— example, delete —_ Fix the ledger export format upstream | Owned by a vendor; 9-month roadmap, no commitment |
|                                                             |                                                   |

| Non-goal                                             | Kind                 | Why excluded                                           |
| ---------------------------------------------------- | -------------------- | ------------------------------------------------------ |
| _— example, delete —_ A self-serve reporting product | alternative response | Different problem, different population; not evidenced |
| _— example, delete —_ Scheduled recurring runs       | boundary             | Nobody has asked for unattended runs                   |

_`boundary` rows cross into `spec.md` § 2.2; `alternative response` rows stay here and are cited._

**Constraints imposed from outside** _— a mandated format, a partner protocol, a regulation. These
are constraints, not choices (`references/requirements.md` § 7)._

| ID        | Assumption / open question                                             | Who is wrong if wrong · who must answer | Blocks           |
| --------- | ---------------------------------------------------------------------- | --------------------------------------- | ---------------- |
| `ASM-001` | _— example, delete —_ Periods are never reopened after closing         | Finance controller                      | —                |
| `OQ-001`  | _— example, delete —_ Does the ledger accept the analysts' own format? | Finance ops — needed by 2026-07-20      | `SC-001` capture |

_IDs allocated here carry into `spec.md` §§ 10–11 unchanged — IDs are stable forever (S3)._

---

## 7. Decision — gate GD

| Field                          | Value                                                                                                                                      |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **Decision**                   | `build` \| `buy` \| `change a process` \| `decline` \| `defer`                                                                             |
| **Taken by / date**            |                                                                                                                                            |
| **One sentence why**           |                                                                                                                                            |
| **Reversal / revisit trigger** | _Mandatory for `decline` and `defer`: an observable condition — "a third independent account", "close exceeds 8h" — never "next quarter"._ |
| **Capability name, if built**  | _A noun phrase the affected people already use; becomes the `spec.md` Capability field and the folder slug_                                |

**On `build`** — allocate `NNN`, create `specs/NNN-<slug>/`, move this file in as
`problem-brief.md`, and open `spec.md` from `assets/SPEC.template.md`. The field-by-field mapping
into it is `references/discovery.md` § 9.1; § 1, § 2 → `spec.md` § 1 · § 3 → §§ 3, 5 · § 5 → § 8
(`SC-001` verbatim) · § 6 → §§ 2.2, 10, 11. The size arithmetic and the evidence corpus stay
here (§ 9.2).

**On anything else** — copy this row into the declined register with its trigger. Declines are
never deleted.

---

## Checklist — GD

- [ ] § 1 contains no solution verb and no solution noun; deleting it leaves a problem behind
- [ ] "Who can do this today / what stops them asking" is answered
- [ ] Population named with a count, or the requester named instead (n < 3)
- [ ] Every claim carries an `EV-###` with source, date, kind and falsifier
- [ ] Today's cost is measured, or explicitly `unknown`
- [ ] Size is a band with the sensitive input named; carrying cost answered
- [ ] Cost-of-delay shape stated, with a date if it has one
- [ ] Reversibility classified; a one-way bet has strong evidence
- [ ] "What breaks if we do nothing" answered in one of the six shapes
- [ ] Two alternatives considered, each with why it was rejected
- [ ] `SC-001` has an outcome, an instrument and a window; baseline measured or `T-001`
- [ ] Decision recorded, dated, with a named decider; `decline`/`defer` carries a trigger
- [ ] No `FR`, `NFR`, `AC`, entity or edge case anywhere in this file

| Role    | Name | Date | Verdict |
| ------- | ---- | ---- | ------- |
| Author  |      |      |         |
| Decider |      |      |         |
