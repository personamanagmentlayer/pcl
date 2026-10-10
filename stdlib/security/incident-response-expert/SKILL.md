---
name: incident-response-expert
version: 2.0.0
description: >-
  Runs and prepares security incident response: NIST SP 800-61r3 on CSF 2.0, severity and
  roles, first-hour triage, containment decisions, evidence collection in order of
  volatility, cloud and identity incidents, ransomware, crisis communications, regulatory
  clocks and blameless post-incident review. Use
  when the user mentions an incident, breach, compromise, ransomware, BEC, token theft, OAuth
  consent phishing, leaked keys, IR plan, playbook, CSIRT, incident commander, war room,
  forensics, memory dump, AVML, LiME, Velociraptor, KAPE, UAC, chain of custody, CloudTrail,
  Entra sign-in logs, NIST 800-61, RFC 3227, CERT-FR, ANSSI, GDPR 72h, NIS2 24h, DORA major
  incident, CRA reporting, MTTD or MTTR, or when the task involves writing an IR plan,
  triaging an alert, containing an attack or drafting a post-mortem. Use it even when the
  word incident is not said but something looks compromised.
category: security
license: Apache-2.0
tags:
  [
    incident-response,
    forensics,
    dfir,
    nist-800-61r3,
    csf-2,
    ransomware,
    bec,
    cloud-forensics,
    chain-of-custody,
    breach-notification,
    nis2,
    dora,
    postmortem,
  ]
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(python3:*, sha256sum:*, aws:*, az:*, gcloud:*, kubectl:*, jq:*, avml:*, velociraptor:*, log2timeline.py:*, psort.py:*, hayabusa:*, chainsaw:*, vol:*, git:*)
  - Grep
  - Glob
metadata:
  author: PCL Standard Library
  complexity: advanced
  updated: 2026-10
---

# Incident Response Expert

Most incidents are lost in the first hour, not in the forensics lab: the responder
reboots the box (memory gone), rotates one key but not the session tokens (attacker still
in), or tips off the adversary by deleting their mailbox rule before scoping. Incident
response is a **decision discipline under time pressure** — who decides, what we preserve,
what we cut, and which legal clock started ticking — and the technical work only pays off
when that discipline is in place before the incident.

| Standards baseline (2026-10)    | Version used here                                                                                 |
| ------------------------------- | ------------------------------------------------------------------------------------------------- |
| NIST incident response guidance | SP 800-61 Rev. 3 (Apr 2025) — Rev. 2 withdrawn                                                    |
| NIST Cybersecurity Framework    | CSF 2.0 (Feb 2024)                                                                                |
| Evidence collection             | RFC 3227 (order of volatility); ISO/IEC 27037:2012                                                |
| Adversary knowledge base        | MITRE ATT&CK v19 (Apr 2026; Defense Evasion split into Stealth and Defense Impairment)            |
| EU reporting regimes            | GDPR Art. 33/34 · NIS2 Art. 23 · DORA + Del. Reg. (EU) 2025/301 · CRA Art. 14 (from 11 Sept 2026) |
| Vulnerability severity          | CVSS v4.0 + EPSS + CISA KEV                                                                       |

## Core Concepts

### 800-61r3: IR Is a Risk-Management Function, Not a Phase Diagram

Rev. 3 drops the Rev. 2 four-phase lifecycle and maps incident response onto the six CSF 2.0
Functions. The point is not vocabulary: preparation (Govern, Identify, Protect) and
improvement are continuous, while Detect, Respond and Recover run per incident. Teams still
speak in the old phases, so keep the mapping handy.

| Rev. 2 phase (still common in runbooks) | CSF 2.0 Function / Category (Rev. 3)                                                                               | What it means in practice                                         |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| Preparation                             | **Govern** (GV.RR roles, GV.PO policy, GV.SC supply chain) · **Identify** (ID.AM assets, ID.RA risk) · **Protect** | IR policy, RACI, retainer, logging, backups, playbooks, exercises |
| Detection & Analysis                    | **Detect** (DE.CM monitoring, DE.AE adverse event analysis) · **Respond** RS.MA, RS.AN                             | Triage, declare, scope, classify severity                         |
| Containment, Eradication & Recovery     | **Respond** RS.MI mitigation, RS.CO reporting & comms · **Recover** RC.RP, RC.CO                                   | Contain, eradicate, restore with integrity checks, notify         |
| Post-Incident Activity                  | **Identify** ID.IM improvement (feeds Govern)                                                                      | Blameless review, action items tracked to closure                 |

