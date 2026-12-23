# Feature specification — Invoice export

| Field                    | Value                          |
| ------------------------ | ------------------------------ |
| **Spec ID**              | 001                            |
| **Capability**           | Invoice export                 |
| **Owner**                | Dana Okonkwo, Billing platform |
| **Status**               | approved                       |
| **Branch**               | 001-invoice-export             |
| **Created**              | 2026-01-08                     |
| **Last reviewed**        | 2026-02-02 by Ravi Menon       |
| **Constitution version** | 1.2.0                          |

---

## 1. Problem and why now

Finance analysts need the invoices of a closed accounting period in a form they can work with
outside the product. Today they ask the finance operations team, who assemble the figures by hand:
34 such requests arrived last month, each taking about two hours and each carrying the risk of a
transcription mistake.

The statutory audit begins in April. The auditors have asked for period figures they can reconcile
themselves, and the finance operations team cannot absorb the volume by hand within that window.

---

## 2. Scope

### 2.1 In scope

- Requesting the invoices of one closed accounting period.
- Obtaining the result as a file the requester can open in their own tooling.
- Seeing whether a request is still being prepared, ready, or failed.

### 2.2 Out of scope — explicit non-goals

| Non-goal                            | Why excluded                                                                                | Where it goes instead                            |
| ----------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Unattended recurring exports        | Nobody has asked for them, and they add a failure-notification surface nobody owns          | Revisit after ninety days of measured usage      |
| Exporting an open period            | Figures move until a period closes, so the result would be wrong the moment it was produced | Never; recorded as a permanent non-goal          |
| Filtering by customer or by product | A different question asked by a different role                                              | A separate capability with its own specification |
| Editing or correcting invoices      | Changes belong to the ledger, which owns the figures                                        | Owned by the ledger capability                   |

---

## 3. Actors and stakeholders

| Actor              | Type            | Goal                                                    | Notes                                |
| ------------------ | --------------- | ------------------------------------------------------- | ------------------------------------ |
| Finance analyst    | Human, primary  | Obtain a closed period's invoices without asking anyone | Works in spreadsheets; not technical |
| Finance operations | Human, indirect | Stop assembling figures by hand                         | Today's manual fallback              |
| External auditor   | Human, indirect | Reconcile period figures independently                  | Never uses the product directly      |
| Finance manager    | Human, approver | Know who obtained which period and when                 | Accountable for the ledger           |

---

## 4. User stories

### US-1 — Analyst obtains a closed period · Priority: P1

**As a** finance analyst, **I want** the invoices of a closed accounting period as a file, **so
that** I can reconcile them in my own tooling without asking anyone.

**Standalone slice.** The day this ships, an analyst can obtain a closed period's invoices alone;
the day before, they had to ask the finance operations team and wait about two hours.

#### Acceptance scenarios

| ID     | Given                                                          | When                                                              | Then                                                                           |
| ------ | -------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| AC-1.1 | a closed accounting period holding at least one issued invoice | the analyst requests an export of that period                     | the result holds every invoice issued within that period, and no other invoice |
| AC-1.2 | a closed accounting period holding no issued invoice           | the analyst requests an export of that period                     | the request is recorded as empty and no file is produced                       |
| AC-1.3 | an export produced by one analyst                              | a second analyst outside the finance role asks for that same file | the second analyst is refused and the refusal is recorded                      |
| AC-1.4 | an analyst without permission for a period                     | the analyst requests an export of that period                     | the request is refused before any figure is read                               |

### US-2 — Analyst follows a request in flight · Priority: P2

**As a** finance analyst, **I want** to know whether my request is still being prepared, **so
that** I stop guessing whether to ask again.

**Standalone slice.** The day this ships, an analyst can tell a slow request from a lost one
without contacting anyone.

#### Acceptance scenarios

