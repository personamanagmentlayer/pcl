# Fundamentals

_Read first if you arrived cold, or when you need the whole system on one page: the ideas every
other file depends on, the practices that follow from them, the failure modes they exist to prevent,
and the primary sources. Every item cites the invariant (`L1`–`L17`, SKILL.md §2), the phase and its
gate (§3), the check in `scripts/audit_sdlc.py`, or the reference file that carries the depth.
Standards levels are always written `Build L3` / `ASVS L2`; a bare `L3` is invariant 3._

## Core Concepts

Fifteen load-bearing ideas. Everything else in this skill is one of them applied to a phase.

**1. Every organisation already has a life cycle; most have never written it down.** It is whatever
the last incident, the last auditor and the loudest engineer left behind, and nobody can say which
parts are load-bearing. The work is to make it explicit enough to review, proportionate enough to
follow, and instrumented enough that its evidence falls out of running it (Rule 0).

**2. The life cycle is a loop of nine phases, each with a named exit gate** (§3). Intake →
Specify → Design → Build → Verify → Release → Operate → Learn, with Learn feeding Intake, and
Retire as the only exit. The gate is a question with evidence that answers it — _is this worth
doing and who owns it_, _is what to build agreed and testable_, _can we deploy this and undo it_,
_is it owned, observable and supportable_ — not a signature. `lifecycle-models.md` §2 states what
each phase owes the next as a contract.

**3. A gate that has never sent anything back is not a gate.** It is a signature box costing lead
time for nothing: delete it or make it real. Gates are **informational, not bureaucratic** — their
purpose is to surface what is missing while it is still cheap. One that blocks work while someone
schedules a meeting has inverted its own purpose (`anti-patterns.md` § _The CAB queue_).

**4. The risk class sets the ceremony** (`L2`, `lifecycle-models.md` §5). The most important
decision in this skill is not which gates exist but **which gates apply to this change**. R0
trivial and instantly reversible · R1 normal, reversible by rollback · R2 reversible with
user-visible blast radius · R3 hard to reverse, or money, identity, personal data · R4 irreversible,
regulated or safety-relevant. Classify in thirty seconds from two questions — _how fast can we undo
it_ and _what is exposed if it is wrong_ — and when the two disagree, take the higher. One ceremony
for everything produces either paralysis or theatre; a dial that is defined but never applied
differently is not connected to anything.

**5. Nothing reaches production that the pipeline did not build** (`L3`, `BP007`, `BP011`,
`BP012`). Build once, promote the same artefact by digest, and let environments differ only in
configuration and data (`L10`, `RD001`). One manual deployment establishes that manual deployments
are possible, which is why every estate has exactly one manual path, calls it the emergency
procedure, and has not tested it since it was written.

**6. Deploy and release are separate decisions** (`L7`, `release-deploy.md` §1). Deploying puts code
in production; releasing exposes behaviour to users. Separating them with flags and progressive
delivery is what makes a rollback a configuration change rather than an emergency, and it is the
precondition for canary, blue/green and expand/contract migrations.

**7. A rollback that has never been executed does not exist** (`L8`, `RD007`–`RD011`). Ask for the
date it was last rehearsed; a description instead of a date means no. Data migrations are the hard
case and the answer is expand/contract — add, dual-write, backfill, switch reads, contract — so
that every step has a live predecessor to fall back to.

**8. The build is reproducible and its provenance attested; every artefact ships an SBOM and a
signature** (`L4`, `L5`, `supply-chain.md`). SLSA's Build track states what the builder must
guarantee; provenance says what was built from what, by which workflow; the SBOM says what is
inside; the signature says who vouches for it; VEX says which of its CVEs actually apply. The
control that makes the set real is **admission verification** — a cluster that refuses an artefact
without verified provenance (`SC002`, `BP009`).

**9. Secrets never live in the repository, the image or the log** (`L11`, `SEC002`, `SEC003`,
`OP009`). This is the one invariant whose violation is usually invisible until it is catastrophic,
and the only acceptable remediation is rotation plus history rewrite, not deletion of the line.

