# Cloud Baselines

Reference material for the `cloud-native-security-expert` skill. See [SKILL.md](../SKILL.md).

Per-provider guardrail checklists. Each item says **what**, **where it is enforced**
(organisation, account/subscription/project, or resource) and **how to verify**. Apply
organisation-level guardrails first: they bind every account created later, including the
ones nobody told you about.

Policies below are starting points — test every deny policy on a sandbox OU, management group
or folder before attaching it to production, because a broken guardrail locks out every
principal beneath it.

## Contents

1. [Common structure](#1-common-structure)
2. [AWS](#2-aws)
3. [Azure](#3-azure)
4. [Google Cloud](#4-google-cloud)
5. [Verification cadence](#5-verification-cadence)

---

## 1. Common structure

| Concern                  | AWS                                                   | Azure                                                                           | GCP                                                          |
| ------------------------ | ----------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Isolation unit           | Account                                               | Subscription                                                                    | Project                                                      |
| Hierarchy                | Organization → OUs                                    | Tenant root → management groups                                                 | Organisation → folders                                       |
| Dedicated security units | Log archive account, security tooling (audit) account | Management/connectivity/security subscriptions (landing zone)                   | Logging project, security project                            |
| Human identity           | IAM Identity Center federated to the IdP              | Entra ID                                                                        | Cloud Identity / Workspace, or workforce identity federation |
| Break-glass              | Root (centrally managed), one sealed role             | Two cloud-only break-glass accounts excluded from Conditional Access, monitored | Super admin accounts, hardware keys, monitored               |

Minimum OU/folder layout: **Security**, **Infrastructure**, **Workloads/Prod**,
**Workloads/Non-prod**, **Sandbox**, **Suspended** (deny-all, for accounts being closed).

---

## 2. AWS

### 2.1 Identity and root

| ✓   | Control                                                                              | How                                                                                                                                                                                                                                                                           |
| --- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ☐   | No IAM users for humans; IAM Identity Center with IdP federation and MFA             | Identity Center; IAM credential report shows no console users                                                                                                                                                                                                                 |
| ☐   | Centralised root access: member accounts have no root credentials                    | `aws organizations enable-aws-service-access --service-principal iam.amazonaws.com`, then `aws iam enable-organizations-root-credentials-management` and `aws iam enable-organizations-root-sessions`; delete member root credentials                                         |
| ☐   | Management account root: hardware MFA, no access keys, used only for break-glass     | Credential report; alarm on root sign-in                                                                                                                                                                                                                                      |
| ☐   | Privileged permission sets require approval / are time-bound                         | Identity Center + your access-request workflow                                                                                                                                                                                                                                |
| ☐   | IAM Access Analyzer: external access (org zone of trust) and unused access analysers | `aws accessanalyzer create-analyzer --analyzer-name org-external --type ORGANIZATION`; `aws accessanalyzer create-analyzer --analyzer-name org-unused --type ORGANIZATION_UNUSED_ACCESS --configuration '{"unusedAccess":{"unusedAccessAge":90}}'` (from the delegated admin) |
| ☐   | Permission boundaries on roles that developers may create                            | Boundary policy + SCP denying `iam:CreateRole` without `iam:PermissionsBoundary`                                                                                                                                                                                              |

### 2.2 Service control policies (identity guardrails)

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DenyRootUserActions",
      "Effect": "Deny",
      "Action": "*",
      "Resource": "*",
      "Condition": {
        "StringLike": { "aws:PrincipalArn": "arn:aws:iam::*:root" }
      }
    },
    {
      "Sid": "ProtectSecurityTelemetry",
      "Effect": "Deny",
      "Action": [
        "cloudtrail:StopLogging",
        "cloudtrail:DeleteTrail",
        "cloudtrail:UpdateTrail",
        "cloudtrail:PutEventSelectors",
        "guardduty:DeleteDetector",
        "guardduty:DisassociateFromAdministratorAccount",
        "guardduty:UpdateDetector",
        "config:StopConfigurationRecorder",
        "config:DeleteConfigurationRecorder",
        "config:DeleteDeliveryChannel",
        "access-analyzer:DeleteAnalyzer",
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
      "Sid": "DenyCredentialsDeliveredByIMDSv1",
      "Effect": "Deny",
      "Action": "*",
      "Resource": "*",
      "Condition": { "NumericLessThan": { "ec2:RoleDelivery": "2.0" } }
    },
    {
      "Sid": "RequireIMDSv2AtLaunch",
      "Effect": "Deny",
      "Action": "ec2:RunInstances",
      "Resource": "arn:aws:ec2:*:*:instance/*",
      "Condition": {
        "StringNotEquals": { "ec2:MetadataHttpTokens": "required" }
      }
    },
    {
      "Sid": "DenyIAMUserAccessKeys",
      "Effect": "Deny",
      "Action": [
        "iam:CreateAccessKey",
        "iam:CreateUser",
        "iam:CreateLoginProfile"
      ],
      "Resource": "*",
      "Condition": {
        "ArnNotLike": {
          "aws:PrincipalARN": "arn:aws:iam::*:role/SecurityBreakGlass"
        }
      }
    }
  ]
}
```

Region restriction — the `NotAction` list must exempt global services, or IAM, STS and
billing break. Start from the AWS documentation example and extend it for the global
services you use:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DenyOutsideApprovedRegions",
      "Effect": "Deny",
      "NotAction": [
        "iam:*",
        "organizations:*",
        "sts:*",
        "support:*",
        "account:*",
        "budgets:*",
        "ce:*",
        "cloudfront:*",
        "route53:*",
        "route53domains:*",
        "waf:*",
        "wafv2:*",
        "shield:*",
        "globalaccelerator:*",
        "health:*",
        "trustedadvisor:*",
        "sso:*",
        "identitystore:*"
      ],
      "Resource": "*",
      "Condition": {
        "StringNotEquals": {
          "aws:RequestedRegion": ["eu-west-3", "eu-central-1"]
        },
        "ArnNotLike": {
          "aws:PrincipalARN": "arn:aws:iam::*:role/SecurityBreakGlass"
        }
      }
    }
  ]
}
```

### 2.3 Resource control policies (data perimeter)

RCPs cap who can reach resources in your organisation, whatever a bucket or key policy says.
Effect must be `Deny` and `Principal` must be `"*"`. This follows the AWS
data-perimeter `EnforceOrgIdentities` pattern:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "EnforceOrgIdentities",
      "Effect": "Deny",
      "Principal": "*",
      "Action": [
        "s3:*",
        "sts:AssumeRole",
        "kms:*",
        "sqs:*",
        "secretsmanager:*"
      ],
      "Resource": "*",
      "Condition": {
        "StringNotEqualsIfExists": {
          "aws:PrincipalOrgID": "o-exampleorgid",
          "aws:ResourceTag/dp:exclude:identity": "true"
        },
        "BoolIfExists": { "aws:PrincipalIsAWSService": "false" }
      }
    },
    {
      "Sid": "EnforceSecureTransport",
      "Effect": "Deny",
      "Principal": "*",
      "Action": ["s3:*", "sqs:*", "kms:*", "secretsmanager:*", "sts:*"],
      "Resource": "*",
      "Condition": { "BoolIfExists": { "aws:SecureTransport": "false" } }
    }
  ]
}
```

Before attaching: list legitimate third-party principals (vendors, partner accounts, CloudFront
OAC is covered by the service-principal exemption) and add them via `aws:PrincipalAccount`
exceptions, as in the upstream examples. Use IAM Access Analyzer external-access findings to
discover them.

### 2.4 Declarative policies (EC2 configuration)

Declarative policies set and lock account attributes across accounts and Regions; they cannot
be overridden inside the account:

```json
{
  "ec2_attributes": {
    "instance_metadata_defaults": {
      "http_tokens": { "@@assign": "required" },
      "http_put_response_hop_limit": { "@@assign": "2" },
      "http_endpoint": { "@@assign": "enabled" },
      "http_tokens_enforced": { "@@assign": "enabled" }
    },
    "snapshot_block_public_access": {
      "state": { "@@assign": "block_all_sharing" }
    },
    "image_block_public_access": {
      "state": { "@@assign": "block_new_sharing" }
    },
    "serial_console_access": {
      "status": { "@@assign": "disabled" }
    }
  }
}
```

Hop limit 2 is the AWS recommendation when containers run on the instance and need IMDS; for
EKS nodes where pods use Pod Identity and must **not** reach node credentials, set 1 in the
node launch template.

### 2.5 Logging and detection

| ✓   | Control                                                                                                                 | How                                                                                                                                                                                                                                                                                 |
| --- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ☐   | Organisation trail, all Regions, log file validation, KMS, delivered to the log-archive account bucket with Object Lock | `aws cloudtrail create-trail --name org-trail --s3-bucket-name org-trail-logs-111122223333 --is-organization-trail --is-multi-region-trail --enable-log-file-validation --kms-key-id arn:aws:kms:eu-west-3:111122223333:key/…` then `aws cloudtrail start-logging --name org-trail` |
| ☐   | Data events for sensitive S3 buckets and Lambda                                                                         | Advanced event selectors on the org trail (cost-aware)                                                                                                                                                                                                                              |
| ☐   | GuardDuty org-wide with auto-enable, including runtime and EKS protection plans                                         | `aws guardduty enable-organization-admin-account --admin-account-id 222233334444`; from the admin: `aws guardduty update-organization-configuration --detector-id <id> --auto-enable-organization-members ALL`                                                                      |
| ☐   | AWS Config recorder in every account/Region, aggregated                                                                 | Config aggregator in the audit account                                                                                                                                                                                                                                              |
| ☐   | Security Hub (and Security Hub CSPM standards: AWS FSBP, CIS AWS Foundations) aggregated in the audit account           | Delegated administrator; central configuration                                                                                                                                                                                                                                      |
| ☐   | VPC flow logs on all VPCs (at least REJECT, ideally ALL)                                                                | Org-wide via Config rule / IaC module                                                                                                                                                                                                                                               |
| ☐   | Alarms: root sign-in, CloudTrail/GuardDuty changes, SCP changes, IAM user or key creation                               | EventBridge rules in the audit account                                                                                                                                                                                                                                              |

### 2.6 Data, network, compute

| ✓   | Control                                                                                                     | How                                                                                                                                                                                                       |
| --- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ☐   | S3 Block Public Access at account level in every account                                                    | `aws s3control put-public-access-block --account-id 111122223333 --public-access-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true`              |
| ☐   | EBS encryption by default, every Region                                                                     | `aws ec2 enable-ebs-encryption-by-default --region eu-west-3`                                                                                                                                             |
| ☐   | KMS key policies: separate key administrators from key users; no `kms:*` to account root without conditions | Access Analyzer; key policy review                                                                                                                                                                        |
| ☐   | IMDSv2 default + enforcement per Region (or declarative policy)                                             | `aws ec2 modify-instance-metadata-defaults --http-tokens required --http-tokens-enforced enabled`                                                                                                         |
| ☐   | No security group allowing 0.0.0.0/0 to admin ports (22, 3389, databases)                                   | Config managed rules; SSM Session Manager instead of SSH                                                                                                                                                  |
| ☐   | EKS: private endpoint, access entries (not `aws-auth`), control-plane logging, Pod Identity                 | `aws eks update-cluster-config --resources-vpc-config endpointPrivateAccess=true,endpointPublicAccess=false`; `--logging '{"clusterLogging":[{"types":["api","audit","authenticator"],"enabled":true}]}'` |

---

## 3. Azure

### 3.1 Identity

| ✓   | Control                                                                                                                                                                                    | How                                                                                                            |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| ☐   | Phishing-resistant MFA (FIDO2/passkeys, certificate-based) for all privileged roles via Conditional Access authentication strengths                                                        | Conditional Access policy targeting directory roles                                                            |
| ☐   | Legacy authentication blocked                                                                                                                                                              | Conditional Access "block legacy authentication"                                                               |
| ☐   | Mandatory MFA for Azure Resource Manager in effect — phase 1 (portal) and phase 2 (CLI, PowerShell, IaC, REST create/update/delete; from 1 Oct 2025, postponable to 1 Jul 2026)            | Migrate user accounts used as service accounts to managed identities or workload identities before enforcement |
| ☐   | Privileged Identity Management: Entra roles and Azure resource roles **eligible**, with approval, justification and maximum duration; no permanent Global Administrator except break-glass | PIM role settings; access reviews                                                                              |
| ☐   | Two break-glass accounts: cloud-only, FIDO2, excluded from Conditional Access, sign-in alerted                                                                                             | Entra sign-in log alert rule                                                                                   |
| ☐   | Workload identities: managed identities for Azure compute; federated credentials for CI and Kubernetes; no client secrets                                                                  | Entra app registrations report: secrets and certificate expiry                                                 |
| ☐   | Guest access restricted; cross-tenant access settings reviewed                                                                                                                             | External Identities settings                                                                                   |

### 3.2 Guardrails: management groups and Azure Policy

Assign policy initiatives at the management group so new subscriptions inherit them:

| Policy intent                                                                               | Effect            |
| ------------------------------------------------------------------------------------------- | ----------------- |
| Allowed locations                                                                           | Deny              |
| Storage accounts: disable public blob access and shared-key access; require secure transfer | Deny              |
| Key Vault: RBAC authorisation, soft delete and purge protection                             | Deny / Audit      |
| No public IPs on NICs in workload landing zones                                             | Deny              |
| Diagnostic settings for Activity Log and resource logs to the central workspace             | DeployIfNotExists |
| Microsoft Defender for Cloud plans enabled                                                  | DeployIfNotExists |
| AKS: Azure Policy add-on with pod security baseline/restricted initiative                   | Audit → Deny      |

```bash
# Example remediation on an existing storage account
az storage account update --name stpayments --resource-group rg-payments \
  --allow-blob-public-access false --allow-shared-key-access false --min-tls-version TLS1_2
