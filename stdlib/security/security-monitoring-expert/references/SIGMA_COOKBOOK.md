# Sigma Cookbook

Reference material for the `security-monitoring-expert` skill. See [SKILL.md](../SKILL.md).

Every rule, filter, pipeline and test below was validated on 2026-10-08 with sigma-cli 3.1.0,
pySigma 1.5.1 (with the Splunk, Elasticsearch and SQLite backends) and `sigma check`
against ATT&CK Enterprise v19.2 data, and passes the CI harness in section 8.

## Contents

1. Rule anatomy and house conventions
2. Rule: Entra ID consent to an app with high-risk scopes (illicit consent grant)
3. Rule: AWS root user console sign-in
4. Rule: CloudTrail logging stopped or reconfigured (Defense Impairment)
5. Rule: AWS canary access key used (honeytoken)
6. Rule: Kubernetes exec or attach into a pod
7. Correlation: Okta password spray from a single source
8. Why "impossible travel" is a bad rule — and what to write instead
9. Tuning without forking: Sigma filters
10. Processing pipelines: mapping rules onto your schema
11. Converting: sigma-cli and the pySigma API
12. CI: labelled events, the test harness and the workflow
13. ATT&CK v19 re-tagging and coverage layers
14. Pitfalls

---

## 1. Rule Anatomy and House Conventions

Sigma specification 2.1.0 makes only `title`, `logsource` and `detection` mandatory. House
style requires more, because a rule without an ID, owner, status and false-positive notes
cannot be governed.

| Field                  | Rule                                                                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `title`                | What is detected, in ≤ 80 characters, no "Detects …"                                                                                        |
| `id`                   | Random UUID v4, never changed after publication; `related:` links forks/obsoletes                                                           |
| `name`                 | Required only on rules referenced by correlations (unique, snake_case)                                                                      |
| `status`               | `experimental` → `test` → `stable`; `deprecated` / `unsupported` instead of deleting                                                        |
| `description`          | The hypothesis and why the behaviour matters                                                                                                |
| `references`, `author` | Primary sources; team or person accountable                                                                                                 |
| `date`, `modified`     | `YYYY-MM-DD` (Sigma 2.x; the old `YYYY/MM/DD` is invalid)                                                                                   |
| `tags`                 | ATT&CK v19 tactic(s) **and** technique: `attack.credential-access`, `attack.t1528`                                                          |
| `logsource`            | At least one of `category`, `product`, `service`; `definition` documents prerequisites                                                      |
| `detection`            | `selection*` for what must match, `filter_main_*` for always-excluded benign cases, `filter_optional_*` for environment-specific exclusions |
| `falsepositives`       | Concrete benign activity and how to recognise it                                                                                            |
| `level`                | `informational` (building block) · `low` · `medium` · `high` · `critical`                                                                   |

Mapping the status field onto the detection lifecycle: `experimental` = stages 3–4
(written, tested on samples); `test` = stage 5–6 (deployed, being tuned); `stable` = precision
target met for 30 days; `deprecated` = stage 7.

## 2. Rule: Entra ID Consent to an App With High-Risk Scopes

Illicit consent grant: the victim clicks "Accept" on a convincing OAuth prompt and the
attacker's app receives a refresh token for the mailbox. Password resets and MFA do not
revoke it — only removing the grant does. ATT&CK: T1528 _Steal Application Access Token_
(Detection Strategy DET0515, Identity Provider analytic AN1425).

```yaml
title: Entra ID Consent Granted To Application With High-Risk Delegated Scopes
id: ee2b24ae-d97a-4be1-956c-05bdd5273caf
status: experimental
description: |
  Detects a successful user or admin consent to an application whose granted delegated
  permissions include mailbox, file or directory write scopes - the shape of an illicit
  consent grant (OAuth phishing). The token the attacker obtains survives password resets
  and MFA, so this is a credential-theft event, not a configuration change.
  Expects the Entra ID AuditLogs table as exported by diagnostic settings, where
  TargetResources holds the serialised modifiedProperties (ConsentAction.Permissions).
references:
  - https://learn.microsoft.com/en-us/defender-office-365/detect-and-remediate-illicit-consent-grants
  - https://attack.mitre.org/techniques/T1528/
author: PCL Standard Library
date: 2026-10-08
tags:
  - attack.credential-access
  - attack.t1528
logsource:
  product: azure
  service: auditlogs
  definition: 'Requirements: Entra ID AuditLogs via diagnostic settings (Log Analytics schema)'
detection:
  selection:
    OperationName: 'Consent to application'
    Result: 'success'
  selection_scopes:
    TargetResources|contains:
      - 'Mail.Read'
      - 'Mail.Send'
      - 'MailboxSettings.ReadWrite'
      - 'Files.ReadWrite.All'
      - 'Sites.ReadWrite.All'
      - 'Directory.ReadWrite.All'
      - 'full_access_as_user'
  condition: selection and selection_scopes
falsepositives:
  - Sanctioned line-of-business or productivity apps - prefer an admin-consent workflow and verified publishers so legitimate grants never reach this rule
level: high
```

