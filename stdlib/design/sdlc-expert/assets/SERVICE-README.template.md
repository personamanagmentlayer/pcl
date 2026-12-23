# <service-name> — service record

> **What this is.** The production ownership contract of **L12**: every service in production has
> an owner, an SLO, an alert and a runbook. `references/operate-learn.md` §1 expands that into the
> seven things that must exist **before first deploy, not after the first incident**.
>
> **Where it lives.** Beside the code, in the repository, machine-readable — not on a wiki page.
> The test: _can you answer "who owns this and what is its SLO?" with a query, for every service?_
> If not, ownership is a belief, not a fact, and beliefs do not survive reorganisations.
>
> **How to fill this in.** Replace every `<placeholder>` and delete the _italic_ guidance lines.
> Each row of section 1 is a **link, or a "no" with a date** — never a plan. `scripts/audit_sdlc.py`
> checks `OP001`, `OP015`, `RD013` against this file; it can see whether the rows exist, not
> whether they are true.
>
> **The two rows nobody writes voluntarily are 4 and 7.** Almost all of this document's value is
> in the runbook and the end-of-life date. Write them first.

---

## 1. The seven artefacts (L12)

|     | Artefact                   | Value                                                                                       | Last checked |
| --- | -------------------------- | ------------------------------------------------------------------------------------------- | ------------ |
| 1   | **Owner**                  | Team `<billing-platform>`; accountable person **`<name>`** _(a team is not an owner)_       | `<date>`     |
| 2   | **SLO**                    | `<invoice-issue-availability>` — `<99.5% over a rolling 28 days>` — `<slo/…yaml>`           | `<date>`     |
| 3   | **Alert**                  | `<monitoring/alerts/…yaml>` — symptom-based, routed to `<rota>`                             | `<date>`     |
| 4   | **Runbook**                | `<runbooks/…md>` — linked from every alert payload, not from a wiki index                   | `<date>`     |
| 5   | **On-call rotation**       | `<schedule id>`, `<7>` people, second tier `<escalation rota>`                              | `<date>`     |
| 6   | **Dashboard**              | `<link>` — golden signals, **deploy and flag-change markers**, dependencies                 | `<date>`     |
| 7   | **Support period and EOL** | Supported until **`<YYYY-MM-DD>`**; end-of-life **`<YYYY-MM-DD>`**; declared `<YYYY-MM-DD>` | `<date>`     |

_A "no" with a date is an acceptable answer here. "Planned" is not._

---

## 2. Purpose

_Two or three sentences. What this service is for, in the language of the business, not the
architecture. If you cannot say it without naming a framework, you do not own a service, you own
a deployment._

`<Issues invoices for closed billing periods, reconciles payments against them, and emits the
events the ledger consumes.>`

**Risk class (default)**: `<R2>` — _a default any change's own properties override upward._
**Data classification**: `<customer PII, financial records, billing identifiers, payment references>`
**ASVS level**: `<ASVS L2>` — _a function of the row above, not of ambition._

---

## 3. What breaks if this is down

> The section that decides your severity definitions, and the one every incident starts by
> guessing at. Write it while nothing is on fire.

| Who                            | What they see                                 | How bad                                           | Recovers by itself?                          |
| ------------------------------ | --------------------------------------------- | ------------------------------------------------- | -------------------------------------------- |
| `<Customers>`                  | `<No new invoices; no payment confirmations>` | `<Sev 1 during month-end close, Sev 2 otherwise>` | `<yes — issuance is idempotent and resumes>` |
| `<Finance>`                    | `<Revenue recognition stalls for the period>` | `<Sev 2>`                                         | `<yes>`                                      |
| `<Downstream: ledger-service>` | `<Queue grows; no data loss>`                 | `<Sev 3 under 30 min>`                            | `<yes, with a drain>`                        |

_Note the asymmetry that matters: `<at month-end close, volume is ~4x and the tolerable outage is
minutes rather than an hour>`._

---

## 4. Dependencies

