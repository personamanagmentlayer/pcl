---
name: zero-trust-expert
version: 2.0.0
description: >-
  Design, migrate to and measure zero trust architectures: NIST SP 800-207 policy engine,
  administrator and enforcement points, CISA ZTMM 2.0 pillars and stages, ZTNA and
  identity-aware proxies, device posture, microsegmentation, workload identity, continuous
  evaluation and policy as code. Use when the user mentions zero trust, ZTA, ZTNA, SP 800-207,
  SP 1800-35, CISA ZTMM, DoD ZT, BeyondCorp, PDP, PEP, VPN replacement, identity-aware proxy, oauth2-proxy, Envoy ext_authz, device posture,
  conditional access, microsegmentation, east-west traffic, NetworkPolicy, Cilium, service mesh
  mTLS, SPIFFE, SPIRE, CAEP, Shared Signals, OPA, Rego, Cedar, AuthZEN, or maturity
  assessment, or when the task involves replacing a VPN, segmenting a flat network, or
  planning a zero trust roadmap. Use it even when zero trust is not named but lateral
  movement or implicit network trust is the problem.
category: security
license: Apache-2.0
tags:
  [
    zero-trust,
    nist-800-207,
    cisa-ztmm,
    ztna,
    microsegmentation,
    spiffe,
    policy-as-code,
    opa,
    cedar,
    caep,
    device-trust,
  ]
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(opa:*, regal:*, cedar:*, kubectl:*, cilium:*, istioctl:*, spire-server:*, envoy:*, curl:*)
  - Grep
  - Glob
metadata:
  author: PCL Standard Library
  complexity: advanced
  updated: 2026-10
---

# Zero Trust Expert

Zero trust is not a product and not a network topology: it is the decision to move every
access decision to a **policy decision point** that evaluates identity, device and context
**per request**, and to enforce that decision as close to the resource as possible. The
mistake practitioners make is buying a ZTNA gateway, retiring the VPN, and declaring
victory — while east-west traffic stays flat, administrators keep standing privilege, and a
session approved at 09:00 is still trusted at 17:00 after the laptop fell out of compliance.
Measure progress by how much **implicit trust** you have removed, not by tools deployed.

## Standards baseline (2026-10)

| Reference             | Version aligned to                                                                                                                 |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Architecture          | NIST SP 800-207 (Aug 2020); SP 800-207A cloud-native access control (Sept 2023)                                                    |
| Implementation        | NIST SP 1800-35 _Implementing a ZTA_ — **final, June 2025** (19 example builds, 24 vendors; mapped to CSF and SP 800-53r5)         |
| Maturity              | CISA Zero Trust Maturity Model **2.0** (Apr 2023); CISA _Microsegmentation in ZT, Part One_ (July 2025)                            |
| US defence            | DoD ZT Strategy (Nov 2022, target level by end FY2027); NSA ZT Implementation Guidelines (Primer, Discovery, Phases 1–2: Jan 2026) |
| France                | ANSSI _Zero Trust_ publication v1.0 (June 2025, MesServicesCyber) — the 2021 _avis scientifique et technique_ is marked obsolete   |
| Continuous evaluation | OpenID Shared Signals Framework 1.0, CAEP 1.0, RISC 1.0 — **final (Sept 2025)**                                                    |
| PEP↔PDP API           | OpenID AuthZEN Authorization API 1.0 — final (Jan 2026)                                                                            |
| Policy engines        | OPA 1.x (Rego v1 syntax is the default since 1.0; 1.21 current); Cedar 4.x (4.13)                                                  |
| Workload identity     | SPIFFE / SPIRE 1.15; Istio `security.istio.io/v1`                                                                                  |
| Identity assurance    | NIST SP 800-63-4 (2025): phishing-resistant option at AAL2, required at AAL3                                                       |

## Core Concepts

### The seven tenets, compressed

