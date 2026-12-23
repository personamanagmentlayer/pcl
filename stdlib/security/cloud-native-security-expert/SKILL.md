---
name: cloud-native-security-expert
version: 1.0.0
description: >-
  Secure cloud accounts, containers and Kubernetes end to end: org-level IAM guardrails, workload
  identity federation, CSPM and CNAPP, IaC scanning, image and pod hardening, Pod Security
  Admission, RBAC, admission policy, audit logging, runtime detection and cloud logging
  baselines. Use when the user mentions AWS, Azure, GCP, SCP, RCP, permission boundary, Entra
  PIM, org policy, IRSA, EKS Pod Identity, workload identity, CSPM, CNAPP, CIEM, Checkov, Trivy,
  tfsec, Terraform security, distroless, non-root, seccomp, capabilities, Kubernetes, PSA, PSS,
  RBAC, NetworkPolicy, ValidatingAdmissionPolicy, CEL, Kyverno, Gatekeeper, etcd encryption,
  audit policy, CIS benchmark, kube-bench, Falco, Tetragon, eBPF, CloudTrail, IMDSv2 or shared
  responsibility, or when the task involves hardening a cluster, reviewing a manifest or
  Terraform, or tracing a cloud attack path.
category: security
license: Apache-2.0
tags:
  [
    cloud-security,
    kubernetes,
    containers,
    iam,
    cspm,
    cnapp,
    iac-scanning,
    pod-security,
    admission-control,
    runtime-security,
    cis-benchmark,
  ]
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(kubectl:*, aws:*, az:*, gcloud:*, trivy:*, checkov:*, kube-bench:*, falco:*, terraform:*, tofu:*, python3:*)
  - Grep
  - Glob
metadata:
  author: PCL Standard Library
  complexity: advanced
  updated: 2026-10
---

# Cloud-Native Security Expert

Cloud breaches are rarely zero-days. They are a long-lived access key in a CI log, a role
whose trust policy lets any repository assume it, an SSRF that reaches IMDSv1, a bucket made
public by one Terraform line — and, in Kubernetes, an RBAC grant that looks harmless
(`create pods`) but is root on every node. The control plane is the attack surface. The
practitioner's mistake is chasing per-resource findings in a CSPM dashboard instead of setting
**preventive guardrails at the organisation and admission layers** so the misconfiguration
cannot be created in the first place, then detecting what slips through.

## Standards baseline (2026-10)

| Area         | Version aligned to                                                                                                                                                                      |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kubernetes   | Supported 1.35–1.37 (1.34 EOL 2026-10-27). PSA stable since 1.25; ValidatingAdmissionPolicy GA 1.30; KMS v2 GA 1.29; **MutatingAdmissionPolicy and user namespaces GA in 1.36**         |
| Benchmarks   | CIS Kubernetes Benchmark **v2.0.1** (K8s 1.34–1.35); CIS EKS 2.0.0, CIS AKS 2.0.0; CIS GCP Foundations 5.0.0; kube-bench 0.16 (`cis-2.0` profile)                                       |
| Guidance     | NSA/CISA Kubernetes Hardening Guide 1.2 (2022); NIST SP 800-190 (containers)                                                                                                            |
| Admission    | Kyverno 1.17: CEL policy types (`ValidatingPolicy` …) GA at `policies.kyverno.io/v1`; `ClusterPolicy` deprecated, removal planned for 1.20                                              |
| Runtime      | Falco 0.45 (rules 5.x); Tetragon (`cilium.io/v1alpha1` TracingPolicy)                                                                                                                   |
| IaC scanning | Trivy (absorbed tfsec — `trivy config`); Checkov 3.x. **Trivy supply-chain compromise, 19–22 Mar 2026** (malicious v0.69.4 binary, images 0.69.5–0.69.6, rewritten `trivy-action` tags) |
| AWS          | SCPs; RCPs (Nov 2024; 40+ services by 2026); declarative policies; account-level IMDSv2 default + enforcement; centralised root access                                                  |
| Azure        | Mandatory MFA for ARM: phase 1 portal (2024), phase 2 CLI/PowerShell/IaC/REST create-update-delete (from 1 Oct 2025, postponable to 1 Jul 2026)                                         |
| GCP          | Secure-by-default org policies for orgs created on or after 3 May 2024; Principal Access Boundary policies                                                                              |

## Core Concepts

### Shared responsibility, made concrete

