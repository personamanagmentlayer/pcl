# Feature specification — <capability name>

> **What this is.** The single source of truth for _what_ this capability must do and _why_. It is
> written before any technical plan exists and it is reviewed like code (S12).
>
> **What this is not.** A design. No framework, library, database, endpoint, class or file name
> appears anywhere below (S2) — those belong in `plan.md`. If you find yourself writing "we will
> use X", stop: you are planning, not specifying.
>
> **Rules that govern this file.** S1 (one capability, one folder, one number, one branch),
> S2 (WHAT not HOW), S3 (singular, verifiable, stable IDs), S4 (unknowns are marked, never
> guessed), S5 (measurable, technology-agnostic success criteria). Gate **G1** passes when
> section 13 is fully ticked. See SKILL.md §5 (SPECIFY) and `references/requirements.md`.
>
> **How to use it.** Copy to `specs/NNN-kebab-slug/spec.md`. Fill top to bottom. Delete every
> _italic_ guidance line and every row marked `— example, delete —` as you go. Leave nothing
> unanswered: anything you do not know becomes `[NEEDS CLARIFICATION: <question>]` in section 11.
>
> Verify with `python scripts/audit_spec.py specs/NNN-kebab-slug`.

| Field                    | Value                                                             |
| ------------------------ | ----------------------------------------------------------------- |
| **Spec ID**              | `NNN` — matches the folder number and the branch number           |
| **Capability**           | `<short noun phrase, the same words humans use for it>`           |
| **Owner**                | `<person accountable for the content, not a team alias>`          |
| **Status**               | `draft` \| `in review` \| `approved` \| `shipped` \| `superseded` |
| **Branch**               | `NNN-kebab-slug`                                                  |
| **Created**              | `YYYY-MM-DD`                                                      |
| **Last reviewed**        | `YYYY-MM-DD` — and by whom                                        |
| **Constitution version** | `<semver of the constitution this spec was written against>`      |

---

## 1. Problem & why now

_Two to five sentences. What is broken or missing today, for whom, and what it costs them. Then:
why this must be solved now rather than next quarter — a deadline, a cost curve, a commitment,
a dependency. If you cannot answer "why now", the honest status of this spec is `draft`._

_No solution language. If the paragraph contains a verb like "build", "integrate" or "migrate",
you have skipped to the answer._

---

## 2. Scope

### 2.1 In scope

_Bullet list. Each line is a capability a user would recognise, not a task._

-
-

### 2.2 Out of scope — explicit non-goals

_The most valuable section in the document. Each line is something a reasonable reader would
otherwise assume is included. Say why it is excluded, and where it goes instead (another spec, a
later phase, never). Scope deltas discovered later are recorded in `tasks.md`, never silently
absorbed (S14)._

| Non-goal                                          | Why excluded                                                                               | Where it goes instead                         |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------ | --------------------------------------------- |
| _— example, delete —_ Scheduled recurring exports | No user has asked for unattended runs; adds a scheduler and a failure-notification surface | Deferred; revisit after 90 days of usage data |
|                                                   |                                                                                            |                                               |

---

## 3. Actors & stakeholders

_Who acts on the system, and who is affected by it without touching it. Name the role, not the
person. "System" and "scheduled job" are legitimate actors._

| Actor                                  | Type            | Goal                                           | Notes                                |
| -------------------------------------- | --------------- | ---------------------------------------------- | ------------------------------------ |
| _— example, delete —_ Finance analyst  | Human, primary  | Get a period's invoices into their own tooling | Works in spreadsheets; not technical |
| _— example, delete —_ External auditor | Human, indirect | Verify that exported figures match the ledger  | Never uses the product directly      |
|                                        |                 |                                                |                                      |

---

## 4. User stories

_One heading per story, `US-1`, `US-2`, … Ordered by priority, highest first. Each story must be a
**standalone slice**: shippable on its own, demonstrable on its own, valuable on its own. If a story
is only valuable once another ships, they are one story, or the dependency is wrong._

