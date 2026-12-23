# Fundamentals

_Read first if you arrived cold, or when you need the method on one page: the ideas every other
file depends on, the practices that follow from them, the failure modes they exist to prevent, and
the primary sources. Every item cites the invariant (`S1`–`S14`, SKILL.md §2), the gate (`G0`–`G5`,
`GD`), the check in `scripts/audit_spec.py`, or the reference file that carries the depth._

## Core Concepts

Thirteen load-bearing ideas. Drop one and the method degenerates into document production.

**1. The specification is the source of truth; code serves it.** Not a chat transcript, not a
ticket, not the author's memory of the meeting — a versioned artefact in the repository, reviewed
like code (`S12`). The inversion is the whole method: when code and spec disagree, **one of the two
is a defect**, and which one is a decision somebody records in writing (`S10`).

**2. A specification states WHAT and WHY; never HOW** (`S2`, `RQ006`). No framework, library,
database, endpoint, table or class name in `spec.md`. The test: for each sentence that names a
mechanism, ask _what observable property does this deliver?_ The property stays in the spec; the
mechanism moves to `plan.md`, which is the only artefact where technology is named and where every
name carries a rejected alternative (`S13`, `design-plan.md` §4).

**3. A requirement is singular, verifiable and permanently identified** (`S3`, `RQ001`–`RQ008`). One
behaviour per statement, a stable `FR-###`/`NFR-###`, and a modal verb that binds — `shall` or
`MUST`. `should` and `will` are not requirements and must not appear in a numbered one. IDs are
stable forever: a withdrawn requirement is tombstoned (`FR-014 [WITHDRAWN — superseded by FR-021,
2026-08-14]`), never deleted and never renumbered.

**4. EARS is the shape that makes a requirement checkable** (`requirements.md` §2). Five patterns —
ubiquitous, event-driven (_When …_), state-driven (_While …_), unwanted behaviour (_If … then …_),
optional (_Where …_) — each constraining the statement to one trigger, one system, one response.
The value is not the grammar; it is that a statement which will not fit a pattern is a statement
hiding two requirements or a missing precondition.

**5. Acceptance criteria are the test list** (`S8`, `AC001`, `TR005`). Every `FR` carries at least
one `AC-###.#`, declarative, in business language, with no UI control, selector, URL or table name
in it. Each `AC` becomes a test that fails before the implementing task and passes after — which is
where this skill hands over to `tdd-expert`'s test list (`acceptance.md` §9).

**6. Acceptance criteria and success criteria answer different questions.** An `AC-###.#` asks _did
we build it as specified_ (binary, per requirement). An `SC-###` asks _did it make anything better_
(measured, per capability, with a baseline, a target, an instrument and a window — `S5`,
`AC003`–`AC005`). `SC-001` is allocated in the problem brief, **before any requirement exists**;
that sequencing rule is the whole defence against a success criterion retrofitted to whatever the
built thing happens to produce (`acceptance.md` §7).

**7. Unknowns are marked, never guessed** (`S4`, `CL001`–`CL003`). `[NEEDS CLARIFICATION: which
timezone do exported dates use — the account's, the viewer's, or UTC?]`. A good marker names the
options; a bad one says "clarify timezone handling". **An agent never resolves its own
clarification** — a plausible guess acquires the authority of a written requirement and is then
defended in review as though a human chose it.

**8. The traceability chain is ID-based and mechanical** (`S7`, `TR001`–`TR005`). `US-# → FR-### →
AC-###.# → T-### → test → commit`. Every task cites the requirement IDs it satisfies; every
requirement is cited by at least one task; every acceptance criterion has a test. The chain is what
makes "is this built?" and "why does this code exist?" answerable by a script rather than by the
author's memory (`traceability.md`).

**9. Gates are sequential and informational** (`S6`, §3 of SKILL.md). `G0` constitution · `GD`
problem worth specifying · `G1` spec complete · `G2` plan conforms · `G3` tasks traced · `G4`
implementation verified · `G5` converged. No plan before `G1`, no code before `G2`. Their purpose is
to surface what is missing while it is still cheap, not to make people wait for a meeting — and **a
gate that has never once sent something back is not a gate**, it is a signature box.