### Event, Incident, Breach

Words carry legal weight. An **event** is anything observable; an **incident** is an event that
actually or imminently jeopardises confidentiality, integrity or availability; a **personal
data breach** (GDPR), **significant incident** (NIS2) or **major ICT-related incident** (DORA)
is an incident that meets a regulatory threshold and starts a clock. Declare incidents early
and cheaply; classify regulatory status deliberately, with legal in the room, and write down
_when_ you became aware — that timestamp is what regulators will test.

### Severity Is About Impact and Uncertainty

| Sev      | Criteria (any one)                                                                                                                                | Response                                                       | Exec / legal                                                 |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------ |
| **SEV1** | Confirmed exfiltration of regulated/sensitive data · ransomware spreading · domain/IdP admin compromise · customer-facing outage caused by attack | 24/7 war room, IC + full roles, external DFIR retainer engaged | CEO/CISO/DPO/legal within 1 h; regulatory assessment started |
| **SEV2** | Confirmed compromise of a production host, cloud account or privileged identity with contained scope · suspected data access not yet confirmed    | IC + scribe + tech lead, extended hours                        | CISO + DPO informed same day                                 |
| **SEV3** | Single endpoint/user compromise (commodity malware, phished credentials with MFA held) · policy violation with no data impact                     | On-call handles, ticketed                                      | Weekly report                                                |
| **SEV4** | Blocked attempt, false positive with a lesson                                                                                                     | Tuning ticket                                                  | None                                                         |

Upgrade severity on uncertainty, never downgrade on hope: "we don't know whether data left"
is SEV1/SEV2 until logs prove otherwise.

## Roles: One Decision-Maker, Everyone Else Supports

| Role                        | Owns                                                                                  | Does not                                             |
| --------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| **Incident Commander (IC)** | Decisions, priorities, tempo, severity, when to escalate or stand down                | Type commands — an IC with a shell is not commanding |
| **Scribe**                  | Timestamped log (UTC) of facts, decisions and who made them; evidence register        | Interpret                                            |
| **Technical lead(s)**       | Investigation and containment workstreams, one per scope (identity, endpoint, cloud)  | Talk to customers or press                           |
| **Communications lead**     | Internal updates on a fixed cadence, customer/press statements, status page           | Speculate on cause or attribution                    |
| **Legal / DPO**             | Privilege, regulatory classification and filings, law enforcement, insurer, contracts | Delay containment for paperwork                      |
| **Business owner**          | Impact assessment, acceptance of downtime trade-offs                                  | Override the IC on technical sequencing              |

Run the investigation under legal privilege where the jurisdiction allows it (outside
counsel engages the DFIR firm), and use an **out-of-band channel** (separate tenant, Signal
group, phone bridge) whenever the identity provider or mail system may be compromised.

## The First Hour

```text
T+0   Declare. Name the IC. Open the incident channel (out of band if IdP/mail suspect).
      Scribe starts the log: awareness timestamp (UTC), who reported, what was seen.
T+5   Stop the bleeding only where damage is active and obvious (encryption running,
      exfiltration in progress, attacker creating admins). Otherwise: observe, preserve, scope.
T+10  Preserve volatile evidence on the first known host(s): memory, live processes,
      connections. Snapshot cloud disks. Export identity logs before their retention
      window rolls (Entra ID Free keeps sign-in logs 7 days).
T+15  Scope with indicators: identities, hosts, IPs, hashes, OAuth apps, access keys.
      Hunt across EDR/SIEM for the same indicators — one host is rarely the only host.
T+20  Classify severity. Start the regulatory clock sheet (python3 scripts/ir_clock.py).
T+30  Containment plan agreed by the IC: what we cut, in which order, simultaneously.
      Credentials, sessions and persistence are removed in the same window.
T+45  First internal update (facts / unknowns / next update time). Brief legal and DPO.
T+60  Second scoping pass. Engage retainer and insurer hotline if SEV1. Decide on a
      law-enforcement report (in France, the 72 h complaint deadline for insurance cover).
```