_Every acceptance scenario is Given/When/Then and gets an ID `AC-<story>.<n>` — these are the IDs
your functional requirements and tasks will cite (S7, S8)._

### US-1 — <story title> · Priority: P1

**As a** `<actor>`, **I want** `<capability>`, **so that** `<outcome>`.

**Standalone slice.** _One sentence: what a user can do the day this story ships and could not do
the day before, with no other story present._

**Acceptance scenarios**

| ID       | Given                                                                            | When                                           | Then                                                                   |
| -------- | -------------------------------------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------- |
| `AC-1.1` | _— example, delete —_ a closed accounting period containing at least one invoice | the analyst requests an export for that period | the export contains exactly the invoices of that period, and no others |
| `AC-1.2` |                                                                                  |                                                |                                                                        |

### US-2 — <story title> · Priority: P2

**As a** `<actor>`, **I want** `<capability>`, **so that** `<outcome>`.

**Standalone slice.** _…_

**Acceptance scenarios**

| ID       | Given | When | Then |
| -------- | ----- | ---- | ---- |
| `AC-2.1` |       |      |      |

### US-3 — <story title> · Priority: P3

_Repeat as needed. Three stories is a healthy first spec; more than seven usually means the
capability should be split into two specs (S1)._

---

## 5. Functional requirements

> **EARS cheat-line.** ubiquitous `The <system> shall <response>` · state-driven
> `While <precondition>, the <system> shall <response>` · event-driven
> `When <trigger>, the <system> shall <response>` · unwanted behaviour
> `If <trigger>, then the <system> shall <response>` · optional feature
> `Where <feature is included>, the <system> shall <response>`.

_Rules: one requirement per row. One `shall` per requirement (S3) — if you need "and", you need
two rows. No implementation nouns (S2). No vague adjectives: "fast", "robust", "user-friendly",
"seamless", "as appropriate" are all rejected at the gate (S3). Every row cites at least one
acceptance criterion (S8). Source is the story, the stakeholder or the regulation that demands it._

_Withdrawn requirements keep their ID forever and are marked `WITHDRAWN` in Priority — never
renumber, never reuse (S3)._

| ID       | Requirement (EARS)                                                                                                                                                                | Priority | Source | ACs      |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------ | -------- |
| `FR-001` | _— example, delete —_ When an analyst requests an export for a closed period, the system shall produce a file containing every invoice whose issue date falls within that period. | P1       | US-1   | `AC-1.1` |
| `FR-002` | _— example, delete —_ If a requested period contains no invoices, then the system shall report that the period is empty and produce no file.                                      | P1       | US-1   | `AC-1.2` |
| `FR-003` | _— example, delete —_ Where multi-currency reporting is included, the system shall state the currency of every exported amount.                                                   | P2       | US-2   | `AC-2.1` |
| `FR-004` |                                                                                                                                                                                   |          |        |          |

---

## 6. Non-functional requirements

_Same ID discipline, plus a number and a unit. An NFR without a metric, a measurement method, a
target and the condition it holds under is a wish, not a requirement (S3, S5). "Under normal load"
is not a condition; "at 50 concurrent requests" is._

| ID        | Requirement (EARS)                                                                                                 | Metric                              | Method                                       | Target              | Condition                                          |
| --------- | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------- | -------------------------------------------- | ------------------- | -------------------------------------------------- |
| `NFR-001` | _— example, delete —_ When an export is requested, the system shall make the file available within a bounded time. | Time from request to file available | Server-side timer, 95th percentile over 24 h | ≤ 30 s              | Period of ≤ 10 000 invoices, 20 concurrent exports |
| `NFR-002` | _— example, delete —_ The system shall retain an exported file for a defined period.                               | Retention window                    | Storage lifecycle audit, weekly              | ≥ 7 days, ≤ 90 days | All exports                                        |
| `NFR-003` |                                                                                                                    |                                     |                                              |                     |                                                    |