| Layer                                         | IaaS (VM) | Managed K8s (EKS/AKS/GKE)                                                          | Serverless / PaaS            |
| --------------------------------------------- | --------- | ---------------------------------------------------------------------------------- | ---------------------------- |
| Physical, hypervisor                          | Provider  | Provider                                                                           | Provider                     |
| Control plane (API server, etcd)              | —         | Provider runs it; **you** configure access, logging, encryption, endpoint exposure | Provider                     |
| Nodes / OS patching                           | You       | Shared (you trigger or enable auto-upgrade)                                        | Provider                     |
| Workload config, images, RBAC, network policy | You       | **You**                                                                            | You (function config, roles) |
| Identity, IAM, data, logging                  | **You**   | **You**                                                                            | **You**                      |

Identity and configuration are always yours; every major cloud incident category sits in the
bottom two rows. Prevent at the org and admission layers, detect with posture scans and
runtime sensors — a finding that recurs weekly is a missing guardrail.

### Boundaries and guardrails

The strongest isolation primitive in each cloud is the container of resources:
**AWS account, Azure subscription, GCP project**, grouped under OUs / management groups /
folders. Put production, security tooling and logging in separate accounts, then attach
**guardrails** to the hierarchy — they bind even administrators of the child account:

| Guardrail                   | AWS                                  | Azure                                      | GCP                                                               |
| --------------------------- | ------------------------------------ | ------------------------------------------ | ----------------------------------------------------------------- |
| Cap what identities may do  | SCP                                  | Azure Policy (deny), management-group RBAC | IAM deny policies; Principal Access Boundary                      |
| Cap who may reach resources | RCP                                  | — (resource firewalls, Private Link)       | VPC Service Controls; org policy `iam.allowedPolicyMemberDomains` |
| Enforce configuration       | Declarative policies, SCP conditions | Azure Policy (deny / deployIfNotExists)    | Organisation policy constraints                                   |
| Delegated admin limit       | Permission boundaries                | PIM eligible assignments, custom roles     | Custom roles; conditions                                          |

## Cloud IAM Least Privilege

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ProtectSecurityTelemetry",
      "Effect": "Deny",
      "Action": [
        "cloudtrail:StopLogging",
        "cloudtrail:DeleteTrail",
        "cloudtrail:UpdateTrail",
        "cloudtrail:PutEventSelectors",
        "guardduty:DeleteDetector",
        "guardduty:UpdateDetector",
        "config:StopConfigurationRecorder",
        "config:DeleteConfigurationRecorder",
        "organizations:LeaveOrganization"
      ],
      "Resource": "*",
      "Condition": {
        "ArnNotLike": {
          "aws:PrincipalARN": "arn:aws:iam::*:role/SecurityBreakGlass"
        }
      }
    },
    {
      "Sid": "DenyCredentialsFromIMDSv1",
      "Effect": "Deny",
      "Action": "*",
      "Resource": "*",
      "Condition": { "NumericLessThan": { "ec2:RoleDelivery": "2.0" } }
    }
  ]
}
```

An SCP never grants; it removes. Test SCPs on a sandbox OU first — a broken SCP locks out
every principal in every account below it. The full baseline (region deny, root lockdown,
RCP data perimeter, IMDSv2 enforcement) and Azure/GCP equivalents are in
[references/CLOUD_BASELINES.md](references/CLOUD_BASELINES.md).

| Practice                                                                                         | Why                                                     |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| No IAM users / long-lived keys for humans; SSO with short sessions                               | Keys leak into repos, laptops and logs; sessions expire |
| Privileged roles eligible, not assigned (Entra PIM, AWS IAM Identity Center + approval, GCP PAM) | Standing admin is the prize; JIT shrinks the window     |
| Generate policies from activity (IAM Access Analyzer, GCP role recommender)                      | Hand-written least privilege drifts towards `*`         |
| Review **unused access** and **external access** findings monthly                                | Dormant roles are attackers' favourite persistence      |
| Treat `iam:PassRole`, `iam:CreatePolicyVersion`, `sts:AssumeRole` on `*` as admin                | Each is a documented escalation path                    |

## Workload Identity Federation

Workloads should present a platform-issued token and exchange it for short-lived cloud
credentials; no secret is stored anywhere.

| Source workload             | AWS                            | Azure                                        | GCP                               |
| --------------------------- | ------------------------------ | -------------------------------------------- | --------------------------------- |
| Kubernetes pod              | EKS Pod Identity (or IRSA)     | AKS workload identity (federated credential) | GKE Workload Identity Federation  |
| CI (GitHub Actions, GitLab) | IAM OIDC provider + role trust | Entra app federated credential               | Workload Identity Pool + provider |
| VM                          | Instance profile via IMDSv2    | Managed identity                             | Attached service account          |

The trust condition is the security boundary. Pin it to the exact subject:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::111122223333:oidc-provider/token.actions.githubusercontent.com"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
          "token.actions.githubusercontent.com:sub": "repo:example-org/payments:environment:production"
        }
      }
    }
  ]
}
```