## Containment: Isolate or Observe?

Containing too early tips the adversary and loses visibility; containing too late lets them
encrypt or exfiltrate. Decide explicitly and log the reasoning.

| Situation                                                             | Decision                                                                                              | Why                                                                |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Active encryption, wiper, destructive commands                        | **Isolate now** (EDR network containment, cloud isolation), keep powered on                           | Damage outruns any intelligence gain; powering off destroys memory |
| Active large-scale exfiltration                                       | **Cut egress** on the data path, isolate host                                                         | Each minute is more notifiable data                                |
| Privileged identity compromised (domain admin, cloud root, IdP admin) | **Coordinated eviction**: reset credentials, revoke sessions/tokens, remove persistence — all at once | Partial eviction teaches the attacker which access you found       |
| Single commodity-malware endpoint, no lateral movement                | Isolate, collect triage, reimage                                                                      | Low intelligence value                                             |
| Hands-on-keyboard intruder, scope unknown, nothing destructive yet    | **Observe briefly** (hours, not days) with heightened logging, then coordinated eviction              | Scoping first avoids whack-a-mole; requires IC + legal sign-off    |
| Insider still employed                                                | Preserve quietly, involve HR/legal before any visible action                                          | Employment law, evidence admissibility                             |
| Supplier compromise                                                   | Revoke their access paths (VPN, API keys, SSO federation)                                             | You cannot contain their network, only your exposure               |

Cloud nuance: changing an EC2 instance's security groups does **not** drop already-tracked
connections. For a hard cut, combine an isolation security group with a deny NACL on the
subnet (or a network-firewall rule), and remove the instance profile's permissions.

## Evidence: Order of Volatility (RFC 3227)

Collect from most to least volatile, hash everything at acquisition, record who/when/how.

| Order | Evidence                                                     | Modern tool (correct)                                                                            | Not this                                                                             |
| ----- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| 1     | Registers, cache — in practice **live memory**               | Linux **AVML** or **LiME**; Windows **WinPmem**; analyse with **Volatility 3**                   | `dd if=/dev/mem` (blocked by `CONFIG_STRICT_DEVMEM`, incomplete, can crash the host) |
| 2     | Network state, ARP, routing, processes, open files, sessions | Velociraptor live artifacts, UAC `ir_triage` profile, `ss -tunap`, `lsof` from a trusted toolkit | Binaries from the suspect host's `$PATH`                                             |
| 3     | Temporary filesystems, swap                                  | UAC, KAPE `!SANS_Triage` target                                                                  | —                                                                                    |
| 4     | Disk                                                         | Cloud **snapshots**; `ewfacquire` / `dc3dd` behind a write blocker                               | Imaging a live disk with tools written onto that disk                                |
| 5     | Remote logs (SIEM, CloudTrail, Entra, M365 audit, Okta)      | Export to write-once storage (S3 Object Lock) with hashes                                        | Treating the console view as evidence; letting retention expire                      |
| 6     | Physical configuration, topology                             | Diagrams, CMDB export                                                                            | —                                                                                    |
| 7     | Archival media, backups                                      | Catalogue; never restore over evidence                                                           | —                                                                                    |

```bash
# Linux live response from a trusted, read-only toolkit, writing to external storage.
# AVML is a static binary: nothing is compiled or installed on the suspect host.
# (AVML >= 0.19 uses subcommands; older releases take `avml --compress <file>` directly.)
sudo ./avml acquire --compress /mnt/evidence/$(hostname)-$(date -u +%Y%m%dT%H%M%SZ).lime.compressed
sudo ./uac -p ir_triage /mnt/evidence     # processes, network, users, persistence, logs
sha256sum /mnt/evidence/* | tee /mnt/evidence/SHA256SUMS
```

```bash
# AWS: preserve before you change anything (snapshot), then isolate and tag.
aws ec2 create-snapshot --volume-id vol-0abc1234567890def \
  --description "IR-2026-0042 i-0def4567890abc123 root" \
  --tag-specifications 'ResourceType=snapshot,Tags=[{Key=ir-case,Value=IR-2026-0042}]'
aws ec2 modify-instance-attribute --instance-id i-0def4567890abc123 --groups sg-0isolation1234567
aws ec2 create-tags --resources i-0def4567890abc123 --tags Key=ir-case,Value=IR-2026-0042
```

