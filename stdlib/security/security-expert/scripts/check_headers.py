#!/usr/bin/env python3
"""Lint a saved HTTP response header block against current AppSec guidance.

Reads the output of `curl -sI https://example.com` (or any raw header block) from
a file or stdin and reports CSP, HSTS, framing, MIME-sniffing, CORS, deprecated
header and cookie-flag issues. Works offline: it never fetches anything.

Aligned to: OWASP Top 10:2025 (A02, A05), ASVS 5.0 chapter V3, CSP Level 3,
Trusted Types. `X-XSS-Protection` is treated as deprecated (only `0` accepted).

Exit codes:
  0  no FAIL findings (and no WARN findings with --strict)
  1  at least one FAIL (or WARN with --strict)
  2  usage or input error
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import asdict, dataclass

FAIL, WARN, INFO = "FAIL", "WARN", "INFO"
ONE_YEAR = 31_536_000


@dataclass(frozen=True)
class Finding:
    level: str
    header: str
    message: str


def parse_headers(raw: str) -> tuple[dict[str, list[str]], str | None]:
    """Parse the LAST response block (curl -L prints one block per redirect hop)."""
    blocks = [b for b in re.split(r"\r?\n\r?\n", raw.strip()) if b.strip()]
    if not blocks:
        raise ValueError("no headers found in input")
    lines = blocks[-1].splitlines()
    status = lines[0].strip() if lines and lines[0].upper().startswith("HTTP/") else None
    headers: dict[str, list[str]] = {}
    for line in lines[1:] if status else lines:
        if ":" not in line:
            continue
        name, value = line.split(":", 1)
        headers.setdefault(name.strip().lower(), []).append(value.strip())
    return headers, status


def parse_csp(value: str) -> dict[str, list[str]]:
    directives: dict[str, list[str]] = {}
    for part in value.split(";"):
        tokens = part.strip().split()
        if tokens:
            # First occurrence wins, as in browsers
            directives.setdefault(tokens[0].lower(), tokens[1:])
    return directives


def check_csp(headers: dict[str, list[str]]) -> list[Finding]:
    out: list[Finding] = []
    enforced = headers.get("content-security-policy")
    if not enforced:
        if headers.get("content-security-policy-report-only"):
            out.append(Finding(WARN, "Content-Security-Policy", "only Report-Only is set; nothing is enforced"))
        else:
            out.append(Finding(FAIL, "Content-Security-Policy", "missing; primary XSS mitigation absent"))
        return out

    csp = parse_csp(";".join(enforced))
    script = csp.get("script-src", csp.get("default-src"))
    if script is None:
        out.append(Finding(FAIL, "Content-Security-Policy", "no script-src or default-src: scripts unrestricted"))
    else:
        lowered = [t.lower() for t in script]
        has_nonce_or_hash = any(t.startswith(("'nonce-", "'sha256-", "'sha384-", "'sha512-")) for t in lowered)
        strict_dynamic = "'strict-dynamic'" in lowered
        if "'unsafe-inline'" in lowered and not has_nonce_or_hash:
            out.append(Finding(FAIL, "Content-Security-Policy", "'unsafe-inline' in script-src without a nonce or hash"))
        if "'unsafe-eval'" in lowered:
            out.append(Finding(WARN, "Content-Security-Policy", "'unsafe-eval' in script-src"))
        broad = [t for t in lowered if t in ("*", "https:", "http:", "data:", "blob:")]
        if broad and not strict_dynamic:
            out.append(Finding(FAIL, "Content-Security-Policy", f"script-src allows {', '.join(broad)} without 'strict-dynamic'"))
        if not has_nonce_or_hash:
            out.append(Finding(WARN, "Content-Security-Policy", "allowlist-based script-src; prefer nonce/hash + 'strict-dynamic'"))
        elif not strict_dynamic:
            out.append(Finding(INFO, "Content-Security-Policy", "nonce/hash without 'strict-dynamic'; fine if no script loader is used"))

    default_none = csp.get("default-src") == ["'none'"]
    if "object-src" not in csp and not default_none:
        out.append(Finding(WARN, "Content-Security-Policy", "object-src not restricted; set object-src 'none'"))
    if "base-uri" not in csp:
        out.append(Finding(WARN, "Content-Security-Policy", "base-uri missing; set base-uri 'none' or 'self'"))
    if "frame-ancestors" not in csp:
        level = INFO if headers.get("x-frame-options") else WARN
        out.append(Finding(level, "Content-Security-Policy", "frame-ancestors missing; X-Frame-Options alone is legacy"))
    if "require-trusted-types-for" not in csp:
        out.append(Finding(INFO, "Content-Security-Policy", "Trusted Types not enforced (require-trusted-types-for 'script')"))
    return out


def check_transport_and_misc(headers: dict[str, list[str]]) -> list[Finding]:
    out: list[Finding] = []
    hsts = headers.get("strict-transport-security")
    if not hsts:
        out.append(Finding(FAIL, "Strict-Transport-Security", "missing (ignore only for plain-HTTP development hosts)"))
    else:
        value = hsts[0].lower()
        match = re.search(r"max-age\s*=\s*\"?(\d+)", value)
        if not match or int(match.group(1)) < ONE_YEAR:
            out.append(Finding(WARN, "Strict-Transport-Security", "max-age below one year"))
        if "includesubdomains" not in value:
            out.append(Finding(INFO, "Strict-Transport-Security", "includeSubDomains not set"))

    if [v.lower() for v in headers.get("x-content-type-options", [])] != ["nosniff"]:
        out.append(Finding(FAIL, "X-Content-Type-Options", "must be exactly 'nosniff'"))

    for value in headers.get("x-xss-protection", []):
        if value.strip() != "0":
            out.append(Finding(WARN, "X-XSS-Protection", f"'{value}' is deprecated; send 0 or omit, rely on CSP"))

    referrer = [v.lower() for v in headers.get("referrer-policy", [])]
    if not referrer:
        out.append(Finding(WARN, "Referrer-Policy", "missing; use no-referrer or strict-origin-when-cross-origin"))
    elif any(v in ("unsafe-url", "no-referrer-when-downgrade") for v in referrer):
        out.append(Finding(WARN, "Referrer-Policy", f"'{referrer[0]}' leaks full URLs cross-origin"))

    if not headers.get("cross-origin-opener-policy"):
        out.append(Finding(INFO, "Cross-Origin-Opener-Policy", "missing; same-origin isolates the browsing context"))

    for name in ("x-powered-by", "server", "x-aspnet-version"):
        for value in headers.get(name, []):
            if name == "x-powered-by" or re.search(r"\d", value):
                out.append(Finding(INFO, name.title(), f"discloses '{value}'"))

    acao = headers.get("access-control-allow-origin", [])
    creds = [v.lower() for v in headers.get("access-control-allow-credentials", [])]
    if "*" in acao and "true" in creds:
        out.append(Finding(FAIL, "Access-Control-Allow-Origin", "wildcard with credentials (browsers reject it; config is wrong)"))
    if "null" in [v.lower() for v in acao]:
        out.append(Finding(WARN, "Access-Control-Allow-Origin", "'null' origin is allowed; sandboxed iframes can send it"))
    return out


def check_cookies(headers: dict[str, list[str]]) -> list[Finding]:
    out: list[Finding] = []
    for cookie in headers.get("set-cookie", []):
        name = cookie.split("=", 1)[0].strip()
        attrs = {a.strip().split("=", 1)[0].lower(): a.strip() for a in cookie.split(";")[1:]}
        samesite = attrs.get("samesite", "").split("=", 1)[-1].lower() if "samesite" in attrs else None
        if "secure" not in attrs:
            out.append(Finding(FAIL, "Set-Cookie", f"{name}: missing Secure"))
        if "httponly" not in attrs:
            out.append(Finding(WARN, "Set-Cookie", f"{name}: missing HttpOnly (required for session cookies)"))
        if samesite is None:
            out.append(Finding(WARN, "Set-Cookie", f"{name}: SameSite not set; be explicit (Lax or Strict)"))
        elif samesite == "none" and "secure" not in attrs:
            out.append(Finding(FAIL, "Set-Cookie", f"{name}: SameSite=None requires Secure"))
        if not name.startswith("__Host-") and "domain" not in attrs and "secure" in attrs:
            out.append(Finding(INFO, "Set-Cookie", f"{name}: consider the __Host- prefix to lock it to this host"))
    return out


def run(raw: str) -> tuple[list[Finding], str | None]:
    headers, status = parse_headers(raw)
    findings = check_csp(headers) + check_transport_and_misc(headers) + check_cookies(headers)
    order = {FAIL: 0, WARN: 1, INFO: 2}
    return sorted(findings, key=lambda f: order[f.level]), status


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Lint a saved HTTP response header block (e.g. `curl -sI URL > h.txt`). Offline.",
        epilog="Exit codes: 0 clean, 1 FAIL found (or WARN with --strict), 2 usage/input error.",
    )
    parser.add_argument("file", help="file containing raw response headers, or - for stdin")
    parser.add_argument("--json", action="store_true", help="emit findings as JSON")
    parser.add_argument("--strict", action="store_true", help="treat WARN as failure")
    parser.add_argument("--quiet", action="store_true", help="hide INFO findings in text output")
    args = parser.parse_args(argv)

    try:
        raw = sys.stdin.read() if args.file == "-" else open(args.file, encoding="utf-8", errors="replace").read()
        findings, status = run(raw)
    except (OSError, ValueError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2

    if args.json:
        print(json.dumps({"status": status, "findings": [asdict(f) for f in findings]}, indent=2))
    else:
        if status:
            print(f"# {status}")
        for f in findings:
            if args.quiet and f.level == INFO:
                continue
            print(f"{f.level:<4}  {f.header}: {f.message}")
        counts = {lvl: sum(f.level == lvl for f in findings) for lvl in (FAIL, WARN, INFO)}
        print(f"\n{counts[FAIL]} fail, {counts[WARN]} warn, {counts[INFO]} info")

    failing = {FAIL, WARN} if args.strict else {FAIL}
    return 1 if any(f.level in failing for f in findings) else 0


if __name__ == "__main__":
    sys.exit(main())
