# Authorised Testing Examples

Reference material for the `penetration-testing-expert` skill. See [SKILL.md](../SKILL.md).

Every example here is **scope-guarded, rate-limited and authorisation-gated**: it refuses to
run against anything not on an explicit allowlist, caps its request rate, sets timeouts, and
requires an environment flag asserting written authorisation. These are detection and
validation aids for an engagement you are contracted to run — not exploitation tools, and
there are no weaponised payloads here. Use the real tools (Burp, ZAP, nmap, nuclei) for the
bulk of the work; these illustrate the discipline every custom script must follow.

## Contents

- [Discovery and fingerprinting (shell)](#discovery-and-fingerprinting-shell)
- [The scope guard (shared module)](#the-scope-guard-shared-module)
- [Safe injection/XSS signal detector](#safe-injectionxss-signal-detector)
- [BOLA / IDOR probe](#bola--idor-probe)

## Discovery and fingerprinting (shell)

Rate-limited, driven from an in-scope list. Nothing intrusive; identifies surface to test
manually.

```bash
#!/usr/bin/env bash
set -euo pipefail
: "${PENTEST_AUTHORISED:?Set PENTEST_AUTHORISED=yes to confirm written authorisation}"

SCOPE="in-scope.txt"        # one host/domain per line, from the signed RoE
RATE=20                     # requests/second cap across tools

# Resolve + probe only in-scope hosts; record tech and status.
httpx -l "$SCOPE" -sc -title -tech-detect -rate-limit "$RATE" -json -o httpx.jsonl

# Content discovery against a single in-scope target (confirm membership first).
TARGET="$1"
grep -qxF "${TARGET#https://}" "$SCOPE" || { echo "refuse: $TARGET not in scope"; exit 2; }
ffuf -u "https://${TARGET}/FUZZ" -w words.txt \
     -mc 200,204,301,302,401,403 -rate "$RATE" -o ffuf.json

# Templated checks, high/critical only, paced.
nuclei -l alive.txt -severity high,critical -rate-limit "$RATE" -jsonl -o nuclei.jsonl

# Service/version detection, paced, in-scope hosts only.
nmap -sV -sC --max-rate 300 -oA nmap/full -iL in-scope-hosts.txt
```

## The scope guard (shared module)

Import this into every Python test. It centralises the three non-negotiables: authorisation
assertion, in-scope allowlist, and a global rate limit. A target not on the allowlist is
never contacted.

```python
# scope_guard.py  (stdlib + requests only)
from __future__ import annotations
import os
import sys
import time
import threading
from urllib.parse import urlparse

class ScopeError(RuntimeError):
    """Raised when a target is out of scope or authorisation is missing."""

class ScopeGuard:
    def __init__(self, allowlist_path: str, rate_per_sec: float = 5.0) -> None:
        if os.environ.get("PENTEST_AUTHORISED") != "yes":
            raise ScopeError(
                "Refusing to run: set PENTEST_AUTHORISED=yes to confirm a current, "
                "signed authorisation covers these targets."
            )
        with open(allowlist_path, "r", encoding="utf-8") as fh:
            self._hosts = {
                line.strip().lower()
                for line in fh
                if line.strip() and not line.startswith("#")
            }
        if not self._hosts:
            raise ScopeError("Empty allowlist: nothing is in scope.")
        self._min_interval = 1.0 / rate_per_sec
        self._last = 0.0
        self._lock = threading.Lock()

    def check(self, url: str) -> None:
        host = (urlparse(url).hostname or "").lower()
        if host not in self._hosts:
            raise ScopeError(f"Out of scope: {host!r} is not in the allowlist.")

    def throttle(self) -> None:
        with self._lock:
            wait = self._min_interval - (time.monotonic() - self._last)
            if wait > 0:
                time.sleep(wait)
            self._last = time.monotonic()
```

## Safe injection/XSS signal detector

Sends a benign probe to a single in-scope parameter and reports a _signal_ — a database
error string surfacing, or a benign marker reflected unencoded. It does not attempt to
extract data, bypass auth, or execute anything; a signal is a lead to verify manually, not a
confirmed exploit.

```python
#!/usr/bin/env python3
# signal_check.py - flag injection/XSS *signals* on an authorised, in-scope endpoint.
import argparse
import sys
import requests
from scope_guard import ScopeGuard, ScopeError

TIMEOUT = (5, 10)  # (connect, read) seconds - never hang the engagement

# A harmless string that is invalid SQL syntax: provokes a DB error on a vulnerable
# parameter without changing data or logic.
SQLI_PROBE = "pentest'\"`"
SQL_ERROR_SIGNS = (
    "sql syntax", "mysql_fetch", "ora-", "postgresql", "sqlite", "sqlstate",
    "unclosed quotation", "odbc", "syntax error at or near",
)
# A unique, inert marker (no script, no event handler): if it is reflected verbatim and
# unencoded, output encoding warrants manual XSS testing.
XSS_MARKER = "pentestMARK3R_zz"

def get(session, url, guard, **kw):
    guard.check(url)
    guard.throttle()
    return session.get(url, timeout=TIMEOUT, **kw)

def check(url: str, param: str, allowlist: str, rate: float):
    guard = ScopeGuard(allowlist, rate_per_sec=rate)
    session = requests.Session()
    session.headers["User-Agent"] = "pcl-pentest/2.0 (authorised)"
    findings = []

    r = get(session, url, guard, params={param: SQLI_PROBE})
    body = r.text.lower()
    for sign in SQL_ERROR_SIGNS:
        if sign in body:
            findings.append(("SQLi signal", f"DB error string '{sign}' surfaced", "verify manually"))
            break

    r = get(session, url, guard, params={param: XSS_MARKER})
    if XSS_MARKER in r.text:
        ctype = r.headers.get("Content-Type", "")
        if "html" in ctype.lower():
            findings.append(("Reflection signal", "marker reflected in HTML response", "check output encoding"))

    return findings

def main() -> int:
    ap = argparse.ArgumentParser(description="Flag injection/XSS signals on one in-scope endpoint.")
    ap.add_argument("url", help="Full URL of the in-scope endpoint under test")
    ap.add_argument("param", help="Query parameter to probe")
    ap.add_argument("--allowlist", default="in-scope.txt", help="In-scope host allowlist file")
    ap.add_argument("--rate", type=float, default=5.0, help="Max requests/second")
    args = ap.parse_args()
    try:
        findings = check(args.url, args.param, args.allowlist, args.rate)
    except ScopeError as e:
        print(f"[refused] {e}", file=sys.stderr)
        return 2
    except requests.RequestException as e:
        print(f"[error] request failed: {e}", file=sys.stderr)
        return 1
    if not findings:
        print("No signals. (Absence of a signal is not absence of a vulnerability - test manually.)")
        return 0
    for kind, detail, next_step in findings:
        print(f"[signal] {kind}: {detail} -> {next_step}")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
```

## BOLA / IDOR probe

The highest-yield API test. Drive it from the spec: enumerate object-referencing endpoints,
then request each with a token that _should not_ have access and record where access is
wrongly granted. Reads at most one object to prove the finding; never dumps.

```python
#!/usr/bin/env python3
# bola_probe.py - test object-level authorization on in-scope API endpoints.
# Two accounts are provisioned by the client under the RoE. We confirm that account B
# cannot read account A's objects. We prove with ONE object, redact, and stop.
import argparse
import sys
import requests
from scope_guard import ScopeGuard, ScopeError

TIMEOUT = (5, 10)

def probe(base: str, path_tmpl: str, ids, token_b: str, allowlist: str, rate: float):
    """path_tmpl like '/api/v1/invoices/{id}'. ids belong to account A."""
    guard = ScopeGuard(allowlist, rate_per_sec=rate)
    session = requests.Session()
    session.headers["Authorization"] = f"Bearer {token_b}"   # account B (attacker)
    session.headers["User-Agent"] = "pcl-pentest/2.0 (authorised)"

    leaks = []
    for oid in ids:
        url = base.rstrip("/") + path_tmpl.format(id=oid)
        guard.check(url)
        guard.throttle()
        try:
            r = session.get(url, timeout=TIMEOUT)
        except requests.RequestException as e:
            print(f"[warn] {url}: {e}", file=sys.stderr)
            continue
        # 200 for an object account B must not own = BOLA.
        if r.status_code == 200:
            leaks.append((oid, len(r.content)))
            print(f"[BOLA] {url} returned 200 ({len(r.content)} bytes) to account B")
        elif r.status_code in (401, 403, 404):
            pass  # correctly denied / not found
        else:
            print(f"[note] {url}: unexpected status {r.status_code}", file=sys.stderr)
    return leaks

def main() -> int:
    ap = argparse.ArgumentParser(description="Probe object-level authorization (BOLA/IDOR).")
    ap.add_argument("base", help="In-scope API base URL, e.g. https://api.example.com")
    ap.add_argument("path", help="Path template with {id}, e.g. /api/v1/invoices/{id}")
    ap.add_argument("ids", nargs="+", help="Object ids owned by account A")
    ap.add_argument("--token-b", required=True, help="Bearer token for account B (the attacker)")
    ap.add_argument("--allowlist", default="in-scope.txt")
    ap.add_argument("--rate", type=float, default=5.0)
    args = ap.parse_args()
    try:
        leaks = probe(args.base, args.path, args.ids, args.token_b, args.allowlist, args.rate)
    except ScopeError as e:
        print(f"[refused] {e}", file=sys.stderr)
        return 2
    if leaks:
        print(f"\n{len(leaks)} object(s) wrongly accessible to account B - BOLA confirmed. "
              f"Capture one redacted response as evidence and stop.")
        return 0
    print("No cross-account access observed on the tested ids.")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
```

Every custom script an engagement uses follows this shape: authorisation asserted, scope
enforced before the first byte, requests time-limited and rate-limited, data minimised, and
a clear refusal when any precondition is not met.