---

## 7. Key entities

_The nouns of the domain, as the business uses them. Identity means "what makes two of these the
same thing" in business terms — not a primary key. Owns means "what disappears when this
disappears". Lifecycle is the set of states and the legal transitions._

**_No schema. No types. No column names. No storage._** _Those belong in `plan.md` /
`data-model.md` (S2, S13)._

| Entity                        | Identity                                           | Owns                            | Lifecycle                             |
| ----------------------------- | -------------------------------------------------- | ------------------------------- | ------------------------------------- |
| _— example, delete —_ Invoice | Issuer plus the issuer's own invoice number        | Its line items                  | drafted → issued → settled \| voided  |
| _— example, delete —_ Export  | The requester, the period and the moment requested | Nothing; it references invoices | requested → ready → expired \| failed |
|                               |                                                    |                                 |                                       |

---

## 8. Success criteria

_How you will know, after shipping, that the problem in section 1 is smaller. Outcome measures,
not output measures: "the export exists" is output; "analysts stop asking finance for CSVs" is
outcome._

_Every row needs a number and a unit, a baseline you have actually measured (write `unknown —
measure before launch` if you have not, and make it a task), the instrument that will produce the
number, and the window over which it is judged. **No technology names** (S5)._

| ID       | Statement                                                                                     | Baseline                        | Target                       | Instrument          | Window               |
| -------- | --------------------------------------------------------------------------------------------- | ------------------------------- | ---------------------------- | ------------------- | -------------------- |
| `SC-001` | _— example, delete —_ Analysts obtain a period's invoices without contacting the finance team | 34 requests/month to finance    | ≤ 5 requests/month           | Support ticket tags | 60 days after launch |
| `SC-002` | _— example, delete —_ Exports complete without the analyst retrying                           | unknown — measure before launch | ≥ 98 % first-attempt success | Usage event counter | Rolling 30 days      |
| `SC-003` |                                                                                               |                                 |                              |                     |                      |

---

## 9. Edge cases

_The cases that decide whether this ships well. Empty, one, many, too many. Concurrency. Partial
failure. Permission boundaries. Time: leap seconds, period boundaries, retroactive changes.
Each row states the behaviour you want, and cites the FR that pins it down — or becomes a new FR._

| Case                                                                    | Expected behaviour                                                   | Pinned by                          |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------- | ---------------------------------- |
| _— example, delete —_ Period contains zero invoices                     | Reported as empty; no file produced                                  | `FR-002`                           |
| _— example, delete —_ An invoice is voided after the export is produced | The produced file is unchanged and states the moment it was produced | `FR-00?` — **add the requirement** |
|                                                                         |                                                                      |                                    |

---

## 10. Assumptions

_Things you are treating as true without having verified them. The last column is the point: name
who is wrong if the assumption is wrong, so that person can object now rather than in review._

| ID        | Assumption                                                                | Who is wrong if this is wrong | Confidence | How it would be falsified                 |
| --------- | ------------------------------------------------------------------------- | ----------------------------- | ---------- | ----------------------------------------- |
| `ASM-001` | _— example, delete —_ Accounting periods are never reopened after closing | Finance controller            | Medium     | One reopened period in the last 24 months |
| `ASM-002` |                                                                           |                               |            |                                           |

---

## 11. Open questions & clarification register

_Unknowns are marked, never guessed (S4). Anything unresolved here blocks **G2**: a `plan.md` must
not exist while an unresolved `[NEEDS CLARIFICATION]` remains (audit check `CL001`)._

_Inline form, used at the point of doubt anywhere in this document:_
`[NEEDS CLARIFICATION: <the exact question, addressed to a named human>]`

