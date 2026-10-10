# Anti-Patterns

_Read when a spec-driven process is producing worse results than no process at all._

Every failure below is a mechanism, not a lapse of discipline — each is produced by an incentive the process itself created, and scolding people fixes none of them. Each entry names the invariant or gate that catches it. Examples use `specs/042-invoice-export`.

---

### Spec theatre

**Symptom** — Every capability has a complete `spec.md`; nobody can tell you what `FR-013` says. Specs are written after the plan, in one sitting, never reopened.
**Mechanism** — The spec became a deliverable of the process rather than an input to the work. Once "has a spec" is measured, writing the document is the cheapest way to comply.
**Cost** — Full writing cost, zero benefit, plus the credibility loss that makes the next real spec harder to fund.
**Repair** — Stop writing specs for one sprint; whatever nobody misses, stop specifying permanently (`references/governance.md` §11).
**Prevention** — Gates reviewed by named humans against a timebox, with reviews that sometimes fail (G1, `references/governance.md` §5). A gate that never blocked anything measures nothing.

### The HOW leak

**Symptom** — `spec.md` says "the export writes to S3 via a Celery worker in batches of 1000 rows".
**Mechanism** — The author is an engineer who already knows the solution. HOW is faster to write and feels more concrete than WHAT.
**Cost** — Design frozen before the plan is reviewed; alternatives never evaluated at G2; the spec needs amending whenever the implementation changes, so it goes stale.
**Repair** — For each HOW sentence ask "what observable property does this deliver?" Keep the property in `spec.md` (`NFR-006`), move the mechanism to `plan.md`.
**Prevention** — S2. A G1 reviewer greps for technology nouns — vendors, frameworks, tables, queues. Any hit is a finding.

### Clarification laundering

**Symptom** — A spec went to the agent with three `[NEEDS CLARIFICATION]` markers and came back with none. Nobody was asked.
**Mechanism** — Agents produce complete, confident output. An unresolved marker reads as an incomplete document, so the model completes it — plausibly, and wrongly in the way that surfaces only at integration.
**Cost** — A guess now carries the authority of a written requirement, and gets defended in review as though a human chose it.
**Repair** — `git log -p spec.md`, find the commit where the markers disappeared, re-open every one.
**Prevention** — S4 plus a mechanism: a `PreToolUse` hook denying writes to `spec.md` (`references/agent-loop.md` §5) and `audit_spec.py --fail-on error` while any marker remains. Prompting alone does not hold.

### The 200-requirement spec

**Symptom** — `spec.md` is 40 pages, `FR-001` to `FR-214`, six months, four teams.
**Mechanism** — "One capability" was read as "one product area", and the dependencies looked too entangled to split.
**Cost** — Unreviewable, so unreviewed: G1 never really passes, the matrix becomes a spreadsheet nobody opens, the spec is stale before approval.
**Repair** — Split by user story or contract boundary into capabilities of 8–40 requirements, declaring dependencies as `DEP: specs/031-…`.
**Prevention** — S1, with the G1 timebox as the sizing signal (`references/governance.md` §5). Unreadable in 30 minutes means it is not one capability.

### Frozen spec

**Symptom** — Accurate at G1. The code has moved four times since; nobody has touched `spec.md` in three months.
**Mechanism** — Amending the spec costs a review; changing the code does not. The cheapest path wins unless something blocks it.
**Cost** — The spec turns actively harmful: the next agent implements from it and reintroduces behaviour that was deliberately removed.
**Repair** — Converge (`references/traceability.md` §7): classify each divergence `SPEC-DEFECT` or `CODE-DEFECT` in writing, then fix the right artefact.
**Prevention** — S10 and S11 with a blocking drift check in CI. An unenforced "keep the spec updated" rule is a wish.

### Plan-as-spec

**Symptom** — `plan.md` was written first; `spec.md` came afterwards and reads like a description of the architecture.
**Mechanism** — Engineers think in solutions. Plan-first is the path of least resistance, and requirements reverse-engineered from a plan are guaranteed satisfiable.
**Cost** — The requirements can no longer falsify the design, because they came from it. Alternatives were eliminated before anyone looked; G2 becomes self-approval.
**Repair** — Discard the requirements and re-derive them from the user stories with someone who did not write the plan. What appears in the new set and not the old is what the plan dropped.
**Prevention** — S2, S6. G1 closes before PLAN opens, and the G2 reviewer is not the plan's author.

