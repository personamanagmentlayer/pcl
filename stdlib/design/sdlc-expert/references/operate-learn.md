# Operate, Learn and Retire

_Read when a service is in production — SLOs, alerting, on-call, incidents, and the loop that turns
failures into changes._

Phases 7 → **Supported**, 8 → **Learned**, 9 → **Disposed**. This is where most of a system's life
happens and where most organisations have written nothing down. Worked example: the billing
platform's **invoice service**.

## 1. The ownership contract (L12)

**Every service in production has an owner, an SLO, an alert and a runbook.** Expanded into the
seven things that must exist _before_ first deploy, not after the first incident:

|     | Artefact                                                      | Fails without it                  |
| --- | ------------------------------------------------------------- | --------------------------------- |
| 1   | **Owner** — a named team and a named accountable person in it | Nobody is paged; nobody decides   |
| 2   | **SLO** — one or two, with an error budget (§2)               | No shared definition of "working" |
| 3   | **Alert** — symptom-based, actionable, routed (§4)            | Users are the monitoring          |
| 4   | **Runbook** — per alert, with the first five commands         | The responder improvises at 03:00 |
| 5   | **On-call rotation** — with a real escalation path            | The page reaches nobody           |
| 6   | **Dashboard** — golden signals, deploy markers, dependencies  | Diagnosis starts from zero        |
| 7   | **Support period and end-of-life date** (L16)                 | The service becomes immortal      |

The gate that checks them is the **production-readiness review**: short, evidence-based, before
first deploy — not a meeting about intentions. Each row is a link or a "no" with a date. Its value
is almost entirely in rows 4 and 7, the two nobody writes voluntarily.

Record all seven in a machine-readable catalogue entry beside the code, not a wiki page. The test:
_can you answer "who owns this and what is its SLO?" with a query, for every service?_ If not,
ownership is a belief, not a fact — and beliefs do not survive reorganisations.

## 2. SLIs and SLOs

**An SLI is a number the user would recognise as their experience.** CPU utilisation is not an SLI;
"the proportion of invoice-issue requests that succeed in under 2 seconds" is.

Pick from the four golden signals — **latency, traffic, errors, saturation** — and shape them into
the SLI menu that fits the workload:

| Workload         | SLI shape                              | Invoice-service example                                |
| ---------------- | -------------------------------------- | ------------------------------------------------------ |
| Request/response | good events ÷ valid events             | Issue requests 2xx within 2 s ÷ all issue requests     |
| Pipeline / batch | freshness, completeness, correctness   | Invoices generated within 30 min of period close ÷ due |
| Storage          | durability, availability, latency      | Reads served without error ÷ reads attempted           |
| Async / queue    | end-to-end latency of the unit of work | Payment webhook processed within 60 s of receipt       |

**Set the first SLO honestly: measure the current level, then set the target slightly better.** Not
aspirational, not a round number picked in a meeting. At 99.2% today, set 99.5%, not 99.99% — the
aspirational SLO burns its budget in week one, everybody learns to ignore it, and you have spent
your one chance to make a reliability target mean something. Raise it later, with the work that
earns it.