SP 800-207 reduces to: every data source and service is a **resource**; all communication is
secured **regardless of network location**; access is granted **per session**, with **least
privilege**; the decision is **dynamic**, using identity, device state, behaviour and
environment; the enterprise **monitors the posture** of every asset; authentication and
authorisation are **strictly enforced before access**; and telemetry feeds back into policy.
Note what is absent: "inside the network" is never an input.

### Logical components

```
                  ┌──────────── Policy Decision Point (PDP) ────────────┐
   PIPs ─────────▶│  Policy Engine (PE)  ── decides: grant/deny/step-up │
   (IdP, MDM/EDR, │  Policy Administrator (PA) ── opens/closes the path │
    threat intel, └────────────────────────┬────────────────────────────┘
    SIEM, data                             │ control plane
    labels)                                ▼
   Subject + device ──────▶ Policy Enforcement Point (PEP) ──────▶ Resource
                                    data plane
```

| Component                | Role                                                                             | Concrete examples                                                   |
| ------------------------ | -------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| **Policy Engine**        | Evaluates policy against signals; returns a decision                             | OPA, Cedar, IdP conditional-access engine                           |
| **Policy Administrator** | Turns the decision into session state: issues/revokes tokens, programs the PEP   | IdP token service, ZTNA controller, mesh control plane              |
| **PEP**                  | Sits in the path; enforces; nothing reaches the resource without it              | Identity-aware proxy, Envoy ext_authz, sidecar/ztunnel, API gateway |
| **PIPs**                 | Supply facts: identity, device posture, threat intel, data labels, activity logs | IdP, MDM/EDR, CMDB, SIEM, data classification                       |

Design rule: the PEP must be **unbypassable**. A proxy in front of an application that is
also reachable directly on its pod IP is a suggestion, not enforcement — pair every PEP with
a network control that only admits traffic from it.

### Deployment approaches (SP 800-207 §3.1)

| Approach                     | Decides on                                    | Fits                                            |
| ---------------------------- | --------------------------------------------- | ----------------------------------------------- |
| Enhanced identity governance | Identity + attributes at the application/IdP  | SaaS-heavy estates; starting point for everyone |
| Microsegmentation            | Workload identity at gateways/hosts/sidecars  | Data centres, Kubernetes, east-west traffic     |
| Network infrastructure / SDP | Overlay that hides resources until authorised | Private apps, OT, legacy that cannot change     |

Real programmes combine all three; the SP 1800-35 builds did exactly that.

## Maturity Models

CISA ZTMM 2.0 has **five pillars** — Identity, Devices, Networks, Applications & Workloads,
Data — and **three cross-cutting capabilities**: Visibility & Analytics, Automation &
Orchestration, Governance. Each function progresses through **Traditional → Initial →
Advanced → Optimal**.

| Stage       | What it looks like                                                                           |
| ----------- | -------------------------------------------------------------------------------------------- |
| Traditional | Static policies, manual configuration, perimeter trust, siloed pillars                       |
| Initial     | Some automation, first cross-pillar integration, least privilege starting                    |
| Advanced    | Centralised identity and policy, automated lifecycle, risk-based decisions                   |
| Optimal     | Fully automated, just-in-time, continuous evaluation across pillars, dynamic least privilege |

Two rules for using it: set a **target stage per pillar** from risk (Optimal everywhere is
not a goal; Advanced on identity and data often beats Optimal on networks), and score
**functions, not pillars** — a pillar is only as mature as its weakest function. DoD uses
seven pillars (User, Device, Application & Workload, Data, Network & Environment, Automation
& Orchestration, Visibility & Analytics) and a defined activity set for its FY2027 "target
level". The questionnaire and scoring method are in
[references/MATURITY_ASSESSMENT.md](references/MATURITY_ASSESSMENT.md).

## Migration Roadmap

Order matters because each phase produces the signals the next one consumes.