| ID     | Given                                                | When                                  | Then                                                                  |
| ------ | ---------------------------------------------------- | ------------------------------------- | --------------------------------------------------------------------- |
| AC-2.1 | a period whose invoices carry more than one currency | the analyst obtains the produced file | every amount in the file is shown beside the currency it is stated in |
| AC-2.2 | a request that has been accepted but not finished    | the analyst asks about that request   | the analyst is told the request is still being prepared               |

---

## 5. Functional requirements

| ID     | Requirement (EARS)                                                                                                                                 | Priority | Source          | ACs    |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------- | ------ |
| FR-001 | When an analyst requests an export of a closed accounting period, the system shall produce a file holding every invoice issued within that period. | P1       | US-1            | AC-1.1 |
| FR-002 | If a requested period holds no issued invoice, then the system shall record the request as empty without producing a file.                         | P1       | US-1            | AC-1.2 |
| FR-003 | Where more than one currency is present, the system shall state the currency of every exported amount.                                             | P2       | US-2            | AC-2.1 |
| FR-004 | While a request is being prepared, the system shall tell the requester that preparation is still under way.                                        | P2       | US-2            | AC-2.2 |
| FR-005 | The system shall restrict each produced file to its requester and to members of the finance role.                                                  | P1       | Finance manager | AC-1.3 |
| FR-006 | If a requester holds no permission for the requested period, then the system shall refuse the request before reading any figure.                   | P1       | Finance manager | AC-1.4 |

---

## 6. Non-functional requirements

| ID      | Requirement (EARS)                                                                                                    | Metric                              | Method                                           | Target                          | Condition                                                 |
| ------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | ------------------------------------------------ | ------------------------------- | --------------------------------------------------------- |
| NFR-001 | When an export is requested, the system shall make the resulting file available within the stated time budget.        | Time from request to file available | Server-side timer, 95th percentile over 24 hours | 30 s                            | Period of at most 10 000 invoices, 20 concurrent requests |
| NFR-002 | The system shall retain each produced file for the stated retention window.                                           | Age of the oldest retained file     | Weekly storage lifecycle review                  | 7 days minimum, 90 days maximum | Every produced file                                       |
| NFR-003 | If preparation of a requested export fails, then the system shall record the failure together with its stated reason. | Share of failures carrying a reason | Daily count of recorded failures                 | 100 %                           | Every failed request                                      |

---

## 7. Key entities

| Entity            | Identity                                                  | Owns              | Lifecycle                                |
| ----------------- | --------------------------------------------------------- | ----------------- | ---------------------------------------- |
| Invoice           | The issuer together with the issuer's own invoice number  | Its line items    | drafted → issued → settled or voided     |
| Accounting period | The ledger together with the period's start and end dates | Nothing           | open → closed                            |
| Export request    | The requester, the period, and the moment of asking       | The produced file | requested → prepared → expired or failed |

---

## 8. Success criteria

| ID     | Statement                                                                             | Baseline                       | Target                              | Instrument          | Window                   |
| ------ | ------------------------------------------------------------------------------------- | ------------------------------ | ----------------------------------- | ------------------- | ------------------------ |
| SC-001 | Analysts obtain a closed period's invoices without asking the finance operations team | 34 requests per month          | at most 5 requests per month        | Support ticket tags | 60 days after launch     |
| SC-002 | Requests succeed on the first attempt                                                 | not measured, 0 requests today | at least 98 % first-attempt success | Usage event counter | Rolling 30 days          |
| SC-003 | Finance operations spend less time assembling figures by hand                         | 68 hours per month             | at most 8 hours per month           | Timesheet report    | Two consecutive quarters |

---

## 9. Edge cases