Design notes:

- `TargetResources|contains` matches against the serialised array. That is deliberate
  portability: the permission list lives in `modifiedProperties[].newValue`, whose shape
  differs between the Log Analytics table, the Graph API and event-hub exports. Native KQL
  can parse it precisely; Sigma stays honest about the field it can reach.
- `Mail.Read` also matches `Mail.ReadWrite` and `Mail.ReadBasic`, which is the intent.
- The best control is preventive: restrict user consent to verified publishers and
  low-risk scopes, with an admin consent workflow. Then this rule fires rarely and every hit
  matters.

## 3. Rule: AWS Root User Console Sign-In

```yaml
title: AWS Root User Console Sign-In
id: 4f1b7a52-2c0e-4d8a-9f61-6a3f0c2b9e11
status: stable
description: |
  Detects a successful AWS Management Console sign-in by the account root user.
  Root should be locked away behind hardware MFA and used only for the short list of
  tasks that require it, so every sign-in deserves a human look.
references:
  - https://docs.aws.amazon.com/IAM/latest/UserGuide/root-user-tasks.html
  - https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-event-reference-aws-console-sign-in-events.html
author: PCL Standard Library
date: 2026-10-08
tags:
  - attack.initial-access
  - attack.persistence
  - attack.privilege-escalation
  - attack.stealth
  - attack.t1078.004
logsource:
  product: aws
  service: cloudtrail
detection:
  selection:
    eventSource: signin.amazonaws.com
    eventName: ConsoleLogin
    userIdentity.type: Root
    responseElements.ConsoleLogin: Success
  condition: selection
falsepositives:
  - Planned root-only tasks (closing the account, changing the support plan, restoring IAM admin access) - pair with a change ticket
level: high
```

Why `eventSource` and `responseElements.ConsoleLogin` are both present: `ConsoleLogin`
events record failures too, and a failed root sign-in is a different (lower) signal. The
SigmaHQ rule _AWS Root Credentials_ (`8ad1600d-…`) covers any root API use; this one is
the narrower, higher-precision sign-in case suitable for P1 paging.

## 4. Rule: CloudTrail Logging Stopped or Reconfigured

ATT&CK v19 moved this behaviour from T1562.008 (revoked) to **T1685.002 _Disable or Modify
Cloud Log_** under the new **Defense Impairment** tactic (DET0289, IaaS analytic AN0801).

```yaml
title: AWS CloudTrail Logging Stopped, Deleted Or Reconfigured
id: 8d03006a-b447-4c6a-9e61-1b901a6d31e0
status: stable
description: |
  Detects API calls that stop, delete or narrow CloudTrail trails or CloudTrail Lake event
  data stores. Blinding the audit trail is an early step after cloud account takeover.
  Failed attempts are kept on purpose: a denied StopLogging is an attacker probing permissions.
references:
  - https://docs.aws.amazon.com/awscloudtrail/latest/APIReference/API_Operations.html
  - https://attack.mitre.org/techniques/T1685/002/
author: PCL Standard Library
date: 2026-10-08
tags:
  - attack.defense-impairment
  - attack.t1685.002
logsource:
  product: aws
  service: cloudtrail
detection:
  selection:
    eventSource: 'cloudtrail.amazonaws.com'
    eventName:
      - 'StopLogging'
      - 'DeleteTrail'
      - 'UpdateTrail'
      - 'PutEventSelectors'
      - 'DeleteEventDataStore'
      - 'StopEventDataStoreIngestion'
  condition: selection
falsepositives:
  - Infrastructure-as-code pipelines updating trail configuration - match their role ARN in a Sigma filter rather than editing this rule
level: high
```

