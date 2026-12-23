# Security — authentication, authorization, browser surface, limits (F8, F9, F10, F11)

Read this for anything touching identity, tokens, passwords, API keys, tenancy, CORS, rate limits or
uploads. Identity-provider design (flows, federation, session management) belongs to
identity-access-expert; API-level controls in general to api-design-expert. This file is how those
decisions are implemented correctly in FastAPI.

## 1. Where each check lives

| Question                                       | Answered by                        | Where in FastAPI                                           |
| ---------------------------------------------- | ---------------------------------- | ---------------------------------------------------------- |
| Who is calling? (authentication)               | token / key / session verification | one security dependency → `Principal`                      |
| May they call this operation? (function level) | scopes, roles                      | router-level dependency (`require_scope`)                  |
| May they touch _this object_? (object level)   | ownership / tenancy rule           | the repository query or the service — on the loaded object |
| May they set _this field_? (property level)    | input model                        | `extra="forbid"`, separate Create/Update models            |

Never decide any of these from the URL path in a middleware (FA-S08): routing and path matching diverge
on encoding, trailing slashes, mounts and `root_path`, and Starlette ≤ 1.0.0 could even rebuild
`request.url.path` differently from the routed path when given a malformed `Host` header (fixed in 1.0.1).
Dependencies attached to routers run exactly for the routes that matched.

## 2. Resource server: verifying access tokens from an identity provider

This is the default architecture: an IdP (Keycloak, Entra ID, Auth0, Cognito, Okta, Zitadel…) issues
tokens; the API verifies them. PyJWT is the library the FastAPI docs use (python-jose is flagged
FA-S02).

```python
class TokenVerifier:
    def __init__(self, settings: Settings) -> None:
        self._jwks = jwt.PyJWKClient(settings.jwt_jwks_url, cache_keys=True, lifespan=300, timeout=5)
        self._algorithms = list(settings.jwt_algorithms)      # e.g. ["RS256"] or ["ES256"]
        self._audience, self._issuer = settings.jwt_audience, settings.jwt_issuer

    def verify(self, token: str) -> Principal:
        try:
            key = self._jwks.get_signing_key_from_jwt(token).key   # by `kid`; keys rotate with the IdP
            claims = jwt.decode(token, key, algorithms=self._algorithms, audience=self._audience,
                                issuer=self._issuer, leeway=30,
                                options={"require": ["exp", "iat", "sub"]})
        except jwt.PyJWKClientConnectionError as exc:
            raise Unavailable("identity provider keys unreachable") from exc   # 503, not 401
        except jwt.PyJWTError as exc:
            raise Unauthenticated("invalid or expired token") from exc
        return Principal(subject=claims["sub"], scopes=frozenset(claims.get("scope", "").split()))
```

Non-negotiable (FA-S01):

- **`algorithms=` is an allow-list you choose**, never read from the token header. Never include `none`.
- **Never mix HMAC and asymmetric algorithms** in one allow-list: an attacker could sign an HS256 token
  with your _public_ key (algorithm confusion). The starter's settings reject the mix.
- **Validate `aud` and `iss`.** A token minted for another API of the same IdP must not work here.
- **Require `exp`** (and `sub`), with a small leeway for clock skew — seconds, not minutes.
- **Do not decode without verification** to "peek" at claims (`verify_signature: False`) — if you need
  the `kid`, use `jwt.get_unverified_header()`.
- The JWKS fetch is **blocking network I/O**: call `verify` through `run_in_threadpool` (or make the
  dependency `def`). With `cache_keys=True` most requests never hit the network.
- Opaque tokens: introspect (RFC 7662) with an async client and cache the result for its remaining
  lifetime.

The dependency:

```python
bearer = HTTPBearer(auto_error=False)

async def current_principal(request: Request,
                            credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)]
                            ) -> Principal:
    if credentials is None:
        raise Unauthenticated("send an Authorization: Bearer <token> header")   # 401 + WWW-Authenticate
    verifier: TokenVerifier = request.state.token_verifier
    return await run_in_threadpool(verifier.verify, credentials.credentials)

PrincipalDep = Annotated[Principal, Depends(current_principal)]
```

Since FastAPI 0.122 the built-in security classes answer **401 with `WWW-Authenticate`** when
credentials are missing (they used to answer 403). With `auto_error=False` you raise your own error and
keep one error format.

## 3. First-party passwords (only when there is no IdP)

Prefer an IdP. If the service must own passwords:

```python
from pwdlib import PasswordHash
from pwdlib.hashers.argon2 import Argon2Hasher
from pwdlib.hashers.bcrypt import BcryptHasher     # only to verify legacy hashes

password_hash = PasswordHash((Argon2Hasher(), BcryptHasher()))   # first = preferred
DUMMY_HASH = password_hash.hash("dummy-password-for-timing")

async def authenticate(session: AsyncSession, email: str, password: str) -> User | None:
    user = await users.by_email(session, email)
    if user is None:
        await run_in_threadpool(password_hash.verify, password, DUMMY_HASH)  # same cost: no user oracle
        return None
    valid, new_hash = await run_in_threadpool(password_hash.verify_and_update, password, user.password_hash)
    if valid and new_hash:
        user.password_hash = new_hash     # transparent migration bcrypt -> argon2 on successful login
    return user if valid else None
```

- `pwdlib[argon2]` replaces passlib (unmaintained, broken with bcrypt ≥ 4.1: FA-S02). Existing passlib
  bcrypt hashes verify with `BcryptHasher` and are rehashed to Argon2 at the next successful login.
- Hashing is CPU-bound (tens of milliseconds by design): run it in the threadpool, and rate-limit the
  login endpoint per account _and_ per source.
- Same response and timing for "unknown user" and "wrong password".
- Access tokens short-lived (5–15 min); refresh tokens rotated on use, stored hashed, revocable.
- `OAuth2PasswordBearer` + a `/token` endpoint is fine for first-party clients; do not build an
  authorization server by hand for third parties — deploy one.

## 4. API keys (machine clients)

- Generate with `secrets.token_urlsafe(32)`, show once, store **only a hash** (SHA-256 with a server-side
  pepper, or HMAC) plus a short visible prefix for identification (`sk_live_abcd…`).
- Look up by prefix, compare the hash with `secrets.compare_digest` (FA-S09), never `==`.
- Scope keys, give them owners and expiry, log their _prefix_ on use, support rotation with overlap.
- Accept them in a header (`APIKeyHeader(name="X-API-Key", auto_error=False)`), never in the query
  string (URLs end up in logs, proxies and browser history).

## 5. Browser clients: cookies, CSRF, CORS

**Cookie sessions** (a first-party web app talking to its own API): `HttpOnly; Secure; SameSite=Lax`
(or `Strict`), short lifetime, server-side revocation. Cookies are sent automatically, so **CSRF** is
back: require a custom header (`X-Requested-With`, or a double-submit token) on unsafe methods.
FastAPI ≥ 0.132 rejects JSON bodies without a JSON `Content-Type` by default (`strict_content_type`),
which blocks the simplest cross-site "no-preflight" posts — keep it on (FA-S07); it does not replace
CSRF protection for form posts.

**CORS** is a browser relaxation, not an access control. Configure it only for browsers you serve:

```python
Middleware(CORSMiddleware,
           allow_origins=["https://app.example.com"],      # explicit list, from settings
           allow_credentials=True,
           allow_methods=["GET", "POST", "PATCH", "DELETE"],
           allow_headers=["Authorization", "Content-Type", "If-Match", "X-Request-ID"],
           expose_headers=["ETag", "Location", "X-Request-ID"],
           max_age=600)
```

`allow_origins=["*"]` with `allow_credentials=True` (FA-S03, FA-X05) makes Starlette **reflect any
`Origin`** with credentials allowed — every website can make authenticated requests as the user.
`allow_origin_regex` is easy to get wrong (`https://.*\.example\.com` also matches
`https://evil.example.com.attacker.net` unless anchored). Unhandled 500 responses carry no CORS headers
(they are produced outside the CORS middleware), so browsers report them as CORS errors — look at the
server log, not the console.

**TrustedHostMiddleware** rejects requests whose `Host` is not yours (cache poisoning, password-reset
link poisoning via `request.url_for`). Enforce it here or at the ingress, not nowhere.

**Interactive docs**: decide per environment (`openapi_url=None` disables both the schema and the docs,
FA-S06/FA-X06). Publishing the schema of a public API is normal; publishing an internal one on the
internet is reconnaissance for free.

## 6. Limits are security controls (F11)

