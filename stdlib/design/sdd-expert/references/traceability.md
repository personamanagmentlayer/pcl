# Traceability

_Read when wiring requirements to tasks, tests and code — or when proving that a capability is actually covered._

## 1. Why this exists

An agent that "finished" is reporting on its own work. Its confidence is uncorrelated with coverage: it will mark `T-021` done, write a passing test for a behaviour nobody asked for, and never notice that `FR-013` was silently dropped between the plan and the implementation. Review does not catch this reliably — a reviewer reads the diff, and the diff contains only what was written, never what was omitted.

Traceability is the only mechanical defence. It converts "is this capability covered?" from a judgement call into a set query:

```
requirements − (requirements cited by ≥1 task)          = uncovered requirements
requirements − (requirements cited by ≥1 passing test)  = unverified requirements
tasks        − (tasks citing ≥1 requirement)            = orphan tasks
tests        − (tests citing ≥1 requirement)            = orphan tests
```

Four set differences. All four must be empty at G4 (S7, S8). A script computes them; nobody has to be vigilant. That is the entire value proposition — and its entire limit (§9).

## 2. The ID scheme

| ID         | Lives in                | Names                                                     | Cardinality                                  |
| ---------- | ----------------------- | --------------------------------------------------------- | -------------------------------------------- |
| `US-#`     | `spec.md`               | A user story / job to be done                             | 1–9 per spec; more means the spec is too big |
| `FR-###`   | `spec.md`               | A functional requirement — one behaviour (S3)             | typically 8–40 per spec                      |
| `NFR-###`  | `spec.md`               | A quality requirement with a number attached              | typically 3–12                               |
| `AC-###.#` | `spec.md`               | An acceptance criterion of `FR-###` / `NFR-###`           | 1–5 per requirement                          |
| `SC-###`   | `spec.md`               | A technology-agnostic success criterion (S5)              | 2–6 per spec                                 |
| `ASM-###`  | `spec.md`               | A recorded assumption                                     | as needed                                    |
| `OQ-###`   | `spec.md`               | An open question; pairs with `[NEEDS CLARIFICATION]` (S4) | must be 0 at G1                              |
| `RISK-###` | `plan.md`               | A risk with an owner and a mitigation                     | as needed                                    |
| `ADR-###`  | `plan.md` / `docs/adr/` | An architecture decision                                  | as needed                                    |
| `T-###`    | `tasks.md`              | A unit of executable work (S7)                            | 10–60 per spec                               |

`AC-###.#` deliberately embeds its parent: `AC-011.2` is the second criterion of `FR-011`. A grep for `011` finds the requirement and all its criteria, its tasks' citations, and its tests. No other ID type embeds a parent — `T-###` cites requirements, it does not encode them, because one task routinely serves several.

### ID stability rules

1. **IDs are allocated once and never reused.** `FR-014` means one thing for the life of the repository.
2. **IDs are never renumbered.** Gaps are correct. A spec whose requirements run `FR-001…FR-009, FR-012, FR-018` is a spec with history, not a broken one.
3. **IDs are allocated by taking `max + 1` within the spec**, never by inserting. Ordering in the document is editorial; ordering in the ID space is chronological.
4. **A deleted requirement is tombstoned, not removed:**

```markdown
### FR-014 [WITHDRAWN — superseded by FR-021, 2026-08-14]

The system shall email the export file to the requesting user.
Reason: security review rejected mail as an invoice-delivery channel (RISK-003).
```

Tombstones keep old commits, old task lists and old test names readable. They also make the withdrawal auditable: a requirement that vanishes without a tombstone is indistinguishable from one that was never implemented. Withdrawal is a scope delta and is recorded as one (S14).

5. **Renaming is an amendment, not an edit.** If the meaning of a requirement changes materially, withdraw it and allocate a new ID. Sharpening wording without changing meaning keeps the ID.

## 3. The five links

```
US-1  →  FR-011  →  AC-011.2  →  T-021  →  test_export_rejects_inverted_period  →  commit a3f91c2
 why      what      observable    work       verification                            evidence
```

Every link is two-way and every break has a specific meaning:

