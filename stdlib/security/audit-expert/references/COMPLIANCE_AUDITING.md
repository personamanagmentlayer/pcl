# Compliance Auditing

Reference material for the `audit-expert` skill. See [SKILL.md](../SKILL.md).

Technical audits and code reviews produce evidence that compliance frameworks
consume. This file maps that evidence to ISO/IEC 27001:2022, SOC 2, PCI DSS
v4.0.1 and NIS2 so the same work serves several assessors. It deliberately stops
at the mapping: control design, attestation scoping, regulatory obligations and
deadlines are governed by each framework's primary text and its assessor.

| Framework     | Version (2026-10)                                                                                                                                    | Assessor and primary source                                             |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| ISO/IEC 27001 | 2022 (transition from 2013 ended 31 Oct 2025); controls in Annex A, guidance in ISO/IEC 27002:2022                                                   | Accredited certification body; ISO/IEC 27002:2022 control guidance      |
| SOC 2         | AICPA Trust Services Criteria 2017, revised points of focus 2022; Type I or Type II                                                                  | Licensed CPA firm; AICPA Trust Services Criteria (TSP section 100)      |
| PCI DSS       | v4.0.1; all future-dated requirements mandatory since 31 Mar 2025                                                                                    | — (this file)                                                           |
| NIS2          | Directive (EU) 2022/2555; Implementing Regulation (EU) 2024/2690 for digital providers; France: loi « Résilience » not yet promulgated as of 2026-10 | National competent authority (France: ANSSI); directive text on EUR-Lex |
| GDPR          | Regulation (EU) 2016/679, Art. 32 security of processing                                                                                             | Supervisory authority (France: CNIL); EDPB guidelines                   |

## What Assessors Look For

Every framework asks the same three questions, in different vocabulary:

1. **Is the control defined?** A policy or standard that says what must happen
   (for example "all releases of in-scope software undergo security review").
2. **Is it designed to work?** The process and tooling would achieve the
   objective if followed (Type I in SOC 2 terms).
3. **Did it operate?** Evidence over the period that it was followed every time,
   with exceptions explained (Type II; ISO surveillance; PCI per-release evidence).

A code review report answers question 3 for one point in time. To support a
period-based assessment, keep the **process evidence**: tickets showing reviews
happened per release, SAST/SCA results per build, findings tracked to closure
within the policy's timelines, and risk acceptances with approvers.

## Mapping Audit Activities to Controls

| Audit activity / evidence                                              | ISO/IEC 27001:2022 Annex A                                  | SOC 2 TSC    | PCI DSS v4.0.1                                | NIS2 Art. 21(2) |
| ---------------------------------------------------------------------- | ----------------------------------------------------------- | ------------ | --------------------------------------------- | --------------- |
| Secure development lifecycle defined and followed                      | 8.25 Secure development life cycle                          | CC8.1        | 6.2.1                                         | (e)             |
| Security requirements per application (ASVS level)                     | 8.26 Application security requirements                      | CC8.1        | 6.2.1                                         | (e)             |
| Secure architecture review, threat model                               | 8.27 Secure system architecture and engineering principles  | CC3.2, CC8.1 | 6.2.1                                         | (a), (e)        |
| Secure code review before release                                      | 8.28 Secure coding                                          | CC8.1        | 6.2.3, 6.2.3.1                                | (e)             |
| Attack-prevention techniques in code (injection, access control, etc.) | 8.28 Secure coding                                          | CC8.1        | 6.2.4                                         | (e)             |
| SAST, DAST, security testing in CI                                     | 8.29 Security testing in development and acceptance         | CC7.1, CC8.1 | 6.2.3, 6.2.4                                  | (e), (f)        |
| Vulnerability identification and risk ranking (CVSS, EPSS, KEV)        | 8.8 Management of technical vulnerabilities                 | CC7.1        | 6.3.1                                         | (e)             |
| Patch timelines met                                                    | 8.8                                                         | CC7.1        | 6.3.3 (critical/high within one month)        | (e)             |
| Inventory of bespoke software and third-party components (SBOM)        | 5.9 Inventory of information and other associated assets    | CC7.1        | 6.3.2                                         | (d), (e)        |
| Public-facing web application protection                               | 8.20 Networks security, 8.26                                | CC6.6        | 6.4.1, 6.4.2                                  | (e)             |
| Payment-page script control and tamper detection                       | 8.26, 8.16                                                  | CC7.1        | 6.4.3, 11.6.1                                 | —               |
| Configuration and hardening review                                     | 8.9 Configuration management                                | CC7.1        | 2.2                                           | (e), (g)        |
| Access-control and authentication review                               | 5.15, 8.2, 8.3, 8.5                                         | CC6.1–CC6.3  | 7, 8 (MFA 8.4)                                | (i), (j)        |
| Cryptography review                                                    | 8.24 Use of cryptography                                    | CC6.1, CC6.7 | 3, 4                                          | (h)             |
| Logging and alerting review                                            | 8.15 Logging, 8.16 Monitoring activities                    | CC7.2        | 10                                            | (b)             |
| Internal vulnerability scans, penetration tests                        | 8.8, 8.29                                                   | CC4.1, CC7.1 | 11.3, 11.4                                    | (f)             |
| Independent review of security                                         | 5.35 Independent review of information security             | CC4.1        | 11.4.1 (testers organisationally independent) | (f)             |
| Remediation tracking and deficiency reporting                          | 5.36 Compliance with policies, rules and standards          | CC4.2        | 6.3.1, 6.3.3                                  | (f)             |
| Protecting systems during the audit (rules of engagement)              | 8.34 Protection of information systems during audit testing | CC8.1        | 11.4.1 (methodology)                          | —               |
| Supplier and dependency risk                                           | 5.19–5.22                                                   | CC9.2        | 12.8                                          | (d)             |

