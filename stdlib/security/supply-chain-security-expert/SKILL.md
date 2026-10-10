---
name: supply-chain-security-expert
version: 1.1.0
description: >-
  Secure the path from dependency to deployed artefact: SBOMs, dependency scanning, build
  provenance, artefact signing, package-manager hygiene and CI/CD integrity. Use when the user
  mentions supply chain security, SBOM, CycloneDX or SPDX, SCA or dependency scanning, Sigstore
  or cosign, SLSA, provenance and attestation, trusted publishing, a compromised or typosquatted
  package, the Shai-Hulud worm, dependency cooldowns, pinning GitHub Actions by SHA, zizmor, or
  when the task involves hardening a build pipeline or answering a vendor security questionnaire.
category: security
license: Apache-2.0
tags:
  [
    supply-chain,
    sbom,
    sca,
    slsa,
    sigstore,
    provenance,
    dependencies,
    ci-cd-security,
    vulnerability-management,
  ]
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(npm:*, pnpm:*, pip:*, uv:*, syft:*, grype:*, cosign:*, docker:*, git:*, gh:*, osv-scanner:*, trivy:*, zizmor:*)
  - Grep
  - Glob
metadata:
  author: PCL Standard Library
  complexity: advanced
  updated: 2026-10
---

# Supply Chain Security Expert

Most of what ships is code nobody on the team wrote. OWASP now ranks this risk as
**A03:2025 Software Supply Chain Failures** — a broadening of the old "vulnerable
components" to cover the whole chain: build systems, package registries, and the humans and
tokens that publish. Scanning tells you about known-vulnerable code; it tells you nothing
about a maintainer account that was taken over last night. Provenance does. Build the
inventory, pin and cool down what you pull, and verify what you run — in that order.

## Standards baseline (2026-10)

| Component           | Version aligned to                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------------------- |
| OWASP               | Top 10:2025 — **A03 Software Supply Chain Failures**                                                                |
| SLSA                | v1.2 (adds the **Source track**; Build track L1–L3 unchanged)                                                       |
| SBOM formats        | CycloneDX 1.7 (Oct 2025) · SPDX 3.0                                                                                 |
| Signing             | Sigstore / cosign; GitHub artifact attestations                                                                     |
| Actions attestation | `actions/attest-build-provenance@v3`; verify with `gh attestation verify`                                           |
| npm                 | classic tokens revoked (Dec 2025→early 2026); trusted publishing (OIDC) GA; `min-release-age` cooldown (npm ≥11.10) |
| Workflow linting    | zizmor                                                                                                              |

## Core Concepts

### The attack surface

| Vector                  | Example                                                                                        | Primary control                                               |
| ----------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Malicious package       | Typosquat, or a maintainer account takeover                                                    | Pinning, provenance, cooldown, script review                  |
| Self-propagating worm   | Shai-Hulud: a compromised package steals tokens and publishes to packages the victim maintains | Cooldown, `ignore-scripts`, token hygiene, trusted publishing |
| Compromised dependency  | Legitimate package backdoored in a release                                                     | SBOM plus continuous scanning                                 |
| Dependency confusion    | Internal package name resolved from a public registry                                          | Scoped registries, explicit source pinning                    |
| Build system compromise | CI injects code into the artefact                                                              | Hermetic builds, provenance attestation                       |
| Compromised CI action   | A tag-pinned action is moved to malicious code (tj-actions)                                    | SHA-pinning, `permissions: {}`, zizmor                        |
| Artefact tampering      | Registry image replaced after publication                                                      | Signing, digest pinning, admission policy                     |
| Credential theft in CI  | A leaked token publishes a malicious release                                                   | OIDC / trusted publishing, least-privilege                    |

### Know what you ship

You cannot patch what you cannot enumerate. An SBOM is the inventory — generated at build
time from what actually went in, not written by hand.

### Provenance is stronger than scanning

Scanning tells you about known vulnerabilities. Provenance tells you that this artefact was
built from this commit by that pipeline. When a new advisory lands, scanning finds it; when a
build system or a maintainer account is compromised, only provenance and cooldown do.

## SBOM

Generate at build time, store as a build artefact, attach to the release.

