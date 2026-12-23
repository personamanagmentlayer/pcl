# Anti-Patterns

_Read when the delivery process is producing worse outcomes than no process at all._

Every failure below is a mechanism, not a lapse of discipline: each is produced by an incentive the delivery system created, and scolding people fixes none of them. Each names the invariant or gate that catches it. Examples use the invoice service.

---

### Ceremony inflation

**Symptom** — A one-word copy fix needs a spec, an ADR, two approvals and a change record.
**Mechanism** — Ceremony was set by the riskiest system and applied uniformly; incidents add checks, nothing removes them.
**Cost** — Engineers route around it, so the real change flow becomes invisible.
**Repair** — Classify per change (`lifecycle-models.md` §5), publish a fast R0 path, run the deletion ritual (`govern.md` §9).
**Prevention** — L2, plus a ceremony ceiling per risk class measured quarterly on real changes.

### The CAB queue

**Symptom** — A weekly board reviews forty changes in ninety minutes, approves all of them, and change failures are rising.
**Mechanism** — Delay forces batching, and batches are harder to review, attribute and roll back. Approval moves accountability away from those who know the system.
**Cost** — Slower recovery, and a body that believes it gives assurance while giving a queue.
**Repair** — Move R0–R2 to pre-approved standard changes with automated records; assess only R3/R4 (`govern.md`).
**Prevention** — L13, L9: evidence comes from the pipeline, not a meeting. Near-zero rejection means a queue.

### Release-day heroics

**Symptom** — Releases happen on Thursday evenings; four people stay late, following a private checklist.
**Mechanism** — Deployment was never automated because it happens rarely, and happens rarely because it is painful. The heroics are socially rewarded.
**Cost** — Bus factor of one, an unrepeatable procedure, and a record describing intent rather than acts.
**Repair** — Write the incantation down, then automate it a step at a time, releasing more often as each lands.
**Prevention** — L3, L8. A deploy nobody else can run from the pipeline is not a deploy.

### The staging that is nothing like production

**Symptom** — Everything passes in staging; production breaks on data volume, a flag default or an index.
**Mechanism** — Staging drifted because nobody is paged for it, and hand-patching costs less than rebuilding from the same artefact.
**Cost** — The Releasable gate produces false confidence, worse than no gate: it displaces the scepticism that would apply.
**Repair** — Rebuild staging from the same artefact and infrastructure code, differing only in config and data.
**Prevention** — L10, L4, with an environment diff that fails on an image-digest mismatch.

### Snowflake environment

**Symptom** — One node in the rendering fleet must not be restarted. Nobody remembers why.
**Mechanism** — An incident was fixed by hand and never came back into code. The state survives because restarting is risky.
**Cost** — The environment cannot be recreated, so disaster recovery is fiction and scaling out spreads the problem.
**Repair** — Rebuild from code and delete the original. If it will not come up, that gap _is_ the finding.
**Prevention** — L10 plus forced replacement; a node that cannot be rebuilt on demand is a risk with an owner.

### The manual build that reached production

**Symptom** — A hotfix was compiled on a laptop and copied to the server at 02:00. It still runs.
**Mechanism** — The pipeline was slower than the incident and no emergency path _through_ it existed, so it went round.
**Cost** — No provenance, no SBOM, no signature: the running binary's source is a claim, not a fact.
**Repair** — Rebuild through the pipeline and redeploy, even if behaviour is identical. Then build the emergency lane.
**Prevention** — L3, L4, L5 at the deploy boundary: the runtime accepts only signed, attested artefacts. Prose fails at 02:00.

### Rollback theatre

**Symptom** — Every change record has a rollback plan; none has been executed. The migration one says "restore from backup".
**Mechanism** — The plan is a required field: a plausible paragraph costs two minutes, testing one costs an afternoon.
**Cost** — Discovered mid-incident: the backup is 14 hours old and recovery takes six hours, not six minutes.
**Repair** — Execute the rollback in a production-like environment before release and record the timing. Where impossible, design forward recovery.
**Prevention** — L8. Deployed requires evidence of an executed rollback, not a description of one.