```

### 3.3 Logging and detection

| ✓   | Control                                                                                                                                   | How                                                                                                                                                                                                                                                                                                                                         |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ☐   | Activity Log of every subscription to the central Log Analytics workspace (and immutable storage for retention)                           | Azure Policy DeployIfNotExists, or `az monitor diagnostic-settings subscription create --name to-central --location westeurope --workspace <workspace-resource-id> --logs '[{"category":"Administrative","enabled":true},{"category":"Security","enabled":true},{"category":"Policy","enabled":true},{"category":"Alert","enabled":true}]'` |
| ☐   | Entra ID logs: AuditLogs, SignInLogs, NonInteractiveUserSignInLogs, ServicePrincipalSignInLogs, ManagedIdentitySignInLogs, plus risk logs | Entra admin centre → Monitoring & health → Diagnostic settings (IaC: `microsoft.aadiam/diagnosticSettings`)                                                                                                                                                                                                                                 |
| ☐   | Microsoft Defender for Cloud: CSPM plan and workload plans (Servers, Containers, Storage, Key Vault) on production                        | Policy-driven enablement                                                                                                                                                                                                                                                                                                                    |
| ☐   | Resource logs for Key Vault, storage, AKS (`kube-audit-admin`, `guard`)                                                                   | Diagnostic settings via policy                                                                                                                                                                                                                                                                                                              |
| ☐   | Network: VNet flow logs (NSG flow logs are being retired)                                                                                 | Network Watcher                                                                                                                                                                                                                                                                                                                             |
| ☐   | Alerts: PIM activation of Global Administrator, break-glass sign-in, Conditional Access policy change, diagnostic setting deletion        | Log Analytics alert rules / Sentinel analytics                                                                                                                                                                                                                                                                                              |

### 3.4 Compute and AKS

| ✓   | Control                                                                                                                                          | How                                                                    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| ☐   | VMs: no public management ports; Azure Bastion or JIT VM access                                                                                  | Defender for Servers JIT                                               |
| ☐   | Pods do not reach IMDS unless required: NetworkPolicy egress deny to `169.254.169.254/32`                                                        | Cluster network policy engine                                          |
| ☐   | AKS: Entra integration with Azure RBAC, local accounts disabled, private cluster or authorised IP ranges, workload identity, KMS etcd encryption | `az aks update --disable-local-accounts`; cluster configuration review |

---

## 4. Google Cloud

### 4.1 Identity

| ✓   | Control                                                                                          | How                                                                                                 |
| --- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| ☐   | Super admins: few, hardware security keys, not used for daily work                               | Admin console; 2SV enforcement with security keys                                                   |
| ☐   | Groups (not users) in IAM bindings; no basic roles (`roles/owner`, `roles/editor`) in production | IAM recommender; policy analyser                                                                    |
| ☐   | No user-managed service-account keys; workload identity federation for CI and external workloads | Org policies below; `gcloud iam service-accounts keys list` per SA returns only Google-managed keys |
| ☐   | Privileged access just-in-time (Privileged Access Manager)                                       | PAM entitlements with approval                                                                      |
| ☐   | Principal Access Boundary policies to limit which resources a principal set can reach            | PAB policy + binding at the organisation                                                            |

### 4.2 Organisation policies

Organisations created on or after 3 May 2024 receive a secure-by-default set (service-account
key creation and upload disabled, no automatic Editor grant to default service accounts,
domain-restricted sharing, uniform bucket-level access, Essential Contacts domain restriction,
protocol-forwarding restriction). Older organisations must set them explicitly — check:

```bash
gcloud org-policies list --organization=ORG_ID
```

Baseline, applied at the organisation (boolean constraints shown; list constraints such as
`iam.allowedPolicyMemberDomains` take customer IDs):

```yaml
# disable-sa-keys.yaml — apply with: gcloud org-policies set-policy disable-sa-keys.yaml
name: organizations/ORG_ID/policies/iam.managed.disableServiceAccountKeyCreation
spec:
  rules:
    - enforce: true