**10. Quality attributes are specified and measured, not hoped for** (`L14`, `quality-model.md`).
ISO/IEC 25010:2023's nine product-quality characteristics are the vocabulary; the chain that makes
one real is **characteristic → NFR with a target → fitness function in CI → instrument in
production**. A characteristic with no metric, no target and no owner is a preference.

**11. Every service in production has an owner, an SLO, an alert and a runbook** (`L12`, `OP001`,
`OP006`, `RD013`), plus a declared support period and end-of-life date decided **before the first
release** (`L16`). The ownership contract is a five-minute decision at the start and an impossible
one after the first customer depends on you. The SLO exists to produce an error budget, and the
error budget exists to drive a policy — otherwise it is a dashboard.

**12. Compliance evidence is a by-product of the pipeline, never written afterwards** (`L13`,
`CM001`–`CM006`). The mental model is three columns: **obligation → control → automatically-produced
evidence**. A control whose evidence is a human writing a document passes its first audit and fails
its second. The test an auditor actually applies is not "do you have a policy" but "show me, for
this specific release": its SBOM, its provenance, who approved it, what changed.

**13. The charter is the life cycle as code** (§5, `assets/sdlc.charter.yaml` with its JSON schema).
Most of what a life cycle claims cannot be proved by reading files — _has the rollback been
rehearsed, which regulation is in scope, does any measure come from a survey?_ So the team declares
it in version control and the harness audits the declaration for staleness, gaps and contradictions
with what the repository shows. Every finding says **whether it checked a fact or checked a claim**,
and the most valuable ones are where a claim and a fact disagree.

**14. Metrics come in pairs, and each one owes a decision.** The five DORA metrics are read as
throughput (change lead time, deployment frequency, failed deployment recovery time) against
instability (change failure rate, deployment rework rate): an intervention that improves one side
while degrading the other has improved nothing. A metric with no decision attached is deleted
(`MX009`); durations are percentiles with an `n`, never means (`MX004`); individual-level
productivity metrics are themselves the finding (`MX008`).

**15. An agent's autonomy is bounded by the change's risk class, and every AI-authored change is
attributable** (`L17`, `AG001`–`AG005`, `ai-in-sdlc.md`). Agents made writing code cheap, which
moved the bottleneck to review, verification and release — the exact parts a life cycle governs.
Adding ceremony in response to a capability problem is the second-most-common cause of a bad life
cycle; the correct response is to bound autonomy on the dial that already exists.

## Best Practices

**Before proposing anything**

- Read the life cycle the repository already encodes: branch protection, pipeline, deploy script,
  on-call rota. Extend it; make its existing gates work.
- Find the gate that has never caught anything and delete it first. That earns the right to add one.
- Present any process change as a costed proposal — what the current way costs with an example from
  their own repository, what changing it costs in tooling, retraining and work in flight — and let
  the team decide.
- Write the charter early; it is additive, reversible and costs an afternoon. Fill it with the team
  out loud: the three disagreements that surface in the first hour are worth more than any
  prescription.

**Intake, specify, design**

- Give every change an owner, a risk class and a traceable origin at intake (`L1`).
- Send requirements and acceptance criteria to `sdd-expert`; the Specify gate only asks whether
  every requirement is testable and traced.
- Threat-model at the Design gate, with owned risks and rejected alternatives recorded in ADRs
  (`security.md` §4).
- Let one contract have exactly one owner, and settle versioning and deprecation before the first
  consumer (`api-design-expert`).

**Build and verify**

- Default to trunk-based development with short-lived branches; a long-lived branch is a defect
  (`L6`).
- Express branch protection as code so that it is reviewable and restorable (`build-pipeline.md`
  §2).
- Make the build hermetic and reproducible, pin dependencies by lockfile, and keep the pipeline
  contract explicit: inputs, outputs, attestations.
