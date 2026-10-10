# Threat Model Template

Reference material for the `threat-modeling-expert` skill. See [SKILL.md](../SKILL.md).

One schema, three renderings: YAML for humans to edit, JSON for the
[checker](../scripts/threat_model_check.py), and a Markdown report for reviewers who
will never open either.

## Contents

- [Field reference](#field-reference)
- [YAML template](#yaml-template)
- [Converting and checking](#converting-and-checking)
- [Markdown report skeleton](#markdown-report-skeleton)
- [Per-PR threat model delta](#per-pr-threat-model-delta)
- [Review checklist](#review-checklist)

---

## Field Reference

All identifiers share **one namespace** across the model (a threat targets an element or
a flow by ID, so `F1` cannot also be a mitigation).

| Section              | Field                                  |               Required                | Rule                                                                         |
| -------------------- | -------------------------------------- | :-----------------------------------: | ---------------------------------------------------------------------------- |
| `system`             | `name`, `owner`                        |                   ✓                   | Owner is a team or role, not a person who may leave                          |
|                      | `last_reviewed`, `next_review`         |                   ✓                   | ISO dates; `next_review` in the past raises W104                             |
|                      | `scope.in`, `scope.out`, `assumptions` |                                       | Assumptions are risks you chose not to model here                            |
| `assets[]`           | `id`, `name`, `classification`         |                   ✓                   | Use your data-classification levels                                          |
|                      | `at_rest_only`                         |                                       | `true` silences W105 for assets that never travel                            |
| `actors[]`           | `id`, `name`, `trust`                  |                   ✓                   | `untrusted` · `partially_trusted` · `trusted`                                |
| `trust_boundaries[]` | `id`, `name`                           |                   ✓                   | `parent` for nested boundaries                                               |
| `elements[]`         | `id`, `name`, `type`                   |                   ✓                   | `external_entity` · `process` · `data_store`                                 |
|                      | `boundary`                             |                                       | Innermost boundary containing the element; omitted = outside all             |
|                      | `actor`                                |                                       | Links an external entity to an actor                                         |
|                      | `holds_logs`                           |                                       | Data store holding audit logs → Repudiation becomes applicable               |
|                      | `not_applicable`                       |                                       | `{"S": "why"}` — justified STRIDE exclusions                                 |
| `data_flows[]`       | `id`, `from`, `to`                     |                   ✓                   | Element IDs; a flow whose ends sit in different boundaries is a **crossing** |
|                      | `protocol`, `assets`                   |                                       | Asset IDs carried                                                            |
| `entry_points[]`     | `id`, `name`, `element`                |                   ✓                   | Element or flow ID                                                           |
| `threats[]`          | `id`, `title`, `stride`, `targets`     |                   ✓                   | `stride` ⊆ `S,T,R,I,D,E`; `targets` = element/flow IDs                       |
|                      | `likelihood`, `impact`                 |                   ✓                   | Integers 1–5; score = product                                                |
|                      | `status`                               |                   ✓                   | `open` · `mitigating` · `mitigated` · `accepted` · `transferred` · `avoided` |
|                      | `mitigations`                          | ✓ unless accepted/transferred/avoided | Mitigation IDs                                                               |
|                      | `acceptance`                           |             ✓ if accepted             | `owner`, `rationale`, `expires` (ISO date), optional `decided`               |
|                      | `transferred_to`                       |           ✓ if transferred            | Contract, insurer or provider                                                |
|                      | `residual_risk`, `owner`               |                                       | `low` · `medium` · `high` · `critical`                                       |
|                      | `attack`                               |                                       | ATT&CK / ATLAS technique IDs, e.g. `["T1110.004"]`                           |
| `mitigations[]`      | `id`, `title`, `status`                |                   ✓                   | `planned` · `in_progress` · `implemented` · `verified`                       |
|                      | `asvs`                                 |                                       | `v5.0.0-8.2.2` or section `V8.2`; missing raises W103                        |
|                      | `owner`, `ticket`, `test`              |                                       | `test` points at the evidence (test file, pentest case)                      |

---

## YAML Template

```yaml
schema_version: '1.0'
system:
  name: Document sharing service
  owner: team-docs
  version: '2026.10'
  last_reviewed: 2026-10-01
  next_review: 2027-04-01
  scope:
    in: [Share API, document store]
    out: [Corporate IdP (separate model)]
  assumptions:
    - Authentication is delegated to the corporate OIDC provider

assets:
  - { id: as-doc, name: Customer documents, classification: confidential }

actors:
  - { id: a-user, name: Authenticated user, trust: partially_trusted }

trust_boundaries:
  - { id: b-internet, name: Internet }
  - { id: b-app, name: Application }

elements:
  - {
      id: ee-user,
      name: User browser,
      type: external_entity,
      boundary: b-internet,
      actor: a-user,
    }
  - { id: p-share, name: Share API, type: process, boundary: b-app }
  - { id: ds-docs, name: Document store, type: data_store, boundary: b-app }

data_flows:
  - { id: f1, from: ee-user, to: p-share, protocol: HTTPS, assets: [as-doc] }
  - { id: f2, from: p-share, to: ds-docs, protocol: S3/TLS, assets: [as-doc] }

entry_points:
  - { id: ep-share, name: 'POST /v1/shares', element: p-share }

threats:
  - id: T01
    title: User shares a document they do not own (BOLA)
    stride: [E, I]
    targets: [p-share]
    likelihood: 4
    impact: 4
    status: mitigated
    mitigations: [M01]
    residual_risk: low
    owner: team-docs
    attack: [T1190]
  - id: T02
    title: Share link guessed or leaked grants access indefinitely
    stride: [S, I]
    targets: [ee-user, f1, ds-docs]
    likelihood: 3
    impact: 4
    status: accepted
    acceptance:
      owner: head-of-product
      rationale: Links expire after 30 days; revocation UI ships Q1 2027
      expires: 2027-01-31
      decided: 2026-10-01
    residual_risk: medium
    owner: team-docs
  # ...one threat per applicable STRIDE cell, or a justified not_applicable entry

mitigations:
  - id: M01
    title: Ownership check in the share query; deny by default
    asvs: [v5.0.0-8.2.2]
    status: verified
    owner: team-docs
    test: tests/authz/test_share_ownership.py
```

---

## Converting and Checking

The checker is standard-library only, so it reads JSON. Convert YAML with a tool you
already trust:

```bash
yq -o=json '.' threatmodel.yaml > threatmodel.json          # mikefarah yq v4
python3 -c 'import sys, json, yaml; json.dump(yaml.safe_load(sys.stdin), sys.stdout, default=str)' \
  < threatmodel.yaml > threatmodel.json                     # PyYAML (dates → strings)
python3 scripts/threat_model_check.py threatmodel.json --strict
```

Note that YAML parses unquoted `2027-01-31` as a date; both conversions above emit it as
an ISO string, which is what the checker expects.

---

## Markdown Report Skeleton

Generate or hand-write this for reviewers; keep the JSON/YAML as the source of truth.

```markdown
# Threat model — <system> (v<version>)

| Owner  | Last reviewed | Next review | Status                               |
| ------ | ------------- | ----------- | ------------------------------------ |
| <team> | <date>        | <date>      | Draft / Approved by <name> on <date> |

## 1. What are we working on?

**Scope in:** … **Scope out:** … **Assumptions:** …

<Mermaid DFD with trust boundaries — see SKILL.md convention>

| Asset | Classification | Flows |
| Actor | Trust | Entry points |

## 2. What can go wrong?

| ID | Threat (actor + action + asset + impact) | STRIDE | Targets | L | I | Score |

## 3. What are we going to do about it?

| Threat | Decision | Mitigation / acceptance | ASVS 5.0 | Owner | Status | Residual |

### Accepted risks

| Threat | Accepted by | Rationale | Expires |

## 4. Did we do a good job?

- Checker: `threat_model_check.py --strict` → <pass/fail, coverage %>
- Tests linked for all high/critical threats: <yes/no + list>
- Open questions and follow-ups: …
```

---

## Per-PR Threat Model Delta

Add to `.github/pull_request_template.md` (or the GitLab equivalent):

```markdown
## Threat model delta

- [ ] This change adds no entry point, trust boundary, data class, external integration,
      AI model/tool, or privilege — no threat model update needed
- Elements / flows added or changed: <IDs>
- Threats added or changed: <IDs>
- Decisions: <mitigation IDs> | <accepted by, expiry>
- Security champion review: @<handle>
```

Reviewers reject a PR that ticks the box while the diff adds, for example, a new
outbound HTTP client, a new queue consumer or a new tool exposed to an agent.

---

## Review Checklist

- [ ] Scope, out-of-scope and assumptions written and agreed
- [ ] DFD drawn; every flow has an ID and direction; boundaries follow trust, not hosts
- [ ] Every boundary-crossing flow has at least one threat
- [ ] STRIDE applied per element; exclusions justified in `not_applicable`
- [ ] LINDDUN applied to elements handling personal data; DPIA linked if required
- [ ] Each threat: attacker + action + asset + impact, likelihood and impact rated
- [ ] Each threat has a decision; acceptances have owner, rationale, expiry
- [ ] Mitigations reference ASVS 5.0 requirements and name evidence (test, config, pentest case)
- [ ] High/critical threats have abuse-case or negative tests
- [ ] Checker passes with `--strict`; next review date set
- [ ] Model stored in the repository with a CODEOWNERS entry