```bash
# From a container image, a filesystem, or a lockfile
syft ghcr.io/acme/api:1.4.2 -o cyclonedx-json@1.7 > sbom.cdx.json
syft dir:. -o spdx-json > sbom.spdx.json

# Scan the SBOM rather than re-resolving dependencies
grype sbom:sbom.cdx.json --fail-on high
osv-scanner scan --sbom sbom.cdx.json
```

CycloneDX (now 1.7) suits security use and carries VEX and a CBOM; SPDX 3.0 suits licence
compliance. Producing both costs one extra command. An SBOM is only useful if it is
queryable when an advisory lands:

```bash
# "Are we affected by the advisory in package X?"
jq -r '.components[] | select(.name == "left-pad") | "\(.name)@\(.version)"' sbom.cdx.json
```

Store SBOMs per release, indexed by artefact digest, retained as long as the artefact runs
anywhere. The question always arrives after the release.

## Dependency Hygiene

### Pin, and pin transitively

```bash
npm ci                                      # lockfile only; fails if package.json disagrees
pnpm install --frozen-lockfile
pip install --require-hashes -r requirements.txt
uv sync --locked
cargo build --locked
go mod verify
```

`npm install` in CI can resolve differently from local. `npm ci` cannot — it is the
difference between a reproducible build and a hope.

### Cool down new releases

The window between a malicious publish and its takedown is hours to days. A **cooldown**
refuses to install any version younger than N — defeating the "publish, get pulled in by
auto-update, get yanked an hour later" pattern that Shai-Hulud relied on.

```ini
# .npmrc  — npm ≥ 11.10: minimum release age in days
min-release-age=3
```

```yaml
# pnpm: package.json or pnpm-workspace.yaml — minutes (default 1440 = 1 day)
# pnpm-workspace.yaml
minimumReleaseAge: 4320 # 3 days
```

```yaml
# Yarn 4.10 (.yarnrc.yml)
npmMinimalAgeGate: 3d
```

```toml
# uv (pyproject.toml / uv.toml): refuse anything published after a cutoff
[tool.uv]
exclude-newer = "2026-10-01T00:00:00Z"
```

Renovate and Dependabot support the same idea (`minimumReleaseAge`); set it so bot PRs never
propose a release younger than the cooldown.

### Stop install-time code execution

Most package-manager compromises, and every Shai-Hulud variant, execute at **install time**
via lifecycle scripts. Disable them by default and allow-list the few that genuinely need to
build.

```ini
# .npmrc
ignore-scripts=true
```

```yaml
# pnpm 10+ blocks dependency build scripts by default. Allow-list the exceptions:
# package.json
{ 'pnpm': { 'onlyBuiltDependencies': ['esbuild', '@swc/core'] } }
# Review interactively with:  pnpm approve-builds
```

Also block install-time fetches of arbitrary git/tarball sources, another exfiltration path:

```bash
npm install --allow-git=none        # refuse git/remote specifiers at install
```

### Review what you add

Before a new direct dependency: is it maintained, does it have more than one maintainer,
what does it pull in transitively, what licence, does it run install scripts?

```bash
npm view <pkg> maintainers time.modified dist.attestations
npm ls <pkg> --all                          # who actually depends on it
osv-scanner scan --lockfile package-lock.json
docker run --rm -v "$PWD:/src" aquasec/trivy fs --scanners vuln,license /src
```

### Prevent dependency confusion

```ini
# .npmrc — internal scope resolves only from the internal registry
@acme:registry=https://npm.internal.acme.com/
//npm.internal.acme.com/:_authToken=${NPM_TOKEN}
```

```ini
# pip.conf — never mix; --extra-index-url silently prefers the highest version
[global]
index-url = https://pypi.internal.acme.com/simple
```

`--extra-index-url` pointing at both an internal and the public index is the dependency
confusion vulnerability, not a mitigation: pip picks the highest version wherever it lives.

## Vulnerability Management

Scanning produces more findings than anyone can fix. Triage by exploitability, not CVSS alone.

```bash
osv-scanner scan --lockfile package-lock.json --lockfile requirements.txt
grype ghcr.io/acme/api:1.4.2 --fail-on critical --only-fixed
trivy image --severity HIGH,CRITICAL --ignore-unfixed ghcr.io/acme/api:1.4.2
```