Chain of custody: for every item record ID, description, source, acquisition method and tool
version, hash, collector, timestamp (UTC), storage location, and each transfer (from, to,
when, why). Work on verified copies; the original is hashed and sealed. Full commands for
Linux, Windows, macOS, AWS, Azure/Entra/M365, GCP and Kubernetes are in
[FORENSICS.md](references/FORENSICS.md).

## Identity-Centric and Cloud Incidents

Most current intrusions start with an identity, not a binary. Resetting the password is not
eviction: **sessions, refresh tokens, OAuth grants, app passwords, access keys and federation
trusts** all survive it.

| Incident                                                             | Tell-tales                                                                              | Eviction set (all at once)                                                                                                                                          |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **AiTM / session-token theft** (phishing proxy, infostealer cookies) | Sign-in from a new ASN right after a legitimate MFA; token replay without an MFA prompt | Revoke sessions (`Revoke-MgUserSignInSession`), reset password, review and re-register MFA methods and devices, enforce phishing-resistant MFA and token protection |
| **OAuth consent phishing / malicious app**                           | New service principal with `Mail.Read` + `offline_access`; consent by a single user     | Remove grants and service principal, block the app ID, restrict user consent to verified publishers                                                                 |
| **Device-code phishing**                                             | `deviceCode` authentication protocol in sign-in logs                                    | Revoke sessions; block device-code flow with Conditional Access where unused                                                                                        |
| **Business email compromise**                                        | Inbox rules forwarding/deleting, payee-change mails from finance                        | Remove rules and forwarding, revoke sessions, ask the bank for a recall within hours, warn counterparties                                                           |
| **Cloud access-key leak**                                            | `GetCallerIdentity` from an unknown IP, new IAM users/keys, unusual regions             | Deactivate the key, revoke role sessions issued before now (`aws:TokenIssueTime`), hunt created principals/keys/functions in every region                           |
| **CI/CD or package compromise**                                      | Unexpected publish, workflow edits, exfiltration to webhooks                            | Revoke publish tokens, freeze releases, rebuild from clean, notify consumers                                                                                        |

Step-by-step playbooks are in [PLAYBOOKS.md](references/PLAYBOOKS.md).

## Ransomware Specifics

- **Don't pay as policy; if it is ever considered, it is a board decision.** ANSSI, CERT-FR,
  CISA and law enforcement advise against payment: it funds the next attack, decryptors are
  slow and unreliable, and "deletion" of stolen data is unverifiable. Paying a sanctioned
  actor can be unlawful (OFAC in the US, EU restrictive measures). Any such discussion
  involves legal, insurer and law enforcement and is documented — never the IR lead's call.
- **Backups are the real decision.** Before restoring, confirm backups are offline or
  immutable, pre-date the intrusion (attackers dwell days to weeks before encrypting) and that
  the backup console itself was not compromised. Restore into a clean, isolated environment;
  rebuild identity (AD/IdP) first.
- **Look for a free decryptor** on No More Ransom and identify the strain (ransom note,
  extension) before anything is wiped.
- **Double extortion makes it a data breach too.** Exfiltration usually precedes encryption:
  run the GDPR/NIS2 assessment in parallel with recovery.
- **France**: report significant incidents to CERT-FR (ANSSI); file a complaint (police,
  gendarmerie or online pre-complaint) — under Code des assurances art. L12-10-1 a
  cyber-insurance payout requires a complaint within **72 hours** of becoming aware; SMEs can
  use cybermalveillance.gouv.fr / 17Cyber.

## Regulatory Clocks

Clocks usually start at **awareness** (reasonable certainty that an incident occurred), not at
root-cause certainty. File an initial notice with what you know, then update.

