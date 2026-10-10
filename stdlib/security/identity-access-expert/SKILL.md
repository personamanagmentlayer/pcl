---
name: identity-access-expert
version: 1.1.0
description: >-
  Designs authentication and authorisation: passkeys and WebAuthn, NIST SP 800-63-4
  assurance levels, OAuth 2.1 and OpenID Connect per RFC 9700, sender-constrained tokens
  (DPoP, mTLS), token exchange and delegation including AI agents acting for users, sessions
  and continuous access evaluation, RBAC, ABAC, ReBAC and multi-tenant isolation. Use when the
  user mentions login, sign-in, MFA, passkeys, WebAuthn, FIDO2, passwords, OAuth, OIDC, SAML,
  SSO, JWT, refresh tokens, PKCE, PAR, DPoP, RFC 9700, RFC 9728, RFC 8693, token exchange,
  on-behalf-of, agent identity, CAEP, Shared Signals, sessions, roles and permissions, RBAC,
  ABAC, ReBAC, OPA, Cedar, AuthZEN, tenant isolation, BOLA or IDOR, or when the task involves
  securing an API, implementing sign-in, delegating access to an agent, or fixing a broken
  access control finding.
category: security
license: Apache-2.0
tags:
  [
    authentication,
    passkeys,
    webauthn,
    oauth,
    oidc,
    dpop,
    token-exchange,
    jwt,
    sessions,
    rbac,
    abac,
    authorisation,
    multi-tenancy,
  ]
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(python:*, python3:*, pip:*, npm:*, npx:*, node:*, openssl:*, curl:*, opa:*)
  - Grep
  - Glob
metadata:
  author: PCL Standard Library
  complexity: advanced
  updated: 2026-10
---

# Identity and Access Expert

Broken access control has topped the OWASP Top 10 since 2021 and still does in 2025. Most
of it is not exotic: it is a check that exists at the route and not at the object. On the
authentication side the equivalent mistake is treating a bearer token or a password as
proof of identity — in 2026 the defaults are **phishing-resistant authenticators**
(passkeys) for people and **sender-constrained, audience-bound, short-lived tokens** for
everything else, including the AI agents now acting on users' behalf.

| Standards baseline (2026-10) | Version / status                                                                                                                                                                                                                                    |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Digital identity             | NIST SP 800-63-4 (final, Aug 2025) — 63B-4 authenticators, syncable authenticators recognised                                                                                                                                                       |
| Passkeys                     | W3C WebAuthn Level 3 (Recommendation, Aug 2026); FIDO2 (CTAP 2.x)                                                                                                                                                                                   |
| OAuth                        | OAuth 2.1 (IETF draft); RFC 9700 OAuth 2.0 Security BCP (Jan 2025, normative practice); RFC 9449 DPoP; RFC 9728 Protected Resource Metadata; RFC 8693 Token Exchange; RFC 9126 PAR; RFC 9207 `iss` response parameter; RFC 8707 resource indicators |
| Tokens                       | RFC 8725 JWT BCP; RFC 9068 JWT access tokens (`typ: at+jwt`)                                                                                                                                                                                        |
| Delegation chains            | draft-ietf-oauth-identity-chaining (in RFC Editor queue, not yet an RFC)                                                                                                                                                                            |
| Continuous evaluation        | OpenID Shared Signals Framework 1.0, CAEP 1.0, RISC 1.0 (final, 2025)                                                                                                                                                                               |
| Externalised authorisation   | OpenID AuthZEN Authorization API 1.0 (final, Jan 2026)                                                                                                                                                                                              |
| AppSec mapping               | OWASP Top 10:2025 A01 Broken Access Control, A07 Authentication Failures; ASVS 5.0; OWASP API Security Top 10 2023                                                                                                                                  |

## Core Concepts

### Authentication Is Not Authorisation

Authentication answers _who is this_. Authorisation answers _may they do this to
that_. Conflating them produces the most common vulnerability in web
applications: a logged-in user reading another user's records.

