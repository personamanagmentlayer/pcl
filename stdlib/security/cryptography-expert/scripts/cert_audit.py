#!/usr/bin/env python3
"""Offline X.509 certificate audit: weak parameters, lifetime policy, expiry, PQC posture.

Parses PEM or DER certificates with a minimal DER reader (standard library only,
no network, no OpenSSL dependency) and reports findings:

  * signature algorithm (MD5 / SHA-1 / DSA flagged; ML-DSA / SLH-DSA recognised)
  * public key type and size (RSA < 2048 flagged; quantum-vulnerable keys noted
    against NIST IR 8547 ipd: 112-bit deprecated after 2030, all disallowed after 2035)
  * elliptic curves outside the WebPKI set (P-256, P-384, P-521)
  * leaf validity versus CA/Browser Forum Ballot SC-081 maxima, chosen by notBefore:
      before 2026-03-15: 398 days; from 2026-03-15: 200; from 2027-03-15: 100;
      from 2029-03-15: 47 (validity counted inclusively, as the Baseline Requirements do)
  * expired, not yet valid, or expiring within --warn-days
  * leaf without subjectAltName (clients ignore the Common Name)

Exit codes: 0 = nothing at or above --fail-on, 1 = findings at or above --fail-on,
2 = usage or parse error.

Examples:
  python3 cert_audit.py fullchain.pem
  python3 cert_audit.py --json --warn-days 21 certs/*.pem
  python3 cert_audit.py --private-pki --fail-on error internal-ca/*.crt
"""
from __future__ import annotations

import argparse
import base64
import datetime as dt
import json
import re
import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path

UTC = dt.timezone.utc

# --------------------------------------------------------------------------- OIDs
SIG_ALGS = {
    "1.2.840.113549.1.1.4": "md5WithRSAEncryption",
    "1.2.840.113549.1.1.5": "sha1WithRSAEncryption",
    "1.2.840.113549.1.1.11": "sha256WithRSAEncryption",
    "1.2.840.113549.1.1.12": "sha384WithRSAEncryption",
    "1.2.840.113549.1.1.13": "sha512WithRSAEncryption",
    "1.2.840.113549.1.1.10": "RSASSA-PSS",
    "1.2.840.10040.4.3": "dsa-with-sha1",
    "1.2.840.10045.4.1": "ecdsa-with-SHA1",
    "1.2.840.10045.4.3.2": "ecdsa-with-SHA256",
    "1.2.840.10045.4.3.3": "ecdsa-with-SHA384",
    "1.2.840.10045.4.3.4": "ecdsa-with-SHA512",
    "1.3.101.112": "Ed25519",
    "1.3.101.113": "Ed448",
    "2.16.840.1.101.3.4.3.17": "ML-DSA-44",
    "2.16.840.1.101.3.4.3.18": "ML-DSA-65",
    "2.16.840.1.101.3.4.3.19": "ML-DSA-87",
}
_SLH = ["SHA2-128s", "SHA2-128f", "SHA2-192s", "SHA2-192f", "SHA2-256s", "SHA2-256f",
        "SHAKE-128s", "SHAKE-128f", "SHAKE-192s", "SHAKE-192f", "SHAKE-256s", "SHAKE-256f"]
for _i, _n in enumerate(_SLH):
    SIG_ALGS[f"2.16.840.1.101.3.4.3.{20 + _i}"] = f"SLH-DSA-{_n}"

KEY_ALGS = {
    "1.2.840.113549.1.1.1": "RSA",
    "1.2.840.113549.1.1.10": "RSA-PSS",
    "1.2.840.10045.2.1": "EC",
    "1.2.840.10040.4.1": "DSA",
    "1.3.101.110": "X25519",
    "1.3.101.111": "X448",
    "1.3.101.112": "Ed25519",
    "1.3.101.113": "Ed448",
    "2.16.840.1.101.3.4.4.1": "ML-KEM-512",
    "2.16.840.1.101.3.4.4.2": "ML-KEM-768",
    "2.16.840.1.101.3.4.4.3": "ML-KEM-1024",
}
for _oid, _name in SIG_ALGS.items():
    if _name.startswith(("ML-DSA", "SLH-DSA")):
        KEY_ALGS[_oid] = _name

CURVES = {
    "1.2.840.10045.3.1.7": "P-256",
    "1.3.132.0.34": "P-384",
    "1.3.132.0.35": "P-521",
    "1.2.840.10045.3.1.1": "P-192",
    "1.3.132.0.33": "P-224",
    "1.3.132.0.10": "secp256k1",
    "1.3.36.3.3.2.8.1.1.7": "brainpoolP256r1",
    "1.3.36.3.3.2.8.1.1.11": "brainpoolP384r1",
    "1.3.36.3.3.2.8.1.1.13": "brainpoolP512r1",
}
WEBPKI_CURVES = {"P-256", "P-384", "P-521"}
OID_CN = "2.5.4.3"
OID_SAN = "2.5.29.17"
OID_BASIC_CONSTRAINTS = "2.5.29.19"

