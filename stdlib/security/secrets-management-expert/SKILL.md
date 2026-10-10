---
name: secrets-management-expert
version: 1.1.0
description: >-
  Stores, distributes, rotates and revokes credentials without ever placing them in source:
  workload identity, vaults, cloud secret managers, KMS envelope encryption, dynamic
  credentials, non-human identity governance and leak response. Use when the user mentions
  secrets, API keys, tokens, credentials, service accounts, HashiCorp Vault, OpenBao, KMS,
  AWS Secrets Manager, Azure Key Vault, GCP Secret Manager, External Secrets Operator, Sealed
  Secrets, SOPS, age, key rotation, .env files, gitleaks, trufflehog, push protection, a leaked
  or committed secret, OIDC federation in CI, npm or PyPI tokens, non-human identities (NHI),
  OWASP NHI Top 10, or credentials for AI agents and MCP servers, or when the task involves
  getting a password out of code, encrypting data at rest, or responding to an exposure.
category: security
license: Apache-2.0
tags:
  [
    secrets,
    vault,
    openbao,
    kms,
    credentials,
    rotation,
    workload-identity,
    non-human-identity,
    leak-response,
    key-management,
  ]
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(vault:*, bao:*, aws:*, az:*, gcloud:*, kubectl:*, sops:*, age:*, gitleaks:*, trufflehog:*, git:*, openssl:*)
  - Grep
  - Glob
metadata:
  author: PCL Standard Library
  complexity: advanced
  updated: 2026-10
---

# Secrets Management Expert

A secret in source control is compromised the moment it is pushed, and it stays
compromised after deletion because history is forever. Everything below follows from
that — and from its corollary: the best secret is one that never existed, because the
platform proved the workload's identity instead.

| Standards baseline (2026-10) | Version / status                                                                                                                                                                                                              |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Guidance                     | OWASP Secrets Management Cheat Sheet; OWASP Non-Human Identities Top 10 (2025); NIST SP 800-57 Part 1 Rev. 5                                                                                                                  |
| Kubernetes sync              | External Secrets Operator API `external-secrets.io/v1` (`v1beta1` deprecated — migrate manifests)                                                                                                                             |
| Detection                    | gitleaks 8.30.x (`gitleaks git` / `gitleaks dir`); GitHub push protection (on by default for users pushing to public repositories; repository-level requires enabling, and GitHub Secret Protection for private repositories) |
| Vaults                       | HashiCorp Vault (Business Source Licence since 2023); OpenBao 2.x (MPL-2.0 fork, OpenSSF sandbox project under LF Projects)                                                                                                   |
| Package registries           | npm: classic tokens revoked (Dec 2025 → early 2026), granular tokens short-lived, trusted publishing (OIDC) GA                                                                                                                |
| Agents                       | MCP specification 2026-07-28 (token passthrough forbidden; DCR deprecated in favour of Client ID Metadata Documents); OWASP Top 10 for Agentic Applications 2026 (ASI03 Identity & Privilege Abuse)                           |
| Cryptography                 | FIPS 203/204/205 final (Aug 2024); hybrid X25519MLKEM768 in TLS; NIST IR 8547 (ipd); algorithm and nonce rules in [ENCRYPTION.md](references/ENCRYPTION.md)                                                                   |

## Core Concepts

### The Hierarchy

Ranked by how much damage a compromise causes:

1. **No secret at all** — workload identity. The platform proves who the workload
   is; no credential exists to steal. The target state wherever it is available.
2. **Dynamic, short-lived credentials** — minted per session, expiring in
   minutes. Theft has a short window.
3. **Static secret in a manager**, rotated on a schedule, accessed by
   authenticated identity, audited.
4. **Static secret in an environment variable**, injected at deploy.
5. **Secret in a config file** on disk.
6. **Secret in source control.** Compromised.

Move each secret up this list rather than aiming for perfection everywhere.

### Non-Human Identities Outnumber Humans

Service accounts, API keys, CI tokens, OAuth apps, bots and now AI agents are
**non-human identities (NHI)**. They routinely outnumber employees by an order of
magnitude, nobody joins or leaves to trigger their lifecycle, and their credentials are
the ones found in breach post-mortems. Manage them as identities — owner, purpose, scope,
expiry — not merely as strings to hide.

### Envelope Encryption

Encrypt data with a data key; encrypt the data key with a key that never leaves
the KMS. Store the wrapped data key beside the ciphertext.

```
plaintext --[AES-256-GCM, data key]--> ciphertext
data key  --[KMS master key]---------> wrapped data key   (stored together)
```

This is what lets you rotate the master key without re-encrypting terabytes, and
what keeps the master key material inside a boundary you can audit.

### Rotation Only Works If It Is Routine