### The long-lived branch

**Symptom** — `feature/invoice-rewrite` is eleven weeks old and 400 commits behind. Nobody will merge it.
**Mechanism** — The work was too large to ship incrementally and nothing could hide unfinished behaviour. Merge pain grows with age.
**Cost** — All integration risk lands on one day, and the eventual merge is unreviewable.
**Repair** — Merge what exists behind a flag, off by default, today. Split the rest into day-sized changes.
**Prevention** — L6, with a branch-age check in CI. A long-lived branch is a defect: treat it as one.

### Deploy = release

**Symptom** — Shipping to production and exposing behaviour are one event, so marketing timing controls deploys.
**Mechanism** — No flag or progressive delivery exists, so the only lever for _when customers see it_ is _when it ships_.
**Cost** — Batching to the marketing calendar, Friday-night releases, recovery by redeploy rather than toggle.
**Repair** — Add flags for the behaviour, not the deployment. Deploy continuously, release deliberately, with a named owner.
**Prevention** — L7. Releasable and Deployed are separate gates for exactly this reason.

### Compliance archaeology

**Symptom** — Three weeks before the audit, two engineers reconstruct a year of approvals and evidence from Slack.
**Mechanism** — Evidence was never a by-product of the work, so it must be manufactured — and that is a project near a deadline.
**Cost** — Weeks of senior time, evidence that is reconstructive rather than contemporaneous, controls that never operated.
**Repair** — Take the three controls auditors ask about most and have the pipeline emit their evidence.
**Prevention** — L13. Evidence is a pipeline by-product, never written afterwards (`references/compliance.md`).

### The orphaned service

**Symptom** — `invoice-pdf-renderer` has no catalogue entry; its alerts route to a channel nobody reads.
**Mechanism** — The owning team was reorganised; reassignment costs a rota slot and nothing forced the question.
**Cost** — No patching, no SLO, no runbook. It fails during someone else's incident and nobody knows it.
**Repair** — Run the claim-deadline procedure (`govern.md` §2): a team claims it and fills the record, or it retires.
**Prevention** — L12, plus a CI check that every deployed service has an owner, SLO and runbook.

### Alert fatigue

**Symptom** — On-call receives 40 pages a week, most acknowledged unread. The real incident sat in the noise 20 minutes.
**Mechanism** — Every incident added an alert and none was removed; they fire on causes (CPU, queue depth), not symptoms.
**Cost** — The alerting system's signal value approaches zero, and willingness to add good alerts with it.
**Repair** — Delete every alert that led to no action in six months. Re-derive the rest from the SLO: page on budget burn.
**Prevention** — L12 read strictly: an alert is one a human must act on. Review pages per service monthly.

### The post-mortem that changed nothing

**Symptom** — A well-written document with a timeline, five contributing factors and eleven actions. Nine are still open.
**Mechanism** — Writing the document is what the process asks for; the actions have no owner, date or queue.
**Cost** — The same incident recurs, and the second post-mortem is written by people who read the first.
**Repair** — Cap actions at three, each with an owner, a date and a normal backlog ticket. Close the rest as accepted risk.
**Prevention** — L15. A review that changes nothing did not happen; track action closure as a metric.

### Metric theatre

**Symptom** — Deployment frequency tripled; nothing ships faster, and change-failure rate is flat because the denominator grew.
**Mechanism** — A number became a target, so the cheapest way to move it was found: split changes, count config pushes, redefine failure.
**Cost** — The organisation loses its instruments and believes it is improving, so the bottleneck goes unexamined.
**Repair** — Publish metrics in pairs that cannot both be gamed: throughput with change-failure rate, lead time with rework.
**Prevention** — Metrics inform, they do not target. `references/metrics.md` owns the definitions; they are frozen.

### Security at the end

