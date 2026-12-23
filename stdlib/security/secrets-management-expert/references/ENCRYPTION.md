# Secrets Management — Encryption and Key Management

Reference material for the `secrets-management-expert` skill. See [SKILL.md](../SKILL.md).

This file covers the _key-management_ side: who holds keys, how they are wrapped, rotated
and retired — plus the minimum algorithm, nonce, key-derivation and post-quantum rules
needed to act on it. Primary sources: NIST SP 800-38D (GCM), RFC 5869 (HKDF), RFC 9106
(Argon2), RFC 9180 (HPKE), FIPS 203/204/205 and NIST IR 8547.

## Contents

1. [Choosing primitives](#choosing-primitives)
   - [Nonces, key derivation and transport](#nonces-key-derivation-and-transport)
2. [Envelope encryption](#envelope-encryption)
3. [Key rotation](#key-rotation)
4. [Field-level encryption](#field-level-encryption)
5. [Post-quantum: what changes for key management](#post-quantum-what-changes-for-key-management)
6. [Common mistakes](#common-mistakes)

## Choosing Primitives

Use a vetted library. Do not compose primitives yourself.

| Need                    | Use                                                         | Never                                                       |
| ----------------------- | ----------------------------------------------------------- | ----------------------------------------------------------- |
| Encrypt data            | AES-256-GCM or XChaCha20-Poly1305                           | AES-CBC without a MAC, ECB, any mode without authentication |
| Encrypt to a public key | HPKE (RFC 9180), hybrid ML-KEM-768 + X25519 where available | RSA PKCS#1 v1.5 encryption, raw RSA                         |
| Hash a password         | Argon2id, then scrypt or bcrypt                             | MD5, SHA-family, unsalted anything                          |
| Hash data               | SHA-256, SHA-384, BLAKE3                                    | MD5, SHA-1                                                  |
| Message authentication  | HMAC-SHA256                                                 | Home-made "hash the secret with the message"                |
| Sign                    | Ed25519, ECDSA P-256; ML-DSA for post-quantum               | RSA with PKCS#1 v1.5 for new work                           |
| Key exchange            | X25519MLKEM768 hybrid in TLS; X25519, ECDH P-256            | Static keys with no forward secrecy                         |
| Randomness              | `secrets`, `crypto.randomBytes`, `/dev/urandom`             | `random`, `Math.random`, timestamps                         |

Authenticated encryption (AEAD) is not optional. Encryption without integrity
lets an attacker modify ciphertext undetected, and padding-oracle attacks against
unauthenticated CBC are practical.

### Nonces, Key Derivation and Transport

| AEAD                   | Nonce    | Safe strategy                                               | Limit / failure mode                                                                         |
| ---------------------- | -------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| AES-GCM                | 96 bits  | Random per message, or a strict counter owned by one writer | Random nonces: at most 2³² messages per key (SP 800-38D); reuse leaks the authentication key |
| ChaCha20-Poly1305      | 96 bits  | As GCM                                                      | Same catastrophic reuse failure                                                              |
| XChaCha20-Poly1305     | 192 bits | Random, no coordination                                     | No practical per-key limit; not FIPS-approved                                                |
| AES-GCM-SIV (RFC 8452) | 96 bits  | Random                                                      | Misuse-resistant: reuse only reveals that two plaintexts were equal                          |

- **Nonces** never come from the plaintext, a timestamp or a per-process counter that
  resets — several replicas each counting from zero is nonce reuse.
- **HKDF-SHA-256** (RFC 5869) derives subkeys from high-entropy material, with one versioned
  `info` label per purpose (e.g. `b"blind-index/v1"`); never use one key for two purposes.
- **Passwords** need a slow, memory-hard function: Argon2id with the RFC 9106 low-memory
  profile (t=3, m=64 MiB, p=4); OWASP floor m=19 MiB, t=2, p=1; PBKDF2-HMAC-SHA-256 with
  ≥ 600 000 iterations only where FIPS is mandatory. Store the PHC string.
- **Transport** to the KMS or vault: TLS 1.3 (TLS 1.2 only with ECDHE and AEAD suites),
  with hybrid `X25519MLKEM768` where the stack supports it (OpenSSL 3.5, Go 1.24+).

## Envelope Encryption

```python
import os

import boto3
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

kms = boto3.client("kms")
KEY_ID = "arn:aws:kms:eu-west-1:123456789012:key/abcd-1234"


def encrypt(plaintext: bytes, context: dict[str, str]) -> dict:
    """Encrypt with a fresh data key; store the wrapped key alongside."""
    response = kms.generate_data_key(
        KeyId=KEY_ID, KeySpec="AES_256", EncryptionContext=context
    )
    nonce = os.urandom(12)                       # 96 bits, never reused with a key
    aad = repr(sorted(context.items())).encode() # bind the local AEAD to the same context
    ciphertext = AESGCM(response["Plaintext"]).encrypt(nonce, plaintext, aad)
    del response["Plaintext"]                    # drop the reference to key material promptly

    return {
        "v": 1,                                  # version your envelope format
        "alg": "AES-256-GCM",                    # and name the algorithm: agility starts here
        "wrapped_key": response["CiphertextBlob"],
        "nonce": nonce,
        "ciphertext": ciphertext,
        "context": context,
    }


def decrypt(envelope: dict) -> bytes:
    if envelope["v"] != 1 or envelope["alg"] != "AES-256-GCM":
        raise ValueError(f"unsupported envelope {envelope['v']}/{envelope['alg']}")
    data_key = kms.decrypt(
        CiphertextBlob=envelope["wrapped_key"],
        EncryptionContext=envelope["context"],   # must match, or decryption fails
    )["Plaintext"]
    aad = repr(sorted(envelope["context"].items())).encode()
    return AESGCM(data_key).decrypt(envelope["nonce"], envelope["ciphertext"], aad)
```

Three details carry the security:

- **A fresh data key per object**, or at least per batch. Reusing one data key
  across everything makes it a single point of compromise — and with random GCM nonces,
  caps you at 2³² encryptions before nonce collisions become a real risk.
- **A unique nonce per encryption.** GCM nonce reuse with the same key is
  catastrophic — it leaks the authentication key, not just the plaintext.
- **Encryption context.** KMS binds it to the wrapped key, so a record encrypted
  for tenant A cannot be decrypted while claiming tenant B. Use it to encode the
  tenant, the table and the purpose — and pass the same context as AAD to the local
  AEAD so the data ciphertext is bound to it too.

Version the envelope from day one, and record the algorithm. Changing algorithms later
without a version field means you cannot tell which scheme produced a given record.

## Key Rotation

Rotation means new material is used for new operations, while old material stays
available for decryption until re-encryption completes.

```python
import os
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

KEYS = {
    2: current_key,        # used for all new encryption (loaded from the KMS/vault)
    1: previous_key,       # decrypt only
}
CURRENT = 2

def encrypt_v(plaintext: bytes) -> dict:
    nonce = os.urandom(12)
    return {"k": CURRENT, "n": nonce,
            "c": AESGCM(KEYS[CURRENT]).encrypt(nonce, plaintext, None)}

def decrypt_v(blob: dict) -> bytes:
    key = KEYS.get(blob["k"])
    if key is None:
        raise KeyError(f"key version {blob['k']} is retired; data unrecoverable")
    return AESGCM(key).decrypt(blob["n"], blob["c"], None)
```

Retiring a key version before every record is re-encrypted destroys that data.
Track the count of records at each version, and only retire when it reaches zero.

```sql
SELECT key_version, count(*) FROM encrypted_records GROUP BY 1 ORDER BY 1;
```

KMS automatic rotation rotates the _master_ key transparently — old versions
remain available, so nothing breaks. That is different from rotating a
credential, which requires the coordinated dance above. The same dual-read,
single-write mechanics are what an algorithm migration (for example to a post-quantum
envelope) will need; build them once, for rotation, and reuse them.

### Rotating a database credential without downtime

1. Create the new credential alongside the old; both work.
2. Deploy the configuration referencing the new one.
3. Verify no connections authenticate with the old one — check the server's
   authentication log, not your assumptions.
4. Revoke the old credential.
5. Confirm the service is still healthy.

Steps 3 and 4 are where teams shortcut and cause an outage. A background worker
or a cron job holding the old credential is invisible until it runs.

## Field-Level Encryption

Encrypt sensitive columns individually so a database dump is not a breach.

```python
class EncryptedField:
    """Transparent encryption for a model attribute (uses encrypt/decrypt above)."""

    def __init__(self, context_key: str) -> None:
        self.context_key = context_key

    def __set_name__(self, owner, name):
        self.private = f"_{name}_encrypted"

    def __get__(self, obj, objtype=None):
        if obj is None:
            return self
        blob = getattr(obj, self.private, None)
        return decrypt(blob).decode() if blob else None

    def __set__(self, obj, value: str | None):
        context = {"tenant": str(getattr(obj, self.context_key)), "field": self.private}
        setattr(obj, self.private,
                encrypt(value.encode(), context) if value is not None else None)


class Customer:
    tenant_id: int
    tax_id = EncryptedField(context_key="tenant_id")
```

The trade-off you accept: an encrypted column cannot be indexed, searched with
`LIKE`, or sorted. For equality lookup, store a **blind index** — an HMAC of the
normalised value with a separate key:

```python
import hashlib
import hmac

def blind_index(value: str) -> bytes:
    # INDEX_KEY is a separate key from the encryption key (derive both with HKDF labels)
    return hmac.new(INDEX_KEY, value.strip().lower().encode(), hashlib.sha256).digest()[:16]
```

Truncating the HMAC deliberately creates collisions, which limits how much a
compromised index reveals about the underlying distribution. Filter on the index,
then decrypt the small candidate set and compare exactly. Low-cardinality fields
(a country, a boolean) leak through any blind index — do not index them.

## Post-Quantum: What Changes for Key Management

A "harvest now, decrypt later" adversary records encrypted traffic and steals
encrypted archives today, to decrypt once cryptographically relevant quantum
computers exist. For key management the consequences are specific:

| Area                                                                             | Quantum impact               | Action                                                                                          |
| -------------------------------------------------------------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------- |
| Symmetric data keys (AES-256-GCM)                                                | Negligible                   | Keep; prefer 256-bit keys over 128                                                              |
| KMS master keys (symmetric, inside the KMS)                                      | Negligible                   | Nothing to change in the key itself                                                             |
| Transport to the KMS / vault (TLS)                                               | Key exchange exposed to HNDL | Ensure clients and endpoints negotiate hybrid `X25519MLKEM768`; check SDK and proxy TLS stacks  |
| Keys wrapped with RSA-OAEP or ECDH (HSM import, BYOK, cross-cloud key transport) | Unwrappable by a future CRQC | Inventory them; move to hybrid KEM wrapping (HPKE with ML-KEM) as vendors support it            |
| Signing keys in KMS/HSM (code signing, JWT, document signing)                    | Future forgery               | Plan ML-DSA keys; AWS KMS has offered ML-DSA signing keys since June 2025 — check your provider |
| Vault/OpenBao PKI and transit                                                    | Depends on key types         | Track ML-DSA/ML-KEM support in the release you run before planning dates                        |

Standards and dates to plan against:

| Standard / policy                                  | Status (2026-10)                                                                                                           |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| FIPS 203 ML-KEM, FIPS 204 ML-DSA, FIPS 205 SLH-DSA | Final (Aug 2024)                                                                                                           |
| FIPS 206 FN-DSA                                    | Not yet published                                                                                                          |
| NIST IR 8547                                       | Initial public draft: RSA-2048/P-256 deprecated after 2030, quantum-vulnerable public-key algorithms disallowed after 2035 |
| CNSA 2.0                                           | ML-KEM-1024, ML-DSA-87, AES-256, SHA-384/512; full transition by 2035                                                      |
| EU coordinated roadmap (June 2025)                 | Inventories started by end-2026; high-risk migrated by end-2030; medium-risk by end-2035                                   |
| ANSSI                                              | Hybrid (classical + PQC) recommended                                                                                       |

Practical sequence for the key-management estate:

1. **Inventory** every key: type, size, purpose, location (KMS, HSM, vault, file), who can
   use it, and what it protects. Export it into the organisation's CBOM.
2. **Prioritise by confidentiality lifetime.** Archives and backups whose secrecy must
   outlast a decade come first; a session token expiring in an hour does not matter.
3. **Enable hybrid key exchange** on every path to the KMS, vault and HSM where the
   platform offers it — there is no downside to enabling it early.
4. **Make envelopes agile**: version and algorithm fields (above), dual-read single-write
   re-encryption jobs, and size budgets for larger wrapped keys and signatures.
5. **Plan signatures and HSM refreshes** — hardware and firmware cycles are the long pole.

Verify hybrid key exchange continuously (CI or monitoring), not once (OpenSSL 3.5 client):

```bash
openssl s_client -connect "$HOST:443" -servername "$HOST" -groups X25519MLKEM768 </dev/null 2>/dev/null \
  | grep -q "Negotiated TLS1.3 group: X25519MLKEM768" || echo "$HOST: no hybrid PQC"
```

TLS-inspecting proxies and load balancers in the path must support the hybrid group too,
or they become the classical weak link.

Do not deploy post-quantum algorithms alone, or home-made combiners, for key
establishment. Hybrid modes from your TLS library, HPKE suites and KMS providers are the
supported path.

## Common Mistakes

- **Nonce reuse in GCM.** Generate randomly per encryption, or use a strict
  counter; never a fixed value, never a hash of the plaintext.
- **Encrypting without authenticating.** Always AEAD.
- **Comparing secrets with `==`.** Use `hmac.compare_digest` — timing attacks on
  token comparison are practical.
- **Hardcoded IVs or salts.** Random per operation, stored alongside.
- **Reversible encryption for passwords.** Passwords are hashed, never encrypted.
- **Home-made key derivation.** Use HKDF, or Argon2id when deriving from a
  password.
- **No key versioning**, which makes rotation impossible without downtime.
- **No algorithm identifier** in stored ciphertext, which makes the post-quantum
  migration a forensic exercise.
- **Retiring a key before re-encryption completes** — permanent data loss.