| ID       | Question                                                                         | Asked of           | Blocks             | Raised     | Answer & date |
| -------- | -------------------------------------------------------------------------------- | ------------------ | ------------------ | ---------- | ------------- |
| `OQ-001` | _— example, delete —_ Do voided invoices appear in an export of a closed period? | Finance controller | `FR-001`, `AC-1.1` | 2026-01-14 | —             |
| `OQ-002` |                                                                                  |                    |                    |            |               |

**Resolved questions are not deleted.** Move the answer into the last column and into the affected
requirement; the register is the audit trail for why the spec says what it says (S12).

---

## 12. Dependencies on other specs

_One capability, one spec (S1). When this one cannot ship without another, say so here rather than
absorbing the other capability into this document._

| This spec                   | Relation | Other spec         | Nature of the dependency                             |
| --------------------------- | -------- | ------------------ | ---------------------------------------------------- |
| _— example, delete —_ `042` | requires | `037-period-close` | A period must be closeable before it can be exported |
|                             |          |                    |                                                      |

---

## 13. Review & acceptance checklist — Gate G1

> Gate **G1** passes only when every box below is ticked by a reviewer who is not the author.
> An unticked box is a blocking finding, not a note. Items map to the invariants they enforce and,
> where the harness can decide them mechanically, to the audit check that does so.

**Content — what the spec says**

- [ ] No implementation detail anywhere: no framework, library, database, protocol, endpoint,
      class or file name (S2 → `RQ006`)
- [ ] Every requirement is _singular_ — one `shall`, one behaviour, no "and" joining two
      behaviours (S3 → `RQ004`)
- [ ] Every requirement is _verifiable_ — a competent tester could write a pass/fail test from the
      sentence alone, with no further questions (S3)
- [ ] No vague or unmeasurable wording: fast, quick, user-friendly, intuitive, seamless, robust,
      efficient, scalable, appropriate, as needed, if possible (S3 → `RQ005`)
- [ ] Every requirement has a stable ID, and no ID is duplicated or reused (S3 → `RQ001`, `RQ002`)
- [ ] Every requirement uses a binding modal — `shall` or `MUST`, never `should`/`will`/`may`
      (S3 → `RQ003`, `RQ008`)
- [ ] Every functional requirement is covered by at least one acceptance criterion (S8 → `AC001`)
- [ ] Every acceptance criterion is in Given/When/Then or EARS form (S8 → `AC002`)

**Completeness — what the spec does not leave out**

- [ ] No `TBD`, `TODO`, `???` or `FIXME` remains (S4 → `RQ009`)
- [ ] Every unknown is an explicit `[NEEDS CLARIFICATION: <question>]` with a real question and a
      named addressee (S4 → `CL002`)
- [ ] Scope is explicitly bounded: the non-goals in § 2.2 name what a reader would otherwise
      assume is included (S1)
- [ ] Key entities are listed with identity, ownership and lifecycle — and no schema (S2)
- [ ] Edge cases are considered: empty, one, many, concurrent, partial failure, permission
      boundary, time boundary
- [ ] Every assumption names who is wrong if it is wrong (S3)

**Measurability — how you will know it worked**

- [ ] Every success criterion carries a number and a unit (S5 → `AC003`)
- [ ] Every success criterion is technology-agnostic — it would still make sense if the whole
      implementation were replaced (S5 → `AC004`)
- [ ] Every success criterion names a baseline and the instrument that will produce the number
      (S5 → `AC005`)
- [ ] Every non-functional requirement states metric, method, target and condition (S3)

**Process**

- [ ] Folder, number and branch agree, and this is the only spec for this capability (S1 → `ST002`)
- [ ] Metadata block is complete: owner, status, dates, constitution version (S12 → `ST005`)
- [ ] Reviewed by a second person, and the review is recorded in version control (S12)

**Signed off**

| Role                      | Name | Date | Verdict |
| ------------------------- | ---- | ---- | ------- |
| Author                    |      |      |         |
| Reviewer (not the author) |      |      |         |
| Accountable owner         |      |      |         |