**10. The constitution outranks the plan** (`S9`, `PL001`–`PL003`). A small set of numbered MUST
articles, each with a rationale, a verification method and an exceptions procedure. A `violated`
verdict in the plan's constitution check has exactly two legal resolutions: change the plan, or file
a Complexity Tracking entry naming the rejected simpler alternative, **the owner of the debt and its
expiry date**. An unowned, unexpiring exception is the constitution being quietly repealed.

**11. A task is one agent session, one reviewable diff, one green test run** (`tasks.md` §1). It
carries an ID, an imperative title, the requirement IDs it satisfies, the files it will touch, its
dependencies, the verifying command and a done condition. `[P]` means exactly one thing: _this task
touches no file that another `[P]` task in the same wave touches_ — file-disjointness, not
"independent-feeling".

**12. Change goes through the spec first; scope deltas are recorded, never absorbed** (`S11`,
`S14`). When a task discovers work the spec does not contain, the task does not expand: it files a
delta — a new requirement, or an entry in the delta log — and the loop re-enters at SPECIFY. This
single rule is the difference between a spec that stays true and a spec that becomes archaeology.

**13. Discovery is the step that is allowed to say no** (`GD`, `discovery.md`). A flawless `spec.md`
for a capability nobody needed passes `G1`, because `G1` checks intent _as stated_. So the problem
brief states the problem with no solution in it, counts its evidence as `EV-###` with sources and
dates, sizes the opportunity to an order of magnitude **including the carry cost**, orders work by
the shape of the cost of delay and by reversibility, and reaches one of five outcomes: BUILD · BUY ·
CHANGE A PROCESS · DECLINE · DEFER WITH A TRIGGER. A deferral with no observable trigger is a
decline nobody had the nerve to say.

## Best Practices

**Before a spec exists**

- Write the problem statement with no solution in it. Any of _build, add, integrate, migrate,
  automate_ in the statement means you wrote the answer instead of the question.
- Ask the two questions that close a surprising share of requests: who can do this today, and what
  stops the requester from asking them? A permission, a role or a queue means the work is an access
  change, not a capability.
- Cite evidence as `EV-###` with source, date, kind and what would falsify it. Below three
  independent sources, delete the word "users" and write the requester's name instead.
- Size as a band, not a point, and name the one input that flips the decision if it is wrong by 10×
  — then go and measure that one.
- Allocate `SC-001` in the brief, before the first requirement.

**Specifying**

- Answer the seven framing questions first (SKILL.md §5), and turn every one you cannot answer into
  an `OQ-###` rather than a blank you improvise.
- Write what is **out** of scope before what is in: it is shorter and it is the part that gets
  forgotten.
- Write user stories that are independently shippable, each with a priority; if nothing can ship
  without everything, the spec is too big.
- Shape each requirement with an EARS pattern, one behaviour each, and give it an ID on the spot.
- Attach at least one acceptance criterion to every requirement, declaratively, in the language of
  the business.
- Make every success criterion carry a baseline, a target, an instrument and a window.
- Mark every unknown with `[NEEDS CLARIFICATION: <question naming the options>]` and escalate it to
  a person.
- Run the checklist, then `python scripts/audit_spec.py specs/<n>-<slug> --fail-on error`.
- Start from `assets/SPEC.template.md`; do not invent a different spec shape per feature.

**Planning**

- Run the constitution check twice — once at draft, once when the plan is finished, because the
  second pass is where the violations actually appear.
- Record one `research.md` entry per resolved unknown: decision, rationale, alternatives rejected,
  consequence. A technology choice with no rejected alternative was a default, not a decision.
- Generate the contracts from the plan and keep them in `contracts/`; never improvise a contract in
  a handler (`S13`, `ST006`, `PL005`).
- Give each risk an owner, a trigger and a mitigation; give each Complexity Tracking entry an owner
  and an expiry.

**Decomposing and executing**

- Slice tasks by user story, not by layer: a story-sliced list ships P1 on its own; a layer-sliced
  list ships nothing until everything is done.
- Order setup → contracts and tests → models → services → interfaces → integration → polish, with
  test tasks ahead of their implementation tasks.
- Build the dependency graph, then group file-disjoint tasks into `[P]` waves and run one wave at a
  time.