| Phase               | Goal                                | Key moves                                                                                                                                              | Exit criteria                                                                  |
| ------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| 0. Inventory        | Know the protect surface            | Users, devices, apps, data stores, flows; pick 2–3 crown-jewel transactions                                                                            | Flow map for each crown jewel; owners named                                    |
| 1. Identity         | One strong, central identity        | Single IdP, phishing-resistant MFA (passkeys/FIDO2) for admins then all, legacy auth blocked, JIT privileged access, workload identity instead of keys | 0 standing global admins; 100% admins phishing-resistant; legacy protocols off |
| 2. Devices          | Device state becomes a policy input | Full inventory, MDM/EDR, device certificates or attested device IDs, posture into conditional access                                                   | Unknown/non-compliant devices cannot reach sensitive apps                      |
| 3. Apps & workloads | Remove network-location trust       | Private apps behind an IAP/ZTNA, VPN reduced to exceptions, default-deny segmentation, mTLS with workload identity, authorisation at each service      | Crown-jewel apps unreachable without PEP; east-west default-deny in prod       |
| 4. Data             | Policy follows the data             | Classification labels as PIP input, encryption with scoped keys, data-access logging, step-up for sensitive actions                                    | Sensitive data access decisions use labels; access logged and reviewed         |
| ∞. Cross-cutting    | Close the loop                      | Central decision logs, CAEP/SSF revocation, policy as code with tests, automated response                                                              | Revocation reaches PEPs in seconds; every deny is explainable                  |

Do not run phases strictly in sequence across the whole estate; run them **per protect
surface**, starting with the transaction whose compromise would hurt most.

## ZTNA and Identity-Aware Proxies

|                  | Remote-access VPN                                | ZTNA / identity-aware proxy                                  |
| ---------------- | ------------------------------------------------ | ------------------------------------------------------------ |
| Unit of access   | Network (subnet)                                 | Application (or API route)                                   |
| Decision         | Once, at tunnel set-up                           | Per request or short session, re-evaluated                   |
| Inputs           | Credentials, sometimes device certificate        | Identity, MFA strength, device posture, risk, resource label |
| Lateral movement | Whatever the subnet allows                       | Only the authorised application                              |
| Discoverability  | Concentrator exposed; resources routable once in | Resources dark; only the broker/proxy is exposed             |
| Residual uses    | Non-HTTP legacy, admin break-glass               | — (agent-based ZTNA covers TCP/UDP apps)                     |

An identity-aware proxy is the simplest PEP: it terminates TLS, authenticates the user against
the IdP (OIDC with PKCE), asks the PDP, and forwards only authorised requests with identity in
headers the application trusts **only because nothing else can reach it**.

```yaml
# Envoy as PEP: every request goes to the PDP (OPA-Envoy) before routing.
http_filters:
  - name: envoy.filters.http.ext_authz
    typed_config:
      '@type': type.googleapis.com/envoy.extensions.filters.http.ext_authz.v3.ExtAuthz
      transport_api_version: V3
      failure_mode_allow: false # PDP unreachable => deny, never fail open
      status_on_error: { code: ServiceUnavailable }
      include_peer_certificate: true # device certificate visible to the PDP
      grpc_service:
        envoy_grpc: { cluster_name: opa_pdp }
        timeout: 0.25s
  - name: envoy.filters.http.router
    typed_config:
      '@type': type.googleapis.com/envoy.extensions.filters.http.router.v3.Router
```

Header trust is where proxies fail. Strip and re-set identity headers at the proxy, never let
the client supply them, set `use_remote_address: true` in Envoy, and for oauth2-proxy run
≥ 7.15.5 with `--trusted-proxy-ip` set when `--reverse-proxy` is on (earlier versions were
bypassable via spoofed client-IP headers and ambiguous `--skip-auth-route` paths). Complete
oauth2-proxy and Envoy deployments: [references/EXAMPLES.md](references/EXAMPLES.md).

## Device Trust

A device signal is only useful if it is **bound** to the session and **fresh**.

| Signal                                                                    | Source                                       | Binding                                               |
| ------------------------------------------------------------------------- | -------------------------------------------- | ----------------------------------------------------- |
| Managed + compliant (patch level, disk encryption, firewall, screen lock) | MDM                                          | IdP device claim, re-checked on token refresh         |
| EDR healthy, no active detection                                          | EDR                                          | Risk signal into PDP; CAEP `device-compliance-change` |
| Hardware-backed device identity                                           | TPM / Secure Enclave key, device certificate | mTLS client certificate at the PEP                    |
| Sender-constrained tokens                                                 | DPoP (RFC 9449) or mTLS-bound tokens         | Stolen token useless off-device                       |

