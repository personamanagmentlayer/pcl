# Bug reproduction — `BUG-####` `<one-line title>`

> **What this is.** The **T13** artefact: _every bug gets a failing test that reproduces it before
> the fix._ This file records that test, the root cause, the fix — and, in section 8, the reason the
> existing suite let the bug through. Section 8 is the point of the whole document. The fix repairs
> one defect; section 8 is the only part that repairs the suite.
>
> **Order matters.** Sections 1–4 are written and the test is run **red** before any production line
> is touched. If you fixed it first and are writing this up afterwards, say so in section 4 — a
> retro-fitted test that has never been seen to fail is not yet known to reproduce anything.
>
> **Rules that govern this file.** T13 (failing test first), T3 (red for the intended reason), T4
> (smallest honest change), T7 (expected values from the specification), T14 (lowest level that can
> express it). See SKILL.md § DRIVE and `references/test-list.md`.
>
> **How to use it.** Copy to `docs/bugs/BUG-####.md` or paste into the PR. Fill top to bottom, in
> order. Delete every _italic_ guidance line.

| Field             | Value                                                                   |
| ----------------- | ----------------------------------------------------------------------- |
| **Bug id**        | `BUG-####`                                                              |
| **Reported**      | `YYYY-MM-DD` by `<reporter>`                                            |
| **Severity**      | `<as your tracker classifies it>`                                       |
| **Found in**      | `<version / commit>`                                                    |
| **Introduced in** | `<commit, if known — `git bisect` is cheap and this field is worth it>` |
| **Fixed in**      | `<commit / PR>`                                                         |
| **Author**        | `<name>`                                                                |

---

## 1. The report

### 1.1 As reported

_Quote the report verbatim, including the parts that are wrong or vague. What the reporter actually
said is evidence; your paraphrase is already an interpretation._

> _<pasted report>_

### 1.2 Restated

|                  |                                                                                                                                                                                                                                                               |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Observed**     | _<what the system does — one sentence, precise, no theory>_                                                                                                                                                                                                   |
| **Expected**     | _<what it should do, and **where that is specified**: `FR-###`, `AC-###.#`, a contract, a written rule. If nothing specifies it, this is not a bug yet — it is a question for the spec owner, and the answer goes in §1.4 before you write a test (**T7**).>_ |
| **Conditions**   | _<the inputs, state and configuration required. Be exact: versions, timezone, locale, data shape.>_                                                                                                                                                           |
| **Blast radius** | _<who and what else is affected — is this one endpoint or every caller of this helper?>_                                                                                                                                                                      |

### 1.3 Minimal reproduction

_Strip the report down to the smallest input that still misbehaves. Do this before choosing a level:
the minimisation usually tells you where the bug lives._

```
<the smallest sequence of inputs / calls that reproduces>
```

### 1.4 Specification check

_Did the specification say what should happen here? Tick one._

- [ ] **Specified, and the code disagrees with it** → ordinary bug, cite the id in §1.2.
- [ ] **Unspecified; the correct behaviour was decided by `<name>` on `<date>`** → record the
      decision here and raise a spec change. _<the decision>_
- [ ] **Specified ambiguously** → resolve first; do not encode a guess in a regression test.

---

## 2. Level

_The smallest level at which this bug can be expressed. Write the test **there**, not where it was
noticed (**T14**). A bug seen in the UI whose cause is a rounding rule gets a unit test on the
rounding rule._

| Level                        | Can it be expressed here? | Why / why not |
| ---------------------------- | ------------------------- | ------------- |
| **Unit**                     | `<yes/no>`                | _<...>_       |
| **Integration (in-process)** | `<yes/no>`                | _<...>_       |
| **Contract**                 | `<yes/no>`                | _<...>_       |
| **End-to-end**               | `<yes/no>`                | _<...>_       |

**Chosen level:** `<level>` — _<one sentence of justification>_

_If the only level that reproduces it is end-to-end, say what makes the lower levels blind. That
sentence is usually a design finding, and it belongs in section 8._

---

## 3. The failing test, written first

**File:** `<path>` · **Name:** `<the test name — a behaviour, not a method (**T6**)>`

```
<the test, as committed — the whole thing, not a sketch>
```

_Note what the expected value came from (**T7**): the specification, a hand calculation, an
independent oracle. Never from running the fixed code._

**Expected value source:** `<...>`

---

## 4. The real failure output

_Paste the **actual** output of running the test against the unfixed code. Not a description, not a
reconstruction — the bytes the runner printed. This is the evidence that the test reproduces the
bug rather than merely mentioning it._

```
<pasted runner output>
```

**Does it fail for the intended reason (T3)?** `<yes — the assertion on <x> failed as predicted>`

_If it failed with an import error, a fixture error or a typo, it was not yet red. Fix the test and
paste again._

- [ ] Committed **before** any production change. Commit: `<sha>`
- [ ] _(or)_ Written after the fix, then verified by reverting the fix and watching it fail.
      _<say so plainly here>_

---

## 5. Root cause

_The defect in the code, in one or two sentences. Not the symptom, and not "a missing null check" —
what was the wrong assumption, and where did it come from?_

**Cause:** _<...>_

**Location:** `<file:line>`