- Mark `[HUMAN]` anything irreversible — credentials, production data migration, a destructive
  change.
- Give an implementing agent a bounded context: the constitution, the spec, the plan, the data
  model, its own task, and the contracts it touches. Not the whole repository.
- Enforce the five prohibitions with hooks (`agent-loop.md` §5), not with prose: no edit to
  `spec.md`, no resolving a clarification, no scope widening beyond the cited IDs, no contract
  change, no weakened test.
- Verify the result yourself — run the tests, read the diff against the task's `Satisfies:` line.

**Auditing and reporting**

- Run the harness first, then read for the three things it cannot judge: is this the right problem,
  is the scope honest, and would a stranger reach the same understanding of each requirement as the
  author?
- Rank findings by gate, then by blast radius: a `G1` finding produces wrong code, a `G3` finding
  only produces unverifiable code.
- Quote the offending text, name the check ID or invariant, and state the repair.
- In brownfield work, retro-spec only the seam you are about to change; mark its requirements
  `[AS-BUILT]` with the evidence they were derived from, and leave the rest alone.

## Anti-Patterns

The named failure modes, each with its correct alternative. The full catalogue — 22 entries with
symptom, mechanism, cost, repair and prevention — is `anti-patterns.md`; this is the index.

| Anti-pattern                    | What it looks like                                                                              | Correct alternative                                                                                                                      |
| ------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **Spec theatre**                | Every capability has a complete `spec.md`; nobody can say what `FR-013` contains                | Stop specifying for one sprint; whatever nobody misses, stop specifying permanently. Gates that sometimes fail (`G1`)                    |
| **The HOW leak**                | `spec.md` names S3, Celery, a table, a batch size                                               | Keep the observable property in the spec, move the mechanism to `plan.md` (`S2`, `RQ006`)                                                |
| **Clarification laundering**    | Three `[NEEDS CLARIFICATION]` markers went to an agent and came back resolved; nobody was asked | Hook denying writes to `spec.md`, plus `audit_spec.py --fail-on error` while any marker stands (`S4`, `CL001`)                           |
| **The 200-requirement spec**    | 40 pages, `FR-001`–`FR-214`, four teams, never really reviewed                                  | Split by user story or contract boundary into capabilities of 8–40 requirements, with declared `DEP:` links (`S1`)                       |
| **Plan-as-spec**                | The spec was written after the plan and describes the design                                    | Write the spec first and let it be disagreed with; the plan answers it (`S6`)                                                            |
| **The AC mirror**               | The acceptance criterion restates the requirement in other words and tests nothing              | One concrete, declarative example per rule, with real values (`acceptance.md` §4)                                                        |
| **Untestable success criteria** | "Faster exports", "better experience"                                                           | Baseline, target, instrument, window — or delete it (`S5`, `AC003`–`AC005`)                                                              |
| **Traceability theatre**        | A matrix maintained by hand, complete, and wrong                                                | Encode the links where the work happens — task IDs in commits, requirement IDs in tasks — and generate the matrix (`traceability.md` §5) |
| **Ghost requirements**          | Code that satisfies nothing in the spec; requirements no task cites                             | Converge: forward drift and backward drift are both findings, and one of the two artefacts is a defect (`S10`, `TR001`–`TR004`)          |
| **Silent scope absorption**     | A task grew to cover work nobody specified, and the diff is the only record                     | File a delta and re-enter at SPECIFY; the task does not expand (`S11`, `S14`)                                                            |
| **Constitution creep**          | Twenty articles, several of which are style preferences                                         | Nine articles that have each blocked a plan; delete any that never has (`governance.md` §4)                                              |
| **The rubber-stamp gate**       | `G1` has never sent a spec back                                                                 | Named reviewer, timeboxed review, recorded outcome — or remove the gate and say so (SKILL.md §3)                                         |
| **The retro-spec marathon**     | Specifying an inherited system before changing anything in it                                   | Retro-spec the seam you are about to touch, `[AS-BUILT]`, and stop (`workflow.md` §5)                                                    |
| **Parallel collision**          | Two `[P]` agents edited the same file and one silently won the merge                            | `[P]` means file-disjoint; build the graph, group waves, run one wave at a time (`TK002`)                                                |
| **Two specs, one entity**       | Two capabilities own the same contract or table                                                 | Exactly one spec owns a shared contract; the other declares a dependency (`workflow.md` §9)                                              |
| **Tool worship**                | The method is whatever the tool's slash commands do                                             | The artefacts are plain Markdown in the repository; the tool is replaceable (`toolchain.md` §5)                                          |
| **Waterfall cosplay**           | Gates as sign-off meetings; nothing proceeds without a calendar slot                            | Informational gates with a timebox and a named reviewer (`lifecycle` of this skill: SKILL.md §3)                                         |