| Dependency           | Kind       | Failure mode                  | Degraded behaviour                          | Owner                       |
| -------------------- | ---------- | ----------------------------- | ------------------------------------------- | --------------------------- |
| `<ledger-service>`   | _internal_ | `<invoices cannot be posted>` | `<queue and retry; alert after 10 min>`     | `<team>`                    |
| `<tax provider>`     | _external_ | `<rates unavailable>`         | `<serve last-known rates, flag for review>` | `<vendor + internal owner>` |
| `<payment provider>` | _external_ | `<reconciliation stalls>`     | `<kill switch `disable_payment_webhooks`>`  | `<team>`                    |

**Who depends on us**: `<ledger-service, the customer portal, the month-end close job>`
_Keep this list honest — it is the list you will need at retirement, and the one that will surprise
you if you write it then._

---

## 5. SLIs, SLOs and the error-budget policy

| SLI                    | Definition                              | Measured at           | Target    | Window           | Exclusions |
| ---------------------- | --------------------------------------- | --------------------- | --------- | ---------------- | ---------- |
| `<Issue availability>` | `<2xx within 2 s ÷ all issue requests>` | `<the load balancer>` | `<99.5%>` | `<28 d rolling>` | `<none>`   |

_Measure as close to the user as you can — the load balancer, not the application's view of
itself. Use a rolling window, or the budget resets on the first of the month and behaviour resets
with it. Exclude nothing without writing down why: excluding "planned maintenance" quietly
excludes the outages._

**Baseline the target came from**: `<99.2% over the 28 days to 2026-03-31, then set slightly
better>`. _Not aspirational, not a round number picked in a meeting._

**Budget at 99.5% over 28 days**: `<about 3 h 22 m>`.

### The policy — agreed in advance, in writing, while nothing was on fire

| Budget state                 | What happens                                                                      |
| ---------------------------- | --------------------------------------------------------------------------------- |
| > 50% left                   | `<Normal. Ship features; R0–R1 needs no extra ceremony>`                          |
| 10–50% left                  | `<Caution. Deploys go canary with analysis; risky migrations wait>`               |
| **Exhausted**                | `<Feature work stops. Only R0 fixes, security patches and reliability work ship>` |
| Exhausted twice in a quarter | `<Escalate to the accountable owner and re-derive the SLO>`                       |

**Last enforced**: `<2026-05-14>` — _an SLO with no consequence is a dashboard. If this says
"never", say so; it is the most useful line in the document._

_A budget never spent is also a finding: it means you are over-investing in reliability and
under-shipping. Consistently full budget is an invitation to take more risk, not a trophy._

---

## 6. Alerts and their runbooks

| Alert                          | Fires on                               | Severity | Runbook                   | Fired / actioned last 90 days |
| ------------------------------ | -------------------------------------- | -------- | ------------------------- | ----------------------------- |
| `<InvoiceIssueErrorRateHigh>`  | `<error ratio > 2% for 5 min>`         | _page_   | `<runbooks/…md>`          | `<4 / 4>`                     |
| `<InvoiceIssueBudgetFastBurn>` | `<burn rate > 14.4 over 1 h>`          | _page_   | `<runbooks/…md>`          | `<1 / 1>`                     |
| `<AuthFailureSpike>`           | `<auth failures by source > 20/5 min>` | _page_   | `<runbooks/security/…md>` | `<2 / 1>`                     |

_Alert on symptoms, not causes. High CPU with happy users is not an incident; low CPU with failing
users still is. Page only on user-visible or imminently user-visible conditions — everything else
is a ticket or a dashboard. **An alert nobody acts on is deleted**, not silenced and not routed to
a channel nobody reads: a muted alert is a control you still believe you have._

**Actionability review**: `<monthly>` · **last run** `<2026-08-05>` · **floor** `<50%>`
_Anything below the floor is repaired or removed._

---

## 7. Dashboards and observability

- **Primary dashboard**: `<link>` — golden signals, **with deploy and flag-change markers**.
  _The first question in every incident is "what changed?"; markers are the cheapest answer._
- **Instrumentation minimum**: rate, errors and duration per endpoint **and per dependency**, as
  histograms never means · saturation per bounded resource (connection pool, thread pool, queue
  depth, rate-limit headroom) · **business counters** (`<invoices issued, payments reconciled,
money moved>`) · deploy and flag markers.
  _The business counters catch the outage where every service is healthy and no invoices are
  being produced._