### Check at the Object, Not Only the Route

```python
# Vulnerable: authenticated, but any user can read any invoice (BOLA)
@router.get("/invoices/{invoice_id}")
async def get_invoice(invoice_id: str, user: User = Depends(current_user)):
    return await repo.get(invoice_id)

# Correct: the query itself is scoped to what the caller may see
@router.get("/invoices/{invoice_id}")
async def get_invoice(invoice_id: str, user: User = Depends(current_user)):
    invoice = await repo.get_for_tenant(invoice_id, tenant_id=user.tenant_id)
    if invoice is None:
        raise HTTPException(404)          # not 403: do not confirm existence
    return invoice
```

Scoping the **query** rather than fetching and then comparing is what makes this
robust: there is no path where a developer forgets the comparison.

### Bearer Tokens Are Cash; Bound Tokens Are Cheques

Whoever holds a bearer token is the user. Design accordingly: short lifetimes, TLS only,
never in a URL, never in `localStorage` for session-bearing tokens, revocable — and, where
the stakes justify it, **sender-constrained** (DPoP or mTLS) so a stolen token is useless
without the private key that never left the client.

## Authenticators and NIST SP 800-63-4

| Topic                                     | SP 800-63-4 position                                                                                        | What to build                                                          |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Passwords as the only factor              | Minimum **15** characters                                                                                   | Allow at least 64; accept all printable characters and spaces          |
| Passwords inside MFA                      | Minimum 8 characters                                                                                        | Same blocklist check                                                   |
| Composition rules                         | **Shall not** be imposed                                                                                    | Remove "one uppercase, one symbol" rules                               |
| Periodic rotation                         | **Shall not** be required; force change on evidence of compromise                                           | Breached-password monitoring instead of expiry                         |
| Blocklist                                 | **Shall** check new passwords against common, expected and compromised values                               | k-anonymity breach lookup plus a context list (product name, username) |
| AAL2                                      | **Shall offer** at least one phishing-resistant option                                                      | Offer passkeys to everyone; require them for staff and admins          |
| Syncable authenticators (synced passkeys) | Acceptable at AAL2                                                                                          | Treat synced passkeys as AAL2                                          |
| AAL3                                      | Phishing-resistant, **non-exportable** private key, validated authenticator                                 | Device-bound security keys or platform keys that cannot sync           |
| SMS / voice OTP                           | "Restricted" authenticator                                                                                  | Offer only as a fallback with risk checks; never for admins            |
| Reauthentication                          | AAL2: overall ≤ 24 h, inactivity ≤ 1 h (SHOULD); AAL3: overall ≤ 12 h (SHALL), inactivity ≤ 15 min (SHOULD) | Encode per-AAL session limits, not one global timeout                  |