Failed attempts are intentionally not filtered: an `AccessDenied` on `StopLogging` is an
attacker testing what a stolen role can do.

## 5. Rule: AWS Canary Access Key Used

A honeytoken rule needs no tuning: the key is attached to an IAM user with **no
permissions** and is planted where attackers look (repositories, CI variables, `~/.aws/
credentials` on build hosts, wiki pages). Every API call made with it — even a denied
`sts:GetCallerIdentity` — is logged by CloudTrail and is a true positive.

```yaml
title: AWS Canary Access Key Used
id: 6eab4594-af8b-46a9-9413-ec4f4a40b157
status: stable
description: |
  Detects any API call made with a honeytoken access key planted in code, CI variables or
  developer laptops. The key belongs to a zero-permission IAM user that no legitimate
  process uses, so every hit is a true positive: someone found and tried a stolen credential.
references:
  - https://attack.mitre.org/techniques/T1552/001/
author: PCL Standard Library
date: 2026-10-08
tags:
  - attack.credential-access
  - attack.t1552.001
  - attack.initial-access
  - attack.t1078.004
logsource:
  product: aws
  service: cloudtrail
detection:
  selection:
    userIdentity.accessKeyId:
      # One entry per planted canary key ID (AKIA-prefixed, 20 characters).
      - '<canary-access-key-id>'
  condition: selection
falsepositives:
  - None expected - verify the planted key list is current after each canary rotation
level: critical
```

Replace the placeholder with your planted key IDs — a list, since canaries are rotated and
several can be live at once — and keep that list in the same repository as the canary
inventory. Do not paste AWS's published documentation example key here: it appears in
public samples, so a rule matching it fires on copied documentation rather than on your
canary.

## 6. Rule: Kubernetes Exec or Attach Into a Pod

