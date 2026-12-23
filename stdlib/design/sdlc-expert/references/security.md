# Security

_Read when placing security activities in the life cycle rather than at the end of it._

Versions and document numbers below were checked against a primary source and marked `(verified September 2026)`. `build-pipeline.md` owns the gate mechanics — where a job runs, what blocks a merge, how CI is wired. This file owns **which activity belongs to which phase, what it produces, and what the output is worth**. API-layer controls — OAuth 2.0/OIDC, token handling, the OWASP API Top 10 — belong to `api-design-expert` and are not re-taught here.

## 1. The framing rule

Security is not a phase. It is a set of activities distributed across the nine phases, each producing an artefact a gate can check. **A penetration test two weeks before launch is not a security activity; it is the symptom of not having done any.** By then the architecture is fixed, the threat model was never written, the data classification was never decided, and the only outcomes left are "ship anyway" and "slip".

Every activity below has an **owner, an output and a gate**. An activity with no output cannot be evidenced (L13); an output no gate reads is a document.

## 2. Security by phase

| Phase → gate              | Activity                                                                                                      | Owner                           | Produces                                                                        | Feeds                                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| **1 Intake → Committed**  | Data classification; risk class; "is this in regulated scope?"                                                | Service owner + security        | Risk class `R0`–`R4`, data classes, regulatory flags                            | L1, L2; `compliance.md`                                         |
| **2 Specify → Specified** | Abuse cases and security requirements alongside functional ones; ASVS level from the data classification (§3) | Product owner + security        | Security requirements as testable statements; ASVS level                        | `sdd-expert` — they are requirements, written like requirements |
| **3 Design → Designed**   | **Threat model** (§4); trust boundaries; authn/authz, key and tenancy design                                  | Designing engineer, facilitated | Accepted risks and mitigations, each with an owner; the diagram is a by-product | L14; the gate that most needs a human                           |
| **4 Build → Merged**      | Secure coding to the mandated patterns (§5); SAST, SCA, secret and IaC scanning in CI                         | Author + reviewer               | Scan results attached to the commit; a reviewed diff                            | L3, L13; `build-pipeline.md`                                    |
| **5 Verify → Releasable** | DAST against a deployed build; abuse-case tests; ASVS verification; fuzzing of parsers                        | Test owner                      | ASVS verification record; test results                                          | `tdd-expert` owns strategy; this owns coverage                  |
| **6 Release → Deployed**  | Admission verification of provenance and SBOM; change record; secrets only via the manager                    | Release owner                   | Signed release record (L9)                                                      | `supply-chain.md` §3.4, §7                                      |
| **7 Operate → Supported** | Detection and alerting; vulnerability triage SLA; patch cadence; access review                                | On-call + security              | Alert coverage, triage queue, VEX                                               | L12; `supply-chain.md` §6                                       |
| **8 Learn → Learned**     | Security post-incident review; control gap → backlog item                                                     | Incident owner                  | A change to a control, not a note (L15)                                         | `operate-learn.md`                                              |
| **9 Retire → Disposed**   | Credential revocation; deletion to the retention policy; DNS, certificate and dependency cleanup              | Service owner                   | Disposal record                                                                 | L16; `compliance.md` §8                                         |

**Two phases carry disproportionate weight.** Phase 3, because a threat model costs half a day and an unmodelled trust boundary costs a rewrite. Phase 9, because the most common unowned attack surface in any organisation is a service "turned off" three years ago that still holds a valid credential.

## 3. Two standards, two different jobs

Teams conflate these constantly, and the conflation is expensive: SAMM tells you whether your _programme_ is any good; ASVS tells you whether this _product_ is.

**OWASP SAMM** — the maturity model for the programme. Version 2.0 (released 31 January 2020, _verified September 2026_). Five business functions, three security practices each, three maturity levels per practice:

| Function       | Practices                                                                |
| -------------- | ------------------------------------------------------------------------ |
| Governance     | Strategy & Metrics · Policy & Compliance · Education & Guidance          |
| Design         | Threat Assessment · Security Requirements · Secure Architecture          |
| Implementation | Secure Build · Secure Deployment · Defect Management                     |
| Verification   | Architecture Assessment · Requirements-driven Testing · Security Testing |
| Operations     | Incident Management · Environment Management · Operational Management    |

Maturity levels are "ad-hoc, best-effort", "consistent, repeatable process that can be relied on", and "maximise effectiveness through continuous improvement" (_verified September 2026_, SAMM FAQ). Use SAMM once a year as an assessment, not a backlog: score honestly, pick **two** practices to move one level, ignore the rest.

**OWASP ASVS** — the verification standard for the product. **Version 5.0.0, May 2025**: roughly 350 requirements across 17 chapters, three levels (_verified September 2026_, ASVS 5.0 Preface). 5.0 rewrote requirements to emphasise preventing flaws rather than mandating implementations, and redefined the levels: **ASVS L1** is the first layer of defence and the entry point for adoption, **ASVS L2** a comprehensive view of standard security practice and the right level for most applications, **ASVS L3** advanced and high-assurance. (Write them with the prefix — a bare `L2` in this skill is an invariant, not a verification level.)

**The ASVS level is a function of the data classification, not of ambition.** An invoice service holding payment references, customer names and tax identifiers is ASVS L2 — not L1 because the team is busy, not L3 because someone wants to feel rigorous. Write the mapping once: public or synthetic data only → **ASVS L1** (R0–R1); customer PII, financial records, invoices, billing identifiers → **ASVS L2** (R2–R3); payment credentials, authentication secrets held for others, funds movement → **ASVS L3** (R3–R4).

A level chosen and never verified is worse than none — it creates a claim in a customer questionnaire that nobody can evidence.

## 4. Threat modelling at the Design gate

The method a normal team will actually run is the four-question one. Ninety minutes, the people building the thing, a whiteboard.

1. **What are we building?** One diagram, trust boundaries marked. Not an architecture document.
2. **What can go wrong?** STRIDE as the prompt list, applied per boundary crossing — **S**poofing, **T**ampering, **R**epudiation, **I**nformation disclosure, **D**enial of service, **E**levation of privilege. STRIDE is a checklist to stop you forgetting a category, not a taxonomy to classify into.
3. **What are we going to do about it?** For each credible threat: mitigate, accept, transfer, or eliminate.
4. **Did we do a good job?** Revisit at the end of the session and at the next re-run trigger.

**The output is a list of accepted risks and mitigations, each with a named owner and either a task ID or an expiry — not a diagram.** A threat model that produces only a diagram has produced documentation. Mitigations become requirements in `spec.md` (`sdd-expert`); accepted risks become entries in the risk register with the name of the person who accepted them.

**Re-run triggers** — any one of: a new trust boundary, a new data class, a new external integration, an authn/authz change, a tenancy model change, or an incident in this service. Calendar-driven re-runs produce theatre; trigger-driven ones produce findings.

| Risk class | Threat modelling                                                               |
| ---------- | ------------------------------------------------------------------------------ |
| R0         | Not required                                                                   |
| R1         | Required if a trust boundary changes                                           |
| R2         | Required at Design; re-run on trigger                                          |
| R3         | Required at Design, facilitated by someone outside the team; re-run on trigger |
| R4         | As R3, plus independent review of the model itself and sign-off recorded       |

## 5. Secure design patterns worth mandating

Each is one rule and the failure it prevents. Anything API-shaped — OAuth grant selection, token lifetimes, scope design, the OWASP API Top 10 — is `api-design-expert`'s, and duplicating it here would guarantee the two drift.