# SC-081 schedule: (effective date, maximum validity in days); before the first entry: 398.
SC081 = [
    (dt.datetime(2026, 3, 15, tzinfo=UTC), 200),
    (dt.datetime(2027, 3, 15, tzinfo=UTC), 100),
    (dt.datetime(2029, 3, 15, tzinfo=UTC), 47),
]
SEVERITY_RANK = {"info": 0, "warn": 1, "error": 2}


# --------------------------------------------------------------------------- DER
class DERError(ValueError):
    pass


@dataclass
class TLV:
    tag: int
    value: bytes
    raw: bytes

    @property
    def constructed(self) -> bool:
        return bool(self.tag & 0x20)


def read_tlv(data: bytes, pos: int = 0) -> tuple[TLV, int]:
    if pos + 2 > len(data):
        raise DERError("truncated TLV header")
    start = pos
    tag = data[pos]
    if tag & 0x1F == 0x1F:
        raise DERError("high-tag-number form not supported")
    pos += 1
    length = data[pos]
    pos += 1
    if length & 0x80:
        n = length & 0x7F
        if n == 0 or n > 4 or pos + n > len(data):
            raise DERError("unsupported or truncated length")
        length = int.from_bytes(data[pos:pos + n], "big")
        pos += n
    end = pos + length
    if end > len(data):
        raise DERError("value exceeds buffer")
    return TLV(tag, data[pos:end], data[start:end]), end


def children(tlv: TLV) -> list[TLV]:
    out, pos = [], 0
    while pos < len(tlv.value):
        child, pos = read_tlv(tlv.value, pos)
        out.append(child)
    return out