Triage questions, in order: is the vulnerable code path **reachable**; is it **exploitable in
our deployment**; is a **fix available** (`--only-fixed`); what is the **exposure**
(internet-facing vs internal batch)? Record the decision as VEX so the same finding is not
re-triaged by every scanner run and every customer questionnaire.

```json
{
  "bomFormat": "CycloneDX",
  "specVersion": "1.7",
  "vulnerabilities": [
    {
      "id": "CVE-2026-12345",
      "analysis": {
        "state": "not_affected",
        "justification": "vulnerable_code_not_in_execute_path",
        "detail": "XML parsing is not reached; we use the JSON codec exclusively."
      }
    }
  ]
}
```

## Build Integrity (SLSA v1.2)

SLSA v1.2 keeps the Build track levels L1–L3 and adds a **Source track** covering how the
source itself is protected (branch protection, review, retention) before it ever reaches the
builder.

| Track / Level | Requirement                             | Practical step                                         |
| ------------- | --------------------------------------- | ------------------------------------------------------ |
| Build L1      | Provenance exists                       | Emit build metadata                                    |
| Build L2      | Signed provenance from a hosted builder | GitHub artifact attestations                           |
| Build L3      | Hardened, isolated builds               | Reusable trusted workflow, no self-hosted runner reuse |
| Source        | Source integrity controls               | Protected branches, required review, signed commits    |

```yaml
name: release
on:
  push:
    tags: ['v*']

permissions: {} # deny by default

jobs:
  build:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write # OIDC: no long-lived registry credentials
      attestations: write
      packages: write
    steps:
      - uses: actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 # v5.1.0
      - name: Build and push
        id: push
        run: |
          docker build -t "$IMAGE:$GITHUB_REF_NAME" .
          docker push "$IMAGE:$GITHUB_REF_NAME"
          echo "digest=$(docker inspect --format='{{index .RepoDigests 0}}' "$IMAGE:$GITHUB_REF_NAME")" >> "$GITHUB_OUTPUT"

      - uses: actions/attest-build-provenance@62fc1d596301d0ab9914e1fec14dc5c8d93f65cd # v3.2.0
        with:
          subject-name: ${{ env.IMAGE }}
          subject-digest: ${{ steps.push.outputs.digest }}
          push-to-registry: true

      - name: Generate and attach SBOM
        run: |
          syft "$IMAGE@${{ steps.push.outputs.digest }}" -o cyclonedx-json@1.7 > sbom.cdx.json
          cosign attest --yes --predicate sbom.cdx.json --type cyclonedx \
                        "$IMAGE@${{ steps.push.outputs.digest }}"
```

Pin actions to a **commit SHA**, not a tag. A tag is mutable: the **tj-actions/changed-files
compromise (March 2025)** moved widely-used tags to code that dumped CI secrets into build
logs — a tag-pinned action is an uncontrolled dependency on whoever can move that tag. Pin
every action, re-pin with `pinact` or StepSecurity on bumps, and lint the workflows:

```bash
# zizmor: static analysis for GitHub Actions — unpinned actions, injection, over-broad tokens
zizmor .github/workflows/
```

## Publishing without long-lived tokens

npm's classic automation tokens are being revoked (Dec 2025 → early 2026). The replacement is
**trusted publishing**: the registry trusts a short-lived OIDC token from your CI, so no
`NPM_TOKEN` exists to leak, and the published package carries provenance automatically.

```yaml
# Publish from Actions with trusted publishing — no NPM_TOKEN secret
jobs:
  publish:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write # OIDC identity for the registry
    steps:
      - uses: actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 # v5.1.0
      - uses: actions/setup-node@... # pin by SHA
        with: { node-version: 24, registry-url: 'https://registry.npmjs.org' }
      - run: npm ci
      - run: npm publish # provenance generated; no token
```

Where a token is unavoidable, use a **granular, short-lived** token scoped to the one package,
never a classic token. PyPI and crates.io offer the same OIDC trusted-publishing flow.

## Signing and Verification

Signing that is never verified provides nothing. The verification step is the control.

