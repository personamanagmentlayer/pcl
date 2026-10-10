# Security Code Review

Reference material for the `audit-expert` skill. See [SKILL.md](../SKILL.md).

A checklist per OWASP Top 10:2025 risk, with the questions a reviewer must
answer, search patterns that find candidate locations quickly, tested Semgrep
rules, language-specific dangerous sinks, and triage guidance. Patterns find
_candidates_; every hit still needs source-to-sink reasoning. Requirement IDs
refer to ASVS 5.0.0 (cite as `v5.0.0-x.y.z`). For remediation patterns, use the
OWASP Cheat Sheet Series.

## Contents

- [Review workflow](#review-workflow)
- [Attack-surface inventory](#attack-surface-inventory)
- [Checklist per risk](#checklist-per-risk)
- [Tested Semgrep rules](#tested-semgrep-rules)
- [Dangerous sinks by language](#dangerous-sinks-by-language)
- [Triage](#triage)
- [Reviewing a pull request](#reviewing-a-pull-request)

## Review Workflow

1. **Pin** the commit (`git rev-parse HEAD`) and record tool versions.
2. **Inventory** entry points and classify them by risk (below).
3. **Run breadth tools** — Semgrep, CodeQL, secret scanning, SCA — to SARIF.
4. **Trace** each high-risk entry point from source (request, message, file) to
   sink (query, command, template, file system, outbound request, response).
5. **Check controls on the path**: authentication, authorisation at the object,
   validation, encoding at the sink, error handling.
6. **Triage** every tool result; write findings with pinned evidence.
7. **Variant-hunt** each confirmed bug across the codebase.

## Attack-Surface Inventory

```bash
# Express / Fastify / Koa routes
rg -n --type ts --type js "\b(app|router|fastify)\.(get|post|put|patch|delete|all)\s*\(" src/
# NestJS controllers
rg -n --type ts "@(Get|Post|Put|Patch|Delete)\(" src/
# FastAPI / Flask / Django
rg -n --type py "@(app|router|bp|blueprint)\.(get|post|put|patch|delete|route)\(" .
rg -n --type py "path\(|re_path\(" --glob "**/urls.py" .
# Spring
rg -n --type java "@(Get|Post|Put|Patch|Delete|Request)Mapping" .
# Message consumers, jobs and webhooks are entry points too
rg -n "subscribe\(|@KafkaListener|@app\.task|consumer|cron|schedule|webhook" .
```

Classify each entry point: unauthenticated? state-changing? touches money,
personal data, files, URLs, templates, deserialisation or admin functions?
Those get full manual coverage.

## Checklist per Risk

### A01 Broken Access Control (incl. SSRF, CSRF)

- Is every route covered by authentication middleware, including newly added ones? (deny by default) — `v5.0.0-8.2.1`
- Is every object lookup scoped to the caller (owner, tenant) **in the query**? — `v5.0.0-8.2.2`
- Are field-level writes and reads restricted (no `role`, `tenantId`, `isAdmin` from the body)? — `v5.0.0-8.2.3`
- Are authorisation decisions made server-side in one place? — `v5.0.0-8.3.1`
- Are file paths built from server-side data, not user filenames? — `v5.0.0-5.3.2`
- Do outbound requests with user-influenced URLs validate scheme, host and resolved address? — `v5.0.0-1.3.6`
- Do state-changing endpoints reject `GET` and cross-origin requests? — `v5.0.0-3.5.1`, `3.5.3`

```bash
rg -n "findById|findByPk|findUnique|get_object_or_404|\.get\(\s*id|WHERE id = " src/        # lookups by ID only
rg -n "req\.(body|query|params)\.(tenant|org|account|user)_?[iI]d" src/                       # client-supplied scope
rg -n "path\.join\(.*req\.|sendFile\(.*req\.|open\(.*request\." .                           # traversal candidates
rg -n "fetch\(|axios\.|requests\.(get|post)|httpx\.|urlopen\(|http\.Get\(" .                 # SSRF candidates
```

### A02 Security Misconfiguration

- Debug modes, stack traces and framework error pages off in production? — `v5.0.0-13.4.2`
- CORS origin fixed or validated against an allowlist, never reflected with credentials? — `v5.0.0-3.4.2`
- CSP with `object-src 'none'` and `base-uri 'none'`; HSTS ≥ 1 year; `nosniff`; `frame-ancestors`? — `v5.0.0-3.4.1`–`3.4.6`
- XML parsers with external entities disabled? — `v5.0.0-1.5.1`
- No `.git`, directory listings, API docs or monitoring endpoints exposed unintentionally? — `v5.0.0-13.4.1`, `13.4.3`, `13.4.5`

```bash
rg -n "DEBUG\s*=\s*True|debug\s*:\s*true|app\.debug|NODE_ENV.*development" .
rg -n "origin:\s*(true|'\*'|\"\*\")|Access-Control-Allow-Origin.*\*|allow_origins=\[\"\*\"\]" .
rg -n "resolve_entities=True|XMLParser\(|DocumentBuilderFactory|SAXParserFactory|libxml_disable_entity_loader" .
rg -n "X-XSS-Protection|unsafe-inline|unsafe-eval" .
```

Validate deployed headers against each environment:

```bash
curl -sSI https://target.example/ | rg -i "^(content-security-policy|strict-transport-security|x-content-type-options|x-frame-options|x-xss-protection|referrer-policy|set-cookie):"
```

Expect: a nonce- or hash-based CSP without `'unsafe-inline'` and with
`frame-ancestors`; HSTS `max-age` ≥ 31536000; `X-Content-Type-Options: nosniff`;
cookies with `Secure`, `HttpOnly` and `SameSite`; `X-XSS-Protection` absent or `0`.

### A03 Software Supply Chain Failures

- Lockfiles committed and used (`npm ci`, `--frozen-lockfile`, `uv sync --locked`)?
- Components within documented update time frames? — `v5.0.0-15.2.1`
- CI actions pinned by full SHA, token permissions minimal, no `pull_request_target` with untrusted checkout?

```bash
rg -n "uses: [^@]+@(v?[0-9]+(\.[0-9]+)*|main|master)\s*$" .github/workflows/   # tag-pinned actions
rg -n "pull_request_target" .github/workflows/
rg -n "\"(\^|~|\*|latest)" package.json
```

Standard: SLSA v1.2; workflows default to `permissions: {}`.

### A04 Cryptographic Failures

- Non-guessable values from a CSPRNG with ≥ 128 bits of entropy? — `v5.0.0-11.5.1`
- Passwords stored with an approved password hashing function (argon2id, scrypt, bcrypt, PBKDF2) and current parameters? — `v5.0.0-11.4.2`
- TLS verification never disabled; TLS 1.2+ only? — `v5.0.0-12.1.1`
- No hard-coded keys or secrets; a secrets manager in use? — `v5.0.0-13.3.1`

```bash
rg -n "Math\.random\(|random\.(random|randint|choice)\(|rand\.Intn\(|mt_rand\(" .
rg -n "createHash\(['\"](md5|sha1)|hashlib\.(md5|sha1)\(|MessageDigest\.getInstance\(\"(MD5|SHA-?1)" .
rg -n "verify\s*=\s*False|rejectUnauthorized:\s*false|InsecureSkipVerify:\s*true|CURLOPT_SSL_VERIFYPEER.*(0|false)" .
rg -n "aes-[0-9]+-(ecb|cbc)|AES/ECB|DES|RC4" -i .
gitleaks detect --source . --report-format sarif --report-path evidence/gitleaks.sarif
```

Standards: OWASP Cryptographic Storage and Secrets Management Cheat Sheets.

### A05 Injection (incl. XSS)

- Every query uses bind parameters; identifiers allowlisted? — `v5.0.0-1.2.4`
- OS calls use argument arrays without a shell? — `v5.0.0-1.2.5`
- Output encoded for its context (HTML, attribute, URL, JS, CSS, header)? — `v5.0.0-1.2.1`–`1.2.3`
- User HTML sanitised with a maintained library? — `v5.0.0-1.3.1`
- No `eval`, dynamic code or user-controlled templates? — `v5.0.0-1.3.2`
- CSV exports escape formula characters? — `v5.0.0-1.2.10`

```bash
rg -n 'query\(\s*`|execute\(\s*f"|execute\(\s*".*%s.*"\s*%|\.raw\(|\$queryRawUnsafe|Statement\.execute' .
rg -n "shell=True|os\.system\(|os\.popen\(|child_process\.exec\(|execSync\(|Runtime\.getRuntime\(\)\.exec" .
rg -n "innerHTML|outerHTML|insertAdjacentHTML|document\.write|dangerouslySetInnerHTML|v-html|\|\s*safe|mark_safe\(|Markup\(" .
rg -n "eval\(|new Function\(|vm\.runIn|Template\(\s*request|render_template_string\(" .
```

### A06 Insecure Design

- Multi-step flows enforce step order server-side? — `v5.0.0-2.3.1`
- Business limits (quantities, amounts, redemptions) enforced server-side? — `v5.0.0-2.3.2`
- Check-then-act on shared state done atomically (no TOCTOU)? — `v5.0.0-15.4.2`
- Anti-automation on costly or abusable functions? — `v5.0.0-2.4.1`

Search is weak here; read the flows. Look for prices, quantities or totals read
from the request, and for `SELECT` followed by `UPDATE` on the same row without
a transaction or `FOR UPDATE`.

```bash
rg -n "req\.body\.(price|amount|total|discount)|request\.json\[\"(price|amount|total)" .
```

### A07 Authentication Failures

- Passwords: at least 8 characters (15 recommended, and required by NIST SP 800-63B-4 when single-factor), no composition rules, checked against a breached/common list? — `v5.0.0-6.2.1`, `6.2.4`, `6.2.5`
- Brute-force and credential-stuffing controls? — `v5.0.0-6.3.1`
- New session token on authentication; old one terminated? — `v5.0.0-7.2.4`
- JWTs verified by signature with an algorithm allowlist? — `v5.0.0-9.1.1`, `9.1.2`
- Cookies `Secure` with a `__Host-` or `__Secure-` prefix? — `v5.0.0-3.3.1`

```bash
rg -n "jwt\.decode\(.*verify_signature\"?:\s*False|algorithms=\[.*none|jwt\.verify\([^,]+,[^,]+\)\s*;" .
rg -n "session\.(userId|user)\s*=|login\(request" .     # check for regenerate()/cycle_key() nearby
rg -n "httpOnly:\s*false|secure:\s*false|SESSION_COOKIE_SECURE\s*=\s*False" .
```

Standards: RFC 9700; OWASP Authentication and Session Management Cheat Sheets.

### A08 Software or Data Integrity Failures

- No deserialisation of untrusted data into arbitrary types? — `v5.0.0-1.5.2`
- No mass assignment of request bodies to persistence models? — `v5.0.0-8.2.3`
- Third-party scripts with Subresource Integrity; updates signature-verified?

```bash
rg -n "pickle\.loads?|cPickle|yaml\.load\(|marshal\.loads|jsonpickle|shelve\.open" .
rg -n "ObjectInputStream|XMLDecoder|BinaryFormatter|unserialize\(|node-serialize" .
rg -n "update\(.*req\.body\)|create\(.*req\.body\)|\*\*request\.(json|data|POST)" .
rg -n "<script[^>]+src=\"https?://(?![^\"]*integrity)" --pcre2 .
```

### A09 Security Logging and Alerting Failures

- All authentication attempts logged (success and failure)? — `v5.0.0-16.3.1`
- Failed authorisation logged? — `v5.0.0-16.3.2`
- Bypass attempts (validation, business logic, anti-automation) logged? — `v5.0.0-16.3.3`
- No secrets, tokens or full personal data in logs; log injection prevented?
- Are the events _alerted_ on, and who receives the alert? (ask; then verify in the SIEM)

```bash
rg -n "log.*(password|passwd|secret|token|authorization|cookie)" -i .
rg -n 'console\.log\(`|logger\.\w+\(f"|logging\.\w+\(f"' .      # interpolated log lines: injection candidates
```

### A10 Mishandling of Exceptional Conditions

- Generic error responses; no stack traces, queries or secrets? — `v5.0.0-16.5.1`
- Secure behaviour when a dependency fails (circuit breakers, safe defaults)? — `v5.0.0-16.5.2`
- No fail-open paths in validation, authorisation or transactions? — `v5.0.0-16.5.3`
- A last-resort handler for unhandled errors? — `v5.0.0-16.5.4`
- Multi-step changes atomic, rolled back on error? — `v5.0.0-2.3.3`
- Timeouts and size limits on every external call and parser? — `v5.0.0-15.2.2`

```bash
rg -n -A3 "catch\s*(\(\w*\))?\s*\{" --type ts --type js . | rg -n "return true|next\(\)\s*;?\s*\}"
rg -n -A3 "except(\s+\w+)?(\s+as\s+\w+)?:" --type py . | rg -n "return True|pass$"
rg -n "res\.status\(500\)\.(send|json)\(\s*(err|e|error)\b|traceback\.format_exc\(\)|err\.stack" .
rg -n "timeout\s*=\s*None|requests\.(get|post)\((?![^)]*timeout)" --pcre2 .
```

## Tested Semgrep Rules

Validated with Semgrep 1.180 against positive and negative fixtures (each rule
fires on the vulnerable form and stays silent on the fixed form: parameterised
query, argument array, safe loader). Save as `audit-rules.yaml` and run alongside the registry
packs:

```bash
semgrep scan --metrics=off --config p/owasp-top-ten --config audit-rules.yaml \
  --sarif --output evidence/semgrep.sarif
```

```yaml
rules:
  - id: ts-sql-template-literal
    languages: [javascript, typescript]
    severity: ERROR
    message: SQL built with a template literal; use bind parameters ($1) instead (A05:2025, v5.0.0-1.2.4)
    pattern-either:
      - pattern: $DB.query(`...${$X}...`, ...)
      - pattern: $DB.execute(`...${$X}...`, ...)
      - pattern: $DB.$queryRawUnsafe(`...${$X}...`, ...)

  - id: ts-ssrf-user-controlled-url
    languages: [javascript, typescript]
    severity: WARNING
    message: Request URL derives from user input; route through the SSRF-guarded client (A01:2025, v5.0.0-1.3.6)
    mode: taint
    pattern-sources:
      - pattern-either:
          - pattern: $REQ.query
          - pattern: $REQ.body
          - pattern: $REQ.params
    pattern-sinks:
      - pattern-either:
          - pattern: fetch($URL, ...)
          - pattern: axios.$METHOD($URL, ...)
          - pattern: axios($URL, ...)
          - pattern: http.get($URL, ...)
          - pattern: https.get($URL, ...)

  - id: ts-catch-fails-open
    languages: [javascript, typescript]
    severity: WARNING
    message: Exception handler returns true; security decisions must fail closed (A10:2025, v5.0.0-16.5.3)
    pattern: |
      try { ... } catch ($E) { ... return true; }

  - id: py-subprocess-shell-true
    languages: [python]
    severity: ERROR
    message: shell=True passes the command through /bin/sh; use an argument list (A05:2025, v5.0.0-1.2.5)
    pattern: subprocess.$FUNC(..., shell=True, ...)

  - id: py-except-fails-open
    languages: [python]
    severity: WARNING
    message: Exception handler returns True; security decisions must fail closed (A10:2025, v5.0.0-16.5.3)
    pattern: |
      try:
        ...
      except $E:
        ...
        return True

  - id: py-unsafe-yaml-load
    languages: [python]
    severity: ERROR
    message: yaml.load with a non-safe loader can construct arbitrary objects; use yaml.safe_load (A08:2025, v5.0.0-1.5.2)
    patterns:
      - pattern: yaml.load(...)
      - pattern-not: yaml.load(..., Loader=yaml.SafeLoader, ...)
      - pattern-not: yaml.load(..., Loader=yaml.CSafeLoader, ...)
```

For data-flow across files and functions, CodeQL's `security-extended` suites
go further; write custom queries with the `TaintTracking::Global`
module API and test them with `codeql test run`.

## Dangerous Sinks by Language

| Risk                | TypeScript / Node                                                                        | Python                                                                    | Java                                                           | Go                                                              | PHP                                                      |
| ------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------- | -------------------------------------------------------- |
| SQL                 | ``query(`…${x}`)``, `$queryRawUnsafe`, `sequelize.query` with replacements built by hand | `cursor.execute(f"…")`, `%` formatting, `.raw()`, `text()` with f-strings | `Statement.execute*`, string-built JPQL/HQL                    | `db.Query(fmt.Sprintf(…))`                                      | `mysqli_query` with concatenation, `PDO::query`          |
| Command             | `child_process.exec`, `execSync`, `spawn(…, {shell: true})`                              | `os.system`, `subprocess.*(shell=True)`, `os.popen`                       | `Runtime.exec(String)`, `ProcessBuilder` with `sh -c`          | `exec.Command("sh", "-c", …)`                                   | `exec`, `system`, `shell_exec`, backticks, `passthru`    |
| Code / template     | `eval`, `new Function`, `vm.runIn*`, user-chosen templates                               | `eval`, `exec`, `render_template_string`, `Template(user)`                | `ScriptEngine.eval`, SpEL/OGNL with input                      | `text/template` for HTML, `template.HTML(user)`                 | `eval`, `assert` (old PHP), `preg_replace` `/e` (legacy) |
| XSS / HTML          | `innerHTML`, `dangerouslySetInnerHTML`, `v-html`, `res.send(userHtml)`                   | Jinja2 `\|safe`, `Markup()`, Django `mark_safe`, `autoescape false`       | JSP `<%= %>` without escaping, `th:utext`                      | `template.HTML(x)`                                              | `echo $x` without `htmlspecialchars`                     |
| Deserialisation     | `node-serialize`, `serialize-javascript` misuse, `yaml.load` (js-yaml < 4)               | `pickle`, `yaml.load`, `jsonpickle`, `shelve`                             | `ObjectInputStream`, `XMLDecoder`, Jackson default typing      | `gob` from untrusted sources                                    | `unserialize`                                            |
| Path                | `fs.*(path.join(root, user))`, `res.sendFile(user)`                                      | `open(user)`, `send_file(user)`, `os.path.join(root, user)`               | `new File(user)`, `Paths.get(user)`                            | `os.Open(filepath.Join(root, user))` without `filepath.IsLocal` | `include $x`, `file_get_contents($x)`                    |
| SSRF                | `fetch`, `axios`, `http(s).get` with user URL                                            | `requests`, `httpx`, `urllib.request.urlopen`                             | `URL.openConnection`, `RestTemplate`, `WebClient`              | `http.Get`, `http.NewRequest`                                   | `file_get_contents($url)`, `curl_exec`                   |
| XXE                 | `libxmljs` with `noent: true`                                                            | `lxml` with `resolve_entities=True`, `xml.sax` defaults                   | `DocumentBuilderFactory`, `SAXParserFactory` without hardening | `encoding/xml` is safe by default                               | `simplexml_load_string` with `LIBXML_NOENT`              |
| Crypto / randomness | `Math.random`, `createCipheriv('aes-…-ecb')`                                             | `random`, `hashlib.md5` for security                                      | `java.util.Random`, `Cipher.getInstance("AES")` (ECB default)  | `math/rand`                                                     | `rand`, `mt_rand`, `md5()` for passwords                 |

## Triage

| Verdict                            | Criteria                                                                        | Record                                          |
| ---------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------- |
| True positive                      | Attacker-controlled source reaches the sink without an effective control        | Finding with evidence and reproduction          |
| True positive, not exploitable now | Flaw exists but is unreachable today (dead route, internal caller)              | Lower priority finding; reachability can change |
| False positive                     | Source is not attacker-controlled, or an effective control exists on every path | Reason, reviewed by a second person             |
| Duplicate                          | Same root cause as an existing finding                                          | Add location to the existing finding            |

Summarise SARIF from several tools before triage:

```bash
jq -r '.runs[] | .tool.driver.name as $tool | .results[] |
  [$tool, .ruleId, (.locations[0].physicalLocation.artifactLocation.uri),
   (.locations[0].physicalLocation.region.startLine|tostring), .message.text] | @tsv' \
  evidence/*.sarif | sort -t$'\t' -k3,3 -k4,4n > evidence/triage.tsv
```

"Sanitised somewhere upstream" is not a control until you have read the
sanitiser and confirmed it is correct for _this_ sink's context.

## Reviewing a Pull Request

Review the diff against the trust boundaries it touches, not line by line:

- New or changed **routes**: authentication, authorisation at the object, input schema, rate limit.
- New **queries, commands, templates, outbound requests, file operations**: parameterised, argument arrays, auto-escaping, SSRF guard, server-chosen paths.
- New **dependencies or workflow changes**: justified, pinned, reviewed.
- Changed **error handling**: no new fail-open branch, no detail leaked to clients.
- Changed **security configuration**: CSP, CORS, cookies, headers — run the header check before and after.
- **Tests**: a negative test for every new authorisation rule (another tenant gets 404).

Gate on new high-confidence findings only, and keep the rule set small and
precise; developers stop reading noisy bots.
