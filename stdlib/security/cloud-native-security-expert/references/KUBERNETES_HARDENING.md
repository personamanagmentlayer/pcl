# Kubernetes Hardening

Reference material for the `cloud-native-security-expert` skill. See [SKILL.md](../SKILL.md).

Every manifest in this file was applied to a Kubernetes **1.36.0** API server (2026-10):
Pod Security Admission rejections, ValidatingAdmissionPolicy denials, the
MutatingAdmissionPolicy default, the audit policy, encryption at rest and the RBAC
`can-i` results shown below are observed output, not expectations. The Kyverno and Tetragon
resources were validated against their published CRD schemas.

## Contents

1. [Hardened namespace and workload](#1-hardened-namespace-and-workload)
2. [Rolling out Pod Security Admission](#2-rolling-out-pod-security-admission)
3. [RBAC: least privilege and audit](#3-rbac-least-privilege-and-audit)
4. [ValidatingAdmissionPolicy](#4-validatingadmissionpolicy)
5. [MutatingAdmissionPolicy](#5-mutatingadmissionpolicy)
6. [Kyverno CEL policies](#6-kyverno-cel-policies)
7. [Secrets encryption at rest](#7-secrets-encryption-at-rest)
8. [API server audit policy](#8-api-server-audit-policy)
9. [Control-plane and kubelet settings](#9-control-plane-and-kubelet-settings)
10. [CIS benchmark with kube-bench](#10-cis-benchmark-with-kube-bench)
11. [Runtime detection: Falco and Tetragon](#11-runtime-detection-falco-and-tetragon)
12. [Managed clusters: EKS, AKS, GKE](#12-managed-clusters-eks-aks-gke)
13. [Linting manifests in CI](#13-linting-manifests-in-ci)

---

## 1. Hardened namespace and workload

```yaml
apiVersion: v1
kind: Namespace
metadata:
  name: payments
  labels:
    env: prod
    # Enforce the restricted Pod Security Standard; pin the version you tested against
    # and bump it deliberately, so a cluster upgrade cannot silently change the rules.
    pod-security.kubernetes.io/enforce: restricted
    pod-security.kubernetes.io/enforce-version: v1.36
    pod-security.kubernetes.io/audit: restricted
    pod-security.kubernetes.io/warn: restricted
```

```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: payments
  namespace: payments
automountServiceAccountToken: false # opt in per pod only when the API is actually needed
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: payments
  namespace: payments
spec:
  replicas: 3
  selector:
    matchLabels:
      app: payments
  template:
    metadata:
      labels:
        app: payments
    spec:
      serviceAccountName: payments
      automountServiceAccountToken: false
      hostUsers: false # user namespace: root in the pod is not root on the node
      securityContext:
        runAsNonRoot: true
        runAsUser: 65532 # distroless "nonroot"
        runAsGroup: 65532
        fsGroup: 65532
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: app
          image: registry.example.com/payments@sha256:4f2b9c0e5d8a7b6c3e1f0a9d8c7b6a5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a
          ports:
            - containerPort: 8080
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop: ['ALL']
          resources:
            requests: { cpu: 100m, memory: 128Mi }
            limits: { memory: 256Mi }
          volumeMounts:
            - name: tmp
              mountPath: /tmp
      volumes:
        - name: tmp
          emptyDir:
            sizeLimit: 64Mi
```

Why each line is there:

| Setting                                            | Defends against                                                             |
| -------------------------------------------------- | --------------------------------------------------------------------------- |
| `automountServiceAccountToken: false` (SA and pod) | A compromised app using its token against the API server                    |
| `hostUsers: false`                                 | Container root mapping to node root in an escape (user namespaces, GA 1.36) |
| `runAsNonRoot`, `runAsUser: 65532`                 | Root inside the container; writes to root-owned paths                       |
| `seccompProfile: RuntimeDefault`                   | Rare, dangerous syscalls used by kernel exploits                            |
| `allowPrivilegeEscalation: false`                  | setuid binaries, `no_new_privs` bypass                                      |
| `capabilities.drop: [ALL]`                         | `NET_RAW` spoofing, `SYS_ADMIN` and friends                                 |
| `readOnlyRootFilesystem: true` + `emptyDir` `/tmp` | Dropping and executing tooling in the image layers                          |
| Image by digest from your registry                 | Tag mutation, typosquatted public images                                    |
| Memory limit                                       | One pod exhausting the node (availability is security too)                  |

Observed on 1.36 — a non-compliant pod in this namespace is rejected with every violation
listed:

```text
pods "bad" is forbidden: violates PodSecurity "restricted:v1.36": host namespaces (hostNetwork=true),
allowPrivilegeEscalation != false (container "app" must set securityContext.allowPrivilegeEscalation=false),
unrestricted capabilities (container "app" must set securityContext.capabilities.drop=["ALL"]),
restricted volume types (volume "host" uses restricted volume type "hostPath"),
runAsNonRoot != true (pod or container "app" must set securityContext.runAsNonRoot=true),
seccompProfile (pod or container "app" must set securityContext.seccompProfile.type to "RuntimeDefault" or "Localhost")
```

`hostUsers: false` needs a container runtime and kernel that support ID-mapped mounts
(containerd 2.x or CRI-O with Linux ≥ 6.3 in practice); test on your node image before
enforcing it fleet-wide.

## 2. Rolling out Pod Security Admission

1. **Inventory.** Preview the impact of `restricted` on every namespace without changing
   anything:

   ```bash
   kubectl label --dry-run=server --overwrite ns --all pod-security.kubernetes.io/enforce=restricted
   # Warning: existing pods in namespace "legacy" violate the new PodSecurity enforce level "restricted:latest"
   ```

2. **Warn and audit first** (`warn=restricted`, `audit=restricted`) for a release cycle;
   collect audit annotations `pod-security.kubernetes.io/audit-violations`.
3. **Fix workloads**, then set `enforce=restricted` with a pinned `enforce-version`.
4. **Exempt narrowly.** System namespaces that genuinely need host access (CNI, CSI,
   runtime sensors, kube-bench) get `enforce=privileged` and tight RBAC on who may create
   pods there. Prefer namespace labels to the cluster-wide `AdmissionConfiguration`
   exemptions, which are invisible to most reviewers.
5. **Protect the labels.** Anyone who can `patch` a namespace can relax its level — restrict
   namespace update rights, or enforce label values with a ValidatingAdmissionPolicy.

## 3. RBAC: least privilege and audit

```yaml
# Deployer for one namespace: manages workloads, cannot read secrets, exec, or touch RBAC.
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: deployer
  namespace: payments
rules:
  - apiGroups: ['apps']
    resources: ['deployments']
    verbs: ['get', 'list', 'watch', 'create', 'update', 'patch']
  - apiGroups: ['']
    resources: ['services', 'configmaps']
    verbs: ['get', 'list', 'watch', 'create', 'update', 'patch']
  - apiGroups: ['']
    resources: ['pods']
    verbs: ['get', 'list', 'watch'] # no create: pods only via Deployments under PSA restricted
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: ci-deployer
  namespace: payments
subjects:
  - kind: ServiceAccount
    name: ci-deployer
    namespace: ci
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: deployer
```

Observed:

```text
get secrets: no
create pods: no
create deployments.apps: yes
create pods/exec: no
create rolebindings.rbac.authorization.k8s.io: no
```

Creating a Deployment still creates pods indirectly: the deployer can run any image as any
service account in the namespace and mount any secret there. That is why PSA `restricted`,
admission image policy and per-namespace secrets scoping matter even with a tight Role.

Audit queries:

```bash
# What can this identity do?
kubectl auth can-i --list --as=system:serviceaccount:payments:payments -n payments

# Who holds cluster-admin?
kubectl get clusterrolebindings -o json | jq -r '.items[]
  | select(.roleRef.name=="cluster-admin")
  | .metadata.name + " -> " + ([.subjects[]? | .kind + ":" + .name] | join(","))'

# Roles that can read secrets, escalate, bind or impersonate
kubectl get clusterroles,roles -A -o json | jq -r '.items[] | select(any(.rules[]?;
    ((.resources // []) | (index("secrets") or index("*"))) and ((.verbs // []) | (index("get") or index("list") or index("*")))
    or ((.verbs // []) | (index("escalate") or index("bind") or index("impersonate")))))
  | (.metadata.namespace // "cluster") + "/" + .metadata.name'
```

Rules of thumb:

- Bind to groups from your IdP, not to individual users; no human in `system:masters`.
- One service account per workload; never grant to `default`.
- No wildcards in production roles. `list` on secrets returns their contents.
- `nodes/proxy`, `serviceaccounts/token`, `escalate`, `bind`, `impersonate`, and write access
  to admission configuration are admin-equivalent; review them as such.

## 4. ValidatingAdmissionPolicy

In-process CEL, no webhook availability to manage. Policies and bindings are separate, so
the same rule can warn in one environment and deny in another.

```yaml
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicy
metadata:
  name: trusted-images-by-digest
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
    - expression: "variables.images.all(i, i.startsWith('registry.example.com/'))"
      messageExpression: >-
        'images must come from registry.example.com: '
        + variables.images.filter(i, !i.startsWith('registry.example.com/')).join(', ')
      reason: Forbidden
    - expression: "variables.images.all(i, i.contains('@sha256:'))"
      messageExpression: >-
        'images must be pinned by digest: '
        + variables.images.filter(i, !i.contains('@sha256:')).join(', ')
      reason: Forbidden
---
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicyBinding
metadata:
  name: trusted-images-by-digest-prod
spec:
  policyName: trusted-images-by-digest
  validationActions: [Deny, Audit] # start with [Warn, Audit], then move to Deny
  matchResources:
    namespaceSelector:
      matchLabels:
        env: prod
---
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicy
metadata:
  name: no-cluster-admin-bindings
spec:
  failurePolicy: Fail
  matchConstraints:
    resourceRules:
      - apiGroups: ['rbac.authorization.k8s.io']
        apiVersions: ['v1']
        operations: ['CREATE', 'UPDATE']
        resources: ['clusterrolebindings', 'rolebindings']
  validations:
    - expression: >-
        !(object.roleRef.kind == 'ClusterRole' && object.roleRef.name == 'cluster-admin')
        || request.userInfo.groups.exists(g, g == 'platform:break-glass')
      message: 'binding cluster-admin is reserved for the break-glass group'
---
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicyBinding
metadata:
  name: no-cluster-admin-bindings
spec:
  policyName: no-cluster-admin-bindings
  validationActions: [Deny]
```

Observed denials:

```text
pods "nginxpod" is forbidden: ValidatingAdmissionPolicy 'trusted-images-by-digest' with binding
'trusted-images-by-digest-prod' denied request: images must come from registry.example.com: docker.io/library/nginx:1.29

clusterrolebindings.rbac.authorization.k8s.io "oops" is forbidden: ValidatingAdmissionPolicy
'no-cluster-admin-bindings' with binding 'no-cluster-admin-bindings' denied request:
binding cluster-admin is reserved for the break-glass group
```

Notes:

- `pods/ephemeralcontainers` must be matched explicitly, or `kubectl debug` bypasses image
  rules.
- `object.spec.?field.orValue(default)` is the safe way to read optional fields.
- Roll out with `validationActions: [Warn, Audit]`, read the audit annotations, then `Deny`.
- Admission policy cannot stop a principal who may delete the policy. Restrict write access
  to `admissionregistration.k8s.io` and alert on changes (the audit policy below records them
  at `RequestResponse`).

## 5. MutatingAdmissionPolicy

GA in 1.36: CEL mutations without a webhook. Use it for safe defaults, never as the only
control (validate as well — a mutation can be bypassed by a later mutation).

```yaml
apiVersion: admissionregistration.k8s.io/v1
kind: MutatingAdmissionPolicy
metadata:
  name: default-no-sa-token
spec:
  failurePolicy: Fail
  reinvocationPolicy: IfNeeded
  matchConstraints:
    resourceRules:
      - apiGroups: ['']
        apiVersions: ['v1']
        operations: ['CREATE']
        resources: ['pods']
  matchConditions:
    - name: token-mount-not-specified
      expression: '!has(object.spec.automountServiceAccountToken)'
  mutations:
    - patchType: ApplyConfiguration
      applyConfiguration:
        expression: >-
          Object{
            spec: Object.spec{
              automountServiceAccountToken: false
            }
          }
---
apiVersion: admissionregistration.k8s.io/v1
kind: MutatingAdmissionPolicyBinding
metadata:
  name: default-no-sa-token
spec:
  policyName: default-no-sa-token
  matchResources:
    namespaceSelector:
      matchLabels:
        env: prod
```

Observed: a pod created without the field in an `env: prod` namespace is stored with
`automountServiceAccountToken: false`.

## 6. Kyverno CEL policies

Kyverno 1.17 made its CEL-based policy types GA under `policies.kyverno.io/v1` and deprecated
`ClusterPolicy` (removal planned for 1.20). Write new policies in the new types:

```yaml
apiVersion: policies.kyverno.io/v1
kind: ValidatingPolicy
metadata:
  name: require-read-only-rootfs
spec:
  validationActions: [Audit] # move to [Deny] once reports are clean
  matchConstraints:
    resourceRules:
      - apiGroups: ['']
        apiVersions: [v1]
        operations: [CREATE, UPDATE]
        resources: [pods]
  validations:
    - expression: >-
        object.spec.containers.all(c,
          c.?securityContext.?readOnlyRootFilesystem.orValue(false) == true)
      message: 'containers must set securityContext.readOnlyRootFilesystem: true'
```

Use Kyverno (or Gatekeeper) over native VAP when you need: image signature and attestation
verification (`ImageValidatingPolicy`), resource generation, cleanup, policy reports across
existing resources, or exceptions managed as objects (`PolicyException`).

## 7. Secrets encryption at rest

Self-managed control plane — KMS v2 envelope encryption (the API server never holds the key
encryption key):

```yaml
apiVersion: apiserver.config.k8s.io/v1
kind: EncryptionConfiguration
resources:
  - resources: ['secrets']
    providers:
      - kms:
          apiVersion: v2
          name: cloud-kms
          endpoint: unix:///var/run/kms-plugin/socket.sock
          timeout: 3s
      - identity: {} # read-only fallback for data written before encryption was enabled
```

```bash
# kube-apiserver flag
--encryption-provider-config=/etc/kubernetes/enc/encryption-config.yaml

# After enabling, rewrite existing secrets so they are stored encrypted
kubectl get secrets -A -o json | kubectl replace -f -

# Verify from etcd: the value must start with k8s:enc:kms:v2:<name>:
ETCDCTL_API=3 etcdctl get /registry/secrets/payments/s1 --print-value-only | head -c 32
```

Observed during testing (with a local `secretbox` key standing in for the KMS plugin):
`k8s:enc:secretbox:v1:k1:` — the plaintext never reached etcd. Managed clusters: enable
envelope encryption with a customer-managed key (EKS: all Kubernetes API data is envelope-encrypted
with KMS by default since March 2025 on 1.28+; supply a customer-managed key for control and
key-use audit; AKS: KMS etcd encryption
with Key Vault; GKE: application-layer secrets encryption with Cloud KMS).

## 8. API server audit policy

```yaml
apiVersion: audit.k8s.io/v1
kind: Policy
omitStages: ['RequestReceived']
rules:
  # Secret, ConfigMap and token payloads must never land in audit logs.
  - level: Metadata
    resources:
      - group: ''
        resources: ['secrets', 'configmaps', 'serviceaccounts/token']
      - group: 'authentication.k8s.io'
        resources: ['tokenreviews']
  # Interactive access to workloads: who exec'd / attached / port-forwarded where.
  - level: RequestResponse
    resources:
      - group: ''
        resources:
          [
            'pods/exec',
            'pods/attach',
            'pods/portforward',
            'pods/ephemeralcontainers',
            'nodes/proxy',
          ]
  # Privilege changes: full bodies for RBAC, admission and webhook configuration.
  - level: RequestResponse
    verbs: ['create', 'update', 'patch', 'delete']
    resources:
      - group: 'rbac.authorization.k8s.io'
      - group: 'admissionregistration.k8s.io'
      - group: 'certificates.k8s.io'
  # High-volume, low-value noise.
  - level: None
    users: ['system:kube-proxy']
    verbs: ['watch']
  - level: None
    nonResourceURLs:
      ['/healthz*', '/livez*', '/readyz*', '/version', '/metrics']
  - level: None
    resources:
      - group: ''
        resources: ['events']
  # Everything else that writes: request bodies; reads: metadata.
  - level: Request
    verbs: ['create', 'update', 'patch', 'delete', 'deletecollection']
  - level: Metadata
```

```bash
--audit-policy-file=/etc/kubernetes/audit/policy.yaml
--audit-log-path=/var/log/kubernetes/audit/audit.log
--audit-log-maxage=30 --audit-log-maxbackup=10 --audit-log-maxsize=200
```

Observed: secret creation produced no payload in the log (`grep topsecret` → 0 matches) while
`pods/exec` attempts were recorded with full request details. First matching rule wins, so
order rules from most to least specific. Ship the log off the node to an account
administrators of the cluster cannot modify.

## 9. Control-plane and kubelet settings

| Component      | Setting                                                                                                     | Why                                               |
| -------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| kube-apiserver | `--anonymous-auth=false` (or an `AuthenticationConfiguration` allowing anonymous only for health endpoints) | No unauthenticated API access                     |
| kube-apiserver | `--authorization-mode=Node,RBAC`                                                                            | Node authoriser limits kubelets to their own pods |
| kube-apiserver | `--enable-admission-plugins=NodeRestriction` (plus defaults)                                                | Kubelets cannot label or modify other nodes       |
| kube-apiserver | Private endpoint or authorised source ranges                                                                | The API server is not an internet service         |
| kubelet        | `authentication.anonymous.enabled: false`, `authorization.mode: Webhook`                                    | Port 10250 is remote code execution if open       |
| kubelet        | `readOnlyPort: 0`                                                                                           | Unauthenticated metadata on 10255                 |
| kubelet        | `protectKernelDefaults: true`, `rotateCertificates: true`, `serverTLSBootstrap: true`                       | Kernel tunables and short-lived serving certs     |
| etcd           | Client cert auth, peer TLS, not reachable from nodes                                                        | etcd holds every secret                           |

## 10. CIS benchmark with kube-bench

kube-bench maps Kubernetes 1.34–1.35 to the `cis-2.0` profile (CIS Kubernetes Benchmark
v2.0.x). It needs `hostPID` and host paths, so run it in a dedicated namespace labelled
`pod-security.kubernetes.io/enforce=privileged` and delete it afterwards.

```bash
kubectl create namespace kube-bench
kubectl label namespace kube-bench pod-security.kubernetes.io/enforce=privileged
# Review the upstream manifest before applying it; pin the image tag it references (v0.16.0 at time of writing)
curl -fsSLO https://raw.githubusercontent.com/aquasecurity/kube-bench/v0.16.0/job.yaml
kubectl -n kube-bench apply -f job.yaml
kubectl -n kube-bench wait --for=condition=complete job/kube-bench --timeout=300s
kubectl -n kube-bench logs job/kube-bench > kube-bench-$(date +%F).txt

# On a node directly, choosing targets and profile
kube-bench run --targets node --benchmark cis-2.0
# Managed services: use the provider profile (job-eks.yaml, job-aks.yaml, job-gke.yaml upstream)
```

Treat `FAIL` on worker-node checks as findings; on managed control planes most master checks
are not applicable — the provider's attestation covers them.

## 11. Runtime detection: Falco and Tetragon

Falco custom rules (loaded after the upstream `falco_rules.yaml`; the upstream incubating set
also ships "Contact cloud metadata service from container" if you prefer to enable that):

```yaml
# /etc/falco/rules.d/custom.yaml — loaded after falco_rules.yaml, so its lists and macros
# (spawned_process, container, outbound, shell_binaries) are available.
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

- rule: Production pod contacts instance metadata service
  desc: >
    Pods that use workload identity have no reason to reach the node's metadata endpoint;
    a connection is typically SSRF or credential theft.
  condition: >
    outbound and container
    and fd.sip = "169.254.169.254"
    and k8s.ns.name in (prod_namespaces)
  output: >
    Metadata service contacted from production pod | ns=%k8s.ns.name pod=%k8s.pod.name
    proc=%proc.name cmdline=%proc.cmdline connection=%fd.name
  priority: CRITICAL
  tags: [container, network, cloud, mitre_credential_access, T1552.005]
```

Tetragon enforcement, for behaviour that must never happen in a namespace:

```yaml
# Kill any process in the namespace that opens files under /etc or /usr/bin for writing.
# Derived from the Tetragon quickstart file_monitoring_enforce.yaml.
apiVersion: cilium.io/v1alpha1
kind: TracingPolicyNamespaced
metadata:
  name: deny-system-dir-writes
  namespace: payments
spec:
  kprobes:
    - call: 'security_file_permission'
      syscall: false
      return: true
      args:
        - index: 0
          type: 'file' # struct file *: gives the path
        - index: 1
          type: 'int' # MAY_WRITE = 0x02, MAY_READ = 0x04
      returnArg:
        index: 0
        type: 'int'
      selectors:
        - matchArgs:
            - index: 0
              operator: 'Prefix'
              values: ['/etc', '/usr/bin', '/usr/sbin', '/usr/lib']
            - index: 1
              operator: 'Equal'
              values: ['2']
          matchActions:
            - action: Sigkill
```

Start every enforcement policy in observe mode (omit `matchActions`) and review events for a
release cycle; a `Sigkill` on a legitimate path is an outage.

## 12. Managed clusters: EKS, AKS, GKE

| Control                  | EKS                                                                           | AKS                                                                          | GKE                                                 |
| ------------------------ | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------- |
| Pod → cloud identity     | EKS Pod Identity (or IRSA)                                                    | Workload identity (federated credential)                                     | Workload Identity Federation for GKE                |
| API endpoint             | Private endpoint; public disabled or CIDR-restricted                          | Private cluster or authorised IP ranges                                      | Private endpoint / authorised networks              |
| Human access             | Access entries mapped to IAM Identity Center roles (not `aws-auth` ConfigMap) | Entra ID integration with Azure RBAC for Kubernetes; local accounts disabled | Google groups for RBAC; IAM                         |
| Control-plane logs       | Enable `api`, `audit`, `authenticator` log types                              | Diagnostic settings: `kube-audit-admin`, `guard`                             | Cloud Audit Logs (on by default for admin activity) |
| Node metadata protection | IMDSv2, hop limit 1 when pods use Pod Identity                                | Block IMDS egress via NetworkPolicy                                          | Workload Identity metadata server                   |
| CIS profile              | CIS EKS Benchmark 2.0.0                                                       | CIS AKS Benchmark 2.0.0                                                      | Provider guidance + CIS Kubernetes                  |

## 13. Linting manifests in CI

The skill ships [`scripts/k8s_manifest_lint.py`](../scripts/k8s_manifest_lint.py)
(standard-library Python 3.11+). It checks every PodSpec — Pod, Deployment, StatefulSet,
DaemonSet, ReplicaSet, Job, CronJob — against the restricted Pod Security Standard and
adds checks PSA does not make (read-only root filesystem, memory limits, token automount,
digest pinning, literal secrets in env, user namespaces).

```bash
# Rendered manifests (multi-document files produce concatenated JSON objects; both are accepted)
kubectl create --dry-run=client -o json -f k8s/ | python3 scripts/k8s_manifest_lint.py -
helm template ./chart | kubectl create --dry-run=client -o json -f - | python3 scripts/k8s_manifest_lint.py - --fail-on high

# Live cluster
kubectl get deploy,sts,ds,job,cronjob,pod -A -o json > live.json
python3 scripts/k8s_manifest_lint.py live.json --min-severity medium --json > findings.json
```

```text
CRITICAL host-namespace-hostNetwork Pod/payments/bad [-] hostNetwork: true shares a node namespace with the pod
CRITICAL hostpath-volume            Pod/payments/bad [-] volume 'host' mounts host path '/'
CRITICAL privileged                 Pod/payments/bad [app] privileged: true disables almost all isolation
HIGH     capabilities-drop-all      Pod/payments/bad [app] capabilities.drop must include "ALL"
HIGH     privilege-escalation       Pod/payments/bad [app] allowPrivilegeEscalation must be false
...
summary: critical=3, high=4, medium=4, low=1
```

Exit codes: `0` clean at the chosen `--fail-on` level, `1` findings at or above it, `2`
input or usage error. It is a pre-merge gate, not a replacement for admission control: the
cluster must still enforce PSA and the admission policies above.