**How an agent fakes compliance.** The three to expect, because each produces a document that passes
inspection:

- **The spec written after the code.** It describes the implementation, so every requirement is
  trivially satisfied and nothing is reviewable. Detection: the spec's first commit is later than
  the code's. Alternative: retro-specify only as `[AS-BUILT]`, and state that is what it is.
- **The resolved clarification.** See _Clarification laundering_. Detection: `git log -p spec.md`,
  find the commit where the markers disappeared.
- **Agent optimism at the gate.** "The spec is complete and all requirements are traced", reported
  rather than measured. Detection: run `audit_spec.py` yourself, and read the exit code rather than
  the summary.

## Resources

Primary sources this skill is built on. None of the URLs below was fetched from this host, which has
no network route, so each is the publisher's canonical entry point: re-check any version or date
against the source before relying on it, per the "verify, don't remember" rule in `toolchain.md`
§10.

**Standards**

- ISO/IEC/IEEE 29148:2018, _Systems and software engineering — Life cycle processes — Requirements
  engineering_ — the requirement quality characteristics used as ten-second checks in
  `requirements.md` §3 (necessary, unambiguous, singular, verifiable, complete, consistent,
  traceable, feasible).
- ISO/IEC/IEEE 12207:2017, _Systems and software engineering — Software life cycle processes_ — the
  surrounding life-cycle vocabulary; see `sdlc-expert` for its phase mapping.
- IETF RFC 2119, _Key words for use in RFCs to Indicate Requirement Levels_:
  <https://www.rfc-editor.org/rfc/rfc2119> — the modal vocabulary of `S3` (`shall`/`MUST` bind;
  `should` and `will` do not).

**Requirements and acceptance technique**

- Alistair Mavin et al., _Easy Approach to Requirements Syntax (EARS)_ — the five patterns:
  <https://alistairmavin.com/ears/>
- Gojko Adzic, _Specification by Example_, Manning, 2011 — acceptance criteria as executable
  examples.
- Matt Wynne, _Introducing Example Mapping_ (Cucumber) — the rule/example/question/story card
  technique used in `acceptance.md` §3.
- Michael Nygard, _Documenting Architecture Decisions_ (2011), and the ADR pattern collection:
  <https://adr.github.io/> — the `ADR-###` format `plan.md` uses.

**Toolchains that implement SDD**

- GitHub Spec Kit — the slash-command workflow, templates and the constitution concept several of
  this skill's articles are adapted from: <https://github.com/github/spec-kit>
- AWS Kiro — IDE-native specs with approval gates and task waves: <https://kiro.dev/>
- The third option is no tool at all: `specs/`, the templates in `assets/`, and `audit_spec.py` in
  CI (`toolchain.md` §4).

**Inside this skill**

- `scripts/audit_spec.py` — 43 checks in eight groups (`structure`, `requirements`, `acceptance`,
  `clarification`, `traceability`, `plan`, `tasks`, `governance`), each citing the invariant it
  enforces. Standard library only, no network; `--list-checks` prints the vocabulary.
- `assets/PROBLEM-BRIEF.template.md`, `assets/SPEC.template.md`, `assets/PLAN.template.md`,
  `assets/TASKS.template.md`, `assets/CONSTITUTION.template.md`,
  `assets/SPEC-REVIEW.checklist.md`, `assets/traceability.template.csv`.
- Adjacent skills: `tdd-expert` owns the test list an `AC-###.#` becomes; `api-design-expert` owns
  the contracts `plan.md` generates; `sdlc-expert` owns the life cycle these gates sit inside.
- Depth per subject: SKILL.md §13 is the reference map.