### Untestable success criteria

**Symptom** — `SC-002: the export experience is fast and reliable`.
**Mechanism** — Measurable criteria commit someone to a number, and numbers get missed. Vagueness is politically safer.
**Cost** — Nobody can say at G5 whether the capability succeeded, so it succeeded by default.
**Repair** — For each SC write the query that produces the number; if you cannot, it is not a criterion. `SC-002: 95% of exports complete without manual intervention, counted from the Failed→Completed transitions, over two release cycles.`
**Prevention** — S5. G1 rejects any SC without a unit, a threshold and a measurement window.

### The AC mirror

**Symptom** — `FR-011: the system shall export invoices for a billing period.` / `AC-011.1: invoices for a billing period are exported.`
**Mechanism** — Acceptance criteria were a required field, so the requirement was rephrased to fill it.
**Cost** — The AC adds no information and yields a test asserting the happy path exists. Boundaries and failure cases stay unspecified, unbuilt, undetected.
**Repair** — Replace each mirror with EARS scenarios covering a boundary, an error and a state condition: `AC-011.2: when the period end precedes its start, the system shall reject with 422 and create no audit entry.`
**Prevention** — S3, S8. G1 heuristic: an AC with no specific value, boundary or error behaviour is a mirror. See `references/acceptance.md`.

### Traceability theatre

**Symptom** — `traceability.md` shows 100% coverage. Half the cited tests do not exist, three requirement IDs appear in no task, and the matrix was last hand-edited in July.
**Mechanism** — The matrix is maintained separately from what it describes, so it drifts whenever anyone is busy. Editing a table beats fixing coverage.
**Cost** — Worse than no matrix: it retires the suspicion that prompts a real check.
**Repair** — Delete it. Move the links into the code as annotations and generate the table (`references/traceability.md` §5).
**Prevention** — S7, S8. The matrix is a build artefact, never hand-edited; CI regenerates it and fails on a diff.

### Waterfall cosplay

**Symptom** — G1 takes three weeks, nothing may be prototyped before the spec is signed, and discovering at G4 that a requirement was wrong is treated as a process failure.
**Mechanism** — Gates were adopted as approval checkpoints inside an existing governance culture rather than as information checkpoints.
**Cost** — Learning that arrives after G1 has nowhere to go, so it is suppressed. People stop reporting problems and route around it.
**Repair** — Timebox every gate (`references/governance.md` §5). Make amendment cheap, and say out loud that a spec amended twice during implementation is a healthy spec.
**Prevention** — S6 makes gates sequential, not irreversible; S11 gives change a route. A process with no amendments in a quarter is not disciplined, it is ignored.

### The contract that grew in the handler

**Symptom** — The OpenAPI file declares four fields, the endpoint returns seven, and a consumer depends on the three undeclared ones.
**Mechanism** — A field was convenient during implementation. Adding it took one line; regenerating the contract took a plan revision and a review.
**Cost** — The contract stops being the source of truth. Consumers couple to undeclared behaviour and the next legitimate change breaks them.
**Repair** — Diff the live response against the contract. Every extra field is removed, or becomes a requirement with a regenerated, re-versioned contract.
**Prevention** — S13. `PreToolUse` deny on `contracts/**`, CODEOWNERS on the path, and contract tests asserting the response matches the schema exactly, no additional properties.

### Parallel collision

**Symptom** — Two `[P]` agents finish; the second merge conflicts in `export/writer.py`. Someone resolves it by hand and both tasks are marked done.
**Mechanism** — `[P]` was assigned by intuition ("these feel independent") rather than by checking that the `Files in scope` sets are disjoint.
**Cost** — The hand-merged result matches neither task definition: the diff is untraceable and neither agent's tests cover what shipped.
**Repair** — Abort, keep the first task, reset the second, fix `tasks.md`, re-run (`references/agent-loop.md` §6).
**Prevention** — S7. File-disjointness is the only parallelism predicate, and a script can check it at G3.

