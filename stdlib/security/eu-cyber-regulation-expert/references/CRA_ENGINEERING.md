# CRA Engineering

Reference material for the `eu-cyber-regulation-expert` skill. See [SKILL.md](../SKILL.md).

> **Not legal advice.** Templates are starting points to adapt with counsel. Verify article
> references against Regulation (EU) 2024/2847 on EUR-Lex; no CRA harmonised standard was
> cited in the Official Journal as of 2026-10-08.

## Contents

1. What "done" looks like for a CRA-ready product
2. Annex I Part I — essential requirements as controls and tests
3. Annex I Part II — vulnerability handling as a PSIRT process
4. Reporting under Art. 14: what counts, who decides, what to send
5. SBOM pipeline (CycloneDX / SPDX)
6. VEX and security advisories
7. Template — Coordinated Vulnerability Disclosure policy
8. Template — `security.txt` (RFC 9116) and a checker
9. Template — support period and security update policy
10. Technical documentation (Annex VII) and EU declaration of conformity (Annex V)
11. Standards to use while harmonised standards are pending

---

## 1. What "Done" Looks Like

A product is CRA-ready when, for every release, the pipeline produces — without human
assembly — a signed artefact, its SBOM, its VEX/advisory data, the updated risk assessment
delta, and the test evidence; and when the organisation can take a vulnerability report
on a Saturday and file a 24 h early warning on Sunday. Documentation written once for an
auditor does not meet a 24 h clock.

## 2. Annex I Part I — Essential Requirements as Controls

| Req. | Requirement (paraphrased)                                                                                              | Control                                                                                                                                   | Verification                                |
| ---- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| 1    | Appropriate cybersecurity level based on risk                                                                          | Threat model per product (STRIDE over a data-flow diagram), risk assessment in the technical file                                         | Risk assessment reviewed each major release |
| 2(a) | Made available without known exploitable vulnerabilities                                                               | Release gate: no unmitigated vulnerability in CISA KEV or with reachable high EPSS; VEX for not-affected                                  | CI gate logs, VEX files                     |
| 2(b) | Secure-by-default configuration, with reset to original state                                                          | No default credentials (per-device secrets or forced set-up), unnecessary services off, factory reset                                     | Configuration baseline tests                |
| 2(c) | Vulnerabilities addressable via security updates, automatic by default with opt-out, notification of available updates | Signed update channel, automatic install by default, user opt-out, rollback protection                                                    | Update end-to-end test                      |
| 2(d) | Protection from unauthorised access, reporting possible unauthorised access                                            | Authentication, authorisation, rate limiting, lockout; security events emitted                                                            | Pen test, auth test suite                   |
| 2(e) | Confidentiality of stored, transmitted or processed data                                                               | TLS 1.3, encryption at rest with managed keys                                                                                             | Crypto inventory, TLS scan                  |
| 2(f) | Integrity of data, commands, programs and configuration; report corruption                                             | Signed firmware and configuration, secure boot, integrity checks                                                                          | Tamper tests                                |
| 2(g) | Data minimisation                                                                                                      | Telemetry allow-list, documented purposes                                                                                                 | Data-flow diagram review                    |
| 2(h) | Availability of essential functions, including resilience against DoS                                                  | Resource limits, graceful degradation                                                                                                     | Load and fuzz tests                         |
| 2(i) | Minimise negative impact on other devices or networks                                                                  | Egress limits, no open relays/reflectors                                                                                                  | Network behaviour tests                     |
| 2(j) | Limit attack surfaces, including external interfaces                                                                   | Disabled debug interfaces, minimal ports, least-privilege processes                                                                       | Attack-surface inventory                    |
| 2(k) | Reduce incident impact through exploitation mitigation                                                                 | Memory-safe languages for new parsers, sandboxing, ASLR/CFI, privilege separation                                                         | Hardening checklist per build               |
| 2(l) | Record and monitor relevant internal activity (security logging), with user opt-out                                    | Security event catalogue: authentication, privilege change, configuration change, update and integrity events, timestamped and structured | Log schema tests                            |
| 2(m) | Securely and easily remove all data and settings; secure data transfer to other products                               | Secure erase, export function                                                                                                             | Decommissioning test                        |

## 3. Annex I Part II — Vulnerability Handling as a PSIRT Process