| Rule                                                                                                                                          | Prevents                                                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Authentication and session handling come from one vetted component; no service implements its own.                                            | Per-service session bugs, inconsistent logout, forever-tokens                                 |
| **Authorisation is checked at the object, not at the route.** `GET /invoices/{id}` must verify that _this_ principal may read _that_ invoice. | Broken object-level authorisation — the single most common serious finding in billing systems |
| Validate at the boundary against an allowlist schema; reject, do not sanitise.                                                                | Injection, mass assignment, type confusion                                                    |
| Encode at output, for the sink you are writing into.                                                                                          | XSS, log injection, CSV formula injection in exported invoices                                |
| **Use a vetted cryptographic library; never a primitive.** No custom padding, no custom KDF, no "we just need HMAC here".                     | The entire history of homegrown crypto                                                        |
| Secrets are issued by a secret manager, short-lived, never in repo, image, environment dump or log (**L11**).                                 | Credential leaks that outlive the person who made them                                        |
| Multi-tenancy isolation is enforced in the data layer (row-level or per-tenant schema), not in application code.                              | One missing `WHERE tenant_id = ?` disclosing another customer's invoices                      |
| Deny by default at every boundary — network, IAM, feature flag, admission.                                                                    | Silent over-permission that nobody notices until it is abused                                 |

### 5.1 Secret lifecycle (L11)

Storage is the easy part; the lifecycle is where teams fail. **Issue** short-lived workload-identity credentials rather than static keys wherever the platform allows. **Scope** to the narrowest resource set. **Rotate** on a schedule _and_ prove it by doing it — a rotation procedure never executed does not work. **Detect** with secret scanning on commits, on full history, and in build logs and image layers. **Revoke** at Retire (L16).

**The leaked-secret playbook**, in this order and not another:

1. **Revoke first**, not "investigate first". A revoked working credential costs an outage; an unrevoked one costs a breach.
2. Issue a replacement and restore service.
3. Determine exposure window and blast radius from the ledger (L9) and access logs.
4. Rewriting git history is **cleanup, not remediation** — assume anything pushed is public forever.
5. Post-incident review that changes a control (L15) — usually a scanner in a place it was not.

## 6. Tooling placement

| Tool                         | Finds                                                                                   | Cannot find                                                            | Where it runs                                                 | False-positive burden                        | Blocks?                                                             |
| ---------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------- |
| **Secret scanning**          | Committed credentials, tokens in build logs and image layers                            | Secrets held only in a runtime store it cannot see                     | Pre-commit hook + push protection + CI on full history        | Very low                                     | **Yes — block the push**                                            |
| **SCA**                      | Known-vulnerable dependencies, licence violations                                       | Vulnerabilities with no CVE; whether the path is reachable             | CI, from the lockfile; continuously against the SBOM          | Moderate; high without reachability analysis | Block on KEV and on new critical-with-a-path (`supply-chain.md` §6) |
| **SAST**                     | Injection, unsafe deserialisation, hard-coded crypto, taint flows                       | Business-logic flaws, authorisation errors, anything spanning services | CI on changed files; full scan nightly                        | High out of the box                          | **Warn only, except a small hand-picked rule set**                  |
| **IaC scanning**             | Public buckets, permissive security groups, unencrypted volumes, over-broad IAM         | Drift from what is actually deployed                                   | CI on the plan, plus continuous checks on live infrastructure | Low–moderate                                 | Yes, for a defined critical rule set                                |
| **Container/image scanning** | Vulnerable OS packages and base-image layers                                            | Application-layer flaws; vendored code                                 | On push to registry, and again continuously on stored digests | Moderate; heavy on base-image noise          | Block on critical-and-fixable; warn otherwise                       |
| **DAST**                     | What is actually exposed: missing headers, auth bypass on real routes, misconfiguration | Anything requiring a valid complex workflow it cannot drive            | Against a deployed build in Verify; scheduled against staging | Low count, high investigation cost each      | No — triage, do not block                                           |
| **IAST**                     | Runtime taint with the accuracy of SAST plus the context of DAST                        | Paths your tests never exercise — coverage _is_ the limit              | Instrumented integration test run                             | Low                                          | No                                                                  |
| **Fuzzing**                  | Crashes and memory-safety failures in parsers, deserialisers, protocol handlers         | Logic errors; anything with a narrow input surface                     | Continuous, out of band; seed corpus from real inputs         | Near zero (a crash is a crash)               | No — but a crash is a defect, not a finding                         |