Treat posture as a claim with an age: a compliance verdict from three days ago is not
posture. Put a maximum age in policy (see the Rego example below) and subscribe to
compliance-change events instead of polling.

## Microsegmentation

Segment in layers, because each layer fails differently.

| Layer                       | Control                                          | Identity unit                                    | Limitation                                      |
| --------------------------- | ------------------------------------------------ | ------------------------------------------------ | ----------------------------------------------- |
| Cloud network               | Security groups / firewall rules                 | IP, tag, service account (GCP)                   | Coarse; IP churn                                |
| L3/L4 in cluster            | Kubernetes `NetworkPolicy` (enforced by the CNI) | Pod/namespace labels                             | No L7, no deny rules, no cluster-wide default   |
| L3–L7 eBPF                  | Cilium `CiliumNetworkPolicy`                     | Labels → security identity; DNS/FQDN; HTTP rules | CNI-specific API                                |
| L7 + cryptographic identity | Service mesh mTLS + `AuthorizationPolicy`        | SPIFFE ID of the workload                        | Mesh coverage; ambient-mode L7 needs a waypoint |

Start every namespace from **default deny**, then allow named flows:

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: default-deny-all, namespace: payments }
spec:
  podSelector: {} # every pod in the namespace
  policyTypes: [Ingress, Egress] # no rules listed => nothing allowed
```

Labels are not identity — anyone who can create a pod can choose its labels. For
cryptographic workload identity, issue **SPIFFE IDs**
(`spiffe://prod.example.org/ns/payments/sa/payments`) via SPIRE or the mesh CA and authorise
on them:

```yaml
apiVersion: security.istio.io/v1
kind: PeerAuthentication
metadata: { name: default, namespace: payments }
spec:
  mtls: { mode: STRICT } # plaintext rejected
---
apiVersion: security.istio.io/v1
kind: AuthorizationPolicy
metadata: { name: allow-checkout-charges, namespace: payments }
spec:
  selector: { matchLabels: { app: payments } }
  action: ALLOW
  rules:
    - from:
        - source: { principals: ['cluster.local/ns/checkout/sa/checkout'] }
      to:
        - operation: { methods: ['POST'], paths: ['/v1/charges'] }
```

Once any ALLOW policy selects a workload, everything not matched is denied. Cilium L7 and
FQDN egress policies, SPIRE registration (CLI and `ClusterSPIFFEID`) and verification steps
are in [references/EXAMPLES.md](references/EXAMPLES.md). These controls assume a hardened
cluster underneath: Pod Security Admission `restricted`, least-privilege RBAC, admission
policy and audit logging (CIS Kubernetes Benchmark).

## Continuous Evaluation (Shared Signals / CAEP)

Short tokens limit exposure; they do not revoke. The **Shared Signals Framework** lets a
transmitter (IdP, MDM, EDR) push **Security Event Tokens** (RFC 8417) to receivers (apps,
PEPs, SaaS) over push (RFC 8935) or poll (RFC 8936) streams, discovered at
`/.well-known/ssf-configuration`, so a session ends when the facts change rather than when
the token expires. CAEP 1.0 event types:

| Event                                       | Receiver should                                                  |
| ------------------------------------------- | ---------------------------------------------------------------- |
| `session-revoked`                           | Kill local sessions and refresh tokens for the subject           |
| `credential-change`                         | Re-authenticate; invalidate sessions bound to the old credential |
| `device-compliance-change`                  | Re-evaluate; deny sensitive routes until compliant               |
| `assurance-level-change`                    | Step up or reduce access                                         |
| `token-claims-change`                       | Refresh claims (e.g. group removed)                              |
| `risk-level-change`                         | Step up, restrict or terminate per policy                        |
| `session-established` / `session-presented` | Correlate sessions across relying parties                        |

