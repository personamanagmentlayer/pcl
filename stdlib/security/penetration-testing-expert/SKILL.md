---
name: penetration-testing-expert
version: 2.0.0
description: >-
  Plan and run authorised penetration tests to a recognised methodology and report them so
  findings get fixed: rules of engagement and scope, OWASP WSTG, PTES, NIST SP 800-115, web
  and API testing (OWASP API Top 10 2023), network/AD and cloud testing at a methodology
  level, evidence handling, CVSS v4.0 scoring, reporting and retest. Use when the user mentions
  a pentest, penetration test, security assessment, rules of engagement, scope, WSTG, PTES,
  Burp, ZAP, nuclei, ffuf, httpx, nmap, BloodHound, a findings report or CVSS scoring. Offensive
  work here is always gated by written authorisation and scope.
category: security
license: Apache-2.0
tags:
  [
    pentest,
    penetration-testing,
    wstg,
    ptes,
    owasp-api,
    cvss,
    rules-of-engagement,
    reporting,
    security-assessment,
  ]
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(nmap:*, httpx:*, ffuf:*, nuclei:*, curl:*, python3:*, jq:*)
  - Grep
  - Glob
metadata:
  author: PCL Standard Library
  complexity: advanced
  updated: 2026-10
---

# Penetration Testing Expert

A penetration test is authorised, scoped, evidenced work that ends in a report someone
acts on — not an exercise in collecting shells. Two things separate a professional
engagement from trespass and from a useless deliverable: signed rules of engagement that
bound every action, and findings written so a developer can reproduce, understand the risk,
and fix them. Methodology and reporting are the craft; tools are interchangeable.

## Standards baseline (2026-10)

| Area               | Aligned to                                                     |
| ------------------ | -------------------------------------------------------------- |
| Web methodology    | OWASP WSTG v4.2 (stable); v5.0 in development, not released    |
| AppSec risk model  | OWASP Top 10:2025                                              |
| API risk model     | OWASP API Security Top 10:2023                                 |
| Process frameworks | PTES; NIST SP 800-115                                          |
| Scoring            | CVSS v4.0 (FIRST, Nov 2023); prioritise with EPSS + CISA KEV   |
| AD/cloud tooling   | BloodHound CE; ADCS review (Certipy-class); cloud provider IAM |

## Core Concepts

### Authorisation is the first control, not paperwork

No action is taken against a target without current written authorisation from someone with
the authority to grant it. The rules of engagement (RoE) and scope document is the contract
that makes the work lawful: it names the targets, the permitted techniques, the windows, the
excluded actions, and who to call when something breaks. If it is not in scope, it is not
tested — testing out of scope is the fastest way to turn an engagement into an incident.
See [ROE_TEMPLATE.md](references/ROE_TEMPLATE.md).

### Scope defines the test

| Knowledge level | Also called    | What the tester gets                                |
| --------------- | -------------- | --------------------------------------------------- |
| Black box       | zero-knowledge | Only the target identifier                          |
| Grey box        | partial        | Credentials, docs, or an architecture brief         |
| White box       | full-knowledge | Source, configs, design — highest coverage per hour |

Grey/white box finds more per day because recon time goes to testing instead of discovery.
Black box better simulates an external attacker's starting position. State which you are
doing and why in the report — it bounds the coverage claim.

### A finding is a reproducible, risk-rated, fixable statement

Every finding carries: what it is, where (exact endpoint/parameter/host), proof (request,
response, screenshot — redacted), the risk (CVSS v4.0 + business context), reproduction
steps, and remediation. A finding nobody can reproduce or act on is noise.

## Methodology

Run a recognised process end to end rather than improvising; it is what makes coverage
defensible and the retest meaningful.

| Framework           | Best for                       | Structure                                                                               |
| ------------------- | ------------------------------ | --------------------------------------------------------------------------------------- |
| **OWASP WSTG v4.2** | Web application testing        | 12 categories, ~objective checklist (info gathering → client-side)                      |
| **PTES**            | Full-scope engagements         | Pre-engagement → intel → threat model → vuln analysis → exploitation → post → reporting |
| **NIST SP 800-115** | Assessment planning/governance | Planning → discovery → attack → reporting; evidence & handling                          |

The common spine: **plan and authorise → reconnaissance → enumeration → vulnerability
analysis → validation (controlled exploitation) → post-exploitation assessment → reporting
→ retest.** Exploitation is to _prove_ impact to the minimum extent needed, not to maximise
access. Stop at proof; escalate further only when the RoE explicitly permits it.

## Web Application Testing (WSTG)

Work the WSTG categories as a checklist so coverage is systematic. The high-yield areas map
onto OWASP Top 10:2025:

| WSTG area                    | Maps to (Top 10:2025)                        |
| ---------------------------- | -------------------------------------------- |
| Authentication, Session      | A07 Authentication Failures                  |
| Authorization                | A01 Broken Access Control (incl. SSRF, IDOR) |
| Input validation (injection) | A05 Injection                                |
| Configuration & deployment   | A02 Security Misconfiguration                |
| Cryptography                 | A04 Cryptographic Failures                   |
| Business logic               | A06 Insecure Design                          |
| Error handling               | A10 Mishandling of Exceptional Conditions    |