Three rules matter more than the table. **Reachability changes everything for SCA** — without it you triage a list sorted by a number that does not describe your product; with it, the list typically shrinks by an order of magnitude. **Fuzz the invoice parsers**: anything accepting a file format, a bank statement, a remittance advice or an external webhook payload is a fuzzing target, and most billing platforms have three and fuzz none. **Continuous beats point-in-time** for SCA and image scanning — the artefact does not change, the world does; re-scan stored digests, not only at build (`supply-chain.md` §4.3).

## 7. The noise problem

**A scanner whose findings nobody triages is worse than no scanner.** It produces a compliance artefact ("we scan"), an ignored queue, and a reflex in every engineer to treat security output as background radiation — exactly the reflex you need absent on the day a finding is real. Two numbers govern adoption: **time-to-triage** and **the proportion of findings acted on**. If either is bad, turn the scanner _down_, not up.

**The baseline/ratchet technique**, for adopting a scanner on a codebase with ten years of history:

1. Run it once. Record every current finding as an accepted **baseline**, dated, with a one-line reason ("pre-existing, unassessed").
2. Gate on **findings not in the baseline** — only on what this change introduced.
3. The baseline is a debt register. It may never grow. Publish its size monthly.
4. Retire entries opportunistically: when a file is touched for other reasons, its baseline entries are resolved or re-justified.
5. Ratchet the rule set, never the volume: one rule at a time, each with a named owner who has agreed to triage it.

This turns an unwinnable 4,000-finding backlog into a winnable "don't make it worse" — the only version any team has ever completed.

## 8. Penetration testing and red teaming

A pen test is a **check on your controls**, not a substitute for them. Book it after the threat model and the ASVS verification, never instead of them. Cadence: none at R0–R1; every 24 months or on major architectural change at R2; annually plus on major architectural change at R3, scoped to authn/authz, tenancy isolation and admin paths; annually plus a scoped assumed-breach red-team exercise covering people and process at R4.

**Scoping is where the value is won or lost.** Give the tester credentials at every privilege level, the threat model, the API specification and the architecture. A black-box test of an authenticated billing system spends its budget rediscovering your login page. Ask explicitly for object-level authorisation testing across tenants — the finding class that matters most and the one a generic scope misses.

**What to do with the report**: every finding becomes a tracked item with an owner and a severity SLA, exactly like a vulnerability (`supply-chain.md` §6); every _accepted_ finding becomes a risk-register entry with a named accepter and an expiry. Then ask each one: **"why did our pipeline not catch this?"** That answer is the real deliverable, and it belongs in Phase 8 (L15).

## 9. Security in Operate

**Detection.** Minimum signal set for a service holding customer financial data: authentication failures by principal and by source; authorisation denials (a spike means someone is enumerating); privilege and role changes; secret-manager access outside the expected workload identities; egress to destinations not in the known set; and admin-path use. Each needs an alert with a runbook, or it is a dashboard nobody opens (L12).

**A security incident is not a reliability incident**, and running it on the reliability path causes real harm:

|                | Reliability incident           | Security incident                                                                                |
| -------------- | ------------------------------ | ------------------------------------------------------------------------------------------------ |
| First instinct | Restore service                | **Preserve evidence, then contain** — a restart can destroy the only forensic copy               |
| Communication  | Broad, fast, status page       | Narrow, need-to-know, out-of-band channel (the compromise may include your chat)                 |
| Roll back?     | Usually yes                    | Only after establishing what the attacker touched; rollback can reintroduce an exploited version |
| Extra clocks   | Your SLO                       | **Regulatory reporting** — CRA 24h/72h, GDPR 72h. `compliance.md` §3, §8                         |
| Review         | Blameless post-incident review | Same, plus a control change and, often, an external notification decision                        |

Declare the security path explicitly ("this is a security incident") — the ambiguity of running both at once is what loses evidence.