**Symptom** — A pen test booked two weeks before launch finds an authorisation flaw in invoice sharing.
**Mechanism** — Security was scheduled as verification rather than design, because that is where a supplier fits a plan.
**Cost** — The finding is architectural and unfixable in two weeks, so the launch ships with a compensating control and a promise.
**Repair** — Threat-model at Design, not at Verify. Keep the pen test, as confirmation of a model that already exists.
**Prevention** — Designed requires a threat model at R2+; Releasable requires findings resolved or accepted (`references/security.md`).

### The dependency nobody owns

**Symptom** — The PDF library has had no release in three years. A CVE lands. Nobody knows what replacing it breaks.
**Mechanism** — Dependencies are adopted by whoever needs them and owned by nobody, so freshness is invisible until a CVE forces it.
**Cost** — An emergency migration under time pressure, by people with no context, in the worst possible week.
**Repair** — Assign every direct dependency to the service owner that pulls it in; record dead ones as risks.
**Prevention** — A dependency-freshness fitness function plus an SBOM per artefact (L5): a CVE's blast radius is a query.

### Secrets in the repo

**Symptom** — Git history contains a payment-provider API key. It was removed in a later commit.
**Mechanism** — No secret store existed when the secret was needed, and the repo was the path of least resistance.
**Cost** — The key is compromised the moment it is committed and valid until rotated; deleting the commit does not help.
**Repair** — Rotate first, scrub second, assume disclosure in between. Then provide the store that was missing, or it recurs.
**Prevention** — L11, with pre-commit and CI secret scanning plus runtime injection: no image or log carries a credential.

### The unversioned API

**Symptom** — A field is renamed in `GET /invoices`. Two consumers and a partner integration break that afternoon.
**Mechanism** — The endpoint was internal when written, so no compatibility policy applied; it became de-facto public and no gate noticed.
**Cost** — Every future change is a breakage or never made, so the contract calcifies and workarounds accumulate.
**Repair** — Declare the current shape v1, publish a compatibility and deprecation policy, register the consumers.
**Prevention** — Designed requires a declared contract per boundary, verified against every consumer (`api-design-expert`).

### Support cliff

**Symptom** — A customer asks how long export format v2 is supported. Nobody knows, so the answer becomes "forever".
**Mechanism** — Dates were never declared: at release they feel premature, and later they look like withdrawing service.
**Cost** — Every version ever shipped stays supported by default and nothing retires without a negotiation.
**Repair** — Declare dates for what exists now, even retroactively, with a generous first window; a date can be extended.
**Prevention** — L16. Support period and EOL date are fields Supported requires before first release.

### Agent sprawl

**Symptom** — Forty per cent of last month's merged diffs were agent-authored; three touched the ledger. Nobody knows which agent.
**Mechanism** — Agents were adopted per-engineer with no autonomy envelope, so the ceiling on unattended change is the operator's credentials.
**Cost** — Attribution fails, review depth falls as volume rises, and the instability AI adoption correlates with in the 2025 DORA data lands on the riskiest paths.
**Repair** — Bind autonomy to the risk class: unattended at R0/R1, escalated at R2+, never at R4 (`fusion-flow`).
**Prevention** — L17, enforced by hooks and admission control rather than by prompt (`references/ai-in-sdlc.md`).

### Process by decree

**Symptom** — A life cycle was announced at an all-hands. Six months on, no gate has changed and two teams ignore it.
**Mechanism** — It was designed centrally against an imagined delivery system, not installed gate by gate against the measured one.
**Cost** — Theatre where it is watched, avoidance where it is not, and a durable belief that "process does not work here".
**Repair** — Measure the last 30 changes, install the most-violated gate, run it informational then blocking (`lifecycle-models.md`).
**Prevention** — A gate that never sent anything back is not a gate. Track return rates, delete the zeroes (`govern.md` §9).

### The eternal pilot

**Symptom** — The new pipeline has been "piloting" on two services for fourteen months; thirty are on the old one.
**Mechanism** — A pilot with no exit criterion has no forcing function, and running two systems is nobody's job.
**Cost** — Double maintenance, split expertise, and every cross-cutting improvement made twice — or once, inconsistently.
**Repair** — Set an exit criterion and a date. Migrate everything by it, or kill the pilot. There is no third option.
**Prevention** — Charter every pilot with a decision date and a named decider; past that date it escalates, never extends.