| Case                                                    | Expected behaviour                                                                | Pinned by |
| ------------------------------------------------------- | --------------------------------------------------------------------------------- | --------- |
| Period holds no issued invoice                          | Recorded as empty; no file produced                                               | FR-002    |
| An invoice is voided after a file is produced           | The produced file is unchanged and states its moment of production                | FR-001    |
| Two analysts request the same period at once            | Each receives a file of their own; neither waits on the other                     | FR-001    |
| Requester loses the finance role after producing a file | Access is refused on the next attempt                                             | FR-005    |
| Preparation fails midway                                | The request is recorded as failed with its reason; no partial file is offered     | NFR-003   |
| A period is reopened after a file was produced          | The produced file is unchanged; the reopening is out of scope for this capability | FR-001    |

---

## 10. Assumptions

| ID      | Assumption                                                        | Who is wrong if this is wrong | Confidence | How it would be falsified                         |
| ------- | ----------------------------------------------------------------- | ----------------------------- | ---------- | ------------------------------------------------- |
| ASM-001 | A closed accounting period is never reopened                      | Finance manager               | Medium     | One reopened period in the last 24 months         |
| ASM-002 | No period holds more than 10 000 issued invoices                  | Finance operations lead       | High       | One period above the figure in the last 36 months |
| ASM-003 | Analysts already hold a role that names the periods they may read | Identity owner                | High       | One analyst with no period-level role             |

---

## 11. Open questions and clarification register

| ID     | Question                                                   | Asked of        | Blocks         | Raised     | Answer and date                                                                                                 |
| ------ | ---------------------------------------------------------- | --------------- | -------------- | ---------- | --------------------------------------------------------------------------------------------------------------- |
| OQ-001 | Do voided invoices appear in an export of a closed period? | Finance manager | FR-001, AC-1.1 | 2026-01-14 | No. A voided invoice was never issued for the purpose of a period. Answered 2026-01-17.                         |
| OQ-002 | How long must a produced file remain available?            | Finance manager | NFR-002        | 2026-01-14 | Between 7 and 90 days; the audit needs a week, and retention beyond a quarter is unwanted. Answered 2026-01-20. |

---

## 12. Dependencies on other specs

| This spec | Relation | Other spec       | Nature of the dependency                             |
| --------- | -------- | ---------------- | ---------------------------------------------------- |
| 001       | requires | 037-period-close | A period must be closeable before it can be exported |

---

## 13. Review and acceptance checklist — Gate G1

**Content**

- [x] No technology, product or code identifier appears anywhere in this document
- [x] Every requirement states exactly one behaviour
- [x] A tester could write a pass or fail check from each requirement without asking a question
- [x] No unmeasurable adjective stands in for a number
- [x] Every requirement carries a stable identifier, and no identifier is reused
- [x] Every requirement binds with shall
- [x] Every functional requirement is covered by at least one acceptance scenario
- [x] Every acceptance scenario states a precondition, a trigger and an observable outcome

**Completeness**

- [x] No placeholder remains anywhere in this document
- [x] Every unknown was asked as a question of a named person and answered before approval
- [x] Section 2.2 names what a reader would otherwise assume is included
- [x] Key entities state identity, ownership and lifecycle, and no storage shape
- [x] Edge cases cover empty, one, concurrent, permission loss, partial failure and time boundary
- [x] Every assumption names who is wrong if it is wrong

**Measurability**

- [x] Every success criterion carries a number and a unit
- [x] Every success criterion would still make sense if the whole implementation were replaced
- [x] Every success criterion names a baseline and the instrument that produces the number
- [x] Every non-functional requirement states a metric, a method, a target and a condition

**Process**

- [x] Folder, number and branch agree, and this is the only specification for this capability
- [x] The metadata block names an owner, a status and dates
- [x] Reviewed by a second person and recorded in version control

| Role              | Name         | Date       | Verdict  |
| ----------------- | ------------ | ---------- | -------- |
| Author            | Dana Okonkwo | 2026-01-28 | written  |
| Reviewer          | Ravi Menon   | 2026-02-02 | approved |
| Accountable owner | Priya Shah   | 2026-02-02 | approved |