**Coordinated vulnerability disclosure.** Researchers will find things. Make it trivially easy for them to tell you, because the alternative is a tweet.

- **`/.well-known/security.txt`** per **RFC 9116**, _A File Format to Aid in Security Vulnerability Disclosure_ (_verified September 2026_), with at minimum `Contact:` and `Expires:`, plus `Policy:` and `Preferred-Languages:`.
- A monitored intake address that is not one person's inbox, with an acknowledgement SLA (**3 working days**).
- A published policy: what is in scope, what you promise (acknowledgement, progress updates, credit), what you ask (no data exfiltration, no denial of service, reasonable time before publication — **90 days** is the usual default), and an explicit safe-harbour statement.
- Process reference: **ISO/IEC 29147:2018** (vulnerability disclosure) and **ISO/IEC 30111:2019** (vulnerability handling processes); **ISO/IEC TR 5895:2022** covers multi-party coordinated disclosure (_all verified September 2026_; revisions of 29147 and 30111 are under way at ISO — check status before citing them in a policy).

If you place products on the EU market, disclosure intake is also a **regulatory** intake: an inbound report of an actively exploited vulnerability starts the CRA clock (`compliance.md` §3). Wire the two paths together before you need them.

## 10. The security gate checklist

Checks are implemented in `scripts/audit_sdlc.py`, group `security`. ● required ○ recommended — not expected.

| Check    | What it asserts                                                                                     | R0  | R1  | R2  | R3  | R4  |
| -------- | --------------------------------------------------------------------------------------------------- | --- | --- | --- | --- | --- |
| `SEC001` | Data classification and risk class recorded at Intake (L1)                                          | ●   | ●   | ●   | ●   | ●   |
| `SEC002` | Secret scanning enforced on push and on full history (L11)                                          | ●   | ●   | ●   | ●   | ●   |
| `SEC003` | No secret material in repo, image, manifest or log (L11)                                            | ●   | ●   | ●   | ●   | ●   |
| `SEC004` | SCA runs and its findings have an owner and an SLA                                                  | ○   | ●   | ●   | ●   | ●   |
| `SEC005` | ASVS level declared and consistent with the data classification                                     | —   | ○   | ●   | ●   | ●   |
| `SEC006` | Threat model exists, is current against the re-run triggers, and every accepted risk names an owner | —   | ○   | ●   | ●   | ●   |
| `SEC007` | Authorisation asserted at object level by at least one test per protected resource                  | —   | ○   | ●   | ●   | ●   |
| `SEC008` | IaC and image scanning gate on a defined critical rule set                                          | —   | ○   | ●   | ●   | ●   |
| `SEC009` | Security alerts exist with runbooks for the §9 minimum signal set (L12)                             | —   | ○   | ●   | ●   | ●   |
| `SEC010` | ASVS verification record for the declared level, dated this release cycle                           | —   | —   | ●   | ●   | ●   |
| `SEC011` | Penetration test within the §8 cadence; findings tracked or accepted with an expiry                 | —   | —   | ○   | ●   | ●   |
| `SEC012` | `security.txt` published, unexpired, intake monitored, CVD policy live                              | —   | ○   | ●   | ●   | ●   |
| `SEC013` | Fuzzing runs continuously against every external-input parser                                       | —   | —   | ○   | ●   | ●   |
| `SEC014` | Threat model independently reviewed; sign-off recorded                                              | —   | —   | —   | ○   | ●   |

**The one-line test for this whole file**: pick any control above and ask _where is its output, and which gate reads it?_ If the answer is "in a tool nobody has opened this quarter", you have a scanner, not a security programme.

Related: `supply-chain.md` (provenance, SBOM, dependency and vulnerability management), `build-pipeline.md` (gate mechanics and CI wiring), `compliance.md` (regulatory obligations and evidence), `operate-learn.md` (incident command and post-incident review), `quality-model.md` (Security as an ISO/IEC 25010 characteristic), `api-design-expert` (API authentication, authorisation and the OWASP API Top 10), `tdd-expert` (test strategy for the abuse cases named here).
