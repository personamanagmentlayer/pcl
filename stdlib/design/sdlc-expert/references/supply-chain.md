# Supply Chain

_Read when deciding what must be true of an artefact before it is allowed to run — provenance, SBOM, signatures and dependencies._

Every version, date and document number below was checked against a primary source and marked `(verified September 2026)`. Standards move — re-check before you cite. `build-pipeline.md` owns CI stages, branching and reproducible-build mechanics; this file owns what _flows through_ them and what must be true when an artefact is admitted to an environment.

## 1. The threat model

You are not defending "the supply chain". You are defending six positions, and an artefact satisfying L3, L4 and L5 makes five of them loud instead of silent.

| Position             | What the attacker does                                                            | Real incident class                                                                                                                                                    | Control that bites                                     |
| -------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| **Source**           | Commits a change nobody reviewed                                                  | `xz-utils`, backdoored by a trusted maintainer over two years (CVE-2024-3094; CISA alert 29 March 2024, _verified Sept 2026_)                                          | Two-party review on protected refs; Source track (§2)  |
| **Dependencies**     | Publishes a malicious version of something you use, or takes a maintainer's token | The self-replicating `Shai-Hulud` npm worm — harvested npm tokens, GitHub PATs and cloud keys, republished itself (CISA alert 23 September 2025, _verified Sept 2026_) | Lockfile, digest pinning, no post-install scripts (§5) |
| **Build platform**   | Steals a signing key from a runner, or poisons a cache shared between builds      | Codecov bash-uploader; cross-tenant cache poisoning                                                                                                                    | SLSA Build L3 isolation (§2)                           |
| **Package registry** | Squats a name you are about to type, or exploits resolution order                 | Dependency confusion; typosquatting; **slopsquatting** (§5)                                                                                                            | Internal proxy, scoped namespaces, allowlists          |
| **Distribution**     | Swaps the artefact between build and deploy, or repoints a mutable tag            | `latest` / `v1` re-push; compromised mirror                                                                                                                            | Digest pinning, immutable tags, admission checks (§7)  |
| **Deploy path**      | Pushes something the pipeline never built                                         | The image built on a laptop at 02:00 during an incident                                                                                                                | L3                                                     |

The last row is the one teams get wrong, and the cheapest to fix. **Every other control is decoration until the deploy path refuses an unverified artefact** (§3.4).

## 2. SLSA v1.2 — the Build track

SLSA v1.2 is the current **approved** specification (v1.1 is retired). It defines a Build track and a Source track, both marked Approved (_verified September 2026_, `https://slsa.dev/spec/v1.2/tracks`).

| Level  | Name                  | What the platform must do — and what forging then costs                                                                                                                                                                                                                                                                                                                                                                                       |
| ------ | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **L0** | —                     | Nothing. "L0 represents the lack of SLSA."                                                                                                                                                                                                                                                                                                                                                                                                    |
| **L1** | Provenance exists     | Generate provenance identifying the output by cryptographic digest and describing how it was produced, in SLSA Provenance format or equivalent. No authenticity requirement — "trivial to bypass or forge". Prevents mistakes, not attacks.                                                                                                                                                                                                   |
| **L2** | Hosted build platform | Provenance signed by a key **accessible only to the build platform**; data generated by the platform, not the tenant (except artefact names and digests); builds on hosted infrastructure, never an individual's workstation. Forging now requires an explicit attack.                                                                                                                                                                        |
| **L3** | Hardened builds       | Every provenance field generated or verified in a **trusted control plane**; secret material in a secure management system and **not accessible to the environment running user-defined build steps**; builds isolated so runs cannot reach platform secrets, influence one another, persist into another's environment, or poison a shared cache. Forging requires "exploiting a vulnerability beyond the capabilities of most adversaries". |

(Quotations from `slsa.dev/spec/v1.2/build-track-basics` and `/build-requirements`, _verified September 2026_.) **Producer obligations apply at every level**: choose a platform capable of the level you claim, build consistently, and **distribute the provenance**. Provenance you generate and never publish satisfies nothing.

### The Source track

