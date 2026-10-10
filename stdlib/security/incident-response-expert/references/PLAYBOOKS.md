# Incident Playbooks

Reference material for the `incident-response-expert` skill. See [SKILL.md](../SKILL.md).

Each playbook follows the same shape so responders can run it under stress: **trigger →
default severity → first 15 minutes → scope → evict → recover → notification check → done
when**. Adapt identifiers, tool names and authorities to your environment during preparation,
not during the incident.

## Contents

1. [Ransomware](#1-ransomware)
2. [Business Email Compromise (BEC)](#2-business-email-compromise-bec)
3. [Credential or Secret Leak](#3-credential-or-secret-leak)
4. [Cloud Access-Key / Role Compromise (AWS example)](#4-cloud-access-key--role-compromise-aws-example)
5. [Supply-Chain Package Compromise](#5-supply-chain-package-compromise)
6. [Insider Threat](#6-insider-threat)
7. [Playbook Hygiene](#playbook-hygiene)

---

## 1. Ransomware

**Trigger**: EDR ransomware detection, mass file renames/extensions, ransom notes, shadow-copy
deletion (`vssadmin delete shadows`, `wmic shadowcopy delete`), backup jobs failing, leak-site
post naming the organisation.

**Default severity**: SEV1.

### First 15 minutes

1. IC declares; move to the **out-of-band** channel (assume AD/IdP and mail are compromised).
2. Network-contain affected hosts via EDR — **do not power off**. If EDR is down, pull the
   network (switch port, hypervisor vNIC), not the power.
3. Protect what is not yet encrypted: disconnect backup repositories and storage replication,
   disable the backup service accounts, snapshot critical cloud volumes.
4. Capture memory on one or two encrypting hosts (keys and the binary are sometimes recoverable).
5. Photograph/save the ransom note, extension and a sample encrypted file + its original if
   available — needed for strain identification and No More Ransom.

### Scope

- Patient zero and initial access: VPN/edge appliance logs (unpatched appliances are a leading
  vector), RDP exposure, phishing, valid accounts bought from initial-access brokers.
- Lateral movement: `4624` logon type 3/10 from unusual sources, PsExec/remote service creation
  (`7045`), WMI, scheduled tasks (`4698`), RMM tools (AnyDesk, ScreenConnect…) installed recently.
- **Exfiltration before encryption**: large outbound transfers, rclone/MEGA/WinSCP/restic usage,
  cloud-storage uploads. This decides whether it is also a data breach.
- Domain dominance: new domain admins (`4728`, `4732`, `4756`), GPO changes used for
  deployment, DCSync (`4662` with replication GUIDs from non-DC accounts).

### Evict

- Reset all privileged accounts and service accounts; reset `krbtgt` **twice**, allowing AD
  replication between resets; revoke cloud IdP sessions if hybrid.
- Remove persistence found (services, tasks, GPOs, RMM, web shells, new accounts).
- Block attacker infrastructure (IPs, domains, tunnelling services) at egress.
- Patch or isolate the initial-access vector before any reconnection.

### Recover

- Decide restore points from forensic dwell time, not from "last night".
- Rebuild identity first (clean DCs or restored DC from a verified pre-intrusion backup in an
  isolated network), then core infrastructure, then business applications by priority.
- Reimage endpoints; do not "decrypt and continue" on compromised OS installs.
- Validate restored data integrity; monitor at heightened sensitivity for ≥ 30 days.

### Notification check

- GDPR Art. 33 if personal data was encrypted (availability breach) or exfiltrated
  (confidentiality breach) — encryption without a backup is itself a breach.
- NIS2 / DORA / sector regulators per entity type; CERT-FR (ANSSI) for significant incidents.
- **France**: complaint within 72 h of awareness for cyber-insurance indemnity (Code des
  assurances L12-10-1); insurer hotline; cybermalveillance.gouv.fr / 17Cyber for SMEs.
- Payment discussion (if any) only with legal, insurer, law enforcement and sanctions screening.

**Done when**: initial access closed, all known persistence removed, identity rebuilt or
credentials fully reset, business services restored from verified clean sources, notifications
filed, review scheduled.

---

## 2. Business Email Compromise (BEC)

**Trigger**: customer or supplier reports changed bank details, finance receives an unusual
payment request, user reports MFA prompts they did not initiate, impossible-travel alert,
inbox rule alert.

**Default severity**: SEV2 (SEV1 if payment sent or executive mailbox compromised).

### First 15 minutes

1. If a payment was sent: finance contacts the bank **immediately** to request a recall —
   recovery odds fall sharply after the first day. File a police report.
2. Export sign-in and mailbox audit logs for the account (retention is short).
3. Do **not** yet delete rules — capture them first.

### Scope (Microsoft 365 / Entra, KQL in Sentinel or Defender advanced hunting)

```kql
// Sign-ins for the user: look for new ASN/IP after a legitimate MFA, device-code use
SigninLogs
| where TimeGenerated > ago(30d)
| where UserPrincipalName =~ "victim@contoso.com"
| project TimeGenerated, IPAddress, AutonomousSystemNumber, Location, AppDisplayName,
          ClientAppUsed, AuthenticationProtocol, AuthenticationRequirement,
          ResultType, UserAgent, ConditionalAccessStatus
| order by TimeGenerated asc
```

```kql
// Inbox rule and forwarding changes
OfficeActivity
| where TimeGenerated > ago(30d)
| where Operation in ("New-InboxRule", "Set-InboxRule", "UpdateInboxRules", "Set-Mailbox")
| where UserId =~ "victim@contoso.com"
| project TimeGenerated, Operation, ClientIP, Parameters
```

```kql
// OAuth consents that may give the attacker persistent mailbox access
AuditLogs
| where TimeGenerated > ago(30d)
| where OperationName == "Consent to application"
| project TimeGenerated, InitiatedBy, TargetResources
```

- Pivot on attacker IPs/ASNs across **all** users — BEC campaigns rarely stop at one mailbox.
- Search sent items and `MailItemsAccessed` for what the attacker read (needs audit logging
  that records it) — this drives the GDPR assessment.

### Evict (all in one window)

```powershell
# Microsoft Graph PowerShell + Exchange Online PowerShell
Connect-MgGraph -Scopes "User.Read.All","User.RevokeSessions.All","UserAuthenticationMethod.ReadWrite.All"
Connect-ExchangeOnline

$upn = "victim@contoso.com"
Get-InboxRule -Mailbox $upn | Format-List Name, Enabled, From, SubjectContainsWords, ForwardTo, RedirectTo, DeleteMessage, MoveToFolder
Get-InboxRule -Mailbox $upn | Export-Clixml ".\IR-2026-0042-inboxrules.xml"     # preserve first
Get-InboxRule -Mailbox $upn | Where-Object { $_.ForwardTo -or $_.RedirectTo -or $_.DeleteMessage } |
    Remove-InboxRule -Confirm:$false
Set-Mailbox -Identity $upn -ForwardingSmtpAddress $null -DeliverToMailboxAndForward $false

$user = Get-MgUser -UserId $upn
Revoke-MgUserSignInSession -UserId $user.Id          # invalidates refresh tokens and session cookies
Get-MgUserAuthenticationMethod -UserId $user.Id      # remove any method the attacker registered
```

Then: reset the password, remove attacker-registered MFA methods/devices, remove malicious OAuth
grants (`Get-MgOauth2PermissionGrant` / `Remove-MgOauth2PermissionGrant`), require
phishing-resistant MFA for the account.

### Recover and prevent

- Out-of-band verification (known phone number) for any bank-detail change — a process control,
  not a technical one.
- Conditional Access: phishing-resistant MFA for finance and executives, token protection where
  supported, block device-code flow where unused, restrict user consent to verified publishers.

### Notification check

GDPR if mailbox contents with personal data were accessed (usually yes); counterparties whose
data or payments were affected; bank and police for fraud.

**Done when**: attacker sessions and grants revoked across all affected users, payments recalled
or loss quantified, counterparties warned, controls changed.

---

## 3. Credential or Secret Leak

**Trigger**: secret-scanning alert (GitHub push protection bypass, GitGuardian, provider
notification), key found in a public repo, paste site, container image, CI log or infostealer
log dump.

**Default severity**: SEV3; SEV2 if production or privileged; SEV1 if evidence of use.

1. **Rotate first, investigate second.** Assume compromise from the first exposure time (the
   commit date, not the discovery date). Issue a new credential, deploy it, then **revoke** the
   old one — replacement without revocation leaves it valid.
2. **Determine the exposure window**: `git log -S '<key prefix>' --all` for first commit; image
   build dates; log retention of CI.
3. **Audit use** over the whole window in the provider's logs (CloudTrail, Stripe/Twilio/Slack
   access logs, database audit). Look for use from IPs outside your egress ranges.
4. **Assess blast radius**: what the credential could reach, whether data was read.
5. **Then** clean history (`git filter-repo`), purge caches/images, ask the host platform to
   purge cached views if public — knowing forks and clones may persist.
6. **Fix the cause**: pre-commit scanning, push protection, workload identity instead of static
   keys (see the [OWASP Secrets Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html)).

**Done when**: credential revoked, use audited across the full window, any downstream incident
opened, preventive control added.

---

## 4. Cloud Access-Key / Role Compromise (AWS example)

**Trigger**: GuardDuty finding (e.g. `UnauthorizedAccess:IAMUser/InstanceCredentialExfiltration`),
billing spike, new regions used, `GetCallerIdentity` from unknown IPs, key reported by a scanner.

**Default severity**: SEV2 (SEV1 if `AdministratorAccess`, data access or root).

### First 15 minutes

```bash
# 1. Preserve: what did the key do? (lookup-events = management events, 90 days, per region)
# The reported key ID, set once. In production it is an AKIA-prefixed 20-character value.
COMPROMISED_KEY_ID='<access-key-id-from-the-report>'
for r in $(aws ec2 describe-regions --query 'Regions[].RegionName' --output text); do
  aws cloudtrail lookup-events --region "$r" \
    --lookup-attributes AttributeKey=AccessKeyId,AttributeValue="$COMPROMISED_KEY_ID" \
    --start-time 2026-09-01T00:00:00Z --output json > "ct-$r.json"
done
sha256sum ct-*.json > SHA256SUMS

# 2. Contain the user key (deactivate rather than delete: keeps the ID for evidence)
aws iam update-access-key --user-name ci-deployer \
  --access-key-id "$COMPROMISED_KEY_ID" --status Inactive
```

For **roles** (stolen temporary credentials), revoke every session issued before now — this is
what the console's "Revoke active sessions" does:

```bash
aws iam put-role-policy --role-name app-prod-role --policy-name AWSRevokeOlderSessions \
  --policy-document '{
    "Version": "2012-10-17",
    "Statement": [{
      "Effect": "Deny", "Action": "*", "Resource": "*",
      "Condition": {"DateLessThan": {"aws:TokenIssueTime": "2026-10-08T10:00:00Z"}}
    }]
  }'
```

### Scope

- Data events (S3 `GetObject`, DynamoDB) are **not** in `lookup-events`; query the CloudTrail
  trail in S3/Athena or CloudTrail Lake:

```sql
SELECT eventtime, awsregion, eventsource, eventname, sourceipaddress, useragent,
       errorcode, requestparameters
FROM cloudtrail_logs
-- Substitute the reported key ID (an AKIA-prefixed 20-character value) for the placeholder.
WHERE useridentity.accesskeyid = '<access-key-id-from-the-report>'
  AND eventtime BETWEEN '2026-09-01T00:00:00Z' AND '2026-10-08T23:59:59Z'
ORDER BY eventtime;
```

- Persistence hunt in **every region**: `CreateUser`, `CreateAccessKey`, `CreateLoginProfile`,
  `AttachUserPolicy`, `PutRolePolicy`, `UpdateAssumeRolePolicy` (trust policy backdoor),
  `CreateFunction`, `RunInstances`, `ImportKeyPair`, new IdP/SAML providers, organisation
  changes, `PutBucketPolicy` making data public, `StopLogging`/`DeleteTrail`.

### Evict and recover

Delete attacker-created principals and resources (after evidence capture), restore modified
trust and bucket policies, rotate any secret readable by the compromised identity (Secrets
Manager, SSM Parameter Store), replace static keys with workload identity / IAM roles. Contact
AWS Support for billing relief if abuse (mining) occurred.

**Done when**: all access paths of the identity closed, persistence removed in all regions,
data access quantified, guardrails added (SCPs denying `StopLogging`, region restrictions).

---

## 5. Supply-Chain Package Compromise

**Trigger**: advisory that a dependency version was malicious (e.g. the self-propagating
Shai-Hulud npm worm, Sept and Nov 2025; the `tj-actions/changed-files` GitHub Action
compromise, Mar 2025), or your own package published unexpectedly.

**Default severity**: SEV2; SEV1 if secrets were exfiltrated from CI or your package was
trojanised.

### If you **consumed** a malicious version

1. Identify exposure: lockfiles and SBOMs across repos and images
   (`grep -R '"name-of-pkg"' --include=package-lock.json`, `syft`/`grype` against images),
   CI runs that installed it in the window.
2. Treat every secret available to those builds/hosts as **leaked** — CI tokens, cloud
   credentials, npm/PyPI tokens, SSH keys, `.npmrc`. Run playbook 3 for each.
3. Pin to a known-good version, rebuild from clean runners, redeploy.
4. Hunt for worm behaviour: new repos/workflows created with your tokens, unexpected publishes
   of your own packages, GitHub Actions secrets dumped to logs or exfil endpoints.

### If **your** package was compromised

1. Revoke publish credentials (npm tokens, PyPI API tokens, trusted-publisher configuration),
   enforce 2FA, review maintainers.
2. Deprecate or yank the malicious versions (`npm deprecate pkg@x.y.z "compromised"`, PyPI yank)
   and contact the registry security team for removal.
3. Publish a fixed version via trusted publishing with provenance; publish an advisory (GHSA)
   with affected versions and IOCs.
4. Under the **CRA** (from 11 Sept 2026), manufacturers must report actively exploited
   vulnerabilities and severe incidents affecting their products (24 h / 72 h / final).

Prevention: dependency cooldowns (npm `min-release-age`, pnpm `minimumReleaseAge`, Renovate
`minimumReleaseAge`), GitHub Actions pinned by full commit SHA, workflow-level
`permissions: {}` with per-job grants, and trusted publishing (OIDC) instead of long-lived
registry tokens ([SLSA v1.2](https://slsa.dev/spec/v1.2/)).

---

## 6. Insider Threat

**Trigger**: DLP alert, mass download before resignation, access outside role, HR or
whistle-blower report, sabotage indicators.

**Default severity**: SEV2, handled with a **restricted** need-to-know group.

1. **Legal and HR first.** Employment law, works-council obligations (France: CSE information on
   monitoring tools) and proportionality (GDPR, CNIL guidance on employee monitoring) constrain
   what you may collect. Covert monitoring is rarely lawful.
2. **Preserve quietly**: snapshot mailbox and cloud-drive audit logs, endpoint triage via
   existing EDR, badge logs — without visible changes that alert the subject.
3. **Scope**: data accessed and exfiltrated (USB, personal cloud, personal email, print),
   privileged changes, time bombs or scheduled jobs.
4. **Contain at the HR moment**: disable accounts and sessions at the exact time of the
   HR conversation; collect devices with chain of custody.
5. **Recover**: rotate shared secrets the person knew; review their code commits and
   infrastructure changes; legal action (injunction, data return) if required.

Notification check: GDPR if personal data was taken; contracts with clients; trade-secret
protection (EU Directive 2016/943) needs evidence of reasonable protective measures.

---

## Playbook Hygiene

- **Version-control playbooks** next to detections; every incident review updates at least one.
- **Pre-authorise containment actions** per severity so the on-call engineer does not wait for
  approval to isolate a host or deactivate a key.
- **Test the commands** in a tabletop or purple-team exercise; a playbook whose commands have
  never run fails during the incident.
- **Keep an out-of-band copy** (printed or in a separate tenant) — the wiki may be encrypted.
