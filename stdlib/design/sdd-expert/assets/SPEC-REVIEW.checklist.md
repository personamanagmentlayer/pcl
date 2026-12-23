# Spec review checklist — gates G1 → G5

> **Who this is for.** The reviewer, not the author. Every item is a **binary question**: the
> answer is yes or no, never "mostly". A "no" is a finding that blocks the gate.
>
> **How to read an item.** `(S#)` is the invariant it enforces. `→ CODE` is the audit check that
> decides it mechanically — run `python scripts/audit_spec.py specs/NNN-slug --tests tests` first
> and let the harness answer those; spend your attention on the items with no check ID, because
> those are the ones only a human can answer.
>
> **Gates are sequential (S6).** Do not review G3 items on a spec that has not passed G1. A later
> gate reviewed early produces confident answers to the wrong questions.
>
> **The harness is a floor, not a ceiling.** Zero findings means nothing is mechanically wrong. It
> does not mean the spec is right, the scope is sane, or anyone wants the thing.

---

## Before you start

- [ ] Is there exactly one spec folder for this capability, numbered, with a matching branch? (S1 → `ST002`)
- [ ] Have you run the audit harness and read its output? `python scripts/audit_spec.py specs/NNN-slug`
- [ ] Are you _not_ the author of this spec? (S12)

---

## Gate G1 — The spec is complete

_Judged on `spec.md` alone. No plan may exist yet._

### Structure & provenance

- [ ] Does `spec.md` contain every required section? (S1 → `ST001`)
- [ ] Does the metadata block name an owner, a status and dates? (S12 → `ST005`)
- [ ] Does the spec record the constitution version it was written against? (S12)
- [ ] Is the status honest — is anything marked `approved` that still has open questions? (S12)

### WHAT, not HOW

- [ ] Is the spec free of every framework, library, database, protocol, endpoint, table, class and
      file name? (S2 → `RQ006`)
- [ ] Does the problem statement describe a problem rather than a solution? (S2)
- [ ] Do the key entities describe business identity and lifecycle rather than a schema? (S2)
- [ ] Could a completely different implementation satisfy this spec? If only one design could, the
      spec is over-specified. (S2)

### Requirements

- [ ] Does every requirement carry a stable ID? (S3 → `RQ001`)
- [ ] Is every requirement ID unique, and has none been reused after withdrawal? (S3 → `RQ002`)
- [ ] Does every requirement use a binding modal — `shall` or `MUST`? (S3 → `RQ003`, `RQ008`)
- [ ] Is every requirement singular — exactly one behaviour, no "and" joining two? (S3 → `RQ004`)
- [ ] Is every requirement free of vague wording — fast, robust, seamless, intuitive, appropriate,
      as needed? (S3 → `RQ005`)
- [ ] Is every requirement short enough to hold in one thought? (S3 → `RQ007`)
- [ ] Does every requirement follow one of the five EARS shapes? (S3 → `RQ010`, with `--ears`)
- [ ] Could a tester write a pass/fail test from each requirement **without asking a question**?
      _(This is the one that matters. No check ID can answer it.)_ (S3)

### Unknowns

- [ ] Is the spec free of `TBD`, `TODO`, `???` and `FIXME`? (S4 → `RQ009`)
- [ ] Is every unknown marked `[NEEDS CLARIFICATION: <question>]` rather than guessed? (S4)
- [ ] Does every clarification marker contain an actual question, addressed to someone who can
      answer it? (S4 → `CL002`)
- [ ] Are there few enough open questions that this spec is genuinely reviewable? (S4 → `CL003`)

### Acceptance & success

- [ ] Does every functional requirement have at least one acceptance criterion? (S8 → `AC001`)
- [ ] Is every acceptance criterion in Given/When/Then or EARS form? (S8 → `AC002`)
- [ ] Does every success criterion carry a number and a unit? (S5 → `AC003`)
- [ ] Is every success criterion free of technology names? (S5 → `AC004`)
- [ ] Does every success criterion name a baseline and the instrument that measures it?
      (S5 → `AC005`)
- [ ] Do the success criteria measure the _outcome_ in § 1, or merely the _output_? (S5)

### Scope

- [ ] Does § 2.2 name the things a reader would otherwise assume are included? (S1)
- [ ] Is this one capability, or two wearing a coat? (S1)
- [ ] Are edge cases considered — empty, one, many, concurrent, partial failure, permission
      boundary, time boundary?
- [ ] Does every assumption name who is wrong if it is wrong? (S3)

---

## Gate G2 — The plan conforms

_Only after G1 passed. `plan.md` exists; `spec.md` is approved._

- [ ] Does `spec.md` exist and is it approved? (S6 → `ST003`)
- [ ] Are all `[NEEDS CLARIFICATION]` resolved before this plan was written? (S6 → `CL001`)
- [ ] Does `plan.md` have a Constitution Check section? (S9 → `PL001`)
- [ ] Does every article have a verdict with evidence, not just a tick? (S9)
- [ ] Does every `violated` verdict have a Complexity Tracking entry? (S9 → `PL002`)
- [ ] Does every Complexity Tracking entry name an owner and an expiry date? (S9 → `PL003`)
- [ ] Has any Complexity Tracking entry already expired? (S9)
- [ ] Does the justification name a _simpler alternative actually considered_, and why it fails?
      (S9)