- **Correlation ids**: `<yes — every log line carries the trace context>`
- **Redaction**: `<layer in the logging library plus a CI check on the exception paths>`
  _No secrets and no personal data in logs, ever (L11). The leak is always in an exception handler
  someone added at 02:00._
- **Cardinality**: labels are bounded sets `<endpoint template, status class, region, version>`;
  identifiers live on traces and logs.

---

## 8. On-call and escalation

| Field                       | Value                                                                                        |
| --------------------------- | -------------------------------------------------------------------------------------------- |
| Rotation                    | `<schedule id>` · `<7>` people · `<one week>` shifts                                         |
| Second tier                 | `<escalation rota>` — used `<1.2>` times a month _(a tier that is never used is not a tier)_ |
| Compensation                | `<time off in lieu, one day per weekend shift>` _(not gratitude)_                            |
| Handover                    | `<runbooks/handover.md>`, **written**, completed at every rotation change                    |
| Escalation path             | `<on-call → escalation rota → named owner → Head of Engineering>`                            |
| Pages per shift (p50 / p90) | `<1 / 4>` _(more than about twice a week is an organisational defect no tool fixes)_         |

---

## 9. Capacity and cost

| Field                  | Value                                                      |
| ---------------------- | ---------------------------------------------------------- |
| Steady-state load      | `<40 rps; 140 rps at month-end close>`                     |
| Replicas / sizing      | `<12 replicas, 2 vCPU, 4 GiB>`                             |
| Known saturation point | `<the tax-provider connection pool at ~180 rps>`           |
| Latency at peak        | `<p50 90 ms · p99 380 ms>`                                 |
| Run cost               | `<≈ £4,100 / month>` _(the owner can state it within 20%)_ |
| Biggest cost driver    | `<egress to the payment provider>`                         |

---

## 10. Data classification, retention and disposal

| Data class                   | Where                   | Retention               | Basis                       | Disposal mechanism             |
| ---------------------------- | ----------------------- | ----------------------- | --------------------------- | ------------------------------ |
| `<Invoices, ledger entries>` | `<Postgres `invoices`>` | `<10 years>`            | `<tax obligation>`          | `<archive, controls intact>`   |
| `<Payment references>`       | `<Postgres `payments`>` | `<7 years>`             | `<financial record>`        | `<archive, then crypto-shred>` |
| `<Customer contact details>` | `<Postgres `accounts`>` | `<account life + 90 d>` | `<GDPR storage limitation>` | `<hard delete, verified>`      |
| `<Application logs>`         | `<log platform>`        | `<30 days>`             | `<operational>`             | `<platform policy>`            |

**Production data in lower environments**: `<no>` _(copying a production database into staging
copies real customers' data into an environment with weaker access control, wider access, no audit
trail and frequent resets — the commonest route to an avoidable disclosure. "We masked the names"
is not anonymisation.)_
**Synthetic data source**: `<tools/…>` — generated to production's _shape_: cardinality,
distribution, edge cases.

---

## 11. Support period, end of life and retirement (L16)

| Field                        | Value                                                                     |
| ---------------------------- | ------------------------------------------------------------------------- |
| First release                | `<YYYY-MM-DD>`                                                            |
| **Supported until**          | `<YYYY-MM-DD>`                                                            |
| **End of life**              | `<YYYY-MM-DD>`                                                            |
| Deprecation notice period    | `<180 days>`                                                              |
| Notice channels              | `<response headers, changelog, account contact>` _(not only a blog post)_ |
| Replacement                  | `<name, or "not yet designated">`                                         |
| Disposal record will live at | `<docs/compliance/disposals/>`                                            |

_Declared before the first release, not when someone wants the service gone. Declaring at the end
is how you discover three customers you did not know depended on it. Under the CRA a support
period is no less than five years unless the product's lifetime is shorter — confirm with counsel._

---

## 12. Change history of this record

| Date           | Change                                                            | By       |
| -------------- | ----------------------------------------------------------------- | -------- |
| `<2026-04-01>` | _Created at the production-readiness review, before first deploy_ | `<name>` |
| `<2026-06-11>` | _Added dependency-health panel after BILL-2304_                   | `<name>` |

_Decay test (`references/govern.md` §7): pick three services at random — is the rota current? If
this record is older than the last ownership change, it is fiction with a date on it._