A `StringLike` with `repo:example-org/*` lets every repository — including a fork-triggered
workflow in any of them — assume the production role. Pin `sub` exactly (repository plus
`environment:` or `ref:`), keep the `aud` check, set short session durations, and delete the
long-lived access keys the federation replaces.

## CSPM, CNAPP and Friends

| Capability | Question it answers                                               | Native starting point                                                   |
| ---------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------- |
| CSPM       | Is the cloud configuration compliant and safe?                    | AWS Security Hub CSPM, Defender for Cloud, Security Command Center      |
| KSPM       | Are clusters and manifests configured safely?                     | kube-bench, admission audit results, Defender/GKE posture               |
| CIEM       | Who can actually do what, including unused and toxic permissions? | IAM Access Analyzer, Entra Permissions reviews, GCP Policy Intelligence |
| CWPP       | Are workloads vulnerable or compromised at runtime?               | GuardDuty runtime monitoring, Defender for Containers, Falco/Tetragon   |
| DSPM       | Where is sensitive data, and who can reach it?                    | Macie, Purview, Sensitive Data Protection                               |
| CNAPP      | All of the above correlated into **attack paths**                 | Combines the rows above                                                 |

Value comes from **correlation**: "internet-exposed pod → runs as root → service account can
read secrets → secret is a cloud key with admin" is one critical attack path, not four medium
findings. Prioritise paths that reach crown-jewel data or identities, and fix the cheapest
link (often the identity grant).

## IaC Scanning

Scan Terraform/OpenTofu, Kubernetes YAML, Helm and Dockerfiles in pull requests, and scan the
**plan**, which resolves variables and modules:

```bash
trivy config --severity HIGH,CRITICAL --exit-code 1 ./infra
checkov -d ./infra --framework terraform --compact --quiet

terraform plan -out tf.plan && terraform show -json tf.plan > plan.json
checkov -f plan.json --framework terraform_plan
```

Scanners are themselves supply-chain risk: the March 2026 Trivy compromise rewrote most
`trivy-action` tags and shipped a credential-stealing binary. Pin scanner actions by full
commit SHA, pin binaries by version and verify checksums/signatures, and run scans with no
cloud credentials in the job. Suppress findings in code with a reason and an expiry
(`#checkov:skip=CKV_AWS_20:public website bucket, review 2027-01`), never globally.

## Container Hardening

```dockerfile
# syntax=docker/dockerfile:1
FROM golang:1.27 AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/app ./cmd/app

# No shell, no package manager, runs as UID 65532. Pin by digest in production.
FROM gcr.io/distroless/static-debian13:nonroot
COPY --from=build /out/app /app
USER 65532:65532
ENTRYPOINT ["/app"]
```

The image is half the story; the pod spec enforces the rest: `runAsNonRoot`,
`allowPrivilegeEscalation: false`, `capabilities.drop: [ALL]`, `seccompProfile:
RuntimeDefault`, `readOnlyRootFilesystem: true`, `automountServiceAccountToken: false`,
`hostUsers: false` (user namespaces, GA 1.36), a memory limit and an image pinned by digest.
The annotated, API-server-tested workload is in
[references/KUBERNETES_HARDENING.md](references/KUBERNETES_HARDENING.md).

Check manifests before they reach a cluster with
[scripts/k8s_manifest_lint.py](scripts/k8s_manifest_lint.py) (stdlib Python, JSON input from
`kubectl create --dry-run=client -o json -f …` or `kubectl get … -o json`; exit 1 on findings
at or above `--fail-on`).

## Kubernetes Security

### Pod Security Admission

```bash
kubectl label namespace payments \
  pod-security.kubernetes.io/enforce=restricted \
  pod-security.kubernetes.io/enforce-version=v1.36 \
  pod-security.kubernetes.io/warn=restricted \
  pod-security.kubernetes.io/audit=restricted
kubectl label --dry-run=server --overwrite ns --all pod-security.kubernetes.io/enforce=restricted   # impact preview
```