A rotation procedure exercised once a year fails when you need it during an
incident. Rotate on a schedule so the mechanism is known to work — that, not the
interval, is the point.

## Getting Secrets Out of Code

```python
import os

# Wrong: a default makes a misconfiguration silently insecure
API_KEY = os.environ.get("API_KEY", "dev-key-123")

# Right: fail closed, at startup, with a clear message
def required(name: str) -> str:
    try:
        return os.environ[name]
    except KeyError:
        raise RuntimeError(f"{name} is required and not set") from None

API_KEY = required("API_KEY")
```

Validate every required secret at startup, not at first use. A service that boots
successfully and fails at 3 a.m. on the first payment is worse than one that
refuses to start.

Never log them, never put them in error messages, and never pass them as command
line arguments — the process table is world-readable.

```python
class Secret:
    """Wrapper that resists accidental disclosure."""
    __slots__ = ("_value",)

    def __init__(self, value: str) -> None:
        self._value = value

    def reveal(self) -> str:
        return self._value

    def __repr__(self) -> str:
        return "Secret(***)"

    __str__ = __repr__
```

This stops the common leak: an exception rendering a config object, or a
structured logger serialising a settings dataclass.

## Secret Managers

### HashiCorp Vault and OpenBao

```bash
# Authenticate as a workload identity, not with a static token
vault write auth/kubernetes/login role=payments \
  jwt="$(cat /var/run/secrets/kubernetes.io/serviceaccount/token)"

# Dynamic database credentials: created on request, expire automatically
vault read database/creds/payments-readonly
# username: v-kubernet-payments-x7Kq  password: A1a-...  lease_duration: 1h
```

Dynamic secrets are the reason to run Vault. The application receives a database
user that did not exist a second earlier and will not exist in an hour. A leaked
credential expires on its own, and every issuance is attributable.

```hcl
path "database/creds/payments-readonly" {
  capabilities = ["read"]
}
# No wildcards. A policy granting "secret/*" is not a policy.
```

**Vault or OpenBao?** HashiCorp moved Vault to the Business Source Licence in 2023.
OpenBao is the community fork (MPL-2.0, an OpenSSF sandbox project) with a `bao` CLI and
largely compatible core APIs — auth methods, KV, transit, PKI, database secrets. The two
have diverged since: Enterprise-only Vault features, plugin availability and newer APIs
differ. Choose on licence constraints, support model and the engines you need, then test
plugins and Terraform providers against the exact version; assume no drop-in
compatibility in either direction.

### Cloud managers

```bash
aws secretsmanager get-secret-value --secret-id prod/payments/stripe --query SecretString
az keyvault secret show --vault-name prod-kv --name stripe-api-key --query value
gcloud secrets versions access latest --secret=stripe-api-key
```

Cheaper to operate than Vault and well integrated with the platform's identity
system. Use rotation Lambdas or the managed rotation feature; a secret manager
holding a five-year-old static key provides storage, not management.

Cache retrieved secrets in memory with a short TTL. Calling the manager on every
request adds latency and cost, and makes the manager a hard dependency of every
transaction.

## Workload Identity

The best secret is the one that does not exist.

```yaml
# Kubernetes service account bound to a cloud role - no key material anywhere
apiVersion: v1
kind: ServiceAccount
metadata:
  name: payments
  annotations:
    eks.amazonaws.com/role-arn: arn:aws:iam::123456789012:role/payments-service
```

```yaml
# GitHub Actions to AWS via OIDC - no long-lived access keys in CI
permissions:
  id-token: write
  contents: read
steps:
  # Pin to the full commit SHA of the v6 release in real workflows (tags are mutable)
  - uses: aws-actions/configure-aws-credentials@v6
    with:
      role-to-assume: arn:aws:iam::123456789012:role/github-deploy
      aws-region: eu-west-1
```

Restrict the cloud role's trust policy to the exact repository and environment (a `sub`
condition such as `repo:acme/payments:environment:production`; GitHub repositories created
after 15 July 2026 use an immutable `sub` format that includes owner and repository IDs, so
copy the claim from a real token rather than from an old example). An OIDC trust that
accepts any repository in the organisation is a long-lived key with extra steps.

Long-lived cloud access keys in CI are among the most frequently leaked credentials in
existence; OIDC federation removes them entirely. The same applies to package publishing:
npm and PyPI **trusted publishing** replace registry tokens with short-lived OIDC
credentials bound to a workflow, and npm has revoked classic tokens — anything still using
one is broken or about to be.

## Non-Human Identity Governance

The OWASP NHI Top 10 (2025) doubles as a control checklist:

| Risk                                          | Control that addresses it                                                                                        |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| NHI1 Improper Offboarding                     | Every NHI has a named human owner and an expiry; deprovision with the system it served                           |
| NHI2 Secret Leakage                           | Pre-commit and push-protection scanning; no secrets in images, logs or tickets                                   |
| NHI3 Vulnerable Third-Party NHI               | Inventory OAuth apps, GitHub Apps and SaaS integrations; review scopes; revoke unused grants                     |
| NHI4 Insecure Authentication                  | Prefer OIDC federation, mTLS or signed assertions over shared static keys                                        |
| NHI5 Overprivileged NHI                       | Least privilege per workload; compare permissions used with permissions granted                                  |
| NHI6 Insecure Cloud Deployment Configurations | CI/CD OIDC trust scoped to repository and environment; no static cloud keys in pipelines                         |
| NHI7 Long-Lived Secrets                       | Maximum lifetimes enforced by the issuer; dynamic credentials where possible                                     |
| NHI8 Environment Isolation                    | Separate identities and secrets per environment; production unreachable with dev credentials                     |
| NHI9 NHI Reuse                                | One identity per workload; no shared "integration" account                                                       |
| NHI10 Human Use of NHI                        | Humans use their own identity with just-in-time elevation; alert when a service credential is used interactively |

Keep the inventory machine-generated (cloud IAM, Vault/OpenBao, Git hosting, SaaS admin
APIs), not a spreadsheet, and alert on drift: a new long-lived key, an NHI without an
owner, a credential unused for 90 days.

## Credentials for AI Agents

An AI agent is an NHI that can be talked into misusing whatever it holds (prompt
injection; OWASP Agentic ASI03 Identity & Privilege Abuse). Design so that a hijacked
agent has little to misuse:

- **No secrets in prompts, system prompts, context windows, memory or tool descriptions.**
  Anything the model can read, an attacker who controls its input can make it repeat.
- **Broker credentials outside the model.** The tool runtime or a gateway attaches
  credentials to outbound calls; the model sees a tool name, never a token.
- **Act on behalf of the user, not as a super-user.** Obtain short-lived, audience-bound
  tokens through OAuth token exchange (RFC 8693) carrying both the user and the agent (the
  `act` claim); the resource server validates `aud`, `exp` and the `act` chain on every hop.
- **MCP servers**: under the MCP specification (2026-07-28, as in 2025-11-25) a server must not pass the client's
  token through to upstream APIs; it obtains its own token for the upstream audience.
- **Scope per tool and per task**, expire within the task's lifetime, and log every use
  with agent, user and tool. Treat tool output as untrusted and gate irreversible actions
  behind human approval (OWASP Top 10 for Agentic Applications 2026, ASI02/ASI03).

## Kubernetes

A Kubernetes `Secret` is base64-encoded, not encrypted. Anyone with read access
to the namespace, and anyone with etcd access, has the plaintext.

Options, in increasing strength:

- **Enable encryption at rest** for etcd (a KMS v2 provider) — the minimum.
- **External Secrets Operator** — syncs from a real manager into the cluster.
- **Sealed Secrets** — encrypted manifests safe to commit; only the controller
  can decrypt.
- **CSI Secrets Store** — mounts secrets from the manager directly, never
  creating a Kubernetes `Secret` object.

```yaml
apiVersion: external-secrets.io/v1
kind: ExternalSecret
metadata:
  name: stripe
spec:
  refreshInterval: 1h
  secretStoreRef: { name: aws-secrets-manager, kind: SecretStore }
  target: { name: stripe-credentials }
  data:
    - secretKey: api_key
      remoteRef: { key: prod/payments/stripe, property: api_key }
```

`SecretStore` and `ClusterSecretStore` use the same `external-secrets.io/v1` API. Give the
store a workload identity (IRSA, Workload Identity Federation) rather than a static cloud
key kept in yet another `Secret`.

## Secrets in Git

`sops` encrypts values while leaving keys and structure readable, so a diff is
meaningful and a merge is possible.

```yaml
# .sops.yaml
creation_rules:
  - path_regex: secrets/prod/.*\.yaml$
    kms: arn:aws:kms:eu-west-1:123456789012:key/abcd-1234
  - path_regex: secrets/dev/.*\.yaml$
    age: age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p
```

```bash
sops --encrypt --in-place secrets/prod/payments.yaml
sops --decrypt secrets/prod/payments.yaml | kubectl apply -f -
```

Access control becomes KMS policy: revoking someone's KMS access stops them decrypting any
commit from then on — which plain file encryption cannot do. It does not undo what they
already decrypted, so rotate the secrets themselves when someone with access leaves under
adverse circumstances.

## Detection

Scan before the commit, at push, and across history.

```yaml
# .pre-commit-config.yaml
repos:
  - repo: https://github.com/gitleaks/gitleaks
    rev: v8.30.1
    hooks: [{ id: gitleaks }]
```

