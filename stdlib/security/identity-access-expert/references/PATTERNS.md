# Identity and Access — Implementation Patterns

Reference material for the `identity-access-expert` skill. See [SKILL.md](../SKILL.md).

The Python examples were run on 2026-10-08 with Python 3.13, FastAPI 0.143, PyJWT 2.15,
py_webauthn 3.0 and cryptography 50. Names such as `sessions`, `creds`, `challenges`,
`repo` and `audit` stand for your own persistence and logging layer.

## Contents

1. [Passkeys end to end](#passkeys-end-to-end)
2. [Complete OIDC integration](#complete-oidc-integration)
3. [DPoP validation at the resource server](#dpop-validation-at-the-resource-server)
4. [Protected Resource Metadata (RFC 9728)](#protected-resource-metadata-rfc-9728)
5. [Token exchange for agents](#token-exchange-for-agents)
6. [CAEP receiver](#caep-receiver)
7. [Refresh-token rotation with reuse detection](#refresh-token-rotation-with-reuse-detection)
8. [API gateway authorisation](#api-gateway-authorisation)
9. [Service-to-service](#service-to-service)
10. [Policy engines](#policy-engines)
11. [Permission modelling](#permission-modelling)
12. [Migrating legacy authentication](#migrating-legacy-authentication)
13. [Testing access control](#testing-access-control)

---

## Passkeys end to end

### Server (FastAPI + py_webauthn)

```python
"""Passkey registration and sign-in with py_webauthn 3.x (FastAPI)."""
import json

from fastapi import APIRouter, HTTPException, Request
from webauthn import (
    generate_authentication_options,
    generate_registration_options,
    options_to_json,
    verify_authentication_response,
    verify_registration_response,
)
from webauthn.helpers import base64url_to_bytes
from webauthn.helpers.exceptions import InvalidAuthenticationResponse, InvalidRegistrationResponse
from webauthn.helpers.structs import (
    AuthenticatorSelectionCriteria,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

RP_ID = "example.com"                       # registrable domain; passkeys are bound to it
RP_NAME = "Example"
ORIGINS = ["https://example.com"]           # exact origins allowed to use the RP ID

router = APIRouter()


@router.post("/passkeys/register/options")
async def register_options(request: Request):
    user = await current_user(request)                       # must already be authenticated
    options = generate_registration_options(
        rp_id=RP_ID,
        rp_name=RP_NAME,
        user_id=user.webauthn_handle,                         # random 32-64 bytes, never the email
        user_name=user.email,
        user_display_name=user.display_name,
        authenticator_selection=AuthenticatorSelectionCriteria(
            resident_key=ResidentKeyRequirement.REQUIRED,     # discoverable: enables username-less sign-in
            user_verification=UserVerificationRequirement.REQUIRED,
        ),
        exclude_credentials=[                                 # no duplicate passkeys per authenticator
            PublicKeyCredentialDescriptor(id=c.credential_id) for c in await creds.for_user(user.id)
        ],
    )
    await challenges.put(request, "register", options.challenge, ttl=300)
    return json.loads(options_to_json(options))


@router.post("/passkeys/register/verify")
async def register_verify(request: Request):
    user = await current_user(request)
    challenge = await challenges.pop(request, "register")    # single use
    if challenge is None:
        raise HTTPException(400, "challenge expired")
    body = await request.json()
    try:
        verified = verify_registration_response(
            credential=body,
            expected_challenge=challenge,
            expected_rp_id=RP_ID,
            expected_origin=ORIGINS,
            require_user_verification=True,
        )
    except InvalidRegistrationResponse:
        raise HTTPException(400, "registration failed") from None
    await creds.add(
        user_id=user.id,
        credential_id=verified.credential_id,
        public_key=verified.credential_public_key,
        sign_count=verified.sign_count,
        backed_up=verified.credential_backed_up,              # True = synced passkey
        device_type=verified.credential_device_type.value,    # "single_device" | "multi_device"
        aaguid=verified.aaguid,                                # authenticator model, if disclosed
        transports=body.get("response", {}).get("transports", []),
    )
    await audit("passkey.registered", user.id)
    await notify_user(user, "A passkey was added to your account")
    return {"ok": True}


@router.post("/passkeys/login/options")
async def login_options(request: Request):
    options = generate_authentication_options(
        rp_id=RP_ID,
        user_verification=UserVerificationRequirement.REQUIRED,
        allow_credentials=[],                                 # empty: discoverable credentials, no username
    )
    await challenges.put(request, "login", options.challenge, ttl=300)
    return json.loads(options_to_json(options))


@router.post("/passkeys/login/verify")
async def login_verify(request: Request):
    challenge = await challenges.pop(request, "login")
    if challenge is None:
        raise HTTPException(400, "challenge expired")
    body = await request.json()
    stored = await creds.get(base64url_to_bytes(body["rawId"]))
    if stored is None:
        raise HTTPException(401, "authentication failed")
    try:
        verified = verify_authentication_response(
            credential=body,
            expected_challenge=challenge,
            expected_rp_id=RP_ID,
            expected_origin=ORIGINS,
            credential_public_key=stored.public_key,
            credential_current_sign_count=stored.sign_count,
            require_user_verification=True,
        )
    except InvalidAuthenticationResponse:
        raise HTTPException(401, "authentication failed") from None
    # Synced passkeys usually report sign_count 0; a decreasing non-zero counter suggests cloning.
    await creds.update(stored.credential_id, sign_count=verified.new_sign_count,
                       backed_up=verified.credential_backed_up)
    # Record what was used: synced passkeys satisfy AAL2; AAL3 needs a device-bound,
    # non-exportable key (and a validated authenticator), so step-up checks can tell them apart.
    return await start_session(request, stored.user_id, method="passkey",
                               synced=verified.credential_backed_up)
```

Load-bearing details: the challenge is stored server-side and **popped** (single use);
`expected_origin` is an exact list, not a pattern; user verification is required on both
ceremonies; the `user_id` handle is random and never the email (it is stored on the
authenticator and may be visible); and every new authenticator triggers a notification,
because silently adding a passkey is how account takeovers persist.

### Browser

```html
<!-- Conditional UI: passkeys appear in the username field's autofill list -->
<input type="text" name="username" autocomplete="username webauthn" />
```

```js
// WebAuthn Level 3 JSON helpers. For browsers without them, use @simplewebauthn/browser.
async function postJSON(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json();
}

export async function registerPasskey() {
  const options = await postJSON('/passkeys/register/options');
  const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(options);
  const credential = await navigator.credentials.create({ publicKey });
  await postJSON('/passkeys/register/verify', credential.toJSON());
}

export async function passkeyAutofill() {
  if (!(await PublicKeyCredential.isConditionalMediationAvailable?.())) return;
  const options = await postJSON('/passkeys/login/options');
  const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(options);
  // Resolves only when the user picks a passkey from autofill
  const credential = await navigator.credentials.get({
    publicKey,
    mediation: 'conditional',
  });
  await postJSON('/passkeys/login/verify', credential.toJSON());
  window.location.assign('/');
}
```

Call `passkeyAutofill()` on page load of the sign-in form. For a "Sign in with a passkey"
button, call `navigator.credentials.get({ publicKey })` without `mediation` — but abort
the pending conditional request first (pass an `AbortSignal`), because only one WebAuthn
request may be outstanding.

**Using one passkey on sibling domains** (`example.com`, `example.fr`): WebAuthn Level 3
related-origin requests let the RP ID's domain publish the allowed origins at
`https://example.com/.well-known/webauthn` (`{"origins": ["https://example.fr"]}`); add the
same origins to `expected_origin` on the server.

---

## Complete OIDC integration

```python
import base64
import hashlib
import secrets
from urllib.parse import urlencode

import httpx
import jwt
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import RedirectResponse

router = APIRouter()
jwks = jwt.PyJWKClient(JWKS_URI, cache_keys=True)


@router.get("/login")
async def login(request: Request):
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(
        hashlib.sha256(verifier.encode()).digest()
    ).rstrip(b"=").decode()

    state, nonce = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    # Server-side, tied to the browser session - never in a readable cookie
    await sessions.put(request.session["sid"],
                       {"pkce_verifier": verifier, "state": state, "nonce": nonce},
                       ttl=600)

    params = {
        "response_type": "code",
        "client_id": CLIENT_ID,
        "redirect_uri": REDIRECT_URI,          # must match the registered value exactly
        "scope": "openid profile email",
        "state": state,
        "nonce": nonce,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
    }
    # Pushed Authorization Request (RFC 9126): parameters travel server-to-server,
    # the browser only carries an opaque request_uri.
    async with httpx.AsyncClient(timeout=10) as client:
        par = await client.post(PAR_ENDPOINT, data=params, auth=(CLIENT_ID, CLIENT_SECRET))
    par.raise_for_status()
    return RedirectResponse(f"{AUTH_ENDPOINT}?" + urlencode(
        {"client_id": CLIENT_ID, "request_uri": par.json()["request_uri"]}))


@router.get("/callback")
async def callback(request: Request, code: str | None = None, state: str | None = None,
                   iss: str | None = None, error: str | None = None):
    if error:
        raise HTTPException(400, "authentication failed")

    stored = await sessions.pop(request.session["sid"])
    if not stored or not secrets.compare_digest(state or "", stored["state"]):
        raise HTTPException(400, "invalid state")        # CSRF on the login endpoint
    if AS_METADATA.get("authorization_response_iss_parameter_supported") and iss != ISSUER:
        raise HTTPException(400, "issuer mismatch")      # RFC 9207 mix-up defence

    async with httpx.AsyncClient(timeout=10) as client:
        response = await client.post(TOKEN_ENDPOINT, data={
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": REDIRECT_URI,
            "code_verifier": stored["pkce_verifier"],
        }, auth=(CLIENT_ID, CLIENT_SECRET))              # confidential clients only
    response.raise_for_status()
    tokens = response.json()

    claims = verify_id_token(tokens["id_token"], expected_nonce=stored["nonce"])

    # New session id after authentication: prevents session fixation
    request.session.clear()
    request.session["sid"] = await sessions.create(user_id=claims["sub"],
                                                   acr=claims.get("acr"), amr=claims.get("amr"))
    return RedirectResponse("/")


def verify_id_token(id_token: str, expected_nonce: str) -> dict:
    key = jwks.get_signing_key_from_jwt(id_token).key
    claims = jwt.decode(
        id_token, key,
        algorithms=["ES256", "RS256"],                   # what your provider actually uses
        issuer=ISSUER,
        audience=CLIENT_ID,                              # an id_token is addressed to the client
        options={"require": ["exp", "iat", "iss", "aud", "sub", "nonce"]},
        leeway=30,
    )
    if not secrets.compare_digest(claims["nonce"], expected_nonce):
        raise jwt.InvalidTokenError("nonce mismatch")    # replayed or injected id_token
    return claims
```

Load-bearing details: `state` compared with `compare_digest`; the `iss` response
parameter checked when the provider supports it; the `nonce` checked inside the id token
rather than only sent; PAR so the request cannot be altered in the browser; and the
session identifier regenerated after login. Keep `acr`/`amr` in the session so later
step-up decisions know how the user authenticated.

---

## DPoP validation at the resource server

```python
"""DPoP (RFC 9449) proof validation at a resource server."""
import base64
import hashlib
import json
import time
from urllib.parse import urlsplit, urlunsplit

import jwt

ALLOWED_DPOP_ALGS = {"ES256", "EdDSA"}
MAX_PROOF_AGE = 60          # seconds; proofs are single-use and short-lived
CLOCK_SKEW = 5


class DPoPError(Exception):
    pass


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def jwk_thumbprint(jwk: dict) -> str:
    """RFC 7638 SHA-256 thumbprint over the required members only, sorted, no whitespace."""
    required = {"EC": ("crv", "kty", "x", "y"), "OKP": ("crv", "kty", "x"), "RSA": ("e", "kty", "n")}
    members = {k: jwk[k] for k in required[jwk["kty"]]}
    canonical = json.dumps(members, separators=(",", ":"), sort_keys=True).encode()
    return b64url(hashlib.sha256(canonical).digest())


def normalise_htu(url: str) -> str:
    parts = urlsplit(url)
    return urlunsplit((parts.scheme.lower(), parts.netloc.lower(), parts.path, "", ""))


def verify_dpop(proof: str, *, method: str, url: str, access_token: str | None,
                expected_jkt: str | None, seen_jti) -> dict:
    """Validate a DPoP proof; return its claims. `seen_jti(jti, ttl)` must return True if new."""
    header = jwt.get_unverified_header(proof)
    if header.get("typ") != "dpop+jwt":
        raise DPoPError("typ must be dpop+jwt")
    if header.get("alg") not in ALLOWED_DPOP_ALGS:
        raise DPoPError("alg not allowed")
    jwk = header.get("jwk")
    if not isinstance(jwk, dict) or "d" in jwk:          # must be a public key
        raise DPoPError("missing or private jwk")

    key = jwt.PyJWK(jwk, algorithm=header["alg"]).key
    claims = jwt.decode(proof, key, algorithms=[header["alg"]],
                        options={"require": ["jti", "htm", "htu", "iat"], "verify_aud": False})

    if claims["htm"] != method.upper():
        raise DPoPError("htm mismatch")
    if normalise_htu(claims["htu"]) != normalise_htu(url):
        raise DPoPError("htu mismatch")
    now = time.time()
    if not (now - MAX_PROOF_AGE <= claims["iat"] <= now + CLOCK_SKEW):
        raise DPoPError("proof too old or from the future")
    if not seen_jti(claims["jti"], MAX_PROOF_AGE + CLOCK_SKEW):
        raise DPoPError("replayed proof")

    if access_token is not None:                         # resource request: bind proof to token
        if claims.get("ath") != b64url(hashlib.sha256(access_token.encode()).digest()):
            raise DPoPError("ath mismatch")
        if expected_jkt != jwk_thumbprint(jwk):           # token's cnf.jkt must match the key
            raise DPoPError("token not bound to this key")
    return claims
```

Usage in a request handler: read `Authorization: DPoP <token>` and the `DPoP` header,
validate the access token as in SKILL.md (audience, issuer, expiry), take `cnf.jkt` from
it, then call `verify_dpop(proof, method=request.method, url=str(request.url),
access_token=token, expected_jkt=claims["cnf"]["jkt"], seen_jti=replay_cache.add)`.
`seen_jti` must be backed by a shared store (Redis `SET NX` with a TTL) when the API runs
on several instances. For stronger freshness, the server can issue a `DPoP-Nonce` header
and require it in the next proof's `nonce` claim (RFC 9449 §8).

Verified behaviour: a valid proof passes, including a differently-cased host and a query
string in the request URL; replayed proofs, wrong methods, stale `iat` and a mismatched
`ath` are rejected; `jwk_thumbprint` reproduces the RFC 7638 test vector.

---

## Protected Resource Metadata (RFC 9728)

```python
"""RFC 9728 Protected Resource Metadata and the matching 401 challenge."""
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

RESOURCE = "https://api.example.com"
METADATA_URL = f"{RESOURCE}/.well-known/oauth-protected-resource"

app = FastAPI()


@app.get("/.well-known/oauth-protected-resource")
async def protected_resource_metadata() -> dict:
    return {
        "resource": RESOURCE,                                  # must equal the URL it is served for
        "authorization_servers": ["https://auth.example.com"],
        "scopes_supported": ["invoices:read", "invoices:approve"],
        "bearer_methods_supported": ["header"],                 # never "query"
        "dpop_signing_alg_values_supported": ["ES256", "EdDSA"],
        "dpop_bound_access_tokens_required": True,
        "resource_documentation": "https://developer.example.com/api",
    }


def unauthorised(scope: str | None = None, error: str | None = None) -> JSONResponse:
    params = [f'resource_metadata="{METADATA_URL}"']
    if error:
        params.insert(0, f'error="{error}"')
    if scope:
        params.append(f'scope="{scope}"')
    return JSONResponse(
        status_code=401,
        content={"error": error or "unauthorized"},
        headers={"WWW-Authenticate": "DPoP " + ", ".join(params) + ', algs="ES256 EdDSA"'},
    )


@app.get("/invoices")
async def list_invoices(request: Request):
    if "authorization" not in request.headers:
        return unauthorised(scope="invoices:read")
    return {"items": []}
```

A request without credentials receives:

```http
HTTP/1.1 401 Unauthorized
WWW-Authenticate: DPoP resource_metadata="https://api.example.com/.well-known/oauth-protected-resource", scope="invoices:read", algs="ES256 EdDSA"
```

Clients (including MCP clients) follow `resource_metadata`, read `authorization_servers`,
then run the authorisation-code flow with `resource=https://api.example.com` so the token
is audience-restricted. If the resource also accepts plain bearer tokens during a
transition, send a `Bearer` challenge alongside the `DPoP` one.

---

## Token exchange for agents

The authorisation server's side of RFC 8693 for an AI agent acting on behalf of a user:

```python
"""RFC 8693 token exchange at the authorisation server: an AI agent acting for a user."""
import time
import uuid
from dataclasses import dataclass

import jwt

TOKEN_EXCHANGE = "urn:ietf:params:oauth:grant-type:token-exchange"
ACCESS_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token"
JWT_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:jwt"


@dataclass(frozen=True)
class DelegationGrant:
    """A user's recorded consent: this agent may act for me, on these audiences and scopes."""
    user: str
    agent: str
    audiences: frozenset[str]
    scopes: frozenset[str]
    expires_at: float


class ExchangeDenied(Exception):
    """Maps to OAuth error invalid_grant / invalid_target / invalid_scope."""


def exchange(form: dict, *, verify_subject_token, verify_actor_token, grants, signing_key,
             issuer: str, max_ttl: int = 300) -> dict:
    if form.get("grant_type") != TOKEN_EXCHANGE:
        raise ExchangeDenied("unsupported_grant_type")
    if form.get("subject_token_type") != ACCESS_TOKEN_TYPE or form.get("actor_token_type") != JWT_TOKEN_TYPE:
        raise ExchangeDenied("invalid_request: unsupported token types")

    subject = verify_subject_token(form["subject_token"])     # the user's token, audience = this AS
    actor = verify_actor_token(form["actor_token"])           # the agent's own credential
    audience = form.get("audience") or form.get("resource")
    requested = set(form.get("scope", "").split())

    grant = grants.get((subject["sub"], actor["sub"]))
    if grant is None or grant.expires_at < time.time():
        raise ExchangeDenied("invalid_grant: no delegation from this user to this agent")
    if audience not in grant.audiences:
        raise ExchangeDenied("invalid_target")
    # Down-scope only: never more than the user had, the grant allows, or was requested.
    user_scopes = set(subject.get("scope", "").split())
    scopes = requested & user_scopes & grant.scopes
    if not scopes:
        raise ExchangeDenied("invalid_scope")

    now = int(time.time())
    act = {"sub": actor["sub"]}
    if "act" in subject:                                     # preserve an existing delegation chain
        act["act"] = subject["act"]
    claims = {
        "iss": issuer,
        "sub": subject["sub"],                               # the user remains the subject
        "aud": audience,
        "scope": " ".join(sorted(scopes)),
        "act": act,                                          # RFC 8693 §4.1: who is acting
        "client_id": actor["sub"],
        "iat": now,
        "exp": now + min(max_ttl, int(grant.expires_at) - now),
        "jti": str(uuid.uuid4()),
    }
    token = jwt.encode(claims, signing_key, algorithm="ES256", headers={"typ": "at+jwt"})
    return {
        "access_token": token,
        "issued_token_type": ACCESS_TOKEN_TYPE,
        "token_type": "Bearer",
        "expires_in": claims["exp"] - now,
        "scope": claims["scope"],
    }
```

Behaviour verified by test: an agent with a delegation grant for the bookings API asking
for `bookings:read bookings:create payments:write` receives a five-minute token for
`bookings:create bookings:read` only (`sub` = the user, `act.sub` = the agent); the same
agent asking for the payments audience is refused with `invalid_target`.

Design notes:

- **The delegation grant is a first-class object** the user can see and revoke, created by
  an explicit consent step — not inferred from the agent having the user's token.
- **`act` nests**: if an agent calls a sub-agent that exchanges again, the chain is
  preserved (`act: {sub: sub-agent, act: {sub: agent}}`), so the resource server and the
  audit log see every hop.
- **Bind the issued token** to the agent's key (DPoP) where the agent runtime supports it,
  so a token leaked through a log or a tool output cannot be replayed elsewhere.
- **Resource servers authorise on both** `sub` and `act`: a policy may permit a user to
  delete records but forbid any agent from doing so without step-up confirmation.

---

## CAEP receiver

Push delivery (RFC 8935) of CAEP events from an identity provider's Shared Signals
transmitter:

```python
"""Receive CAEP events (OpenID SSF 1.0, push delivery per RFC 8935) and act on them."""
import jwt
from fastapi import FastAPI, Request, Response

TRANSMITTER_ISSUER = "https://idp.example.com"
RECEIVER_AUDIENCE = "https://app.example.com"
jwks = jwt.PyJWKClient(f"{TRANSMITTER_ISSUER}/jwks.json", cache_keys=True)

SESSION_REVOKED = "https://schemas.openid.net/secevent/caep/event-type/session-revoked"
CREDENTIAL_CHANGE = "https://schemas.openid.net/secevent/caep/event-type/credential-change"

app = FastAPI()


def subject_user(subject: dict) -> str | None:
    """SSF subjects are typed identifiers; map the formats you accept to a local user."""
    fmt = subject.get("format")
    if fmt == "iss_sub" and subject.get("iss") == TRANSMITTER_ISSUER:
        return subject["sub"]
    if fmt == "email":
        return users.id_for_verified_email(subject["email"])
    return None


@app.post("/ssf/events")
async def receive(request: Request) -> Response:
    if request.headers.get("content-type", "").split(";")[0] != "application/secevent+jwt":
        return Response(status_code=400)
    token = (await request.body()).decode()
    try:
        header = jwt.get_unverified_header(token)
        if header.get("typ") != "secevent+jwt":
            raise jwt.InvalidTokenError("typ")
        key = jwks.get_signing_key_from_jwt(token).key
        set_claims = jwt.decode(token, key, algorithms=["ES256", "RS256"],
                                issuer=TRANSMITTER_ISSUER, audience=RECEIVER_AUDIENCE,
                                options={"require": ["iss", "aud", "iat", "jti"]})
    except jwt.PyJWTError:
        return Response(status_code=400)                 # RFC 8935: reject, transmitter may retry

    if not await seen_sets.add(set_claims["jti"]):         # idempotent: SETs can be redelivered
        return Response(status_code=202)

    user_id = subject_user(set_claims.get("sub_id", {}))
    for event_type in set_claims.get("events", {}):
        if user_id and event_type == SESSION_REVOKED:
            await sessions.revoke_all(user_id)               # and refresh tokens, and caches
        elif user_id and event_type == CREDENTIAL_CHANGE:
            await sessions.require_reauthentication(user_id)
    return Response(status_code=202)
```

Register the stream with the transmitter (discovered at
`/.well-known/ssf-configuration` on the issuer), requesting only the event types you act
on. The receiver must be idempotent (SETs may be redelivered), fast (respond `202` and
process asynchronously if revocation is slow), and must revoke refresh tokens and any
cached authorisation decisions, not just the web session. Verified by test: a signed
`session-revoked` event revokes the user's sessions once; a replay is accepted without
re-processing; a malformed body is rejected with `400`.

---

## Refresh-token rotation with reuse detection

```python
async def refresh(presented: str) -> TokenPair:
    record = await store.get(hash_token(presented))      # store hashes, never raw tokens
    if record is None:
        raise Unauthorised()
    if record.used:
        # This token was already exchanged - it was stolen and replayed.
        await store.revoke_family(record.family_id)
        alert("refresh token reuse", family=record.family_id, user=record.user_id)
        raise Unauthorised()
    await store.mark_used(record.id)
    return await issue_pair(record.user_id, family_id=record.family_id)
```

Make `mark_used` atomic (a conditional update) so two concurrent refreshes cannot both
succeed, and allow a few seconds of grace for a legitimate client retrying after a lost
response if your clients need it. Public clients must rotate refresh tokens or
sender-constrain them (RFC 9700).

---

## API Gateway Authorisation

Authenticate once at the edge, authorise in the service. The gateway cannot know
whether _this_ user owns _that_ invoice.

```python
from fastapi import Depends, HTTPException, Security
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

bearer = HTTPBearer(auto_error=False)


async def current_principal(
    credentials: HTTPAuthorizationCredentials | None = Security(bearer),
) -> Principal:
    if credentials is None:
        raise HTTPException(401, "authentication required")
    try:
        claims = verify(credentials.credentials)
    except jwt.PyJWTError:
        raise HTTPException(401, "invalid token") from None

    return Principal(
        subject=claims["sub"],
        tenant_id=claims["tenant_id"],
        scopes=set(claims.get("scope", "").split()),
    )


def requires(*scopes: str):
    """Coarse capability check. Object-level checks still happen in the handler."""
    async def dependency(principal: Principal = Depends(current_principal)) -> Principal:
        missing = set(scopes) - principal.scopes
        if missing:
            raise HTTPException(403, f"missing scope: {', '.join(sorted(missing))}")
        return principal
    return dependency


@router.post("/invoices/{invoice_id}/approve")
async def approve(invoice_id: str, principal: Principal = Depends(requires("invoices:approve"))):
    invoice = await repo.get_for_tenant(invoice_id, principal.tenant_id)
    if invoice is None:
        raise HTTPException(404)
    if invoice.amount_minor > await approval_limit(principal):
        raise HTTPException(403, "above approval limit")
    return await service.approve(invoice, actor=principal.subject)
```

Enforce deny-by-default globally so a new endpoint without a dependency is not
silently public:

```python
app = FastAPI(dependencies=[Depends(current_principal)])   # then opt out explicitly
```

---

## Service-to-Service

Never share a static API key between services. Two workable patterns:

**mTLS**, where the certificate is the identity:

```python
context = ssl.create_default_context(ssl.Purpose.SERVER_AUTH, cafile="ca.pem")
context.load_cert_chain("client.pem", "client-key.pem")
context.verify_mode = ssl.CERT_REQUIRED
context.check_hostname = True
```

**Client credentials with a short-lived token**, cached and refreshed early:

```python
class ServiceTokenCache:
    def __init__(self) -> None:
        self._token: str | None = None
        self._expires_at: float = 0.0
        self._lock = asyncio.Lock()

    async def get(self) -> str:
        if self._token and time.monotonic() < self._expires_at - 60:
            return self._token
        async with self._lock:
            if self._token and time.monotonic() < self._expires_at - 60:
                return self._token          # another coroutine refreshed it
            data = await fetch_client_credentials_token()
            self._token = data["access_token"]
            self._expires_at = time.monotonic() + data["expires_in"]
            return self._token
```

Refreshing 60 seconds early avoids a thundering herd of 401s at expiry; the lock
avoids every concurrent request fetching its own token.

### Propagating user identity

When service A calls service B on a user's behalf, B must authorise as the
**user**, not as A. Use token exchange (RFC 8693, [below](#token-exchange-for-agents))
or a signed assertion carrying the original subject. Passing a service token and a
user id header is trivially forgeable by anything that can reach B.

Prefer `private_key_jwt` (RFC 7523) or mTLS client authentication (RFC 8705) over a
shared `client_secret` for the client-credentials call itself: the private key never
leaves the workload, and the authorisation server stores only a public key.

---

## Policy Engines

Externalise policy when rules are numerous, change independently of code, or must
be auditable by non-developers.

```rego
package invoices

import rego.v1

default allow := false

allow if {
    input.action == "read"
    input.resource.tenant_id == input.subject.tenant_id
    "invoices:read" in input.subject.scopes
}

allow if {
    input.action == "approve"
    input.resource.tenant_id == input.subject.tenant_id
    "invoices:approve" in input.subject.scopes
    input.resource.amount_minor <= input.subject.approval_limit_minor
    input.subject.id != input.resource.created_by      # separation of duties
}
```

```python
async def check(subject, action, resource) -> bool:
    response = await opa.post("/v1/data/invoices/allow", json={
        "input": {"subject": subject.dict(), "action": action, "resource": resource.dict()}
    }, timeout=0.25)
    return response.json().get("result", False)         # fail closed on absence
```

Run the engine as a sidecar rather than a network hop, cache decisions briefly,
and **fail closed** on timeout. An authorisation service that fails open converts
its own outage into a security incident.

### AuthZEN: a standard question for any PDP

The OpenID AuthZEN Authorization API 1.0 (final, January 2026) standardises the
PEP-to-PDP call, so the application does not depend on one engine's API. The default
evaluation endpoint is `POST /access/v1/evaluation`; PDP metadata lives at
`/.well-known/authzen-configuration`.

```http
POST /access/v1/evaluation HTTP/1.1
Host: pdp.internal
Content-Type: application/json

{
  "subject":  { "type": "user", "id": "user-123", "properties": { "tenant_id": "acme" } },
  "resource": { "type": "invoice", "id": "inv-42", "properties": { "tenant_id": "acme", "amount_minor": 125000 } },
  "action":   { "name": "approve" },
  "context":  { "actor": "agent:finance-assistant" }
}
```

```json
{ "decision": true }
```

Pass the delegating actor (an agent or service) in `context` or as subject properties so
policies can distinguish "the user approves" from "an agent approves for the user".

---

## Permission Modelling

```sql
CREATE TABLE roles (
    id         BIGSERIAL PRIMARY KEY,
    tenant_id  UUID NOT NULL,
    name       TEXT NOT NULL,
    UNIQUE (tenant_id, name)
);

CREATE TABLE role_permissions (
    role_id     BIGINT REFERENCES roles(id) ON DELETE CASCADE,
    permission  TEXT NOT NULL,          -- "invoices:approve"
    PRIMARY KEY (role_id, permission)
);

CREATE TABLE user_roles (
    user_id    UUID,
    role_id    BIGINT REFERENCES roles(id) ON DELETE CASCADE,
    granted_by UUID NOT NULL,
    granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ,             -- time-bounded elevation
    PRIMARY KEY (user_id, role_id)
);
```

Name permissions `resource:action`, keep them fine-grained, and compose them into
roles. Coarse permissions such as `admin` cannot be granted partially, so they
end up granted fully.

`expires_at` supports temporary elevation, which is how privileged access should
normally be granted. Expire it in a background job **and** filter on it at read
time — the job will fail one day.

---

## Migrating Legacy Authentication

Cut over gradually; a big-bang identity migration locks users out.

1. **Add the new provider alongside**, accepting both credentials.
2. **Migrate password hashes lazily**: on successful login against the old hash,
   re-hash with the new algorithm and store it.

```python
def verify_and_upgrade(user, password: str) -> bool:
    if user.hash_algorithm == "legacy-sha1":
        if not hmac.compare_digest(legacy_hash(password, user.salt), user.password_hash):
            return False
        user.password_hash = argon2.hash(password)      # upgrade in place
        user.hash_algorithm = "argon2id"
        user.save()
        return True
    return argon2.verify(user.password_hash, password)
```

3. **Track migration progress** and communicate a deadline for the remainder.
4. **Force re-authentication** for accounts that never log in during the window,
   rather than leaving the legacy path enabled indefinitely.
5. **Remove the legacy path** and delete the old hashes.

Never migrate by asking every user to reset their password at once — completion
rates are poor and support load is severe. Lazy upgrade converts the active
majority silently.

### From passwords to passkeys

1. **Align the password policy with SP 800-63-4 first**: drop composition rules and
   forced rotation, raise single-factor minimum length to 15, add a breached-password
   check. It costs nothing and removes user friction before the migration starts.
2. **Offer passkey creation right after a successful password sign-in** (or use
   WebAuthn Level 3 conditional create to do it without a prompt).
3. **Turn on conditional UI** on the sign-in page so returning users pick a passkey from
   autofill.
4. **Track the share of sign-ins by method** and, per population, make passkeys
   mandatory (administrators first), keeping passwords only as a monitored fallback.
5. **Harden recovery before removing passwords**: a second passkey, recovery codes or
   identity proofing — never an email link alone for privileged accounts.

---

## Testing Access Control

```python
@pytest.mark.parametrize("actor,resource_owner,expected", [
    ("tenant-a-user", "tenant-a", 200),
    ("tenant-a-user", "tenant-b", 404),      # not 403: existence is not confirmed
    ("tenant-a-viewer", "tenant-a", 403),    # authenticated, insufficient scope
    (None, "tenant-a", 401),
])
async def test_invoice_access(client, actor, resource_owner, expected):
    invoice = await seed_invoice(tenant=resource_owner)
    response = await client.get(f"/invoices/{invoice.id}", headers=auth_header(actor))
    assert response.status_code == expected
```

Generate this table for every resource type rather than testing one endpoint. The
vulnerability is never in the endpoint someone remembered to test.
