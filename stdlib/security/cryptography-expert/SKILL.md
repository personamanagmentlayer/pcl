---
name: cryptography-expert
version: 2.0.0
description: >-
  Selects, configures and reviews cryptography that survives production: an opinionated
  algorithm table, AEAD and nonce discipline, KDFs and password hashing, signatures, TLS 1.3
  with hybrid post-quantum key exchange, certificate lifecycle automation and a post-quantum
  migration programme with a CBOM. Use when the user mentions encryption, AES-GCM, ChaCha20,
  XChaCha20, GCM-SIV, nonce or IV, HKDF, Argon2id, bcrypt, PBKDF2, Ed25519, ECDSA, RSA, TLS,
  cipher suites, OpenSSL, mTLS, X.509, PKI, ACME, Let's Encrypt, ARI, OCSP, CRL, pinning,
  SC-081, 47-day certificates, PQC, ML-KEM, ML-DSA, SLH-DSA, X25519MLKEM768, HPKE, CNSA 2.0,
  NIST IR 8547, crypto agility, CBOM, FIPS 140-3, or when the task involves choosing an
  algorithm, reviewing crypto code, hardening a TLS endpoint, fixing an expiring certificate
  or planning quantum readiness. Use it even when only "encrypt this" is said.
category: security
license: Apache-2.0
tags:
  [
    cryptography,
    aead,
    tls,
    pki,
    certificates,
    acme,
    post-quantum,
    ml-kem,
    ml-dsa,
    crypto-agility,
    cbom,
    fips-140-3,
  ]
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(openssl:*, python:*, python3:*, go:*, node:*, step:*, certbot:*, lego:*, curl:*)
  - Grep
  - Glob
metadata:
  author: PCL Standard Library
  complexity: advanced
  updated: 2026-10
---

# Cryptography Expert

Production cryptography rarely fails because an algorithm is broken. It fails because a
nonce is reused, an unauthenticated mode is chosen, a password is hashed with SHA-256, a
certificate expires on a Saturday, or an algorithm is hard-coded so deeply that replacing
it takes three years. In 2026 the work is two programmes running together: **make the
lifecycle automatic** (public TLS certificates heading to 47 days) and **make algorithms
replaceable** (the post-quantum migration now has dates attached).

| Standards baseline (2026-10) | Version / status                                                                                                                                                                                               |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Post-quantum standards       | FIPS 203 ML-KEM, FIPS 204 ML-DSA, FIPS 205 SLH-DSA (final, Aug 2024); FIPS 206 FN-DSA **not yet published**; HQC selected Mar 2025 (draft standard pending); SP 800-227 KEM recommendations (final, Sept 2025) |
| Transition policy            | NIST IR 8547 **initial public draft** (Nov 2024); CNSA 2.0; EU coordinated PQC roadmap (June 2025); ANSSI hybrid position                                                                                      |
| TLS                          | RFC 8446 (TLS 1.3); Mozilla Server Side TLS guidelines 6.0; hybrid `X25519MLKEM768` (IETF draft-ietf-tls-ecdhe-mlkem; default in Chrome, Firefox, Cloudflare, OpenSSL 3.5, Go 1.24+)                           |
| Libraries                    | OpenSSL 3.5 LTS (ML-KEM/ML-DSA/SLH-DSA native); pyca/cryptography ≥ 48 for ML-KEM/ML-DSA/HPKE on OpenSSL builds (examples tested on 50.0); Go 1.24+ `crypto/mlkem`; Node.js ≥ 24.7 linked to OpenSSL 3.5       |
| WebPKI                       | CA/B Forum Ballot SC-081 (200 → 100 → 47 days); RFC 8555 ACME; RFC 9773 ACME Renewal Information (ARI)                                                                                                         |
| Modules                      | FIPS 140-3 (FIPS 140-2 certificates historical since Sept 2026)                                                                                                                                                |
| Inventory                    | CycloneDX 1.7 CBOM (`cryptographic-asset` components)                                                                                                                                                          |

## Core Concepts

### Choose constructions, not primitives

