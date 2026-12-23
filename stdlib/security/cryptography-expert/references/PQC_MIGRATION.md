# PQC Migration

Reference material for the `cryptography-expert` skill. See [SKILL.md](../SKILL.md).

A post-quantum migration is an **inventory and change-management programme** with some
cryptography in it, not the other way round. The algorithms are standardised; what most
organisations lack is knowing where their cryptography is and being able to change it.

## Contents

1. [Threat model and urgency](#threat-model-and-urgency)
2. [Regulatory and policy timelines](#regulatory-and-policy-timelines)
3. [Phase 0 — Govern](#phase-0--govern)
4. [Phase 1 — Inventory and CBOM](#phase-1--inventory-and-cbom)
5. [Phase 2 — Classify and prioritise](#phase-2--classify-and-prioritise)
6. [Phase 3 — Hybrid key establishment](#phase-3--hybrid-key-establishment)
7. [Phase 4 — Crypto agility in your own code](#phase-4--crypto-agility-in-your-own-code)
8. [Phase 5 — Signatures, PKI and firmware](#phase-5--signatures-pki-and-firmware)
9. [Vendor questionnaire](#vendor-questionnaire)
10. [KPIs](#kpis)
11. [Pitfalls](#pitfalls)

---

## Threat model and urgency

**Harvest now, decrypt later (HNDL).** An adversary records encrypted traffic or steals
encrypted archives today and decrypts them once a cryptographically relevant quantum
computer (CRQC) exists. Anything whose confidentiality must outlive that date is already
exposed if it travels over classical key exchange.

**Mosca's inequality** frames the decision: if _x_ is how long the data must stay
confidential, _y_ how long your migration takes, and _z_ the time until a CRQC, you have a
problem whenever **x + y > z**. Nobody knows _z_; regulators have chosen planning dates
(2030–2035) instead, and _y_ for a large organisation is routinely five years or more.

**Signatures are different.** A forged signature only matters once a CRQC exists, so
signatures are not HNDL-exposed — but long-lived roots of trust (firmware, secure boot,
device identities, root CAs) must be replaced _before_ that date, and their replacement
cycles are measured in hardware generations.

| Asset                                                                 | Quantum impact          | Priority driver                         |
| --------------------------------------------------------------------- | ----------------------- | --------------------------------------- |
| Key exchange protecting long-lived secrets (TLS, VPN, SSH, messaging) | Retroactive decryption  | Highest — HNDL today                    |
| Data at rest under symmetric keys wrapped with RSA/ECDH               | Key unwrap → decryption | High if archives are exfiltrable        |
| Symmetric encryption (AES-256), hashes (SHA-384/512), HMAC            | Minor (Grover)          | Low — keep, prefer 256-bit              |
| Code/firmware signing, secure boot, device certificates               | Future forgery          | High because of long hardware lifetimes |
| Short-lived authentication (sessions, OAuth tokens)                   | Future forgery only     | Low                                     |

## Regulatory and policy timelines

| Source                                                                   | Status (2026-10)                          | Key dates and content                                                                                                                                                    |
| ------------------------------------------------------------------------ | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| NIST FIPS 203 / 204 / 205                                                | Final (Aug 2024)                          | ML-KEM, ML-DSA, SLH-DSA                                                                                                                                                  |
| NIST FIPS 206 (FN-DSA, Falcon)                                           | **Not yet published**                     | Smaller signatures than ML-DSA; do not plan on it before publication                                                                                                     |
| HQC                                                                      | Selected Mar 2025; draft standard pending | Backup KEM based on different mathematics from ML-KEM                                                                                                                    |
| NIST SP 800-227                                                          | Final (Sept 2025)                         | How to use KEMs correctly, including hybrid combiners                                                                                                                    |
| NIST IR 8547                                                             | **Initial public draft** (Nov 2024)       | 112-bit quantum-vulnerable algorithms (RSA-2048, P-256) deprecated after 2030; all quantum-vulnerable public-key algorithms disallowed after 2035                        |
| CNSA 2.0 (NSA, US national security systems)                             | In force                                  | New systems support PQC by 2027; software/firmware signing exclusively CNSA 2.0 by 2030; full transition by 2035. ML-KEM-1024, ML-DSA-87, AES-256, SHA-384/512, LMS/XMSS |
| EU coordinated implementation roadmap (NIS Cooperation Group, June 2025) | Adopted                                   | Member states and organisations start inventories and national strategies by end-2026; high-risk use cases migrated by end-2030; medium-risk by end-2035                 |
| ANSSI (France)                                                           | Position papers                           | Hybrid (classical + post-quantum) recommended for key establishment and signatures; hash-based signatures may be used alone                                              |

Draft documents (IR 8547) can still change: cite them as drafts in policy, and design for
the earliest plausible date rather than arguing about which one applies.

## Phase 0 — Govern

- **Name an accountable owner** (often the CISO's office) and a technical lead per
  platform. Without an owner the inventory never finishes.
- **Write a cryptographic policy** that states approved algorithms, the hybrid requirement,
  key-size floors, deprecation dates and the exception process. Reference the
  [algorithm table](../SKILL.md#algorithm-selection).
- **Make it a procurement criterion now**: every new product and contract asks the
  [vendor questions](#vendor-questionnaire). Products bought in 2026 will still run in 2035.
- **Budget for hardware**: HSMs, smart cards, TPM-based identities and embedded devices
  are the long pole, not software.

## Phase 1 — Inventory and CBOM

Sources, from cheapest to most complete:

| Source                     | Finds                                                    | How                                                                                                                            |
| -------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Certificate inventory      | Key types, sizes, issuers, lifetimes                     | CT logs for public names; ACME/cert-manager state; private CA databases; `scripts/cert_audit.py` over collected PEMs           |
| Network scanning           | TLS/SSH versions, groups, suites actually negotiated     | `openssl s_client -groups …`, `ssh -Q kex`, TLS scanners run against every listener (internal too)                             |
| KMS / HSM / vault listings | Key algorithms and purposes                              | Cloud KMS `list-keys`/`describe-key`, HSM audit exports, Vault/OpenBao transit and PKI mounts                                  |
| SBOM                       | Cryptographic libraries and versions                     | Existing SBOM pipeline; CycloneDX 1.7 carries CBOM data                                                                        |
| Source code                | Direct API use, hard-coded algorithms, homegrown formats | Static analysis rules and CBOM generators that recognise crypto APIs; grep for `RSA`, `ECDSA`, `secp`, `PKCS1`, `getInstance(` |
| Vendors and SaaS           | Cryptography you cannot see                              | Questionnaire, contract clauses                                                                                                |

Record the result as a **CycloneDX 1.7 CBOM**, so it lives beside the SBOM, is
machine-readable, and can be regenerated in CI. A minimal example, validated against the
CycloneDX 1.7 JSON schema:

```json
{
  "bomFormat": "CycloneDX",
  "specVersion": "1.7",
  "serialNumber": "urn:uuid:3e671687-395b-41f5-a30f-a58921a69b79",
  "version": 1,
  "metadata": {
    "timestamp": "2026-10-08T09:00:00Z",
    "component": {
      "type": "application",
      "bom-ref": "app:payments-api",
      "name": "payments-api",
      "version": "4.2.0"
    }
  },
  "components": [
    {
      "type": "cryptographic-asset",
      "bom-ref": "crypto:tls13",
      "name": "TLS 1.3 (public listener)",
      "cryptoProperties": {
        "assetType": "protocol",
        "protocolProperties": {
          "type": "tls",
          "version": "1.3",
          "cipherSuites": [
            {
              "name": "TLS_AES_128_GCM_SHA256",
              "identifiers": ["0x13", "0x01"]
            }
          ],
          "cryptoRefArray": ["crypto:x25519mlkem768", "crypto:ecdsa-p256"]
        }
      }
    },
    {
      "type": "cryptographic-asset",
      "bom-ref": "crypto:x25519mlkem768",
      "name": "X25519MLKEM768",
      "cryptoProperties": {
        "assetType": "algorithm",
        "algorithmProperties": {
          "primitive": "kem",
          "algorithmFamily": "ML-KEM",
          "parameterSetIdentifier": "768",
          "executionEnvironment": "software-plain-ram",
          "implementationPlatform": "x86_64",
          "certificationLevel": ["none"],
          "cryptoFunctions": ["keygen", "encapsulate", "decapsulate"],
          "nistQuantumSecurityLevel": 3
        },
        "oid": "2.16.840.1.101.3.4.4.2"
      }
    },
    {
      "type": "cryptographic-asset",
      "bom-ref": "crypto:ecdsa-p256",
      "name": "ECDSA P-256 with SHA-256",
      "cryptoProperties": {
        "assetType": "algorithm",
        "algorithmProperties": {
          "primitive": "signature",
          "algorithmFamily": "ECDSA",
          "ellipticCurve": "nist/P-256",
          "executionEnvironment": "software-plain-ram",
          "implementationPlatform": "x86_64",
          "certificationLevel": ["none"],
          "cryptoFunctions": ["sign", "verify"],
          "classicalSecurityLevel": 128,
          "nistQuantumSecurityLevel": 0
        },
        "oid": "1.2.840.10045.4.3.2"
      }
    },
    {
      "type": "cryptographic-asset",
      "bom-ref": "crypto:cert-api",
      "name": "api.example.com leaf certificate",
      "cryptoProperties": {
        "assetType": "certificate",
        "certificateProperties": {
          "subjectName": "CN=api.example.com",
          "issuerName": "CN=Example Issuing CA R3",
          "notValidBefore": "2026-09-01T00:00:00Z",
          "notValidAfter": "2027-03-19T00:00:00Z",
          "signatureAlgorithmRef": "crypto:ecdsa-p256",
          "certificateFileExtension": "pem"
        }
      }
    }
  ],
  "dependencies": [
    { "ref": "app:payments-api", "dependsOn": ["crypto:tls13"] },
    {
      "ref": "crypto:tls13",
      "dependsOn": ["crypto:x25519mlkem768", "crypto:ecdsa-p256"]
    }
  ]
}
```

Notes on the schema: `algorithmFamily` and `ellipticCurve` take values from CycloneDX's
`cryptography-defs` registry (for example `ML-KEM`, `ML-DSA`, `SLH-DSA`, `nist/P-256`,
`other/Curve25519`); the older free-text `curve` field is deprecated in 1.7.
`nistQuantumSecurityLevel: 0` is the conventional marker for quantum-vulnerable algorithms
and makes "everything at level 0" a one-line query.

## Phase 2 — Classify and prioritise

Score each inventory entry on five questions; the sum orders the backlog.

| Question                 | High score when …                                                                                |
| ------------------------ | ------------------------------------------------------------------------------------------------ |
| Confidentiality lifetime | Data must stay secret beyond 2030 (health, identity, state, trade secrets, long-term keys)       |
| Exposure                 | Traffic crosses networks you do not control, or ciphertext is stored where it can be exfiltrated |
| Replacement lead time    | Hardware, firmware, embedded or third-party dependent                                            |
| Control of both ends     | Low score when you control client and server — those are quick wins, do them first anyway        |
| Regulatory driver        | CNSA 2.0 scope, EU high-risk use case, sector regulator guidance                                 |

Map the result onto the EU roadmap's language: **high-risk** (long confidentiality, critical
infrastructure, roots of trust) by end-2030, **medium-risk** by end-2035.

## Phase 3 — Hybrid key establishment

Hybrid key exchange combines a classical and a post-quantum algorithm so that an attacker
must break both. It is the recommended transition mode (ANSSI, BSI) and is mostly a
configuration change.

| Channel                                      | What to enable                                                                                                                               | Notes                                                                                                                                                                    |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| TLS 1.3                                      | `X25519MLKEM768` (default in OpenSSL 3.5, Go 1.24+, Chrome, Firefox); `SecP256r1MLKEM768` / `SecP384r1MLKEM1024` where P-curves are mandated | Test load balancers, WAFs and TLS-inspecting proxies: the larger ClientHello breaks some; terminating devices must support it too or they become the classical weak link |
| SSH                                          | `mlkem768x25519-sha256` (OpenSSH default since 10.0)                                                                                         | Check jump hosts, network appliances and SFTP vendors                                                                                                                    |
| IPsec / IKEv2                                | Additional key exchanges per RFC 9370 with ML-KEM                                                                                            | Vendor-dependent; put it in the questionnaire                                                                                                                            |
| Application-level encryption to a public key | HPKE with a hybrid KEM (`MLKEM768-X25519`), see [EXAMPLES.md](EXAMPLES.md#hybrid-hpke-ml-kem-768--x25519)                                    | Version the envelope so the suite can change                                                                                                                             |
| Internal service mesh                        | Mesh-managed mTLS with hybrid groups, when the proxy's TLS library supports them                                                             | Envoy, Linkerd and Istio inherit from BoringSSL/rustls/Go — check the release notes of the version you run                                                               |

Verification belongs in CI or monitoring, not in a one-off test:

```bash
openssl s_client -connect "$HOST:443" -servername "$HOST" -groups X25519MLKEM768 </dev/null 2>/dev/null \
  | grep -q "Negotiated TLS1.3 group: X25519MLKEM768" || echo "$HOST: no hybrid PQC"
ssh -Q kex | grep -q mlkem768x25519-sha256 || echo "local ssh client lacks ML-KEM hybrid"
```

## Phase 4 — Crypto agility in your own code

The parts of the system you wrote are the ones no vendor upgrade will fix.

1. **Algorithm identifiers in every artefact** — ciphertext headers, signed envelopes, token
   headers, database columns. A record that does not say how it was protected cannot be
   migrated safely.
2. **One interface per purpose** (`seal/open`, `sign/verify`, `wrap/unwrap`), with the
   algorithm chosen by configuration and looked up from a registry. Callers never name an
   algorithm.
3. **Dual-read, single-write**: new data uses the new algorithm; old data stays readable
   until a background job re-encrypts or re-signs it; the old path is removed when the
   count reaches zero (the same mechanics as key rotation: version every ciphertext with its
   key or algorithm ID).
4. **Size budgets**: post-quantum objects are larger. Check column widths, header limits,
   MTU-sensitive protocols, QR codes, smart-card storage and token sizes.

| Object                                     | Bytes       |
| ------------------------------------------ | ----------- |
| X25519 public key / Ed25519 signature      | 32 / 64     |
| RSA-2048 signature                         | 256         |
| ML-KEM-768 encapsulation key / ciphertext  | 1184 / 1088 |
| ML-KEM-1024 encapsulation key / ciphertext | 1568 / 1568 |
| ML-DSA-44 public key / signature           | 1312 / 2420 |
| ML-DSA-65 public key / signature           | 1952 / 3309 |
| ML-DSA-87 public key / signature           | 2592 / 4627 |
| SLH-DSA-SHA2-128s signature                | 7856        |

A JWT signed with ML-DSA-65 is roughly 4.5 KB once base64url-encoded — larger than many
proxies' default header limits. Find these limits in testing, not in production.

## Phase 5 — Signatures, PKI and firmware

- **Firmware and secure boot**: stateful hash-based signatures (LMS/XMSS, NIST SP 800-208)
  are approved and CNSA 2.0-preferred for this; they need HSM-enforced state. Hardware
  bought now must be able to verify them, or ML-DSA, in its boot ROM or updatable stage.
- **Code and artefact signing**: plan dual signatures (classical + ML-DSA) during
  transition; verifiers accept either until all clients understand ML-DSA, then require it.
- **Private PKI**: the first place ML-DSA certificates are realistic, because you control
  issuers and relying parties. Pilot an ML-DSA issuing CA for a closed mTLS population.
  Composite (ML-DSA + ECDSA in one certificate) and related-certificate approaches are IETF
  LAMPS drafts as of 2026-10 — prototype, do not standardise on a draft.
- **WebPKI**: public CAs do not issue ML-DSA TLS certificates as of 2026-10; browser root
  programmes will set the pace. Your job is to be ready (automation, inventory, size
  budgets), not early.
- **Long-term archives**: re-timestamp or re-sign archived signatures with a
  quantum-resistant scheme before classical ones become forgeable.

## Vendor questionnaire

Send it with every renewal and every RFP; keep the answers in the inventory.

1. Which cryptographic libraries and versions does the product use, and do you publish a
   CBOM (CycloneDX) or SBOM listing them?
2. Is hybrid post-quantum key exchange (X25519MLKEM768 or equivalent) supported today for
   every external and internal TLS, SSH and VPN interface? If not, on what date?
3. Can algorithms be changed by configuration without a product upgrade?
4. What is the roadmap for ML-DSA (and LMS/XMSS for firmware) signatures, and how will
   existing devices verify them?
5. Which cryptographic modules hold FIPS 140-3 certificates, with certificate numbers?
6. How do you handle the increased key, ciphertext and signature sizes in your protocols
   and storage?
7. Which end-of-support dates fall after 2030, and what is the migration path for them?

## KPIs

| KPI                                                            | Target trajectory                                           |
| -------------------------------------------------------------- | ----------------------------------------------------------- |
| Inventory coverage (systems with a CBOM or equivalent record)  | 100 % of high-risk by end-2026                              |
| External TLS endpoints negotiating hybrid PQC                  | Rising each quarter; 100 % of endpoints you control by 2027 |
| Internal TLS/SSH/VPN with hybrid PQC                           | Tracked separately — internal traffic is often forgotten    |
| Ciphertext formats carrying an algorithm identifier            | 100 % of new formats; legacy count falling                  |
| Products in the estate with a documented PQC roadmap           | 100 % of critical vendors                                   |
| Long-lived signing roots with a PQC replacement plan           | 100 % before hardware refresh decisions                     |
| RSA-2048 / P-256 keys still issued for new purposes after 2030 | 0                                                           |

## Pitfalls

- **Treating PQC as a 2030 problem** — HNDL makes key exchange a present problem, and
  hardware bought today must still be secure in 2035.
- **Pure-PQC deployment** for key establishment before the algorithms have more field
  experience; regulators in France and Germany ask for hybrid.
- **Home-made combiners** ("concatenate the secrets and hash them") — use the standardised
  TLS groups, the HPKE hybrid KEMs and SP 800-227 guidance.
- **Pinning to round-3 Kyber/Dilithium** implementations — they are not FIPS 203/204 and do
  not interoperate.
- **Forgetting the terminators**: a TLS-inspecting proxy, CDN or load balancer that only
  speaks classical key exchange silently downgrades the whole path.
- **An inventory that is a spreadsheet**: it is stale the week it is finished. Generate it
  from code, scans and platform APIs, and keep it in CI.
- **Upgrading AES-128 to AES-256 and calling it done** — symmetric crypto was never the
  problem.