```bash
# Keyless signing: identity from the OIDC token, recorded in a public transparency log
cosign sign --yes ghcr.io/acme/api@sha256:abc123...

# Verification, bound to the workflow that is allowed to build this
cosign verify ghcr.io/acme/api@sha256:abc123... \
  --certificate-identity-regexp="^https://github.com/acme/api/.github/workflows/release.yml@refs/tags/v" \
  --certificate-oidc-issuer=https://token.actions.githubusercontent.com

# Verify a GitHub artifact attestation directly
gh attestation verify oci://ghcr.io/acme/api:1.4.2 --owner acme
```

The identity constraints are the security. `cosign verify` without them confirms only that
_somebody_ signed it. Enforce at admission so an unsigned image cannot run:

```yaml
apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: require-signed-images
spec:
  rules:
    - name: verify-signature
      match:
        any: [{ resources: { kinds: [Pod] } }]
      verifyImages:
        - imageReferences: ['ghcr.io/acme/*']
          failureAction: Enforce # per-rule (spec-level validationFailureAction is deprecated)
          attestors:
            - entries:
                - keyless:
                    subject: 'https://github.com/acme/*/.github/workflows/release.yml@refs/tags/*'
                    issuer: 'https://token.actions.githubusercontent.com'
```

Kyverno's newer CEL-based `ImageValidatingPolicy` is an alternative on recent versions;
`kyverno.io/v1` `ClusterPolicy` with `verifyImages` remains the widely-deployed form — verify
the apiVersion against the Kyverno version you run.

## CI/CD Hardening

- **Least-privilege tokens.** Default `permissions: {}` at the workflow level; grant per job.
- **No long-lived cloud or registry keys.** OIDC federation and trusted publishing instead.
- **Never run untrusted code with secrets in scope.** `pull_request_target` with a checkout of
  the fork's head is a well-known privilege escalation.
- **Pin actions and base images by digest/SHA**, and lint with zizmor.
- **Separate build from deploy credentials.** A compromised build job should not deploy.
- **Protect the release branch**: required reviews, no force push, signed commits (SLSA Source).

## Best Practices

- **Generate an SBOM for every build** (CycloneDX 1.7 / SPDX 3.0), retained with the artefact.
- **Scan continuously, not only at build.** New advisories apply to artefacts already released.
- **Cool down new releases** across every manager so a yanked malicious version is never pulled.
- **Disable install scripts by default**; allow-list the few that build.
- **Publish with OIDC trusted publishing**; retire classic tokens.
- **Fail the build on new critical findings**, with documented, expiring exceptions.
- **Automate updates** (Renovate, Dependabot) with grouped PRs and a cooldown.
- **Prefer fewer dependencies.** Every one is a trust decision and a maintenance obligation.

## Anti-Patterns

- **Floating versions** (`^1.2.3`, `latest`) in production builds.
- **`npm install` in CI** instead of `npm ci` / `--frozen-lockfile`.
- **No cooldown**, so an auto-update adopts a release minutes after a malicious publish.
- **Install scripts enabled** for every transitive dependency.
- **Classic, long-lived npm tokens** in CI when trusted publishing is available.
- **Tag-pinned actions and base images** — mutable references (tj-actions).
- **Signing without verifying**, and verifying without identity constraints.
- **`--extra-index-url` mixing internal and public registries.**
- **An SBOM generated once for an audit** and never again.
- **Blanket suppression** of findings with no justification or expiry.

## Reference Documentation

- [Response Playbook](references/RESPONSE.md) — responding to a compromised dependency, a
  worm-style (Shai-Hulud) compromise playbook with a token-revocation sweep, cache purge and
  lockfile audit, VEX authoring, triage that scales, and regulatory obligations.

## Resources

- [SLSA framework](https://slsa.dev/)
- [Sigstore and cosign](https://docs.sigstore.dev/)
- [CycloneDX](https://cyclonedx.org/) and [SPDX](https://spdx.dev/)
- [OSV database and scanner](https://osv.dev/)
- [GitHub artifact attestations](https://docs.github.com/en/actions/security-for-github-actions/using-artifact-attestations)
- [npm trusted publishing](https://docs.npmjs.com/trusted-publishers)
- [zizmor](https://docs.zizmor.sh/)
- [OpenSSF Scorecard](https://securityscorecards.dev/) and [CISA SBOM guidance](https://www.cisa.gov/sbom)