Default every application namespace to `restricted`; confine `privileged` to a few
system namespaces you own (CNI, CSI, runtime sensors). Pinning `enforce-version` makes
standard changes a deliberate upgrade, not a side effect of a cluster upgrade.

### RBAC pitfalls

| Grant                                                                             | Why it is effectively cluster-admin (or node root)                                              |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `create` on `pods` (or any workload kind) in a namespace without `restricted` PSA | Schedule a privileged pod with `hostPath: /`                                                    |
| `get`/`list`/`watch` on `secrets`                                                 | Read every token and credential in scope; `list` returns contents                               |
| `create` on `serviceaccounts/token`                                               | Mint tokens for any SA in the namespace                                                         |
| `escalate`, `bind` on roles; `impersonate` on users/groups/SAs                    | Grant yourself anything, or become anyone                                                       |
| `get`/`create` on `nodes/proxy`                                                   | Kubelet API: exec into any pod on the node (fine-grained kubelet authz GA in 1.36 narrows this) |
| `patch` on `validatingwebhookconfigurations` / admission policies                 | Switch off the guardrails                                                                       |
| Wildcards (`*` verbs or resources)                                                | Includes future resources and subresources                                                      |
| Group `system:masters`                                                            | Bypasses RBAC entirely and cannot be revoked by RBAC                                            |

```bash
kubectl auth can-i --list --as=system:serviceaccount:payments:payments -n payments
kubectl get clusterrolebindings -o json | jq -r '.items[] | select(.roleRef.name=="cluster-admin") | .metadata.name + " -> " + ([.subjects[]? | .kind + ":" + .name] | join(","))'
```

### Admission policy

Use **ValidatingAdmissionPolicy** (in-process CEL, no webhook to keep alive) for invariants
PSA does not cover:

```yaml
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicy
metadata: { name: trusted-images-by-digest }
spec:
  failurePolicy: Fail
  matchConstraints:
    resourceRules:
      - apiGroups: ['']
        apiVersions: ['v1']
        operations: ['CREATE', 'UPDATE']
        resources: ['pods', 'pods/ephemeralcontainers']
  variables:
    - name: images
      expression: >-
        object.spec.containers.map(c, c.image)
        + object.spec.?initContainers.orValue([]).map(c, c.image)
        + object.spec.?ephemeralContainers.orValue([]).map(c, c.image)
  validations:
    - expression: "variables.images.all(i, i.startsWith('registry.example.com/') && i.contains('@sha256:'))"
      messageExpression: "'untrusted or unpinned image: ' + variables.images.filter(i, !(i.startsWith('registry.example.com/') && i.contains('@sha256:'))).join(', ')"
```

Bind it with a `ValidatingAdmissionPolicyBinding` (`validationActions: [Warn, Audit]` first,
then `[Deny]`). MutatingAdmissionPolicy (GA 1.36) sets safe defaults the same way. Choose
Kyverno when you need image-signature verification, generation or cleanup — and write new
Kyverno policies as `ValidatingPolicy`/`ImageValidatingPolicy`, not `ClusterPolicy`. Tested
policies, bindings and Kyverno equivalents: [references/KUBERNETES_HARDENING.md](references/KUBERNETES_HARDENING.md).

### Network, secrets, audit, benchmarks

- **NetworkPolicy:** default-deny ingress and egress per namespace, plus explicit DNS and an
  egress deny for `169.254.169.254/32` from pods that use workload identity. For L7 policy,
  authorise on workload identity (SPIFFE IDs over mTLS from the mesh) rather than IPs, per
  NIST SP 800-207.
- **Secrets at rest:** `EncryptionConfiguration` with a **KMS v2** provider (managed clusters:
  enable envelope encryption with your key). Base64 is not encryption.
- **Audit logging:** a policy that records RBAC/admission changes and `pods/exec` at
  `RequestResponse` and secrets only at `Metadata`; ship to a separate account.
- **CIS / kube-bench:** run `kube-bench` as a Job per node pool on every upgrade; for managed
  clusters use the provider profile (`eks-*`, `aks-*`, `gke-*`), because control-plane checks
  are the provider's.

## Runtime Detection

Admission decides what may start; runtime sensors see what it does. eBPF-based sensors
(Falco, Tetragon) watch syscalls with no sidecar:

```yaml
- list: prod_namespaces
  items: [payments, checkout]

- rule: Shell spawned in production workload
  desc: >
    A shell started inside a production pod. Distroless images ship no shell, so this is a
    debug container, an image drift, or an intruder.
  condition: >
    spawned_process and container
    and proc.name in (shell_binaries)
    and k8s.ns.name in (prod_namespaces)
  output: >
    Shell in production pod | ns=%k8s.ns.name pod=%k8s.pod.name container=%container.name
    image=%container.image.repository proc=%proc.name parent=%proc.pname
    cmdline=%proc.cmdline user=%user.name
  priority: WARNING
  tags: [container, shell, mitre_execution, T1059]
```

High-value detections: shell or package manager in a container, binary executed from a
writable layer (Falco's "Drop and execute new binary in container"), access to the metadata
endpoint from pods, reads of service-account tokens by unexpected processes, outbound
connections to new destinations, `kubectl exec` into production (from the audit log).
Tetragon adds **in-kernel enforcement** (`Sigkill`/`Override` actions) for the few behaviours
you are sure must never happen. Route alerts by severity, tune noisy rules with scoped
exceptions rather than disabling them, and track each rule's false-positive rate.

## Cloud Logging Baselines

| Provider   | Must-have                                                                                                                                                                              | How                                                                                                          |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| AWS        | Organisation CloudTrail, all regions, log file validation, KMS-encrypted, delivered to a log-archive account; GuardDuty org-wide                                                       | `aws cloudtrail create-trail --is-organization-trail --is-multi-region-trail --enable-log-file-validation …` |
| Azure      | Activity Log diagnostic settings on every subscription (Azure Policy deployIfNotExists); Entra audit, sign-in (interactive, non-interactive, service principal, managed identity) logs | Diagnostic settings → Log Analytics / Event Hub                                                              |
| GCP        | Admin Activity (always on); **enable Data Access logs** for sensitive services; org-level aggregated sink with `--include-children`                                                    | `gcloud logging sinks create … --organization=ORG_ID --include-children`                                     |
| Kubernetes | API server audit logs (managed: enable control-plane logging)                                                                                                                          | EKS control-plane logging; AKS/GKE diagnostic settings                                                       |

Logs must land where the workload's administrators cannot delete them. Commands and
retention guidance: [references/CLOUD_BASELINES.md](references/CLOUD_BASELINES.md).

## Metadata Service Hardening

SSRF to the instance metadata service is the classic cloud foothold (Capital One, 2019).

| Provider | Control                                                                                                                                                                                                                                                          |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AWS      | IMDSv2 only (`HttpTokens=required`) via account default **and** `--http-tokens-enforced enabled`; AMIs registered with `--imds-support v2.0`; hop limit 1 on nodes where pods use Pod Identity, so pods cannot reach node credentials; SCP on `ec2:RoleDelivery` |
| Azure    | IMDS requires the `Metadata: true` header but has no session token; block `169.254.169.254` egress from pods that do not need it; prefer workload identity                                                                                                       |
| GCP      | Requires `Metadata-Flavor: Google`; GKE Workload Identity Federation serves pods a metadata server that hides node credentials                                                                                                                                   |

Enforcement commands and the declarative-policy form are in
[references/CLOUD_BASELINES.md](references/CLOUD_BASELINES.md).

## Common Cloud Attack Paths

| Path                                                                  | Break it at                                                                       |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| SSRF → IMDSv1 → instance role → S3/KMS                                | IMDSv2 enforced; least-privilege role; RCP identity perimeter                     |
| Leaked long-lived access key (repo, CI log, laptop) → console/API     | No IAM user keys; OIDC federation; secret scanning; unused-key alerts             |
| CI OIDC trust with wildcard `sub` → prod role from any repo/branch    | Exact `sub` (repo + environment); environment protection rules                    |
| Over-broad cross-account trust (no `sts:ExternalId`, `Principal: *`)  | Access Analyzer external access; RCP `aws:PrincipalOrgID`                         |
| `iam:PassRole` + compute create → run as a more privileged role       | Scope `PassRole` to specific roles with `iam:PassedToService`                     |
| Public snapshot / bucket / storage account                            | Block-public-access at org level; org policies (`storage.publicAccessPrevention`) |
| K8s: `create pods` → privileged pod → node → node IAM role            | PSA restricted; hop limit 1; Pod Identity; node role minimal                      |
| K8s: exposed kubelet/dashboard, anonymous auth                        | `--anonymous-auth=false`; no dashboard; private API endpoint                      |
| Stolen kubeconfig with static token                                   | OIDC/IAM-authenticated kubeconfig; short-lived tokens                             |
| Compromised CI scanner/action (Trivy, Mar 2026; tj-actions, Mar 2025) | SHA-pinned actions; no secrets in scan jobs; egress control on runners            |

## Best Practices

- **Guardrails before findings.** One SCP or org policy prevents a thousand CSPM tickets.
- **Accounts as blast-radius boundaries.** Separate prod, security tooling and log archive.
- **No static credentials.** Federation for CI and pods; managed identities for compute.
- **Restricted by default.** PSA `restricted` everywhere except named system namespaces.
- **Admission is policy as code.** VAP/Kyverno in Git with tests; Warn → Audit → Deny.
- **Pin and verify everything you run**, scanners included: images by digest, actions by SHA.
- **Log to an account the workload cannot touch**, and alert on logging changes.
- **Rehearse recovery.** Re-run kube-bench and guardrail tests after every upgrade.

## Anti-Patterns

- **Cluster-admin for CI.** A pipeline compromise becomes a cluster compromise.
- **`privileged: true` "to make it work".** Find the one capability needed — usually none.
- **Secrets in environment variables of manifests or Terraform state in plain buckets.**
- **CSPM without ownership.** Thousands of findings, no owner, no SLA, no guardrail follow-up.
- **Trusting labels for security decisions** in NetworkPolicy namespace selectors (use
  `kubernetes.io/metadata.name`).
- **Fail-open admission webhooks** (`failurePolicy: Ignore`) on security policy.
- **Wildcard OIDC trust policies** for CI.
- **Running unpinned security tooling** with production credentials in the job.

## Reference Documentation

- [Kubernetes Hardening](references/KUBERNETES_HARDENING.md) — hardened workload, PSA
  rollout, RBAC audit queries, ValidatingAdmissionPolicy and MutatingAdmissionPolicy (tested
  on 1.36), Kyverno `ValidatingPolicy`, KMS v2 encryption, audit policy, kube-bench, Falco and
  Tetragon, managed-cluster notes
- [Cloud Baselines](references/CLOUD_BASELINES.md) — per-provider guardrail checklists for
  AWS, Azure and GCP: org structure, identity, SCP/RCP JSON, org policies, logging, detection,
  network, data, compute
- [scripts/k8s_manifest_lint.py](scripts/k8s_manifest_lint.py) — restricted-PSS and
  hardening linter for workload JSON (`--help`, `--json`, `--fail-on`)

## Resources

- [Kubernetes — Pod Security Standards](https://kubernetes.io/docs/concepts/security/pod-security-standards/)
- [Kubernetes — RBAC good practices](https://kubernetes.io/docs/concepts/security/rbac-good-practices/)
- [Kubernetes — Validating Admission Policy](https://kubernetes.io/docs/reference/access-authn-authz/validating-admission-policy/)
- [Kubernetes — Auditing](https://kubernetes.io/docs/tasks/debug/debug-cluster/audit/)
- [Kubernetes — Encrypting data at rest with KMS](https://kubernetes.io/docs/tasks/administer-cluster/kms-provider/)
- [CIS Kubernetes Benchmarks](https://www.cisecurity.org/benchmark/kubernetes) and [kube-bench](https://github.com/aquasecurity/kube-bench)
- [NSA/CISA Kubernetes Hardening Guide](https://media.defense.gov/2022/Aug/29/2003066362/-1/-1/0/CTR_KUBERNETES_HARDENING_GUIDANCE_1.2_20220829.PDF)
- [NIST SP 800-190 Application Container Security Guide](https://csrc.nist.gov/pubs/sp/800/190/final)
- [AWS Organizations — SCPs](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_scps.html) and [RCPs](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_rcps.html)
- [AWS data perimeter policy examples](https://github.com/aws-samples/data-perimeter-policy-examples)
- [Microsoft — Mandatory MFA for Azure](https://learn.microsoft.com/entra/identity/authentication/concept-mandatory-multifactor-authentication)
- [Google Cloud — Secure-by-default organisations](https://cloud.google.com/resource-manager/docs/secure-by-default-organizations)
- [Falco rules](https://github.com/falcosecurity/rules) and [Tetragon docs](https://tetragon.io/docs/)
- [Kyverno policy types](https://kyverno.io/docs/policy-types/overview/)
- [Aqua — Trivy supply chain attack advisory (2026)](https://www.aquasec.com/blog/trivy-supply-chain-attack-what-you-need-to-know)
