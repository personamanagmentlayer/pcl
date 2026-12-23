# Post-incident review — invoice issue timeouts, 2026-06-11

**Severity**: Sev 2 · **Duration of impact**: 47 minutes · **IC**: Wei Chen ·
**Comms**: Amara Osei · **Ops**: Tomas Lind

## Impact, against the SLO

4.1% of issue requests failed or exceeded 2 s between 09:14 and 10:01 UTC.
That consumed **38% of the 28-day error budget** for `invoice-issue-availability`
(3h22m total; 1h17m equivalent spent). Budget state moved from "normal" to "caution",
so deploys went canary-with-analysis for the following fortnight.

## Timeline

| Time (UTC) | Event                                                                                         |
| ---------- | --------------------------------------------------------------------------------------------- |
| 09:02      | Tax provider begins returning 5xx on ~8% of calls. No alert; below threshold                  |
| 09:14      | Connection pool saturates. `InvoiceIssueErrorRateHigh` fires. First signal                    |
| 09:16      | Wei Chen acknowledges, declares Sev 2, names Amara comms and Tomas ops                        |
| 09:21      | Ops confirms no deploy in the window — deploy markers on the dashboard answered it in seconds |
| 09:29      | Decision: flip `tax_engine_v2_readpath` to last-known rates. Wei Chen decides                 |
| 09:34      | Flag flipped. Error rate falls within 90 seconds                                              |
| 10:01      | Error rate at baseline for 25 minutes. Incident closed                                        |

## Contributing factors

- The tax-provider client had no per-dependency connection pool, so one slow dependency
  could exhaust the pool every other call shared.
- The 2 s timeout was longer than the pool's queue drain time, so slow calls queued
  rather than failing fast.
- Provider degradation below the 10% error threshold produced no signal at all.

## What went well

- Deploy markers on the dashboard answered "what changed?" in under a minute.
- The runbook's decision table named the flag flip; the responder did not improvise.
- The flag reversed impact in 90 seconds, which is what L7 buys.

## What was luck

- It was 09:14 on a Thursday, not 03:00 on a Sunday. The same incident on the night
  rotation would have met one person with no second pair of eyes.
- Month-end close was three weeks away. At close, volume is roughly 4x and the pool
  would have saturated in minutes rather than twelve.
- Wei Chen happened to have used this runbook two weeks earlier and remembered the flag.

## Counterfactual check

We deleted "if only the responder had checked the tax provider's status page first".
Replaced with a mechanism: a dependency-health panel on the primary dashboard, so
checking it is not a thing anyone has to remember.

## Actions

| #   | Action                                                                | Owner      | Due        | Tracking id |
| --- | --------------------------------------------------------------------- | ---------- | ---------- | ----------- |
| 1   | Per-dependency connection pool with a 2 s timeout and fail-fast queue | Wei Chen   | 2026-06-25 | BILL-2301   |
| 2   | Dependency-health panel on the invoice-service dashboard              | Tomas Lind | 2026-06-30 | BILL-2304   |
| 3   | Alert on dependency error ratio above 3%, ticket not page             | Tomas Lind | 2026-07-07 | BILL-2305   |
| 4   | Rehearse the flag flip on the night rotation's handover drill         | Amara Osei | 2026-07-31 | BILL-2311   |

_This review is not complete until each action exists in the backlog with its id.
All four were filed on 2026-06-11 and are visible in the same backlog as feature work._
