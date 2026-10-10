# Supply Chain Security — Response Playbook

Reference material for the `supply-chain-security-expert` skill. See [SKILL.md](../SKILL.md).

## Contents

- [A dependency you use is compromised](#a-dependency-you-use-is-compromised)
- [Worm-style compromise playbook (Shai-Hulud class)](#worm-style-compromise-playbook-shai-hulud-class)
- [Triage that scales](#triage-that-scales)
- [Writing VEX](#writing-vex)
- [Regulatory context](#regulatory-context)
- [Preparation checklist](#preparation-checklist)

## A Dependency You Use Is Compromised

The clock starts when the advisory publishes. Speed comes from preparation — the
SBOM index and the artefact inventory — not from heroics.

### 1. Determine exposure (minutes, not hours)

```bash
# Which released artefacts contain the package?
for sbom in sboms/*.cdx.json; do
  jq -r --arg name "$PKG" \
    'select(.components[]? | select(.name == $name)) | input_filename' "$sbom"
done

# Which of those are actually deployed?
kubectl get pods -A -o jsonpath='{range .items[*]}{.spec.containers[*].image}{"\n"}{end}' \
  | sort -u | grep -F "$IMAGE"
```

If this takes longer than a few minutes, the gap is the inventory, and that is
the finding to fix afterwards.

### 2. Assess reachability

Presence is not exposure. Determine whether the malicious or vulnerable code
path can be reached:

- Is the package imported at all, or only present transitively and unused?
- Does the affected function run in your code path?
- Is it fed untrusted input?
- Does it run at build time, install time, or runtime? Each implies different
  blast radius.

```bash
grep -rn "require('vulnerable-pkg')\|from vulnerable_pkg" --include='*.ts' --include='*.py' src/
```

### 3. Contain

If the package is actively malicious rather than merely vulnerable, assume the
build and any environment that ran it are compromised:

- Rotate every credential that was reachable from the build environment or the
  running workload. This includes CI tokens, cloud roles, registry credentials
  and any application secret in scope.
- Block the version at the registry proxy so no build can pull it again.
- Preserve evidence: the lockfile, build logs, the artefact, network egress logs
  for the period.

```bash
# Check egress from the affected window - exfiltration is the usual payload
grep -E "$(date -d '7 days ago' +%Y-%m-%d)" /var/log/egress.log \
  | grep -v -F -f allowed-hosts.txt | head -50
```

### 4. Remediate

```bash
npm audit fix --package-lock-only        # then verify the diff by hand
npm install pkg@1.2.4 --save-exact
npm ci && npm test
```

If no fixed version exists, in order of preference: pin to the last known-good
version, apply an override to force a safe transitive version, vendor a patched
copy with a tracking issue, or remove the dependency.

```json
{
  "overrides": {
    "vulnerable-transitive": "1.2.4"
  }
}
```

Overrides are a temporary measure. They diverge from what the direct dependency
declares it supports, so record why and revisit.

### 5. Verify and close

- Rebuild, regenerate the SBOM, confirm the package version changed.
- Redeploy everywhere the inventory listed, and re-verify the inventory is empty.
- Write the timeline: publication, detection, exposure known, contained,
  remediated. The gap between publication and detection is the number worth
  improving.

## Worm-Style Compromise Playbook (Shai-Hulud class)

A self-propagating package worm behaves differently from a one-off malicious release. The
2025 **Shai-Hulud** campaigns worked by: a developer or CI installs a compromised package;
its install script harvests every reachable credential (npm tokens, `GITHUB_TOKEN`, cloud
and CI secrets, `~/.npmrc`, env vars); it then uses the stolen npm token to publish
trojanised versions of **other packages the victim maintains**, spreading outward. The
blast radius is therefore _your published packages and every credential your build could
see_, not just the one package you pulled.

Treat any confirmed install-time compromise as credential theft. Work these in order; the
first three are time-critical.

### 1. Revoke and rotate every reachable credential (token sweep)

Assume everything the affected machine or build could read is now attacker-held. Revoke
first (invalidates stolen copies), then issue new ones.

```bash
# npm: revoke ALL tokens for the account/org, not just the suspected one, then re-issue
npm token list
npm token revoke <id>            # repeat for every token; prefer the registry UI "revoke all"
# Migrate publishing to OIDC trusted publishing so there is no long-lived token to steal.

# GitHub: rotate PATs, revoke OAuth/app grants, reset Actions secrets and environment secrets
gh auth status
gh secret list --repo acme/app   # rotate each; rotate org-level secrets too
# Cloud: rotate any key the build could assume; prefer OIDC roles with no static key.
```

Include: npm/PyPI/crates tokens, registry credentials, `GITHUB_TOKEN`-derived PATs, SSH keys
on the host, cloud access keys, signing keys, and any application secret present in CI.
Revoke before replace: a rotated-but-still-valid old credential is still leaked. Replace static
keys with OIDC trusted publishing / workload identity wherever the platform supports it.

### 2. Audit your own published packages for outward spread

The worm's purpose is to publish from _your_ account. Confirm it did not.

```bash
# List versions you own and their publish times; look for versions you did not cut.
npm whoami
for pkg in $(npm access list packages | awk '{print $1}'); do
  echo "== $pkg =="; npm view "$pkg" time --json | jq 'to_entries | sort_by(.value) | last(3)'
done
# Any version published in the compromise window that no human released = malicious. Deprecate
# and unpublish it, publish a clean patch, and notify downstream consumers.
```

### 3. Purge poisoned caches and lockfiles

A clean reinstall that reads a poisoned cache or an unaudited lockfile reinfects. Purge, then
rebuild the lockfile from trusted sources and audit the diff.

```bash
# Clear local and CI caches so the bad artefact cannot be re-served.
npm cache clean --force
pnpm store prune
rm -rf node_modules
# CI: invalidate the cache key (bump actions/cache key) so runners do not restore poisoned deps.

# Rebuild the lockfile and audit what changed — resolved URLs and integrity hashes especially.
git checkout HEAD -- package-lock.json      # start from the last trusted lockfile if clean
npm ci --ignore-scripts                      # install with scripts OFF during investigation
npm audit signatures                         # verify registry signatures/provenance on deps
git diff --stat package-lock.json
```

Audit the lockfile for: versions inside the compromise window, unexpected `resolved` URLs
(not the canonical registry), changed integrity hashes on versions you did not intend to
move, and any new transitive package. Block the malicious versions at the registry proxy.

### 4. Contain the environment

- Isolate the affected developer machine and any CI runner that executed the install; a
  self-hosted runner that ran it is compromised — rebuild it from a known-good image.
- Preserve evidence: lockfile, build/install logs, shell history, egress logs for the window.
- Check egress for exfiltration (the usual payload beats on a webhook or paste service):

```bash
grep -E "$(date -d '7 days ago' +%Y-%m-%d)" /var/log/egress.log \
  | grep -v -F -f allowed-hosts.txt | head -50
```

### 5. Recover and close

- Rebuild from clean caches and the audited lockfile; regenerate the SBOM; confirm versions.
- Re-enable install scripts only after the dependency set is clean.
- Write the timeline (publish → install → detection → containment → rotation complete) and
  file the incident per your reporting obligations (see below).

## Triage That Scales

The finding volume from a first scan is demoralising and mostly noise. Reduce it
in this order:

1. **`--ignore-unfixed`.** A vulnerability with no available fix is a monitoring
   item, not a work item.
2. **Filter by reachability.** Tools with call-graph analysis eliminate most
   findings; where unavailable, check imports by hand for the top severities.
3. **Filter by exposure.** An internet-facing service and a nightly batch job
   with the same CVE are not the same risk.
4. **Then rank by severity.**

Set the gate to **new** findings rather than total, so the build fails on
regression rather than on the accumulated backlog:

```bash
grype sbom:sbom.cdx.json --fail-on critical --only-fixed \
  --exclude-from baseline-findings.json
```

Maintain the baseline with expiry dates so suppressions cannot become permanent:

```yaml
# .grype-baseline.yaml
ignore:
  - vulnerability: CVE-2026-12345
    reason: 'XML parser not reachable; JSON codec only. VEX published.'
    expires: 2026-12-31
    owner: platform-team
```

## Writing VEX

VEX turns a repeated manual argument into a machine-readable statement, which is
what customer questionnaires and downstream scanners consume.

```json
{
  "bomFormat": "CycloneDX",
  "specVersion": "1.7",
  "metadata": { "timestamp": "2026-09-05T10:00:00Z" },
  "vulnerabilities": [
    {
      "id": "CVE-2026-12345",
      "source": { "name": "NVD" },
      "affects": [{ "ref": "pkg:npm/vulnerable-pkg@1.2.3" }],
      "analysis": {
        "state": "not_affected",
        "justification": "vulnerable_code_not_in_execute_path",
        "detail": "The advisory concerns the XML entity resolver. This service configures the JSON codec exclusively; the XML path is unreachable.",
        "response": ["will_not_fix"]
      }
    }
  ]
}
```

Valid states: `not_affected`, `affected`, `fixed`, `under_investigation`.
Justifications are an enumerated set — use them rather than free text, or
downstream tooling cannot act on the statement.

Publish VEX alongside the SBOM for each release. It is the difference between
answering the same question for every customer and answering it once.

## Regulatory Context

The obligations are real and increasingly specific. The supply-chain-relevant essentials
(verify member-state status on the [ENISA NIS2 page](https://www.enisa.europa.eu/topics/state-of-cybersecurity-in-the-eu/cybersecurity-policies/nis-directive-2)):

**NIS2** requires supply chain risk management for essential and important entities:
assessing supplier security, managing vulnerabilities, and incident reporting (24h early
warning / 72h notification / 1 month final report). Management bodies carry personal
accountability. (National transposition varies — France's loi « Résilience » was not yet
promulgated as of 2026-10; confirm your member-state status with the national authority —
in France, ANSSI via MesServicesCyber.)

**Cyber Resilience Act** (Reg. 2024/2847): for products with digital elements sold in the EU
— vulnerability handling, an SBOM covering at least top-level dependencies, security updates
for the support period, and reporting of actively exploited vulnerabilities. **Reporting
obligations apply from 11 September 2026** (24h early warning / 72h notification / 14-day
final report after a fix is available) via the ENISA Single Reporting Platform; most other
obligations apply from 11 December 2027. Fines up to €15M / 2.5% of turnover.

**DORA** (financial sector, since 17 January 2025) requires ICT third-party risk management,
a register of contractual arrangements, and resilience testing.

What this means practically, whatever your sector:

- Maintain a dependency inventory you can produce on request.
- Have a documented vulnerability handling process with defined timelines.
- Keep records: what you shipped, what was in it, what you decided about each
  finding and why.
- Know your incident reporting obligations and their deadlines **before** an
  incident, not during.

Treat these as the floor. They mandate the practices in this skill; they do not
substitute for judgement about your own risk.

## Preparation Checklist

The work that makes response fast, done before it is needed:

- [ ] SBOM generated and stored for every release, indexed by artefact digest
- [ ] Inventory mapping artefact digests to running deployments
- [ ] Continuous scanning of released artefacts, not only at build
- [ ] Lockfiles committed; `npm ci` / `--require-hashes` in CI
- [ ] `ignore-scripts` enabled, exceptions explicit
- [ ] Internal scopes bound to the internal registry only
- [ ] Actions and base images pinned by digest
- [ ] Build provenance emitted and verified at admission
- [ ] Credential rotation runbook tested, not just written
- [ ] Egress logging retained long enough to investigate
- [ ] Named owner for dependency findings, with a triage cadence