| Part II item                                                                                                                            | Process step                                                                 | Internal target (suggested)           |
| --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------- |
| (1) Identify and document vulnerabilities and components; SBOM covering at least top-level dependencies                                 | SBOM per release, continuous SCA against the SBOM archive                    | SBOM on every release                 |
| (2) Address and remediate without delay; security fixes separate from feature updates where feasible                                    | Triage with CVSS 4.0 + EPSS + KEV + reachability; security-only patch branch | Critical exploited: days; high: weeks |
| (3) Regular tests and reviews                                                                                                           | SAST/DAST/fuzzing in CI, annual pen test                                     | Per release / yearly                  |
| (4) Publicly disclose fixed vulnerabilities once an update is available (description, affected products, impact, severity, remediation) | Security advisory (CSAF + human-readable page); delay only when justified    | Advisory with the fix                 |
| (5) Coordinated vulnerability disclosure policy in place and enforced                                                                   | Published CVD policy (template below)                                        | Reviewed yearly                       |
| (6) Facilitate sharing of information, provide a contact address                                                                        | `security.txt`, PSIRT mailbox with PGP key                                   | Acknowledge within 3 working days     |
| (7) Secure distribution of updates                                                                                                      | Signed updates, transparency log, staged rollout                             | Every update                          |
| (8) Disseminate patches without delay and free of charge, with advisories                                                               | Free security updates for the support period                                 | Throughout support period             |

## 4. Reporting Under Art. 14

**Actively exploited vulnerability** (Art. 3(42)): there is reliable evidence that a
malicious actor has exploited the vulnerability in a system without the owner's permission.
A public proof-of-concept alone is not exploitation; a customer's incident, a CSIRT
notification or a KEV listing generally is.

**Severe incident having an impact on the security of the product** (Art. 14(5)): it
negatively affects, or can affect, the product's ability to protect the availability,
authenticity, integrity or confidentiality of sensitive or important data or functions;
or it has led, or can lead, to the introduction or execution of malicious code in the
product or in users' systems (for example a compromised build or update server).

```
Report received / evidence of exploitation
        │
        ▼
PSIRT triage (< 4 h): is it our product? is exploitation reliable?
        │ yes → AWARENESS TIMESTAMP recorded (starts the clock)
        ▼
T+24 h  Early warning via ENISA Single Reporting Platform (member state of main establishment)
T+72 h  Vulnerability notification: product, nature of exploit, corrective measures, sensitivity
Fix     Mitigation or update available ──► inform users; publish advisory
Fix+14d Final report: description, severity, impact, malicious actor info if known, fix details
```