| Regime                                  | Who                                                                | Deadlines                                                                                                                                                                                       | Where                                                                                  |
| --------------------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| **GDPR** Art. 33/34                     | Controllers (processors inform the controller without undue delay) | Supervisory authority within **72 h** of awareness; data subjects without undue delay if high risk; internal breach register always                                                             | CNIL online notification (FR) / lead SA                                                |
| **NIS2** Art. 23                        | Essential & important entities                                     | Early warning **24 h** · notification **72 h** · final report **1 month** after notification (intermediate on request)                                                                          | National CSIRT/authority (FR: ANSSI; loi Résilience not yet promulgated as of 2026-10) |
| **DORA** + Del. Reg. 2025/301           | EU financial entities                                              | Initial **4 h** after classification as major, at most **24 h** after awareness · intermediate **72 h** after the initial notification · final **1 month** after the latest intermediate report | Competent authority (FR: ACPR / AMF)                                                   |
| **CRA** Art. 14 (from **11 Sept 2026**) | Manufacturers of products with digital elements                    | Actively exploited vulnerability or severe incident: early warning **24 h** · notification **72 h** · final **14 days** after a fix is available (vulnerability) / **1 month** (incident)       | ENISA Single Reporting Platform → coordinating CSIRT                                   |
| **US SEC** Form 8-K Item 1.05           | US-listed companies                                                | **4 business days** after determining materiality                                                                                                                                               | SEC EDGAR                                                                              |
| **FR cyber-insurance** (L12-10-1)       | Insured victims                                                    | Complaint within **72 h** of awareness                                                                                                                                                          | Police / gendarmerie                                                                   |

DORA weekend rule: a deadline falling on a weekend or bank holiday may move to noon of the next
working day, except initial and intermediate reports from credit institutions, CCPs, trading
venues and NIS2-designated entities. Compute all deadlines at once:

```bash
python3 scripts/ir_clock.py --aware 2026-10-08T07:40:00Z \
  --regime gdpr --regime nis2 --regime dora --dora-classified 2026-10-08T10:15:00Z \
  --tz Europe/Paris
```

Applicability tests before you start a clock: NIS2 applies to essential/important entities in
Annex I/II sectors (generally medium-sized and above) and only to _significant_ incidents (severe
disruption or financial loss, or considerable damage to others — Art. 23(3)); DORA classification
follows Del. Reg. (EU) 2024/1772; GDPR Art. 33 is waived only if the breach is _unlikely to
result in a risk_, and Art. 34 (data subjects) applies when risk is _high_ (EDPB Guidelines
9/2022). Notification and holding-statement templates:
[COMMS_TEMPLATES.md](references/COMMS_TEMPLATES.md).

## Recovery: Prove Integrity Before Restoring Trust

Recovery is complete when you can show the attacker's access paths are closed and the restored
systems are clean — not when the service is back up.

1. Rebuild from known-good images and infrastructure as code rather than "cleaning" hosts.
2. Rotate every credential the attacker could have touched: service accounts, `krbtgt` twice
   (allowing replication in between), signing keys, CI secrets — revoke first, then issue new
   ones, preferring short-lived workload identity (OIDC federation) over new static keys.
3. Restore data from verified backups; scan restores for the persistence you found.
4. Monitor at heightened sensitivity for at least 30 days using the incident's indicators and
   TTPs as detections (write them as Sigma rules mapped to ATT&CK so they outlive the
   incident).
5. Recovery communications (RC.CO): tell customers what is restored and what they must do.

## Post-Incident Review (Blameless)

Hold it within 5 working days for SEV1/SEV2, while memory is fresh. Blameless does not mean
causeless: it asks _why the system made the wrong action easy_, not _who erred_.

- **Timeline first**, built from the scribe log and evidence, in UTC, with detection, decision
  and action timestamps.
- **Contributing factors**, not a single "root cause": detection gap, control gap, process
  gap, decision under ambiguity.
- **What went well** — name it, or it disappears in the next reorganisation.
- **Action items** with owner, due date and tracking ID; review closure at 30/60/90 days.
- **Feed the system**: new detections, playbook edits, threat-model updates (re-run STRIDE on
  the components the attacker traversed), exercise scenarios.

### Metrics That Mean Something

| Metric                  | Definition                                                | Use                                           |
| ----------------------- | --------------------------------------------------------- | --------------------------------------------- |
| **MTTD**                | Initial compromise (established by forensics) → detection | Detection coverage; dwell time                |
| **MTTA**                | Alert → human acknowledgement                             | On-call health                                |
| **MTTC**                | Declaration → containment confirmed                       | Playbook and decision-authority effectiveness |
| **MTTR**                | Declaration → recovery complete                           | Resilience; backup and rebuild maturity       |
| Notification timeliness | % of regulatory filings on time                           | Governance                                    |
| Action-item closure     | % closed by due date                                      | Whether reviews change anything               |

