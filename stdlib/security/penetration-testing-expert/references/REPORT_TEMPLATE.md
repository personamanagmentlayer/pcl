# Penetration Test Report Template

Reference material for the `penetration-testing-expert` skill. See [SKILL.md](../SKILL.md).

The report is the deliverable. Write the executive summary for a business reader and the
findings for the developer who will fix them. Rank by real risk to the business, not by raw
CVSS. Every finding is reproducible, evidenced and actionable.

---

## 1. Executive summary

- **Engagement**: what was assessed, when, against which environment, at what knowledge level.
- **Overall posture**: one short paragraph a non-technical reader understands. State the
  shape of the risk (e.g. "access-control gaps allow one tenant to read another's data"),
  not a CVE list.
- **Headline numbers**: findings by severity.

| Severity | Count |
| -------- | ----- |
| Critical |       |
| High     |       |
| Medium   |       |
| Low      |       |
| Info     |       |

- **Top risks** (3-5 bullets, business framed) and the single most important remediation.

## 2. Scope & methodology

- **In scope**: the tested targets (from the RoE).
- **Out of scope / not tested**: explicitly, so the coverage claim is bounded.
- **Knowledge level**: black / grey / white box, and what was provided.
- **Methodology**: OWASP WSTG v4.2 (web), OWASP API Top 10:2023 (API), PTES / NIST SP 800-115
  (process). Note tools used.
- **Dates & windows**, and any constraints (rate limits, blackout periods, staging vs prod).
- **Limitations**: anything that reduced coverage (time, access, environment differences).

## 3. Findings

One entry per finding, highest risk first. Finding schema:

```
### [ID] <Short title>

- Severity:        <Critical|High|Medium|Low|Info>  (business-risk ranked)
- CVSS v4.0:       <score>  <full vector string>
- Prioritisation:  EPSS <pct>% . CISA KEV <yes/no> . reachable in this deployment <yes/no>
- Category:        <OWASP Top 10:2025 / API Top 10:2023 ref, CWE id>
- Affected:        <exact host / endpoint / parameter / object>
- Status:          <Open | Fixed | Partially fixed | Risk accepted>   (set at retest)

Description
  What the issue is and why it matters here, in this application's context.

Evidence
  Redacted request/response, screenshot, or log excerpt proving the finding.
  (Credentials/PII/card data masked. Artefact hash: sha256:...)

Reproduction
  1. ...
  2. ...
  (Exact, deterministic steps. A developer must be able to follow them.)

Impact
  What an attacker gains; the business consequence.

Remediation
  The specific change to make - code, config, or design - not "sanitise input".
  Reference the fix in the relevant standard where useful (ASVS 5.0 requirement, etc.).
```

Worked example (illustrative):

```
### [F-01] Broken object level authorization on invoice API (BOLA)

- Severity:        High
- CVSS v4.0:       8.2  CVSS:4.0/AV:N/AC:L/AT:N/PR:L/UI:N/VC:H/VI:N/VA:N/SC:N/SI:N/SA:N
- Prioritisation:  EPSS n/a (app-specific) . KEV no . reachable yes
- Category:        API1:2023 BOLA . A01:2025 Broken Access Control . CWE-639
- Affected:        GET /api/v1/invoices/{id}
- Status:          Open

Description
  An authenticated user can read invoices belonging to other tenants by changing {id}.
  Authorization is enforced at the route (valid session required) but not at the object.

Evidence
  As user A (tenant 7), GET /api/v1/invoices/40192 returned a 200 with tenant 12's invoice.
  Request/response captured, customer data redacted. (sha256:1f3a...)

Reproduction
  1. Authenticate as user A; capture the session token.
  2. Request GET /api/v1/invoices/40192 (an id outside tenant 7's range).
  3. Observe a 200 response containing another tenant's invoice.

Impact
  Cross-tenant disclosure of financial records for any guessable/enumerable invoice id.

Remediation
  Scope the query by tenant: fetch the invoice WHERE id = :id AND tenant_id = :caller_tenant,
  and return 404 (not 403) when it does not match. Do not rely on a post-fetch comparison.
```

## 4. Remediation roadmap

| Priority | Finding(s) | Fix type    | Effort | Owner |
| -------- | ---------- | ----------- | ------ | ----- |
| Now      |            | Quick win   |        |       |
| Next     |            | Structural  |        |       |
| Later    |            | Design/debt |        |       |

Separate quick configuration fixes from structural changes so the team can act immediately
on the former while planning the latter.

## 5. Appendices

- Full tool output (nmap, nuclei, httpx) as attachments.
- Complete evidence set (redacted), with artefact hashes.
- Out-of-scope observations worth noting (not findings; flagged for the client's awareness).
- Methodology checklist coverage (which WSTG/API categories were exercised).

## 6. Retest record

Completed after remediation. Re-run the reported findings against the same methodology.

| Finding | Original severity | Retest result                                       | Date |
| ------- | ----------------- | --------------------------------------------------- | ---- |
| F-01    | High              | Fixed / Partially fixed / Not fixed / Risk accepted |      |

A finding is not closed until the retest confirms it. "Risk accepted" requires a named
accepting owner and a recorded rationale.