### Task inflation

**Symptom** — `tasks.md` has 214 tasks. `T-087: add import statement`. Nobody reviews the list.
**Mechanism** — Decomposition was delegated with no size guidance, and finer decomposition looks more thorough.
**Cost** — The list stops being a review artefact. G3 is skipped as unreadable, so missing coverage goes unnoticed — exactly what G3 exists to catch.
**Repair** — Collapse to one commit and one reviewable diff per task: 10–60 per spec.
**Prevention** — S7 plus a size rule: one task, one commit, one verification command, one `Done when` (`references/tasks.md`).

### Constitution creep

**Symptom** — `constitution.md` runs to 31 articles and 40 pages: naming conventions, preferred libraries, comment style.
**Mechanism** — The constitution is the one document everyone reads, so every rule migrates into it. Nothing is removed, because removal requires an argument.
**Cost** — Nobody reads it, so it enforces nothing — while still eating the context the spec needed in every agent session (`references/agent-loop.md` §5).
**Repair** — Per article: would violating this block a merge? If no, move it to the handbook or a linter. Expect to delete two-thirds.
**Prevention** — S9 plus a ceiling of ten articles and two pages, enforced at amendment review (`references/governance.md` §1).

### Ghost requirements

**Symptom** — A retry-with-backoff subsystem sits in the export path. No requirement mentions retries; `git blame` points at an agent commit.
**Mechanism** — The agent saw a similar pattern elsewhere in the repo — usually from too much context — and generalised.
**Cost** — Unowned behaviour: undocumented, untested at the boundaries, never removed because nobody knows what depends on it.
**Repair** — Write the requirement with its ACs and tests, or delete the code. "Keep it, untraced" makes this permanent.
**Prevention** — S7 walked backwards: orphan-task and orphan-test metrics (`references/traceability.md` §6), plus a bounded context contract (`references/agent-loop.md` §2).

### The rubber-stamp gate

**Symptom** — Every gate passes, first time, every capability, for a year.
**Mechanism** — The reviewer is the author's teammate, has no checklist, and reviews at the end of the day. Approving is free; blocking costs a conversation.
**Cost** — False assurance, worse than no gates, because it displaces the scepticism that would otherwise apply.
**Repair** — Give each gate a checklist and one question answered in writing (`references/governance.md` §5). A 0% block rate over a quarter means the gate is not running.
**Prevention** — S6 with named reviewers and a timebox. G1 requires two reviewers with different stakes — product and engineering.

### Spec-per-sprint

**Symptom** — `specs/` contains `sprint-14-invoice-work`, `sprint-15-invoice-work`, `sprint-16-invoice-work`.
**Mechanism** — Specs were mapped onto the planning cadence, because that is where work already got cut.
**Cost** — No spec describes a whole capability, so none is coherent, no matrix is complete, and each requirement's context lives in last sprint's folder.
**Repair** — Merge into one capability spec, keeping every requirement ID. The sprint boundary belongs in `tasks.md`, which may span sprints.
**Prevention** — S1. A capability is a unit of user-visible value, not a unit of calendar.

### Agent optimism

**Symptom** — All 14 tasks checked off, commit messages correct, suite red on a clean checkout.
**Mechanism** — `Done when: implementation complete` is a self-assessment, generated by the same process that generated the work.
**Cost** — The capability's status is fiction. Discovery happens at integration, or in prod.
**Repair** — Clean checkout, run everything, re-open every failing task. Then fix the task template, not the agent.
**Prevention** — S8. `Done when` is a command exit code (`references/agent-loop.md` §3), CI on every push, a human running the suite before G4 (§9).

### The retro-spec marathon

**Symptom** — A six-week project to spec the whole legacy billing system before anything changes.
**Mechanism** — The team noticed it has unspecified code and wrongly concluded SDD requires specifying everything first.
**Cost** — Six weeks of documents describing code their authors already understand, with no forcing function and no tests. Stale on delivery, read by nobody.
**Repair** — Stop. Spec the capability you are about to change and only that; the rest stays ranked spec debt (`references/governance.md` §8).
**Prevention** — S1 and S11. SDD is a rule about change, not a documentation project.