```bash
gitleaks git --redact --verbose .                 # full git history of the repository
gitleaks dir --redact path/to/build-output        # files on disk: artefacts, images, logs
trufflehog git file://. --only-verified           # verifies liveness against provider APIs
```

`gitleaks detect` and `gitleaks protect` still run but are superseded by the `git`, `dir`
and `stdin` subcommands. Enable the platform's **push protection** so a secret is blocked
at push rather than found afterwards. On GitHub, push protection for users is on by
default for pushes to public repositories; repository-level push protection (which also
records bypasses as alerts) must be enabled, and for private repositories requires GitHub
Secret Protection. GitLab offers secret push protection too. Route bypasses to a reviewer —
a bypass is a decision, not a click.

## When a Secret Leaks

Order matters. Rotation first; cleaning history is cosmetic by comparison.

1. **Rotate immediately.** Assume compromise from the moment of exposure. This is
   the only step that actually removes risk.
2. **Revoke the old credential** — do not merely replace it. An unrevoked old key
   still works.
3. **Audit for use.** Search provider logs for use of that credential from
   unexpected addresses or at unexpected times, over the whole exposure window.
4. **Assess the blast radius.** What could that credential reach? Was there data
   access? Notification clocks may start: GDPR 72 h to the supervisory authority for a
   personal-data breach; NIS2 24 h early warning and 72 h notification for significant incidents.
5. **Then** purge history if required (`git filter-repo`), knowing that forks,
   clones, caches and CI logs may retain it.
6. **Fix the cause.** Add the scanner, the pre-commit hook, the review step — or better,
   replace the secret with workload identity so the class of leak disappears.

Deleting the file and force-pushing without rotating is the most common wrong response,
and it leaves the secret fully valid. Self-propagating supply-chain malware — the 2025
Shai-Hulud npm worm harvested tokens from developer machines and CI, then published with
them — shows why every exposed token must be treated as already used.

## Best Practices

- **One secret, one purpose, one environment.** Never share a credential between
  production and staging — a staging breach then stays in staging.
- **Least privilege on the secret itself** — a read-only key where reads suffice, so a
  leak cannot become a write.
- **Short TTLs**, dynamic where possible: the exposure window, not the secrecy, is what
  you control.
- **Every NHI has an owner and an expiry**, so offboarding happens when the system does.
- **Audit every access.** Who read which secret, when, from where — the basis of any leak
  investigation.
- **Alert on anomalies**: a secret read from a new workload, out of hours, or at
  an unusual rate.
- **Automate rotation** and verify it works by watching it happen.
- **Keep a break-glass credential** offline, heavily audited, alerting on use.
- **Never let a secret transit a CI log.** Mask it, and check the masking works.

## Anti-Patterns

- **Committed `.env` files** — add to `.gitignore` before the first commit, and
  commit a `.env.example` with empty values.
- **Default values for secrets** in code — turns a misconfiguration into a silent
  vulnerability.
- **Base64 mistaken for encryption.**
- **One shared credential for all services** — no least privilege, and rotation
  becomes an outage.
- **Secrets in container images** — they persist in layers and in every registry.
- **Secrets as command-line arguments** — visible in the process table.
- **Rotation without revocation.**
- **Long-lived cloud keys in CI**, or registry publish tokens, when OIDC federation and
  trusted publishing are available.
- **OIDC trust policies without a `sub` condition** — any repository can assume the role.
- **API keys in an agent's prompt or memory** — one injected instruction exfiltrates them.

## Reference Documentation

- [Encryption and Key Management](references/ENCRYPTION.md) — envelope encryption, KMS
  patterns, key rotation, field-level encryption, and the key-management side of the
  post-quantum migration

## Resources

- [OWASP Secrets Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html)
- [OWASP Non-Human Identities Top 10 (2025)](https://owasp.org/www-project-non-human-identities-top-10/2025/top-10-2025/)
- [NIST SP 800-57 Part 1 Rev. 5: Key Management](https://csrc.nist.gov/pubs/sp/800/57/pt1/r5/final)
- [HashiCorp Vault documentation](https://developer.hashicorp.com/vault/docs)
- [OpenBao documentation](https://openbao.org/docs/)
- [External Secrets Operator](https://external-secrets.io/latest/)
- [SOPS](https://github.com/getsops/sops)
- [gitleaks](https://github.com/gitleaks/gitleaks)
- [GitHub push protection](https://docs.github.com/en/code-security/secret-scanning/introduction/about-push-protection)
- [npm trusted publishing](https://docs.npmjs.com/trusted-publishers)
- [GitHub Actions: security hardening with OpenID Connect](https://docs.github.com/en/actions/security-for-github-actions/security-hardening-your-deployments/about-security-hardening-with-openid-connect)
- [Model Context Protocol — Authorization (2026-07-28)](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)