**Why it was plausible.** _<What made this code look correct when it was written? An implicit
invariant that used to hold, a library default that changed, a type that permitted a state the
domain does not. This sentence is what makes the class of bug findable elsewhere.>_

**Does the same mistake exist anywhere else?** _<Search for the pattern and say what you found —
including "searched `<pattern>`, no other occurrences".>_

---

## 6. The fix

_The smallest honest change that makes the failing test pass without breaking any other (**T4**).
If the smallest fix would be a patch over a design problem, do the small fix, keep the suite green,
and raise the design change separately — do not smuggle a redesign into a bug fix._

```diff
<the diff>
```

**Alternatives considered and rejected:** _<one line each, with the reason>_

**Suite after the fix:** `<n passed, 0 failed>` — _paste the real summary line._

---

## 7. The regression test as committed

|                            |                                                                                                                               |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| **Name**                   | `<final name — renamed after the fix if the fix clarified the behaviour>`                                                     |
| **File**                   | `<path>`                                                                                                                      |
| **Level**                  | `<from §2>`                                                                                                                   |
| **Added to the test list** | `<which list, which row — the scenario now belongs to the behaviour's list, not only to this bug>`                            |
| **Bug id in the test**     | _<the test references `BUG-####` in a comment or its name, so that a future reader deleting it knows what they are deleting>_ |

**Related scenarios discovered while fixing:** _<the boundary cases the minimisation in §1.3 turned
up. They go on the behaviour's test list (**T2**), not into this fix.>_

| Scenario | Kind     | Where it was parked    |
| -------- | -------- | ---------------------- |
| _<...>_  | boundary | _<test list / ticket>_ |

---

## 8. Why the suite did not catch this

> **The most valuable section in this document.** A fix removes one defect. This section removes a
> class of them. Fill it even when the answer is embarrassing — especially then.

### 8.1 Tests that should have caught it

_List the tests that touch this behaviour and passed anyway. For each, the honest reason. "There
was no test" is a valid row only if no test came near the behaviour; if a test did come near and
passed, the reason it passed is the finding._

| Test          | Why it passed anyway                                                                             |
| ------------- | ------------------------------------------------------------------------------------------------ |
| `<test name>` | _<e.g. it asserted `is not None`, so any value satisfied it (**T7**) `→ AS005`>_                 |
| `<test name>` | _<e.g. it mocked the collaborator that actually had the bug (**T8**) `→ DB002`>_                 |
| `<test name>` | _<e.g. its expected value was copied from the output when it was written (**T7**) `→ AS003`>_    |
| `<test name>` | _<e.g. it only exercised the happy path; the boundary was never listed>_                         |
| _(none)_      | _<e.g. this behaviour has no test at all — it predates the suite / it was added under deadline>_ |

### 8.2 The category

_Tick the one that fits. This is what makes patterns visible across bugs when someone reads twenty
of these files._

- [ ] **Missing scenario** — the case was never on a test list. _Which boundary prompt in
      `TEST-LIST.template.md` §3 would have surfaced it?_ `<...>`
- [ ] **Weak assertion** — a test covered the line but asserted nothing that could fail.
- [ ] **Over-mocking** — the faulty collaborator was doubled, so the defect was invisible.
- [ ] **Wrong level** — the bug lives in an interaction that no test level exercises.
- [ ] **Non-determinism** — a test did catch it, intermittently, and was retried or quarantined.
- [ ] **Expected value from the code** — the test encoded the bug as the expectation (**T7**).
- [ ] **Coverage illusion** — the line was covered; coverage said so; nothing asserted on it
      (**T11**).
- [ ] **Specification gap** — nobody had decided what should happen, so no test could exist.
- [ ] **Other:** `<...>`

### 8.3 What changes, beyond this fix

_Concrete and owned, or do not write it. "Be more careful" is not an action._

| Action                                                                             | Owner    | By when      | Done |
| ---------------------------------------------------------------------------------- | -------- | ------------ | ---- |
| _<strengthen `<test>`: replace the truthiness assertion with the specified value>_ | `<name>` | `YYYY-MM-DD` | [ ]  |
| _<add the boundary prompt row to the behaviour's test list>_                       | `<name>` | `YYYY-MM-DD` | [ ]  |
| _<replace the mock of `<X>` with the in-memory fake>_                              | `<name>` | `YYYY-MM-DD` | [ ]  |
| _<run mutation testing on `<module>`; triage survivors>_                           | `<name>` | `YYYY-MM-DD` | [ ]  |
| _<amend `TEST-STRATEGY.md` §<n> so this is policy, not a good intention>_          | `<name>` | `YYYY-MM-DD` | [ ]  |

_If the honest answer is "nothing changes — this was a one-off and the cost of preventing the class
exceeds the cost of the class", write that sentence and the reasoning. An explicit accepted risk is
worth more than an action item nobody will do._

---

## 9. Verification

- [ ] The regression test fails on the parent commit and passes on the fix commit.
- [ ] `git diff -- tests/` on the fix commit shows **only** the new test — no existing test was
      edited to accommodate the change (**T10**).
- [ ] The full suite is green, and its runtime is still inside budget (**T14**).
- [ ] `python scripts/audit_tests.py <test dir> --fail-on error` is clean.
- [ ] Section 8.3 actions are filed, not merely written here.
