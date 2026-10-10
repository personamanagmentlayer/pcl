---
name: security-expert
version: 2.0.0
description: >-
  Application security hub aligned to OWASP Top 10:2025 and ASVS 5.0: secure coding in
  TypeScript/Node and Python, access control and SSRF, misconfiguration and security headers,
  injection and context-aware output encoding, safe file upload, fail-closed error handling,
  and the secure development lifecycle, routing deep work to specialist skills. Use when the
  user mentions OWASP, Top 10, ASVS, AppSec, secure coding, XSS, SQL injection, SSRF, CSRF,
  CSP, nonce, strict-dynamic, Trusted Types, helmet, security headers, HSTS, CORS, file
  upload, path traversal, deserialisation, error handling, fail open, SSDLC, SAST, DAST, or a
  vulnerability in their code, or when the task involves hardening a web app or API, fixing a
  security finding, or deciding which security control applies. Use it even when security is
  not named but the code handles untrusted input.
category: security
license: Apache-2.0
tags:
  [
    appsec,
    owasp-top-10,
    asvs,
    secure-coding,
    xss,
    injection,
    ssrf,
    csp,
    security-headers,
    file-upload,
    error-handling,
    ssdlc,
  ]
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(python3:*, node:*, npm:*, npx:*, pip:*, curl:*, semgrep:*, zap:*)
  - Grep
  - Glob
metadata:
  author: PCL Standard Library
  complexity: advanced
  updated: 2026-10
---

# Security Expert

Applications are rarely breached through the happy path. They are breached where
the code meets the unexpected: an object fetched without an ownership check, a
fallback branch that fails open, a string that reaches an interpreter in a
context nobody encoded for. Secure code is mostly a matter of **defaults and
failure paths** — deny unless allowed, encode at the sink, and when anything goes
wrong, stop rather than guess. The OWASP Top 10 is the map for talking about
risk; ASVS is the specification you build and verify against.

| Standards baseline (2026-10)                     | Version                                                                           |
| ------------------------------------------------ | --------------------------------------------------------------------------------- |
| OWASP Top 10                                     | 2025 (final)                                                                      |
| OWASP Application Security Verification Standard | 5.0.0 (May 2025)                                                                  |
| OWASP API Security Top 10                        | 2023                                                                              |
| Content Security Policy                          | Level 3 (nonce/hash + `strict-dynamic`); Trusted Types (Baseline since Feb 2026)  |
| NIST SP 800-63B                                  | Revision 4 (2025)                                                                 |
| NIST SSDF                                        | SP 800-218 v1.1 (v1.2 / Rev. 1 is a Dec 2025 draft, not final)                    |
| Reference stack                                  | Node 22/24 LTS, Express 5, helmet 8; Python 3.12+, FastAPI, Pydantic 2, psycopg 3 |

## Core Concepts

### Top 10 Is the Map, ASVS Is the Specification

The Top 10:2025 groups data-driven risk categories; it has no testable
requirements. **ASVS 5.0** does: 345 requirements in 17 chapters at three
cumulative levels (L1: 70 for every application; L2: +183 for most applications
handling sensitive data; L3: +92 for high-value targets). IDs changed from
4.0.3, so cite them versioned (`v5.0.0-1.2.4`, not "ASVS 1.2.4").

| ASVS 5.0 chapter                                     | Scope                                                                                    |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| V1 Encoding and Sanitization                         | Output encoding, injection prevention, safe deserialisation                              |
| V2 Validation and Business Logic                     | Input validation, business limits, anti-automation                                       |
| V3 Web Frontend Security                             | CSP, cookies, headers, browser isolation                                                 |
| V4 API and Web Service · V5 File Handling            | API specifics · upload, storage, download                                                |
| V6–V10                                               | Authentication, Session Management, Authorization, Self-contained Tokens, OAuth and OIDC |
| V11 Cryptography · V12 Secure Communication          | Algorithms and keys · TLS                                                                |
| V13 Configuration · V14 Data Protection              | Hardening and secrets · sensitive-data handling                                          |
| V15 Secure Coding and Architecture                   | Dangerous functions, concurrency, dependencies                                           |
| V16 Security Logging and Error Handling · V17 WebRTC | Security events, fail-secure errors · real-time media                                    |

### Three Invariants

Apply them at every trust boundary in the data-flow diagram (browser → API, API
→ database, uploaded file → parser, LLM output → tool); a threat model (STRIDE per
DFD element) finds those boundaries systematically.