```

| Constraint                                                                           | Purpose                                               |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| `iam.managed.disableServiceAccountKeyCreation`, `iam.disableServiceAccountKeyUpload` | No long-lived SA keys                                 |
| `iam.automaticIamGrantsForDefaultServiceAccounts`                                    | Default SAs do not get Editor                         |
| `iam.allowedPolicyMemberDomains`                                                     | Only your Cloud Identity customer IDs in IAM policies |
| `storage.uniformBucketLevelAccess`, `storage.publicAccessPrevention`                 | No ACL sprawl, no public buckets                      |
| `compute.requireOsLogin`                                                             | SSH via IAM, not project metadata keys                |
| `compute.vmExternalIpAccess` (deny all, or allow-list)                               | No public IPs on VMs                                  |
| `compute.skipDefaultNetworkCreation`                                                 | No permissive default VPC in new projects             |
| `sql.restrictPublicIp`                                                               | No public Cloud SQL                                   |
| `gcp.resourceLocations`                                                              | Data residency                                        |
| `compute.requireShieldedVm`                                                          | Secure boot, vTPM, integrity monitoring               |

### 4.3 Logging and detection

Admin Activity audit logs are always on. **Data Access logs are off by default** (except
BigQuery); enable them for sensitive services at the organisation, aware of the volume:

```json
{
  "auditConfigs": [
    {
      "service": "allServices",
      "auditLogConfigs": [
        { "logType": "ADMIN_READ" },
        { "logType": "DATA_READ" },
        { "logType": "DATA_WRITE" }
      ]
    }
  ]
}
```

Merge this block into the organisation IAM policy
(`gcloud organizations get-iam-policy ORG_ID --format=json > policy.json`, edit,
`gcloud organizations set-iam-policy ORG_ID policy.json`) — keep the `etag` so a concurrent
change is not overwritten. Scope `service` to specific APIs if `allServices` is too costly.

```bash
# Aggregated sink: every project's audit logs into a locked bucket in the logging project
gcloud logging sinks create org-audit-sink \
  storage.googleapis.com/org-audit-logs-example \
  --organization=ORG_ID --include-children \
  --log-filter='logName:"cloudaudit.googleapis.com"'