The two most productive, least automatable tests are **access control** (request another
tenant's object with your own session — BOLA/IDOR) and **business logic** (replay, reorder
or skip steps in a multi-step flow). Scanners miss both because both require knowing what
_should_ be forbidden.

```bash
# Discovery and fingerprinting — scoped, rate-limited (see EXAMPLES.md for the scope guard)
httpx -l in-scope.txt -sc -title -tech-detect -rl 20 -o httpx.jsonl -json
ffuf -u https://TARGET/FUZZ -w words.txt -mc 200,204,301,302,401,403 -rate 20 -o ffuf.json
nuclei -l alive.txt -severity high,critical -rl 20 -o nuclei.jsonl -jsonl
```

Proxy the application traffic through **Burp Suite** or **OWASP ZAP** for manual testing:
map the attack surface, then test each parameter deliberately. Automated scanners triage;
the manual pass against auth, access control and logic is where the real findings are.

## API Testing (OWASP API Security Top 10:2023)

APIs fail differently from rendered apps — the client is untrusted and the object graph is
exposed directly.

| ID         | Category                                        | Test it by…                                              |
| ---------- | ----------------------------------------------- | -------------------------------------------------------- |
| API1:2023  | Broken Object Level Authorization (BOLA)        | Swapping IDs across accounts/tenants with your own token |
| API2:2023  | Broken Authentication                           | Token forgery, weak JWT validation, no expiry/rotation   |
| API3:2023  | Broken Object Property Level Authorization      | Mass assignment; reading fields you should not see       |
| API4:2023  | Unrestricted Resource Consumption               | Missing rate limits, large payloads, expensive queries   |
| API5:2023  | Broken Function Level Authorization             | Calling admin methods as a normal user                   |
| API6:2023  | Unrestricted Access to Sensitive Business Flows | Automating a flow meant for humans (e.g. bulk purchase)  |
| API7:2023  | Server Side Request Forgery                     | URL parameters that the server fetches                   |
| API8:2023  | Security Misconfiguration                       | Verbose errors, permissive CORS, missing headers         |
| API9:2023  | Improper Inventory Management                   | Shadow/old API versions, undocumented endpoints          |
| API10:2023 | Unsafe Consumption of APIs                      | Trusting a third-party API's data without validation     |

BOLA (API1) is the single most common serious API finding. Drive it from the specification:
enumerate every object-referencing endpoint from the OpenAPI/GraphQL schema, then attempt
each with a token that should not have access. See [EXAMPLES.md](references/EXAMPLES.md) for
a scoped BOLA-probing harness with a timeout, rate limit and in-scope allowlist guard.

## Network, Active Directory and Cloud (methodology level)

Within scope and within the RoE's permitted techniques:

**Network.** Enumerate with `nmap` (service/version detection, scoped and paced), confirm
exposure, and validate findings manually. Do not run intrusive NSE scripts or DoS-adjacent
checks without explicit RoE permission.

```bash
nmap -sV -sC -p- --max-rate 300 -oA nmap/full -iL in-scope-hosts.txt
```

**Active Directory.** Assessment is about _paths_, not single hosts: map the graph of
principals, groups, sessions and ACLs with **BloodHound CE** (collected via SharpHound) and
identify attack paths to high-value targets (Domain Admins, tier-0 assets). Review AD
Certificate Services for the known misconfiguration classes (ESC1–ESC16 family) using a
standard ADCS review tool (**Certipy**-class); report the vulnerable template/CA setting and
the path, not a ready-to-run escalation. Kerberoasting and credential-path analysis are
assessed to demonstrate exposure, then handed to the defenders with the remediation.

**Cloud.** Enumerate IAM for over-privilege and privilege-escalation paths, public storage,
exposed metadata/SSRF reachability, and key material in the wrong place. Use the provider's
own IAM analysis (Access Analyzer / Policy Simulator equivalents) plus a CSPM pass, and
report misconfigurations against the relevant CIS benchmark. Cloud infrastructure testing
almost always requires the account owner's explicit authorisation and provider notification
rules — confirm both are in the RoE.

> Depth on AD/cloud _exploitation_ is deliberately out of scope for this skill: it keeps to
> standard professional assessment practice and names tooling only. For the defensive baseline to
> report against, use the CIS Benchmarks (cloud, Kubernetes, Windows) and NIST SP 800-63B-4.

## Tooling

| Phase            | Tools                                                        |
| ---------------- | ------------------------------------------------------------ |
| Discovery        | `nmap`, `httpx`, `ffuf`, `subfinder`, `dnsx`                 |
| Web proxy/manual | Burp Suite, OWASP ZAP                                        |
| Templated checks | `nuclei` (community + custom templates)                      |
| AD / identity    | BloodHound CE (SharpHound), Certipy-class ADCS review        |
| Evidence         | request/response capture, screenshots, hash-logged artefacts |

Automated output is a starting point, not a finding. Every automated hit is manually
validated before it enters the report, and every tool is run inside the scope allowlist and
a rate limit — the engagement must not become the outage.