| Broken link            | Reads as                      | Actually means                                         | Fix                                                                 |
| ---------------------- | ----------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------- |
| `FR` with no `US`      | A requirement nobody wants    | Gold-plating, or a missing user story                  | Delete the FR, or write the US                                      |
| `US` with no `FR`      | A story nobody will build     | Spec incomplete (S3) — blocks G1                       | Decompose the story                                                 |
| `FR` with no `AC`      | An unverifiable requirement   | Requirement is vague or is a goal, not a requirement   | Rewrite until observable, or promote to `SC-###`                    |
| `AC` with no `T`       | Work that was never planned   | Decomposition missed it — blocks G3 (S7)               | Add the task                                                        |
| `T` with no `FR`       | Work nobody asked for         | Ghost requirement, or a legitimately structural task   | Cite a requirement, or mark `T-0xx [INFRA]` and justify in one line |
| `AC` with no test      | Unverified claim              | Blocks G4 (S8)                                         | Write the failing test first                                        |
| Test with no `AC`/`FR` | Untraced verification         | Fine for unit-level helpers, fatal at acceptance level | Tag it, or accept it as a unit test outside the matrix              |
| `T` with no commit     | Task marked done by assertion | Agent optimism — see `references/agent-loop.md` §9     | Re-open the task                                                    |

The chain is directional in meaning but the audit walks it in both directions. Forward walks answer "did we build it?". Backward walks answer "why did we build this?" — the question that finds ghost requirements.

## 4. Where the links physically live

| Link            | Encoding                            | Example                                                     |
| --------------- | ----------------------------------- | ----------------------------------------------------------- |
| `FR` → `US`     | Field in the requirement block      | `Story: US-1`                                               |
| `AC` → `FR`     | The ID itself                       | `AC-011.2`                                                  |
| `T` → `FR`/`AC` | Bracketed list on the task line     | `- [ ] T-021 [P] Validate period bounds — FR-011, AC-011.2` |
| test → `AC`     | Test name, tag, marker or docstring | see §5                                                      |
| commit → `T`    | Commit subject prefix               | `T-021: reject inverted billing periods`                    |
| branch → spec   | Branch name                         | `042-invoice-export` (S1)                                   |

The commit link is the cheapest and the most often skipped. Enforce it with `commit-msg` (see `references/toolchain.md` §6) — a one-line regex buys you `git log --grep 'T-021'` forever.

## 5. Three machine-readable encodings

| Encoding                | Use when                                                                | Cost                                                     | Rots when                                     |
| ----------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------- | --------------------------------------------- |
| `traceability.md` table | Default. Humans review the matrix in the PR; the audit script parses it | Hand-maintained, or generated by `scripts/audit_spec.py` | Someone edits tests without editing the table |
| `traceability.csv`      | >40 requirements, or several specs rolled into one report               | Ugly in review, trivial to query                         | Same as above, but diffs are cleaner          |
| In-code annotations     | Long-lived code, many tests, multiple repos                             | Zero drift — the link lives where the test lives         | Never; this is the point                      |

**Pick in-code annotations plus a generated table.** Annotations are the source of truth; `traceability.md` is a build artefact regenerated by the audit script and committed so reviewers can read it (S12). A hand-written table with no annotations behind it becomes traceability theatre within two sprints.

### Python (pytest)

```toml
# pyproject.toml
[tool.pytest.ini_options]
markers = ["covers(*ids): requirement or acceptance-criterion IDs this test verifies"]
```

```python
@pytest.mark.covers("FR-011", "AC-011.2")
def test_export_rejects_inverted_period(client, finance_admin):
    """Period end before period start is rejected with 422."""
```

Harvest with a conftest hook that writes `{nodeid: [ids]}` to JSON, or simply `rg -o 'covers\("[^)]*' tests/`.

### TypeScript (vitest / jest)

```ts
describe('FR-011 invoice period export', () => {
  it('AC-011.2 rejects a period whose end precedes its start', async () => {
    await expect(
      exportInvoices({ from: '2026-03-31', to: '2026-03-01' })
    ).rejects.toThrow(InvalidPeriodError);
  });
});
```

Test names are the annotation. Cheap, greppable, survives refactors, shows up in CI output. Prefer it over a custom `covers()` helper unless you already emit structured results.

### Java (JUnit 5)

```java
@Test
@Tag("covers:FR-011")
@Tag("covers:AC-011.2")
void rejectsPeriodWhoseEndPrecedesStart() { ... }
```

`@Tag` is filterable (`-Dgroups="covers:FR-011"`), so you can run exactly the tests that verify one requirement — useful when a reviewer challenges a single AC.

### Go

```go
// covers: FR-011, AC-011.2
func TestExportRejectsInvertedPeriod(t *testing.T) { ... }
```

Go has no test metadata, so the comment is the contract. Enforce its shape with a `go vet`-style check or the CI grep in §8.

## 6. The coverage matrix and its four metrics

`traceability.md` holds one row per requirement:

| Req | Story | ACs | Tasks | Tests | Status |
| --- | ----- | --- | ----- | ----- | ------ |

Everything else is derived. The four metrics that matter:

| Metric                           | Formula                                              | Target                                             | Gate      |
| -------------------------------- | ---------------------------------------------------- | -------------------------------------------------- | --------- |
| **Requirement coverage by task** | cited FRs+NFRs ÷ total FRs+NFRs                      | 100%                                               | G3        |
| **AC coverage by test**          | ACs with ≥1 passing annotated test ÷ total ACs       | 100%                                               | G4        |
| **Orphan tasks**                 | tasks citing no requirement ÷ total tasks            | 0 (`[INFRA]`-tagged tasks excluded, ≤15% of tasks) | G3        |
| **Orphan tests**                 | changed test files citing no ID ÷ changed test files | 0 for new files; advisory for legacy               | pre-merge |

Below target, do this — in this order, because each remedy is a different admission:

- **Requirement coverage < 100%.** Either the decomposition missed work (add tasks) or the requirement is out of scope for this spec (withdraw it with a tombstone and record the scope delta, S14). Never close the gap by deleting the requirement quietly.
- **AC coverage < 100%.** The implementation is not verified. Do not ship. Either write the test (S8) or demote the AC to a documented manual check with an owner and a date — and count that as spec debt (`references/governance.md` §8).
- **Orphan tasks > 0.** Each orphan is a candidate ghost requirement. Ask "who asked for this?" If the answer is "the plan", the answer is wrong — the plan derives from the spec, not the other way round (S2, S11). Legitimate infrastructure tasks (CI wiring, fixture setup) get `[INFRA]` and a one-line justification.
- **Orphan tests > 0.** Usually harmless (unit tests of helpers) but occasionally the signature of forward drift (§7): a test proving behaviour that exists only in the code.

Report all four in the PR. A capability at 100/100/0/0 is claimable; anything else is a negotiation, and negotiations belong in writing.

## 7. Drift (S10)

When code and spec disagree, exactly one of them is a defect. Deciding which — **in writing** — is the whole discipline. Two directions:

**Forward drift: code is ahead of the spec.** Behaviour exists that no requirement describes.

- _Detection:_ orphan tests; endpoints present in the router but absent from `contracts/`; source files changed in a PR that no task touches; feature flags with no requirement; `git log` commits with no `T-###`.
- _Common causes:_ a helpful agent "while I was in there"; an incident fix landed directly; a contract widened in the handler (S13).
- _Cost:_ invisible behaviour nobody owns, nobody documents and nobody deletes.

**Backward drift: spec is ahead of the code.** Requirements describe behaviour that is absent, partial, or different.

- _Detection:_ ACs with no passing test; tasks open past the ship date; `traceability.md` rows stuck at `PLANNED`; contract tests skipped with `xfail`/`t.Skip`.
- _Common causes:_ scope cut under deadline, absorbed silently (S14); a clarification resolved in chat and never written back.
- _Cost:_ the spec stops being trustworthy, which is the only failure mode from which SDD does not recover.

### The converge procedure

Run it at G5, and any time the audit reports drift:

1. **Freeze the delta.** Snapshot the audit report (`audit.json`) on the merge-base. Do not fix anything yet.
2. **Classify every divergence, in writing, as `SPEC-DEFECT` or `CODE-DEFECT`.** One line each. Unclassified divergences are the ones that survive.
3. **`SPEC-DEFECT` →** amend `spec.md`: add, withdraw or reword the requirement; allocate new IDs; tombstone what is gone; bump the spec version. Then re-derive plan and tasks for anything that changed (S11).
4. **`CODE-DEFECT` →** append tasks to `tasks.md` citing the existing requirement IDs. Do not edit the spec. (`/speckit.converge` does exactly this shape of append if you use Spec Kit.)
5. **Record the scope delta** — what moved, why, who accepted it, when (S14).
6. **Re-run the audit.** G5 passes when the four metrics are back at target and the delta log is non-empty and signed.

Step 2 is the one people skip. Skipping it means the spec is retro-fitted to the code by default, which inverts S11 and ends in _Frozen spec_ (`references/anti-patterns.md`).

## 8. CI enforcement

Two checks. The first is the audit; the second is a cheap grep that catches the most common single failure.

```yaml
# .github/workflows/spec-audit.yml
name: spec-audit
on:
  pull_request:
    paths: ["specs/**", ".specify/**", "src/**", "tests/**"]

jobs:
  audit:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7          # latest major verified September 2026
        with: { fetch-depth: 0 }
      - uses: actions/setup-python@v7      # latest major verified September 2026
        with: { python-version-file: ".python-version" }

      - name: Audit spec artefacts
        run: |
          python scripts/audit_spec.py specs/ \
            --format json --out audit.json --fail-on error

      - uses: actions/upload-artifact@v7   # latest major verified September 2026
        if: always()
        with: { name: spec-audit-report, path: audit.json }

      - name: Every changed test file cites a requirement
        if: always()
        env: { BASE: ${{ github.base_ref }} }
        run: |
          fail=0
          for f in $(git diff --name-only --diff-filter=AM "origin/$BASE...HEAD" -- tests/); do
            [ -f "$f" ] || continue
            grep -Eq '\b(FR|NFR|AC)-[0-9]{3}' "$f" \
              || { echo "::error file=$f::test file references no requirement ID"; fail=1; }
          done
          exit $fail
```