1. **Deny by default.** Every request, object, feature and network egress needs
   an explicit allow. Absence of a rule means no.
2. **Validate at the boundary, encode at the sink.** Validation narrows what
   enters (types, ranges, allowlists). It cannot make data safe for every
   interpreter; only parameterisation or encoding for the specific sink can.
3. **Fail closed.** An exception inside a security decision is a denial, never a
   pass. A partially applied transaction is rolled back, never left half done.

## OWASP Top 10:2025 and Authoritative References

| Category                                     | Primary control                                    | ASVS 5.0          | Authoritative reference                                                                                                                                                                                                                         |
| -------------------------------------------- | -------------------------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A01 Broken Access Control (incl. SSRF, CSRF) | Object-level checks, query scoping, egress control | V8, V3, V1 (SSRF) | OWASP [Authorization](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html) and [SSRF Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html) Cheat Sheets |
| A02 Security Misconfiguration                | Hardened defaults, headers, no debug in production | V13, V3           | [CIS Benchmarks](https://www.cisecurity.org/cis-benchmarks), [OWASP Secure Headers](https://owasp.org/www-project-secure-headers/)                                                                                                              |
| A03 Software Supply Chain Failures           | Lockfiles, provenance, SCA, CI hardening           | V15, V13          | [SLSA v1.2](https://slsa.dev/spec/v1.2/), [NIST SSDF SP 800-218](https://csrc.nist.gov/pubs/sp/800/218/final)                                                                                                                                   |
| A04 Cryptographic Failures                   | Vetted libraries, TLS, key management              | V11, V12          | OWASP [Cryptographic Storage](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html) and [Key Management](https://cheatsheetseries.owasp.org/cheatsheets/Key_Management_Cheat_Sheet.html) Cheat Sheets          |
| A05 Injection (incl. XSS)                    | Parameterisation, context encoding, CSP            | V1                | this skill; OWASP [Injection Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Injection_Prevention_Cheat_Sheet.html) Cheat Sheet                                                                                                      |
| A06 Insecure Design                          | Threat modelling, abuse cases, business limits     | V2, V15           | [Threat Modeling Manifesto](https://www.threatmodelingmanifesto.org/), OWASP [Threat Modeling](https://cheatsheetseries.owasp.org/cheatsheets/Threat_Modeling_Cheat_Sheet.html) Cheat Sheet                                                     |
| A07 Authentication Failures                  | Phishing-resistant MFA, passkeys, session hygiene  | V6, V7, V9, V10   | [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html), [RFC 9700](https://www.rfc-editor.org/rfc/rfc9700)                                                                                                                         |
| A08 Software or Data Integrity Failures      | Signed artefacts, safe deserialisation, SRI        | V1, V15           | [SLSA v1.2](https://slsa.dev/spec/v1.2/), OWASP [Deserialization](https://cheatsheetseries.owasp.org/cheatsheets/Deserialization_Cheat_Sheet.html) Cheat Sheet                                                                                  |
| A09 Security Logging and Alerting Failures   | Security events logged _and alerted on_            | V16               | OWASP [Logging](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html) Cheat Sheet and Logging Vocabulary                                                                                                                     |
| A10 Mishandling of Exceptional Conditions    | Fail closed, roll back, central handler            | V16, V2           | this skill                                                                                                                                                                                                                                      |

| Adjacent topic                                                                  | Key control                                                                                                              | Authoritative standard                                                |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| OAuth/OIDC, passkeys, JWT validation, RBAC/ABAC/ReBAC, tenant isolation         | Authorisation code + PKCE; JWT signature with an algorithm allowlist plus `iss`/`aud`/`exp`; tenant scoping in the query | RFC 9700, NIST SP 800-63B-4                                           |
| A leaked key, vaults, KMS                                                       | Revoke and rotate first, then purge history; workload identity over static keys                                          | OWASP Secrets Management Cheat Sheet                                  |
| Algorithms, TLS, certificates, PQC                                              | Vetted library, TLS 1.3 (1.2 AEAD-only), ACME-automated certificates, hybrid X25519MLKEM768                              | NIST SP 800-52r2, FIPS 203/204/205, CA/B Forum SC-081                 |
| npm/PyPI hygiene, SBOM, SLSA, GitHub Actions hardening                          | Lockfiles, release-age cooldown, trusted publishing, actions pinned by full SHA, `permissions: {}`                       | SLSA v1.2, CycloneDX 1.7                                              |
| SAST triage                                                                     | Gate on new findings; turn each confirmed bug into a variant query                                                       | SARIF 2.1.0, CodeQL documentation                                     |
| Authorised testing of a running system · a formal review or audit with a report | Written authorisation and scope before any test; evidence-backed findings scored with CVSS 4.0                           | OWASP WSTG, PTES, ASVS 5.0                                            |
| LLM features, prompt injection, agents, MCP servers                             | Model output is untrusted input; least-privilege tools; human approval for consequential actions                         | OWASP LLM Top 10 2025, OWASP Agentic Top 10 2026, MCP spec 2025-11-25 |
| Containers, Kubernetes, cloud IAM, IaC                                          | Non-root, read-only root filesystem, Pod Security `restricted`, least-privilege IAM, IaC scanning                        | CIS Benchmarks, Kubernetes Pod Security Standards                     |
| Detection rules, SIEM, log pipelines · an active breach                         | Alert on V16 security events · preserve evidence, contain, meet regulatory clocks                                        | Sigma, MITRE ATT&CK · NIST SP 800-61r3                                |

## A01: Object-Level Access and SSRF

Check at the object and scope the query, not only the route; the pattern is in
[Authentication and Authorisation](references/AUTHENTICATION_AUTHORIZATION.md#the-authorisation-check).
SSRF now sits in A01 because it _is_ an access-control failure: the server is
tricked into using its own network position.

Validating the URL string is not enough: DNS can resolve to `169.254.169.254`
or rebind between check and connect. Validate the **resolved address at connect
time** by hooking the socket's DNS lookup.

```ts
import dns from 'node:dns';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import ipaddr from 'ipaddr.js';

function isPublicUnicast(address: string): boolean {
  // process() unwraps IPv4-mapped IPv6 (::ffff:10.0.0.1) before classifying
  return ipaddr.process(address).range() === 'unicast';
}

// Called for every connection, so DNS rebinding cannot swap the address later.
const guardedLookup: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, '');
    if (
      addresses.length === 0 ||
      addresses.some((a) => !isPublicUnicast(a.address))
    ) {
      return callback(new Error(`egress to ${hostname} denied`), '');
    }
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
};

export function fetchExternal(raw: string, timeoutMs = 5000): Promise<Buffer> {
  const url = new URL(raw);
  if (
    url.protocol !== 'https:' ||
    (url.port !== '' && url.port !== '443') ||
    url.username
  ) {
    return Promise.reject(new Error('URL not allowed'));
  }
  // Node skips the lookup hook for IP literals, so classify them here
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (ipaddr.isValid(host) && !isPublicUnicast(host)) {
    return Promise.reject(new Error('URL not allowed'));
  }
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { lookup: guardedLookup, timeout: timeoutMs },
      (res) => {
        // https.get does not follow redirects: a 3xx is an error, never a new hop
        if (res.statusCode !== 200)
          return req.destroy(new Error(`status ${res.statusCode}`));
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > 5_000_000) req.destroy(new Error('response too large'));
          else chunks.push(c);
        });
        res.on('end', () => resolve(Buffer.concat(chunks)));
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}
```

Prefer a hostname **allowlist** whenever destinations are known; the guard above
is for genuinely user-chosen URLs (webhooks, link previews). Add network-level
egress policy and IMDSv2 or metadata concealment on cloud hosts: application
checks are one layer, not the only one.

## A02: Misconfiguration and Security Headers

Misconfiguration rose to second place because modern stacks are mostly
configuration. Ship hardened defaults, refuse to start on unsafe settings (debug
mode, wildcard CORS with credentials, default credentials), and set headers in
one place.

### A strict, nonce-based CSP with helmet 8

Allowlist policies (`script-src cdn.example.com`) are routinely bypassed through
JSONP endpoints and script gadgets on the allowed hosts. A **nonce +
`strict-dynamic`** policy trusts only the scripts you tagged and what they load.

```ts
import crypto from 'node:crypto';
import express, { type Response } from 'express';
import helmet from 'helmet';

const app = express();

app.use((_req, res, next) => {
  res.locals.cspNonce = crypto.randomBytes(16).toString('base64'); // fresh per response
  next();
});

app.use(
  helmet({
    contentSecurityPolicy: {
      // useDefaults (default true) keeps helmet's directives; these keys override them
      directives: {
        scriptSrc: [
          (_req, res) => `'nonce-${(res as Response).locals.cspNonce}'`,
          "'strict-dynamic'",
          'https:',
          "'unsafe-inline'", // ignored by CSP3 browsers when a nonce is present
        ],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        frameAncestors: ["'none'"], // authoritative; X-Frame-Options is the legacy fallback
        'require-trusted-types-for': ["'script'"],
        'trusted-types': ['app-html'],
        reportTo: ['csp'],
      },
    },
    strictTransportSecurity: {
      maxAge: 63072000,
      includeSubDomains: true,
      preload: true,
    },
    xFrameOptions: { action: 'deny' },
  })
);
```

Templates render `<script nonce="<%= cspNonce %>">`; declare the `csp` endpoint in a
`Reporting-Endpoints` header. Roll out with
`contentSecurityPolicy: { reportOnly: true, ... }` first, then enforce. Never let
a shared cache store HTML containing a nonce: it must be unique per response.

| Header                               | Value                                                                                    | Why                                                                 |
| ------------------------------------ | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `Content-Security-Policy`            | nonce/hash + `strict-dynamic`, `object-src 'none'`, `base-uri 'none'`, `frame-ancestors` | Primary XSS and clickjacking mitigation                             |
| `require-trusted-types-for 'script'` | in the CSP                                                                               | DOM-XSS sinks (`innerHTML`) reject raw strings                      |
| `Strict-Transport-Security`          | `max-age=63072000; includeSubDomains; preload`                                           | Prevents TLS stripping (preload only when every subdomain is HTTPS) |
| `X-Content-Type-Options`             | `nosniff`                                                                                | Stops MIME sniffing of user content                                 |
| `Referrer-Policy`                    | `no-referrer` or `strict-origin-when-cross-origin`                                       | Keeps URL tokens from leaking                                       |
| `Cross-Origin-Opener-Policy`         | `same-origin`                                                                            | Cross-window attacks, XS-Leaks                                      |
| `X-XSS-Protection`                   | `0`, or omit                                                                             | **Deprecated**: the old filter introduced leaks. helmet 8 sends `0` |
| `X-Frame-Options`                    | `DENY`                                                                                   | Legacy browsers only; `frame-ancestors` wins                        |
| `Permissions-Policy`                 | `camera=(), microphone=(), geolocation=()`                                               | Denies powerful features to injected content                        |

Lint a deployed configuration offline with
`curl -sI https://app.example.com > h.txt && python3 scripts/check_headers.py h.txt`.

## A05: Injection and Output Encoding

Injection has one root cause: **data crossing into a code context**. XSS is part
of A05:2025. Keep data out of the code channel: parameterise where the
interpreter supports it, encode for the exact context where it does not.

| Sink context                | Correct technique                                                                          | Not sufficient                               |
| --------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------- |
| SQL                         | Bound parameters; allowlisted identifiers                                                  | Escaping quotes; procedures that concatenate |
| OS command                  | `execFile` / `subprocess.run([...])` argument array, no shell, `--` before user args       | Quoting the string                           |
| HTML body / attribute       | Auto-escaping templates (JSX, Jinja2, Nunjucks); attributes always quoted                  | Stripping `<script>`                         |
| URL in `href`/`src`         | Parse, allowlist scheme (`https:`, `mailto:`), then encode                                 | Encoding alone: `javascript:` survives       |
| JavaScript                  | Data in `<script type="application/json">` or `data-` attributes, parsed with `JSON.parse` | Concatenation into inline script             |
| DOM                         | `textContent`, safe `setAttribute`; sanitiser behind a Trusted Types policy for HTML       | `innerHTML` with "escaped" input             |
| User-supplied rich HTML     | DOMPurify (browser), nh3 (Python)                                                          | Regex filters                                |
| CSS, LDAP, XPath, templates | Allowlist values; grammar-specific escaping; never user-controlled templates (SSTI)        | Generic HTML escaping                        |

```ts
// Node: bound parameters (pg) and shell-free process execution
await pool.query(
  'SELECT id, total FROM orders WHERE customer_id = $1 AND status = $2',
  [customerId, status]
);

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
await promisify(execFile)('git', ['log', '--oneline', '--', userPath], {
  timeout: 10_000,
});
```

```python
# Python (psycopg 3): identifiers cannot be bound, so allowlist and quote them
from psycopg import sql

SORTABLE = {"created_at", "total", "status"}

def list_orders(conn, customer_id: int, sort: str):
    if sort not in SORTABLE:
        raise ValueError("invalid sort column")
    query = sql.SQL("SELECT id, total FROM orders WHERE customer_id = %s ORDER BY {}").format(
        sql.Identifier(sort)
    )
    return conn.execute(query, (customer_id,)).fetchall()
```

```ts
// Browser: one sanitising Trusted Types policy; raw strings into innerHTML now throw
import DOMPurify from 'dompurify';

const htmlPolicy = window.trustedTypes?.createPolicy('app-html', {
  createHTML: (dirty: string) => DOMPurify.sanitize(dirty),
});

export function renderComment(el: HTMLElement, userHtml: string): void {
  const safe = htmlPolicy
    ? htmlPolicy.createHTML(userHtml)
    : DOMPurify.sanitize(userHtml);
  el.innerHTML = safe as unknown as string;
}
titleEl.textContent = userTitle; // plain text never needs HTML at all
```

## Safe File Upload

Uploads combine A01, A05 and A10: path traversal, stored XSS through SVG or
HTML, parser exploits, decompression bombs and resource exhaustion.

```ts
import crypto from 'node:crypto';
import multer from 'multer';
import { fileTypeFromBuffer } from 'file-type';

const ALLOWED = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['application/pdf', 'pdf'],
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 10 },
});

app.post('/documents', requireUser, upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'file required' });
  // Trust the bytes, not the client's filename or Content-Type
  const detected = await fileTypeFromBuffer(req.file.buffer);
  const ext = detected && ALLOWED.get(detected.mime);
  if (!detected || !ext)
    return res.status(415).json({ error: 'unsupported file type' });

  const key = `${req.user.tenantId}/${crypto.randomUUID()}.${ext}`; // server-chosen name
  await objectStore.put(key, req.file.buffer, {
    contentType: detected.mime,
    contentDisposition: 'attachment', // never rendered inline from the app origin
  });
  await scanQueue.enqueue(key); // quarantined until the malware scan passes
  res.status(201).json({ id: key });
});
```

Also store outside the web root, serve user content from a **separate sandbox
domain**, re-encode images to strip payloads and metadata, reject or sanitise
SVG server-side, and when extracting archives cap entry count and total size and
reject any entry whose resolved path escapes the target directory.

## A10: Mishandling of Exceptional Conditions

New in 2025: failing open, leaking internals in errors, unchecked return values,
partial transactions. **Fail closed, fail atomically, fail quietly to the client
and loudly to the logs.**

```ts
// Fail closed: any error inside the decision is a denial
async function canApprove(user: User, invoice: Invoice): Promise<boolean> {
  try {
    const decision = await policyClient.check({
      user,
      action: 'invoice:approve',
      resource: invoice,
    });
    return decision.allow === true; // undefined, null, "true" → deny
  } catch (err) {
    logger.error({ err, userId: user.id }, 'policy check failed; denying');
    return false;
  }
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly publicMessage: string
  ) {
    super(publicMessage);
  }
}

// Express 5 forwards rejected promises here; register it after all routes
app.use(
  (
    err: unknown,
    req: express.Request,
    res: express.Response,
    _next: express.NextFunction
  ) => {
    const correlationId = req.get('x-request-id') ?? crypto.randomUUID();
    const status = err instanceof HttpError ? err.status : 500;
    logger.error({ err, correlationId, path: req.path }, 'request failed');
    res
      .status(status)
      .type('application/problem+json')
      .json({
        title:
          err instanceof HttpError
            ? err.publicMessage
            : 'Internal Server Error',
        status,
        correlationId, // lets support find the log line; no stack, SQL or file paths
      });
  }
);
```

Multi-step state changes run in one database transaction that rolls back on
any exception (Python example in the A10 section of the reference).

The central handler is the ASVS last-resort handler (v5.0.0-16.5.4): one bad
request must not take the service down. A process-level `uncaughtException` is
different: Node documents the state as undefined, so log, drain and exit, and
keep availability through replicas and restarts. Also check the return value of every security-relevant call, put timeouts and
size limits on every external call and parser, release resources in `finally`
or context managers, and alert on error spikes: they often mean someone is
probing.

## Secure Development Lifecycle

| Phase   | Activity                                                                     | Artefact                                       | Gate                                      |
| ------- | ---------------------------------------------------------------------------- | ---------------------------------------------- | ----------------------------------------- |
| Plan    | Choose ASVS level per application; classify data                             | Security requirements as ASVS IDs              | Level agreed                              |
| Design  | Threat model new features and trust-boundary changes                         | DFD, threats, mitigations (STRIDE per element) | No unmitigated high risk                  |
| Build   | Paved-road libraries, secure defaults, pre-commit secret scanning            | Lint and SAST config in the repo               | —                                         |
| Verify  | SAST (Semgrep, CodeQL), SCA, secret scan in CI; DAST on staging; ASVS review | SARIF, SBOM                                    | No new high/critical without an exception |
| Release | Signed, provenance-attested artefacts                                        | SLSA v1.2 build provenance                     | Signature verified at deploy              |
| Operate | Security logging and alerting; vulnerability intake (`security.txt`, VDP)    | Detections, runbooks                           | Every alert has an owner                  |
| Learn   | Root cause of incidents and findings → rule, test or paved road              | Regression tests                               | Class fixed, not instance                 |

Gate on **new** findings in the diff, not the whole backlog, or the gate will be
switched off within a month. Track exceptions with an owner and an expiry date.

## Best Practices

- **Build to ASVS, report with the Top 10.** Requirements are testable; categories are not.
- **Paved roads over policing.** A sanctioned HTTP client with the SSRF guard, a query builder, one sanitiser policy: make the safe path the easy path.
- **Scope queries instead of comparing afterwards.** A query that cannot return another tenant's row cannot leak it.
- **Nonce-based CSP with Trusted Types.** Turns most XSS into a blocked, reported event rather than a breach.
- **Fail closed wherever a decision is made.** Policy engine down means deny; flag service down means the safe default.
- **One central error handler.** Consistent generic client errors with a correlation ID; detail only in logs.
- **Limits on everything.** Body size, file size, timeouts, pagination, regex input length: exhaustion is a security failure (A10).
- **A regression test per finding.** The fix proves itself and stays fixed.

## Anti-Patterns

- **Blocklist input filtering** (stripping `<script>`, `' OR`) — bypassable, and it corrupts legitimate data.
- **`'unsafe-inline'` without a nonce** — reduces CSP to a reassuring-looking header.
- **`X-XSS-Protection: 1; mode=block`** — deprecated; the filter it enabled created vulnerabilities.
- **URL-string SSRF checks** — DNS rebinding, redirects and alternate IP notations defeat them.
- **`catch { return true; }`** or a default branch that grants — the canonical fail-open.
- **Stack traces and SQL errors in responses** — free reconnaissance for injection.
- **Trusting `Content-Type` or extension on uploads** — both are attacker-controlled.
- **Security only at the gateway** — internal services and background jobs need checks too.
- **Treating a clean scanner run as secure** — SAST cannot see missing authorisation or business-logic flaws.

## Reference Documentation

- [OWASP Top 10:2025](references/OWASP_TOP_10_2025.md) — per category: what it is, how it fails, vulnerable versus fixed code (TypeScript and Python), how to test, ASVS 5.0 chapter pointers
- [Authentication and Authorisation](references/AUTHENTICATION_AUTHORIZATION.md) — application-level essentials: argon2id parameters, NIST SP 800-63B-4 password rules, passkeys, enumeration and brute-force defence, session cookies, the authorisation check and JWT validation essentials
- [`scripts/check_headers.py`](scripts/check_headers.py) — offline linter for a saved HTTP response header block: CSP strictness, HSTS, deprecated headers, cookie flags

## Resources

- [OWASP Top 10:2025](https://top10.owasp.org/2025/)
- [OWASP ASVS project](https://owasp.org/www-project-application-security-verification-standard/) and [ASVS source](https://github.com/OWASP/ASVS)
- [OWASP Cheat Sheet Series](https://cheatsheetseries.owasp.org/) — XSS Prevention, SSRF Prevention, File Upload, Error Handling
- [OWASP API Security Top 10 2023](https://owasp.org/API-Security/editions/2023/en/0x11-t10/)
- [W3C Content Security Policy Level 3](https://www.w3.org/TR/CSP3/) and [Trusted Types](https://w3c.github.io/trusted-types/dist/spec/)
- [web.dev: Mitigate XSS with a strict CSP](https://web.dev/articles/strict-csp)
- [helmet documentation](https://helmetjs.github.io/)
- [NIST SP 800-218 Secure Software Development Framework](https://csrc.nist.gov/pubs/sp/800/218/final)
- [MITRE CWE Top 25](https://cwe.mitre.org/top25/)