- Place scanners where their findings are cheapest to act on, and triage with a baseline so the
  gate blocks on new findings rather than on history (`security.md` §6).
- Set the merge-blocking checks deliberately; everything else warns (`quality-model.md` §5).

**Release and operate**

- Promote the artefact by digest, never rebuild per environment.
- Separate deploy from release with flags, give every flag an owner and an expiry, and treat an
  expired flag as debt.
- State the rollback before deploying, and rehearse it on a schedule with a recorded date.
- Record every production change with a before/after state (`L9`, `assets/CHANGE-RECORD.template.md`).
- Migrate data by expand/contract, with the contract step as its own release.
- Establish the ownership contract before anything reaches production, and declare support and EOL
  dates at the same time.
- Alert on symptoms that threaten an SLO, not on causes; every alert needs a runbook and a human
  who can act (`operate-learn.md` §4).
- Run incidents with an incident commander and a written timeline; make the post-incident review
  blameless and make it produce owned, dated actions — otherwise it did not happen (`L15`).

**Comply and improve**

- Fill the compliance matrix once and let `CM001` keep it honest: every obligation names the
  artefact that produces its evidence.
- Keep the 24-hour / 72-hour / 14-day CRA reporting runbook as a phase-7 artefact, written before
  you need it.
- Measure six things, not sixteen, and write the decision each one is allowed to drive
  (`metrics.md` §11).
- Find where work waits — queue time against touch time — before adding any gate. In most
  organisations code is written in hours and waits for days.
- Cross-tabulate AI-authored changes by risk class for review time, change failure rate and rework
  rate (`MX007`); do not measure "AI acceptance rate".

**Auditing and reporting**

- Run `audit_sdlc.py` at the risk class you actually claim, then look for the five things a harness
  cannot see (SKILL.md §7).
- Rank findings by blast radius, not by count: one unsigned artefact in production outranks forty
  documentation gaps.
- Say explicitly where the harness checked a claim rather than a fact.
- When writing anything into this skill, **duplicate the decision, never the method** — two
  normative lines and a pointer to the skill that owns the subject.

## Anti-Patterns

The named failure modes with their correct alternative. The full catalogue — 22 entries with
symptom, mechanism, cost, repair and prevention, plus the _process problem or capability problem?_
test — is `anti-patterns.md`; this is the index.

