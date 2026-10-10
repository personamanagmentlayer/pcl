# OWASP Top 10:2025

Reference material for the `security-expert` skill. See [SKILL.md](../SKILL.md).

Each category follows the same structure: **what it is**, **how it fails**,
**vulnerable versus fixed** code (TypeScript/Node or Python), **how to test**, and
the **ASVS 5.0** chapters that hold the verifiable requirements. CWE lists are
examples of mapped CWEs; the official category pages hold the full lists. Source:
<https://top10.owasp.org/2025/>.

## Contents

- [What changed from 2021](#what-changed-from-2021)
- [A01 Broken Access Control](#a01-broken-access-control)
- [A02 Security Misconfiguration](#a02-security-misconfiguration)
- [A03 Software Supply Chain Failures](#a03-software-supply-chain-failures)
- [A04 Cryptographic Failures](#a04-cryptographic-failures)
- [A05 Injection](#a05-injection)
- [A06 Insecure Design](#a06-insecure-design)
- [A07 Authentication Failures](#a07-authentication-failures)
- [A08 Software or Data Integrity Failures](#a08-software-or-data-integrity-failures)
- [A09 Security Logging and Alerting Failures](#a09-security-logging-and-alerting-failures)
- [A10 Mishandling of Exceptional Conditions](#a10-mishandling-of-exceptional-conditions)
- [Mapping to the API Security Top 10 2023](#mapping-to-the-api-security-top-10-2023)

## What Changed from 2021

| 2021                                           | 2025                                       | Note                                                      |
| ---------------------------------------------- | ------------------------------------------ | --------------------------------------------------------- |
| A01 Broken Access Control                      | A01 Broken Access Control                  | Now also contains SSRF (CWE-918) and CSRF (CWE-352)       |
| A05 Security Misconfiguration                  | A02 Security Misconfiguration              | Up three places; includes XXE (CWE-611)                   |
| A06 Vulnerable and Outdated Components         | A03 Software Supply Chain Failures         | Broadened to build, distribution, CI/CD, IDEs, registries |
| A02 Cryptographic Failures                     | A04 Cryptographic Failures                 | Down two places                                           |
| A03 Injection                                  | A05 Injection                              | Still includes XSS (CWE-79)                               |
| A04 Insecure Design                            | A06 Insecure Design                        | —                                                         |
| A07 Identification and Authentication Failures | A07 Authentication Failures                | Renamed                                                   |
| A08 Software and Data Integrity Failures       | A08 Software or Data Integrity Failures    | Narrower: integrity checks below the supply-chain level   |
| A09 Security Logging and Monitoring Failures   | A09 Security Logging and Alerting Failures | Emphasis on _alerting_                                    |
| A10 Server-Side Request Forgery                | A10 Mishandling of Exceptional Conditions  | New; SSRF moved into A01                                  |

Cite with the year (`A05:2025`): the numbers moved, so `A03` alone is ambiguous.

---

## A01 Broken Access Control

**What it is.** A user acts outside their intended permissions: reading or
modifying other users' objects (IDOR/BOLA), reaching admin functions, tampering
with tokens or identifiers, abusing CORS, forging cross-site requests, or making
the server fetch resources on their behalf (SSRF). Examples: CWE-200, CWE-201,
CWE-352, CWE-639, CWE-862, CWE-863, CWE-918, CWE-22 (path traversal).

**How it fails.** The check lives in the UI or at the route but not at the
object; authorisation is compared after fetching and one handler forgets;
identifiers come from the client (`tenantId` in the body); a URL fetcher
validates the string and not the resolved address; a state-changing `GET`, or a
cookie-authenticated `POST` with no CSRF defence.

**Vulnerable versus fixed (Python, FastAPI).**

```python
# Vulnerable: any authenticated user can read any document by ID
@router.get("/documents/{doc_id}")
async def get_document(doc_id: UUID, user: User = Depends(current_user)):
    return await db.fetch_one("SELECT * FROM documents WHERE id = $1", doc_id)

# Fixed: ownership is part of the query; 404 avoids confirming existence
@router.get("/documents/{doc_id}")
async def get_document(doc_id: UUID, user: User = Depends(current_user)):
    row = await db.fetch_one(
        "SELECT id, title, body FROM documents WHERE id = $1 AND tenant_id = $2",
        doc_id, user.tenant_id,
    )
    if row is None:
        raise HTTPException(status_code=404)
    return row
```

**Path traversal (Node).**

```ts
import path from 'node:path';

const ROOT = path.resolve('/srv/app/exports');

// Vulnerable: "../../etc/passwd" escapes the directory
res.sendFile(path.join(ROOT, req.query.name as string));

// Fixed: resolve, then prove the result is still inside ROOT
const target = path.resolve(ROOT, String(req.query.name ?? ''));
if (!target.startsWith(ROOT + path.sep)) return res.sendStatus(404);
res.sendFile(target);
```

Better still, never take a path from the user: look up a server-side record by
ID and use the stored key.

**SSRF.** Validate the _resolved_ address at connect time, refuse private,
loopback, link-local and metadata ranges, classify IP literals separately (Node
skips the lookup hook for them), do not follow redirects blindly, and enforce
egress at the network layer. The guarded Node client is in
[SKILL.md](../SKILL.md#a01-object-level-access-and-ssrf). In Python, prefer an
allowlist of hostnames; if destinations are user-chosen, resolve with
`socket.getaddrinfo`, reject any non-global address (`ipaddress.ip_address(a).is_global`),
and connect to the vetted IP while sending the original `Host` and SNI — or route
through an egress proxy that does the check (for example Smokescreen) so the
application cannot get it wrong.

**CSRF.** `SameSite=Lax` cookies block most cross-site POSTs, but not same-site
attacks from a compromised subdomain, and not top-level `GET` that changes
state. Use framework CSRF tokens (or the double-submit pattern) for
cookie-authenticated forms, check `Origin`/`Sec-Fetch-Site` on state-changing
requests, and never change state on `GET`.

**How to test.** Two-account tests: log in as A, replay every request with B's
session and A's identifiers; repeat with a lower-privileged role. Automate this
as integration tests per resource type. For SSRF, point URL inputs at
`http://169.254.169.254/`, `http://[::ffff:127.0.0.1]/`, a domain resolving to
`127.0.0.1`, and a redirect to an internal host.

**ASVS 5.0.** V8 Authorization; V3 Web Frontend Security (CSRF, cookies, CORS);
V4 API and Web Service; V5 File Handling (path handling); V1 for SSRF-related
encoding and sanitisation requirements.

---

## A02 Security Misconfiguration

**What it is.** Insecure defaults, unnecessary features, verbose errors,
missing headers, permissive cloud storage, default credentials, XML parsers with
external entities enabled. Examples: CWE-16, CWE-611 (XXE), CWE-776 (entity
expansion), CWE-260, CWE-614, CWE-1004.

**How it fails.** Debug mode in production; framework error pages with stack
traces; `Access-Control-Allow-Origin` reflecting any origin with credentials;
sample apps and admin consoles left deployed; an S3 bucket readable by
everyone; environments configured by hand and drifting apart.

**Vulnerable versus fixed (XML parsing, Python).**

```python
# Vulnerable: lxml resolving external entities and network DTDs
from lxml import etree
tree = etree.fromstring(untrusted_xml, etree.XMLParser(resolve_entities=True))

# Fixed: defusedxml forbids DTDs, entities and external references
import defusedxml.ElementTree as ET
tree = ET.fromstring(untrusted_xml)  # raises on entity tricks instead of expanding them
```

**Vulnerable versus fixed (CORS, Node).**

```ts
import cors from 'cors';

// Vulnerable: reflects any origin and allows credentials
app.use(cors({ origin: true, credentials: true }));

// Fixed: explicit allowlist
const ALLOWED_ORIGINS = new Set([
  'https://app.example.com',
  'https://admin.example.com',
]);
app.use(
  cors({
    origin: (origin, cb) =>
      cb(null, origin !== undefined && ALLOWED_ORIGINS.has(origin)),
    credentials: true,
  })
);
```

**Fail at startup on unsafe configuration (Python, Pydantic 2 settings).**

```python
from pydantic import model_validator
from pydantic_settings import BaseSettings

class Settings(BaseSettings):
    environment: str
    debug: bool = False
    allowed_origins: list[str] = []

    @model_validator(mode="after")
    def refuse_unsafe_production(self) -> "Settings":
        if self.environment == "production":
            if self.debug:
                raise ValueError("debug must be off in production")
            if "*" in self.allowed_origins:
                raise ValueError("wildcard CORS is not allowed in production")
        return self
```

**How to test.** `python3 scripts/check_headers.py` against each environment;
DAST baseline scan (for example ZAP baseline) in CI; CSPM and IaC scanning for
the platform (against CIS Benchmarks); request a non-existent route and
a malformed body and inspect the error output; send an XXE payload to every XML
endpoint (including SAML, SVG, DOCX uploads).

**ASVS 5.0.** V13 Configuration; V3 Web Frontend Security (headers, CSP);
V16 Security Logging and Error Handling (error output); V1 (XML parsing).

---

## A03 Software Supply Chain Failures

**What it is.** Compromise or weakness anywhere in building, distributing or
updating software: vulnerable or unmaintained dependencies, malicious packages,
compromised CI/CD, IDE extensions, registries. Examples: CWE-1104, CWE-1329,
CWE-1357, CWE-1395.

**How it fails.** Floating version ranges pull a freshly published malicious
release; install scripts run with CI secrets in scope; a third-party GitHub
Action is referenced by a mutable tag and is later rewritten (tj-actions,
March 2025); a self-propagating worm steals publish tokens from developer
machines (Shai-Hulud, 2025).

**Vulnerable versus fixed (GitHub Actions).**

```yaml
# Vulnerable: mutable tag, default token permissions
- uses: some-org/some-action@v4

# Fixed: least-privilege token, full-SHA pin (comment records the version)
permissions: {}
jobs:
  build:
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@<full-40-char-sha> # vX.Y.Z
        with:
          persist-credentials: false
```

**Fixed (package installs).** Commit lockfiles and install with `npm ci` /
`pnpm install --frozen-lockfile` / `uv sync --locked`; add a release-age
cooldown (npm `min-release-age`, pnpm `minimumReleaseAge`, uv `exclude-newer`);
publish with trusted publishing (OIDC) and provenance rather than long-lived
tokens.

**How to test.** SCA in CI (`npm audit`, `pip-audit`, OSV-Scanner) gated on
reachable high/critical; SBOM generated per build; `zizmor` or equivalent on
workflow files; verify signatures/provenance at deploy.

**ASVS 5.0.** V15 Secure Coding and Architecture (dependency management);
V13 Configuration. Standards: [SLSA v1.2](https://slsa.dev/spec/v1.2/), NIST SSDF SP 800-218.

---

## A04 Cryptographic Failures

**What it is.** Sensitive data exposed through missing, weak or misused
cryptography: plaintext transport, obsolete algorithms, predictable randomness,
hard-coded keys, unauthenticated encryption, fast password hashes. Examples:
CWE-327, CWE-328, CWE-330, CWE-338, CWE-916.

**How it fails.** `Math.random()` for reset tokens; AES-CBC without a MAC;
reusing a GCM nonce; SHA-256 for passwords; certificate validation disabled "to
fix" a TLS error; keys in the repository.

**Vulnerable versus fixed (tokens, Node).**

```ts
// Vulnerable: predictable, short
const resetToken = Math.random().toString(36).slice(2);

// Fixed: 256 bits from the CSPRNG; store only a hash of it server-side
import crypto from 'node:crypto';
const resetToken = crypto.randomBytes(32).toString('base64url');
const storedHash = crypto.createHash('sha256').update(resetToken).digest('hex');
```

**Vulnerable versus fixed (TLS, Python).**

```python
# Vulnerable
requests.get(url, verify=False)

# Fixed: default verification; pin a private CA bundle if needed, never disable
requests.get(url, timeout=10)                        # system/certifi trust store
requests.get(url, timeout=10, verify="/etc/ssl/internal-ca.pem")
```

Use a high-level AEAD API (libsodium / `cryptography`'s `AESGCM` with random
96-bit nonces and a key from KMS) rather than assembling primitives; hash
passwords with argon2id ([Authentication and Authorisation](AUTHENTICATION_AUTHORIZATION.md)).

**How to test.** Grep for `Math.random`, `random.random`, `md5`, `sha1`,
`verify=False`, `rejectUnauthorized: false`, `createCipheriv('aes-…-cbc'`;
TLS scan of endpoints (`testssl.sh`); secret scanning of history.

**ASVS 5.0.** V11 Cryptography; V12 Secure Communication; V14 Data Protection.
Standards: OWASP Cryptographic Storage and Key Management Cheat Sheets,
NIST SP 800-57 Part 1.

---

## A05 Injection

**What it is.** Untrusted data interpreted as code or commands: SQL, NoSQL, OS
command, LDAP, XPath, expression language, template (SSTI), and cross-site
scripting. Examples: CWE-79, CWE-89, CWE-77, CWE-78, CWE-88, CWE-90, CWE-94,
CWE-917.

**How it fails.** String concatenation into queries; `shell=True`; user input
as a template; `innerHTML` with server data; MongoDB operators smuggled through
JSON (`{"$ne": null}`); identifiers (column names) taken from the request.

**SQL (Node, vulnerable versus fixed).**

```ts
// Vulnerable
await pool.query(`SELECT * FROM users WHERE email = '${req.body.email}'`);

// Fixed
await pool.query('SELECT id, email FROM users WHERE email = $1', [
  req.body.email,
]);
```

**NoSQL operator injection (Node, MongoDB).**

```ts
import { z } from 'zod';

// Vulnerable: body {"email": {"$ne": null}, "password": {"$ne": null}} matches any user
await users.findOne({ email: req.body.email, password: req.body.password });

// Fixed: validate types at the boundary so operators cannot appear
const Login = z.object({
  email: z.email(),
  password: z.string().min(1).max(256),
});
const { email } = Login.parse(req.body);
const user = await users.findOne({ email });
// then verify the password hash in application code
```

**OS command (Python, vulnerable versus fixed).**

```python
# Vulnerable: path "x; rm -rf ~" executes; "--output=/tmp/x" injects an option
subprocess.run(f"git log --oneline {path}", shell=True)

# Fixed: argument vector, no shell, "--" ends option parsing, timeout
subprocess.run(["git", "log", "--oneline", "--", path], check=True, timeout=30)
```

**Server-side template injection (Python, Jinja2).**

```python
# Vulnerable: the user controls the template itself
Template(request.args["greeting"]).render(user=user)

# Fixed: fixed template, user data only as variables; autoescape on
env = Environment(loader=PackageLoader("app"), autoescape=select_autoescape())
env.get_template("greeting.html").render(greeting=request.args["greeting"], user=user)
```

**XSS (React and DOM).**

```tsx
// Vulnerable: bypasses React's escaping
<div dangerouslySetInnerHTML={{ __html: comment.body }} />

// Fixed: plain text by default; sanitise only when HTML is a real requirement
<div>{comment.body}</div>
<div dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(comment.bodyHtml) }} />

// Vulnerable: javascript: URLs survive HTML encoding
<a href={profile.website}>site</a>

// Fixed: allowlist the scheme
const safeHref = (u: string) => { try { return ["https:", "http:"].includes(new URL(u).protocol) ? u : "#"; } catch { return "#"; } };
<a href={safeHref(profile.website)} rel="noopener noreferrer">site</a>
```

Server-rendered Python: keep Jinja2 autoescape on and never mark user data
`|safe`; for user-supplied rich text, sanitise with `nh3.clean(html)` before
storing or rendering.

**How to test.** SAST rules for each sink (Semgrep, CodeQL); DAST with
injection payloads per parameter; for XSS, inject a canary like
`"><svg onload=alert(1)>` and check CSP reports; verify Trusted Types
violations appear in report-only mode before enforcing.

**ASVS 5.0.** V1 Encoding and Sanitization (primary); V2 Validation and Business
Logic (input validation); V3 Web Frontend Security (CSP, Trusted Types).

---

## A06 Insecure Design

**What it is.** Missing or ineffective controls by design, not by
implementation bug: no rate limit on a costly operation, business rules that can
be bypassed by reordering steps, trust placed in the client, recovery flows
weaker than login. A perfect implementation of an insecure design is still
insecure.

**How it fails.** A coupon applied many times concurrently; a checkout flow that
trusts a client-sent price; password reset by "security questions"; an API that
returns full objects and relies on the UI to hide fields; unlimited free-tier
sign-ups used for abuse.

**Vulnerable versus fixed (business limit, Python).**

```python
# Vulnerable: race between check and use; client-supplied price
if not await redeemed(user.id, code):
    await apply_discount(order, request.json["price"])
    await mark_redeemed(user.id, code)

# Fixed (asyncpg): server-side price; one atomic statement enforces once-per-user
inserted = await db.execute(
    "INSERT INTO redemptions (user_id, code) VALUES ($1, $2) ON CONFLICT DO NOTHING",
    user.id, code,
)
if inserted == "INSERT 0 0":  # command tag: no row inserted
    raise HTTPException(409, "already redeemed")
order.total_minor = price_catalogue[order.sku] - discount_for(code)
```

**How to test.** Threat model and abuse-case review per feature
(STRIDE per data-flow element plus misuse cases); concurrency tests (send the same request 50 times in
parallel); review every multi-step flow for skipped or reordered steps.

**ASVS 5.0.** V2 Validation and Business Logic (business logic, anti-automation);
V15 Secure Coding and Architecture (architecture, concurrency).

---

## A07 Authentication Failures

**What it is.** Weaknesses in confirming identity and managing sessions:
credential stuffing, weak or reused passwords, missing MFA, session fixation,
tokens that never expire, user enumeration. Examples: CWE-287, CWE-297, CWE-384,
CWE-521, CWE-613, CWE-798.

**How it fails.** No throttling on login; session ID not rotated after login;
logout that only deletes the client cookie; JWTs with `alg` taken from the
header; distinct error messages for "no such user" and "wrong password".

**Vulnerable versus fixed (session fixation, Express).**

```ts
// Vulnerable: authenticates the pre-login session ID
req.session.userId = user.id;

// Fixed: regenerate on privilege change (express-session)
req.session.regenerate((err) => {
  if (err) return next(err);
  req.session.userId = user.id;
  req.session.save(next);
});
```

**How to test.** Password policy and breached-password checks against
NIST SP 800-63B-4; brute-force and credential-stuffing throttling; session
rotation on login and privilege change; server-side invalidation on logout;
JWT `alg:none` and algorithm-confusion tests.

**ASVS 5.0.** V6 Authentication; V7 Session Management; V9 Self-contained
Tokens; V10 OAuth and OIDC. Essentials in
[Authentication and Authorisation](AUTHENTICATION_AUTHORIZATION.md); protocol
depth in RFC 9700 and NIST SP 800-63B-4.

---

## A08 Software or Data Integrity Failures

**What it is.** Code or data trusted without verifying its integrity, at a lower
level than the supply chain: unsigned updates, insecure deserialisation, mass
assignment, scripts from CDNs without integrity checks. Examples: CWE-502,
CWE-829, CWE-915.

**How it fails.** `pickle.loads` on a cookie; YAML `load` on uploaded config;
binding the whole request body onto a model (`isAdmin: true`); an auto-updater
that downloads over HTTPS but never checks a signature.

**Deserialisation (Python, vulnerable versus fixed).**

```python
# Vulnerable: arbitrary code execution
state = pickle.loads(base64.b64decode(request.cookies["state"]))
config = yaml.load(upload, Loader=yaml.Loader)

# Fixed: data-only formats, schema-validated
state = StateModel.model_validate_json(signed_cookie.loads(request.cookies["state"]))
config = ConfigModel.model_validate(yaml.safe_load(upload))
```

**Mass assignment (Node).**

```ts
// Vulnerable: body {"role": "admin"} is persisted
await db.user.update({ where: { id: me.id }, data: req.body });

// Fixed: explicit allowlist schema
const ProfileUpdate = z
  .object({ displayName: z.string().max(80), locale: z.string().max(10) })
  .strict();
await db.user.update({
  where: { id: me.id },
  data: ProfileUpdate.parse(req.body),
});
```

**Third-party scripts.** Self-host where possible; otherwise use Subresource
Integrity (`<script src=… integrity="sha384-…" crossorigin="anonymous">`) and a
nonce-based CSP.

**How to test.** Grep for `pickle`, `yaml.load(`, `marshal`, `node-serialize`,
`ObjectInputStream`; send extra properties (`role`, `isAdmin`, `tenantId`) in
every write request; verify update signatures are checked before install.

**ASVS 5.0.** V1 Encoding and Sanitization (deserialisation); V2 (mass
assignment as input validation); V15 Secure Coding and Architecture;
V3 (SRI). Signing: Sigstore (cosign) signatures with SLSA provenance, verified at deploy.

---

## A09 Security Logging and Alerting Failures

**What it is.** Attacks go unnoticed because security events are not logged, not
protected, or — the 2025 emphasis — logged but never turned into alerts that
someone acts on. Examples: CWE-117 (log injection), CWE-223, CWE-532 (sensitive
data in logs), CWE-778.

**How it fails.** Failed logins logged at debug level; logs only on the host
that was compromised; passwords and tokens in request logs; newline injection
forging log entries; alerts routed to an unmonitored mailbox.

**Vulnerable versus fixed (Node, pino).**

```ts
// Vulnerable: string interpolation (forgeable) and secrets in the log
console.log(`login failed for ${req.body.email} with ${req.body.password}`);

// Fixed: structured event with a stable name, redaction, no secrets
import pino from 'pino';
const logger = pino({
  redact: [
    'req.headers.authorization',
    'req.headers.cookie',
    '*.password',
    '*.token',
  ],
});

logger.warn(
  {
    event: 'auth.login.failed',
    userIdHash: hmac(req.body.email), // correlatable without storing the raw identifier
    sourceIp: req.ip,
    userAgent: req.get('user-agent'),
    reason: 'bad_credentials',
  },
  'login failed'
);
```

Minimum event set: authentication success/failure, MFA changes, password and
recovery changes, authorisation denials, admin actions, input-validation
rejections at volume, and A10 errors. Ship off-host, make storage append-only,
and synchronise clocks.

**How to test.** For each event above, trigger it and confirm it appears in the
central store with the right fields and _raises the expected alert_.

**ASVS 5.0.** V16 Security Logging and Error Handling. Reference: OWASP
Logging Cheat Sheet and Logging Vocabulary.

---

## A10 Mishandling of Exceptional Conditions

**What it is.** New in 2025 (24 CWEs). Software that fails to prevent, detect or
respond to abnormal conditions: failing open, sensitive data in error messages,
unchecked return values, missing parameter handling, NULL dereferences, partial
transactions, resources not released. Examples: CWE-209, CWE-234, CWE-252,
CWE-274, CWE-476, CWE-636, CWE-755, CWE-756.

**How it fails.** The three official scenarios: resources leaked on upload
exceptions until the service is exhausted; database errors returned to the
client, refining an injection attack; a multi-step transfer interrupted after
the debit and before the credit.

**Fail-open versus fail-closed (Node).**

```ts
// Vulnerable: the policy service times out → everyone is allowed
async function isAllowed(user: User, action: string): Promise<boolean> {
  try {
    return (await policy.check(user, action)).allow;
  } catch {
    return true;
  } // "don't block users on outages"
}

// Fixed: unknown state is a denial, and the outage is visible
async function isAllowed(user: User, action: string): Promise<boolean> {
  try {
    const res = await policy.check(user, action, {
      signal: AbortSignal.timeout(500),
    });
    return res.allow === true;
  } catch (err) {
    logger.error({ err, event: 'authz.policy_unavailable', action }, 'denying');
    metrics.increment('authz.fail_closed');
    return false;
  }
}
```

**Atomic multi-step change (Python, SQLAlchemy 2).**

```python
# Vulnerable: autocommit per statement; an exception after the debit loses money
src.balance_minor -= amount_minor; session.commit()
dst.balance_minor += amount_minor; session.commit()

# Fixed: one transaction, row locks, rollback on any exception
def transfer(session: Session, src_id: int, dst_id: int, amount_minor: int) -> None:
    if amount_minor <= 0:
        raise ValueError("amount must be positive")
    with session.begin():
        src = session.get(Account, src_id, with_for_update=True)
        dst = session.get(Account, dst_id, with_for_update=True)
        if src is None or dst is None or src.balance_minor < amount_minor:
            raise TransferRejected()
        src.balance_minor -= amount_minor
        dst.balance_minor += amount_minor
        session.add(LedgerEntry(src=src_id, dst=dst_id, amount_minor=amount_minor))
```

**Generic client errors (Python, FastAPI).**

```python
import logging, uuid
from fastapi import Request
from fastapi.responses import JSONResponse

log = logging.getLogger("app")

@app.exception_handler(Exception)
async def unhandled(request: Request, exc: Exception) -> JSONResponse:
    correlation_id = request.headers.get("x-request-id") or str(uuid.uuid4())
    log.exception("unhandled error", extra={"correlation_id": correlation_id, "path": request.url.path})
    return JSONResponse(
        status_code=500,
        media_type="application/problem+json",
        content={"title": "Internal Server Error", "status": 500, "correlationId": correlation_id},
    )
```

**Resource release.** Use `try/finally`, `with`, or `await using` (explicit
resource management, Node 24 / TypeScript 5.2+) for file handles, locks and
temporary files, so an exception on the error path cannot leak them.

**Checklist.**

- Every security decision returns deny on exception, timeout, `null` or unexpected type.
- Every external call has a timeout; every parser has an input-size limit.
- Every multi-step state change is one transaction or has a compensating action.
- Return values of security-relevant calls (`verify`, `chmod`, `setuid`, signature checks) are checked.
- A single global handler produces generic responses; detail goes to logs with a correlation ID.
- Repeated errors are aggregated and alerted, not just logged.
- A last-resort handler catches every unhandled request error so one request cannot take the service down (v5.0.0-16.5.4); a process-level uncaught exception leaves undefined state, so log, drain and exit, relying on replicas and restarts.

**How to test.** Fault injection: make the policy service, database and cache
time out or return errors and confirm access is denied and state is
consistent; fuzz inputs for unhandled exceptions; send malformed and missing
parameters; review `catch` blocks for `return true`, empty bodies and broad
swallowing.

**ASVS 5.0.** V16.5 Error Handling (generic messages 16.5.1, secure operation when
dependencies fail 16.5.2, no fail-open 16.5.3, last-resort handler 16.5.4);
V2.3 Business Logic Security (atomic transactions 2.3.3); V15.4 Safe Concurrency
(TOCTOU 15.4.2); V15.2 (resource-demanding functionality 15.2.2).

---

## Mapping to the API Security Top 10 2023

| API Top 10 2023                                      | Closest Top 10:2025        |
| ---------------------------------------------------- | -------------------------- |
| API1 Broken Object Level Authorization               | A01                        |
| API2 Broken Authentication                           | A07                        |
| API3 Broken Object Property Level Authorization      | A01, A08 (mass assignment) |
| API4 Unrestricted Resource Consumption               | A06, A10                   |
| API5 Broken Function Level Authorization             | A01                        |
| API6 Unrestricted Access to Sensitive Business Flows | A06                        |
| API7 Server Side Request Forgery                     | A01                        |
| API8 Security Misconfiguration                       | A02                        |
| API9 Improper Inventory Management                   | A02, A03                   |
| API10 Unsafe Consumption of APIs                     | A08, A05                   |

For API-specific design: cap page sizes server-side, require an idempotency key
on retried `POST`s, and return RFC 9457 problem details with no internal detail.