Three rules keep an SLO usable: measure **as close to the user as you can** (the load balancer, not
the application's view of itself); exclude nothing without writing down why (excluding "planned
maintenance" quietly excludes the outages); use a **rolling window** (28 days), or the budget resets
on the first of the month and behaviour resets with it.

Keep SLOs as code next to the service. OpenSLO gives a portable shape (_verified September 2026_:
`apiVersion: openslo/v1`; kinds `SLO`, `SLI`, `Service`, `DataSource`, `AlertPolicy`,
`AlertCondition`, `AlertNotificationTarget`):

```yaml
apiVersion: openslo/v1
kind: SLO
metadata: { name: invoice-issue-availability }
spec:
  service: invoice-service
  budgetingMethod: Occurrences
  timeWindow: [{ duration: 28d, isRolling: true }]
  objectives: [{ target: 0.995 }]
```

## 3. The error budget and the policy it drives

The error budget is the arithmetic complement of the SLO, and it is what makes a target a decision
instead of a wish. 99.5% over a rolling 28 days leaves **0.5% — about 3 hours 22 minutes** of
budget. That is the amount of unreliability the team has agreed to spend.

**An SLO with no consequence is a dashboard.** The consequence must be a rule the team agreed to in
advance, in writing, while nothing was on fire — because agreeing it during a breach is negotiation,
and delivery always wins a negotiation.

| Budget state                 | What happens — agreed in advance                                                                            |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------- |
| > 50% left                   | Normal. Ship features, take reasonable risks, R0–R1 needs no extra ceremony                                 |
| 10–50% left                  | Caution. Deploys go canary with analysis; risky migrations wait for the next window                         |
| **Exhausted**                | **Feature work stops** until the budget recovers. Only R0 fixes, security patches and reliability work ship |
| Exhausted twice in a quarter | The SLO or the architecture is wrong. Escalate to the accountable owner and re-derive from §2               |

The second-order effect is the point: a budget never spent means the team is over-investing in
reliability and under-shipping, which is also a finding. **Consistently full budget is an invitation
to take more risk**, not a trophy.

## 4. Alerting

Five rules, in priority order.

1. **Alert on symptoms, not causes.** "Invoice issue success rate below SLO" pages. "CPU above 80%"
   does not — high CPU with happy users is not an incident, and low CPU with failing users still is.
   Cause-based alerts multiply with your architecture; symptom-based alerts do not.
2. **Page only on user-visible or imminently user-visible conditions.** Everything else is a ticket
   or a dashboard. "Imminent" means a budget-burn rate that will exhaust the budget inside the
   response window — fast-burn pages, slow-burn tickets.
3. **Every page is actionable and has a runbook.** If the response is "wait and see", it was not a
   page. Link the runbook from the alert payload, not from a wiki index.
4. **An alert nobody acts on is deleted.** Not silenced, not routed to a channel nobody reads —
   deleted. A muted alert is a control you still believe you have.
5. **Review alerts on a cadence** (monthly is enough): for each, how many fired, how many were
   actioned, how many were false. Anything below ~50% actionable is repaired or removed.

**The maths of alert fatigue is unforgiving.** A rule evaluated every minute with a 0.1% chance of
firing spuriously produces about 1.4 false pages a day — over 500 a year, from one rule. Multiply by
fifty and the rotation's dominant experience of being paged is that nothing was wrong. Behaviour
adapts rationally: acknowledge, glance, dismiss — and the page that mattered arrives into that
habit. Rule 4 is not tidiness; it is why alerting keeps working at all.

## 5. Observability

The three signals are metrics, logs and traces; **traces are the join**, the thing that turns "the
error rate rose" and "here is a log line" into "this request, through these five services, spent 4
seconds waiting on the tax provider". Use OpenTelemetry semantic conventions so the fields mean the
same thing across services (1.44.0 current; _verified September 2026_).

**The instrumentation minimum**, below which diagnosis is guesswork:

- **Rate, errors and duration per endpoint and per dependency** — as a histogram, never a mean.
- **Saturation per bounded resource**: connection pool, thread pool, queue depth, disk, rate-limit
  headroom. Saturation is what turns a small latency rise into an outage.
- **Business-level counters**: invoices issued, invoices failed, payments reconciled, money moved.
  These catch the outage where every service is healthy and no invoices are being produced.
- **Deploy and flag-change markers** on every dashboard. The first question in every incident is
  "what changed?"; this is the cheapest possible answer.

**Structured logging.** Logs are events with fields, not sentences — `{"event":
"invoice.issue.failed", "invoice_id": …, "reason": "tax_provider_timeout"}`, not `"Failed to issue
invoice"`. Every line carries the **correlation id** from the trace context, so a customer complaint
becomes a query. **No secrets and no personal data in logs, ever (L11)** — not tokens, not card
numbers, not full request bodies from a payments API. Enforce with a redaction layer and a CI check,
because the leak is always in an exception handler someone added at 02:00.

**Cardinality discipline.** A metric label with unbounded values — customer id, invoice id, URL with
an id in the path — multiplies time series until the metrics backend falls over or the bill does.
Rule: labels are bounded sets (endpoint template, status class, region, version). High-cardinality
identifiers belong on traces and logs, which are indexed for exactly that.

## 6. On-call

Rotation design people can sustain: at least **six people** (fewer and the cycle is punishing, and
one absence breaks it); **a week per shift**; **a second tier that is actually used**;
**compensation that is real** — time off in lieu or payment, not gratitude.

A **handover** is a written artefact, not a conversation: what is degraded, what is suppressed and
until when, what is expected to fire, what changed this week, what the next shift must not be
surprised by. Handover by memory is how a known-degraded dependency becomes a surprise outage six
hours later.

Follow-the-sun removes night pages and is right where you genuinely have engineers in three regions
who each own the service. It costs context: three teams each see a third of the incidents, so
pattern recognition — "this looks like the thing from March" — degrades. Never adopt it to fix a
rotation that is too small; that makes three punishing rotations out of one.

**An unsustainable rotation is an organisational defect that no tooling fixes.** If the rotation
wakes people more than about twice a week, the answer is not a better paging tool, a smarter
escalation policy or an AI triage layer. It is fewer alerts (§4), a spent error budget stopping
feature work (§3), or more people. Buying a tool for this converts a visible staffing problem into
an invisible attrition problem.

## 7. Incident response

Severity is defined by **user impact and budget burn**, never by how alarming it feels:

| Sev   | Definition                                                             | Response                             |
| ----- | ---------------------------------------------------------------------- | ------------------------------------ |
| **1** | Broad user-visible failure, data loss or exposure, money moved wrongly | Page now, full roles, external comms |
| **2** | Significant degradation or a major feature down; budget burning fast   | Page, IC named, internal comms       |
| **3** | Minor or contained degradation; slow burn                              | Ticket in hours, no page             |

Three roles, and on a Sev 1 they are three different people:

- **Incident commander** — owns the response, not the fix: decides, delegates, keeps the timeline,
  calls the severity, ends the incident. **The IC does not debug.** The moment the commander is head
  down in a stack trace, nobody tracks who is doing what, nobody decides whether to roll back, and
  the incident acquires two uncoordinated investigations.
- **Communications lead** — owns the status page, the customer message and the internal update
  cadence, so responders are not interrupted to answer "any news?".
- **Operations lead** — the only hands on the system, so the change log stays coherent.

**Communication cadence**: every 30 minutes on Sev 1, every 60 on Sev 2, **even when there is
nothing new** — "still investigating, next update 14:30" is a complete and valuable update; silence
reads as chaos. Template: what users see · when it started · what we know · what we are doing · next
update time. Never a cause, never an ETA you cannot defend.

**Stabilise before you diagnose.** Restore service first — roll back, flip the flag, shed load, fail
over — then find out why. The instinct to understand before acting is correct in engineering and
expensive in an incident: every minute understanding is a minute of impact, and the evidence
(metrics, logs, traces, the artefact) is preserved anyway. One exception, stated so it is not
abused: when mitigation itself would destroy evidence or data — snapshot the corrupted database
before you restore over it.

## 8. Post-incident review (L15)

**A post-incident review changes something, or it did not happen.**

**Blameless, in a specific sense** — not "we do not name people", but _what made this action
reasonable to that person, with the information, tools, pressure and training they had then?_ A
responder who restarted the wrong service saw a dashboard that made it the obvious candidate; the
finding is the dashboard. Ask "how did this make sense at the time" and you get the systemic cause;
ask "why did you do that" and you get silence in the next incident.

Five fields that matter; everything else is optional:

1. **Timeline** — from first signal (not first page) to resolution, with the decisions and who made
   them. Built from logs and chat, not memory.
2. **Contributing factors** — plural, always. A single root cause is almost always the last thing
   that moved, not the reason the system was fragile.
3. **What went well** — the detection that worked, the runbook that was right. Naming it is how it
   survives the next refactor.
4. **What was luck** — the part nobody plans for and everybody skips. "The on-call engineer
   happened to have that dashboard open." "It was 14:00, not 03:00." Luck names the gap that the
   same incident at a worse hour would have exposed.
5. **Actions, each with an owner and a date.**

**The counterfactual trap**: "if only the engineer had checked the dashboard, this would not have
happened." Counterfactuals describe a world that did not occur and teach nothing about the one that
did. Replace each with a mechanism: _what would have made checking the dashboard unnecessary?_

**An action item without an owner and a date is a wish.** The loop that closes it: actions enter the
same backlog as feature work with the incident id attached; they are reviewed at a fixed cadence
with overdue counts visible; an overdue action escalates to the accountable owner rather than being
silently re-dated. **A team whose incident actions are 60% overdue is not learning, it is writing
documents.** Track completion rate as a metric (`references/metrics.md`).

## 9. The learn loop — phase 8 back into phase 1

Learning that does not re-enter intake evaporates. Three streams, all of which become demands at
phase 1 with an owner and a risk class (L1, L2):

| Source                        | Enters as                                                                                    | Prioritised against                                                         |
| ----------------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Incident actions (§8)         | A change whose origin is the incident id                                                     | Feature work, same backlog — never a separate "tech debt" list nobody funds |
| Debt and reliability findings | A change with the SLO or budget evidence attached                                            | Feature work, error-budget policy (§3) as tiebreaker                        |
| Outcome measurement           | Evidence that a capability did or did not meet its success criteria (`sdd-expert`, `SC-###`) | The roadmap — this is what kills features honestly                          |

The third is almost always missing. A capability shipped with a measurable success criterion and
never measured against it is a change nobody learned from — and that same measurement is what tells
you when to begin phase 9.

## 10. Retirement — phase 9 (L16)

**Support and end-of-life dates are declared before the first release**, not when someone wants the
service gone. Declaring at the end is how you discover three customers you did not know depended on
it.

1. **Declare at launch**: supported-until date, the deprecation policy, and how notice will be given.
   This goes in the release metadata (`references/release-deploy.md` §3) and the catalogue entry.
2. **Deprecation notice** — dated, naming the replacement and the migration path, delivered where
   consumers actually are (response headers, changelog, account contact), not only a blog post.
   `api-design-expert` owns the API-specific mechanics.
3. **Migration window** — long enough that a consumer on a quarterly release train can act, with
   usage telemetry showing who has not moved. Chase the named holdouts; the announcement is not a
   migration plan.
4. **Shut down in stages**: stop new signups → brownout (scheduled short outages that surface the
   dependents monitoring never found) → read-only → off → artefacts archived.
5. **Dispose of the data**, knowing the law first. For a billing system this is the constrained
   step: retention obligations for financial and tax records commonly run to years, so "delete
   everything" can itself be a breach. Classify, apply the retention rule per class, delete what may
   go, archive what must stay with its access controls intact — and remember backups and analytics
   copies, which is where "deleted" data survives.
6. **Record the disposal**: what was deleted, what was retained and under which obligation, when,
   by whom, verified how. Without that record you cannot answer an erasure request or an audit
   about a system that no longer exists — and both questions will be asked.

## 11. Operate and learn audit checklist

Each maps to a check in `scripts/audit_sdlc.py --group operate`; a "no" is a finding with its
invariant.

| ID      | Question                                                                       | Invariant |
| ------- | ------------------------------------------------------------------------------ | --------- |
| `OP001` | All seven artefacts of §1 present and queryable from a catalogue?              | L12       |
| `OP002` | Every SLI measured close to the user, rolling window, exclusions written down? | L14       |
| `OP003` | First SLO set from measurement rather than aspiration?                         | L14       |
| `OP004` | A written error-budget policy saying what stops when the budget is gone?       | L14       |
| `OP005` | Has it ever actually stopped feature work — or is it a dashboard?              | L14, L15  |
| `OP006` | Every page actionable, with a runbook linked from the alert payload?           | L12       |
| `OP007` | Alert actionability reviewed on a cadence, sub-50% rules repaired or deleted?  | L12       |
| `OP008` | Deploy and flag-change markers on the primary dashboards?                      | L9        |
| `OP009` | Logs carrying correlation ids and provably no secrets or personal data?        | L11       |
| `OP010` | Metric labels bounded sets, identifiers on traces instead?                     | L14       |
| `OP011` | Rotation ≥ 6 people, second tier used, real compensation, written handover?    | L12       |
| `OP012` | Three incident roles named and separate at Sev 1, the IC not debugging?        | L15       |
| `OP013` | Every incident reviewed with the five fields, actions owned and dated?         | L15       |
| `OP014` | What share of incident actions is overdue, and who is escalated to?            | L15       |
| `OP015` | Support and end-of-life dates declared before first release, per service?      | L16       |
| `OP016` | A disposal record per retired service, naming what was retained and why?       | L16       |

Related: `references/release-deploy.md` (change records, rollback, environments),
`references/metrics.md` (what to measure, and what it may decide), `references/quality-model.md`
(quality attributes and their measurement), `references/compliance.md` (evidence, retention,
erasure), `references/lifecycle-models.md` (phases, gates, risk classes).