| Anti-pattern                                          | What it looks like                                                           | Correct alternative                                                                                                   |
| ----------------------------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| **Ceremony inflation**                                | A new gate after every incident; lead time climbing with no fall in failures | Risk-proportionate ceremony on the R0–R4 dial; add a gate only against a measured failure (`L2`)                      |
| **The CAB queue**                                     | Changes wait for a weekly board that approves everything                     | Change _enablement_: automated checks plus a named authority for R3/R4 only (`govern.md` §5)                          |
| **The manual build that reached production**          | A hotfix built on a laptop, an `scp`, a "just this once"                     | Nothing reaches production that the pipeline did not build; test the emergency path like any other (`L3`, `BP012`)    |
| **Deploy = release**                                  | Shipping code and exposing behaviour are one irreversible act                | Separate the two with flags and progressive delivery (`L7`, `RD005`, `RD006`)                                         |
| **Rollback theatre**                                  | A documented rollback nobody has executed                                    | Rehearse it, record the date, and store the evidence (`L8`, `RD011`)                                                  |
| **Snowflake environment / staging unlike production** | A green staging run that predicts nothing                                    | Environments differ only in configuration and data; state and audit the parity claim (`L10`, `RD001`)                 |
| **The long-lived branch**                             | A six-week feature branch and a merge nobody can review                      | Trunk-based development with flags behind short-lived branches (`L6`, `BP001`, `BP002`)                               |
| **Secrets in the repo**                               | A key in a commit, an image layer or a log line                              | Rotate, rewrite history, move to a manager, and add the scanner that would have caught it (`L11`)                     |
| **Security at the end**                               | A pen test the week before launch                                            | Security placed phase by phase — threat model at Design, scanners in Build, verification in Verify (`security.md` §2) |
| **The dependency nobody owns**                        | A critical library with no owner, no update policy, no SBOM entry            | Dependency policy with named owners, lockfiles and an SBOM per artefact (`L5`, `supply-chain.md` §5)                  |
| **Compliance archaeology**                            | Evidence assembled by hand the month before the audit                        | Obligation → control → automatically-produced evidence (`L13`, `CM001`)                                               |
| **The orphaned service**                              | In production, no owner, no SLO, no runbook; it pages everybody              | The ownership contract is a release precondition (`L12`, `OP001`)                                                     |
| **Alert fatigue**                                     | Hundreds of cause-based alerts, most acknowledged and ignored                | Symptom alerts tied to an SLO, each with a runbook and an actor (`operate-learn.md` §4)                               |
| **The post-mortem that changed nothing**              | A document, no owned actions, the same incident in six months                | Dated, owned actions tracked to completion; otherwise the review did not happen (`L15`, `OP013`)                      |
| **Metric theatre**                                    | Deployment frequency reported alone and rising                               | Read throughput against instability, and attach a decision to each metric (`MX009`, `metrics.md` §2)                  |
| **The unversioned API**                               | A breaking change shipped to live consumers                                  | Versioning and a deprecation window owned by one spec (`api-design-expert`)                                           |
| **Support cliff**                                     | No declared support period; users discover EOL from a 404                    | Declare support and EOL before the first release (`L16`, `RD014`)                                                     |
| **Agent sprawl**                                      | Agents committing unattended at every risk class, attribution unclear        | Autonomy bounded by risk class, authorship attributable, review proportional (`L17`, `AG001`–`AG005`)                 |
| **Process by decree**                                 | Nine gates rolled out in a quarter; abandoned by the second                  | One gate at a time, advisory then blocking, cheapest and most-violated first (`lifecycle-models.md` §7)               |
| **The eternal pilot**                                 | A better way, proven on one team, never adopted or killed                    | Give the pilot an end date and a decision: adopt, adapt or stop                                                       |

**How a gate gets waved through.** Three mechanisms, each of which leaves the gate nominally
passed:

- **The claim with no artefact.** "Rollback is tested", "we have an SBOM", "the charter is current"
  — asserted, not retrieved. Detection: ask for the artefact _for one named release_. This is
  precisely what the harness means when it says it checked a claim rather than a fact.
- **The gate satisfied by its own output.** A checklist signed because it was presented, a scan
  passed because its baseline was regenerated, a test suite green because the failing test was
  quarantined. Detection: compare the baseline or the suppression file's diff to the change it
  accompanied.
- **The risk class chosen to fit the ceremony.** A migration classified R1 because R3 would require
  a rehearsed rollback. Detection: if everything in the last month carried the same class, the dial
  is decorative (`L2`, `MX006`).

## Resources

Primary sources this skill is built on. None of the URLs below was fetched from this host, which has
no network route, so each is the publisher's canonical entry point; `references/compliance.md`
carries the dated statements with their sources. Re-check any version, date or legal obligation
against the source. **This is engineering guidance, not legal advice** — confirm obligations with
counsel.

**Life-cycle and quality standards**

- ISO/IEC/IEEE 12207:2017, _Systems and software engineering — Software life cycle processes_ — the
  process vocabulary mapped onto the nine phases in `lifecycle-models.md` §3.
- ISO/IEC/IEEE 15288:2023, _Systems and software engineering — System life cycle processes_ — the
  system-level counterpart.
- ISO/IEC 25010:2023, _Systems and software engineering — SQuaRE — Product quality model_ — the nine
  product-quality characteristics (`quality-model.md` §1), with ISO/IEC 25019:2023 for quality in
  use.
- ISO/IEC/IEEE 29148:2018 — requirements engineering; used through `sdd-expert`.

**Security and supply chain**

