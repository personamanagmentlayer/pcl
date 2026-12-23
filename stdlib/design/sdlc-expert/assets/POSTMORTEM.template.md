# Post-incident review — <one-line description>, <YYYY-MM-DD>

> **The rule this document exists to enforce (L15): a post-incident review changes something, or
> it did not happen.** `references/operate-learn.md` §8 is the method. Five fields matter;
> everything else here is optional and can be deleted.
>
> **Blameless, in a specific sense** — not "we do not name people", but: _what made this action
> reasonable to that person, with the information, tools, pressure and training they had then?_
> A responder who restarted the wrong service saw a dashboard that made it the obvious candidate;
> the finding is the dashboard. Ask "how did this make sense at the time" and you get the systemic
> cause. Ask "why did you do that" and you get silence in the next incident.
>
> **This review is not complete until every action in section 8 exists in the backlog with an id**,
> in the same backlog as feature work. `scripts/audit_sdlc.py` check `OP013` looks for the five
> field headings and for an owner and a date; it cannot tell you whether the actions were done.
>
> **How to fill this in.** Replace every `<placeholder>`, delete the _italic_ guidance lines, and
> build the timeline **from logs and chat, not from memory**. Keep section 5 (_what was luck_) even
> when it feels empty — it is the section everyone skips and the one that names the gap the same
> incident at a worse hour would have exposed.

---

## Header

| Field                   | Value                                                                                                                     |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Incident id             | `<INC-2026-041>`                                                                                                          |
| Severity                | `<Sev 2>` _(by user impact and budget burn, never by how alarming it felt)_                                               |
| Service                 | `<invoice-service>`                                                                                                       |
| **Incident commander**  | `<name>` _(owns the response, not the fix — the IC does not debug)_                                                       |
| **Communications lead** | `<name>`                                                                                                                  |
| **Operations lead**     | `<name>` _(the only hands on the system, so the change log stays coherent)_                                               |
| First signal            | `<2026-06-11 09:02 UTC>` _(not the first page — the first signal)_                                                        |
| Mitigated               | `<09:34 UTC>`                                                                                                             |
| Resolved                | `<10:01 UTC>`                                                                                                             |
| Review held             | `<2026-06-13>` · Attendees `<names>`                                                                                      |
| Related change record   | `<change id / digest>`                                                                                                    |
| Was a rollback invoked? | `<no — mitigated by flag flip>`                                                                                           |
| Security incident?      | `<no>` _(if yes, evidence preservation preceded containment, and the regulatory clocks in `runbooks/security/…` applied)_ |

---

## 1. Impact, quantified against the SLO and the error budget

> Not "some customers were affected". A number, against the target you already agreed.

| Measure                                      | Value                                                                    |
| -------------------------------------------- | ------------------------------------------------------------------------ |
| Users or requests affected                   | `<4.1% of issue requests>`                                               |
| Duration of user-visible impact              | `<47 minutes>`                                                           |
| **Error budget consumed**                    | `<38% of the 28-day budget — 1 h 17 m of 3 h 22 m>`                      |
| **Budget state after**                       | `<moved from "normal" to "caution">`                                     |
| **Consequence that follows from the policy** | `<deploys go canary-with-analysis for the next fortnight>`               |
| Money, data or regulatory effect             | `<none — issuance is idempotent; no data lost; no personal-data breach>` |

### Latencies — the four numbers that say where to invest

|                                           | Value      | What it tells you                                        |
| ----------------------------------------- | ---------- | -------------------------------------------------------- |
| **Time to detect** (first signal → alert) | `<12 min>` | _Monitoring gap. 12 minutes of impact nobody knew about_ |
| **Time to acknowledge** (alert → human)   | `<2 min>`  | _Paging works_                                           |
| **Time to mitigate** (ack → impact stops) | `<18 min>` | _Runbook and decision quality_                           |
| **Time to resolve** (mitigate → closed)   | `<27 min>` | _Confidence, not impact_                                 |

_Detection latency is almost always the largest and almost always the least discussed._

---

## 2. Timeline

> From **first signal**, not first page. Built from logs, metrics and chat. Every decision and who
> made it. Times in UTC.

| Time      | Event                                                                                     | Source             |
| --------- | ----------------------------------------------------------------------------------------- | ------------------ |
| `<09:02>` | `<Tax provider begins returning 5xx on ~8% of calls. No alert — below threshold>`         | _provider metrics_ |
| `<09:14>` | `<Connection pool saturates. `InvoiceIssueErrorRateHigh` fires. First signal to a human>` | _alertmanager_     |
| `<09:16>` | `<`<name>` acknowledges, declares Sev 2, names comms and ops leads>`                      | _#incident-041_    |
| `<09:21>` | `<Ops confirms no deploy in the window — deploy markers answered it in seconds>`          | _dashboard_        |
| `<09:29>` | `<**Decision**: flip `<flag>`to the fallback path. Decided by`<name>`>`                   | _#incident-041_    |
| `<09:34>` | `<Flag flipped. Error rate falls within 90 seconds>`                                      | _metrics_          |
| `<10:01>` | `<Error rate at baseline for 25 minutes. Incident closed>`                                | _#incident-041_    |