Use `scripts/reporting_clock.py --regime cra-vuln --aware … --fix-available …` to compute
the dates, and open SRP accounts before you need them (the platform has been live since
11 Sep 2026; ENISA's FAQ and the list of coordinating CSIRTs are on its site).

## 5. SBOM Pipeline

The CRA requires the SBOM to exist in a commonly used, machine-readable format covering at
least top-level dependencies; it must be in the technical documentation and given to
market surveillance authorities on request. Publishing it to users is optional (Annex II
lets you state where it can be accessed).

```bash
# Container image or directory, CycloneDX JSON (syft)
syft registry.acme.example/agent:5.4.2 -o cyclonedx-json=sbom/agent-5.4.2.cdx.json
syft ./ -o spdx-json=sbom/agent-5.4.2.spdx.json

# Python application environment, CycloneDX 1.7 (cyclonedx-py, tested with 7.5.0)
cyclonedx-py environment --spec-version 1.7 --output-format JSON \
  -o sbom/agent-5.4.2.cdx.json .venv/bin/python
```

Minimum quality bar (aligns with BSI TR-03183-2 expectations and NTIA minimum elements):
supplier, component name, version, unique identifier (purl/CPE), hash, dependency
relationships, licence, SBOM author and timestamp. Generate in CI from the build, not from
the source tree after the fact; sign it with the artefact; keep every release's SBOM — it
is how you answer "which shipped versions contain the vulnerable library?" within the 24 h
window. Back it with signed artefacts (Sigstore/cosign) and build provenance at
[SLSA v1.2](https://slsa.dev/spec/v1.2/) Build L2–L3 so the SBOM is tied to what actually shipped.

## 6. VEX and Security Advisories

- **VEX** (CycloneDX VEX, CSAF VEX profile or OpenVEX) states per vulnerability whether a
  product is `affected`, `not_affected` (with justification), `fixed` or
  `under_investigation`. It turns a scanner's 300 CVEs into the 3 that matter, and it is
  your evidence for Annex I 2(a).
- **Advisories**: publish a human page and a machine-readable **CSAF 2.0** document per
  fixed vulnerability (Part II (4)); advertise the CSAF provider metadata in `security.txt`.

## 7. Template — Coordinated Vulnerability Disclosure Policy

Aligned with ISO/IEC 29147:2018 (disclosure) and ISO/IEC 30111:2019 (handling).

```markdown
# ACME Coordinated Vulnerability Disclosure Policy

_Last reviewed: 2026-10-08 · Applies to: all ACME products and services listed at
https://acme.example/security/scope_

## Reporting

Report suspected vulnerabilities to **security@acme.example** (PGP key:
https://acme.example/.well-known/pgp-key.txt) or via https://acme.example/security/report.
Please include the affected product and version, a description, reproduction steps or a
proof of concept, and the impact you observed. Reports in English or French are welcome.

## What we commit to

- Acknowledge your report within **3 working days**.
- Give an initial assessment (validity, severity using CVSS v4.0) within **10 working days**.
- Keep you informed at least every **14 days** until resolution.
- Fix or mitigate according to severity and exploitation status, and publish an advisory
  (human-readable and CSAF) when a fix is available, crediting you if you wish.
- Request a CVE identifier for confirmed vulnerabilities.
- Where we have reliable evidence of active exploitation, we will notify the authorities
  as required by the EU Cyber Resilience Act; this may happen before public disclosure.

## Coordinated disclosure

We ask you to give us a reasonable period to remediate before public disclosure — by
default **90 days** from acknowledgement, adjusted together if a fix needs longer or if
the vulnerability is being actively exploited. If you believe we are not acting in good
faith, you may contact the CSIRT of our Member State of main establishment (France:
CERT-FR) for coordination.

## Safe harbour

We will not pursue legal action against researchers who, in good faith:

- stay within the scope above and avoid privacy violations, data destruction and service
  degradation;
- access only the data necessary to demonstrate the vulnerability and do not retain it;
- do not use social engineering, physical attacks or denial of service;
- give us the opportunity to remediate before disclosure.
  This policy does not authorise testing of third-party systems or of customer environments.

## Out of scope

Findings without demonstrated security impact (for example missing headers on static
pages, self-XSS, rate limits on non-sensitive endpoints), and vulnerabilities in
third-party products we do not control — report those to their maintainers.

## Upstream components

When we find a vulnerability in a third-party or open-source component we integrate, we
report it to its maintainer (CRA Art. 13(6)) and coordinate disclosure with them.
```

## 8. Template — `security.txt` (RFC 9116)

Serve at `https://<domain>/.well-known/security.txt` over HTTPS as `text/plain`; `Contact`
and `Expires` are required; renew `Expires` before it lapses (less than a year ahead is
recommended); sign it with an OpenPGP cleartext signature if you can. The `CSAF` field is
the one CSAF 2.0 registers to advertise provider metadata.

```text
# Security contact for ACME products and services.
# Policy: https://acme.example/security/cvd-policy
Contact: mailto:security@acme.example
Contact: https://acme.example/security/report
Expires: 2027-09-30T23:00:00.000Z
Encryption: https://acme.example/.well-known/pgp-key.txt
Acknowledgments: https://acme.example/security/hall-of-fame
Preferred-Languages: en, fr
Canonical: https://acme.example/.well-known/security.txt
Policy: https://acme.example/security/cvd-policy
CSAF: https://acme.example/.well-known/csaf/provider-metadata.json
```

A stdlib check suitable for CI (tested):

```python
"""Minimal RFC 9116 checks for a security.txt file (stdlib only)."""
import sys
from datetime import datetime, timedelta, timezone

KNOWN = {"acknowledgments", "canonical", "contact", "encryption", "expires",
         "hiring", "policy", "preferred-languages", "csaf"}


def check(text: str, now: datetime) -> list[str]:
    problems, fields = [], {}
    body = text
    if "-----BEGIN PGP SIGNED MESSAGE-----" in text:   # cleartext-signed: check the signed body
        body = text.split("\n\n", 1)[1].split("-----BEGIN PGP SIGNATURE-----")[0]
    for n, line in enumerate(body.splitlines(), 1):
        if not line.strip() or line.startswith("#"):
            continue
        name, sep, value = line.partition(":")
        if not sep or not value.startswith(" "):
            problems.append(f"line {n}: expected 'Field: value'")
            continue
        key = name.strip().lower()
        if key not in KNOWN:
            problems.append(f"line {n}: unregistered field {name!r} (allowed, but check spelling)")
        fields.setdefault(key, []).append(value.strip())
    if not fields.get("contact"):
        problems.append("Contact is required (RFC 9116 s2.5.3)")
    for uri in fields.get("contact", []) + fields.get("policy", []) + fields.get("encryption", []):
        if uri.startswith("http://"):
            problems.append(f"web URI must be https: {uri}")
    expires = fields.get("expires", [])
    if len(expires) != 1:
        problems.append("Expires must appear exactly once (RFC 9116 s2.5.5)")
    else:
        when = datetime.fromisoformat(expires[0].replace("Z", "+00:00"))
        if when <= now:
            problems.append(f"Expires {expires[0]} is in the past: the file is stale")
        elif when - now > timedelta(days=366):
            problems.append("Expires is more than a year ahead (RFC 9116 recommends less)")
    return problems


if __name__ == "__main__":
    issues = check(open(sys.argv[1], encoding="utf-8").read(), datetime.now(timezone.utc))
    print("\n".join(issues) or "security.txt OK")
    sys.exit(1 if issues else 0)
```

## 9. Template — Support Period and Security Update Policy

```markdown
# ACME Agent — Support Period and Security Update Policy

| Version line | Released   | End of security support | Notes |
| ------------ | ---------- | ----------------------- | ----- |
| 5.x          | 2026-03-01 | 2031-12-31              | LTS   |
| 4.x          | 2023-02-15 | 2027-06-30              |       |

- **Support period.** Each version line receives security updates until the date above,
  which is at least five years from the first release of the line unless the product's
  expected period of use is shorter (CRA Art. 13(8)). The end date is printed on the
  product page, in the documentation and at installation.
- **Free security updates.** Security updates are provided free of charge for the support
  period, separately from feature updates where technically feasible.
- **Automatic by default.** Security updates install automatically unless the
  administrator opts out; the product notifies administrators of available updates.
- **Availability.** Each security update remains downloadable for at least ten years after
  its release or until the end of the support period, whichever is longer (Art. 13(9)).
- **Integrity.** Updates are signed; the agent refuses unsigned or downgraded packages.
- **Advisories.** Every security update ships with an advisory (CSAF and web) describing
  the vulnerability, affected versions, severity and remediation.
- **End of support.** Customers are notified at least 12 months before end of support,
  with migration guidance.
```

Engineering consequences: signing keys and update infrastructure must outlive the longest
support period; build reproducibility for old branches must be preserved (pinned toolchains,
archived dependencies); the SBOM archive must cover every supported release.

## 10. Technical Documentation and EU Declaration of Conformity

**Technical documentation (Annex VII)** — keep for ten years after placing on the market or
for the support period, whichever is longer:

1. General description: intended purpose, versions affecting compliance, how it is made
   available, photographs/illustrations for hardware, user information (Annex II).
2. Design, development and production: system architecture showing how components build on
   or feed into each other and integrate into overall processing; vulnerability handling
   process incl. the SBOM, the CVD policy, the contact address and the update mechanism.
3. The cybersecurity risk assessment (Art. 13) and how Annex I Part I applies.
4. The support period determination and the information used for it.
5. Harmonised standards, common specifications or certification schemes applied — or the
   solutions adopted where none were applied.
6. Test reports demonstrating conformity with Annex I.
7. A copy of the EU declaration of conformity.
8. Where applicable, the SBOM (on reasoned request of a market surveillance authority).

**EU declaration of conformity (Annex V)** — product identification, manufacturer name and
address, sole-responsibility statement, object of the declaration, statement of conformity
with the CRA and other applicable Union law, references to standards/specifications/
certifications applied, notified body details where involved, additional information,
place and date of issue, signature. A **simplified** declaration (Annex VI) may accompany
the product with a URL to the full one.

**CE marking** — visible, legible, indelible on the product (or packaging/accompanying
documents/website for software), followed by the notified body's identification number
where one was involved.

## 11. Standards to Use While Harmonised Standards Are Pending

| Need                                       | Standard                                                     | Use                                          |
| ------------------------------------------ | ------------------------------------------------------------ | -------------------------------------------- |
| CVD and vulnerability handling             | ISO/IEC 29147:2018, ISO/IEC 30111:2019                       | PSIRT process and policy                     |
| Secure development lifecycle               | IEC 62443-4-1, NIST SP 800-218 (SSDF)                        | Process evidence for Annex I                 |
| Product security requirements (industrial) | IEC 62443-4-2                                                | Component requirements                       |
| Consumer IoT                               | ETSI EN 303 645                                              | Baseline for connected consumer products     |
| Radio equipment                            | EN 18031-1/-2/-3 (under the RED cybersecurity delegated act) | Radio products already under RED obligations |
| SBOM                                       | CycloneDX 1.7 (ECMA-424 for 1.6), SPDX 3.0, BSI TR-03183-2   | Format and content                           |
| Advisories / VEX                           | CSAF 2.0 (OASIS)                                             | Machine-readable advisories                  |

CRA harmonised standards are being produced under standardisation request M/606 by
CEN-CENELEC (JTC 13) and ETSI: horizontal standards (secure development, vulnerability
handling) and vertical, product-class standards. Public trackers report a 2026 amendment
moving the first horizontal deliverables to 31 Oct 2026 and the vertical ones to
31 Dec 2026; a standard gives presumption of conformity only once **cited in the Official
Journal**. Check the Commission's CRA standardisation page and the OJ before relying on
one — particularly for a Class I product whose module A route depends on it.