Four levels (_verified September 2026_, `slsa.dev/spec/v1.2/source-requirements`): **1 Version Controlled** — source in a modern VCS; **2 History & Provenance** — branch history continuous, immutable and retained, with the source control system issuing source-provenance attestations per revision; **3 Continuous Technical Controls** — the platform enforces the organisation's technical controls on named refs; **4 Two-Party Review** — changes to protected branches agreed by two or more trusted persons before submission.

Source L4 is not new — it is branch protection plus review, stated as an attestable property. Most billing teams sit at Source L2–L3 already and have never claimed it.

### The honest adoption ladder

| Rung | Do                                                                                  | Cost                                             | Unlocks                                   |
| ---- | ----------------------------------------------------------------------------------- | ------------------------------------------------ | ----------------------------------------- |
| 0    | Rebuild a released tag from source (`build-pipeline.md`)                            | 1–3 days of build hygiene                        | Prerequisite                              |
| 1    | Emit provenance from CI for every published artefact (L1)                           | ~1 hour, one workflow step                       | Gate 5 — the artefact has an origin       |
| 2    | Sign on a hosted runner, platform-held key (L2)                                     | ~half a day; no laptop runners                   | Gate 6 — the origin is attributable       |
| 3    | **Verify at admission** (§3.4)                                                      | 1–2 days; week one unblocks legitimate artefacts | Gate 6 — invariant L3 becomes enforceable |
| 4    | Ephemeral runners, no tenant access to signing material, no shared cache (Build L3) | Weeks; a platform decision, not a product one    | R3/R4, regulated deployments              |

Rung 3 before rung 4. A team at Build L2 that enforces verification is safer than a team at Build L3 that verifies nothing. (Note the collision: SLSA "L3" is a build level, invariant "L3" is _nothing reaches production that the pipeline did not build_. This file always writes the SLSA one as **Build L*n*** or **Source L*n***.)

## 3. Provenance in practice

**The format.** An in-toto Statement is the middle layer: `_type` is always `https://in-toto.io/Statement/v1`, `subject` is an array of artefacts each with a `digest`, `predicateType` is a URI, `predicate` carries the payload (_verified September 2026_, `in-toto/attestation/spec/v1/statement.md`). The recommended envelope is **DSSE v1.0**: `signatures`, a signed `payloadType` of the form `application/vnd.in-toto+json`, and a `keyid`.

**The predicate.** SLSA build provenance uses predicate type `https://slsa.dev/provenance/v1` — the URI string, never the URL-bar version, because it resolves to the latest minor version. Two top-level fields: `buildDefinition` (`buildType`, `externalParameters` = tenant-controlled inputs, `internalParameters`, `resolvedDependencies`) and `runDetails` (`builder.id`, `metadata.invocationId`/`startedOn`/`finishedOn`, `byproducts`). Build L1 requires `buildDefinition` with `buildType` and `externalParameters`, and `runDetails` with `builder` (_verified September 2026_).

