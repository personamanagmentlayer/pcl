# Forensic Collection and Timeline Analysis

Reference material for the `incident-response-expert` skill. See [SKILL.md](../SKILL.md).

## Contents

1. [Principles](#principles)
2. [Prepare the Toolkit Before the Incident](#prepare-the-toolkit-before-the-incident)
3. [Linux](#linux)
4. [Windows](#windows)
5. [macOS](#macos)
6. [AWS](#aws)
7. [Azure, Entra ID and Microsoft 365](#azure-entra-id-and-microsoft-365)
8. [Google Cloud](#google-cloud)
9. [Containers and Kubernetes](#containers-and-kubernetes)
10. [Hashing and Verification](#hashing-and-verification)
11. [Chain of Custody](#chain-of-custody)
12. [Building the Timeline](#building-the-timeline)

## Principles

- **Order of volatility (RFC 3227)**: memory and live state → temporary files → disk → remote
  logs → backups. Every minute and every reboot loses the top of the list.
- **Minimise footprint**: run tools from external, read-only media or a network share; write
  output off-host. Every command changes the system — record what you ran and when.
- **Trust nothing on the host**: `ps`, `ls`, `netstat` may be trojaned or hidden from by a
  rootkit. Use static binaries you brought, and cross-check with memory analysis.
- **Hash at acquisition, verify on copy**, and keep the evidence register current.
- **Clock discipline**: record host time vs. a reference (NTP) at collection; normalise
  everything to UTC in the timeline.
- **Legal authority**: collect only what you are authorised to collect (employee devices,
  personal data, third-party systems). Involve legal for anything outside your estate.

## Prepare the Toolkit Before the Incident

| Platform | Memory                                                                       | Triage                                                                                | Disk                                                                               |
| -------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Linux    | AVML (static, no kernel module); LiME built per kernel in advance            | UAC (`ir_triage` profile), Velociraptor offline collector                             | `ewfacquire`, `dc3dd`, cloud snapshots                                             |
| Windows  | WinPmem, Magnet RAM Capture                                                  | KAPE (`KapeTriage` target), Velociraptor offline collector (`Windows.Triage.Targets`) | FTK Imager CLI, cloud snapshots                                                    |
| macOS    | Not practical on Apple silicon with SIP enabled — prioritise logs and triage | UAC, Aftermath, `sysdiagnose`, `log collect`                                          | Logical collection; full-disk imaging is constrained by FileVault/T2/Apple silicon |
| Cloud    | Agent-based (SSM Run Command + AVML)                                         | Provider audit logs, config snapshots                                                 | Volume snapshots                                                                   |

Store the toolkit with hashes, licences checked, and tested on each OS build you run.

## Linux

```bash
EVID=/mnt/evidence/IR-2026-0042/$(hostname)
mkdir -p "$EVID"
date -u +%FT%TZ > "$EVID/collection_start_utc.txt"; date >> "$EVID/collection_start_utc.txt"

# 1. Memory — AVML (static binary; reads /proc/kcore, /dev/crash or /dev/mem as available).
#    AVML >= 0.19 uses subcommands (acquire/convert/upload/stream); older releases
#    take `avml --compress <file>` and ship a separate avml-convert binary.
sudo /media/ir/avml acquire --compress "$EVID/memory.lime.compressed"
# Convert for tools that do not read the compressed format:
/media/ir/avml convert "$EVID/memory.lime.compressed" "$EVID/memory.lime"

# 1b. Memory — LiME, only with a module pre-built for this exact kernel (uname -r)
sudo insmod /media/ir/lime-$(uname -r).ko "path=$EVID/memory.lime format=lime"

# 2. Live state + persistence + logs in one pass
sudo /media/ir/uac/uac -p ir_triage "$EVID"

# 3. Quick manual cross-checks with trusted static binaries (busybox from the toolkit)
/media/ir/busybox ps -ef           > "$EVID/ps.txt"
sudo ss -tunap                    > "$EVID/ss.txt"
sudo ls -la /proc/*/exe 2>/dev/null | grep -E '\(deleted\)' > "$EVID/deleted_exes.txt"
```

Analysis notes:

- Volatility 3 needs a symbol table (ISF) for the exact Linux kernel: build it with
  `dwarf2json` from the matching debug kernel. Typical plugins: `linux.pslist`, `linux.pstree`,
  `linux.bash`, `linux.sockstat`, `linux.malfind`, `linux.check_syscall`.
- High-value artefacts: `/var/log/auth.log` or `secure`, `journalctl --utc -o json`, `wtmp`/`btmp`,
  `~/.bash_history` (unreliable — easily disabled), cron (`/etc/cron*`, `/var/spool/cron`),
  systemd units (`/etc/systemd/system`, `~/.config/systemd/user`), `authorized_keys`,
  `/etc/ld.so.preload`, recently modified binaries in `/usr/bin`, `/tmp`, `/dev/shm`.

## Windows

```powershell
$E = "E:\IR-2026-0042\$env:COMPUTERNAME"
New-Item -ItemType Directory -Force $E | Out-Null
(Get-Date).ToUniversalTime().ToString("o") | Out-File "$E\collection_start_utc.txt"

# 1. Memory (run from the external drive, elevated)
E:\tools\winpmem_mini_x64.exe "$E\memory.raw"

# 2. Triage collection — KAPE compound target (event logs, registry hives, $MFT, prefetch,
#    Amcache, SRUM, browser history, scheduled tasks, LNK/JumpLists...)
E:\tools\kape\kape.exe --tsource C: --tdest "$E\kape" --target KapeTriage --vhdx $env:COMPUTERNAME

# 3. Hash everything collected
Get-ChildItem -Recurse -File $E | Get-FileHash -Algorithm SHA256 |
  Export-Csv "$E\SHA256SUMS.csv" -NoTypeInformation
```

For fleet-wide collection, build a **Velociraptor offline collector** in advance (GUI: Server
Artifacts → offline collector builder) with the `Windows.Triage.Targets` artifact (built on the KapeFiles target
definitions; older deployments use `Windows.KapeFiles.Targets`) and distribute it via EDR or GPO; or hunt live from a Velociraptor
server.

Event IDs worth pulling first:

| Log                    | IDs                    | Meaning                                                                        |
| ---------------------- | ---------------------- | ------------------------------------------------------------------------------ |
| Security               | 4624 / 4625 / 4648     | Logon success / failure / explicit credentials (logon types 3, 10 for lateral) |
| Security               | 4672                   | Special privileges assigned                                                    |
| Security               | 4688                   | Process creation (needs command-line auditing enabled)                         |
| Security               | 4698 / 4702            | Scheduled task created / updated                                               |
| Security               | 4720, 4728, 4732, 4756 | Account created; added to privileged groups                                    |
| Security               | 4662                   | Directory object access (DCSync detection with replication GUIDs)              |
| Security               | 1102                   | Audit log cleared                                                              |
| System                 | 7045                   | Service installed (PsExec, RMM, persistence)                                   |
| PowerShell/Operational | 4104                   | Script block logging                                                           |
| Sysmon                 | 1, 3, 11, 13, 22       | Process, network, file create, registry, DNS                                   |

Volatility 3 starters: `vol -f memory.raw windows.info`, `windows.pstree`, `windows.cmdline`,
`windows.netscan`, `windows.malfind`, `windows.svcscan`, `windows.dlllist --pid <pid>`.

## macOS

```bash
EVID=/Volumes/EVIDENCE/IR-2026-0042/$(scutil --get ComputerName | tr ' ' '_')
mkdir -p "$EVID"
sudo log collect --last 7d --output "$EVID/unified.logarchive"      # unified logs
sudo /Volumes/IRTOOLS/uac/uac -p ir_triage "$EVID"                  # triage (UAC supports macOS)
sudo sfltool dumpbtm > "$EVID/background_task_management.txt"       # login items / launch items
sudo sysdiagnose -f "$EVID" -u                                      # broad system snapshot (slow)
```

Key artefacts: `LaunchAgents`/`LaunchDaemons` (user and system), Background Task Management
database, TCC databases (privacy permissions granted to malware), quarantine events database,
`/var/db/receipts` (installed packages), shell histories, browser profiles, FSEvents. Full
memory acquisition is generally not feasible on Apple silicon with SIP; do not disable SIP on a
suspect machine to obtain it.

## AWS

```bash
CASE=IR-2026-0042
# Disk: snapshot every attached volume, tag, then share/copy to the isolated forensic account
for v in $(aws ec2 describe-instances --instance-ids i-0def4567890abc123 \
     --query 'Reservations[].Instances[].BlockDeviceMappings[].Ebs.VolumeId' --output text); do
  aws ec2 create-snapshot --volume-id "$v" --description "$CASE $v" \
    --tag-specifications "ResourceType=snapshot,Tags=[{Key=ir-case,Value=$CASE}]"
done

# Instance metadata worth keeping (IAM role, SGs, launch time, AMI)
aws ec2 describe-instances --instance-ids i-0def4567890abc123 > "$CASE-instance.json"
aws ec2 get-console-output --instance-id i-0def4567890abc123 --latest --output text > "$CASE-console.txt"

# Memory without logging in interactively: run AVML through SSM, upload to the evidence bucket
aws ssm send-command --instance-ids i-0def4567890abc123 --document-name AWS-RunShellScript \
  --parameters 'commands=["aws s3 cp s3://ir-toolkit/avml-v0.20.0 /tmp/avml && echo \"<sha256>  /tmp/avml\" | sha256sum -c && chmod +x /tmp/avml && /tmp/avml acquire --compress --url \"<presigned-PUT-URL>\" --delete /tmp/mem.lime.compressed"]'
```

Stage a pinned, hash-verified AVML build in your own toolkit bucket during preparation rather
than downloading from the internet on the day. `acquire --url … --delete` uploads the image to a
pre-signed URL (generated on a trusted host) and removes the local copy, so the image does not
stay on the suspect disk.

Logs: copy the CloudTrail trail prefix for the window to an **S3 Object Lock** (compliance mode)
bucket in a separate security account; also VPC Flow Logs, GuardDuty findings
(`aws guardduty list-findings`/`get-findings`), S3 server access logs, ALB logs, EKS audit logs.
`aws cloudtrail lookup-events` covers only management events for 90 days per region — data
events need the trail or CloudTrail Lake.

## Azure, Entra ID and Microsoft 365

```bash
# Managed-disk snapshot (OS disk shown; repeat for data disks)
az snapshot create --resource-group rg-ir --name snap-vm01-os-IR-2026-0042 \
  --source "$(az vm show -g rg-prod -n vm01 --query storageProfile.osDisk.managedDisk.id -o tsv)" \
  --tags ir-case=IR-2026-0042
az monitor activity-log list --start-time 2026-09-01T00:00:00Z --offset 40d > activity-log.json
```

```powershell
# Entra sign-in and directory audit logs (Microsoft Graph PowerShell; AuditLog.Read.All)
Connect-MgGraph -Scopes "AuditLog.Read.All","Directory.Read.All"
Get-MgAuditLogSignIn -Filter "userPrincipalName eq 'victim@contoso.com'" -All |
  ConvertTo-Json -Depth 10 | Out-File signins-victim.json
Get-MgAuditLogDirectoryAudit -Filter "activityDateTime ge 2026-09-01T00:00:00Z" -All |
  ConvertTo-Json -Depth 10 | Out-File directory-audit.json

# Microsoft 365 unified audit log (Exchange Online PowerShell)
Connect-ExchangeOnline
Search-UnifiedAuditLog -StartDate 2026-09-01 -EndDate 2026-10-08 -UserIds victim@contoso.com `
  -SessionId IR0042 -SessionCommand ReturnLargeSet -ResultSize 5000 |
  Export-Csv ual-victim.csv -NoTypeInformation
```

Retention matters: Entra ID Free keeps sign-in/audit logs for 7 days, P1/P2 for 30 days —
export immediately or stream to a SIEM/Log Analytics beforehand. Open-source helpers such as
Microsoft-Extractor-Suite and CISA's Untitled Goose Tool automate bulk M365/Entra acquisition.

## Google Cloud

```bash
gcloud logging read \
  'protoPayload.authenticationInfo.principalEmail="deployer@prod-proj.iam.gserviceaccount.com"' \
  --project=prod-proj --freshness=30d --format=json > gcp-audit-deployer.json
gcloud compute snapshots create ir-2026-0042-disk1 --source-disk=disk1 \
  --source-disk-zone=europe-west9-a --labels=ir-case=ir-2026-0042
gcloud iam service-accounts keys list --iam-account=deployer@prod-proj.iam.gserviceaccount.com
gcloud iam service-accounts keys disable KEY_ID --iam-account=deployer@prod-proj.iam.gserviceaccount.com
```

Data Access audit logs are off by default for most services — if they were not enabled, you
cannot reconstruct reads after the fact. Enable them for sensitive data stores in preparation.

## Containers and Kubernetes

- **Do not delete the pod.** Cordon the node (`kubectl cordon node-x`), label the pod and apply a
  deny-all NetworkPolicy selecting that label, and remove it from Services by changing labels.
- Capture: `kubectl get pod -o yaml`, `kubectl describe pod`, `kubectl logs --all-containers`
  and `--previous`, `kubectl get events -A --sort-by=.lastTimestamp`, Kubernetes API audit logs.
- Container filesystem: on the node, `crictl inspect <id>` to find the rootfs/overlay
  upper directory and copy it; or a kubelet **checkpoint**
  (`POST /checkpoint/{namespace}/{pod}/{container}` on the kubelet API, beta and enabled by
  default since Kubernetes 1.30; requires runtime support) which captures memory and filesystem
  state for offline analysis.
- Node: snapshot the node's disk and collect node memory with AVML as for any Linux host.
- Hardening after the incident: Pod Security Admission `restricted`, least-privilege RBAC,
  default-deny NetworkPolicies and API audit logging — see the
  [Kubernetes security checklist](https://kubernetes.io/docs/concepts/security/security-checklist/)
  and the CIS Kubernetes Benchmark.

## Hashing and Verification

```bash
sha256sum memory.lime disk.E01 > SHA256SUMS          # at acquisition
sha256sum -c SHA256SUMS                              # after every copy/transfer
```

```powershell
Get-FileHash -Algorithm SHA256 .\memory.raw
```

Use SHA-256 (MD5/SHA-1 only as secondary legacy identifiers if a tool requires them). E01
images carry internal hashes — verify with `ewfverify`.

## Chain of Custody

One record per item, kept with the evidence register:

| Field             | Example                                                                                  |
| ----------------- | ---------------------------------------------------------------------------------------- |
| Item ID           | IR-2026-0042-E007                                                                        |
| Description       | Memory image of `web-03` (AVML, compressed)                                              |
| Source            | `web-03`, i-0def4567890abc123, eu-west-3                                                 |
| Acquisition       | AVML v0.20.0 via SSM Run Command, by J. Martin                                           |
| Acquired at (UTC) | 2026-10-08T08:12:44Z                                                                     |
| SHA-256           | `9f2c…e41a`                                                                              |
| Storage           | `s3://ir-evidence-locked/IR-2026-0042/E007/` (Object Lock, compliance, 7 years)          |
| Transfers         | 2026-10-08T09:30Z J. Martin → DFIR retainer (A. Dupont), reason: analysis, hash verified |

## Building the Timeline

```bash
# Super-timeline from a disk image or triage collection with Plaso
log2timeline.py --storage-file case.plaso /evidence/web-03/disk.E01
psort.py -o l2tcsv -w web-03-timeline.csv case.plaso "date > '2026-09-01 00:00:00'"

# Windows event logs: fast Sigma-based timeline and hunting
hayabusa csv-timeline -d /evidence/ws-17/kape/C/Windows/System32/winevt/Logs -o ws-17-hayabusa.csv
chainsaw hunt /evidence/ws-17/kape/C/Windows/System32/winevt/Logs \
  -s sigma/rules --mapping mappings/sigma-event-logs-all.yml --csv --output ws-17-chainsaw
```

Merge host timelines with cloud and identity logs (all UTC) in a timeline tool such as
Timesketch, and annotate each pivot with ATT&CK techniques — the annotated timeline becomes the
backbone of the post-incident review and of regulator follow-up reports.