# Grant the sink's writer identity (printed by the command) roles/storage.objectCreator on the bucket,
# and set a locked retention policy on the bucket.
```

| ✓   | Control                                                                                               | How                                      |
| --- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| ☐   | Security Command Center at organisation level (posture, threat detection, container threat detection) | SCC activation                           |
| ☐   | VPC flow logs and firewall rules logging on production subnets                                        | Subnet configuration                     |
| ☐   | Alerts: org policy changes, IAM policy changes on org/folders, SA key creation, sink deletion         | Log-based alerts in the security project |

### 4.4 Network, data, GKE

| ✓   | Control                                                                                                                                                                           | How                                                                |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| ☐   | VPC Service Controls perimeters around projects holding sensitive data                                                                                                            | Access Context Manager perimeter, dry-run first                    |
| ☐   | CMEK for sensitive data stores where key control or crypto-shredding is required                                                                                                  | Cloud KMS; org policy `gcp.restrictNonCmekServices` where mandated |
| ☐   | GKE: private nodes and endpoint (or authorised networks), Workload Identity Federation, Shielded nodes, application-layer secrets encryption, Binary Authorization for production | Cluster configuration review                                       |

---

## 5. Verification cadence

| When                     | What                                                                                                                          |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| Every pull request       | IaC scan (Trivy config, Checkov on plan), manifest lint, policy unit tests                                                    |
| Daily                    | CSPM findings triaged by owner; new external-access findings reviewed                                                         |
| Monthly                  | Unused access and dormant identities; break-glass test (sign-in works, alert fires)                                           |
| Quarterly                | Guardrail regression tests: attempt each denied action from a sandbox account and confirm denial; restore test of log archive |
| On every cluster upgrade | kube-bench, PSA `enforce-version` review, admission policy tests                                                              |
| Annually                 | Re-baseline against the current CIS Foundations Benchmarks for each provider                                                  |