## Evidence Handling

- **Capture enough to reproduce**: the exact request and response, the timestamp, the host,
  and a screenshot where visual proof matters.
- **Redact at capture time.** Mask live credentials, tokens, PII and card data in evidence;
  you are testing access, not collecting the data.
- **Minimise data pulled.** Prove read access with a row count or a single redacted record,
  not a database dump.
- **Chain of custody**: store evidence encrypted, access-controlled, hashed, and delete it
  per the RoE's data-handling clause at the end of the engagement.
- **Log every action with a timestamp** so the client can correlate with their own telemetry
  and so nothing you did is later mistaken for an intrusion.

## Scoring with CVSS v4.0

CVSS v4.0 (FIRST, Nov 2023) replaces v3.1. Key changes: the Scope metric is gone, replaced
by separate **Vulnerable System** (VC/VI/VA) and **Subsequent System** (SC/SI/SA) impact; a
new **Attack Requirements (AT)** metric; **User Interaction** split into None/Passive/Active;
and a **Supplemental** group (e.g. Safety, Automatable). Always publish the vector string.

```
CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:N/SC:N/SI:N/SA:N
```

The nomenclature reflects what you scored: **CVSS-B** (Base only), **CVSS-BE** (Base +
Environmental), **CVSS-BTE** (Base + Threat + Environmental). A base score is a starting
point — prioritise remediation with **EPSS** (exploitation probability) and the **CISA KEV**
catalogue (known exploited), and with reachability in the client's actual deployment. "9.8
critical" on an unreachable code path outranks nothing; say so.

## Reporting

The report is the deliverable; everything before it is input. Structure per
[REPORT_TEMPLATE.md](references/REPORT_TEMPLATE.md):

1. **Executive summary** — risk posture in business terms, for non-technical readers.
2. **Scope & methodology** — what was and was not tested, knowledge level, dates, limits.
3. **Findings** — each with CVSS v4.0 vector, evidence, reproduction, remediation, ranked by
   risk to the business (not raw CVSS).
4. **Remediation roadmap** — quick wins vs structural fixes, with owners if known.
5. **Appendices** — raw tool output, full evidence, out-of-scope observations.

Write remediation a developer can act on: the specific change, not "sanitise input". Rank by
real risk — exploitability and exposure — so the team fixes the right things first.

## Retest

An engagement is not closed until fixes are verified. Retest only the reported findings
against the same methodology, record each as _fixed / partially fixed / not fixed / risk
accepted_, and issue a retest report or an updated status column. A finding marked fixed
without a retest is an assumption, not a result.

## Best Practices

- **Written authorisation and a signed RoE before any action**, kept current for the whole
  window.
- **Stay in scope, always.** Out-of-scope testing is an incident, whatever the intent.
- **Rate-limit and guard every tool with the scope allowlist** so the test never causes an
  outage or hits a third party.
- **Validate manually before reporting.** No raw scanner output in findings.
- **Minimise and redact data**; prove access without exfiltrating.
- **Score with CVSS v4.0 and publish the vector**; prioritise with EPSS + KEV + reachability.
- **Write for the fixer.** Reproduction steps and a concrete remediation per finding.
- **Retest and close the loop.**

## Anti-Patterns

- **Testing without, or beyond, written authorisation and scope.**
- **Reporting raw scanner output** as findings, unvalidated.
- **Exfiltrating or dumping data** when a single redacted record proves the point.
- **Loud, unthrottled scanning** against production in business hours with no RoE cover.
- **Running intrusive/DoS-adjacent checks or public exploits** not permitted by the RoE and
  not understood by the tester.
- **CVSS base score as the only priority signal**, ignoring exposure and exploitability.
- **Leaving tooling, accounts or artefacts behind** after the engagement.
- **A report with no reproduction steps or no actionable remediation.**
- **Closing findings without a retest.**

## Reference Documentation

- [Rules of Engagement template](references/ROE_TEMPLATE.md) — authorisation, scope,
  permitted/forbidden techniques, windows, emergency contacts, data handling.
- [Report template](references/REPORT_TEMPLATE.md) — executive summary through retest, with a
  finding schema and CVSS v4.0 field.
- [Examples](references/EXAMPLES.md) — scoped, rate-limited, authorisation-gated test scripts
  (recon, a safe SQLi/XSS detector, a BOLA probe) with timeouts and an in-scope allowlist
  guard. No weaponised payloads.

## Resources

- [OWASP Web Security Testing Guide](https://owasp.org/www-project-web-security-testing-guide/)
- [OWASP API Security Top 10](https://owasp.org/API-Security/editions/2023/en/0x00-header/)
- [PTES](http://www.pentest-standard.org/)
- [NIST SP 800-115](https://csrc.nist.gov/pubs/sp/800/115/final)
- [FIRST CVSS v4.0 specification & calculator](https://www.first.org/cvss/v4-0/)
- [EPSS](https://www.first.org/epss/) and [CISA KEV catalogue](https://www.cisa.gov/known-exploited-vulnerabilities-catalog)