Store passwords with Argon2id (RFC 9106 profile t=3, m=64 MiB, p=4; OWASP floor m=19 MiB,
t=2, p=1), keeping the PHC string so parameters travel with the hash and rehashing on login
when they change ([PATTERNS.md](references/PATTERNS.md#migrating-legacy-authentication) shows the upgrade path). Rate-limit
attempts per account and per source, and give identical responses for unknown user and
wrong password.

### Passkeys (WebAuthn)

Passkeys are phishing-resistant because the browser binds every assertion to the
**origin**: a look-alike domain receives nothing usable. Implementation rules:

- **Discoverable credentials** (`residentKey: required`) and **user verification required**
  give username-less sign-in that counts as multi-factor (possession + biometric/PIN).
- **Conditional UI**: call `navigator.credentials.get({ mediation: "conditional", ... })`
  with an `autocomplete="username webauthn"` field so passkeys appear in the autofill
  list — the main driver of adoption.
- **Verify on the server** with a maintained library (py_webauthn, SimpleWebAuthn,
  webauthn4j, go-webauthn): challenge single-use and short-lived, RP ID and exact origins,
  UV flag, then store credential id, public key, sign count, backup state and transports.
- **Record whether a credential is synced** (`backup eligible/state` flags): synced
  passkeys reach AAL2; flows needing AAL3 must demand device-bound keys.
- **Account recovery is the real attack surface.** If "lost my passkey" falls back to an
  email link, the account is only as strong as the mailbox. Require another registered
  passkey, a recovery code, or identity proofing; notify on every authenticator change.
- **WebAuthn Level 3** adds JSON helpers (`PublicKeyCredential.parseCreationOptionsFromJSON`,
  `credential.toJSON()`), related-origin requests (`/.well-known/webauthn`) for one passkey
  across a few sibling domains, signals to update or prune stale passkeys, and conditional
  create to upgrade password users silently at sign-in.

Full server and browser code is in [PATTERNS.md](references/PATTERNS.md#passkeys-end-to-end).

## OAuth 2.1, OIDC and RFC 9700

| Flow                                      | Use                                                                                                      |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Authorisation code + PKCE (S256)          | All interactive clients — web, SPA, mobile, desktop, CLI, MCP clients                                    |
| Client credentials                        | Service to service, no user — prefer `private_key_jwt` or mTLS client authentication over shared secrets |
| Token exchange (RFC 8693)                 | A service or agent acting **on behalf of** a user, with a narrower audience and scope                    |
| Device authorisation                      | Input-constrained devices                                                                                |
| Refresh token                             | Rotating for public clients, or sender-constrained                                                       |
| ~~Implicit~~, ~~resource owner password~~ | Removed. Never                                                                                           |

RFC 9700, condensed into rules a reviewer can check:

- **PKCE with S256 for every client**, confidential ones included; `state` or PKCE for CSRF,
  `nonce` for OIDC replay.
- **Exact redirect URI matching**; no wildcards, no open redirectors on the redirect host.
- **Mix-up defence**: validate the `iss` authorisation response parameter (RFC 9207) when
  the client talks to more than one authorisation server.
- **Audience-restricted access tokens** (RFC 8707 `resource` parameter); a resource server
  rejects tokens not issued for it.
- **Sender-constrain tokens** with DPoP (RFC 9449) or mTLS (RFC 8705) where theft matters;
  otherwise keep access tokens short-lived (5–15 minutes).
- **Push authorisation requests** (PAR, RFC 9126) so parameters cannot be tampered with in
  the browser — required by FAPI 2.0 profiles.
- **Never put tokens in URLs**, and never use an `id_token` as an API credential: the
  access token is for APIs, the id token tells your application who signed in.

### DPoP in one paragraph

The client generates a key pair, sends a signed **proof JWT** (`typ: dpop+jwt`, public key
in the header, `htm`, `htu`, `iat`, unique `jti`, and `ath` = hash of the access token) with
every request. The authorisation server binds the token to the key's thumbprint
(`cnf.jkt`); the resource server checks proof signature, method, URL, freshness, replay and
binding. Validation code with tests is in
[PATTERNS.md](references/PATTERNS.md#dpop-validation-at-the-resource-server).

### Protected Resource Metadata (RFC 9728)

A resource server publishes `/.well-known/oauth-protected-resource` naming its
authorisation servers, scopes and DPoP requirements, and points to it from the `401`
challenge (`WWW-Authenticate: Bearer resource_metadata="…"`). Clients discover where to get
a token instead of being configured by hand — the mechanism MCP servers must implement.

## Validating a JWT

Most JWT vulnerabilities come from validating too little.

```python
import jwt
from jwt import PyJWKClient

jwks = PyJWKClient(f"{ISSUER}/.well-known/jwks.json", cache_keys=True)

REQUIRE_AT_JWT = True   # issuers following RFC 9068; some IdPs still send typ "JWT"

def verify(token: str) -> dict:
    typ = jwt.get_unverified_header(token).get("typ", "")
    if REQUIRE_AT_JWT and typ.lower() not in ("at+jwt", "application/at+jwt"):
        raise jwt.InvalidTokenError("not an access token")   # blocks id_token confusion
    key = jwks.get_signing_key_from_jwt(token).key
    return jwt.decode(
        token,
        key,
        algorithms=["ES256"],            # allowlist what your issuer uses; never read alg from the header
        issuer=ISSUER,                   # must match
        audience=AUDIENCE,               # must match: a token for another API is invalid
        options={"require": ["exp", "iat", "iss", "aud", "sub"]},
        leeway=30,                       # clock skew, not a grace period
    )
```

The failures this prevents, all seen in the wild: **`alg: none`**; **algorithm
confusion** (an RS256 public key used as an HS256 secret); **missing audience check** (a
token for another service accepted); **missing issuer check**; **token-type confusion**
(an id token or a logout token accepted as an access token); and **decoding without
verifying** in production code. Fetch JWKS over TLS, cache it, and refresh on an unknown
`kid` rather than pinning a key.

## Delegation and AI Agents

When service A — or an AI agent — calls B on a user's behalf, B must authorise the **user,
as delegated to that actor**, not the actor's own super-powers. A service token plus a
`X-User-Id` header is forgeable by anything that can reach B.

Use **OAuth token exchange (RFC 8693)**: the agent presents the user's token as
`subject_token` and its own credential as `actor_token`; the authorisation server checks a
recorded delegation grant and issues a new token whose `sub` is the user and whose `act`
claim names the agent.

```http
POST /token HTTP/1.1
Host: auth.example.com
Content-Type: application/x-www-form-urlencoded

grant_type=urn:ietf:params:oauth:grant-type:token-exchange
&subject_token=eyJ...user-access-token
&subject_token_type=urn:ietf:params:oauth:token-type:access_token
&actor_token=eyJ...agent-client-assertion
&actor_token_type=urn:ietf:params:oauth:token-type:jwt
&audience=https://api.example.com/bookings
&scope=bookings:read
```

```json
{
  "iss": "https://auth.example.com",
  "sub": "user-123",
  "aud": "https://api.example.com/bookings",
  "scope": "bookings:read",
  "act": { "sub": "agent:travel-assistant" },
  "exp": 1791480300
}
```

Rules for agentic delegation:

- **Down-scope only**: the issued scope is the intersection of what the user holds, what
  the delegation grant allows and what was requested — never a superset.
- **One audience per token**, minutes of lifetime, ideally DPoP-bound to the agent's key.
- **Explicit, revocable consent** per agent, visible to the user, with high-risk actions
  (payments, deletion, sharing) requiring step-up or human confirmation.
- **Authorise on both identities**: the resource server can allow "user may book" yet deny
  "agents may not cancel"; log `sub` and `act` on every call.
- **No token passthrough**: an MCP server or tool gateway obtains its own token for the
  upstream audience (MCP 2026-07-28; unchanged since 2025-11-25); it never forwards the token it received.
- Cross-domain chains (agent in one trust domain, API in another) are what
  draft-ietf-oauth-identity-chaining addresses — not yet an RFC as of 2026-10.

The authorisation-server side of the exchange, with tests, is in
[PATTERNS.md](references/PATTERNS.md#token-exchange-for-agents). For agent threat models
(prompt injection driving tool misuse), use the
[OWASP Top 10 for Agentic Applications 2026](https://genai.owasp.org/) — notably ASI01 Agent
Goal Hijack, ASI02 Tool Misuse & Exploitation and ASI03 Identity & Privilege Abuse.

## Sessions Versus Tokens

|                  | Server session     | Stateless JWT                         |
| ---------------- | ------------------ | ------------------------------------- |
| Revocation       | Immediate          | Not until expiry, without extra state |
| Scale            | Needs shared store | No lookup                             |
| Size             | Small cookie       | Larger, sent on every request         |
| Claims freshness | Always current     | Stale until refresh                   |

For first-party web applications, **server-side sessions in a cookie** are usually the
better choice: revocation works, and the cookie flags do the heavy lifting.

```python
response.set_cookie(
    "__Host-session",     # __Host- prefix: Secure, Path=/, no Domain — cannot be set by subdomains
    session_id,
    httponly=True,        # not readable by JavaScript
    secure=True,          # TLS only
    samesite="lax",       # CSRF mitigation; "strict" if no cross-site entry points
    max_age=8 * 3600,
    path="/",
)
```

Use short-lived access tokens with **rotating** refresh tokens where statelessness is
required; reuse detection turns a stolen refresh token into a detectable event
(implementation in [PATTERNS.md](references/PATTERNS.md#refresh-token-rotation-with-reuse-detection)).
Regenerate the session identifier at login and at every privilege change.

### Continuous access evaluation

Sessions and tokens outlive the conditions under which they were issued. The OpenID
**Shared Signals Framework** with **CAEP** lets an identity provider push events —
`session-revoked`, `credential-change`, `token-claims-change`, `device-compliance-change`,
`assurance-level-change`, `risk-level-change` — as signed Security Event Tokens to relying
parties, which revoke sessions or demand step-up within seconds instead of at expiry.
**RISC** carries account-level events (compromise, disablement). Subscribe your
applications to the IdP's SSF transmitter where supported; a receiver is in
[PATTERNS.md](references/PATTERNS.md#caep-receiver).

## Authorisation Models

**RBAC** — permissions attach to roles, roles to users. Simple, auditable, and
sufficient for most applications.

**ABAC** — decisions evaluate attributes of subject, resource, action and context.
Necessary when rules depend on data: ownership, department, time, location, amount.

**ReBAC** — decisions follow relationships in a graph (Zanzibar-style: OpenFGA, SpiceDB).
Fits document sharing and hierarchical resources where "can view because they can view the
parent folder" is the rule.

Most systems need RBAC for coarse capability plus ownership checks for the rest. Reach for
a policy engine (OPA/Rego, Cedar, OpenFGA) when the rules genuinely warrant it; the AuthZEN
Authorization API gives PEPs a standard way to ask any of them for a decision.

```python
@dataclass(frozen=True)
class Decision:
    allowed: bool
    reason: str = ""

def authorise(user: User, action: str, resource: Resource) -> Decision:
    if action not in ROLE_PERMISSIONS.get(user.role, ()):
        return Decision(False, f"role {user.role} lacks {action}")
    if resource.tenant_id != user.tenant_id:
        return Decision(False, "cross-tenant access")
    if action.startswith("invoice:approve") and resource.amount_minor > user.approval_limit_minor:
        return Decision(False, "above approval limit")
    return Decision(True)
```

Keep the decision in one place, return a reason, and log denials. Scattering
`if user.role == "admin"` through the codebase makes the policy unknowable and
unreviewable.

## Multi-Tenancy

Tenant isolation is the highest-severity boundary in a SaaS application.

```python
# Bind the tenant at the session boundary, not per query
@contextmanager
def tenant_scope(session, tenant_id: str):
    session.execute(text("SELECT set_config('app.tenant_id', :t, true)"), {"t": tenant_id})
    yield session
```

```sql
-- The database enforces it, so a forgotten WHERE cannot leak
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices FORCE ROW LEVEL SECURITY;      -- applies to the table owner too
CREATE POLICY tenant_isolation ON invoices
    USING (tenant_id = current_setting('app.tenant_id')::uuid);
```

`set_config(..., true)` is transaction-local, like `SET LOCAL`, but accepts a bind
parameter. Defence in depth: scope in the query, enforce at the database, and test that a
request authenticated as tenant A returns nothing belonging to tenant B — for every
resource type, not once.

## Best Practices

- **Deny by default.** An endpoint with no explicit policy must reject; new routes are
  then safe by omission.
- **Authorise at every layer**, including internal service calls. A service mesh does not
  know your object model.
- **Use a vetted identity provider.** Implementing OIDC from scratch is a large, ongoing
  security liability.
- **Passkeys first**, offered to everyone and required for administrators; passwords only
  as a 15-character, blocklisted fallback.
- **Short access tokens** (5–15 minutes), audience-restricted, sender-constrained for
  high-value APIs; rotating refresh tokens with reuse detection.
- **Delegate with token exchange**, never by forwarding tokens or trusting identity
  headers — this is how agents get least privilege.
- **Re-authenticate for sensitive actions** — changing an email, adding a payout
  destination, registering a new authenticator.
- **Subscribe to revocation signals** (CAEP/RISC) so a disabled account loses access in
  seconds, not at token expiry.
- **Audit authorisation decisions**: actor, delegated subject, action, resource, outcome,
  reason.
- **Return 404 rather than 403** where existence itself is sensitive.

## Anti-Patterns

- **Route-level checks only** — the BOLA pattern, and the most exploited flaw in APIs.
- **Trusting a client-supplied identifier** for the tenant or user.
- **`alg` read from the token header**, or no `typ`/audience check.
- **Long-lived bearer tokens with no revocation path.**
- **Session tokens in `localStorage`** — readable by any XSS.
- **Password composition rules and forced 90-day rotation** — contrary to SP 800-63-4 and
  they push users to predictable patterns.
- **SMS OTP for administrators** — SIM swap and real-time phishing defeat it.
- **Passkeys with an email-link recovery path** — the mailbox becomes the real credential.
- **Agents holding a user's full token or a service super-token** — a prompt injection
  away from acting with every permission at once.
- **Role checks scattered through handlers** — unauditable.
- **Hiding UI as authorisation** — the API is the boundary.
- **Different error messages** for unknown user and wrong password — user enumeration.

## Reference Documentation

- [Implementation Patterns](references/PATTERNS.md) — passkeys end to end (server and
  browser), complete OIDC integration with PAR and `iss` checks, DPoP validation, RFC 9728
  metadata, token exchange for agents, CAEP receiver, refresh-token rotation, API gateway
  authorisation, service-to-service auth, policy engines and AuthZEN, permission modelling,
  legacy migration, and access-control testing

## Resources

- [NIST SP 800-63-4 Digital Identity Guidelines](https://pages.nist.gov/800-63-4/) and [SP 800-63B-4 Authentication](https://pages.nist.gov/800-63-4/sp800-63b.html)
- [OAuth 2.0 Security Best Current Practice (RFC 9700)](https://www.rfc-editor.org/rfc/rfc9700.html)
- [OAuth 2.1 draft](https://datatracker.ietf.org/doc/draft-ietf-oauth-v2-1/)
- [DPoP (RFC 9449)](https://www.rfc-editor.org/rfc/rfc9449.html), [Protected Resource Metadata (RFC 9728)](https://www.rfc-editor.org/rfc/rfc9728.html), [Token Exchange (RFC 8693)](https://www.rfc-editor.org/rfc/rfc8693.html), [PAR (RFC 9126)](https://www.rfc-editor.org/rfc/rfc9126.html)
- [JWT Best Current Practices (RFC 8725)](https://www.rfc-editor.org/rfc/rfc8725.html), [JWT Access Tokens (RFC 9068)](https://www.rfc-editor.org/rfc/rfc9068.html)
- [OpenID Connect Core](https://openid.net/specs/openid-connect-core-1_0.html)
- [W3C Web Authentication Level 3](https://www.w3.org/TR/webauthn-3/) and [passkeys.dev](https://passkeys.dev/)
- [OpenID Shared Signals Framework 1.0](https://openid.net/specs/openid-sharedsignals-framework-1_0-final.html) and [CAEP 1.0](https://openid.net/specs/openid-caep-1_0-final.html)
- [OpenID AuthZEN Authorization API 1.0](https://openid.net/specs/authorization-api-1_0.html)
- [OWASP Authentication Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)
- [OWASP API Security Top 10 2023](https://owasp.org/API-Security/editions/2023/en/0x11-t10/)