A primitive (AES, SHA-256, X25519) is a building block. A **construction** (AES-GCM,
HPKE, TLS 1.3, libsodium's AEAD) is a reviewed way of combining blocks so the security
properties hold. Almost every self-assembled scheme — "AES-CBC plus an HMAC I added",
"RSA-encrypt the key, then …" — reintroduces a known attack. Reach first for the highest
construction that fits: TLS for transport, HPKE to encrypt to a public key, an AEAD with a
versioned envelope for data at rest, a KMS for key custody (keys
never leave it; the application holds only wrapped data keys).

### What quantum computers change, and what they do not

Shor's algorithm breaks **RSA, finite-field DH, ECDH, ECDSA and EdDSA** outright, so every
public-key primitive in use today needs replacing. Grover's algorithm only halves symmetric
security in theory and parallelises badly in practice: **AES-256, SHA-384/512 and HMAC are
fine**; AES-128 remains acceptable for most data, but use 256 where policy (CNSA 2.0) or
long confidentiality lifetimes demand it. Key exchange is urgent ("harvest now, decrypt
later"); signatures are less urgent but slower to migrate because verifiers live for years.

### Crypto agility is a property of formats, not a slogan

Agility means changing an algorithm by configuration and a background job, not a rewrite.
It needs three things: every ciphertext, signature and token **carries an algorithm or
version identifier**; algorithm choice sits behind **one interface per purpose**; and an
**inventory** (CBOM) tells you where each algorithm lives.

## Algorithm Selection

| Purpose                             | Use today                                                                         | Acceptable (interop, legacy, FIPS)                                                                    | Forbidden                                                                                                     |
| ----------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Symmetric encryption                | AES-256-GCM; XChaCha20-Poly1305 (random nonces at scale)                          | AES-128-GCM, ChaCha20-Poly1305, AES-GCM-SIV, AES-CCM                                                  | ECB; CBC/CTR without a MAC; RC4; 3DES; Blowfish                                                               |
| Hash                                | SHA-256, SHA-384/512, SHA-3; BLAKE2/3 (non-FIPS)                                  | SHA-224                                                                                               | MD5, SHA-1 for anything security-relevant                                                                     |
| MAC                                 | HMAC-SHA-256                                                                      | KMAC, CMAC, Poly1305 inside an AEAD                                                                   | `hash(key ‖ message)`                                                                                         |
| Key derivation (high-entropy input) | HKDF-SHA-256, a distinct `info` per purpose                                       | SP 800-108 KDF in counter mode                                                                        | Reusing one key for two purposes                                                                              |
| Password hashing                    | Argon2id                                                                          | scrypt; bcrypt (72-byte input limit); PBKDF2-HMAC-SHA-256 ≥ 600 000 iterations when FIPS is mandatory | Any fast hash, salted or not; reversible encryption                                                           |
| Signatures                          | Ed25519; ECDSA P-256/P-384 for WebPKI/FIPS                                        | RSA-PSS ≥ 3072; RSA PKCS#1 v1.5 signatures for legacy verifiers                                       | DSA; RSA < 2048; ECDSA with a weak or reused nonce                                                            |
| Key exchange                        | X25519MLKEM768 hybrid (TLS); X25519 elsewhere                                     | ECDHE P-256/P-384; SecP256r1MLKEM768                                                                  | Static RSA key transport; FFDH < 2048; anonymous DH                                                           |
| Encrypt to a public key             | HPKE (RFC 9180), hybrid ML-KEM-768 + X25519 KEM where available                   | RSA-OAEP-SHA-256 ≥ 3072                                                                               | RSA PKCS#1 v1.5 encryption; raw RSA                                                                           |
| Post-quantum                        | ML-KEM-768 (ML-KEM-1024 for CNSA 2.0), ML-DSA-65/87, SLH-DSA, LMS/XMSS (firmware) | —                                                                                                     | Pure PQC replacing classical key exchange against ANSSI advice; pre-standard Kyber/Dilithium round-3 variants |
| Randomness                          | OS CSPRNG: `secrets`, `os.urandom`, `crypto/rand`, `crypto.randomBytes`           | —                                                                                                     | `random`, `Math.random`, time-seeded PRNGs                                                                    |
| Transport                           | TLS 1.3                                                                           | TLS 1.2 with ECDHE + AEAD suites only                                                                 | SSL 3, TLS 1.0/1.1; CBC suites; RSA key exchange                                                              |

The "acceptable" column is a decision you document, not a default. Anything in "use today"
that is quantum-vulnerable (Ed25519, ECDSA, X25519 alone) still belongs in the migration
inventory.

## AEAD and Nonce Management

Authenticated encryption with associated data (AEAD) is the only acceptable shape for
symmetric encryption. The associated data (AAD) is where you bind a ciphertext to its
context so it cannot be replayed into another row, tenant or field.

| AEAD                   | Nonce    | Safe nonce strategy                                         | Limits and failure mode                                                                                                              |
| ---------------------- | -------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| AES-GCM                | 96 bits  | Random per message, or a strict counter owned by one writer | Random nonces: at most 2³² messages per key (SP 800-38D). **Reuse leaks the authentication key** → forgeries, plus XOR of plaintexts |
| ChaCha20-Poly1305      | 96 bits  | As GCM                                                      | Same catastrophic reuse failure                                                                                                      |
| XChaCha20-Poly1305     | 192 bits | Random per message, no coordination                         | No practical per-key message limit; not FIPS-approved                                                                                |
| AES-GCM-SIV (RFC 8452) | 96 bits  | Random                                                      | **Misuse-resistant**: reuse only reveals that two plaintexts were equal                                                              |

```python
# Versioned AES-256-GCM envelope; the header is authenticated as AAD (pyca/cryptography)
import os, struct
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

def seal(key: bytes, key_id: int, plaintext: bytes, aad: bytes) -> bytes:
    header = struct.pack(">BI", 1, key_id)            # format version, key id
    nonce = os.urandom(12)
    return header + nonce + AESGCM(key).encrypt(nonce, plaintext, header + aad)

def open_(keys: dict[int, bytes], blob: bytes, aad: bytes) -> bytes:
    version, key_id = struct.unpack(">BI", blob[:5])
    if version != 1 or key_id not in keys:
        raise ValueError("unsupported envelope")
    try:
        return AESGCM(keys[key_id]).decrypt(blob[5:17], blob[17:], blob[:5] + aad)
    except InvalidTag:
        raise ValueError("decryption failed") from None   # one error, no oracle
```

Three rules that prevent the classic incidents:

- **Never derive the nonce from the plaintext, a timestamp or a per-process counter that
  resets.** Several replicas each counting from zero is nonce reuse.
- **Rotate keys well before the message limit**, and count encryptions per key when you
  encrypt billions of small records. Envelope encryption with a fresh data key per object
  sidesteps the limit.
- **GCM and ChaCha20-Poly1305 are not key-committing**: a ciphertext can be crafted to
  decrypt validly under two keys. Where keys are attacker-influenced (password-derived
  keys, multi-recipient schemes, "try each key" decryption), add a key-commitment value.

## Key Derivation and Password Hashing

**HKDF** turns high-entropy material (a DH output, a master key) into independent subkeys;
the `info` label provides domain separation — one label per purpose, versioned.

**Passwords are low-entropy** and need a deliberately slow, memory-hard function. Argon2id
with the RFC 9106 low-memory profile (t=3, m=64 MiB, p=4) is the default; the OWASP floor is
m=19 MiB, t=2, p=1. Store the PHC string so parameters travel with the hash, and rehash on
login when parameters change.

```python
from argon2 import PasswordHasher                 # argon2-cffi; defaults = RFC 9106 low-memory
from argon2.exceptions import VerifyMismatchError

ph = PasswordHasher()

def verify_and_upgrade(stored: str, password: str) -> tuple[bool, str | None]:
    try:
        ph.verify(stored, password)
    except VerifyMismatchError:
        return False, None
    return True, ph.hash(password) if ph.check_needs_rehash(stored) else None
```

pyca/cryptography ≥ 44 also provides `Argon2id` with `derive_phc_encoded()` and
`verify_phc_encoded()`. Password _policy_ under NIST SP 800-63B-4: minimum 15 characters when
single-factor (8 with MFA), no composition rules, no periodic rotation, blocklist check.

## Signatures

- **Ed25519** is the default for new internal signing: deterministic (no per-signature RNG
  to get wrong), fast, small, and approved in FIPS 186-5.
- **ECDSA P-256/P-384** where the WebPKI, hardware tokens or FIPS profiles require it. The
  per-signature nonce must be perfect: use RFC 6979 deterministic nonces or a library that
  handles it.
- **RSA-PSS ≥ 3072** only when a verifier needs RSA. Never use one key to sign and encrypt.
- **ML-DSA-65/87** for post-quantum signing; **SLH-DSA** or stateful **LMS/XMSS** for
  firmware and roots that must last decades. Stateful hash-based signatures fail
  catastrophically if a state is reused — keep them in an HSM that enforces it.
- Sign **canonical bytes** (a digest of a fixed serialisation, or COSE, JWS with a pinned
  `alg`, DSSE), never a re-serialised object.

## TLS 1.3 Configuration

Mozilla Server Side TLS 6.0 profiles, summarised:

| Profile      | Versions                                                    | Groups (preference order)            | Certificates       | Use for                                     |
| ------------ | ----------------------------------------------------------- | ------------------------------------ | ------------------ | ------------------------------------------- |
| Modern       | TLS 1.3 only                                                | X25519MLKEM768, X25519, P-256, P-384 | ECDSA P-256/P-384  | APIs and services whose clients you control |
| Intermediate | TLS 1.2 + 1.3; TLS 1.2 suites ECDHE + AES-GCM/ChaCha20 only | Same                                 | ECDSA, or RSA 2048 | Public websites (default)                   |
| Old          | Down to TLS 1.0                                             | —                                    | RSA                | Only with a documented, dated exception     |

```nginx
# nginx ≥ 1.25.1 linked against OpenSSL 3.5 — Mozilla intermediate + hybrid PQC
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    ssl_certificate     /etc/ssl/acme/example.com/fullchain.pem;
    ssl_certificate_key /etc/ssl/acme/example.com/privkey.pem;

    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ecdh_curve X25519MLKEM768:X25519:prime256v1:secp384r1;
    ssl_ciphers ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-RSA-CHACHA20-POLY1305;
    ssl_prefer_server_ciphers off;
    ssl_session_timeout 1d;
    ssl_session_cache shared:TLS:10m;
    ssl_session_tickets off;      # ticket keys that never rotate undermine forward secrecy

    add_header Strict-Transport-Security "max-age=63072000" always;
}
```

```bash
# Verify the hybrid group is negotiated (OpenSSL 3.5 client)
openssl s_client -connect example.com:443 -groups X25519MLKEM768 </dev/null 2>/dev/null \
  | grep "Negotiated TLS1.3 group"
# Negotiated TLS1.3 group: X25519MLKEM768
```

OpenSSL 3.5 and Go 1.24+ already prefer `X25519MLKEM768` by default, so often the job is
_not breaking it_. The hybrid key share adds about 1.1 KB, so the ClientHello no longer fits
one packet; old middleboxes and some load balancers mishandle that — test through the real
network path. Keep 0-RTT off unless the endpoint is idempotent. Go, Caddy and Node
configuration, mTLS and private CAs are in [TLS and PKI Operations](references/TLS_PKI.md).

## Certificate Lifecycle Under SC-081

| Issued on or after | Maximum TLS certificate validity | Domain-validation reuse |
| ------------------ | -------------------------------- | ----------------------- |
| 15 Mar 2026        | 200 days                         | 200 days                |
| 15 Mar 2027        | 100 days                         | 100 days                |
| 15 Mar 2029        | 47 days                          | 10 days                 |

The consequence is simple: **any certificate renewed by a human will eventually cause an
outage.** Treat issuance as a pipeline:

1. **ACME everywhere** (RFC 8555): certbot, lego, Caddy, cert-manager or the cloud load
   balancer's managed certificates. A certificate without an owner and an automated
   renewer is a finding.
2. **ARI** (RFC 9773): the CA tells the client when to renew, so mass revocations are
   absorbed without an incident.
3. **Monitor independently** of the renewer: expiry probes, plus Certificate Transparency
   monitoring for certificates you did not request.
4. **Let's Encrypt specifics**: OCSP ended in 2025 (URLs removed May 2025, responders off
   6 Aug 2025; revocation via CRLs, Must-Staple rejected). Six-day `shortlived` certificates
   are GA (Jan 2026) and opt-in. Default lifetime is planned to fall to 64 days in 2027 and
   45 days in 2028. Public TLS client-authentication certificates are being withdrawn — run
   a **private CA for mTLS**.

Audit what you have, offline, with the bundled checker (standard library only):

```bash
python3 scripts/cert_audit.py --warn-days 21 /etc/ssl/acme/*/fullchain.pem
python3 scripts/cert_audit.py --json --private-pki internal-ca/*.crt   # SC-081 as info only
```

It flags MD5/SHA-1 signatures, RSA < 2048, non-WebPKI curves, missing SAN, expiry, leaf
lifetimes above the SC-081 maximum for their issue date, and quantum-vulnerable keys against
NIST IR 8547 (exit code 1 on findings at or above `--fail-on`, 2 on parse errors).

### Pinning: mostly don't

| Situation                                 | Guidance                                                                                                                                                                            |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser-facing site                       | Never pin. HPKP was removed from browsers; rely on CT monitoring and CAA records                                                                                                    |
| Mobile app calling a public endpoint      | Do not pin leaf certificates: with 47-day lifetimes a pinned app bricks itself. If policy insists, pin the **SPKI of two or more CAs** you could move to, with a remote kill switch |
| Your client, your server, your private CA | Trust only that CA in a dedicated trust store — the correct form of pinning                                                                                                         |
| Service mesh / workload identity          | Use the mesh trust bundle (SPIFFE); rotation is automatic                                                                                                                           |

## Post-Quantum Migration Programme

| Driver                                  | What it requires                                                                                                                                                  |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NIST IR 8547 (ipd)                      | 112-bit quantum-vulnerable algorithms (RSA-2048, P-256) deprecated after 2030; all quantum-vulnerable public-key algorithms disallowed after 2035                 |
| CNSA 2.0 (US national security systems) | New systems support PQC by 2027; software/firmware signing exclusively CNSA 2.0 by 2030; complete by 2035. ML-KEM-1024, ML-DSA-87, AES-256, SHA-384/512, LMS/XMSS |
| EU coordinated roadmap (June 2025)      | Inventories and national plans started by end-2026; high-risk use cases migrated by end-2030; medium-risk by end-2035                                             |
| ANSSI (France)                          | Hybrid (classical + PQC) recommended; do not rely on PQC alone for key establishment                                                                              |

The programme, in order: **inventory** (CBOM) → **classify** by confidentiality lifetime and
exposure → **enable hybrid key exchange** where it is configuration (TLS, OpenSSH
`mlkem768x25519-sha256`, VPNs) → **build agility** into your own formats → **migrate
signatures and PKI** as vendors and CAs support ML-DSA → **retire** classical-only paths.
Hybrid first, because a flaw in either component alone does not break it. The full
playbook — CBOM example, prioritisation, vendor questionnaire, KPIs — is in
[PQC Migration](references/PQC_MIGRATION.md).

## FIPS 140-3

FIPS 140-3 validates **modules**, not algorithms: AES-GCM does not make you compliant;
AES-GCM _inside a validated module in its approved mode_ does. FIPS 140-2 certificates moved
to the historical list in September 2026, so procurement must cite 140-3 certificates.
Options include the OpenSSL FIPS provider (the specific validated version, not "any 3.x"),
AWS-LC FIPS, BoringCrypto and Go's native FIPS 140-3 module (`GOFIPS140`, Go 1.24+). Check
the CMVP entry for the exact module version and operational environment. XChaCha20-Poly1305,
BLAKE3 and Argon2 are not FIPS-approved: in FIPS-bound systems use AES-GCM, SHA-2/3 and
PBKDF2, and record the trade-off.

## Best Practices

- **Use the highest-level construction available** — TLS, HPKE, AEAD envelopes, a KMS — so
  the composition was reviewed by someone whose job it is.
- **Version every cryptographic artefact** (ciphertext header, token `alg`/`kid`, signature
  envelope). Without a version, migration means guessing what produced each record.
- **Bind context with AAD** (tenant, table, column, record id). It turns a copy-paste attack
  into a decryption failure.
- **One key, one purpose.** Derive subkeys with HKDF labels rather than reusing a key for
  encryption and MAC, or across tenants.
- **Enable hybrid PQC key exchange now** where it is a configuration flag: it costs about a
  kilobyte per handshake and removes harvest-now-decrypt-later exposure.
- **Automate certificate renewal end to end and monitor it separately**: the 47-day schedule
  makes manual renewal an availability risk, not only a security one.
- **Inventory cryptography as a bill of materials** (CycloneDX CBOM) regenerated in CI, so
  it stays true.
- **Compare secrets in constant time** (`hmac.compare_digest`, `crypto.timingSafeEqual`,
  `subtle.ConstantTimeCompare`): early-exit comparison leaks the prefix.

## Anti-Patterns

- **Unauthenticated encryption** (CBC or CTR without a MAC, hand-made MAC-then-encrypt) —
  padding oracles and bit-flipping are practical, decades-old attacks.
- **Static, counter-reset or timestamp nonces with GCM** — one reuse exposes the
  authentication key and every message under that key becomes forgeable.
- **Fast hashes for passwords**, even salted SHA-256 — GPUs test billions per second.
- **Hard-coded algorithms** with no identifier in the output — migration becomes forensics.
- **Pinning leaf certificates in mobile apps** — a guaranteed outage as lifetimes shrink.
- **Relying on OCSP for revocation** — Let's Encrypt has switched it off and browsers do not
  hard-fail; short lifetimes and CRLs are the mechanism.
- **Pure PQC instead of hybrid** for key establishment today, or home-made "Kyber plus my
  KDF" combiners — use the standardised hybrid TLS groups and HPKE suites.
- **Treating "FIPS" as an algorithm list** rather than a validated-module requirement.
- **Disabling certificate verification** "temporarily" (`verify=False`,
  `InsecureSkipVerify`, `NODE_TLS_REJECT_UNAUTHORIZED=0`) — it is never temporary.

## Reference Documentation

- [Code Examples](references/EXAMPLES.md) — tested pyca/cryptography, Go and Node.js code
  (AEAD, GCM-SIV, XChaCha20, HKDF, Argon2id, Ed25519, ML-KEM, ML-DSA, hybrid HPKE, CSRs) and
  OpenSSL 3.5 commands including ML-KEM/ML-DSA key generation
- [TLS and PKI Operations](references/TLS_PKI.md) — server configurations (nginx, Go, Caddy,
  Node), mTLS and private CAs, ACME/ARI automation, CT monitoring, CAA, revocation
- [PQC Migration](references/PQC_MIGRATION.md) — inventory and CBOM, prioritisation, hybrid
  deployment, agility patterns, regulatory timelines, vendor questions, KPIs
- [scripts/cert_audit.py](scripts/cert_audit.py) — offline X.509 checker for weak parameters,
  SC-081 lifetimes, expiry and PQC posture (standard library only)

## Resources

- [NIST FIPS 203 (ML-KEM)](https://csrc.nist.gov/pubs/fips/203/final), [FIPS 204 (ML-DSA)](https://csrc.nist.gov/pubs/fips/204/final), [FIPS 205 (SLH-DSA)](https://csrc.nist.gov/pubs/fips/205/final)
- [NIST IR 8547 ipd — Transition to PQC Standards](https://csrc.nist.gov/pubs/ir/8547/ipd)
- [NIST SP 800-227 — Recommendations for KEMs](https://csrc.nist.gov/pubs/sp/800/227/final)
- [NIST SP 800-38D — GCM](https://csrc.nist.gov/pubs/sp/800/38/d/final)
- [RFC 9106 Argon2](https://www.rfc-editor.org/rfc/rfc9106.html), [RFC 5869 HKDF](https://www.rfc-editor.org/rfc/rfc5869.html), [RFC 8452 AES-GCM-SIV](https://www.rfc-editor.org/rfc/rfc8452.html), [RFC 9180 HPKE](https://www.rfc-editor.org/rfc/rfc9180.html)
- [RFC 8446 TLS 1.3](https://www.rfc-editor.org/rfc/rfc8446.html), [draft-ietf-tls-ecdhe-mlkem](https://datatracker.ietf.org/doc/draft-ietf-tls-ecdhe-mlkem/)
- [Mozilla SSL Configuration Generator and guidelines](https://ssl-config.mozilla.org/)
- [CA/Browser Forum Baseline Requirements](https://cabforum.org/working-groups/server/baseline-requirements/)
- [RFC 8555 ACME](https://www.rfc-editor.org/rfc/rfc8555.html), [RFC 9773 ACME ARI](https://www.rfc-editor.org/rfc/rfc9773.html)
- [ISRG — Ending OCSP support in 2025](https://www.abetterinternet.org/post/ending-ocsp/)
- [NSA CNSA 2.0 algorithms](https://media.defense.gov/2022/Sep/07/2003071834/-1/-1/0/CSA_CNSA_2.0_ALGORITHMS_.PDF)
- [EU coordinated implementation roadmap for PQC](https://digital-strategy.ec.europa.eu/en/library/coordinated-implementation-roadmap-transition-post-quantum-cryptography)
- [OWASP Cryptographic Storage](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html) and [Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) Cheat Sheets
- [CycloneDX CBOM](https://cyclonedx.org/capabilities/cbom/)
- [NIST CMVP validated modules](https://csrc.nist.gov/projects/cryptographic-module-validation-program/validated-modules)
- [pyca/cryptography](https://cryptography.io/), [Go crypto packages](https://pkg.go.dev/crypto), [OpenSSL 3.5 documentation](https://docs.openssl.org/3.5/)
