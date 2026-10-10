# Cryptography Expert — Code Examples

Reference material for the `cryptography-expert` skill. See [SKILL.md](../SKILL.md).

Every snippet below was executed on 2026-10-08 with Python 3.13, pyca/cryptography 50.0,
argon2-cffi 25.1, PyNaCl 1.6, Go 1.24, Node.js 22 and OpenSSL 3.5.4. Where a feature needs a
newer runtime than the floor of your fleet, the requirement is stated next to it.

## Contents

1. [Python (pyca/cryptography)](#python-pycacryptography) — AES-256-GCM envelope ·
   AES-GCM-SIV · XChaCha20-Poly1305 · HKDF · Argon2id · Ed25519 · ML-KEM and ML-DSA ·
   hybrid HPKE · CSR generation · constant-time comparison
2. [Go](#go) — AES-GCM, ML-KEM, TLS server configuration
3. [Node.js](#nodejs) — AES-GCM, Ed25519, post-quantum notes
4. [OpenSSL 3.5 command reference](#openssl-35-command-reference)
5. [Replacing the classic broken examples](#replacing-the-classic-broken-examples)

---

## Python (pyca/cryptography)

```bash
pip install "cryptography>=48" "argon2-cffi>=23" "pynacl>=1.6"
python -c "from cryptography.hazmat.backends.openssl import backend as b; print(b.openssl_version_text())"
```

The wheels bundle a recent OpenSSL, so ML-KEM, ML-DSA and HPKE work out of the box. If you
build against a system OpenSSL, it must be ≥ 3.5 for the post-quantum primitives (≥ 3.2 for
AES-GCM-SIV and Argon2id).

### AES-256-GCM with a versioned, authenticated envelope

```python
"""AES-256-GCM with a versioned envelope, AAD binding and random 96-bit nonces."""
import os
import struct

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

FORMAT_VERSION = 1
NONCE_LEN = 12  # 96 bits: the only GCM nonce size you should use


def seal(key: bytes, key_id: int, plaintext: bytes, aad: bytes) -> bytes:
    """Return version || key_id || nonce || ciphertext+tag.

    The header is authenticated as part of the AAD, so an attacker cannot
    swap the key id or version without failing the tag check.
    """
    header = struct.pack(">BI", FORMAT_VERSION, key_id)
    nonce = os.urandom(NONCE_LEN)
    ct = AESGCM(key).encrypt(nonce, plaintext, header + aad)
    return header + nonce + ct


def open_(keys: dict[int, bytes], blob: bytes, aad: bytes) -> bytes:
    version, key_id = struct.unpack(">BI", blob[:5])
    if version != FORMAT_VERSION:
        raise ValueError(f"unsupported format version {version}")
    key = keys.get(key_id)
    if key is None:
        raise KeyError(f"unknown or retired key id {key_id}")
    nonce, ct = blob[5:5 + NONCE_LEN], blob[5 + NONCE_LEN:]
    try:
        return AESGCM(key).decrypt(nonce, ct, blob[:5] + aad)
    except InvalidTag:
        # One error for every failure: no oracle about which part was wrong.
        raise ValueError("decryption failed") from None


if __name__ == "__main__":
    keys = {7: AESGCM.generate_key(bit_length=256)}
    aad = b"tenant=acme|table=customers|column=tax_id|row=42"
    blob = seal(keys[7], 7, b"FR-12345678901", aad)
    assert open_(keys, blob, aad) == b"FR-12345678901"
    try:
        open_(keys, blob, aad.replace(b"row=42", b"row=43"))
    except ValueError:
        print("aead ok: AAD mismatch rejected")
```

Why each piece is there:

- The **key id** makes rotation a lookup instead of a guess, and the **format version** lets
  you change algorithm (to AES-GCM-SIV, or a new envelope) without ambiguity.
- The **AAD** carries the record's identity. Copying the ciphertext of row 42 into row 43
  now fails authentication rather than silently decrypting.
- Random 96-bit nonces are safe up to 2³² encryptions per key. Beyond that, rotate keys or
  use envelope encryption with per-object data keys.

### AES-GCM-SIV and XChaCha20-Poly1305

```python
import os
from cryptography.hazmat.primitives.ciphers.aead import AESGCMSIV

# Nonce-misuse resistant: an accidental repeat reveals only equality of plaintexts
key = AESGCMSIV.generate_key(bit_length=256)
nonce = os.urandom(12)
ct = AESGCMSIV(key).encrypt(nonce, b"payload", b"context")
assert AESGCMSIV(key).decrypt(nonce, ct, b"context") == b"payload"

# XChaCha20-Poly1305 (libsodium via PyNaCl): 192-bit random nonces, no coordination needed
from nacl.secret import Aead
from nacl.utils import random as nacl_random

key = nacl_random(Aead.KEY_SIZE)                  # 32 bytes
box = Aead(key)
sealed = box.encrypt(b"payload", aad=b"context")   # random 24-byte nonce is prepended
assert box.decrypt(sealed, aad=b"context") == b"payload"
```

pyca/cryptography does not provide XChaCha20-Poly1305; libsodium (PyNaCl here, equivalent
bindings elsewhere) is the standard source. Neither XChaCha20 nor AES-GCM-SIV is a FIPS 140-3
approved mode — use AES-GCM in FIPS-bound systems.

### HKDF: independent subkeys from one master key

```python
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF


def subkey(master: bytes, purpose: str, length: int = 32, salt: bytes | None = None) -> bytes:
    """Derive an independent key per purpose from high-entropy key material."""
    return HKDF(
        algorithm=hashes.SHA256(),
        length=length,
        salt=salt,                                 # optional; a random public salt is better
        info=f"acme/v1/{purpose}".encode(),        # domain separation: never reuse a label
    ).derive(master)


master = bytes(range(32))                          # demo only: load real keys from a KMS
enc_key = subkey(master, "field-encryption")
mac_key = subkey(master, "blind-index")
assert enc_key != mac_key
```

HKDF is for **high-entropy** input. Feeding it a password produces a fast, brute-forceable
key; passwords go through Argon2id.

### Argon2id password hashing

```python
from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError

# argon2-cffi defaults follow the RFC 9106 low-memory profile: Argon2id, t=3, m=64 MiB, p=4
ph = PasswordHasher()


def hash_password(password: str) -> str:
    return ph.hash(password)                      # PHC string: $argon2id$v=19$m=65536,t=3,p=4$...


def verify_password(stored: str, password: str) -> tuple[bool, str | None]:
    """Return (ok, new_hash_if_parameters_changed)."""
    try:
        ph.verify(stored, password)
    except VerifyMismatchError:
        return False, None
    return True, (ph.hash(password) if ph.check_needs_rehash(stored) else None)
```

The same with pyca/cryptography only (≥ 44, OpenSSL ≥ 3.2 backend):

```python
import os
from cryptography.hazmat.primitives.kdf.argon2 import Argon2id

kdf = Argon2id(salt=os.urandom(16), length=32, iterations=3, lanes=4, memory_cost=64 * 1024)
encoded = kdf.derive_phc_encoded(b"correct horse battery staple")      # PHC string
Argon2id.verify_phc_encoded(b"correct horse battery staple", encoded)  # raises InvalidKey
```

Tune `memory_cost` to the largest value your login servers tolerate at peak concurrency;
memory is what makes GPU and ASIC attacks expensive. Never go below the OWASP floor
(m=19 MiB, t=2, p=1).

### Ed25519 signatures

```python
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey

private_key = Ed25519PrivateKey.generate()
public_pem = private_key.public_key().public_bytes(
    serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo
)

message = b'{"release":"2.0.0","sha256":"9f2c..."}'   # canonical bytes, not a re-serialised dict
signature = private_key.sign(message)                 # deterministic, 64 bytes, no hash parameter

verifier = serialization.load_pem_public_key(public_pem)
assert isinstance(verifier, Ed25519PublicKey)          # pin the key type you expect
try:
    verifier.verify(signature, message)
except InvalidSignature:
    raise SystemExit("signature invalid")
```

### ML-KEM and ML-DSA (FIPS 203 / 204)

Requires pyca/cryptography ≥ 48 on an OpenSSL ≥ 3.5 backend (≥ 47 on AWS-LC or BoringSSL).

```python
from cryptography.hazmat.primitives.asymmetric import mldsa, mlkem

# ML-KEM-768: a key-encapsulation mechanism, not "public-key encryption"
recipient = mlkem.MLKEM768PrivateKey.generate()
shared_secret, ciphertext = recipient.public_key().encapsulate()   # 32-byte secret, 1088-byte ct
assert recipient.decapsulate(ciphertext) == shared_secret

# ML-DSA-65
signer = mldsa.MLDSA65PrivateKey.generate()
sig = signer.sign(b"firmware-image-digest")                        # 3309-byte signature
signer.public_key().verify(sig, b"firmware-image-digest")         # raises InvalidSignature
```

A raw KEM shared secret is key material, not a message key for every purpose: feed it to
HKDF with a context label, or — better — use HPKE, which does that for you.

### Hybrid HPKE (ML-KEM-768 + X25519)

Encrypting to a recipient's public key, post-quantum and classical at once. HPKE (RFC 9180)
is in pyca/cryptography since 47; the hybrid `MLKEM768_X25519` KEM ("X-Wing") needs an
ML-KEM-capable backend.

```python
from cryptography.hazmat.primitives.asymmetric import mlkem, x25519
from cryptography.hazmat.primitives.hpke import AEAD, KDF, KEM, MLKEM768X25519PrivateKey, Suite

suite = Suite(KEM.MLKEM768_X25519, KDF.HKDF_SHA256, AEAD.AES_256_GCM)
recipient_key = MLKEM768X25519PrivateKey(
    mlkem.MLKEM768PrivateKey.generate(), x25519.X25519PrivateKey.generate()
)

blob = suite.encrypt(b"backup-key-material", recipient_key.public_key(), info=b"acme backup v1")
assert suite.decrypt(blob, recipient_key, info=b"acme backup v1") == b"backup-key-material"
```

`info` binds the ciphertext to its application context, much like AAD. Record the suite in
your envelope so a later switch (for example `MLKEM1024_P384` for CNSA 2.0) is a version bump.

### Certificate signing request (P-256)

```python
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

key = ec.generate_private_key(ec.SECP256R1())
csr = (
    x509.CertificateSigningRequestBuilder()
    .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "api.example.com")]))
    .add_extension(
        x509.SubjectAlternativeName([x509.DNSName("api.example.com")]),  # SAN is what clients check
        critical=False,
    )
    .sign(key, hashes.SHA256())
)
csr_pem = csr.public_bytes(serialization.Encoding.PEM)
key_pem = key.private_bytes(
    serialization.Encoding.PEM,
    serialization.PrivateFormat.PKCS8,
    serialization.NoEncryption(),   # acceptable only when the file is protected by the OS or a secret store
)
```

In production, ACME clients generate keys and CSRs for you; hand-built CSRs are for private
CAs and HSM-backed keys.

### Constant-time comparison and randomness

```python
import hmac
import secrets

token = secrets.token_urlsafe(32)                            # 256 bits from the OS CSPRNG
assert hmac.compare_digest(token.encode(), token.encode())   # never ==
```

---

## Go

Go's standard library covers AES-GCM, `crypto/mlkem` (Go 1.24+) and `crypto/tls` with
`X25519MLKEM768` enabled by default (Go 1.24+). Go 1.26 adds `crypto/hpke` and enables
`SecP256r1MLKEM768` and `SecP384r1MLKEM1024` by default.

```go
package main

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/mlkem"
	"crypto/rand"
	"crypto/tls"
	"errors"
	"fmt"
	"log"
	"net/http"
	"time"
)

// Seal encrypts with AES-256-GCM; output is nonce || ciphertext || tag.
func Seal(key, plaintext, aad []byte) ([]byte, error) {
	block, err := aes.NewCipher(key) // 32-byte key selects AES-256
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, gcm.NonceSize()) // 12 bytes
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	return gcm.Seal(nonce, nonce, plaintext, aad), nil
}

func Open(key, blob, aad []byte) ([]byte, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	if len(blob) < gcm.NonceSize()+gcm.Overhead() {
		return nil, errors.New("ciphertext too short")
	}
	nonce, ct := blob[:gcm.NonceSize()], blob[gcm.NonceSize():]
	return gcm.Open(nil, nonce, ct, aad)
}

func kemDemo() error {
	dk, err := mlkem.GenerateKey768() // recipient keeps the decapsulation key
	if err != nil {
		return err
	}
	ek := dk.EncapsulationKey() // publish ek.Bytes()

	sharedSender, ciphertext := ek.Encapsulate()
	sharedRecipient, err := dk.Decapsulate(ciphertext)
	if err != nil {
		return err
	}
	if !bytes.Equal(sharedSender, sharedRecipient) {
		return errors.New("shared secrets differ")
	}
	return nil
}

func server() *http.Server {
	cfg := &tls.Config{
		MinVersion: tls.VersionTLS12, // set VersionTLS13 for the Mozilla "modern" profile
		// Go 1.24+ already prefers X25519MLKEM768; listing it documents intent.
		CurvePreferences: []tls.CurveID{tls.X25519MLKEM768, tls.X25519, tls.CurveP256},
		// TLS 1.2 suites: AEAD + ECDHE only. TLS 1.3 suites are not configurable in Go.
		CipherSuites: []uint16{
			tls.TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256,
			tls.TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256,
			tls.TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384,
			tls.TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384,
			tls.TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256,
			tls.TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256,
		},
	}
	return &http.Server{Addr: ":8443", TLSConfig: cfg, ReadHeaderTimeout: 10 * time.Second}
}

func main() {
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		log.Fatal(err)
	}
	blob, err := Seal(key, []byte("hello"), []byte("ctx"))
	if err != nil {
		log.Fatal(err)
	}
	if pt, err := Open(key, blob, []byte("ctx")); err != nil || string(pt) != "hello" {
		log.Fatal("aead round trip failed")
	}
	if _, err := Open(key, blob, []byte("other")); err == nil {
		log.Fatal("AAD not enforced")
	}
	if err := kemDemo(); err != nil {
		log.Fatal(err)
	}
	_ = server()
	fmt.Println("ok")
}
```

Setting `CurvePreferences` explicitly freezes the list: a later Go release with a better
default will not reach you. Either omit it and track Go releases, or review it at every
upgrade. To opt out of the hybrid group temporarily for a broken middlebox, use the
`tlsmlkem=0` GODEBUG setting rather than editing code, and put a date on the exception.

---

## Node.js

```js
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  generateKeyPairSync,
  sign,
  verify,
} from 'node:crypto';

export function seal(key, plaintext, aad) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce, {
    authTagLength: 16,
  });
  cipher.setAAD(aad);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([nonce, ct, cipher.getAuthTag()]);
}

export function open(key, blob, aad) {
  const nonce = blob.subarray(0, 12);
  const tag = blob.subarray(blob.length - 16);
  const ct = blob.subarray(12, blob.length - 16);
  const decipher = createDecipheriv('aes-256-gcm', key, nonce, {
    authTagLength: 16,
  });
  decipher.setAAD(aad);
  decipher.setAuthTag(tag); // always before final(); final() throws on a bad tag
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

const key = randomBytes(32);
const blob = seal(key, Buffer.from('hello'), Buffer.from('ctx'));
console.assert(open(key, blob, Buffer.from('ctx')).toString() === 'hello');

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const msg = Buffer.from('release 2.0.0');
const sig = sign(null, msg, privateKey); // algorithm must be null for Ed25519
console.assert(verify(null, msg, publicKey, sig));
```

Two Node-specific traps: always pass `authTagLength` (otherwise a truncated tag supplied by
an attacker may be accepted), and never call `decipher.final()` before `setAuthTag()`.

**Post-quantum in Node.js:** Node ≥ 24.7 exposes `ml-kem-*` and `ml-dsa-*` key types
(`generateKeyPair`, `crypto.encapsulate()` / `crypto.decapsulate()`, and `sign(null, …)`
for ML-DSA) **only when linked against OpenSSL ≥ 3.5**. Check `process.versions.openssl`
before relying on them; distribution builds linked to a system OpenSSL 3.0 lack them. On
such a build, the TLS hybrid group is selected with
`tls.createServer({ ecdhCurve: "X25519MLKEM768:X25519:P-256", ... })`.

---

## OpenSSL 3.5 command reference

All commands were run against OpenSSL 3.5.4; `openssl version` must report ≥ 3.5 for the
post-quantum ones.

### Discover what the build supports

```bash
openssl version -a
openssl list -kem-algorithms          # ML-KEM-512/768/1024, X25519MLKEM768, SecP256r1MLKEM768 ...
openssl list -signature-algorithms | grep -Ei 'ml-dsa|slh-dsa'
openssl list -tls-groups              # includes X25519MLKEM768, SecP384r1MLKEM1024
```

### ML-KEM: key generation, encapsulation, decapsulation

```bash
openssl genpkey -algorithm ML-KEM-768 -out mlkem768.key
openssl pkey -in mlkem768.key -pubout -out mlkem768.pub

# Sender: encapsulate to the public key -> ciphertext + shared secret
openssl pkeyutl -encap -pubin -inkey mlkem768.pub -out ct.bin -secret ss_sender.bin
# Recipient: decapsulate -> the same shared secret
openssl pkeyutl -decap -inkey mlkem768.key -in ct.bin -secret ss_recipient.bin
cmp ss_sender.bin ss_recipient.bin && echo "shared secrets match"
```

OpenSSL 3.5 stores ML-KEM and ML-DSA private keys with their **seed** by default
(`openssl pkey -in mlkem768.key -text -noout` shows it), which keeps key files small and
lets the expanded key be regenerated.

### ML-DSA and SLH-DSA: keys, signatures, certificates

```bash
openssl genpkey -algorithm ML-DSA-65 -out mldsa65.key
openssl pkey -in mldsa65.key -pubout -out mldsa65.pub

openssl pkeyutl -sign -inkey mldsa65.key -in msg.txt -out msg.sig
openssl pkeyutl -verify -pubin -inkey mldsa65.pub -in msg.txt -sigfile msg.sig
# Signature Verified Successfully

# Self-signed ML-DSA certificate for lab and interop testing (public CAs do not issue these yet)
openssl req -new -x509 -key mldsa65.key -subj "/CN=pqc-test.internal" \
  -addext "subjectAltName=DNS:pqc-test.internal" -days 30 -out mldsa65.crt
openssl x509 -in mldsa65.crt -noout -text | grep -E 'Signature Algorithm|Public Key Algorithm'

# CSR with ML-DSA-87 (CNSA 2.0 level)
openssl genpkey -algorithm ML-DSA-87 -out mldsa87.key
openssl req -new -key mldsa87.key -subj "/CN=svc.example.internal" -out mldsa87.csr
openssl req -in mldsa87.csr -noout -verify

# Stateless hash-based signatures (large signatures, conservative assumptions)
openssl genpkey -algorithm SLH-DSA-SHA2-128s -out slhdsa.key
```

### Classical keys and CSRs done right

```bash
# P-256 key + CSR with SANs in one step
openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
  -keyout api.key -subj "/CN=api.example.com" \
  -addext "subjectAltName=DNS:api.example.com,DNS:www.example.com" -out api.csr
openssl req -in api.csr -noout -text | grep -A1 "Subject Alternative Name"

openssl genpkey -algorithm ED25519 -out ed25519.key
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out rsa3072.key   # only if RSA is required
```

### Inspect and test endpoints

```bash
# Hybrid key exchange actually negotiated?
openssl s_client -connect example.com:443 -servername example.com -groups X25519MLKEM768 </dev/null \
  | grep -E "Negotiated TLS1.3 group|Protocol|Cipher"

# Which certificate and chain does the server send, and when does it expire?
openssl s_client -connect example.com:443 -servername example.com -showcerts </dev/null
echo | openssl s_client -connect example.com:443 -servername example.com 2>/dev/null \
  | openssl x509 -noout -subject -issuer -enddate -ext subjectAltName

# Legacy protocols must be refused (each handshake must fail)
openssl s_client -connect example.com:443 -tls1_1 </dev/null
openssl s_client -connect example.com:443 -tls1   </dev/null

# Local lab: a hybrid-only TLS 1.3 server to test clients against
openssl s_server -accept 8443 -cert ec.crt -key ec.key -tls1_3 -groups X25519MLKEM768 -www
```

OpenSSL 3.5 also changed the default cipher used by `req`, `cms` and `smime` for key and
message encryption from 3DES-CBC to AES-256-CBC; scripts that depended on the old default
may need updating.

---

## Replacing the classic broken examples

The previous version of this file, like many tutorials, showed patterns that should now be
treated as findings. Replace them as follows.

| Seen in code                                              | Problem                                                | Replace with                                                                     |
| --------------------------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `modes.CBC(iv)` + PKCS7 padding, no MAC                   | Malleable; padding-oracle decryption                   | The `AESGCM` envelope above                                                      |
| `PBKDF2HMAC(..., salt=b"static_salt", iterations=100000)` | Static salt enables precomputation; too few iterations | Argon2id; or PBKDF2-SHA-256 ≥ 600 000 with a random 16-byte salt when FIPS-bound |
| `backend=default_backend()` arguments                     | Unnecessary since cryptography 3.1                     | Omit the `backend` argument                                                      |
| `padding.PKCS1v15()` for RSA encryption                   | Bleichenbacher-style oracles                           | HPKE; RSA-OAEP-SHA-256 only for legacy interop                                   |
| `hashlib.md5()` / `sha1()` for integrity or signatures    | Collision attacks                                      | SHA-256 or BLAKE2                                                                |
| `openssl req ... -days 3650` for a server certificate     | Exceeds every public limit; never rotated              | ACME with automatic renewal; a private CA with short lifetimes                   |
| `ssl._create_unverified_context()`, `verify=False`        | Disables authentication entirely                       | Fix the trust store; use a dedicated CA bundle for private PKI                   |