ATT&CK T1609 _Container Administration Command_ (DET0065, analytic AN0177). Requires an
API server audit policy that records `pods/exec` (see the catalogue's audit policy).

```yaml
title: Kubernetes Interactive Exec Or Attach Into A Pod
id: 75134247-9626-43ac-b1c2-fceec6a92d80
status: test
description: |
  Detects a request to exec into or attach to a running container through the API server
  (kubectl exec / kubectl attach). In production clusters this should be rare, attributable
  and ticketed; an exec by an unexpected identity is a strong lateral-movement signal.
references:
  - https://kubernetes.io/docs/tasks/debug/debug-cluster/audit/
  - https://attack.mitre.org/techniques/T1609/
author: PCL Standard Library
date: 2026-10-08
tags:
  - attack.execution
  - attack.t1609
logsource:
  category: application
  product: kubernetes
  service: audit
detection:
  selection:
    verb: 'create'
    objectRef.resource: 'pods'
    objectRef.subresource:
      - 'exec'
      - 'attach'
  filter_optional_sandbox:
    objectRef.namespace|startswith: 'sandbox-'
  condition: selection and not 1 of filter_optional_*
falsepositives:
  - Break-glass debugging by on-call engineers - require a ticket reference and route to a lower tier when the identity is in the on-call group
level: medium
```

`filter_optional_*` is the SigmaHQ convention for exclusions a deployer may remove. For
production, raise to `high` and route by namespace, or split into two rules: exec by a
human identity (P2) and exec by a service account (P1 — workloads should not exec).

## 7. Correlation: Okta Password Spray From a Single Source

Correlation rules (Sigma 2.x) keep thresholds portable. The base rule is a building block
(`level: informational`, carries `name:`); the correlation references it and raises the
level. ATT&CK T1110.003 (DET0487 has analytics for Entra, Okta-style SaaS, Windows, Linux
and others).

```yaml
title: Okta Primary Authentication Failure
id: f287d9f4-c397-4083-999b-42049d1ee410
name: okta_primary_auth_failure
status: test
description: Failed Okta sign-in at the primary authentication step. Building block for correlation; too noisy to alert on alone.
references:
  - https://developer.okta.com/docs/reference/api/event-types/
author: PCL Standard Library
date: 2026-10-08
tags:
  - attack.credential-access
  - attack.t1110.003
logsource:
  product: okta
  service: okta
detection:
  selection:
    eventType: 'user.session.start'
    outcome.result: 'FAILURE'
  condition: selection
falsepositives:
  - Users mistyping passwords - expected; this rule is a building block and never alerts alone
level: informational
---
title: Okta Password Spray From Single Source
id: be117242-3176-4dd8-a253-7e88425513f5
status: test
description: |
  Fifteen or more distinct accounts failing primary authentication from the same source IP
  within ten minutes. Distinct-account count, not failure count, is what separates spraying
  from one user fumbling a password.
references:
  - https://attack.mitre.org/techniques/T1110/003/
author: PCL Standard Library
date: 2026-10-08
tags:
  - attack.credential-access
  - attack.t1110.003
correlation:
  type: value_count
  rules:
    - okta_primary_auth_failure
  group-by:
    - client.ipAddress
  timespan: 10m
  condition:
    field: actor.alternateId
    gte: 15
falsepositives:
  - Shared egress (corporate NAT, VDI pools) during an SSO outage - exclude known egress ranges with a filter
level: high
```

Converted for Splunk (with the pipeline from section 10):

```
sourcetype="OktaIM2:log" eventType="user.session.start" outcome.result="FAILURE"

| bin _time span=10m
| stats dc(actor.alternateId) as value_count by _time client.ipAddress

| search value_count >= 15
```

Counting **distinct accounts** per source separates spraying from one user fumbling a
password (which `event_count` would flag). A distributed spray across many IPs evades this
rule by design — catch it with a second correlation grouped by target application or by
`outcome.reason`, or with a per-tenant failure-rate baseline.

## 8. Why "Impossible Travel" Is a Bad Rule

The classic rule: two sign-ins for one user whose geo-IP locations imply a speed above
~900 km/h. It is one of the noisiest detections in production because each assumption fails
routinely:

| Assumption                           | Reality                                                                                          |
| ------------------------------------ | ------------------------------------------------------------------------------------------------ |
| The IP is where the user is          | VPNs, ZTNA/SSE egress, iCloud Private Relay, mobile carrier gateways, corporate proxies          |
| Geo-IP is accurate                   | Country-level is usually fine; city-level is often wrong, and IPv6 ranges are poorly located     |
| Each sign-in is an interactive human | Token refreshes and background sync by mail/calendar clients from cloud infrastructure           |
| Attackers come from far away         | Attackers routinely use residential proxies **in the victim's country** precisely to defeat this |

So it fails twice: high false-positive rate _and_ poor recall against competent attackers.
Write these instead:

1. **Session/token replay**: the same session or refresh-token family presented from two
   different ASNs or device fingerprints (catalogue event `authn.session.anomaly`). This is
   what adversary-in-the-middle phishing kits produce, and it is precise.
2. **Sign-in from anonymising infrastructure** (hosting ASNs, Tor, commercial VPN ranges)
   for accounts that never use it — enrichment, then a P3 risk contribution.
3. **Sequences that follow account takeover**, as `temporal_ordered` correlations: risky
   sign-in → MFA method registered (T1098.005), or → inbox rule created, or → OAuth consent.
4. If your IdP already computes impossible travel, consume its risk signal as an
   **aggregate (P3) input**, never as a stand-alone page.

## 9. Tuning Without Forking: Sigma Filters

A filter document (Sigma filters specification, 2.1.0) applies an exclusion to named rules
at conversion time. The upstream rule stays untouched and the exclusion is reviewable on
its own.

```yaml
title: Exclude the Terraform deployment role from CloudTrail configuration alerts
id: 95302c4d-fda3-45fc-a5a8-ebcf2a348080
description: Trail changes are made only by the IaC pipeline role; anything else still alerts.
logsource:
  product: aws
  service: cloudtrail
filter:
  rules:
    - 8d03006a-b447-4c6a-9e61-1b901a6d31e0 # AWS CloudTrail Logging Stopped, Deleted Or Reconfigured
  selection:
    userIdentity.arn|startswith: 'arn:aws:sts::111122223333:assumed-role/terraform-deploy/'
    eventName:
      - 'UpdateTrail'
      - 'PutEventSelectors'
  condition: not selection
```

```bash
sigma convert -t splunk -p pipelines/splunk_aws_cloudtrail.yml \
  --filter filters/prod.yml rules/aws_cloudtrail_logging_tampering.yml
```

```
index="aws" sourcetype="aws:cloudtrail" eventSource="cloudtrail.amazonaws.com" eventName IN ("StopLogging", "DeleteTrail", "UpdateTrail", "PutEventSelectors", "DeleteEventDataStore", "StopEventDataStoreIngestion") NOT (userIdentity.arn="arn:aws:sts::111122223333:assumed-role/terraform-deploy/*" eventName IN ("UpdateTrail", "PutEventSelectors"))
```

The filter's `condition: not selection` is ANDed into the rule. Scope exclusions as narrowly
as the change ticket that justifies them: role **and** event names, not the role alone.

## 10. Processing Pipelines

Backends refuse (or silently mis-convert) rules for log sources their shipped pipelines do
not know. On 2026-10-08, `splunk_cim` rejected all cloud rules ("Rule type not yet supported
by the Splunk data model CIM pipeline"), and `ecs_kubernetes` mapped `verb` but left
`objectRef.*` unmapped. Write a small pipeline per source:

```yaml
name: Splunk Add-on for AWS - CloudTrail
priority: 30
transformations:
  - id: cloudtrail_index_and_sourcetype
    type: add_condition
    conditions:
      index: aws
      sourcetype: aws:cloudtrail
    rule_conditions:
      - type: logsource
        product: aws
        service: cloudtrail
  - id: okta_sourcetype
    type: add_condition
    conditions:
      sourcetype: OktaIM2:log
    rule_conditions:
      - type: logsource
        product: okta
        service: okta
```

Pipelines also do `field_name_mapping`, `replace_string`, `drop_detection_item` and more;
list what is installed with `sigma list pipelines`. Keep pipelines in the detection repo,
versioned and tested with the rules.

## 11. Converting

```bash
python3 -m pip install sigma-cli                 # 3.x
sigma plugin list                                # available backends and pipelines
sigma plugin install splunk                      # also: elasticsearch, kusto, crowdstrike, sqlite, …
sigma list targets
sigma list pipelines
sigma list formats splunk
sigma check -i -c sigma_check.yml rules/         # -i: fail on validation issues (CI)
sigma convert -t splunk -p pipelines/splunk_aws_cloudtrail.yml rules/aws/
sigma convert -t splunk -p pipelines/splunk_aws_cloudtrail.yml -f savedsearches -o savedsearches.conf rules/aws/
sigma convert -t esql -p ecs_kubernetes rules/k8s/        # read the output: check every field mapped
sigma analyze attack count attack-layer.json rules/       # ATT&CK Navigator heatmap
```

`sigma check` downloads ATT&CK (and D3FEND) reference data on first use; in restricted CI
runners, pre-seed it or exclude the validators that need it:

```yaml
# sigma_check.yml
validators:
  - all
  - -d3_fendtag # needs d3fend.mitre.org; re-enable where egress allows
  - -tlptag
  - -tlpv1_tag
exclusions: {}
```

The same conversion from Python, for custom deployment tooling:

```python
from pathlib import Path

from sigma.backends.splunk import SplunkBackend
from sigma.collection import SigmaCollection
from sigma.processing.pipeline import ProcessingPipeline

pipeline = ProcessingPipeline.from_yaml(Path("pipelines/splunk_aws_cloudtrail.yml").read_text())
backend = SplunkBackend(processing_pipeline=pipeline)

for path in sorted(Path("rules").rglob("*.yml")):
    # One file = one collection, so a correlation and its base rules resolve together.
    collection = SigmaCollection.from_yaml(path.read_text())
    for query in backend.convert(collection):
        print(f"--- {path.name}\n{query}")
```

## 12. CI: Labelled Events, Harness and Workflow

Repository layout:

```
detections/
├── rules/<source>/<rule>.yml
├── filters/<environment>.yml
├── pipelines/<backend>_<source>.yml
├── tests/<rule-stem>/cases.json        # {"match": [...], "no_match": [...]}
├── test_rules.py
└── sigma_check.yml
```

`cases.json` holds real (sanitised) events. A case is one event, or an array of events for
correlation rules:

```json
{
  "match": [
    {
      "eventSource": "signin.amazonaws.com",
      "eventName": "ConsoleLogin",
      "userIdentity": {
        "type": "Root",
        "arn": "arn:aws:iam::123456789012:root"
      },
      "responseElements": {
        "ConsoleLogin": "Success"
      },
      "sourceIPAddress": "198.51.100.7"
    }
  ],
  "no_match": [
    {
      "eventSource": "signin.amazonaws.com",
      "eventName": "ConsoleLogin",
      "userIdentity": {
        "type": "Root"
      },
      "responseElements": {
        "ConsoleLogin": "Failure"
      }
    },
    {
      "eventSource": "signin.amazonaws.com",
      "eventName": "ConsoleLogin",
      "userIdentity": {
        "type": "IAMUser",
        "userName": "alice"
      },
      "responseElements": {
        "ConsoleLogin": "Success"
      }
    }
  ]
}
```

The harness compiles each rule with pySigma's SQLite backend and runs it against an
in-memory table built from the cases, so it tests the rule's actual logic — including
correlations, which the SQLite backend implements with window queries over a `timestamp`
column:

```python
"""Run every Sigma rule against its labelled sample events (pytest).

Layout: rules/<stem>.yml and tests/<stem>/cases.json:
    {"match": [case, ...], "no_match": [case, ...]}
A case is one event (object) or a set of events (array) inserted together - sets are how
correlation rules (thresholds, sequences) are tested. Rules are compiled with the pySigma
SQLite backend and run in an in-memory database, so CI exercises the real rule logic.
Correlation cases need a "timestamp" field ("2026-10-08T10:00:00Z").
"""
import json
import re
import sqlite3
from pathlib import Path

import pytest
from sigma.backends.sqlite import sqliteBackend
from sigma.collection import SigmaCollection

ROOT = Path(__file__).parent
RULES = sorted((ROOT / "rules").rglob("*.yml"))


def flatten(event: dict, prefix: str = "") -> dict:
    """{"a": {"b": 1}} -> {"a.b": 1}: Sigma field names address nested JSON with dots."""
    flat = {}
    for key, value in event.items():
        name = f"{prefix}{key}"
        if isinstance(value, dict):
            flat.update(flatten(value, f"{name}."))
        else:
            flat[name] = json.dumps(value) if isinstance(value, list) else value
    return flat


def fires(query: str, case: dict | list) -> bool:
    rows = [flatten(e) for e in (case if isinstance(case, list) else [case])]
    columns = {c for row in rows for c in row} | {"timestamp"}
    while True:  # add any column the rule references but no event has (as NULL)
        db = sqlite3.connect(":memory:")
        db.execute(f"CREATE TABLE logs ({', '.join(f'`{c}`' for c in sorted(columns))})")
        for row in rows:
            cols = ", ".join(f"`{c}`" for c in row)
            db.execute(f"INSERT INTO logs ({cols}) VALUES ({', '.join('?' * len(row))})",
                       list(row.values()))
        try:
            return db.execute(query).fetchone() is not None
        except sqlite3.OperationalError as exc:
            missing = re.match(r"no such column: `?([^`]+)`?", str(exc))
            if not missing:
                raise
            columns.add(missing.group(1))
        finally:
            db.close()


@pytest.mark.parametrize("rule_path", RULES, ids=lambda p: p.stem)
def test_rule_against_samples(rule_path: Path) -> None:
    cases_file = ROOT / "tests" / rule_path.stem / "cases.json"
    assert cases_file.exists(), f"every rule needs labelled samples: {cases_file}"
    cases = json.loads(cases_file.read_text())
    assert cases.get("match"), "at least one true-positive case is required"

    queries = sqliteBackend().convert(SigmaCollection.from_yaml(rule_path.read_text()))
    assert len(queries) == 1, "one detection (or one correlation) per file"
    for case in cases["match"]:
        assert fires(queries[0], case), f"missed true positive: {case}"
    for case in cases.get("no_match", []):
        assert not fires(queries[0], case), f"false positive: {case}"
```

The SQLite backend compares with `=` (case-sensitive) and `LIKE` (case-insensitive for
ASCII) — use the exact case of real events in fixtures, and run a second smoke test on the
production backend where possible (a saved search against a replay index).

```yaml
# .github/workflows/detections.yml
name: detections
on:
  pull_request:
    paths: ['detections/**']
permissions: {}
jobs:
  test:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    defaults:
      run:
        working-directory: detections
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-python@5fda3b95a4ea91299a34e894583c3862153e4b97 # v7.0.0
        with:
          python-version: '3.13'
      - run: python -m pip install -r requirements-ci.txt # pinned sigma-cli, pysigma backends, pytest
      - run: python scripts/sigma_lint.py --strict rules filters
      - run: sigma check -i -c sigma_check.yml rules
      - run: python -m pytest -q test_rules.py
      - run: sigma convert -t splunk -p pipelines/splunk_aws_cloudtrail.yml --filter filters/prod.yml -o /tmp/aws.spl rules/aws
```

Pin `requirements-ci.txt` with hashes (`pip-compile --generate-hashes`): detection tooling
is part of your supply chain.

## 13. ATT&CK v19 Re-Tagging and Coverage

| Before (≤ v18)                     | v19                                                           | Notes                                                                              |
| ---------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `attack.defense-evasion`           | `attack.stealth` or `attack.defense-impairment`               | TA0005 keeps its ID as _Stealth_; TA0112 is new                                    |
| `attack.t1562` _Impair Defenses_   | `attack.t1685` _Disable or Modify Tools_                      | T1562 revoked                                                                      |
| `attack.t1562.001`                 | `attack.t1685`                                                |                                                                                    |
| `attack.t1562.002`                 | `attack.t1685.001` _Disable or Modify Windows Event Log_      |                                                                                    |
| `attack.t1562.004`                 | `attack.t1686` _Disable or Modify System Firewall_            |                                                                                    |
| `attack.t1562.007`                 | `attack.t1686.001` _Cloud Firewall_                           |                                                                                    |
| `attack.t1562.008`                 | `attack.t1685.002` _Disable or Modify Cloud Log_              |                                                                                    |
| `attack.t1562.012`                 | `attack.t1685.004` _Disable or Modify Linux Audit System Log_ |                                                                                    |
| `attack.t1070.001` / `.002`        | `attack.t1685.005` / `.006` (log clearing)                    | Other T1070 sub-techniques stay under Stealth                                      |
| Data source tags (`attack.ds0005`) | —                                                             | Data Sources were deprecated in v18; map to Detection Strategies/Analytics instead |

`scripts/sigma_lint.py` flags the retired tactic tag and revoked IDs with their replacement.
SigmaHQ's own rule repository already uses `attack.stealth` and `attack.defense-impairment`;
the Sigma tags appendix (2.1.0, Aug 2025) predates v19 and still lists `defense-evasion`.

**Coverage layers.** `sigma analyze attack count layer.json rules/` produces an ATT&CK
Navigator layer scored by rule count — useful as a map of _intent_. Generate it only from
rules at `status: test` or `stable` (`-T test`) and overlay validation state from your
emulation runs before showing it to anyone; otherwise the heatmap reports rules, not
detection. Record the ATT&CK version (`v19.2`) in the layer metadata.

**Using Detection Strategies.** For each priority technique, open its Detection Strategy
(e.g. `DET0546` for T1078.004) and compare each platform Analytic's log sources and
"mutable elements" (tunable thresholds, allow-lists) with your rule. The gap list —
platforms with an analytic but no rule, or rules relying on a log source you do not
collect — is your backlog.

## 14. Pitfalls

- **Unmapped fields match nothing.** Always read the converted query; add a CI smoke test
  that runs it against a replay index.
- **`|contains` on huge fields** (serialised JSON, command lines) is slow in some backends;
  narrow with an exact-match selection first.
- **Wildcards in values** (`*`, `?`) are interpreted; escape literal ones (`\*`) or use
  modifiers (`|contains`, `|startswith`) instead of embedded wildcards.
- **`all of them`** silently includes filters you add later; prefer `all of selection_*`.
- **Case**: Sigma is case-insensitive by default; `|cased` when case matters (base64,
  tokens). Backends emulate this differently.
- **Timestamps in correlations** follow the backend's notion of time (ingest vs event time);
  late-arriving events can fall outside the window.
- **Rule IDs are forever.** Changing `id` breaks suppression lists, metrics history and
  filter references; use `related: [{id: …, type: derived}]` for forks.