- OWASP SAMM — maturity of the security _programme_: <https://owaspsamm.org/>
- OWASP ASVS — verification requirements for the _application_:
  <https://owasp.org/www-project-application-security-verification-standard/>
- OWASP Top 10 — the awareness document, not a verification standard: <https://owasp.org/Top10/>
- SLSA — the Build and Source tracks, provenance format and verification model:
  <https://slsa.dev/>
- SBOM formats: CycloneDX <https://cyclonedx.org/> (also published as ECMA-424) · SPDX
  <https://spdx.dev/> (ISO/IEC 5962:2021 standardises SPDX 2.2.1, not the current version —
  `supply-chain.md` §4 carries the version table)
- Signing and transparency: Sigstore <https://www.sigstore.dev/>
- Exploitability statements: OpenVEX specification <https://github.com/openvex/spec>
- NIST SP 800-218, _Secure Software Development Framework (SSDF)_, with SP 800-218A for generative
  AI: <https://csrc.nist.gov/pubs/sp/800/218/final>
- ISO/IEC 29147:2018 (vulnerability disclosure) and ISO/IEC 30111:2019 (vulnerability handling) —
  the two halves of a CVD process (`security.md` §9).
- ISO/IEC 27001:2022 and ISO/IEC 27002:2022 — the ISMS and its controls (`compliance.md` §4).

**Regulation** (scope and dates: `compliance.md`)

- Regulation (EU) 2024/2847, _Cyber Resilience Act_:
  <https://eur-lex.europa.eu/eli/reg/2024/2847/oj>
- Regulation (EU) 2024/1689, _Artificial Intelligence Act_:
  <https://eur-lex.europa.eu/eli/reg/2024/1689/oj>
- Regulated sectors, by designation: IEC 62304 (medical devices), DO-178C (airborne systems),
  ISO 26262 (road vehicles), EN 50716 (railway).

**Delivery and operation practice**

- DORA — the research programme behind the five metrics and the annual report: <https://dora.dev/>
- Nicole Forsgren, Jez Humble and Gene Kim, _Accelerate_, IT Revolution, 2018 — the measurement
  model.
- Jez Humble and David Farley, _Continuous Delivery_, Addison-Wesley, 2010 — build once, promote,
  deployment pipeline.
- Trunk-based development: <https://trunkbaseddevelopment.com/>
- Pete Hodgson, _Feature Toggles (aka Feature Flags)_:
  <https://martinfowler.com/articles/feature-toggles.html>
- Semantic Versioning: <https://semver.org/>
- Google, _Site Reliability Engineering_ and _The SRE Workbook_ — SLOs, error budgets, incident
  response: <https://sre.google/books/>
- Matthew Skelton and Manuel Pais, _Team Topologies_, IT Revolution, 2019 — the ownership and
  cognitive-load model applied in `govern.md` §4.

**Inside this skill**

- `scripts/audit_sdlc.py` — 99 checks in nine groups (`charter`, `pipeline`, `release`, `operate`,
  `metrics`, `security`, `supply`, `compliance`, `agent`) plus `HR001`. Each declares its invariant,
  whether it reads the repository, the charter or both, and the lowest risk class at which it
  applies. Standard library only, no network; `--list-checks` prints the vocabulary.
- `assets/sdlc.charter.yaml` and `assets/sdlc.charter.schema.json`, `assets/PHASE-GATE.checklist.md`,
  `assets/RELEASE-READINESS.checklist.md`, `assets/SERVICE-README.template.md`,
  `assets/POSTMORTEM.template.md`, `assets/CHANGE-RECORD.template.md`,
  `assets/COMPLIANCE-MATRIX.template.csv`, `assets/ci-pipeline.reference.yml`.
- Delegation (SKILL.md §6): `sdd-expert` owns requirements and traceability, `tdd-expert` owns test
  strategy, `api-design-expert` owns contracts, `fusion-flow` owns the autonomy-envelope format.
- Depth per subject: SKILL.md §11 is the reference map.