---

## Symptom → first thing to check

| Symptom                               | Check first                                  | Pattern                                     |
| ------------------------------------- | -------------------------------------------- | ------------------------------------------- |
| Trivial changes take weeks            | Ceremony cost per risk class                 | Ceremony inflation                          |
| Approvals are never refused           | The gate's rejection rate                    | The CAB queue · Process by decree           |
| Releases need specific people         | Can anyone else deploy from the pipeline?    | Release-day heroics                         |
| "It worked in staging"                | Image digests, staging vs production         | The staging that is nothing like production |
| A machine must never restart          | Can it be rebuilt from code?                 | Snowflake environment                       |
| Nobody can prove what is running      | Provenance and signature                     | The manual build that reached production    |
| Recovery took hours                   | Has this rollback ever been executed?        | Rollback theatre                            |
| Merges are frightening                | Branch age and commits behind trunk          | The long-lived branch                       |
| Deploys wait on marketing             | Is there a flag between deploy and exposure? | Deploy = release                            |
| Audit prep is a project               | Which controls emit evidence automatically   | Compliance archaeology                      |
| Alerts go to a dead channel           | Catalogue record: owner, SLO, runbook        | The orphaned service                        |
| Pages acknowledged, not read          | Pages per week that led to action            | Alert fatigue                               |
| The same incident twice               | Open actions from the first review           | The post-mortem that changed nothing        |
| Numbers improve, nothing feels better | Are paired metrics moving together?          | Metric theatre                              |
| A late finding cannot be fixed        | When was the threat model written?           | Security at the end                         |
| A CVE triggers a scramble             | Who owns it, and is there an SBOM?           | The dependency nobody owns                  |
| A key was found in a repo             | Rotation time, not removal time              | Secrets in the repo                         |
| Consumers break without warning       | Is the contract declared and verified?       | The unversioned API                         |
| Old versions cannot be retired        | Declared support and EOL dates               | Support cliff                               |
| Diffs nobody can attribute            | Which agent, envelope and reviewer?          | Agent sprawl                                |
| Two teams ignore the process          | Which gate has ever sent something back?     | Process by decree                           |
| Two pipelines, both maintained        | The pilot's exit criterion                   | The eternal pilot                           |

## Process problem or capability problem?

The same symptom has two repairs, and applying the wrong one is why process changes fail. **A process problem is a missing or misplaced rule; a capability problem is a missing skill, tool or capacity.** A gate added to a capability problem only queues work nobody can do.

| Symptom                  | Process problem if…                     | Capability problem if…                                         |
| ------------------------ | --------------------------------------- | -------------------------------------------------------------- |
| Changes break production | No gate stops untested changes          | Every gate ran and nobody could write the test that catches it |
| Releases are slow        | Approval latency dominates the timeline | The build takes 90 minutes and nobody knows how to shorten it  |
| Incidents recur          | Actions have no owner or date           | They are owned and the team lacks the depth to do them         |
| Specs are ambiguous      | No gate reads the spec before build     | Reviewers cannot tell a testable requirement from a wish       |

**The diagnostic.** Take the last three occurrences and ask: _did the rule exist, and was it followed?_

- **Rule absent** → process problem. Install the gate.
- **Rule present, not followed** → a different process problem: the rule is unenforceable, disagreed with, or costs more than the failure. Fix the rule, not the people.
- **Rule present, followed, failure anyway** → **capability problem.** Ceremony will not help. The repairs are training, tooling, hiring, an Enabling engagement (`govern.md` §4), or a smaller surface area.

The expensive mistake is reading the third case as the first. It adds a gate every quarter, grows the delivery system heavier without making it better, and makes _Process by decree_ inevitable next time.

Related: `lifecycle-models.md` (gates, risk classes, adoption), `quality-model.md` (fitness functions, overrides), `govern.md` (ownership, review loop), `references/metrics.md`, `references/ai-in-sdlc.md`.