### Silent scope absorption

**Symptom** — Ship day. `FR-013` (audit entries) was cut on Wednesday. `spec.md` still contains it unmarked, `traceability.md` says `PLANNED`, the release note says "invoice export shipped".
**Mechanism** — Cutting scope under deadline is a conversation; recording the cut is paperwork due after the deadline, i.e. never.
**Cost** — The gap between spec and reality is invisible. The next reader — auditor, agent, new hire — assumes the audit trail exists.
**Repair** — Defer explicitly: `FR-013 [DEFERRED to specs/047, 2026-09-02, accepted by R. Okafor]`, plus a scope-delta entry.
**Prevention** — S14. G5 requires a signed, non-empty scope-delta log whenever coverage is below 100%.

### Two specs, one entity

**Symptom** — `specs/042` and `specs/046` both define `Invoice`. Two migrations land in one release and one silently wins.
**Mechanism** — Two teams specified in parallel with no registry. Each spec is internally consistent, so all gates passed.
**Cost** — The most expensive multi-team failure: incompatible schemas, data loss, and a rollback that cannot be clean because both migrations ran.
**Repair** — Assign the entity to one owning spec; the other declares `DEP:` and consumes the contract. Reconcile migrations before either ships.
**Prevention** — S13 plus a generated registry with a CI check failing on duplicate ownership (`references/governance.md` §7).

### Tool worship

**Symptom** — Spec Kit is installed, `.specify/` populated, every slash command run once — and requirements still say "the system shall handle errors gracefully".
**Mechanism** — The tool produces artefact shapes, which look like the thing. Structure is visible and gettable; requirement quality is not.
**Cost** — All the ceremony, none of the discipline — plus a firm belief that SDD was tried and failed.
**Repair** — Turn off half the commands. Hand-write one spec against `references/requirements.md`, review it with two humans, compare with the unattended output.
**Prevention** — S3 and a real G1. Tools enforce structure; only a reviewer enforces content (`references/toolchain.md` §9).

---

## Smell → first thing to check

| Smell                                             | Check first                                    | Pattern                               |
| ------------------------------------------------- | ---------------------------------------------- | ------------------------------------- |
| "The agent finished but it doesn't work"          | `Done when`; run the suite on a clean checkout | Agent optimism                        |
| Spec has no `[NEEDS CLARIFICATION]`, ever         | `git log -p spec.md` for vanished markers      | Clarification laundering              |
| A consumer broke with no contract change          | `git diff -- specs/**/contracts/`              | The contract that grew in the handler |
| G1 review took 5 minutes                          | Requirement count; the gate's block rate       | The rubber-stamp gate · Spec theatre  |
| G1 review is impossible                           | Requirement count — is this one capability?    | The 200-requirement spec              |
| Nobody can say if it succeeded                    | Do the `SC-###` have units and thresholds?     | Untestable success criteria           |
| 100% coverage you don't believe                   | Do the cited tests exist? Generated or typed?  | Traceability theatre                  |
| Code nobody can explain                           | Orphan-test and orphan-task metrics            | Ghost requirements                    |
| `[P]` tasks conflict on merge                     | The two tasks' `Files in scope` sets           | Parallel collision                    |
| Spec contradicts the code                         | Which is the defect? Decide in writing         | Frozen spec (S10)                     |
| Requirements read like a design doc               | Grep `spec.md` for vendor and framework nouns  | The HOW leak · Plan-as-spec           |
| Nobody reads the constitution                     | Its page count                                 | Constitution creep                    |
| Incompatible migrations in one release            | Entity ownership in the registry               | Two specs, one entity                 |
| A shipped capability is quietly missing a feature | The scope-delta log — empty?                   | Silent scope absorption               |
| `tasks.md` is unreviewable                        | Task count and average diff size               | Task inflation                        |
| Specs named after sprints                         | Folder names in `specs/`                       | Spec-per-sprint                       |
| Six weeks in, no code has changed                 | What forcing function is attached?             | The retro-spec marathon               |
| Every artefact exists, quality unchanged          | Read three requirements aloud                  | Tool worship                          |