---

## 3. Contributing factors

> **Plural, always.** A single root cause is almost always the last thing that moved, not the
> reason the system was fragile. Do not write "root cause" in this document.

1. `<The tax-provider client had no per-dependency connection pool, so one slow dependency could
exhaust the pool every other call shared.>`
2. `<The 2 s timeout was longer than the pool's queue drain time, so slow calls queued rather than
failing fast.>`
3. `<Provider degradation below the 10% error threshold produced no signal at all — the 12 minutes
of undetected impact.>`
4. `<The runbook's decision table was right, but the responder had to know which flag; there is no
dependency-health panel that would have pointed at it.>`

---

## 4. What went well

> Name it, or it does not survive the next refactor.

- `<Deploy markers on the dashboard answered "what changed?" in under a minute.>`
- `<The runbook's decision table named the flag flip; the responder did not improvise.>`
- `<The flag reversed impact in 90 seconds, which is exactly what separating deploy from release
buys (L7).>`

---

## 5. What was luck

> **The section everyone skips.** Luck names the gap that the same incident at a worse hour, a
> worse date or with a different person on call would have exposed. If this section is empty, you
> have not looked hard enough — every incident has some.

- `<It was 09:14 on a Thursday, not 03:00 on a Sunday. The night rotation would have met one
person with no second pair of eyes.>`
- `<Month-end close was three weeks away. At close, volume is ~4x and the pool would have
saturated in minutes rather than twelve.>`
- `<The responder happened to have used this runbook two weeks earlier and remembered the flag.>`
- `<The provider's degradation stopped on its own at 10:40. We never tested whether our fallback
holds for a multi-hour outage.>`

_Each line above is a finding about the system, not a comfort. Turn at least one into an action._

---

## 6. The counterfactual trap

> **"If only the engineer had checked the dashboard, this would not have happened."**
> Counterfactuals describe a world that did not occur and teach nothing about the one that did.
> They also feel like analysis, which is why they survive review.
>
> **Replace each with a mechanism**: _what would have made checking the dashboard unnecessary?_

| Counterfactual we deleted                                              | Mechanism that replaces it                                                                                   |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| _"If only the responder had checked the provider's status page first"_ | _A dependency-health panel on the primary dashboard, so checking it is not something anyone has to remember_ |
| _"If only someone had noticed the error rate at 09:02"_                | _An alert on dependency error ratio above 3% — a ticket, not a page_                                         |
| `<…>`                                                                  | `<…>`                                                                                                        |

---

## 7. Why did our pipeline not catch this?

> Ask it of every incident, and of every penetration-test and audit finding. **That answer is the
> real deliverable**, and it is what turns phase 8 back into phase 1.

`<Nothing in the pipeline models a slow dependency. The integration suite runs against a healthy
stub, so pool exhaustion under partial degradation is untested at every level. That is a test-
strategy gap, not a monitoring gap, and it is action 5.>`

---

## 8. Actions

> **An action item without an owner and a date is a wish.** Each one enters the **same backlog as
> feature work** with the incident id attached; overdue actions escalate to the accountable owner
> rather than being silently re-dated.
>
> **This review is not complete until every row below has a tracking id that exists.**

| #   | Action                                                                    | Type      | Owner    | Due            | Tracking id   | Exists in backlog? |
| --- | ------------------------------------------------------------------------- | --------- | -------- | -------------- | ------------- | ------------------ |
| 1   | `<Per-dependency connection pool with a 2 s timeout and fail-fast queue>` | _prevent_ | `<name>` | `<2026-06-25>` | `<BILL-2301>` | `<yes>`            |
| 2   | `<Dependency-health panel on the primary dashboard>`                      | _detect_  | `<name>` | `<2026-06-30>` | `<BILL-2304>` | `<yes>`            |
| 3   | `<Alert on dependency error ratio > 3% — ticket, not page>`               | _detect_  | `<name>` | `<2026-07-07>` | `<BILL-2305>` | `<yes>`            |
| 4   | `<Rehearse the flag flip on the night rotation's handover drill>`         | _respond_ | `<name>` | `<2026-07-31>` | `<BILL-2311>` | `<yes>`            |
| 5   | `<Integration test against a degraded dependency stub>`                   | _prevent_ | `<name>` | `<2026-07-15>` | `<BILL-2312>` | `<yes>`            |

_Action types worth distinguishing: **prevent** (it cannot happen again) · **detect** (we find out
sooner) · **respond** (we fix it faster) · **mitigate** (it hurts less). A review producing only
`detect` actions has not looked at the design._

---

## 9. Follow-up

- [ ] Every action above exists in the backlog with its id. _(The completion condition.)_
- [ ] The **control that changed** is named: `<the connection-pool design and the alert set>`.
      _A review that changed no control did not happen._
- [ ] Overdue-action share for this service is `<12%>`, escalating to `<name>`.
      _A team whose incident actions are 60% overdue is not learning, it is writing documents._
- [ ] If any action loosens a control, it carries a named accepter and an expiry.
- [ ] This review is linked from the change record and from the incident id, so the sample an
      auditor picks lands on it.
