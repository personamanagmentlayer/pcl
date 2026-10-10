# SOC 2 Evidence Automation

Reference material for the `soc2-expert` skill. See [SKILL.md](../SKILL.md).

## Contents

1. [What Auditors Actually Need](#what-auditors-actually-need)
2. [Architecture](#architecture)
3. [Collector Module (boto3 + GitHub)](#collector-module-boto3--github)
4. [Nightly Runner](#nightly-runner)
5. [Least-Privilege Collector Role](#least-privilege-collector-role)
6. [Scheduling with GitHub Actions and OIDC](#scheduling-with-github-actions-and-oidc)
7. [Testing the Collectors](#testing-the-collectors)
8. [Population Completeness and IPE](#population-completeness-and-ipe)
9. [What Not to Automate](#what-not-to-automate)

## What Auditors Actually Need

| Need                                                                                         | Why                                                                          | Automation answer                                                                        |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| **Complete populations** for event-driven controls (hires, terminations, changes, incidents) | The auditor selects samples; an incomplete population invalidates the sample | Extract from the system of record (HRIS, IdP, GitHub, ticketing), not from a spreadsheet |
| **Configuration state over time** for automated controls                                     | Test of one + proof the configuration did not change unnoticed               | Snapshot configuration nightly; changes go through CC8                                   |
| **Timestamps and integrity**                                                                 | Evidence must be contemporaneous and unaltered                               | Write-once storage (S3 Object Lock, compliance mode) + SHA-256 manifest                  |
| **Information produced by the entity (IPE) reliability**                                     | Reports used as evidence must be complete and accurate                       | Keep the query/code, its version and the run log with the output                         |
| **Exceptions explained**                                                                     | Flags you saw and ignored look worse than flags you investigated             | Flags open tickets; the ticket holds the explanation                                     |

The collector does not decide whether a control "passed": it extracts, flags and preserves. The
opinion is the auditor's.

## Architecture

```text
 systems of record                collectors (read-only)           evidence store
 ┌───────────────┐   nightly    ┌──────────────────────┐   put    ┌──────────────────────────┐
 │ AWS (IAM, CT, │ ───────────▶ │ soc2_evidence.py     │ ───────▶ │ S3 bucket, Object Lock   │
 │ S3, GuardDuty)│              │  - extract population│          │ COMPLIANCE, 7y retention │
 │ GitHub        │              │  - flag exceptions   │          │ evidence/<period>/<ctrl>/│
 │ IdP / HRIS    │              │  - canonical JSON    │          │ + run manifest (sha256)  │
 └───────────────┘              └──────────┬───────────┘          └────────────┬─────────────┘
                                           │ flags                             │ read-only
                                           ▼                                   ▼
                                  ticketing (owner, SLA)              auditor access (IAM role
                                                                       or exported package)
```

Design choices:

- **Separate security account** for the evidence bucket; collectors in other accounts can only
  `PutObject`. Nobody in the workload accounts can delete or overwrite evidence.
- **Canonical JSON** (`sort_keys=True`) so the same state hashes the same way.
- **One object per control per run**, path-encoded by period and control ID, so the auditor can
  browse evidence by criterion.

## Collector Module (boto3 + GitHub)

Tested against boto3 1.43 with moto 5.2 (AWS) and stubbed `gh` responses (GitHub) — see
[Testing the Collectors](#testing-the-collectors).

```python
"""SOC 2 evidence collectors: extract populations and configuration state from systems of
record, flag likely exceptions, and store everything immutably with a hash manifest.

Run with read-only credentials (AWS: SecurityAudit managed policy + s3:PutObject on the
evidence bucket only). Requires boto3; GitHub collectors use the authenticated `gh` CLI."""
from __future__ import annotations

import csv
import hashlib
import io
import json
import subprocess
import time
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

import boto3
from botocore.exceptions import ClientError

UTC = timezone.utc


def now() -> datetime:
    return datetime.now(UTC)


# --------------------------------------------------------------------------- evidence store
@dataclass
class EvidenceStore:
    """Writes canonical JSON evidence to an S3 bucket created with Object Lock enabled.
    Each object is retained in COMPLIANCE mode (cannot be shortened or deleted, even by root)
    and its SHA-256 is recorded in a per-run manifest that is itself locked."""
    bucket: str
    period: str                      # e.g. "2026-H1"
    retain_days: int = 365 * 7
    lock_mode: str | None = "COMPLIANCE"   # None for buckets without Object Lock (tests only)
    s3: object = field(default_factory=lambda: boto3.client("s3"))
    manifest: list[dict] = field(default_factory=list)

    def put(self, control_id: str, name: str, payload: dict | list) -> str:
        collected_at = now()
        body = json.dumps(
            {"control": control_id, "collected_at": collected_at.isoformat(), "data": payload},
            sort_keys=True, indent=2, default=str,
        ).encode()
        digest = hashlib.sha256(body).hexdigest()
        key = f"evidence/{self.period}/{control_id}/{collected_at:%Y%m%dT%H%M%SZ}-{name}.json"
        extra = {}
        if self.lock_mode:
            extra = {"ObjectLockMode": self.lock_mode,
                     "ObjectLockRetainUntilDate": collected_at + timedelta(days=self.retain_days)}
        self.s3.put_object(Bucket=self.bucket, Key=key, Body=body,
                           ContentType="application/json", ChecksumAlgorithm="SHA256",
                           Metadata={"sha256": digest, "control": control_id}, **extra)
        self.manifest.append({"key": key, "sha256": digest, "control": control_id,
                              "collected_at": collected_at.isoformat()})
        return key

    def close(self) -> str:
        return self.put("MANIFEST", "run-manifest", self.manifest)


# --------------------------------------------------------------------------- AWS collectors
def iam_credential_report(iam=None, max_key_age_days: int = 90) -> dict:
    """CC6-06: every IAM user with password/MFA/access-key state, plus flags."""
    iam = iam or boto3.client("iam")
    for _ in range(30):
        if iam.generate_credential_report()["State"] == "COMPLETE":
            break
        time.sleep(2)
    else:
        raise TimeoutError("credential report not ready")
    content = iam.get_credential_report()["Content"].decode()
    rows = list(csv.DictReader(io.StringIO(content)))
    flags = []
    cutoff = now() - timedelta(days=max_key_age_days)
    for r in rows:
        user = r["user"]
        if user == "<root_account>":
            if r["access_key_1_active"] == "true" or r["access_key_2_active"] == "true":
                flags.append({"user": user, "issue": "root access key active"})
            if r["mfa_active"] != "true":
                flags.append({"user": user, "issue": "root without MFA"})
            continue
        if r["password_enabled"] == "true" and r["mfa_active"] != "true":
            flags.append({"user": user, "issue": "console password without MFA"})
        for n in ("1", "2"):
            rotated = r[f"access_key_{n}_last_rotated"]
            if r[f"access_key_{n}_active"] == "true" and rotated not in ("N/A", ""):
                if datetime.fromisoformat(rotated.replace("Z", "+00:00")) < cutoff:
                    flags.append({"user": user, "issue": f"access key {n} older than {max_key_age_days} days"})
    return {"population": rows, "count": len(rows), "flags": flags}


def cloudtrail_status(ct=None) -> dict:
    """CC7-03: trails must be logging, multi-region and have log-file validation."""
    ct = ct or boto3.client("cloudtrail")
    trails, flags = [], []
    for t in ct.describe_trails(includeShadowTrails=False)["trailList"]:
        status = ct.get_trail_status(Name=t["TrailARN"])
        entry = {"name": t["Name"], "arn": t["TrailARN"],
                 "multi_region": t.get("IsMultiRegionTrail", False),
                 "log_file_validation": t.get("LogFileValidationEnabled", False),
                 "is_logging": status.get("IsLogging", False),
                 "latest_delivery_error": status.get("LatestDeliveryError")}
        trails.append(entry)
        for k in ("multi_region", "log_file_validation", "is_logging"):
            if not entry[k]:
                flags.append({"trail": t["Name"], "issue": f"{k} is false"})
    if not any(t["multi_region"] and t["is_logging"] for t in trails):
        flags.append({"trail": None, "issue": "no logging multi-region trail"})
    return {"trails": trails, "flags": flags}


def s3_bucket_controls(s3=None) -> dict:
    """CC6-09 / C1-01: default encryption and Block Public Access per bucket."""
    s3 = s3 or boto3.client("s3")
    rows, flags = [], []
    for b in s3.list_buckets()["Buckets"]:
        name = b["Name"]
        try:
            rules = s3.get_bucket_encryption(Bucket=name)["ServerSideEncryptionConfiguration"]["Rules"]
            algo = rules[0]["ApplyServerSideEncryptionByDefault"]["SSEAlgorithm"]
        except ClientError as e:
            algo = None if e.response["Error"]["Code"] == "ServerSideEncryptionConfigurationNotFoundError" else "error"
        try:
            pab = s3.get_public_access_block(Bucket=name)["PublicAccessBlockConfiguration"]
            all_blocked = all(pab.values())
        except ClientError as e:
            if e.response["Error"]["Code"] != "NoSuchPublicAccessBlockConfiguration":
                raise
            all_blocked = False
        rows.append({"bucket": name, "sse": algo, "public_access_fully_blocked": all_blocked})
        if not all_blocked:
            flags.append({"bucket": name, "issue": "Block Public Access not fully enabled at bucket level"})
    return {"buckets": rows, "flags": flags}


def guardduty_coverage(session=None) -> dict:
    """CC7-07: a GuardDuty detector is enabled in every enabled region."""
    session = session or boto3.session.Session()
    regions = [r["RegionName"] for r in session.client("ec2").describe_regions()["Regions"]]
    rows, flags = [], []
    for region in regions:
        gd = session.client("guardduty", region_name=region)
        ids = gd.list_detectors()["DetectorIds"]
        status = gd.get_detector(DetectorId=ids[0])["Status"] if ids else "NONE"
        rows.append({"region": region, "detector": ids[0] if ids else None, "status": status})
        if status != "ENABLED":
            flags.append({"region": region, "issue": f"GuardDuty {status}"})
    return {"regions": rows, "flags": flags}


# --------------------------------------------------------------------------- GitHub collectors
def gh_json_lines(path: str) -> list[dict]:
    """GET a paginated GitHub REST collection as a flat list (one JSON object per line)."""
    out = subprocess.run(["gh", "api", "--paginate", path, "--jq", ".[]"],
                         check=True, capture_output=True, text=True).stdout
    return [json.loads(line) for line in out.splitlines() if line.strip()]


def gh_get(path: str) -> dict | list:
    out = subprocess.run(["gh", "api", path], check=True, capture_output=True, text=True).stdout
    return json.loads(out)


def branch_rules(owner: str, repo: str, branch: str = "main", get=gh_get) -> dict:
    """CC8-01 design evidence: rules that apply to the branch (rulesets) and bypass actors."""
    rules = get(f"repos/{owner}/{repo}/rules/branches/{branch}")
    pr_rules = [r for r in rules if r["type"] == "pull_request"]
    approvals = max((r["parameters"].get("required_approving_review_count", 0) for r in pr_rules), default=0)
    ruleset_ids = sorted({r["ruleset_id"] for r in rules})
    bypass = []
    for rid in ruleset_ids:
        bypass += [{"ruleset_id": rid, **a} for a in get(f"repos/{owner}/{repo}/rulesets/{rid}").get("bypass_actors", [])]
    flags = []
    if approvals < 1:
        flags.append({"issue": "no required approving review on default branch"})
    if not any(r["type"] == "required_status_checks" for r in rules):
        flags.append({"issue": "no required status checks"})
    if not any(r["type"] == "non_fast_forward" for r in rules):
        flags.append({"issue": "force pushes not blocked"})
    if bypass:
        flags.append({"issue": f"{len(bypass)} bypass actor(s) configured — justify in description"})
    return {"repo": f"{owner}/{repo}", "branch": branch, "rules": rules,
            "required_approvals": approvals, "bypass_actors": bypass, "flags": flags}


def dependabot_sla(owner: str, repo: str, sla_days: dict | None = None, lines=gh_json_lines) -> dict:
    """CC7-02: open Dependabot alerts and SLA breaches by severity."""
    sla_days = sla_days or {"critical": 7, "high": 30, "medium": 90, "low": 180}
    alerts = lines(f"repos/{owner}/{repo}/dependabot/alerts?state=open&per_page=100")
    breaches = []
    for a in alerts:
        sev = a["security_advisory"]["severity"]
        age = (now() - datetime.fromisoformat(a["created_at"].replace("Z", "+00:00"))).days
        if age > sla_days.get(sev, 365):
            breaches.append({"number": a["number"], "severity": sev, "age_days": age,
                             "package": a["dependency"]["package"]["name"], "url": a["html_url"]})
    return {"open": len(alerts), "breaches": breaches, "flags": breaches}


# --------------------------------------------------------------------------- reconciliation
def business_days_between(start: datetime, end: datetime) -> int:
    days, d = 0, start.date()
    while d < end.date():
        d += timedelta(days=1)
        if d.weekday() < 5:
            days += 1
    return days


def offboarding_reconciliation(hris_terminations: list[dict], idp_users: dict[str, dict],
                               sla_business_days: int = 1) -> dict:
    """CC6-03: join HRIS terminations (complete population) to IdP deactivation timestamps.
    hris_terminations: [{"email", "termination_at"}]; idp_users: email -> {"status", "deactivated_at"}."""
    rows, flags = [], []
    for t in hris_terminations:
        term = datetime.fromisoformat(t["termination_at"])
        idp = idp_users.get(t["email"].lower())
        if idp is None:
            row = {"email": t["email"], "result": "not found in IdP (verify alias/contractor)"}
        elif idp.get("deactivated_at") is None:
            row = {"email": t["email"], "result": "STILL ACTIVE"}
        else:
            deact = datetime.fromisoformat(idp["deactivated_at"])
            delay = business_days_between(term, deact) if deact > term else 0
            row = {"email": t["email"], "termination_at": t["termination_at"],
                   "deactivated_at": idp["deactivated_at"], "delay_business_days": delay,
                   "result": "ok" if delay <= sla_business_days else "LATE"}
        rows.append(row)
        if row["result"] != "ok":
            flags.append(row)
    return {"population": len(rows), "rows": rows, "flags": flags}
```

Notes on the API calls:

- `generate_credential_report` is asynchronous; the report is regenerated at most every four
  hours, which is fine for nightly evidence.
- `describe_trails(includeShadowTrails=False)` avoids counting a multi-region trail once per
  region; run the collector in the trail's home region.
- `GET /repos/{owner}/{repo}/rules/branches/{branch}` returns the **effective** rules from all
  rulesets (repository and organisation level) that apply to the branch — better evidence than
  reading one ruleset. Reading ruleset details and bypass actors needs admin read access.
- `gh api --paginate … --jq '.[]'` flattens paginated REST arrays to one object per line, so
  the population is complete regardless of page size.

## Nightly Runner

```python
#!/usr/bin/env python3
"""Nightly SOC 2 evidence run. Exit 0 = collected (flags may exist), 1 = collection error."""
import argparse
import json
import sys

import soc2_evidence as ev


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--bucket", required=True, help="S3 bucket with Object Lock enabled")
    p.add_argument("--period", required=True, help="report period label, e.g. 2026-H2")
    p.add_argument("--repo", action="append", default=[], help="owner/repo (repeatable)")
    args = p.parse_args()

    store = ev.EvidenceStore(bucket=args.bucket, period=args.period)
    summary, failed = {}, False
    jobs = {
        "CC6-06/iam-credential-report": ev.iam_credential_report,
        "CC7-03/cloudtrail-status": ev.cloudtrail_status,
        "CC6-09/s3-bucket-controls": ev.s3_bucket_controls,
        "CC7-07/guardduty-coverage": ev.guardduty_coverage,
    }
    for full in args.repo:
        owner, name = full.split("/", 1)
        jobs[f"CC8-01/rules-{owner}-{name}"] = lambda o=owner, n=name: ev.branch_rules(o, n)
        jobs[f"CC7-02/dependabot-{owner}-{name}"] = lambda o=owner, n=name: ev.dependabot_sla(o, n)

    for job, fn in jobs.items():
        control, name = job.split("/", 1)
        try:
            result = fn()
            store.put(control, name, result)
            summary[job] = {"flags": len(result.get("flags", []))}
        except Exception as exc:  # record the failure as evidence of the attempt, then continue
            failed = True
            store.put(control, f"{name}-ERROR", {"error": repr(exc)})
            summary[job] = {"error": repr(exc)}
    store.close()
    json.dump(summary, sys.stdout, indent=2)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
```

## Least-Privilege Collector Role

Attach the AWS managed policy `SecurityAudit` (read-only configuration) plus this inline policy;
nothing else.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "CredentialReport",
      "Effect": "Allow",
      "Action": ["iam:GenerateCredentialReport", "iam:GetCredentialReport"],
      "Resource": "*"
    },
    {
      "Sid": "WriteEvidenceOnly",
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:PutObjectRetention"],
      "Resource": "arn:aws:s3:::acme-soc2-evidence/evidence/*"
    }
  ]
}
```

Create the bucket with Object Lock at creation time and a default retention, in the security
account:

```bash
aws s3api create-bucket --bucket acme-soc2-evidence --region eu-west-3 \
  --create-bucket-configuration LocationConstraint=eu-west-3 --object-lock-enabled-for-bucket
aws s3api put-object-lock-configuration --bucket acme-soc2-evidence \
  --object-lock-configuration '{"ObjectLockEnabled":"Enabled","Rule":{"DefaultRetention":{"Mode":"COMPLIANCE","Years":7}}}'
aws s3api put-public-access-block --bucket acme-soc2-evidence \
  --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
```

Compliance mode cannot be shortened or removed by anyone, including the root user, until
retention expires — test with a short retention in a sandbox first.

## Scheduling with GitHub Actions and OIDC

No long-lived AWS keys: the workflow assumes the collector role through GitHub's OIDC provider.
Actions are pinned to full commit SHAs (re-verify the SHAs when copying; the comment records the
tag they corresponded to on 2026-10-08).

```yaml
name: soc2-evidence
on:
  schedule:
    - cron: '17 2 * * *' # nightly, off the hour
  workflow_dispatch: {}
permissions: {} # nothing by default
jobs:
  collect:
    runs-on: ubuntu-latest
    permissions:
      id-token: write # OIDC to AWS
      contents: read
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-python@5fda3b95a4ea91299a34e894583c3862153e4b97 # v7.0.0
        with:
          python-version: '3.13'
      - uses: aws-actions/configure-aws-credentials@e1253824e5c10ff9df46874f81ed3ec929e19cfd # v6.3.0
        with:
          role-to-assume: arn:aws:iam::111122223333:role/soc2-evidence-collector
          aws-region: eu-west-3
      - run: pip install --require-hashes -r compliance/requirements.lock
      - run: python compliance/run_collection.py --bucket acme-soc2-evidence --period 2026-H2 --repo acme/api --repo acme/web
        env:
          GH_TOKEN: ${{ secrets.EVIDENCE_GH_TOKEN }} # fine-grained, read-only: administration, dependabot alerts
```

The role's trust policy must pin the repository and branch
(`token.actions.githubusercontent.com:sub` = `repo:acme/compliance:ref:refs/heads/main`) and the
audience `sts.amazonaws.com`. Harden the workflow itself: pin third-party actions by full commit
SHA, set `permissions: {}` at workflow level and grant `id-token: write` / `contents: read` per
job only.

## Testing the Collectors

Collectors are code that produces audit evidence: they get tests like any other code, and the
tests themselves are part of the IPE story.

```python
import json, boto3, pytest, secrets
from datetime import datetime, timezone, timedelta
from moto import mock_aws
import soc2_evidence as ev

@mock_aws
def test_aws_collectors():
    iam = boto3.client("iam", region_name="us-east-1")
    # create_login_profile requires a password; it is generated per run and never
    # leaves the moto process. Collector credentials in CI come from the
    # environment or the OIDC role, never from a literal in a test.
    iam.create_user(UserName="alice")
    iam.create_login_profile(UserName="alice", Password=secrets.token_urlsafe(24))
    iam.create_user(UserName="ci"); iam.create_access_key(UserName="ci")
    r = ev.iam_credential_report(iam)
    assert r["count"] >= 2
    assert {"user": "alice", "issue": "console password without MFA"} in r["flags"]
    from botocore.config import Config
    s3 = boto3.client("s3", region_name="us-east-1", config=Config(s3={"addressing_style": "path"}))  # moto quirk
    s3.create_bucket(Bucket="logs"); s3.create_bucket(Bucket="data")
    s3.put_public_access_block(Bucket="data", PublicAccessBlockConfiguration={k: True for k in ("BlockPublicAcls","IgnorePublicAcls","BlockPublicPolicy","RestrictPublicBuckets")})
    b = ev.s3_bucket_controls(s3)
    assert [f["bucket"] for f in b["flags"]] == ["logs"]
    ct = boto3.client("cloudtrail", region_name="us-east-1")
    ct.create_trail(Name="org", S3BucketName="logs", IsMultiRegionTrail=True, EnableLogFileValidation=True)
    c = ev.cloudtrail_status(ct)
    assert any(f["issue"] == "is_logging is false" for f in c["flags"])
    ct.start_logging(Name="org")
    c = ev.cloudtrail_status(ct)
    assert c["flags"] == [], c
    s3.create_bucket(Bucket="evidence", ObjectLockEnabledForBucket=True)
    store = ev.EvidenceStore(bucket="evidence", period="2026-H2", s3=s3)
    key = store.put("CC6-06", "iam-credential-report", r)
    mkey = store.close()
    head = s3.head_object(Bucket="evidence", Key=key)
    assert head["ObjectLockMode"] == "COMPLIANCE"
    body = s3.get_object(Bucket="evidence", Key=mkey)["Body"].read()
    assert json.loads(body)["data"][0]["key"] == key

@mock_aws
def test_guardduty():
    sess = boto3.session.Session(region_name="us-east-1")
    sess.client("guardduty", region_name="eu-west-3").create_detector(Enable=True)
    g = ev.guardduty_coverage(sess)
    st = {r["region"]: r["status"] for r in g["regions"]}
    assert st["eu-west-3"] == "ENABLED" and st["us-east-1"] == "NONE"

def test_github_and_recon():
    def get(path):
        if path.endswith("/rules/branches/main"):
            return [{"type": "pull_request", "ruleset_id": 7, "parameters": {"required_approving_review_count": 1}},
                    {"type": "required_status_checks", "ruleset_id": 7, "parameters": {}}]
        return {"bypass_actors": [{"actor_type": "OrganizationAdmin", "bypass_mode": "always"}]}
    r = ev.branch_rules("o", "r", get=get)
    issues = [f["issue"] for f in r["flags"]]
    assert "force pushes not blocked" in issues and any("bypass" in i for i in issues)
    old = (datetime.now(timezone.utc) - timedelta(days=40)).isoformat()
    d = ev.dependabot_sla("o", "r", lines=lambda p: [{"number": 1, "created_at": old, "html_url": "u",
        "security_advisory": {"severity": "high"}, "dependency": {"package": {"name": "lodash"}}}])
    assert d["breaches"][0]["package"] == "lodash"
    rec = ev.offboarding_reconciliation(
        [{"email": "a@x", "termination_at": "2026-10-02T17:00:00+00:00"},   # Friday
         {"email": "b@x", "termination_at": "2026-10-02T17:00:00+00:00"},
         {"email": "c@x", "termination_at": "2026-10-02T17:00:00+00:00"}],
        {"a@x": {"deactivated_at": "2026-10-05T09:00:00+00:00"},          # Monday: 1 bd
         "b@x": {"deactivated_at": "2026-10-07T09:00:00+00:00"},          # Wed: 3 bd
         "c@x": {"deactivated_at": None}})
    assert [x["result"] for x in rec["rows"]] == ["ok", "LATE", "STILL ACTIVE"]
```

Run with `AWS_ACCESS_KEY_ID=testing AWS_SECRET_ACCESS_KEY=testing AWS_DEFAULT_REGION=us-east-1
python -m pytest -q`. Moto requires path-style S3 addressing with recent botocore, hence the
`Config` in the test.

## Population Completeness and IPE

For each event-driven control, document how the population is proven complete:

| Control                       | Population source                                | Completeness check                                                                                                              |
| ----------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| CC6-02 Access provisioning    | IdP group-membership change log                  | Count of changes = count of approved requests + documented automated (SCIM) changes                                             |
| CC6-03 Deprovisioning         | HRIS terminations                                | `offboarding_reconciliation` joins every termination to an IdP deactivation; unmatched rows investigated (contractors, aliases) |
| CC8-01 Change management      | Merged PRs to default branches of in-scope repos | Repo list reconciled to the system description; deploy log commits ⊆ merged PR commits                                          |
| CC7-06 Incidents              | Incident tracker                                 | Alerts escalated in SIEM ⊆ incident tickets or documented false positives                                                       |
| CC1-01 Policy acknowledgement | HRIS active staff                                | Active staff count = acknowledgements + documented exceptions (leave)                                                           |

Keep with each extraction: the code version (git SHA), parameters, run time, the identity used,
and the output hash. That is what lets the auditor rely on a system-generated report.

## What Not to Automate

- **Judgement controls** — risk assessment, management review, vendor SOC 2 report review: the
  evidence is a signed, reasoned document, not a script output.
- **Pass/fail "effectiveness scores"** — operating effectiveness is the auditor's conclusion on
  samples; a dashboard percentage is at most an internal early-warning signal.
- **Screenshots** — use only where no API exists, with the URL and timestamp visible, and
  replace them when an API becomes available.