| Limit                     | Where                                                                                                                          | Error               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------- |
| Page size                 | `Query(le=...)` on every list (FA-C04)                                                                                         | 422                 |
| Request body size         | proxy (`client_max_body_size`), or app; Starlette 1.6 added a `max_body_size` option — check what your FastAPI version exposes | 413                 |
| Upload size               | stream `UploadFile` in chunks and stop at the limit; `SpooledTemporaryFile` spills to disk after 1 MB                          | 413                 |
| Multipart fields/parts    | Starlette's parser limits (enforced since 1.3.1) and python-multipart ≥ 0.0.18 (FA-V02)                                        | 400                 |
| Request rate per identity | gateway, or app middleware backed by Redis (token bucket keyed by principal, not IP alone)                                     | 429 + `Retry-After` |
| Expensive operations      | concurrency limiter per tenant (`anyio.CapacityLimiter`)                                                                       | 429 / 503           |
| Request duration          | proxy timeout > app timeout > dependency timeouts                                                                              | 504 / 503           |
| Streams                   | max duration, max connections per principal                                                                                    | close with reason   |

## 7. Outbound requests (SSRF, unsafe consumption)

Fetching a URL a client supplied (webhooks, avatars, imports) lets them make your server call internal
addresses. Resolve and check the address against private, loopback and link-local ranges _after_ DNS
resolution, restrict schemes and ports, disable redirects or re-check each hop, and set tight timeouts
and size limits. Treat responses from third-party APIs as untrusted input: validate them with Pydantic
models too.

## 8. Secrets and logs (F9, F15)

- Secrets come from the environment or a secret manager into `SecretStr`, with **no default value** in
  code (FA-S04). Rotate anything that ever sat in a repository.
- Never log `Authorization` headers, cookies, tokens, passwords, API keys or full request bodies; log
  the principal's subject, the key prefix and the request id.
- Validation errors must not echo input back (`input` in Pydantic errors can contain a password): the
  starter's handler strips it.
- `debug=True` renders tracebacks to clients (FA-S05).

## 9. Dependencies and advisories (F16)

FastAPI's dependency range (`starlette>=0.46.0`) still admits Starlette versions with published
advisories — the maintainers leave floors to applications. Known floors the audit checks (FA-V02):
Starlette ≥ 1.0.1 (Host header / `request.url`), python-multipart ≥ 0.0.18 (multipart DoS),
h11 ≥ 0.16.0 (request smuggling). Those are floors, not an advisory database: run `pip-audit` (or your
SCA tool) against the lockfile in CI and upgrade on its findings.

## 10. OWASP API Security Top 10 (2023) → FastAPI controls

| Risk                                                 | Control in this skill                                                  | Witness                     |
| ---------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------- |
| API1 Broken Object Level Authorization               | tenant-scoped repository queries; 404 across tenants                   | cross-tenant tests          |
| API2 Broken Authentication                           | PyJWT with pinned algs/aud/iss/exp; pwdlib; no secrets in code         | FA-S01, FA-S02, FA-S04      |
| API3 Broken Object Property Level Authorization      | `extra="forbid"`; separate Create/Update/Read models                   | FA-C02, 422 test            |
| API4 Unrestricted Resource Consumption               | page, body, upload, rate, concurrency limits                           | FA-C03/C04/X08/X09          |
| API5 Broken Function Level Authorization             | router-level scope dependencies                                        | route inventory FA-X03      |
| API6 Unrestricted Access to Sensitive Business Flows | per-principal rate limits on the flow; idempotency keys                | load/abuse tests            |
| API7 Server Side Request Forgery                     | address checks after DNS, no redirects, timeouts                       | unit tests on the fetcher   |
| API8 Security Misconfiguration                       | CORS allow-list, TrustedHost, docs off, debug off, strict content type | FA-S03/S05/S06/S07          |
| API9 Improper Inventory Management                   | committed OpenAPI, unique operation ids, deprecation headers           | FA-X01, CI diff             |
| API10 Unsafe Consumption of APIs                     | validate third-party responses; timeouts; circuit breaking             | tests with hostile fixtures |

## Review questions

1. Where exactly is the object-level check for each endpoint that reads tenant data?
2. Could a token for another audience, another issuer, or signed with `none`/HS256-with-public-key pass?
3. What happens to authentication when the IdP's JWKS endpoint is down?
4. Does any comparison of a secret use `==`? Does any secret have a default value in code?
5. Is `*` ever combined with credentials in CORS, and is `Host` validated somewhere?
6. Which limits protect the most expensive endpoint, and what does the client receive when they trip?
7. Which dependency versions in the lockfile are below the floors, and who reads `pip-audit`'s output?