**The signing.** On GitHub Actions, `actions/attest-build-provenance` binds a subject digest to a SLSA provenance predicate in in-toto format, signs it with a short-lived **Sigstore** certificate (public-good instance for public repos, GitHub's private instance otherwise), and uploads it to the attestations API. As of v4 it is a wrapper over `actions/attest`, and its README says **new implementations should use `actions/attest`** (_verified September 2026_); private and internal repositories need GitHub Enterprise Cloud. Keyless signing means no long-lived key to steal — an OIDC identity gets an ephemeral certificate, signs, and the certificate lands in a public transparency log. What you verify later is _the identity that signed_, not a key you rotate.

### 3.4 Verification, or the whole thing is decoration (L3, L4)

An attestation nobody checks is a build artefact with extra steps. The check must live **in the deployment path**, not a nightly job, and it must fail closed.

```bash
# CI, before publishing to the internal registry
gh attestation verify oci://registry.internal/billing/invoice-svc@sha256:<digest> \
  --repo acme/invoice-svc \
  --signer-workflow acme/invoice-svc/.github/workflows/release.yml
```

Verifying provenance means asserting all four of these, not just "a signature exists":

1. The **subject digest** equals the digest you are about to run. Not the tag. The digest.
2. The **signer identity** is the expected workflow, on the expected ref, of the expected repository.
3. The **`builder.id`** is a platform you trust at the level you claim.
4. The **`externalParameters`** match expectation — source repo, ref, build entry point. This is the field that catches "our workflow built it, but from a fork."

Skip (4) and anyone who can open a pull request can produce provenance that passes (1)–(3).

## 4. SBOM (L5)

Every artefact ships with an SBOM and a signature. Two formats are live, both are fine, and the choice is usually made for you.

|                | **CycloneDX**                                                | **SPDX**                                                                                                                                            |
| -------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Version        | **1.7**, released 21 October 2025, published as **ECMA-424** | **3.0.1** (spec published; spdx.dev's overview still headlines 3.0.0, April 2024 — check before quoting). ISO/IEC 5962:2021 standardises SPDX 2.2.1 |
| Steward        | OWASP with Ecma TC54                                         | Linux Foundation                                                                                                                                    |
| Serialisations | JSON, XML, protobuf                                          | JSON-LD and others                                                                                                                                  |
| Strongest at   | Security: vulnerabilities, VEX, services, dependency graph   | Licence compliance, open-source provenance, ISO-referenceable documentation                                                                         |
| Pick when      | The SBOM feeds scanners, VEX and admission control           | Counsel or a customer wants an ISO-standardised artefact, or licence obligations dominate                                                           |

(Both rows _verified September 2026_.) **Do not fight about this.** Emit one canonically and convert on demand. ENISA's SBOM analysis treats both as viable and splits them on exactly this licence-versus-security axis.

### 4.1 What must be in it

CISA's **2026 Minimum Elements for a Software Bill of Materials**, published **30 July 2026**, replaces the 2021 NTIA minimum elements and roughly doubles the field set (_verified September 2026_ via the CISA resource listing; the PDF would not render from this session — **read it before writing policy against it**). It covers SBOM metadata (author signature, format name and version, generation context, tool name and version, SBOM version) and component data (producer, name, version, identifiers, dependency relationship, hash and algorithm, licence, author, timestamp, coverage, and explicit identification of _unknown_ information).

Two of those change behaviour: **generation context** (pre-build from source, at build, or post-build binary analysis) and **known-unknowns** — an SBOM that cannot say "this subtree was not analysed" launders ignorance into assurance. What most generated SBOMs actually contain is the direct dependencies of one manifest: no transitive closure, no hashes, no licences. That passes a customer checklist and answers no question you will ever have.

### 4.2 Build-time beats post-build, and it is not close

A build-time SBOM is taken from the graph the build actually resolved — transitives included, at the lockfile's exact versions — and correlates with the provenance for the same digest. A post-build scan sees only what a matcher recognises in the output, and misses vendored code, static linking and renamed files. Generate at build time, attach to the digest, sign it the same way as the provenance. Run a post-build scan as well if you like, and treat divergence between the two as a finding — that divergence is where vendored code lives.

### 4.3 Storage and retrieval

The failing question is never "do we have SBOMs". It is **"give me the SBOM for what is running in prod-eu right now, within the hour."** Store the SBOM as an **attestation attached to the artefact digest** (OCI referrers), not a CI job artefact that expires in 90 days. Key everything — SBOM, provenance, scan results, VEX — on the digest; tags lie, digests do not. Keep a **deployment ledger** (L9) mapping environment → digest → time window, so "what ran on 3 August" is a query. And retain past the artefact's life: a CRA support period is five years or more (`compliance.md` §3), and an SBOM you deleted is an obligation you cannot discharge.

### 4.4 VEX — the answer to "your SBOM says you have CVE-X"

A VEX statement asserts _product + vulnerability + status_ with a timestamp, as a sequence in which each statement enriches the last (_verified September 2026_, OpenVEX spec v0.2.0). Statuses: `not_affected`, `affected`, `fixed`, `under_investigation`; CISA's _Minimum Requirements for Vulnerability Exploitability eXchange (VEX)_ (April 2023) defines the minimum elements, and `not_affected` requires a justification.

Pick **OpenVEX** for something small, embeddable and machine-generated per release (the default for a product team); **CycloneDX VEX** if your SBOM is already CycloneDX and you want one toolchain; the **CSAF 2.0 VEX profile** if you publish advisories to enterprise customers who ingest CSAF.

**The rule**: a triage decision living in a ticket comment is not reusable. The same CVE will be asked about by four customers and two scanners. Emit VEX **as an output of the triage**, attach it to the digest, and the second question costs nothing.

## 5. Dependency policy

Six rules worth enforcing mechanically. The rest is preference.

1. **Committed lockfile, frozen install** (`npm ci`, `pip install --require-hashes`, `cargo --locked`). An unlocked build is not reproducible and cannot be attested (L4).
2. **Licences are an allowlist**, enforced in CI, with an exceptions file naming an owner and an expiry.
3. **Minimum maintainer signals** for a _new direct_ dependency: a published release, more than one maintainer or a foundation, a release inside 18 months, a public issue tracker. Removes most impulse additions.
4. **Every direct dependency has a named owner** in-repo. An unowned dependency is a future incident with no assignee.
5. **No post-install scripts from the registry** unless allowlisted — the one control that would have blunted most token-harvesting worms.
6. **Staleness is a defect class.** Track the age of the dependency set as a number; "we cannot upgrade" is the finding, not the excuse.

**Batching trade-off.** Daily individual PRs maximise signal and destroy review capacity (`ai-in-sdlc.md` §5). Weekly PRs grouped by ecosystem are usually right: one review, one CI run, one bisect target. **Never batch a security update with a routine one** — it must be separately revertable.

**Dependency confusion**: scope internal packages to a namespace you own and configure the resolver so that namespace resolves _only_ internally, with no public fallback. **Typosquatting**: an internal proxy with first-use approval. **Slopsquatting**: the same control, now load-bearing, because an agent will confidently import a package that has never existed (`ai-in-sdlc.md` §8).

## 6. Vulnerability management

**Triage by reachability, not CVSS alone.** CVSS v4.0 — the current version (FIRST, _verified September 2026_; FIRST's own v4.0 page carries no publication date, so do not quote one) — describes severity _if_ exploited. It says nothing about whether your invoice service calls the vulnerable function. Two better inputs: **EPSS**, the probability a vulnerability is exploited in the wild within the next 30 days, scored 0–1 (_verified September 2026_, FIRST EPSS FAQ) — use it to sort; and **CISA KEV**, presence in which outranks any score you computed.

The distinction that saves the most engineering time: **a vulnerability in a dependency is not an exploitable path in your product.** A deserialisation CVE in a library you use only as a config parser, reachable only from a process with no untrusted input, is a `not_affected` VEX statement with a justification — not a sprint.

| Class                          | Definition                                        | Decision        | Fix in production                                                              |
| ------------------------------ | ------------------------------------------------- | --------------- | ------------------------------------------------------------------------------ |
| **KEV / exploited against us** | In CISA KEV, or evidence of exploitation          | 4 h             | 24 h; incident path (`operate-learn.md`)                                       |
| **Critical + reachable**       | CVSS ≥ 9.0, demonstrated path from external input | 24 h            | 7 days                                                                         |
| **High + reachable**           | CVSS 7.0–8.9 with a path                          | 3 working days  | 30 days                                                                        |
| **Reachable, lower severity**  | Path exists, low impact                           | 10 working days | Next dependency update                                                         |
| **Not reachable**              | No call path, or a mitigating control             | 10 working days | None; **emit VEX `not_affected` with justification**, re-evaluate next release |

SLAs scale with risk class: `R0` may take the next rung down, `R3`/`R4` may not. The classes are defined in `lifecycle-models.md`, not here.

**Intake from the CRA.** If you place a product with digital elements on the EU market, "actively exploited" is no longer only an engineering judgement — it starts a **24-hour** clock. Triage therefore has a second exit besides "fix it": _does this trip a reporting obligation?_ Deadlines and platform in `compliance.md` §3; the runbook for it is a release artefact, not a wiki page.

## 7. Registries and admission control

**Three registry rules**, ordered by how often they are violated:

1. **Digest pinning wherever the artefact is named** — deployment manifests, base images, action references. `FROM node:22` is a promise someone else can break; `FROM node:22@sha256:…` is not.
2. **Immutable tags internally.** A tag may be created once. Re-pushing a tag is the distribution attack, performed by your own team, by accident.
3. **An internal proxy in front of every public registry**, with retention, so a deleted upstream does not break a rebuild and the fetch record is auditable.

**Admission control** is where L3 stops being a slogan — policy-as-code in the cluster, failing closed:

```yaml
apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: require-slsa-provenance
spec:
  validationFailureAction: Enforce # Audit for one week first
  rules:
    - name: verify-invoice-service-provenance
      match:
        any:
          - resources: { kinds: [Pod], namespaces: ['billing-*'] }
      verifyImages:
        - imageReferences: ['registry.internal/billing/*']
          attestations:
            - predicateType: https://slsa.dev/provenance/v1
              attestors:
                - entries:
                    - keyless:
                        issuer: https://token.actions.githubusercontent.com
                        subject: https://github.com/acme/invoice-svc/.github/workflows/release.yml@refs/heads/main
                        rekor: { url: https://rekor.sigstore.dev }
              conditions: # this is check (4) from §3.4
                - all:
                    - key: '{{ buildDefinition.buildType }}'
                      operator: Equals
                      value: https://actions.github.io/buildtypes/workflow/v1
```

(Syntax verified against `kyverno.io/docs/policy-types/cluster-policy/verify-images/sigstore/`, _verified September 2026_. Kyverno v1.19 adds a newer `ImageValidatingPolicy` under `policies.kyverno.io/v1` using CEL — check which your cluster runs before copying either.) The OPA/Gatekeeper equivalent is a `ConstraintTemplate` calling an external verifier; on serverless and VM platforms the check moves into the deployment tool — but **it must sit where the deploying human cannot skip it** (L3).

Roll out `Audit` → read violations → fix the legitimate ones → `Enforce`. Straight to `Enforce` produces a disabled policy by Thursday.

## 8. Controls by risk class

The ceremony dial is `R0`–`R4`, defined in `lifecycle-models.md`. Read down to your class; everything above also applies. ● required ○ recommended — not expected.

| Control                                                   | R0  | R1  | R2  | R3  | R4  |
| --------------------------------------------------------- | --- | --- | --- | --- | --- |
| Lockfile + frozen install; licence allowlist in CI        | ●   | ●   | ●   | ●   | ●   |
| Internal proxy, immutable tags, digest pinning            | ○   | ●   | ●   | ●   | ●   |
| SBOM at build attached to digest; artefact signed (L5)    | ○   | ●   | ●   | ●   | ●   |
| SLSA Build L1 provenance                                  | ○   | ●   | ●   | ●   | ●   |
| SLSA Build L2 (hosted, platform-held key)                 | —   | ○   | ●   | ●   | ●   |
| **Verification enforced at admission** (L3, L4)           | —   | ○   | ●   | ●   | ●   |
| Reachability-based triage; VEX emitted                    | —   | ○   | ●   | ●   | ●   |
| SBOM + provenance retained for the full support period    | —   | ○   | ●   | ●   | ●   |
| SLSA Build L3; Source L3–L4 attested                      | —   | —   | ○   | ●   | ●   |
| Out-of-band re-verification of the admission check itself | —   | —   | —   | ○   | ●   |

**The summary.** Below R2, sign things and know what is in them. At R2 and above, _refuse to run what you cannot verify_ — at which point everything else on this page becomes enforceable rather than aspirational.

Related: `build-pipeline.md` (how CI produces these artefacts), `security.md` (scanner placement, the noise problem), `compliance.md` §3 (CRA evidence mapping), `release-deploy.md` (the admission gate), `operate-learn.md` (the exploited-vulnerability incident path), `api-design-expert` (API-layer controls — not duplicated here).