- [ ] Does every requirement ID cited in the plan exist in the spec? (S7 → `PL004`)
- [ ] Does the plan introduce capability the spec does not ask for? (S14)
- [ ] Do contracts exist in `contracts/`, and does each name a real consumer? (S13 → `ST006`)
- [ ] Were contracts generated from this plan rather than reverse-engineered? (S13)
- [ ] Does `data-model.md` exist, given the spec lists key entities? (S13 → `PL005`)
- [ ] Are authn/authz, error model, observability, migration and rollback all answered?
- [ ] Is the object-level authorisation check stated explicitly? (Article 9)
- [ ] Does the testing strategy name a level for every acceptance criterion, and say what is real
      at that level? (S8, Article 7)

---

## Gate G3 — Tasks are complete and traced

- [ ] Does `plan.md` exist? (S6 → `ST004`)
- [ ] Is every requirement referenced by at least one task? (S7 → `TR001`)
- [ ] Does every task reference at least one requirement? (S7 → `TR002`)
- [ ] Does every referenced requirement ID actually exist? (S7 → `TR003`)
- [ ] Is every task ID unique? (S7 → `TR004`)
- [ ] Is any withdrawn requirement still referenced by a live task? (S3 → `TR006`)
- [ ] Does every task name how it will be verified? (S8 → `TK001`)
- [ ] Does every task name the files it touches? (→ `TK003`)
- [ ] Is the list organised into waves with an ordering? (→ `TK004`)
- [ ] Do any two `[P]` tasks in the same wave touch the same file? (S7 → `TK002`)
- [ ] Do the test tasks precede the implementation tasks they cover? (Article 3)
- [ ] Would each task's Verify column convince a sceptic, or only its author? (S8)

---

## Gate G4 — Implementation verified

- [ ] Does every acceptance criterion have an automated test? (S8 → `AC001`)
- [ ] Is every requirement referenced by at least one test? (S8 → `TR005`, with `--tests`)
- [ ] Does each test exercise the real boundary its criterion concerns? (Article 7)
- [ ] Was each test observed to fail before its implementation existed? (Article 3)
- [ ] Are non-functional targets **measured**, with the numbers recorded — not asserted?
      (S5, Article 4)
- [ ] Is the constitution check in `plan.md` § 2 still accurate after implementation? (S9)
- [ ] Has the rollback procedure been executed somewhere real? (Article 8)
- [ ] Has the backfill been run twice with identical results? (Article 8)
- [ ] Does an authorisation test prove another tenant's record is refused? (Article 9)
- [ ] Were spec artefacts committed alongside the code they describe? (S12)

---

## Gate G5 — Converged, no drift

- [ ] Do the code and the spec still agree? Where they do not, has the disagreement been decided in
      writing — _which one is the defect_? (S10)
- [ ] Was every change to behaviour made in the spec **before** the code? (S11)
- [ ] Is every scope delta discovered during execution in the delta log with a decision?
      (S14)
- [ ] Were accepted deltas written back into `spec.md` and given IDs? (S11, S14)
- [ ] Is the traceability file regenerated and consistent with `tasks.md`? (S7)
- [ ] Is the spec status updated to `shipped` — or to `superseded` with a pointer to what
      replaced it? (S12)
- [ ] Do any Complexity Tracking entries remain past their expiry? (S9 → `PL003`)
- [ ] Would a new engineer, reading only the spec, correctly predict what the system does? (S10)

---

## Reject the spec if — hard stops

_These are not findings to be weighed against delivery pressure. Any one of them means the review
ends and the spec goes back._

1. **It specifies HOW.** A framework, database, endpoint or class name appears in `spec.md`.
   The spec is a design in disguise, and reviewing it will validate a design nobody reviewed.
   (S2 → `RQ006`)
2. **An unknown was guessed.** Anywhere a decision was made because nobody wanted to ask. Guesses
   are indistinguishable from requirements once merged. (S4)
3. **A requirement is not verifiable.** Anything a tester cannot turn into pass/fail without
   asking a follow-up question. (S3 → `RQ005`)
4. **Success criteria have no numbers**, or measure output rather than outcome. Nobody will ever
   be able to say whether this worked. (S5 → `AC003`)
5. **Scope is unbounded.** No non-goals, or non-goals that exclude nothing a reader would have
   assumed. (S1)
6. **A plan exists and the spec has open clarifications.** The gates ran out of order and the plan
   answers questions the spec never asked. (S6 → `CL001`)
7. **A requirement has no acceptance criterion**, or an acceptance criterion has no test. The
   requirement will ship untested and nobody will notice. (S8 → `AC001`)
8. **Two capabilities in one spec.** Split it before reviewing it; a merged spec hides the
   dependency between them. (S1)
9. **A constitution violation with no owner or no expiry.** An unowned exception is a permanent
   one. (S9 → `PL003`)
10. **Scope was absorbed silently.** Code exists for behaviour the spec does not describe, and no
    delta was logged. The spec has stopped being true. (S14, S11)

---

## Reviewer's sign-off

| Field             | Value                                                   |
| ----------------- | ------------------------------------------------------- |
| Spec              | `specs/NNN-kebab-slug`                                  |
| Gate reviewed     | G1 / G2 / G3 / G4 / G5                                  |
| Harness run       | `audit_spec.py` version, and the error/warn/info counts |
| Reviewer          |                                                         |
| Date              |                                                         |
| Verdict           | `pass` \| `pass with findings` \| `blocked`             |
| Blocking findings |                                                         |