ISO/IEC 27001 also requires an **internal audit programme** (clause 9.2) and
management review (clause 9.3): a security audit can be one input, provided the
auditor is independent of the area audited.

## Framework Notes for Technical Auditors

**ISO/IEC 27001:2022.** Certification audits sample evidence that Annex A
controls selected in the Statement of Applicability operate. Bring the code
review policy, a sample of reviewed releases, the vulnerability register with
remediation dates, and evidence that results feed risk treatment.

**SOC 2.** Type II reports cover a period (commonly 3–12 months). The service
auditor samples from populations (all production changes, all releases) — a
single annual code review rarely satisfies CC8.1 on its own; per-change review
evidence does. Control design and mapping: AICPA Trust Services Criteria (TSP section 100).

**PCI DSS v4.0.1.** Requirement 6.2.3 expects bespoke and custom software to be
reviewed before release to production, and 6.2.3.1 sets criteria for manual
reviews (reviewer other than the author, knowledgeable in code review, approved
by management before release). Requirement 6.2.4 lists attack classes the
engineering techniques must address; map findings to it. Requirement 6.4.2
(an automated solution in front of public-facing web applications) and 6.4.3 /
11.6.1 (payment-page scripts and tamper detection) became mandatory on
31 March 2025. Targeted risk analyses (12.3.1) justify the frequencies you
choose for periodic activities.

**NIS2.** Article 21(2)(e) requires security in acquisition, development and
maintenance including vulnerability handling and disclosure; (f) requires
procedures to assess the effectiveness of the measures, which is what an audit
evidences. Essential entities face supervisory audits (Art. 32). National
transposition differs; in France the transposing loi « Résilience » is still
before Parliament as of 2026-10, and ANSSI's ReCyF reference framework exists as
a working version. Reporting clocks (Art. 23): 24-hour early warning, 72-hour
incident notification, final report within one month.

**GDPR.** Article 32 requires a process for regularly testing, assessing and
evaluating the effectiveness of security measures. Audit evidence of access
control, encryption and logging around personal data supports it; if the audit
uncovers a personal-data breach, the controller must notify the supervisory
authority within 72 hours of becoming aware of it (Art. 33). DPIAs (Art. 35)
are a separate exercise.

**Cyber Resilience Act.** Manufacturers of products with digital elements must
report actively exploited vulnerabilities and severe incidents from
11 September 2026 (24-hour early warning, 72-hour notification). If an audit
finds an actively exploited vulnerability in such a product, flag the reporting
obligation to the manufacturer immediately: notifications go through ENISA's
Single Reporting Platform, with a final report within 14 days of a corrective
measure being available.

## Evidence Index Template

Keep one index per engagement so any assessor can trace a control to its
evidence without re-running the audit.

| Evidence ID | Description                                    | Source                  | Collected (UTC)   | SHA-256 | Controls supported                           |
| ----------- | ---------------------------------------------- | ----------------------- | ----------------- | ------- | -------------------------------------------- |
| EV-001      | Semgrep and CodeQL SARIF for commit `4f9c2e1`  | CI artefact, build 1832 | 2026-09-16T09:12Z | `3a7b…` | ISO 8.29 · CC8.1 · PCI 6.2.3 · NIS2 21(2)(e) |
| EV-002      | ASVS 5.0 L2 matrix, signed off                 | Audit workspace         | 2026-09-25T16:40Z | `91cd…` | ISO 8.26, 5.35 · CC4.1 · NIS2 21(2)(f)       |
| EV-003      | Remediation tracker export with retest results | Issue tracker           | 2026-10-08T08:00Z | `f02e…` | ISO 8.8, 5.36 · CC4.2 · PCI 6.3.1            |

## Anti-Patterns

- **Writing the audit to the framework instead of the risk** — a checklist pass on Annex A 8.28 with an unauthenticated SQL injection still in production.
- **One-off evidence for period-based attestations** — SOC 2 Type II and PCI need evidence that the control operated every time, not once.
- **Claiming compliance from a technical audit** — a code review supports certification evidence; it does not certify anything.
- **Treating draft or pending law as in force** — check transposition status (for example French NIS2 transposition) before stating obligations.

## Sources

- [ISO/IEC 27001:2022](https://www.iso.org/standard/27001) and [ISO/IEC 27002:2022](https://www.iso.org/standard/75652.html)
- [AICPA Trust Services Criteria](https://www.aicpa-cima.com/resources/download/2017-trust-services-criteria-with-revised-points-of-focus-2022)
- [PCI DSS v4.0.1 document library](https://www.pcisecuritystandards.org/document_library/)
- [NIS2 Directive (EU) 2022/2555](https://eur-lex.europa.eu/eli/dir/2022/2555/oj) and [Implementing Regulation (EU) 2024/2690](https://eur-lex.europa.eu/eli/reg_impl/2024/2690/oj)
- [Cyber Resilience Act, Regulation (EU) 2024/2847](https://eur-lex.europa.eu/eli/reg/2024/2847/oj)
- [GDPR, Regulation (EU) 2016/679](https://eur-lex.europa.eu/eli/reg/2016/679/oj)