Report medians and distributions per severity, not means: one long ransomware recovery
distorts an average.

## Best Practices

- **Write down the awareness timestamp and the reasoning behind it.** Every regulatory deadline
  and most disputes with regulators hinge on it.
- **Preserve before you change.** Snapshot, dump memory, export logs, then contain; the reverse
  order destroys the evidence you need to scope.
- **Evict in one coordinated window.** Credentials, sessions, tokens, persistence and
  infrastructure blocks go together, or the adversary adapts.
- **Use out-of-band communications** when the IdP, mail or chat may be compromised — otherwise
  the attacker reads your incident channel.
- **Pre-negotiate the hard parts**: DFIR retainer, insurer panel, outside counsel, authority
  contacts, pre-approved holding statements. Negotiating contracts during a SEV1 costs days.
- **Extend log retention before you need it** (identity logs ≥ 90 days, cloud audit ≥ 1 year
  in immutable storage) — short default retention erases most identity incidents.
- **Exercise twice a year** with tabletop scenarios drawn from your own threat model, including
  the regulatory clock and the CEO's first question.

## Anti-Patterns

- **Rebooting or powering off a compromised host** — destroys memory-resident malware, keys and
  network state; isolate it powered on instead.
- **Password reset as eviction** — refresh tokens, OAuth grants and access keys survive it.
- **`dd if=/dev/mem` or ad-hoc commands on the suspect host** — incomplete, unreliable and
  contaminating; use AVML/LiME and a trusted toolkit.
- **Deleting attacker artefacts before scoping** — the inbox rule or web shell is your best
  indicator for finding the rest.
- **Waiting for root cause before notifying** — the clock runs from awareness; file early,
  update later.
- **Restoring backups without checking dwell time** — you restore the backdoor.
- **Blame in the post-mortem** — people stop reporting near misses and detection gets worse.
- **Running the incident in chat only** — no timeline, no evidence register, no defensible record.

## Reference Documentation

- [Playbooks](references/PLAYBOOKS.md) — ransomware, BEC, credential/secret leak, cloud
  access-key compromise, supply-chain package compromise, insider: triggers, scoping queries,
  eviction, recovery, notification checks
- [Forensics](references/FORENSICS.md) — collection commands for Linux, Windows, macOS, AWS,
  Azure/Entra/M365, GCP and Kubernetes; hashing; chain-of-custody form; timelines with Plaso,
  Hayabusa and Chainsaw
- [Communications Templates](references/COMMS_TEMPLATES.md) — internal update, holding statement,
  customer notice, GDPR Art. 34 notice, regulator notification checklist, post-incident review
- [`scripts/ir_clock.py`](scripts/ir_clock.py) — computes GDPR, NIS2, DORA, CRA, SEC and French
  insurance deadlines from the awareness timestamp (stdlib only, `--json` available)

## Resources

- [NIST SP 800-61 Rev. 3](https://csrc.nist.gov/pubs/sp/800/61/r3/final)
- [NIST Cybersecurity Framework 2.0](https://www.nist.gov/cyberframework)
- [RFC 3227 — Guidelines for Evidence Collection and Archiving](https://www.rfc-editor.org/rfc/rfc3227)
- [MITRE ATT&CK](https://attack.mitre.org/)
- [CERT-FR](https://www.cert.ssi.gouv.fr/) and [ANSSI publications](https://cyber.gouv.fr/publications)
- [CISA #StopRansomware Guide](https://www.cisa.gov/stopransomware/ransomware-guide)
- [No More Ransom](https://www.nomoreransom.org/)
- [Commission Delegated Regulation (EU) 2025/301 — DORA incident reporting](https://eur-lex.europa.eu/eli/reg_del/2025/301/oj)
- [EDPB guidelines (incl. 9/2022 on personal data breach notification)](https://www.edpb.europa.eu/our-work-tools/our-documents/publication-type/guidelines_en)
- [AVML](https://github.com/microsoft/avml) · [Velociraptor](https://docs.velociraptor.app/) · [UAC](https://github.com/tclahr/uac) · [Volatility 3](https://github.com/volatilityfoundation/volatility3)