def decode_oid(value: bytes) -> str:
    if not value:
        raise DERError("empty OID")
    first = value[0]
    arcs = [min(first // 40, 2), first - 40 * min(first // 40, 2)]
    n = 0
    for b in value[1:]:
        n = (n << 7) | (b & 0x7F)
        if not b & 0x80:
            arcs.append(n)
            n = 0
    return ".".join(map(str, arcs))


def decode_time(tlv: TLV) -> dt.datetime:
    text = tlv.value.decode("ascii")
    if tlv.tag == 0x17:  # UTCTime YYMMDDHHMMSSZ
        year = int(text[:2])
        year += 1900 if year >= 50 else 2000
        rest = text[2:]
    elif tlv.tag == 0x18:  # GeneralizedTime YYYYMMDDHHMMSSZ
        year, rest = int(text[:4]), text[4:]
    else:
        raise DERError(f"unexpected time tag 0x{tlv.tag:02x}")
    m = re.fullmatch(r"(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)Z", rest)
    if not m:
        raise DERError(f"unsupported time format {text!r}")
    mo, d, h, mi, s = map(int, m.groups())
    return dt.datetime(year, mo, d, h, mi, s, tzinfo=UTC)


def name_cn(name: TLV) -> str | None:
    for rdn in children(name):
        for atv in children(rdn):
            parts = children(atv)
            if len(parts) == 2 and decode_oid(parts[0].value) == OID_CN:
                return parts[1].value.decode("utf-8", "replace")
    return None


# --------------------------------------------------------------------------- model
@dataclass
class Finding:
    severity: str
    code: str
    message: str


@dataclass
class CertReport:
    source: str
    index: int
    subject_cn: str | None
    issuer_cn: str | None
    sans: list[str]
    not_before: str
    not_after: str
    validity_days: float
    validity_seconds: int
    is_ca: bool
    signature_algorithm: str
    key_algorithm: str
    key_detail: str
    findings: list[Finding] = field(default_factory=list)


def parse_certificate(der: bytes, source: str, index: int) -> CertReport:
    cert, _ = read_tlv(der)
    tbs, sig_alg, _sig = children(cert)[:3]
    fields = children(tbs)
    i = 1 if fields[0].tag == 0xA0 else 0  # optional explicit version
    _serial, _sig_inner, issuer, validity, subject, spki = fields[i:i + 6]
    extensions = next((f for f in fields[i + 6:] if f.tag == 0xA3), None)

    sig_oid = decode_oid(children(sig_alg)[0].value)
    nb, na = (decode_time(t) for t in children(validity))

    alg_id, pub_bits = children(spki)
    alg_parts = children(alg_id)
    key_oid = decode_oid(alg_parts[0].value)
    key_alg = KEY_ALGS.get(key_oid, key_oid)
    key_detail = ""
    if key_alg in ("RSA", "RSA-PSS"):
        rsa_seq, _ = read_tlv(pub_bits.value[1:])  # skip unused-bits byte
        modulus = children(rsa_seq)[0].value.lstrip(b"\x00")
        key_detail = f"{len(modulus) * 8 - (8 - modulus[0].bit_length())} bits"
    elif key_alg == "EC" and len(alg_parts) > 1 and alg_parts[1].tag == 0x06:
        curve_oid = decode_oid(alg_parts[1].value)
        key_detail = CURVES.get(curve_oid, curve_oid)

    sans: list[str] = []
    is_ca = False
    if extensions is not None:
        for ext in children(children(extensions)[0]):
            parts = children(ext)
            oid = decode_oid(parts[0].value)
            octets = parts[-1].value
            inner, _ = read_tlv(octets)
            if oid == OID_SAN:
                for gn in children(inner):
                    if gn.tag == 0x82:
                        sans.append("DNS:" + gn.value.decode("ascii", "replace"))
                    elif gn.tag == 0x87:
                        sans.append("IP:" + (".".join(map(str, gn.value)) if len(gn.value) == 4
                                             else gn.value.hex(":")))
                    elif gn.tag == 0x86:
                        sans.append("URI:" + gn.value.decode("ascii", "replace"))
            elif oid == OID_BASIC_CONSTRAINTS:
                bc = children(inner)
                is_ca = bool(bc and bc[0].tag == 0x01 and bc[0].value != b"\x00")

    validity_seconds = int((na - nb).total_seconds()) + 1  # inclusive, per RFC 5280 / BRs
    return CertReport(
        source=source, index=index, subject_cn=name_cn(subject), issuer_cn=name_cn(issuer),
        sans=sans, not_before=nb.isoformat(), not_after=na.isoformat(),
        validity_days=round(validity_seconds / 86400, 3), validity_seconds=validity_seconds,
        is_ca=is_ca,
        signature_algorithm=SIG_ALGS.get(sig_oid, sig_oid), key_algorithm=key_alg,
        key_detail=key_detail,
    )


# --------------------------------------------------------------------------- policy
def sc081_limit(not_before: dt.datetime) -> int:
    limit = 398
    for effective, days in SC081:
        if not_before >= effective:
            limit = days
    return limit


def audit(r: CertReport, now: dt.datetime, warn_days: int, private_pki: bool) -> None:
    add = r.findings.append
    nb, na = dt.datetime.fromisoformat(r.not_before), dt.datetime.fromisoformat(r.not_after)

    if now > na:
        add(Finding("error", "EXPIRED", f"expired {na:%Y-%m-%d}"))
    elif now < nb:
        add(Finding("error", "NOT_YET_VALID", f"not valid before {nb:%Y-%m-%d}"))
    elif (na - now).days < warn_days:
        add(Finding("warn", "EXPIRING", f"expires in {(na - now).days} days ({na:%Y-%m-%d})"))

    sig = r.signature_algorithm
    if "md5" in sig.lower() or "sha1" in sig.lower():
        add(Finding("error", "WEAK_SIGNATURE_HASH", f"{sig}: collision-broken hash"))
    elif sig.startswith("dsa"):
        add(Finding("error", "DSA_SIGNATURE", f"{sig}: DSA is withdrawn for signing (FIPS 186-5)"))
    elif sig[:1].isdigit():
        add(Finding("warn", "UNKNOWN_SIGNATURE", f"unrecognised signature algorithm OID {sig}"))

    if r.key_algorithm in ("RSA", "RSA-PSS"):
        bits = int(r.key_detail.split()[0])
        if bits < 2048:
            add(Finding("error", "RSA_TOO_SMALL", f"RSA {bits}: below 2048-bit minimum"))
        elif bits < 3072:
            add(Finding("info", "QUANTUM_VULNERABLE_112",
                        f"RSA {bits} (112-bit): deprecated after 2030, disallowed after 2035 "
                        "(NIST IR 8547 ipd)"))
        else:
            add(Finding("info", "QUANTUM_VULNERABLE",
                        f"RSA {bits}: quantum-vulnerable, disallowed after 2035 (NIST IR 8547 ipd)"))
    elif r.key_algorithm == "EC":
        if r.key_detail not in WEBPKI_CURVES:
            add(Finding("warn", "NON_WEBPKI_CURVE",
                        f"curve {r.key_detail}: not accepted by public CAs or most clients"))
        add(Finding("info", "QUANTUM_VULNERABLE",
                    f"ECDSA {r.key_detail}: quantum-vulnerable, plan migration (NIST IR 8547 ipd)"))
    elif r.key_algorithm in ("Ed25519", "Ed448"):
        add(Finding("info", "QUANTUM_VULNERABLE",
                    f"{r.key_algorithm}: quantum-vulnerable; not yet accepted in the WebPKI"))
    elif r.key_algorithm.startswith(("ML-DSA", "SLH-DSA")):
        add(Finding("info", "PQC_KEY", f"{r.key_algorithm}: post-quantum (FIPS 204/205); "
                                       "not yet accepted by public WebPKI CAs"))
    elif r.key_algorithm == "DSA":
        add(Finding("error", "DSA_KEY", "DSA keys are withdrawn for new signatures"))

    if not r.is_ca:
        if not r.sans:
            add(Finding("error", "NO_SAN", "no subjectAltName: TLS clients ignore the Common Name"))
        limit = sc081_limit(nb)
        if r.validity_seconds > limit * 86400:
            sev = "info" if private_pki else "error"
            add(Finding(sev, "LIFETIME_EXCEEDS_SC081",
                        f"validity {r.validity_seconds / 86400:.6f} days (inclusive) > {limit} allowed for public TLS "
                        f"certificates issued from {nb:%Y-%m-%d} (CA/B SC-081)"))
        nxt = next(((e, d) for e, d in SC081 if e > now), None)
        if nxt and r.validity_seconds > nxt[1] * 86400 and not private_pki:
            add(Finding("info", "AUTOMATION_HORIZON",
                        f"from {nxt[0]:%Y-%m-%d} the maximum drops to {nxt[1]} days: "
                        "renewal must be automated (ACME + ARI)"))


# --------------------------------------------------------------------------- I/O
PEM_RE = re.compile(rb"-----BEGIN CERTIFICATE-----(.+?)-----END CERTIFICATE-----", re.S)


def load(path: Path) -> list[bytes]:
    data = path.read_bytes()
    blocks = PEM_RE.findall(data)
    if blocks:
        return [base64.b64decode(b"".join(b.split())) for b in blocks]
    if data[:1] == b"\x30":
        return [data]
    raise DERError("no PEM certificate block and not DER")


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(
        description="Offline X.509 audit: weak algorithms, key sizes, SC-081 lifetimes, "
                    "expiry and post-quantum posture. Standard library only, no network.",
        epilog="Exit codes: 0 clean, 1 findings at or above --fail-on, 2 usage/parse error.")
    p.add_argument("files", nargs="+", type=Path, help="PEM (single or bundle) or DER files")
    p.add_argument("--warn-days", type=int, default=30, help="expiry warning window (default 30)")
    p.add_argument("--fail-on", choices=["warn", "error"], default="warn",
                   help="lowest severity that makes the exit code 1 (default warn)")
    p.add_argument("--private-pki", action="store_true",
                   help="do not treat SC-081 lifetime limits as errors (internal CA)")
    p.add_argument("--now", help="evaluate at this ISO date instead of the current time")
    p.add_argument("--json", action="store_true", help="emit JSON instead of text")
    args = p.parse_args(argv)

    try:
        now = (dt.datetime.fromisoformat(args.now).replace(tzinfo=UTC) if args.now
               else dt.datetime.now(UTC))
    except ValueError:
        p.error(f"invalid --now value {args.now!r}")

    reports: list[CertReport] = []
    for path in args.files:
        try:
            for idx, der in enumerate(load(path)):
                rep = parse_certificate(der, str(path), idx)
                audit(rep, now, args.warn_days, args.private_pki)
                reports.append(rep)
        except (OSError, DERError, ValueError, IndexError) as exc:
            print(f"error: {path}: cannot parse certificate ({exc})", file=sys.stderr)
            return 2

    threshold = SEVERITY_RANK[args.fail_on]
    worst = max((SEVERITY_RANK[f.severity] for r in reports for f in r.findings), default=0)

    if args.json:
        print(json.dumps([asdict(r) for r in reports], indent=2))
    else:
        for r in reports:
            kind = "CA" if r.is_ca else "leaf"
            print(f"{r.source}[{r.index}] {kind} CN={r.subject_cn} issuer={r.issuer_cn}")
            print(f"  key={r.key_algorithm} {r.key_detail}  sig={r.signature_algorithm}  "
                  f"valid {r.not_before[:10]} -> {r.not_after[:10]} ({r.validity_days:.0f} d)")
            if r.sans:
                print(f"  san={', '.join(r.sans[:6])}{' ...' if len(r.sans) > 6 else ''}")
            for f in r.findings:
                print(f"  [{f.severity.upper():5}] {f.code}: {f.message}")
    return 1 if worst >= threshold and worst > 0 else 0


if __name__ == "__main__":
    sys.exit(main())
