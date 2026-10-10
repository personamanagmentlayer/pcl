# STRIDE Catalogue

Reference material for the `threat-modeling-expert` skill. See [SKILL.md](../SKILL.md).

A starting catalogue of threats and controls per DFD element type. Use it to prompt the
team, never as the model itself: copy a threat only after rewriting it as \*actor + action

- asset + impact\* for your system. ASVS references use the version-pinned form
  `v5.0.0-<chapter>.<section>.<requirement>`; a bare `V<n>.<m>` points at a whole section
  when no single requirement fits.

## Contents

- [External entity](#external-entity) — S, R
- [Process](#process) — S, T, R, I, D, E
- [Data store](#data-store) — T, I, D (+ R for logs)
- [Data flow](#data-flow) — T, I, D
- [Trust-boundary crossings](#trust-boundary-crossings)
- [LLM and agent components](#llm-and-agent-components)
- [LINDDUN prompts per element](#linddun-prompts-per-element)

---

## External Entity

People, partner systems, browsers, mobile apps, third-party APIs — anything you do not
run. You cannot fix the entity; you control how much you believe it.

| STRIDE | Typical threat                               | Example                                | Controls                                                                  | ASVS 5.0                         |
| ------ | -------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------- | -------------------------------- |
| S      | Credential stuffing, phishing, session theft | Attacker logs in with leaked passwords | Phishing-resistant MFA (passkeys), rate limiting, breached-password check | `v5.0.0-6.3.1`, V6.5, V6.2       |
| S      | Partner/system impersonation                 | Forged webhook claims to be the PSP    | Per-message signature + timestamp + idempotency key; mTLS for B2B         | `v5.0.0-4.1.5`, `v5.0.0-12.3.5`  |
| S      | IdP confusion in multi-IdP login             | Same email at two IdPs merges accounts | Bind identity to (issuer, subject), never email alone                     | `v5.0.0-6.8.1`, `v5.0.0-10.3.3`  |
| R      | User denies an action                        | "I never approved that transfer"       | Signed/attributable security events, step-up auth on high-value actions   | `v5.0.0-16.2.1`, `v5.0.0-16.3.1` |
| R      | Partner denies sending a message             | PSP disputes a confirmation            | Store raw signed payloads and verification result                         | `v5.0.0-16.2.1`                  |

**Questions to ask:** How does the entity prove who it is? What is the weakest credential
path (recovery, support desk, API key)? What evidence would settle a dispute?

---

## Process

Your code: services, functions, workers, jobs, model-serving endpoints. All six
categories apply.

| STRIDE | Typical threat                                 | Example                                          | Controls                                                                  | ASVS 5.0                                          |
| ------ | ---------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------- | ------------------------------------------------- |
| S      | Caller identity not verified on internal calls | Worker trusts any message on the queue           | Service authentication (mTLS, workload identity), per-service credentials | `v5.0.0-13.2.1`, `v5.0.0-12.3.5`                  |
| S      | Token accepted for wrong audience              | Token minted for API A used at API B             | Validate signature, `iss`, `aud`, `exp`                                   | `v5.0.0-9.1.1`, `v5.0.0-10.3.1`                   |
| T      | Injection (SQL, OS command, template, LDAP)    | Search filter concatenated into SQL              | Parameterised queries, no shell, safe templating                          | `v5.0.0-1.2.4`, `v5.0.0-1.2.5`, `v5.0.0-1.3.7`    |
| T      | Business-logic manipulation                    | Skipping a checkout step, negative quantities    | Server-side step order, limits, transactions                              | `v5.0.0-2.3.1`, `v5.0.0-2.3.2`, `v5.0.0-2.3.3`    |
| T      | Mass assignment                                | `role=admin` in a profile update                 | Allowlist writable fields per action                                      | `v5.0.0-15.3.3`                                   |
| T      | Unsafe deserialisation / parser abuse          | XXE, pickle, YAML object tags                    | Data-only formats, restrictive parsers                                    | `v5.0.0-1.5.1`, V1.5                              |
| R      | Missing or forgeable audit trail               | Admin action not logged                          | Security events with who/what/when/where, UTC timestamps                  | `v5.0.0-16.2.1`, `v5.0.0-16.2.2`, `v5.0.0-16.3.2` |
| I      | Over-broad responses                           | API returns whole user object incl. hash         | Response field allowlist (DTOs)                                           | `v5.0.0-15.3.1`                                   |
| I      | Error and debug leakage                        | Stack trace with connection string               | Generic errors, debug off in production                                   | `v5.0.0-16.5.1`, `v5.0.0-13.4.2`                  |
| I      | SSRF reaching metadata or internal services    | PDF renderer fetches `169.254.169.254`           | Egress allowlist, no redirects, block private ranges                      | `v5.0.0-1.3.6`, `v5.0.0-13.2.4`, `v5.0.0-15.3.2`  |
| D      | Resource exhaustion                            | Expensive report endpoint hammered               | Rate limits, quotas, timeouts, documented costly operations               | `v5.0.0-2.4.1`, `v5.0.0-15.1.3`, `v5.0.0-15.2.2`  |
| D      | Fail-open on dependency failure                | Payment marked complete when validator times out | Fail closed, circuit breakers                                             | `v5.0.0-16.5.2`, `v5.0.0-16.5.3`                  |
| E      | Broken object-level authorisation (BOLA/IDOR)  | `/invoices/{id}` returns any invoice             | Query scoped to caller; deny by default                                   | `v5.0.0-8.2.2`, `v5.0.0-8.3.1`                    |
| E      | Function-level authorisation missing           | Non-admin calls admin endpoint                   | Central policy decision per operation                                     | `v5.0.0-8.2.1`, `v5.0.0-8.1.1`                    |
| E      | Cross-tenant access                            | Tenant ID from request body                      | Tenant from token; database row-level security                            | `v5.0.0-8.4.1`                                    |
| E      | Process runs with excess privilege             | Web app connects to DB as owner                  | Least-privilege service accounts                                          | `v5.0.0-13.2.2`                                   |

**Questions to ask:** What does this process trust that it did not verify? What is the
most expensive thing an anonymous caller can make it do? What happens when its
dependencies fail?

---

## Data Store

Databases, caches, object storage, queues at rest, file shares, vector stores, logs.

| STRIDE | Typical threat                                       | Example                                      | Controls                                                                | ASVS 5.0                         |
| ------ | ---------------------------------------------------- | -------------------------------------------- | ----------------------------------------------------------------------- | -------------------------------- |
| T      | Unauthorised modification                            | Compromised service rewrites prices          | Least-privilege roles per service, integrity checks on critical records | `v5.0.0-13.2.2`, V14.2           |
| T / R  | Log tampering or deletion (stores with `holds_logs`) | Attacker clears audit table                  | Ship logs to a separate, append-only system                             | `v5.0.0-16.4.2`, `v5.0.0-16.4.3` |
| I      | Exfiltration via leaked credentials                  | DB password in a repo                        | Secrets manager, rotation, workload identity                            | `v5.0.0-13.3.1`, `v5.0.0-13.3.4` |
| I      | Unclassified sensitive data                          | Base64 "encoded" tokens stored as plain data | Data classification and protection levels                               | `v5.0.0-14.1.1`, `v5.0.0-14.2.4` |
| I      | Sensitive data cached where it should not be         | PII in a shared cache or CDN                 | Cache controls, purge after use                                         | `v5.0.0-14.2.2`                  |
| I      | Uploaded file executed or path-traversed             | Web shell in uploads directory               | Store outside webroot, generated names                                  | `v5.0.0-5.3.1`, `v5.0.0-5.3.2`   |
| D      | Storage exhaustion                                   | Unlimited upload size or log volume          | Size limits, quotas, back-pressure                                      | `v5.0.0-5.2.1`, `v5.0.0-16.5.2`  |
| D      | Ransomware / destructive deletion                    | Admin credential wipes tables                | Immutable backups, restore tests, separate backup credentials           | V14.2 (+ BCP outside ASVS)       |

**Questions to ask:** Who can write here, and how would we notice a bad write? Where are
the copies (backups, replicas, exports, analytics)? What is the retention, and who
enforces it?

---

## Data Flow

Any arrow on the diagram: HTTP, gRPC, message bus, file transfer, model API call, MCP
tool call.

| STRIDE | Typical threat                          | Example                                           | Controls                                           | ASVS 5.0                                          |
| ------ | --------------------------------------- | ------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------- |
| T      | In-transit modification                 | Downgrade to plaintext on an internal hop         | TLS everywhere, no plaintext fallback              | `v5.0.0-12.2.1`, `v5.0.0-12.3.1`, `v5.0.0-12.3.3` |
| T      | Message integrity across intermediaries | Queue message altered by a relay                  | Per-message signatures for high-value transactions | `v5.0.0-4.1.5`                                    |
| T      | Header spoofing via intermediaries      | Client sets `X-Forwarded-For` to bypass allowlist | Intermediary-set headers not overridable           | `v5.0.0-4.1.3`                                    |
| I      | Eavesdropping                           | Unvalidated certificates on outbound client       | Certificate validation, trusted internal CAs only  | `v5.0.0-12.3.2`, `v5.0.0-12.3.4`, `v5.0.0-12.1.1` |
| I      | Secrets in URLs                         | API key in query string ends up in proxy logs     | Credentials in headers/body only                   | `v5.0.0-14.2.1`                                   |
| I      | Data sent to untrusted third parties    | Analytics SDK receives PII                        | Explicit data-sharing inventory                    | `v5.0.0-14.2.3`                                   |
| D      | Flooding or slow connections            | Webhook endpoint flooded                          | Rate limits, connection limits, timeouts           | `v5.0.0-2.4.1`, `v5.0.0-13.2.6`                   |

**Questions to ask:** Is every hop encrypted and authenticated, including internal and
monitoring traffic? Which intermediaries can read or change it? What is the maximum
volume this flow must survive?

---

## Trust-Boundary Crossings

A boundary is not an element in STRIDE, but every flow that crosses one deserves its own
look. These are the threats most often missed:

| Crossing                                       | Threat to look for                                                           | Control                                                                                                                        |
| ---------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Internet → application                         | Every input is attacker-controlled, including headers, file names, JSON keys | Validation at the trusted layer (`v5.0.0-2.2.2`), output encoding (V1.2)                                                       |
| Tenant A → shared service → tenant B           | Cross-tenant data leakage via caches, queues, search indexes                 | Tenant ID bound at session boundary, RLS, per-tenant keys (`v5.0.0-8.4.1`)                                                     |
| Application → third-party SaaS                 | Over-sharing data; vendor compromise becomes yours                           | Data minimisation, scoped tokens, egress allowlist (`v5.0.0-13.2.4`)                                                           |
| User-privilege → admin plane                   | Admin interface reachable with user credentials                              | Separate admin authN, device posture, context (`v5.0.0-8.4.2`)                                                                 |
| Build/CI → production                          | Pipeline credential deploys arbitrary code                                   | Actions pinned by full SHA, `permissions: {}` default, short-lived OIDC deploy credentials, SLSA provenance verified at deploy |
| Trusted instructions → LLM ← untrusted content | Prompt injection turns data into instructions                                | Untrusted content carries no authority; least-privilege tools; human approval for consequential actions (next section)         |

---

## LLM and Agent Components

When the DFD contains a model, an agent or a retrieval store, add these elements and
threats. For full control catalogues, map to the OWASP Top 10 for LLM Applications 2025 and the
OWASP Top 10 for Agentic Applications 2026.

| Element                                        | STRIDE | Typical threat                                                                     | Control (summary)                                                                                                         |
| ---------------------------------------------- | ------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| LLM call (process)                             | T / E  | Indirect prompt injection from retrieved documents, emails, web pages, tool output | Treat model output as untrusted; privilege separation; no consequential action driven by untrusted content without a gate |
| LLM call                                       | I      | System prompt or context leakage; cross-user data in context                       | No secrets in prompts; per-user context assembly                                                                          |
| Agent (process)                                | E      | Excessive agency: tools broader than the task                                      | Per-task tool allowlist, least-privilege credentials, human approval for irreversible actions                             |
| Agent                                          | R      | Actions not attributable to user vs agent                                          | Distinct agent identity, delegation chain in tokens and logs                                                              |
| Tool / MCP server (external entity or process) | S / T  | Tool poisoning, rug-pull of tool definitions                                       | Pin and review server versions; re-approve on definition change                                                           |
| Vector store (data store)                      | T / I  | Poisoned documents; retrieval ignores document ACLs                                | Ingestion provenance, ACL filtering at query time                                                                         |
| Model API (data flow)                          | I / D  | Sensitive data to provider; cost exhaustion                                        | Data classification gate, token and spend budgets                                                                         |

---

## LINDDUN Prompts per Element

Run these alongside STRIDE whenever an element touches personal data.

| Element                        | Linking / Identifying                                     | Non-repudiation / Detecting                                          | Data disclosure                                     | Unawareness & unintervenability               | Non-compliance                              |
| ------------------------------ | --------------------------------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------- | --------------------------------------------- | ------------------------------------------- |
| External entity (data subject) | Can their actions be linked across contexts or devices?   | Does the system reveal that they are a user at all?                  | Do they give more than the purpose needs?           | Do they know, and can they object or correct? | Is there a lawful basis and notice?         |
| Process                        | Does it join datasets or create identifiers?              | Does it make an undeniable record the person should be able to deny? | Does it collect fields "just in case"?              | Can it honour access/erasure requests?        | Does processing match the declared purpose? |
| Data store                     | Are pseudonyms reversible by whoever holds the store?     | Do access patterns reveal membership?                                | Retention longer than purpose? Copies in analytics? | Is data discoverable for subject requests?    | Retention schedule enforced?                |
| Data flow                      | Do identifiers travel to third parties enabling tracking? | Can an observer infer participation from traffic?                    | Is the flow minimised and encrypted?                | Is the recipient disclosed to the person?     | Transfer mechanism for non-EU recipients?   |
