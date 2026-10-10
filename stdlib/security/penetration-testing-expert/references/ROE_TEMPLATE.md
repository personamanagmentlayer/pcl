# Rules of Engagement & Scope Template

Reference material for the `penetration-testing-expert` skill. See [SKILL.md](../SKILL.md).

This is the document that makes an engagement lawful and bounded. It is signed by someone
with authority over the targets **before** any testing begins, and kept current for the whole
window. Copy, fill, sign, store with the engagement record.

---

## 1. Parties & authorisation

| Field                                                | Value |
| ---------------------------------------------------- | ----- |
| Client (legal entity)                                |       |
| Testing provider                                     |       |
| Authorising signatory (name, title)                  |       |
| Signatory confirms authority over all listed targets | ☐ Yes |
| Engagement reference / contract no.                  |       |
| Authorisation valid from → to                        |       |

> Where a target is hosted by a third party (cloud provider, SaaS, managed host), confirm the
> provider's testing policy is satisfied and any required notification is filed **before**
> start. Record the policy/ticket reference here.

## 2. Scope — in and out

**In scope** (test only these):

| Type (domain / IP range / app / API / AD forest / cloud account) | Identifier | Notes |
| ---------------------------------------------------------------- | ---------- | ----- |
|                                                                  |            |       |

**Explicitly out of scope** (never touch):

- Any host, domain, range or account not listed above.
- Third-party services, shared infrastructure, and upstream providers.
- (List specific exclusions: payment processors, prod databases, partner systems, …)

Maintain the in-scope identifiers as a machine-readable allowlist (`in-scope.txt`) that every
tool and script loads and enforces. Out-of-scope by default; a target is testable only if it
is on the list.

## 3. Knowledge level & test type

- ☐ Black box ☐ Grey box ☐ White box
- Credentials / accounts provided: **\_** (roles, how issued, how revoked at end)
- Source / documentation provided: **\_**

## 4. Permitted and forbidden techniques

| Technique                               | Permitted?                                        | Conditions                           |
| --------------------------------------- | ------------------------------------------------- | ------------------------------------ |
| Automated scanning (rate-limited)       | ☐                                                 | Max rate: \_\_\_ req/s               |
| Manual web/API testing                  | ☐                                                 |                                      |
| Controlled exploitation to prove impact | ☐                                                 | Stop at proof; no further escalation |
| Credential attacks (spraying, etc.)     | ☐                                                 | Lockout policy respected; no DoS     |
| Social engineering / phishing           | ☐                                                 | Only if separately scoped            |
| Physical testing                        | ☐                                                 | Only if separately scoped            |
| Denial-of-service / stress testing      | ☐ Usually NO                                      |                                      |
| Pivoting / lateral movement             | ☐                                                 | Within in-scope segment only         |
| Data exfiltration                       | ☐ NO — prove access with a single redacted record |

Default-forbidden unless ticked. Controlled exploitation means the minimum action needed to
demonstrate the finding; do not maximise access or persist.

## 5. Windows & constraints

- Permitted testing window(s): **\_** (dates, times, timezone)
- Change-freeze / blackout periods: **\_**
- Rate limits / concurrency caps: **\_**
- Production vs staging: **\_** (prefer staging where representative)

## 6. Data handling

- Evidence is captured with credentials/PII/card data redacted at capture time.
- Data pulled is minimised: a row count or one redacted record, never a dump.
- Storage: encrypted at rest, access-controlled, retained until **\_** then deleted.
- Evidence artefacts are hash-logged (SHA-256) on capture.

## 7. Communications & emergency contacts

| Role                     | Name | Contact (24/7) |
| ------------------------ | ---- | -------------- |
| Client technical contact |      |                |
| Client incident contact  |      |                |
| Provider lead tester     |      |                |

**Stop conditions.** Testing pauses immediately and the client is notified if: a target
becomes unstable, evidence of a pre-existing compromise is found, out-of-scope impact is
observed, or anything appears likely to affect availability. Record the trigger and the
notification time.

## 8. Deliverables & retest

- Report format and delivery channel (encrypted): **\_**
- Target delivery date: **\_**
- Retest included: ☐ Yes — window: **\_**

## 9. Legal & liability

- NDA in force: ☐ (reference: **\_**)
- Liability, indemnity and safe-harbour clauses reference the master agreement: **\_**
- The provider holds no residual access after the engagement closes.

---

**Signatures**

| Party                        | Name | Signature | Date |
| ---------------------------- | ---- | --------- | ---- |
| Client authorising signatory |      |           |      |
| Provider lead                |      |           |      |