Notes that matter:

- `--fail-on error` is the switch that turns advice into a gate. Adopt with `--fail-on none`, move to `warning` after a sprint, then `error` (`references/governance.md` §9).
- `fetch-depth: 0` is required for the merge-base diff; without it the second step silently checks nothing.
- `--diff-filter=AM` excludes deletions, so removing a test file does not fail the job. Deleting tests is governed by review rules, not by this check (`references/agent-loop.md` §5).
- Keep the job under 60 seconds. A slow trace gate gets bypassed within a month.

## 9. What traceability does not prove

Traceability proves a **link exists**. It never proves the link is any good.

| Traceability proves    | Traceability cannot prove                                 |
| ---------------------- | --------------------------------------------------------- |
| `AC-011.2` has a test  | The test exercises the behaviour rather than a mock of it |
| The test passes        | It failed before the implementation (S8)                  |
| `T-021` cites `FR-011` | `T-021` implements `FR-011`                               |
| The matrix is 100%     | The requirements were the right requirements              |

A test named `test_export_rejects_inverted_period` that asserts `assert True` satisfies every check in this file. Test _quality_ — red-before-green, behaviour over implementation, meaningful assertions, mutation resistance — is the domain of `tdd-expert`; read it alongside this file, and treat a 100% matrix with weak tests as more dangerous than an honest 80%, because it retires the suspicion that would have caught it.

## 10. Worked matrix — `specs/042-invoice-export`

```markdown
# Traceability — 042 Invoice Export

Generated by scripts/audit_spec.py. Do not hand-edit.

| Req                                                             | Story | ACs                          | Tasks               | Tests                                                                                                                                                           | Status    |
| --------------------------------------------------------------- | ----- | ---------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| FR-001 Accept an export request for a closed billing period     | US-1  | AC-001.1, AC-001.2           | T-002, T-003, T-012 | test_closed_period_request_is_accepted; test_period_without_invoices_produces_empty_manifest                                                                    | VERIFIED  |
| FR-003 Reject an export request for a period that is not closed | US-1  | AC-003.1                     | T-003, T-004, T-012 | test_open_period_request_is_rejected                                                                                                                            | VERIFIED  |
| FR-004 Reject a further export while one is in progress         | US-1  | AC-004.1                     | T-008, T-014        | test_second_export_for_period_is_rejected                                                                                                                       | VERIFIED  |
| FR-005 Record a manifest for every export                       | US-1  | AC-005.1, AC-005.2           | T-002, T-005, T-010 | test_manifest_lists_every_exported_invoice; test_manifest_entry_is_unique_per_invoice                                                                           | VERIFIED  |
| FR-008 Resume a retry from the last committed batch             | US-2  | AC-008.1, AC-008.2, AC-008.3 | T-006, T-011        | test_retry_resumes_from_last_committed_batch; test_retry_after_zero_progress_exports_whole_period; test_failed_retry_leaves_partial_manifest_without_duplicates | VERIFIED  |
| FR-010 [WITHDRAWN — superseded by NFR-007, 2026-08-14]          | —     | —                            | —                   | —                                                                                                                                                               | WITHDRAWN |
| NFR-006 50,000 invoices export in ≤10 min at p95                | US-1  | AC-006.1                     | T-001, T-007, T-015 | test_export_50k_within_budget (perf)                                                                                                                            | PLANNED   |

Orphan tasks: none — T-001 [INFRA] export harness and load fixture cites NFR-006 (setup).
Orphan tests: none.
Coverage: requirements by task 100% (6/6 active) · ACs by test 90% (9/10) · orphan tasks 0 · orphan tests 0.
G4: BLOCKED — AC-006.1 has no passing test.
```

Read the last two lines the way a build status is read. `G4: BLOCKED` with one named gap is a healthy artefact; a matrix with no `BLOCKED` line ever is an artefact nobody is running.

Related: `references/requirements.md` (writing IDs worth tracing), `references/tasks.md` (citation format in task lines), `references/acceptance.md` (what makes an AC testable), `references/agent-loop.md` (making agents preserve the links), `references/toolchain.md` (wiring the audit into CI).