```json
{
  "iss": "https://idp.example.com/",
  "jti": "24c63fb56e5a2d77a6b512616ca9fa24",
  "iat": 1791457200,
  "aud": "https://payments.example.com/caep",
  "sub_id": {
    "format": "iss_sub",
    "iss": "https://idp.example.com/",
    "sub": "alice"
  },
  "events": {
    "https://schemas.openid.net/secevent/caep/event-type/device-compliance-change": {
      "previous_status": "compliant",
      "current_status": "not-compliant",
      "event_timestamp": 1791457190
    }
  }
}
```

Verify the SET signature and `aud`, de-duplicate on `jti`, and measure **time-to-revoke**
(event emitted → PEP denies) as a first-class metric. RISC 1.0 covers account-level events
(credential compromise, account disabled) between providers.

## Policy as Code

Write the PE's policy as versioned, tested code, distributed as signed bundles. OPA 1.x
requires the v1 syntax — `if` before every rule body, `contains` for multi-value rules — and
the `future.keywords` imports are no-ops. `import rego.v1` is only needed when the same file
must also load on OPA 0.59–0.70. Migrate old policies with `opa check --v0-v1` and
`opa fmt --write --v0-v1`.

```rego
package envoy.authz

default allow := false

allow if {
	method_allowed
	group_allowed
	device_fresh
	route.sensitivity == "standard"
}

allow if {
	method_allowed
	group_allowed
	device_fresh
	strong_auth # phishing-resistant MFA for high-sensitivity routes
	route.sensitivity == "high"
}

device_fresh if {
	claims.device.compliant == true
	time.now_ns() - (claims.device.checked_at * 1000000000) < data.posture.max_age_seconds * 1000000000
}

reasons contains "device not compliant or posture stale" if not device_fresh
```

The full policy (JWT verification with `io.jwt.decode_verify`, longest-prefix routing,
decision reasons, decision-log masking), its data, and nine `opa test` cases — three of
them signing real tokens — are in
[references/EXAMPLES.md](references/EXAMPLES.md). Gate CI on `opa check --strict`,
`opa test --coverage`, and `regal lint`.

|          | OPA / Rego                                                      | Cedar                                                                       |
| -------- | --------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Model    | General-purpose datalog over JSON                               | Purpose-built authorisation: principal, action, resource, context           |
| Strength | Anything JSON: Envoy, Kubernetes admission, Terraform plans, CI | Analysable: schema validation, forbid-overrides-permit, formal verification |
| Use when | One engine for infrastructure and app policy                    | Application authorisation with entity hierarchies                           |
| Test     | `opa test`                                                      | `cedar validate`, `cedar authorize`                                         |

For the PEP↔PDP wire contract, prefer the **AuthZEN Authorization API 1.0**
(`POST /access/v1/evaluation` with `subject`, `resource`, `action`, `context` →
`{"decision": true}`) so PEPs are not coupled to one engine.

## Measurement

Report a small set of outcome metrics per protect surface, trended monthly:

| Metric                                                     | Pillar               | Target direction                |
| ---------------------------------------------------------- | -------------------- | ------------------------------- |
| % workforce sign-ins with phishing-resistant MFA           | Identity             | → 100% (admins first)           |
| Standing privileged accounts                               | Identity             | → 0 (JIT only)                  |
| % sensitive-app access from compliant, attested devices    | Devices              | → 100%                          |
| % private apps reachable only via PEP                      | Networks / Apps      | → 100%; VPN users trending down |
| % prod namespaces default-deny; % flows with mTLS identity | Networks / Workloads | → 100%                          |
| Time-to-revoke (event → deny)                              | Cross-cutting        | Seconds, not token lifetime     |
| % decisions logged with reasons                            | Visibility           | 100%                            |
| Policy test coverage                                       | Governance           | ≥ 90% of rules                  |

Pair them with the per-pillar stage score from the maturity assessment: stages show
capability, metrics show coverage.

## Best Practices

- **Start from identity.** Every later decision consumes identity; a weak IdP makes every
  PEP weak.
- **Fail closed at the PEP.** `failure_mode_allow: false`, with PDP replicas close to the PEP
  (sidecar or node-local) so availability does not tempt you to fail open.
- **Make the PEP unbypassable.** Network policy admits only the proxy; the app rejects requests
  without a proxy-asserted identity.
- **Decide per request, cache briefly.** Cache decisions for seconds, not hours; revocation
  must win.
- **Bind tokens to devices.** DPoP or mTLS-bound tokens turn token theft into a non-event.
- **Log every decision with reasons.** "Denied: posture stale" is debuggable; "403" is not.
- **Treat policy like code.** Review, test, sign, roll out progressively, and replay decision
  logs against a change before shipping it.
- **Run phases per protect surface.** Deliver end-to-end protection for one crown jewel
  before broadening.

## Anti-Patterns

- **"We bought ZTNA, so we are zero trust."** North-south only; east-west and privilege
  untouched.
- **IP allowlists as identity.** NAT, shared egress and cloud IP reuse make the IP a weak claim.
- **Trusting labels or headers as identity.** Anyone who can set them can impersonate; use
  SPIFFE IDs and strip inbound identity headers.
- **Fail-open authorisation for availability.** An outage of the PDP silently becomes an
  outage of security.
- **Session-long trust.** A decision made at login and never revisited ignores device and
  risk changes.
- **Posture without freshness.** A cached "compliant" verdict from last week.
- **Big-bang migration.** Rewiring every app at once guarantees exceptions that become
  permanent.
- **Vendor maturity scores as the measure.** Score functions against CISA ZTMM with evidence;
  report coverage metrics.

## Reference Documentation

- [Examples](references/EXAMPLES.md) — oauth2-proxy with NGINX `auth_request`, Envoy
  `ext_authz` with OPA-Envoy, Rego v1 policy with `opa test` suite, Cedar policies with
  schema, Kubernetes and Cilium segmentation, Istio mTLS, SPIRE registration, CAEP receiver
- [Maturity Assessment](references/MATURITY_ASSESSMENT.md) — CISA ZTMM 2.0 questionnaire per
  pillar and cross-cutting capability, evidence to request, scoring rules and roadmap output

## Resources

- [NIST SP 800-207 Zero Trust Architecture](https://csrc.nist.gov/pubs/sp/800/207/final)
- [NIST SP 800-207A ZTA model for cloud-native applications](https://csrc.nist.gov/pubs/sp/800/207/a/final)
- [NIST SP 1800-35 Implementing a Zero Trust Architecture](https://pages.nist.gov/zero-trust-architecture/)
- [CISA Zero Trust Maturity Model 2.0](https://www.cisa.gov/zero-trust-maturity-model)
- [CISA Microsegmentation in Zero Trust, Part One](https://www.cisa.gov/sites/default/files/2025-07/ZT-Microsegmentation-Guidance-Part-One_508c.pdf)
- [DoD CIO Library — Zero Trust Strategy and Reference Architecture](https://dodcio.defense.gov/Library/)
- [ANSSI — Modèle Zero Trust](https://messervices.cyber.gouv.fr/guides/zero-trust)
- [OpenID Shared Signals Framework 1.0](https://openid.net/specs/openid-sharedsignals-framework-1_0-final.html) and [CAEP 1.0](https://openid.net/specs/openid-caep-1_0-final.html)
- [OpenID AuthZEN Authorization API 1.0](https://openid.net/specs/authorization-api-1_0.html)
- [OPA policy language](https://www.openpolicyagent.org/docs/policy-language) and [v0 → v1 upgrade](https://www.openpolicyagent.org/docs/v0-upgrade)
- [Cedar policy language](https://docs.cedarpolicy.com/)
- [SPIFFE / SPIRE documentation](https://spiffe.io/docs/latest/)
- [Kubernetes Network Policies](https://kubernetes.io/docs/concepts/services-networking/network-policies/)
