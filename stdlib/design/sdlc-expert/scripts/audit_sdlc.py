#!/usr/bin/env python3
"""
audit_sdlc.py — executable audit harness for the sdlc-expert skill.

Audits a repository and its life-cycle charter against the mechanically decidable
invariants (L1-L17) from SKILL.md.
Standard library only. No network. No dependencies.

    python audit_sdlc.py .
    python audit_sdlc.py . --charter sdlc.charter.yaml --json --fail-on error
    python audit_sdlc.py . --only pipeline,release --risk R3
    python audit_sdlc.py --list-checks

Exit codes:
    0  no finding at or above --fail-on (default: error)
    1  at least one finding at or above --fail-on
    2  usage error, unreadable input, or nothing to audit

WHAT THIS HARNESS CAN AND CANNOT DECIDE

Most of what the nine gates ask cannot be decided from repository contents.
"Has the rollback been executed outside production?" "Does at least one measure
come from a perception survey?" No file answers those. So the team declares them
in a machine-readable life-cycle charter (assets/sdlc.charter.yaml) and this
harness audits the repository AND the charter — including the charter's own
staleness, its missing fields, and the places where it contradicts what the
repository actually shows.

Every check therefore declares a `source`:

    repo     the harness read the repository. It checked a FACT.
    charter  the harness read the charter. It checked a CLAIM.
    both     the harness compared the claim against the repository.

Every finding's hint says which. That distinction is this harness's integrity:
a claim is dated, owned, reviewable and diffable, but it is not evidence, and a
control you claimed but never ran is worse than one you never claimed.

`min_risk` is the lowest risk class at which a check applies, taken from the
control matrices in references/security.md §10 and references/supply-chain.md §8
(the lowest class at which the control is REQUIRED, not merely recommended).
`--risk` runs only checks at or below the given class; the default is R2.

DELIBERATE NON-FINDINGS

  * A GitHub Action pinned to a major tag (`@v7`) is not an error when the line
    carries a comment recording the exact version it resolved to — that is the
    convention references/build-pipeline.md §9 uses and verifies. Without such a
    comment it is a warning, because the tag is mutable. Only `@main`,
    `@master`, `@latest` and an unpinned `uses:` are errors.
  * The harness never judges whether a requirement is the right one, whether an
    SLO target is sensible, or whether a threat model found the real threats.
    Zero findings is a floor. assets/PHASE-GATE.checklist.md is the rest.

JSON output schema (stable):

    {
      "version": "1.0.0",
      "root": "<path audited>",
      "charter": "<path or null>",
      "risk": "R2",
      "summary": {"error": n, "warn": n, "info": n, "files": n, "checks": n},
      "findings": [
        {"check": "RD011", "severity": "error", "group": "release",
         "invariant": "L8", "source": "both", "min_risk": "R1",
         "file": "sdlc.charter.yaml", "line": 214,
         "message": "...", "hint": "..."}
      ]
    }

"files" counts the artefact files inspected; "checks" the number active at the
selected risk class.
"""

from __future__ import annotations

import argparse
import csv
import datetime as _dt
import json
import os
import re
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

VERSION = "1.0.0"

SEVERITY_ORDER: Dict[str, int] = {"info": 1, "warn": 2, "error": 3}
RISK_ORDER: Dict[str, int] = {"R0": 0, "R1": 1, "R2": 2, "R3": 3, "R4": 4}
RISK_CLASSES: Tuple[str, ...] = ("R0", "R1", "R2", "R3", "R4")

# Cap per check, so one systemic mistake cannot bury the rest of the report.
MAX_FINDINGS_PER_CHECK = 12

# Directories never walked.
SKIP_DIRS: Set[str] = {
    "node_modules", ".git", "venv", ".venv", "env", "dist", "build", "target",
    "vendor", "__pycache__", ".tox", ".mypy_cache", ".pytest_cache", ".ruff_cache",
    "site-packages", ".idea", ".gradle", "coverage", ".next", ".terraform",
}

# Where a charter is looked for when --charter is not given.
CHARTER_CANDIDATES: Tuple[str, ...] = (
    "sdlc.charter.yaml", "sdlc.charter.yml",
    ".sdlc/charter.yaml", ".sdlc/charter.yml",
    "docs/sdlc.charter.yaml", "docs/sdlc.charter.yml",
)

# --------------------------------------------------------------------------- #
# Check catalogue — the documentation of what this harness decides
# --------------------------------------------------------------------------- #

CHECKS: Dict[str, Dict[str, str]] = {
    # -- charter ------------------------------------------------------------ #
    "CH001": {"group": "charter", "inv": "L1", "sev": "error", "source": "repo", "min_risk": "R0",
              "title": "No life-cycle charter found"},
    "CH002": {"group": "charter", "inv": "L1", "sev": "error", "source": "charter", "min_risk": "R0",
              "title": "Charter could not be parsed"},
    "CH003": {"group": "charter", "inv": "L1", "sev": "error", "source": "charter", "min_risk": "R0",
              "title": "Required charter section is missing"},
    "CH004": {"group": "charter", "inv": "L1", "sev": "error", "source": "charter", "min_risk": "R0",
              "title": "Required charter field is missing"},
    "CH005": {"group": "charter", "inv": "L1", "sev": "error", "source": "charter", "min_risk": "R0",
              "title": "Charter field fails the schema — type, enum, date or unfilled placeholder"},
    "CH006": {"group": "charter", "inv": "L1", "sev": "warn", "source": "charter", "min_risk": "R0",
              "title": "Charter review is overdue against its own review_period_days"},
    "CH007": {"group": "charter", "inv": "L2", "sev": "error", "source": "charter", "min_risk": "R0",
              "title": "Risk-class policy does not cover R0-R4"},
    "CH008": {"group": "charter", "inv": "L16", "sev": "error", "source": "charter", "min_risk": "R0",
              "title": "Support or end-of-life date is absent, malformed or already past"},
    "CH009": {"group": "charter", "inv": "L13", "sev": "error", "source": "charter", "min_risk": "R1",
              "title": "Compliance obligation declares no evidence artefact"},
    "CH010": {"group": "charter", "inv": "L1", "sev": "error", "source": "both", "min_risk": "R1",
              "title": "Charter claims signed commits but no branch protection exists as code"},
    "CH011": {"group": "charter", "inv": "L4", "sev": "error", "source": "both", "min_risk": "R0",
              "title": "Charter names a lockfile the repository does not contain"},
    "CH012": {"group": "charter", "inv": "L13", "sev": "error", "source": "both", "min_risk": "R1",
              "title": "Charter names a control artefact that does not exist in the repository"},

    # -- pipeline — references/build-pipeline.md §10 ------------------------- #
    "BP001": {"group": "pipeline", "inv": "L6", "sev": "warn", "source": "both", "min_risk": "R0",
              "title": "Branch age over the declared cap, or a long-lived branch not filed as a defect"},
    "BP002": {"group": "pipeline", "inv": "L1", "sev": "error", "source": "both", "min_risk": "R0",
              "title": "No trunk ruleset with linear history, no force-push and signed commits"},
    "BP003": {"group": "pipeline", "inv": "L2", "sev": "error", "source": "both", "min_risk": "R1",
              "title": "Bypass actor is a human, unreviewed, or holds an always-bypass"},
    "BP004": {"group": "pipeline", "inv": "L2", "sev": "error", "source": "charter", "min_risk": "R1",
              "title": "Approvals and checks are not scaled by risk class"},
    "BP005": {"group": "pipeline", "inv": "L1", "sev": "error", "source": "repo", "min_risk": "R0",
              "title": "CODEOWNERS is absent or owns every path only by a catch-all"},
    "BP006": {"group": "pipeline", "inv": "L6", "sev": "warn", "source": "charter", "min_risk": "R1",
              "title": "p90 PR-to-mergeable over 15 minutes, or not charted"},
    "BP007": {"group": "pipeline", "inv": "L3", "sev": "error", "source": "both", "min_risk": "R1",
              "title": "Artefact is built per environment instead of built once and promoted by digest"},
    "BP008": {"group": "pipeline", "inv": "L4", "sev": "error", "source": "both", "min_risk": "R0",
              "title": "Toolchain, base image or dependencies unpinned, or the build reaches the network"},
    "BP009": {"group": "pipeline", "inv": "L4", "sev": "warn", "source": "both", "min_risk": "R1",
              "title": "Reproducibility rung claimed without the rebuild-and-compare that earns it"},
    "BP010": {"group": "pipeline", "inv": "L5", "sev": "error", "source": "repo", "min_risk": "R0",
              "title": "A gate that must block is missing or non-blocking in CI"},
    "BP011": {"group": "pipeline", "inv": "L4", "sev": "error", "source": "repo", "min_risk": "R0",
              "title": "Cache key derives from a branch or a mutable tag rather than a lockfile hash"},
    "BP012": {"group": "pipeline", "inv": "L3", "sev": "error", "source": "both", "min_risk": "R1",
              "title": "Production can run an artefact the pipeline did not build"},

    # -- release — references/release-deploy.md §10 -------------------------- #
    "RD001": {"group": "release", "inv": "L3", "sev": "error", "source": "both", "min_risk": "R1",
              "title": "Deployment does not promote one pipeline-built artefact by digest"},
    "RD002": {"group": "release", "inv": "L5", "sev": "error", "source": "charter", "min_risk": "R1",
              "title": "SBOM, provenance or signature not declared present and verified for the digest"},
    "RD003": {"group": "release", "inv": "L16", "sev": "error", "source": "charter", "min_risk": "R1",
              "title": "Versioning does not reflect compatibility impact, or no deprecation window is declared"},
    "RD004": {"group": "release", "inv": "L9", "sev": "error", "source": "both", "min_risk": "R1",
              "title": "Release notes are not generated from the change record"},
    "RD005": {"group": "release", "inv": "L8", "sev": "error", "source": "charter", "min_risk": "R1",
              "title": "Deployment strategy declared without its metric, threshold and bake window"},
    "RD006": {"group": "release", "inv": "L1", "sev": "error", "source": "both", "min_risk": "R1",
              "title": "A feature flag has no owner, no expiry, or no safe default"},
    "RD007": {"group": "release", "inv": "L8", "sev": "error", "source": "charter", "min_risk": "R2",
              "title": "Migrations are not expand-only for a deploy, or the pattern is not expand/contract"},
    "RD008": {"group": "release", "inv": "L8", "sev": "error", "source": "charter", "min_risk": "R2",
              "title": "Backfills are not separate, resumable jobs"},
    "RD009": {"group": "release", "inv": "L8", "sev": "error", "source": "both", "min_risk": "R2",
              "title": "Irreversible steps are not declared with a verified backup and a timed restore"},
    "RD010": {"group": "release", "inv": "L8", "sev": "error", "source": "charter", "min_risk": "R1",
              "title": "Rollback plan is missing one of its five fields"},
    "RD011": {"group": "release", "inv": "L8", "sev": "error", "source": "charter", "min_risk": "R1",
              "title": "Rollback has not been executed outside production within the rehearsal period"},
    "RD012": {"group": "release", "inv": "L9", "sev": "error", "source": "both", "min_risk": "R1",
              "title": "Change record is not emitted by the pipeline with before/after digests and the actor"},
    "RD013": {"group": "release", "inv": "L12", "sev": "error", "source": "both", "min_risk": "R1",
              "title": "No SLO, alert, runbook and owner for what is being deployed"},
    "RD014": {"group": "release", "inv": "L16", "sev": "error", "source": "both", "min_risk": "R1",
              "title": "Support and end-of-life dates are not declared ahead of the first release"},

    # -- operate — references/operate-learn.md §11 --------------------------- #
    "OP001": {"group": "operate", "inv": "L12", "sev": "error", "source": "both", "min_risk": "R1",
              "title": "The seven ownership artefacts are not all present in a queryable catalogue"},
    "OP002": {"group": "operate", "inv": "L14", "sev": "error", "source": "charter", "min_risk": "R1",
              "title": "An SLI is not measured close to the user, not rolling, or its exclusions are unwritten"},
    "OP003": {"group": "operate", "inv": "L14", "sev": "warn", "source": "charter", "min_risk": "R1",
              "title": "SLO target is aspirational rather than derived from a measured baseline"},
    "OP004": {"group": "operate", "inv": "L14", "sev": "error", "source": "charter", "min_risk": "R1",
              "title": "No written error-budget policy saying what stops when the budget is gone"},
    "OP005": {"group": "operate", "inv": "L15", "sev": "warn", "source": "charter", "min_risk": "R2",
              "title": "The error-budget policy has never actually stopped feature work"},
    "OP006": {"group": "operate", "inv": "L12", "sev": "error", "source": "both", "min_risk": "R1",
              "title": "An alert has no runbook linked from its payload"},
    "OP007": {"group": "operate", "inv": "L12", "sev": "warn", "source": "charter", "min_risk": "R1",
              "title": "Alert actionability is not reviewed on a cadence with a repair threshold"},
    "OP008": {"group": "operate", "inv": "L9", "sev": "warn", "source": "charter", "min_risk": "R1",
              "title": "Deploy or flag-change markers are absent from the primary dashboards"},
    "OP009": {"group": "operate", "inv": "L11", "sev": "error", "source": "both", "min_risk": "R0",
              "title": "Logs carry no correlation id, no redaction, or a secret is written to a log"},
    "OP010": {"group": "operate", "inv": "L14", "sev": "warn", "source": "charter", "min_risk": "R2",
              "title": "Metric labels are not declared to be bounded sets"},
    "OP011": {"group": "operate", "inv": "L12", "sev": "error", "source": "charter", "min_risk": "R1",
              "title": "On-call rotation under six people, or missing a tier, compensation or handover"},
    "OP012": {"group": "operate", "inv": "L15", "sev": "error", "source": "charter", "min_risk": "R2",
              "title": "The three incident roles are not named and separate at Sev 1"},
    "OP013": {"group": "operate", "inv": "L15", "sev": "error", "source": "both", "min_risk": "R1",
              "title": "A post-incident review is missing one of the five fields"},
    "OP014": {"group": "operate", "inv": "L15", "sev": "warn", "source": "charter", "min_risk": "R2",
              "title": "Overdue incident actions are unmeasured, too many, or escalate to nobody"},
    "OP015": {"group": "operate", "inv": "L16", "sev": "error", "source": "both", "min_risk": "R1",
              "title": "Support and end-of-life dates are absent from the service record"},
    "OP016": {"group": "operate", "inv": "L16", "sev": "warn", "source": "both", "min_risk": "R2",
              "title": "No disposal record location for a retired service"},

    # -- metrics — references/metrics.md §11 --------------------------------- #
    "MX001": {"group": "metrics", "inv": "L14", "sev": "error", "source": "charter", "min_risk": "R1",
              "title": "A throughput metric is not paired with an instability metric"},
    "MX002": {"group": "metrics", "inv": "L14", "sev": "error", "source": "charter", "min_risk": "R1",
              "title": "Lead time does not run from first commit to serving production traffic"},
    "MX003": {"group": "metrics", "inv": "L13", "sev": "error", "source": "both", "min_risk": "R1",
              "title": "A metric has no query in version control that reproduces it from raw data"},
    "MX004": {"group": "metrics", "inv": "L14", "sev": "warn", "source": "charter", "min_risk": "R1",
              "title": "Durations are reported as means rather than percentiles with n"},
    "MX005": {"group": "metrics", "inv": "L14", "sev": "error", "source": "charter", "min_risk": "R1",
              "title": "No measure comes from a perception survey"},
    "MX006": {"group": "metrics", "inv": "L2", "sev": "warn", "source": "charter", "min_risk": "R2",
              "title": "Change failure rate is not cross-tabulated by risk class"},
    "MX007": {"group": "metrics", "inv": "L17", "sev": "error", "source": "charter", "min_risk": "R1",
              "title": "AI-authorship share, review time, failure and rework are not all tracked by class"},
    "MX008": {"group": "metrics", "inv": "L14", "sev": "error", "source": "charter", "min_risk": "R0",
              "title": "Individual-level productivity metrics are published"},
    "MX009": {"group": "metrics", "inv": "L14", "sev": "error", "source": "charter", "min_risk": "R1",
              "title": "A live metric does not name the decision it is allowed to drive"},

    # -- security — references/security.md §10 ------------------------------- #
    "SEC001": {"group": "security", "inv": "L1", "sev": "error", "source": "both", "min_risk": "R0",
               "title": "Data classification or risk class is not recorded at Intake"},
    "SEC002": {"group": "security", "inv": "L11", "sev": "error", "source": "repo", "min_risk": "R0",
               "title": "Secret scanning is not enforced on push and on full history"},
    "SEC003": {"group": "security", "inv": "L11", "sev": "error", "source": "repo", "min_risk": "R0",
               "title": "Secret material is present in the repository, an image or a manifest"},
    "SEC004": {"group": "security", "inv": "L12", "sev": "error", "source": "both", "min_risk": "R1",
               "title": "SCA does not run, or its findings have no owner and no SLA"},
    "SEC005": {"group": "security", "inv": "L14", "sev": "error", "source": "charter", "min_risk": "R2",
               "title": "ASVS level is undeclared or inconsistent with the data classification"},
    "SEC006": {"group": "security", "inv": "L14", "sev": "error", "source": "both", "min_risk": "R2",
               "title": "Threat model is absent, stale against its re-run triggers, or its risks are unowned"},
    "SEC007": {"group": "security", "inv": "L14", "sev": "error", "source": "both", "min_risk": "R2",
               "title": "No object-level authorisation test for protected resources"},
    "SEC008": {"group": "security", "inv": "L14", "sev": "error", "source": "repo", "min_risk": "R2",
               "title": "IaC or image scanning is absent or does not gate on a critical rule set"},
    "SEC009": {"group": "security", "inv": "L12", "sev": "error", "source": "both", "min_risk": "R2",
               "title": "Security alerts for the minimum signal set have no runbooks"},
    "SEC010": {"group": "security", "inv": "L13", "sev": "error", "source": "both", "min_risk": "R2",
               "title": "No ASVS verification record dated this release cycle"},
    "SEC011": {"group": "security", "inv": "L14", "sev": "error", "source": "charter", "min_risk": "R3",
               "title": "Penetration test is outside the cadence for this risk class"},
    "SEC012": {"group": "security", "inv": "L12", "sev": "error", "source": "repo", "min_risk": "R2",
               "title": "security.txt is absent, expired, or carries no Contact"},
    "SEC013": {"group": "security", "inv": "L14", "sev": "error", "source": "both", "min_risk": "R3",
               "title": "No continuous fuzzing against the external-input parsers"},
    "SEC014": {"group": "security", "inv": "L13", "sev": "error", "source": "charter", "min_risk": "R4",
               "title": "Threat model has no recorded independent review"},

    # -- supply — references/supply-chain.md §8 ------------------------------ #
    "SC001": {"group": "supply", "inv": "L5", "sev": "error", "source": "repo", "min_risk": "R1",
              "title": "No SBOM is produced in CI"},
    "SC002": {"group": "supply", "inv": "L4", "sev": "error", "source": "repo", "min_risk": "R1",
              "title": "No provenance attestation step in CI"},
    "SC003": {"group": "supply", "inv": "L5", "sev": "error", "source": "repo", "min_risk": "R1",
              "title": "The artefact is never signed"},
    "SC004": {"group": "supply", "inv": "L3", "sev": "error", "source": "both", "min_risk": "R2",
              "title": "Provenance is not verified in the deployment path"},
    "SC005": {"group": "supply", "inv": "L4", "sev": "error", "source": "repo", "min_risk": "R0",
              "title": "No committed lockfile, or the install is not frozen"},
    "SC006": {"group": "supply", "inv": "L4", "sev": "error", "source": "repo", "min_risk": "R1",
              "title": "Unpinned base image, or an action on a floating ref"},
    "SC007": {"group": "supply", "inv": "L4", "sev": "warn", "source": "both", "min_risk": "R1",
              "title": "No dependency-update automation"},
    "SC008": {"group": "supply", "inv": "L5", "sev": "error", "source": "both", "min_risk": "R0",
              "title": "No licence allowlist enforced in CI"},
    "SC009": {"group": "supply", "inv": "L5", "sev": "warn", "source": "both", "min_risk": "R2",
              "title": "No VEX handling for triage decisions"},
    "SC010": {"group": "supply", "inv": "L4", "sev": "error", "source": "both", "min_risk": "R3",
              "title": "SLSA build level claimed above what the pipeline evidences"},

    # -- compliance — references/compliance.md ------------------------------- #
    "CM001": {"group": "compliance", "inv": "L13", "sev": "error", "source": "charter", "min_risk": "R1",
              "title": "Obligation's evidence is produced by a person rather than a mechanism"},
    "CM002": {"group": "compliance", "inv": "L12", "sev": "error", "source": "both", "min_risk": "R2",
              "title": "CRA reporting is in scope with no incident-reporting runbook"},
    "CM003": {"group": "compliance", "inv": "L16", "sev": "error", "source": "both", "min_risk": "R1",
              "title": "No data-retention or disposal statement"},
    "CM004": {"group": "compliance", "inv": "L13", "sev": "error", "source": "charter", "min_risk": "R1",
              "title": "Evidence artefact declared with no retention period"},
    "CM005": {"group": "compliance", "inv": "L11", "sev": "error", "source": "repo", "min_risk": "R0",
              "title": "No coordinated-disclosure contact anywhere in the repository"},
    "CM006": {"group": "compliance", "inv": "L13", "sev": "warn", "source": "both", "min_risk": "R2",
              "title": "Compliance matrix is absent, malformed, or its rows are unverified"},

    # -- agent — references/ai-in-sdlc.md ------------------------------------ #
    "AG001": {"group": "agent", "inv": "L17", "sev": "error", "source": "both", "min_risk": "R0",
              "title": "No attribution mechanism for AI-authored change"},
    "AG002": {"group": "agent", "inv": "L17", "sev": "error", "source": "charter", "min_risk": "R1",
              "title": "Agent autonomy declared above what the risk class permits"},
    "AG003": {"group": "agent", "inv": "L17", "sev": "error", "source": "both", "min_risk": "R1",
              "title": "Branch protection is bypassable by automation"},
    "AG004": {"group": "agent", "inv": "L17", "sev": "error", "source": "charter", "min_risk": "R2",
              "title": "No human-approval requirement above the declared autonomy class"},
    "AG005": {"group": "agent", "inv": "L17", "sev": "warn", "source": "both", "min_risk": "R1",
              "title": "Agents share an identity, or no protected-path guard exists"},

    # -- harness ------------------------------------------------------------- #
    "HR001": {"group": "harness", "inv": "L1", "sev": "info", "source": "repo", "min_risk": "R0",
              "title": "A file could not be read or decoded"},
}

GROUPS: Tuple[str, ...] = (
    "charter", "pipeline", "release", "operate", "metrics",
    "security", "supply", "compliance", "agent", "harness",
)

SOURCE_NOTE: Dict[str, str] = {
    "repo": "Checked as a FACT: read from the repository.",
    "charter": "Checked as a CLAIM: read from the charter, not verified against the repository.",
    # A `both` check reads each side; which side a given finding came from is inferred
    # from the file it points at, so the hint never overstates what was verified.
    "both": "Checked as a FACT: read from the repository.",
    "both-charter": "Checked as a CLAIM: read from the charter; the repository was read too, "
                    "and did not contradict it.",
}


# --------------------------------------------------------------------------- #
# Findings
# --------------------------------------------------------------------------- #


@dataclass(frozen=True)
class Finding:
    check: str
    severity: str
    group: str
    invariant: str
    source: str
    min_risk: str
    file: str
    line: int
    message: str
    hint: str = ""

    def as_dict(self) -> Dict[str, object]:
        return {
            "check": self.check,
            "severity": self.severity,
            "group": self.group,
            "invariant": self.invariant,
            "source": self.source,
            "min_risk": self.min_risk,
            "file": self.file,
            "line": self.line,
            "message": self.message,
            "hint": self.hint,
        }

    def sort_key(self) -> Tuple[str, int, str]:
        return (self.file, self.line, self.check)


class Report:
    """Collects findings, drops checks above the audited risk class, caps repeats."""

    def __init__(self, risk: str = "R2") -> None:
        self.findings: List[Finding] = []
        self.risk = risk
        # Set once the charter is loaded. While it is False, charter-sourced
        # checks are skipped entirely rather than each reporting "the charter is
        # silent" — CH001 already says that once, clearly.
        self.has_charter = False
        self.charter_rel = ""
        self._counts: Dict[str, int] = {}

    def active(self, check: str) -> bool:
        meta = CHECKS[check]
        if meta["source"] == "charter" and not self.has_charter and check != "CH002":
            return False
        return RISK_ORDER[meta["min_risk"]] <= RISK_ORDER[self.risk]

    def add(self, check: str, file: str, line: int, message: str,
            hint: str = "", sev: Optional[str] = None, note: Optional[str] = None) -> None:
        meta = CHECKS[check]
        if not self.active(check):
            return
        seen = self._counts.get(check, 0)
        self._counts[check] = seen + 1
        if seen > MAX_FINDINGS_PER_CHECK:
            return
        if seen == MAX_FINDINGS_PER_CHECK:
            message = (f"{MAX_FINDINGS_PER_CHECK}+ occurrences of {check}; "
                       f"further findings suppressed")
            hint = "Fix the pattern, not the instances, then re-run."
            sev = None
        if note is not None:
            tail = note
        elif meta["source"] == "both" and file == self.charter_rel:
            tail = SOURCE_NOTE["both-charter"]
        else:
            tail = SOURCE_NOTE[meta["source"]]
        full_hint = f"{hint} {tail}".strip() if hint else tail
        self.findings.append(Finding(
            check=check, severity=sev or meta["sev"], group=meta["group"],
            invariant=meta["inv"], source=meta["source"], min_risk=meta["min_risk"],
            file=file, line=line, message=message, hint=full_hint,
        ))


# --------------------------------------------------------------------------- #
# Small helpers
# --------------------------------------------------------------------------- #


def snip(text: object, limit: int = 80) -> str:
    """Collapse whitespace and truncate, so a message stays on one line."""
    flat = re.sub(r"\s+", " ", str(text)).strip()
    if len(flat) <= limit:
        return flat
    return flat[: limit - 1].rstrip() + "…"


DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
PLACEHOLDER_RE = re.compile(r"<[^<>]{2,40}>|\bTBD\b|\bTODO\b|\bFIXME\b|\?\?\?", re.I)

EMPTY_VALUES: Set[str] = {"", "-", "n/a", "na", "none", "tbd", "todo", "?", "unknown", "null"}


def is_blank(value: object) -> bool:
    if value is None:
        return True
    if isinstance(value, (list, dict)):
        return len(value) == 0
    return str(value).strip().lower() in EMPTY_VALUES


def as_date(value: object) -> Optional[_dt.date]:
    text = str(value).strip().strip("'\"")
    if not DATE_RE.match(text):
        return None
    try:
        return _dt.date.fromisoformat(text)
    except ValueError:
        return None


def days_between(later: _dt.date, earlier: _dt.date) -> int:
    return (later - earlier).days


def looks_like_path(value: object) -> bool:
    """True when a charter value is a repository path rather than prose.

    Deliberately conservative: a value with a space, or with no separator and no
    extension, is treated as prose, so a sentence is never reported as a missing
    file. The cost is missing a badly written path; the alternative is a stream of
    false findings, which is worse.
    """
    text = str(value).strip()
    if not text or " " in text:
        return False
    return bool(re.match(r"^[A-Za-z0-9._][A-Za-z0-9._/-]*$", text)) and ("/" in text or "." in text)


# --------------------------------------------------------------------------- #
# A YAML subset parser — stdlib only
# --------------------------------------------------------------------------- #
#
# The charter is ours to keep simple enough to parse. This handles nested maps,
# block and flow sequences, scalars, comments and quoted strings. Anything else
# — anchors, aliases, block scalars, flow mappings, multiple documents, tabs —
# is REJECTED with a line number rather than mis-parsed, because a parser that
# quietly guesses is worse than one that refuses.


class YamlError(Exception):
    def __init__(self, line: int, message: str) -> None:
        super().__init__(message)
        self.line = line
        self.message = message


@dataclass
class _Line:
    no: int
    indent: int
    content: str


def _strip_comment(raw: str) -> str:
    out: List[str] = []
    quote: Optional[str] = None
    i = 0
    while i < len(raw):
        ch = raw[i]
        if quote:
            out.append(ch)
            if ch == "\\" and quote == '"' and i + 1 < len(raw):
                out.append(raw[i + 1])
                i += 2
                continue
            if ch == quote:
                quote = None
        elif ch in "\"'":
            quote = ch
            out.append(ch)
        elif ch == "#" and (not out or out[-1] in " \t"):
            break
        else:
            out.append(ch)
        i += 1
    return "".join(out).rstrip()


def _bracket_balance(text: str) -> int:
    depth = 0
    quote: Optional[str] = None
    i = 0
    while i < len(text):
        ch = text[i]
        if quote:
            if ch == "\\" and quote == '"':
                i += 2
                continue
            if ch == quote:
                quote = None
        elif ch in "\"'":
            quote = ch
        elif ch == "[":
            depth += 1
        elif ch == "]":
            depth -= 1
        i += 1
    return depth


def _tokenise(text: str) -> List[_Line]:
    raw_lines = text.splitlines()
    lines: List[_Line] = []
    for idx, raw in enumerate(raw_lines, start=1):
        if raw.strip() in ("---", "..."):
            if idx == 1 or raw.strip() == "---" and not lines:
                continue
            raise YamlError(idx, "multi-document YAML is not supported by this parser")
        stripped = _strip_comment(raw)
        if not stripped.strip():
            continue
        leading = stripped[: len(stripped) - len(stripped.lstrip(" \t"))]
        if "\t" in leading:
            raise YamlError(idx, "tab used for indentation")
        lines.append(_Line(idx, len(leading), stripped.strip()))

    # Join flow sequences that span several physical lines.
    merged: List[_Line] = []
    i = 0
    while i < len(lines):
        line = lines[i]
        depth = _bracket_balance(line.content)
        if depth > 0:
            parts = [line.content]
            j = i + 1
            while j < len(lines) and depth > 0:
                parts.append(lines[j].content)
                depth += _bracket_balance(lines[j].content)
                j += 1
            if depth != 0:
                raise YamlError(line.no, "unterminated flow sequence '['")
            merged.append(_Line(line.no, line.indent, " ".join(parts)))
            i = j
        else:
            if depth < 0:
                raise YamlError(line.no, "unbalanced ']' in flow sequence")
            merged.append(line)
            i += 1
    return merged


def _split_flow(inner: str) -> List[str]:
    parts: List[str] = []
    buf: List[str] = []
    quote: Optional[str] = None
    i = 0
    while i < len(inner):
        ch = inner[i]
        if quote:
            buf.append(ch)
            if ch == "\\" and quote == '"' and i + 1 < len(inner):
                buf.append(inner[i + 1])
                i += 2
                continue
            if ch == quote:
                quote = None
        elif ch in "\"'":
            quote = ch
            buf.append(ch)
        elif ch == ",":
            parts.append("".join(buf).strip())
            buf = []
        elif ch in "[{":
            raise YamlError(0, "nested flow collections are not supported by this parser")
        else:
            buf.append(ch)
        i += 1
    tail = "".join(buf).strip()
    if tail:
        parts.append(tail)
    return [p for p in parts if p != ""]


def _scalar(raw: str, line_no: int) -> Any:
    text = raw.strip()
    if not text:
        return None
    if text[0] == "&" or text[0] == "*":
        raise YamlError(line_no, "anchors and aliases are not supported by this parser")
    if text in ("|", ">", "|-", ">-", "|+", ">+"):
        raise YamlError(line_no, "block scalars are not supported by this parser")
    if text[0] == "{":
        raise YamlError(line_no, "flow mappings are not supported by this parser")
    if text[0] == "[":
        if not text.endswith("]"):
            raise YamlError(line_no, "unterminated flow sequence '['")
        try:
            return [_scalar(p, line_no) for p in _split_flow(text[1:-1])]
        except YamlError as exc:
            raise YamlError(line_no, exc.message) from None
    if len(text) >= 2 and text[0] == text[-1] and text[0] in "\"'":
        body = text[1:-1]
        if text[0] == '"':
            return body.replace('\\"', '"').replace("\\\\", "\\").replace("\\n", "\n")
        return body.replace("''", "'")
    low = text.lower()
    if low in ("true", "yes", "on"):
        return True
    if low in ("false", "no", "off"):
        return False
    if low in ("null", "~"):
        return None
    if re.match(r"^-?\d+$", text):
        return int(text)
    if re.match(r"^-?\d+\.\d+$", text):
        return float(text)
    return text


_KEY_RE = re.compile(r"^(?:(\"(?:[^\"\\]|\\.)*\"|'(?:[^']|'')*')|([^:#]+?))\s*:(?:\s+(.*))?$")


@dataclass
class Charter:
    """A parsed charter, with a line number for every dotted path."""
    data: Dict[str, Any]
    lines: Dict[str, int]
    path: Path

    def get(self, dotted: str, default: Any = None) -> Any:
        node: Any = self.data
        for part in dotted.split("."):
            if isinstance(node, dict) and part in node:
                node = node[part]
            else:
                return default
        return node

    def has(self, dotted: str) -> bool:
        sentinel = object()
        return self.get(dotted, sentinel) is not sentinel

    def line(self, dotted: str) -> int:
        while dotted:
            if dotted in self.lines:
                return self.lines[dotted]
            dotted = dotted.rsplit(".", 1)[0] if "." in dotted else ""
        return 1

    @property
    def rel(self) -> str:
        return self.path.name


class _Parser:
    def __init__(self, lines: Sequence[_Line]) -> None:
        self.lines = lines
        self.i = 0
        self.paths: Dict[str, int] = {}

    def peek(self) -> Optional[_Line]:
        return self.lines[self.i] if self.i < len(self.lines) else None

    def parse(self) -> Tuple[Dict[str, Any], Dict[str, int]]:
        first = self.peek()
        if first is None:
            return {}, {}
        value = self.block(first.indent, "")
        if self.i < len(self.lines):
            raise YamlError(self.lines[self.i].no, "unexpected indentation")
        if not isinstance(value, dict):
            raise YamlError(first.no, "charter must be a mapping at the top level")
        return value, self.paths

    def block(self, indent: int, prefix: str) -> Any:
        line = self.peek()
        if line is None or line.indent != indent:
            return None
        if line.content == "-" or line.content.startswith("- "):
            return self.sequence(indent, prefix)
        return self.mapping(indent, prefix)

    def mapping(self, indent: int, prefix: str) -> Dict[str, Any]:
        out: Dict[str, Any] = {}
        while True:
            line = self.peek()
            if line is None or line.indent != indent:
                break
            if line.content.startswith("- ") or line.content == "-":
                break
            match = _KEY_RE.match(line.content)
            if not match:
                raise YamlError(line.no, f"cannot parse {snip(line.content, 50)!r} as a key")
            key = match.group(1) or match.group(2) or ""
            key = key.strip().strip("\"'")
            rest = (match.group(3) or "").strip()
            dotted = f"{prefix}.{key}" if prefix else key
            self.paths[dotted] = line.no
            self.i += 1
            if rest:
                out[key] = _scalar(rest, line.no)
            else:
                nxt = self.peek()
                if nxt is not None and nxt.indent > indent:
                    out[key] = self.block(nxt.indent, dotted)
                elif nxt is not None and nxt.indent == indent and nxt.content.startswith("-"):
                    out[key] = self.sequence(indent, dotted)
                else:
                    out[key] = None
        return out

    def sequence(self, indent: int, prefix: str) -> List[Any]:
        out: List[Any] = []
        while True:
            line = self.peek()
            if line is None or line.indent != indent:
                break
            if not (line.content == "-" or line.content.startswith("- ")):
                break
            rest = line.content[1:].strip()
            dotted = f"{prefix}[{len(out)}]"
            self.paths[dotted] = line.no
            if not rest:
                self.i += 1
                nxt = self.peek()
                if nxt is not None and nxt.indent > indent:
                    out.append(self.block(nxt.indent, dotted))
                else:
                    out.append(None)
                continue
            if _KEY_RE.match(rest) and not rest.startswith(("[", '"', "'")):
                offset = indent + (len(line.content) - len(line.content[1:].lstrip()))
                virtual = [_Line(line.no, offset, rest)]
                j = self.i + 1
                while j < len(self.lines) and self.lines[j].indent >= offset:
                    if self.lines[j].indent == offset and self.lines[j].content.startswith("-"):
                        break
                    virtual.append(self.lines[j])
                    j += 1
                sub = _Parser(virtual)
                item = sub.mapping(offset, dotted)
                if sub.i != len(virtual):
                    raise YamlError(virtual[sub.i].no, "unexpected indentation inside a list item")
                self.paths.update(sub.paths)
                out.append(item)
                self.i = j
                continue
            out.append(_scalar(rest, line.no))
            self.i += 1
        return out


def parse_yaml(text: str) -> Tuple[Dict[str, Any], Dict[str, int]]:
    """Parse the supported YAML subset. Raises YamlError with a line number."""
    return _Parser(_tokenise(text)).parse()


# --------------------------------------------------------------------------- #
# The charter's schema, as much of it as this harness needs
# --------------------------------------------------------------------------- #
#
# Mirrors assets/sdlc.charter.schema.json. tests/test_audit_sdlc.py asserts the
# two agree, so the schema cannot drift away from what is actually enforced.

CHARTER_SECTIONS: Tuple[str, ...] = (
    "schema_version", "charter", "product", "lifecycle", "risk_policy",
    "environments", "branching", "pipeline", "release", "supply_chain",
    "security", "compliance", "reliability", "metrics", "ai", "support",
)

CHARTER_REQUIRED_FIELDS: Dict[str, Tuple[str, ...]] = {
    "charter": ("owner", "last_reviewed", "review_period_days"),
    "product": ("name", "owner_team", "owner_person", "default_risk_class"),
    "lifecycle": ("model", "rationale"),
    "risk_policy": ("R0", "R1", "R2", "R3", "R4"),
    "environments": ("parity_statement", "list"),
    "branching": ("model", "trunk", "max_branch_age_days", "trunk_always_releasable",
                  "signed_commits_required", "bypass_actors_last_reviewed"),
    "pipeline": ("definition", "p90_pr_to_mergeable_minutes", "blocking_gates",
                 "build_once_promote_by_digest", "deploy_requires_pipeline_artefact"),
    "release": ("deploy_is_not_release", "versioning", "strategy", "rollback", "change_record"),
    "supply_chain": ("slsa_build_level", "sbom_format", "signing", "provenance_verified_at",
                     "lockfile", "licence_policy", "reproducibility_rung"),
    "security": ("data_classification", "asvs_level", "asvs_rationale", "threat_model",
                 "scanners", "secret_scanning", "pen_test_cadence_months"),
    "compliance": ("frameworks_in_scope", "obligations", "data_retention_statement"),
    "reliability": ("slos", "error_budget_policy", "alerting", "oncall", "incidents"),
    "metrics": ("queries_dir", "durations_as", "individual_productivity_metrics_published",
                "lead_time_starts_at", "lead_time_ends_at", "tracked"),
    "ai": ("agents_in_use", "attribution_mechanism", "max_autonomy_class",
           "human_approval_required_above"),
    "support": ("first_release", "supported_until", "eol"),
}

# dotted path -> allowed values
CHARTER_ENUMS: Dict[str, Tuple[str, ...]] = {
    "product.default_risk_class": RISK_CLASSES,
    "lifecycle.model": ("continuous-flow", "iterative", "release-train", "v-model"),
    "branching.model": ("trunk-based", "release-branch", "gitflow"),
    "release.versioning": ("semver", "calver", "digest-only"),
    "release.strategy": ("recreate", "rolling", "blue-green", "canary", "shadow", "progressive"),
    "release.promote_by": ("digest", "tag", "rebuild"),
    "release.release_notes_generated_from": ("change-record", "commit-history", "hand-written"),
    "release.migrations.pattern": ("expand-contract", "in-place", "none"),
    "supply_chain.slsa_build_level": ("Build L0", "Build L1", "Build L2", "Build L3"),
    "supply_chain.slsa_source_level": ("Source L1", "Source L2", "Source L3", "Source L4"),
    "supply_chain.sbom_format": ("cyclonedx-1.7", "cyclonedx-1.6", "spdx-3.0.1", "spdx-2.3", "none"),
    "supply_chain.sbom_generated_at": ("build", "post-build", "none"),
    "supply_chain.signing": ("sigstore-keyless", "cosign-key", "gpg", "none"),
    "supply_chain.provenance_verified_at": ("admission", "ci-only", "none"),
    "supply_chain.dependency_update_automation": ("dependabot", "renovate", "custom", "none"),
    "supply_chain.vex_format": ("openvex", "cyclonedx-vex", "csaf", "none"),
    "security.asvs_level": ("ASVS L1", "ASVS L2", "ASVS L3"),
    "ai.attribution_mechanism": ("commit-trailer", "pr-label", "platform-metadata", "none"),
    "ai.max_autonomy_class": RISK_CLASSES,
    "ai.human_approval_required_above": RISK_CLASSES,
    "risk_policy.self_classification_allowed_up_to": RISK_CLASSES,
}

# dotted path -> "int" | "number" | "bool" | "date" | "list" | "str"
CHARTER_TYPES: Dict[str, str] = {
    "schema_version": "int",
    "charter.last_reviewed": "date",
    "charter.review_period_days": "int",
    "product.traceable_origin_required": "bool",
    "environments.production_data_in_lower_environments": "bool",
    "environments.list": "list",
    "branching.max_branch_age_days": "int",
    "branching.branch_age_defect_threshold_days": "int",
    "branching.trunk_always_releasable": "bool",
    "branching.signed_commits_required": "bool",
    "branching.merge_queue": "bool",
    "branching.bypass_actors_last_reviewed": "date",
    "branching.long_lived_branches_open": "int",
    "pipeline.p90_pr_to_mergeable_minutes": "number",
    "pipeline.blocking_gates": "list",
    "pipeline.build_once_promote_by_digest": "bool",
    "pipeline.network_in_build_step": "bool",
    "pipeline.deploy_requires_pipeline_artefact": "bool",
    "release.deploy_is_not_release": "bool",
    "release.deprecation_window_days": "int",
    "release.canary.bake_window_minutes": "int",
    "release.flags.default_safe_when_provider_down": "bool",
    "release.migrations.expand_only_per_deploy": "bool",
    "release.migrations.backfills_are_jobs": "bool",
    "release.rollback.time_to_safe_minutes": "number",
    "release.rollback.forward_fix_only": "bool",
    "release.rollback.last_rehearsed": "date",
    "release.rollback.rehearsal_period_days": "int",
    "release.change_record.fields": "list",
    "supply_chain.reproducibility_rung": "int",
    "supply_chain.immutable_tags": "bool",
    "security.data_classification": "list",
    "security.scanners": "list",
    "security.pen_test_cadence_months": "int",
    "security.pen_test_last": "date",
    "security.asvs_verified_on": "date",
    "security.threat_model_last_reviewed": "date",
    "security.threat_model_independently_reviewed": "bool",
    "compliance.frameworks_in_scope": "list",
    "compliance.obligations": "list",
    "reliability.slos": "list",
    "reliability.alerting.symptom_based": "bool",
    "reliability.alerting.runbook_in_alert_payload": "bool",
    "reliability.alerting.deploy_markers_on_dashboards": "bool",
    "reliability.alerting.flag_change_markers_on_dashboards": "bool",
    "reliability.alerting.actionability_floor_percent": "int",
    "reliability.observability.correlation_ids": "bool",
    "reliability.observability.no_personal_data_in_logs": "bool",
    "reliability.observability.metric_labels_bounded": "bool",
    "reliability.oncall.rotation_size": "int",
    "reliability.incidents.ic_does_not_debug": "bool",
    "reliability.incidents.roles_separate_at_sev1": "list",
    "reliability.incidents.postmortem_required_fields": "list",
    "reliability.incidents.action_overdue_percent": "int",
    "metrics.individual_productivity_metrics_published": "bool",
    "metrics.change_failure_by_risk_class": "bool",
    "metrics.ai_authorship_tracked": "list",
    "metrics.tracked": "list",
    "ai.agents_in_use": "bool",
    "ai.attribution_mandatory": "bool",
    "ai.distinct_identity_per_agent": "bool",
    "ai.agent_cannot_bypass_branch_protection": "bool",
    "ai.protected_paths": "list",
    "ai.adoption_rung": "int",
    "support.first_release": "date",
    "support.supported_until": "date",
    "support.eol": "date",
}

# Nested blocks whose own required keys are enforced by the owning group's check,
# not by CH004, so that a missing rollback trigger reads as an L8 finding.
NESTED_REQUIRED: Dict[str, Tuple[str, ...]] = {
    "release.rollback": ("trigger", "decider", "command", "time_to_safe_minutes",
                         "cannot_be_undone", "last_rehearsed"),
    "release.canary": ("metric", "threshold", "bake_window_minutes"),
    "release.change_record": ("emitted_by", "store", "fields", "retention"),
    "reliability.oncall": ("rotation_size", "second_tier", "compensation", "written_handover"),
    "reliability.alerting": ("symptom_based", "runbook_in_alert_payload", "review_cadence"),
    "reliability.incidents": ("roles_separate_at_sev1", "ic_does_not_debug",
                              "postmortem_required_fields"),
    "reliability.error_budget_policy": ("exhausted",),
}

OBLIGATION_FIELDS: Tuple[str, ...] = (
    "id", "framework", "obligation", "control", "evidence_artefact",
    "produced_by", "retention", "owner", "last_verified",
)

MATRIX_COLUMNS: Tuple[str, ...] = (
    "obligation_id", "framework", "obligation", "control", "evidence_artefact",
    "produced_by", "retention", "owner", "last_verified",
)
# references/compliance.md §8 uses `evidence_query` where the CSV template uses
# `evidence_artefact`; both spellings are accepted so a team that followed the
# reference is not told its matrix is malformed.
MATRIX_ALIASES: Dict[str, str] = {"evidence_query": "evidence_artefact", "source": "framework"}


# --------------------------------------------------------------------------- #
# Repository facts
# --------------------------------------------------------------------------- #

TEXT_SUFFIXES: Set[str] = {
    ".md", ".txt", ".yml", ".yaml", ".json", ".toml", ".ini", ".cfg", ".csv",
    ".py", ".js", ".ts", ".tsx", ".jsx", ".go", ".rs", ".java", ".rb", ".sh",
    ".sql", ".tf", ".hcl", ".env", ".conf", ".properties", ".lock", ".xml", ".gradle",
}
TEXT_NAMES: Set[str] = {
    "Dockerfile", "Containerfile", "Makefile", "CODEOWNERS", "SECURITY.md",
    "security.txt", "Gemfile.lock", "go.sum", ".gitleaks.toml",
}
MAX_TEXT_BYTES = 512_000


@dataclass
class Doc:
    rel: str
    text: str
    lines: List[str]

    def find(self, pattern: re.Pattern) -> Optional[Tuple[int, str]]:
        for no, line in enumerate(self.lines, start=1):
            if pattern.search(line):
                return no, line.strip()
        return None


@dataclass
class GitFacts:
    available: bool = False
    branches: List[Tuple[str, int]] = field(default_factory=list)   # (name, age in days)
    trunk: str = ""
    signed: int = 0
    unsigned: int = 0
    sampled_messages: str = ""
    reason: str = "no git repository at this path"


def _git(root: Path, *args: str) -> Optional[str]:
    try:
        proc = subprocess.run(
            ["git", "-C", str(root), *args],
            capture_output=True, text=True, timeout=15, check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if proc.returncode != 0:
        return None
    return proc.stdout


def collect_git(root: Path, today: _dt.date) -> GitFacts:
    if _git(root, "rev-parse", "--is-inside-work-tree") is None:
        return GitFacts(available=False, reason="git is unavailable, or this path is not a work tree")
    facts = GitFacts(available=True, reason="")
    head = _git(root, "symbolic-ref", "--quiet", "--short", "HEAD") or ""
    facts.trunk = head.strip() or "main"
    refs = _git(root, "for-each-ref", "--format=%(refname:short)\t%(committerdate:unix)", "refs/heads")
    if refs:
        now = _dt.datetime.combine(today, _dt.time(12, 0), tzinfo=_dt.timezone.utc).timestamp()
        for row in refs.splitlines():
            if "\t" not in row:
                continue
            name, stamp = row.split("\t", 1)
            try:
                age = int((now - int(stamp)) // 86400)
            except ValueError:
                continue
            facts.branches.append((name.strip(), max(age, 0)))
    log = _git(root, "log", "-25", "--pretty=%G?")
    if log:
        for mark in log.split():
            if mark in ("G", "U", "X", "Y", "R"):
                facts.signed += 1
            else:
                facts.unsigned += 1
    body = _git(root, "log", "-25", "--pretty=%B")
    facts.sampled_messages = body or ""
    return facts


class Repo:
    """Everything the harness read from the repository, gathered once."""

    def __init__(self, root: Path, today: _dt.date, rep: Report) -> None:
        self.root = root
        self.today = today
        self._rep = rep
        self.paths: Set[str] = set()
        self.dirs: Set[str] = set()
        self.files_seen = 0
        self._cache: Dict[str, Optional[Doc]] = {}
        self._walk()
        self.git = collect_git(root, today)

        self.workflows: List[Doc] = [d for d in self._docs_under(".github/workflows") if d]
        gitlab = self.doc(".gitlab-ci.yml") or self.doc(".gitlab-ci.yaml")
        self.ci: List[Doc] = list(self.workflows) + ([gitlab] if gitlab else [])
        self.codeowners: Optional[Doc] = self.first_doc(
            "CODEOWNERS", ".github/CODEOWNERS", "docs/CODEOWNERS", ".gitlab/CODEOWNERS")
        self.security_md: Optional[Doc] = self.first_doc("SECURITY.md", ".github/SECURITY.md", "docs/SECURITY.md")
        self.security_txt: Optional[Doc] = self.first_doc(
            ".well-known/security.txt", "security.txt", "public/.well-known/security.txt",
            "static/.well-known/security.txt")
        self.rulesets: List[Doc] = [
            d for d in (self._docs_under(".github/rulesets") + self._docs_under(".github/policies"))
            if d
        ]
        for name in (".github/settings.yml", ".github/branch-protection.json",
                     ".github/ruleset.json", "branch-protection.json"):
            doc = self.doc(name)
            if doc:
                self.rulesets.append(doc)
        self.dockerfiles: List[Doc] = [
            self.doc(p) for p in sorted(self.paths)
            if Path(p).name in ("Dockerfile", "Containerfile") or p.endswith(".Dockerfile")
        ]
        self.dockerfiles = [d for d in self.dockerfiles if d]

    # -- walking ---------------------------------------------------------- #

    def _walk(self) -> None:
        for base, dirnames, filenames in os.walk(self.root):
            dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS)
            rel_base = os.path.relpath(base, self.root)
            if rel_base != ".":
                self.dirs.add(Path(rel_base).as_posix())
            for name in sorted(filenames):
                rel = Path(os.path.join(rel_base, name)).as_posix()
                rel = rel[2:] if rel.startswith("./") else rel
                self.paths.add(rel)
                self.files_seen += 1
            if self.files_seen > 20000:
                break

    def _docs_under(self, directory: str) -> List[Optional[Doc]]:
        prefix = directory.rstrip("/") + "/"
        return [self.doc(p) for p in sorted(self.paths)
                if p.startswith(prefix) and "/" not in p[len(prefix):]]

    # -- reading ---------------------------------------------------------- #

    def doc(self, rel: str) -> Optional[Doc]:
        if rel in self._cache:
            return self._cache[rel]
        self._cache[rel] = None
        if rel not in self.paths:
            return None
        target = self.root / rel
        suffix = target.suffix.lower()
        if suffix not in TEXT_SUFFIXES and target.name not in TEXT_NAMES and suffix != "":
            return None
        try:
            if target.stat().st_size > MAX_TEXT_BYTES:
                return None
            text = target.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError) as exc:
            self._rep.add("HR001", rel, 0,
                          f"could not read {rel!r}: {type(exc).__name__}",
                          "The harness skipped it. Fix the encoding or exclude the path.")
            return None
        doc = Doc(rel=rel, text=text, lines=text.splitlines())
        self._cache[rel] = doc
        return doc

    def first_doc(self, *rels: str) -> Optional[Doc]:
        for rel in rels:
            doc = self.doc(rel)
            if doc:
                return doc
        return None

    # -- existence -------------------------------------------------------- #

    def has_file(self, rel: str) -> bool:
        return rel.strip("/") in self.paths

    def has_dir(self, rel: str) -> bool:
        clean = rel.strip("/")
        return clean in self.dirs or any(p.startswith(clean + "/") for p in self.paths)

    def exists(self, rel: object) -> bool:
        clean = str(rel).strip().strip("/")
        if not clean:
            return False
        return self.has_file(clean) or self.has_dir(clean)

    def glob(self, pattern: str) -> List[str]:
        rx = re.compile(pattern)
        return sorted(p for p in self.paths if rx.search(p))

    def files_in(self, directory: object) -> List[str]:
        clean = str(directory).strip().strip("/")
        if not clean:
            return []
        return sorted(p for p in self.paths if p.startswith(clean + "/"))

    # -- CI searching ------------------------------------------------------ #

    def ci_find(self, pattern: str) -> Optional[Tuple[str, int, str]]:
        rx = re.compile(pattern, re.I)
        for doc in self.ci:
            hit = doc.find(rx)
            if hit:
                return doc.rel, hit[0], hit[1]
        return None

    def ci_find_all(self, pattern: str) -> List[Tuple[str, int, str]]:
        rx = re.compile(pattern, re.I)
        out: List[Tuple[str, int, str]] = []
        for doc in self.ci:
            for no, line in enumerate(doc.lines, start=1):
                if rx.search(line):
                    out.append((doc.rel, no, line.strip()))
        return out

    @property
    def ci_rel(self) -> str:
        return self.ci[0].rel if self.ci else ".github/workflows/"


# --------------------------------------------------------------------------- #
# Shared CI signals
# --------------------------------------------------------------------------- #

SIGNALS: Dict[str, str] = {
    "sbom":        r"\bsbom\b|cyclonedx|\bspdx\b|anchore/sbom-action|\bsyft\b",
    "provenance":  r"attest-build-provenance|actions/attest|\bprovenance\b|slsa-github-generator|in-toto",
    "signature":   r"\bcosign\b|sigstore|attest-build-provenance|actions/attest|sign-blob|--sign\b",
    "verify":      r"attestation verify|cosign verify|verify-attestation|verifyImages|kyverno|policy-controller|slsa-verifier",
    "secret-scan": r"gitleaks|trufflehog|detect-secrets|ggshield|secret[-_ ]scan",
    "sast":        r"\bcodeql\b|semgrep|\bbandit\b|sonar",
    "sca":         r"dependency-review|osv-scanner|\bgrype\b|\btrivy\b|\bsnyk\b|pip-audit|npm audit|\bsafety\b",
    "licence":     r"licen[cs]e|\bfossa\b|scancode|reuse-tool",
    "iac-scan":    r"checkov|\btfsec\b|terrascan|kube-?score|kubesec|trivy config|kics",
    "image-scan":  r"trivy image|grype .*(image|oci)|scan-image|image-scan|snyk container|anchore",
    "dast":        r"\bdast\b|zap-?(scan|baseline|full)|owasp/zap|nuclei",
    "fuzz":        r"\bfuzz\b|libfuzzer|atheris|cifuzz|oss-fuzz|hypothesis .*fuzz",
    "change-record": r"change[-_ ]record|change_record|deployments?\s+api|gh api .*deployments|create-deployment",
    "release-notes": r"release-please|semantic-release|release[-_ ]?notes|action-gh-release|changelog",
    "rebuild":     r"diffoscope|rebuild-and-compare|reproducib",
    "frozen":      r"--frozen|--locked|npm ci\b|--require-hashes|--frozen-lockfile|cargo build --locked",
    "vex":         r"\bvex\b|openvex|csaf",
    "digest":      r"sha256:|outputs\.digest|IMAGE_DIGEST|\$\{\{\s*needs\.[a-z-]+\.outputs\.digest",
}

LOCKFILES: Tuple[str, ...] = (
    "uv.lock", "poetry.lock", "Pipfile.lock", "pdm.lock", "package-lock.json",
    "yarn.lock", "pnpm-lock.yaml", "Cargo.lock", "go.sum", "Gemfile.lock",
    "composer.lock", "gradle.lockfile", "mix.lock", "conan.lock",
)

BUILD_STEP_RE = re.compile(
    r"docker\s+build|docker/build-push-action|buildah\s+bud|podman\s+build|kaniko|make\s+image|"
    r"\bpack\s+build\b|ko\s+build", re.I)
DEPLOY_JOB_RE = re.compile(r"^\s{0,4}([a-z0-9_-]*(deploy|release|promote|rollout)[a-z0-9_-]*)\s*:", re.I)

SECRET_PATTERNS: Tuple[Tuple[str, str], ...] = (
    ("AWS access key id", r"\bAKIA[0-9A-Z]{16}\b"),
    ("private key block", r"-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----"),
    ("GitHub token", r"\bgh[pousr]_[A-Za-z0-9]{30,}\b"),
    ("Slack token", r"\bxox[baprs]-[A-Za-z0-9-]{10,}\b"),
    ("Google API key", r"\bAIza[0-9A-Za-z_\-]{35}\b"),
    ("provider secret key", r"\bsk-[A-Za-z0-9]{24,}\b"),
    ("hard-coded credential", r"(?i)\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|client[_-]?secret)"
                              r"\s*[:=]\s*[\"'][^\"'\s$<{][^\"'\s]{7,}[\"']"),
)
SECRET_ALLOW_RE = re.compile(
    r"(?i)changeme|example|dummy|placeholder|redacted|xxxx|your[-_]|test[-_]?only|fake|sample|"
    r"\$\{|\{\{|<[^>]+>|\bnull\b|\bnone\b|secretref|secret_?name|from_?secret|vault:|env:", )
SECRET_SCAN_SUFFIXES: Set[str] = {
    ".md", ".yml", ".yaml", ".json", ".toml", ".ini", ".cfg", ".env", ".conf",
    ".py", ".js", ".ts", ".go", ".rs", ".java", ".rb", ".sh", ".properties", ".tf",
}
LOG_SECRET_RE = re.compile(
    r"(?i)\b(?:log(?:ger|ging)?|print|console|fmt\.Print\w*)\b[^\n;]{0,60}?"
    r"\b(password|secret|api_key|apikey|access_token|card_number|pan|ssn|cvv)\b")


def _signal(repo: Repo, name: str) -> Optional[Tuple[str, int, str]]:
    return repo.ci_find(SIGNALS[name])


def _non_blocking(repo: Repo, name: str) -> Optional[Tuple[str, int, str]]:
    """A step that matches `name` but sits inside a continue-on-error window."""
    rx = re.compile(SIGNALS[name], re.I)
    for doc in repo.ci:
        for no, line in enumerate(doc.lines, start=1):
            if not rx.search(line):
                continue
            window = doc.lines[max(0, no - 6): no + 6]
            for near in window:
                if re.search(r"continue-on-error\s*:\s*true|allow_failure\s*:\s*true", near, re.I):
                    return doc.rel, no, line.strip()
    return None


# --------------------------------------------------------------------------- #
# charter — CH001-CH012
# --------------------------------------------------------------------------- #


def check_charter(ch: Optional[Charter], repo: Repo, rep: Report, today: _dt.date) -> None:
    if ch is None:
        return
    rel = ch.rel

    # CH003 — sections
    for section in CHARTER_SECTIONS:
        if not ch.has(section) or (section != "schema_version" and is_blank(ch.get(section))):
            rep.add("CH003", rel, 1,
                    f"charter has no {section!r} section",
                    f"Copy the {section!r} block from assets/sdlc.charter.yaml and fill it in. "
                    "A section you do not need is still declared, with a value saying so.")

    # CH004 — section-level required fields
    for section, fields in CHARTER_REQUIRED_FIELDS.items():
        block = ch.get(section)
        if not isinstance(block, dict):
            continue
        for name in fields:
            dotted = f"{section}.{name}"
            value = block.get(name)
            allowed = CHARTER_ENUMS.get(dotted)
            if allowed and str(value) in allowed:
                continue        # "none" is a real answer where the enum offers it
            if name not in block or (is_blank(value) and not isinstance(value, bool)):
                rep.add("CH004", rel, ch.line(dotted),
                        f"{section}.{name} is missing or empty",
                        f"The schema marks {section}.{name} required. "
                        "assets/sdlc.charter.schema.json says what a good value looks like.")

    # CH005 — types, enums, placeholders
    for dotted, allowed in sorted(CHARTER_ENUMS.items()):
        value = ch.get(dotted)
        if value is None:
            continue
        if str(value) not in allowed:
            rep.add("CH005", rel, ch.line(dotted),
                    f"{dotted} is {snip(value, 40)!r}, not one of {', '.join(allowed)}",
                    "Pick a value from the enum, or change the schema deliberately and say why.")
    for dotted, kind in sorted(CHARTER_TYPES.items()):
        value = ch.get(dotted)
        if value is None:
            continue
        bad = False
        if kind == "int":
            bad = not isinstance(value, int) or isinstance(value, bool)
        elif kind == "number":
            bad = not isinstance(value, (int, float)) or isinstance(value, bool)
        elif kind == "bool":
            bad = not isinstance(value, bool)
        elif kind == "list":
            bad = not isinstance(value, list)
        elif kind == "date":
            bad = as_date(value) is None
        if bad:
            rep.add("CH005", rel, ch.line(dotted),
                    f"{dotted} is {snip(value, 40)!r}, which is not a valid {kind}",
                    f"The schema types this field as {kind}. Dates are quoted ISO 'YYYY-MM-DD'.")

    def walk_placeholders(node: Any, prefix: str) -> None:
        if isinstance(node, dict):
            for key, value in node.items():
                walk_placeholders(value, f"{prefix}.{key}" if prefix else key)
        elif isinstance(node, list):
            for idx, value in enumerate(node):
                walk_placeholders(value, f"{prefix}[{idx}]")
        elif isinstance(node, str) and PLACEHOLDER_RE.search(node):
            rep.add("CH005", rel, ch.line(prefix),
                    f"{prefix} still carries an unfilled placeholder: {snip(node, 60)!r}",
                    "A placeholder left in place is a field nobody decided. Replace it or delete the row.")
    walk_placeholders(ch.data, "")

    # CH006 — review staleness
    reviewed = as_date(ch.get("charter.last_reviewed"))
    period = ch.get("charter.review_period_days")
    if reviewed and isinstance(period, int) and not isinstance(period, bool):
        age = days_between(today, reviewed)
        if age > period:
            rep.add("CH006", rel, ch.line("charter.last_reviewed"),
                    f"charter.last_reviewed is {age} days old against a review_period_days of {period}",
                    "A charter nobody reviews describes the pipeline you had, not the one that runs. "
                    "Re-read it against the pipeline and re-date it.")

    # CH007 — risk-class coverage
    policy = ch.get("risk_policy")
    if isinstance(policy, dict):
        for klass in RISK_CLASSES:
            block = policy.get(klass)
            if not isinstance(block, dict):
                rep.add("CH007", rel, ch.line("risk_policy"),
                        f"risk_policy has no {klass} entry",
                        "All five classes, even the ones you believe you never use: a class with no "
                        "policy is a class someone will assign under pressure.")
                continue
            for name in ("gates", "approvals", "reviewers", "evidence", "agent"):
                if name not in block or is_blank(block[name]) and not isinstance(block[name], bool):
                    rep.add("CH007", rel, ch.line(f"risk_policy.{klass}.{name}"),
                            f"risk_policy.{klass} declares no {name!r}",
                            f"Say what {klass} costs: which gates, how many approvals, which reviewers, "
                            "what evidence, and what an agent may do unsupervised.")
    elif ch.has("risk_policy"):
        rep.add("CH007", rel, ch.line("risk_policy"),
                "risk_policy is not a mapping of R0-R4",
                "See assets/sdlc.charter.yaml for the shape.")

    # CH008 — support and EOL dates
    for name in ("supported_until", "eol"):
        raw = ch.get(f"support.{name}")
        if raw is None:
            continue  # CH004 already said it is missing
        parsed = as_date(raw)
        if parsed is None:
            rep.add("CH008", rel, ch.line(f"support.{name}"),
                    f"support.{name} is {snip(raw, 40)!r}, not an ISO date",
                    "Quote it as 'YYYY-MM-DD'. The end date, month and year, must be clear at purchase.")
        elif parsed < today:
            rep.add("CH008", rel, ch.line(f"support.{name}"),
                    f"support.{name} is {parsed.isoformat()}, which is already past",
                    "Either the service is out of support and should be in Phase 9, or the date was "
                    "declared once and never renewed. Both are L16 findings.")

    # CH009 — obligations without evidence
    obligations = ch.get("compliance.obligations")
    if isinstance(obligations, list):
        for idx, row in enumerate(obligations):
            path = f"compliance.obligations[{idx}]"
            if not isinstance(row, dict):
                rep.add("CH009", rel, ch.line(path),
                        f"compliance obligation {idx} is not a mapping",
                        "Each obligation is a mapping with the nine fields the schema lists.")
                continue
            name = row.get("id") or f"#{idx}"
            if is_blank(row.get("evidence_artefact")):
                rep.add("CH009", rel, ch.line(path),
                        f"obligation {snip(name, 30)!r} declares no evidence_artefact",
                        "obligation -> control -> automatically produced evidence. An obligation with no "
                        "evidence artefact is a policy sentence, and it will fail its second audit.")

    # CH010 — signed commits claimed, no protection as code
    if ch.get("branching.signed_commits_required") is True and not repo.rulesets:
        declared = ch.get("branching.ruleset_config")
        rep.add("CH010", rel, ch.line("branching.signed_commits_required"),
                "charter declares 'signed_commits_required: true' but the repository contains no "
                f"ruleset or branch-protection configuration ({snip(declared or 'none named', 40)!r})",
                "A protection that exists only in a settings UI cannot be reviewed in a diff. "
                "Export the ruleset to .github/rulesets/ and commit it.",
                note="The CLAIM was read from the charter; the ABSENCE is a fact about the repository.")

    # CH011 — lockfile named but absent
    lockfile = ch.get("supply_chain.lockfile")
    if lockfile and not is_blank(lockfile) and not repo.exists(lockfile):
        rep.add("CH011", rel, ch.line("supply_chain.lockfile"),
                f"charter names lockfile {snip(lockfile, 40)!r}, which is not in the repository",
                "An unlocked build is not reproducible and cannot be attested. Commit the lockfile, "
                "or name the one you actually have.",
                note="The CLAIM was read from the charter; the ABSENCE is a fact about the repository.")

    # CH012 — other named artefacts that do not exist
    artefact_fields = (
        ("security.threat_model", "threat model"),
        ("security.asvs_verification_record", "ASVS verification record"),
        ("security.object_level_authz_tests", "object-level authorisation tests"),
        ("security.security_txt", "security.txt"),
        ("security.security_alerts_runbook_dir", "security alert runbooks"),
        ("security.scanner_baseline", "scanner baseline"),
        ("compliance.data_retention_statement", "data-retention statement"),
        ("compliance.incident_reporting_runbook", "incident-reporting runbook"),
        ("compliance.evidence_index", "evidence index"),
        ("compliance.matrix", "compliance matrix"),
        ("pipeline.definition", "pipeline definition"),
        ("release.flags.register", "feature-flag register"),
        ("release.migrations.irreversible_steps_declared_in", "irreversible-migration record"),
        ("supply_chain.licence_policy", "licence allowlist"),
        ("supply_chain.admission_policy", "admission policy"),
        ("metrics.queries_dir", "metric queries"),
        ("reliability.alerting.alert_definitions", "alert definitions"),
        ("reliability.alerting.runbook_dir", "runbooks"),
        ("reliability.incidents.postmortem_dir", "post-incident reviews"),
        ("ai.protected_path_hook", "protected-path hook"),
    )
    for dotted, label in artefact_fields:
        value = ch.get(dotted)
        if value is None or is_blank(value) or not isinstance(value, str):
            continue
        if not looks_like_path(value):
            continue
        if not repo.exists(value):
            rep.add("CH012", rel, ch.line(dotted),
                    f"{dotted} names the {label} at {snip(value, 50)!r}, which is not in the repository",
                    "Either the artefact was never produced, or it moved and the charter was not "
                    "updated. Both make the declaration unfalsifiable.",
                    note="The CLAIM was read from the charter; the ABSENCE is a fact about the repository.")


# --------------------------------------------------------------------------- #
# pipeline — BP001-BP012 (references/build-pipeline.md §10)
# --------------------------------------------------------------------------- #


def _ruleset_rule_types(repo: Repo) -> Tuple[Set[str], List[Dict[str, Any]]]:
    """Rule type names and bypass entries found across every protection file."""
    types: Set[str] = set()
    bypass: List[Dict[str, Any]] = []
    for doc in repo.rulesets:
        for match in re.finditer(r'"type"\s*:\s*"([a-z_]+)"', doc.text):
            types.add(match.group(1))
        for key in ("required_linear_history", "required_signatures", "non_fast_forward",
                    "required_status_checks", "pull_request", "deletion", "code_scanning",
                    "merge_queue"):
            if re.search(rf"\b{key}\b", doc.text):
                types.add(key)
        try:
            payload = json.loads(doc.text)
        except (ValueError, TypeError):
            payload = None
        if isinstance(payload, dict):
            entries = payload.get("bypass_actors")
            if isinstance(entries, list):
                for entry in entries:
                    if isinstance(entry, dict):
                        entry.setdefault("_file", doc.rel)
                        bypass.append(entry)
    return types, bypass


HUMAN_ACTOR_RE = re.compile(r"(?i)organizationadmin|repositoryrole|\buser\b|\bteam\b|maintainer|admin")
BOT_ACTOR_RE = re.compile(r"(?i)integration|\bapp\b|\bbot\b|automation|github-actions|renovate|dependabot")


def check_pipeline(ch: Optional[Charter], repo: Repo, rep: Report, today: _dt.date) -> None:
    crel = ch.rel if ch else "sdlc.charter.yaml"
    rule_types, bypass_entries = _ruleset_rule_types(repo)

    # BP001 — branch age -------------------------------------------------- #
    cap = (ch.get("branching.max_branch_age_days") if ch else None) or 2
    defect_at = (ch.get("branching.branch_age_defect_threshold_days") if ch else None) or 7
    cap = cap if isinstance(cap, int) else 2
    defect_at = defect_at if isinstance(defect_at, int) else 7
    if repo.git.available:
        trunk_names = {repo.git.trunk, (ch.get("branching.trunk") if ch else None) or "main", "main", "master"}
        stale = [(name, age) for name, age in repo.git.branches
                 if name not in trunk_names and age > defect_at]
        for name, age in sorted(stale):
            rep.add("BP001", ".git", 0,
                    f"branch {name!r} last moved {age} days ago, over the {defect_at}-day defect threshold",
                    "A long-lived branch is a defect, not a workflow. File it with an owner and a date, "
                    "or delete it. Every hour it lives, trunk moves under it.",
                    note="Checked as a FACT: read from git history.")
        near = [(n, a) for n, a in repo.git.branches
                if n not in trunk_names and cap < a <= defect_at]
        if near and not stale:
            name, age = sorted(near)[0]
            rep.add("BP001", ".git", 0,
                    f"branch {name!r} is {age} days old, over the declared cap of {cap}",
                    "Cap PR size before shortening branches; a team told to merge daily while still "
                    "shipping 900-line PRs will merge broken work.",
                    sev="info", note="Checked as a FACT: read from git history.")
    else:
        declared = ch.get("branching.long_lived_branches_open") if ch else None
        if isinstance(declared, int) and declared > 0:
            rep.add("BP001", crel, ch.line("branching.long_lived_branches_open") if ch else 1,
                    f"charter declares {declared} long-lived branch(es) open",
                    "Each one is a deferred integration problem with a ticket attached. "
                    "File each as a defect with an owner and a date.")
        else:
            rep.add("BP001", str(repo.root.name) or ".", 0,
                    f"branch age could not be measured ({repo.git.reason})",
                    "Re-run inside the work tree to have this decided as a fact. Until then the only "
                    "evidence is the charter's own branching.long_lived_branches_open.",
                    sev="info", note="Checked as neither: the harness could not read git, so nothing "
                                     "was verified.")

    # BP002 — trunk ruleset ------------------------------------------------ #
    if not repo.rulesets:
        rep.add("BP002", ".github/rulesets/", 0,
                "no ruleset or branch-protection configuration found in the repository",
                "A protection a maintainer can silently bypass is documentation, not a control. "
                "Export the org ruleset as JSON and commit it to .github/rulesets/.")
    else:
        wanted = {
            "required_linear_history": "linear history",
            "non_fast_forward": "force-push protection",
            "required_signatures": "signed commits",
        }
        for key, label in sorted(wanted.items()):
            if key not in rule_types:
                rep.add("BP002", repo.rulesets[0].rel, 1,
                        f"trunk ruleset declares no {label} rule ({key!r})",
                        "Three rules make authorship attributable and history reconstructable: "
                        "required_linear_history, non_fast_forward, required_signatures.")
    if repo.git.available and ch and ch.get("branching.signed_commits_required") is True:
        if repo.git.unsigned and not repo.git.signed:
            rep.add("BP002", ".git", 0,
                    f"charter requires signed commits but none of the last "
                    f"{repo.git.unsigned} commits carry a signature",
                    "L1 and L17 both rest on attributable authorship. Enable commit signing for "
                    "humans and for every agent identity.",
                    note="Checked as a FACT against the charter's CLAIM: git history was read.")

    # BP003 — bypass actors ------------------------------------------------ #
    for entry in bypass_entries:
        actor = str(entry.get("actor_type") or entry.get("actor") or "?")
        mode = str(entry.get("bypass_mode") or "")
        where = str(entry.get("_file") or repo.rulesets[0].rel)
        if HUMAN_ACTOR_RE.search(actor) and not BOT_ACTOR_RE.search(actor):
            rep.add("BP003", where, 1,
                    f"bypass_actors contains {snip(actor, 40)!r}, which is not named automation",
                    "A human in the bypass list is a standing exception with no expiry — the shape of "
                    "every control that quietly stopped working. Keep the list to named automation.")
        elif mode == "always":
            rep.add("BP003", where, 1,
                    f"bypass actor {snip(actor, 30)!r} holds bypass_mode 'always'",
                    "'always' bypasses the pull request too. Use 'pull_request' so the change is still "
                    "reviewed, and review the list quarterly.")
    if ch:
        declared = ch.get("branching.bypass_actors")
        if isinstance(declared, list):
            for idx, entry in enumerate(declared):
                if not isinstance(entry, dict):
                    continue
                actor = str(entry.get("actor", ""))
                if actor and not BOT_ACTOR_RE.search(actor):
                    rep.add("BP003", crel, ch.line(f"branching.bypass_actors[{idx}]"),
                            f"charter lists bypass actor {snip(actor, 40)!r}, which does not read as automation",
                            "Name the integration or app. If it is a person, it is a standing exception "
                            "and needs an expiry date beside it.")
                if str(entry.get("mode", "")) == "always":
                    rep.add("BP003", crel, ch.line(f"branching.bypass_actors[{idx}]"),
                            f"charter gives {snip(actor, 30)!r} bypass mode 'always'",
                            "Prefer 'pull_request'; 'always' removes review as well as the checks.")
        reviewed = as_date(ch.get("branching.bypass_actors_last_reviewed"))
        if reviewed and days_between(today, reviewed) > 100:
            rep.add("BP003", crel, ch.line("branching.bypass_actors_last_reviewed"),
                    f"bypass_actors_last_reviewed is {days_between(today, reviewed)} days old",
                    "Review the bypass list quarterly. An unreviewed list is where a temporary "
                    "exception becomes permanent.")

    # BP004 — ceremony scaled by class ------------------------------------- #
    if ch:
        policy = ch.get("risk_policy")
        if isinstance(policy, dict):
            approvals = {k: policy.get(k, {}).get("approvals")
                         for k in RISK_CLASSES if isinstance(policy.get(k), dict)}
            values = [v for v in approvals.values() if isinstance(v, int)]
            if len(values) == len(RISK_CLASSES) and len(set(values)) == 1:
                rep.add("BP004", crel, ch.line("risk_policy"),
                        f"every risk class requires the same number of approvals ({values[0]})",
                        "Ceremony that costs the same at every class is not a dial. A typo fix and a "
                        "destructive migration are not the same change.")
            previous = None
            for klass in RISK_CLASSES:
                current = approvals.get(klass)
                if isinstance(current, int) and isinstance(previous, int) and current < previous:
                    rep.add("BP004", crel, ch.line(f"risk_policy.{klass}.approvals"),
                            f"risk_policy.{klass} requires fewer approvals ({current}) than the class below it",
                            "The dial only turns upward. A class is revisable upward by evidence, "
                            "never downward by deadline.")
                if isinstance(current, int):
                    previous = current

    # BP005 — CODEOWNERS --------------------------------------------------- #
    if repo.codeowners is None:
        rep.add("BP005", "CODEOWNERS", 0,
                "no CODEOWNERS file in the repository",
                "CODEOWNERS is how L1 becomes mechanical: every path has an owner, so every change "
                "has one. An unowned path is a finding.")
    else:
        rules = [(no, line.strip()) for no, line in enumerate(repo.codeowners.lines, start=1)
                 if line.strip() and not line.strip().startswith("#")]
        if not rules:
            rep.add("BP005", repo.codeowners.rel, 1,
                    "CODEOWNERS contains no ownership rules",
                    "An empty CODEOWNERS is worse than none: the platform reports it as configured.")
        else:
            specific = [r for r in rules if not r[1].split()[0] in ("*", "/*", "**")]
            if not specific:
                rep.add("BP005", repo.codeowners.rel, rules[0][0],
                        f"CODEOWNERS owns every path by a catch-all only: {snip(rules[0][1], 50)!r}",
                        "A catch-all is a fallback, not ownership. Name an owner per path, and keep "
                        "the catch-all as the last line.")
            for no, line in rules:
                if len(line.split()) < 2:
                    rep.add("BP005", repo.codeowners.rel, no,
                            f"CODEOWNERS rule names a path with no owner: {snip(line, 50)!r}",
                            "Every rule is a path followed by at least one owner.")

    # BP006 — pipeline wall time ------------------------------------------- #
    if ch:
        p90 = ch.get("pipeline.p90_pr_to_mergeable_minutes")
        if isinstance(p90, (int, float)) and not isinstance(p90, bool) and p90 > 15:
            rep.add("BP006", crel, ch.line("pipeline.p90_pr_to_mergeable_minutes"),
                    f"p90 PR-to-mergeable is declared as {p90} minutes, over the 15-minute budget",
                    "A pipeline slower than the developer's patience will be worked around, and every "
                    "workaround — batching, [skip ci], a bypass actor — is worse than the slow pipeline.")
        charted = ch.get("pipeline.p90_charted_at")
        if is_blank(charted):
            rep.add("BP006", crel, ch.line("pipeline"),
                    "pipeline.p90_charted_at is not set, so the budget is not charted",
                    "Treat p90 wall time as a service level: chart it, and treat a breach as a defect.")

    # BP007 — build once, promote by digest -------------------------------- #
    builds = [hit for hit in repo.ci_find_all(BUILD_STEP_RE.pattern)]
    for doc in repo.ci:
        current_job = ""
        job_indent = -1
        for no, line in enumerate(doc.lines, start=1):
            if line.strip() and not line.lstrip().startswith("#"):
                indent = len(line) - len(line.lstrip(" "))
                header = re.match(r"^\s{0,2}([a-z0-9_-]+)\s*:\s*$", line)
                if header and indent <= 2:
                    job_indent = indent
                    current_job = header.group(1) if DEPLOY_JOB_RE.match(line) else ""
                elif current_job and indent <= job_indent:
                    current_job = ""
            if current_job and BUILD_STEP_RE.search(line):
                rep.add("BP007", doc.rel, no,
                        f"job {current_job!r} builds the artefact instead of promoting one: {snip(line, 55)!r}",
                        "One commit produces one artefact, identified by its digest, and that digest "
                        "travels through every environment unchanged. What you tested in staging is "
                        "otherwise not what runs in production.")
    if len(builds) > 2:
        env_builds = [b for b in builds if re.search(r"(?i)staging|prod|preview|qa|uat", b[2])]
        for rel_path, no, line in env_builds:
            rep.add("BP007", rel_path, no,
                    f"a build step is parameterised by environment: {snip(line, 55)!r}",
                    "Two builds mean two dependency resolutions and two provenances. Build once; "
                    "inject configuration at deploy time.")
    if ch and ch.get("pipeline.build_once_promote_by_digest") is False:
        rep.add("BP007", crel, ch.line("pipeline.build_once_promote_by_digest"),
                "charter declares 'build_once_promote_by_digest: false'",
                "The test: can you promote the digest now in staging to production with no build "
                "step? If not, you have build-per-environment with extra YAML.")

    # BP008 — pinning and hermeticity -------------------------------------- #
    for doc in repo.dockerfiles:
        for no, line in enumerate(doc.lines, start=1):
            match = re.match(r"^\s*FROM\s+(\S+)", line, re.I)
            if match and "@sha256:" not in match.group(1) and not match.group(1).startswith("$"):
                rep.add("BP008", doc.rel, no,
                        f"base image is not pinned by digest: {snip(match.group(1), 50)!r}",
                        "A tag is a mutable pointer. Pin the base image by digest "
                        "(FROM python:3.14-slim@sha256:...) or the build is not reproducible.")
    if ch and ch.get("pipeline.network_in_build_step") is True:
        rep.add("BP008", crel, ch.line("pipeline.network_in_build_step"),
                "charter declares that the build step reaches the network",
                "A build that reaches the internet can produce a different artefact tomorrow, and you "
                "will not know which one ran. Fetch in a separate cached stage.")

    # BP009 — reproducibility rung honesty --------------------------------- #
    if ch:
        rung = ch.get("supply_chain.reproducibility_rung")
        rebuild = ch.get("supply_chain.rebuild_and_compare")
        if isinstance(rung, int) and not isinstance(rung, bool):
            if rung >= 4 and is_blank(rebuild):
                rep.add("BP009", crel, ch.line("supply_chain.reproducibility_rung"),
                        f"reproducibility rung {rung} is claimed with no rebuild-and-compare declared",
                        "Verify, do not assert: build twice on different runners and compare digests. "
                        "Rung 3 stated honestly beats rung 5 claimed.")
            if rung >= 5 and not _signal(repo, "rebuild"):
                rep.add("BP009", crel, ch.line("supply_chain.reproducibility_rung"),
                        "rung 5 (verified rebuild) is claimed but no rebuild job exists in CI",
                        "Rung 5 is the only rung that is L4 in full, and it needs a scheduled job that "
                        "rebuilds and diffs. Claiming rung 5 from rung 2 is the failure mode.",
                        note="The CLAIM was read from the charter; the ABSENCE is a fact about CI.")
        if isinstance(rebuild, str) and looks_like_path(rebuild) and not repo.exists(rebuild):
            rep.add("BP009", crel, ch.line("supply_chain.rebuild_and_compare"),
                    f"rebuild_and_compare names {snip(rebuild, 45)!r}, which is not in the repository",
                    "Point it at the workflow that actually runs, or set it to 'none' and state the "
                    "rung honestly.",
                    note="The CLAIM was read from the charter; the ABSENCE is a fact about the repository.")

    # BP010 — gates that must block ---------------------------------------- #
    must_block = (("secret-scan", "secret scan"), ("licence", "licence check"),
                  ("sbom", "SBOM"), ("provenance", "provenance"), ("signature", "signature"))
    for key, label in must_block:
        hit = _signal(repo, key)
        if hit is None:
            rep.add("BP010", repo.ci_rel, 0,
                    f"no {label} step found anywhere in CI",
                    "Secret scan, licence, SBOM, provenance and signature all block, at every risk "
                    "class. A committed credential is compromised the instant it is pushed.")
            continue
        soft = _non_blocking(repo, key)
        if soft:
            rep.add("BP010", soft[0], soft[1],
                    f"the {label} step is non-blocking: {snip(soft[2], 50)!r}",
                    "A check that neither blocks nor is read is cost with no control. Promote it or "
                    "delete it; do not leave continue-on-error on a gate.")

    # BP011 — cache keys ---------------------------------------------------- #
    cache_rx = re.compile(r"uses:\s*\S*actions/cache|cache:\s*$|^\s*cache:", re.I)
    key_rx = re.compile(r"\b(?:restore-)?keys?\s*:\s*[\"']?([^\"'\n}]+)", re.I)
    bad_key_rx = re.compile(r"github\.ref|github\.head_ref|ref_name|branch|\blatest\b|\bmain\b", re.I)
    for doc in repo.ci:
        for no, line in enumerate(doc.lines, start=1):
            if not cache_rx.search(line):
                continue
            window = list(enumerate(doc.lines[no - 1: no + 7], start=no))
            for wno, wline in window:
                match = key_rx.search(wline)
                if not match:
                    continue
                key = match.group(1).strip()
                if bad_key_rx.search(key):
                    rep.add("BP011", doc.rel, wno,
                            f"cache key derives from a branch or a mutable tag: {snip(key, 50)!r}",
                            "A cache must never change the output, only make it arrive sooner. Key on "
                            "the lockfile hash; a cache an untrusted run can write is a build input.")
                elif "hashfiles" not in key.lower() and "$" not in key and len(key) > 3:
                    rep.add("BP011", doc.rel, wno,
                            f"cache key is a constant and never invalidates: {snip(key, 50)!r}",
                            "Key on hashFiles('<lockfile>') so a dependency change produces a new key.")

    # BP012 — the unbuilt artefact path ------------------------------------ #
    if ch:
        if ch.get("pipeline.deploy_requires_pipeline_artefact") is False:
            rep.add("BP012", crel, ch.line("pipeline.deploy_requires_pipeline_artefact"),
                    "charter declares that deployment does not require a pipeline-built artefact",
                    "Every other supply-chain control is decoration until the deploy path refuses an "
                    "unverified artefact. This is the cheapest gate to install and the most load-bearing.")
        break_glass = ch.get("pipeline.break_glass_path")
        tested = ch.get("pipeline.break_glass_last_tested")
        if break_glass and not is_blank(break_glass):
            tested_date = as_date(tested)
            if tested_date is None:
                rep.add("BP012", crel, ch.line("pipeline.break_glass_path"),
                        f"break-glass path {snip(break_glass, 45)!r} has no tested date",
                        "Most organisations find exactly one such path, it is called 'the emergency "
                        "procedure', and nobody has tested it since it was written. Test it and date it.")
            elif days_between(today, tested_date) > 365:
                rep.add("BP012", crel, ch.line("pipeline.break_glass_last_tested"),
                        f"break-glass path was last tested {days_between(today, tested_date)} days ago",
                        "An untested emergency procedure is a hypothesis you will test during an "
                        "incident. Exercise it on a schedule.")
    for doc in repo.workflows:
        if not re.search(r"workflow_dispatch", doc.text):
            continue
        manual_input = re.search(r"(?im)^\s*(image|tag|digest|artifact|artefact|version)\s*:\s*$", doc.text)
        deploys = re.search(r"(?i)environment\s*:|kubectl|helm |deploy", doc.text)
        if manual_input and deploys and not re.search(SIGNALS["verify"], doc.text, re.I):
            no = doc.text[: manual_input.start()].count("\n") + 1
            rep.add("BP012", doc.rel, no,
                    f"a manually dispatched deploy takes an artefact input "
                    f"({snip(manual_input.group(1), 20)!r}) and verifies no attestation",
                    "This is the break-glass path. Either verify provenance here too, or name it in "
                    "the charter as pipeline.break_glass_path with a tested date.")


# --------------------------------------------------------------------------- #
# release — RD001-RD014 (references/release-deploy.md §10)
# --------------------------------------------------------------------------- #

SERVICE_RECORD_GLOBS: Tuple[str, ...] = (
    r"(^|/)SERVICE\.md$", r"(^|/)catalog-info\.ya?ml$", r"(^|/)service\.ya?ml$",
    r"^docs/services/.+\.md$", r"^services/.+/README\.md$", r"(^|/)SERVICE-README\.md$",
)


def _service_records(repo: Repo) -> List[Doc]:
    seen: Dict[str, Doc] = {}
    for pattern in SERVICE_RECORD_GLOBS:
        for rel in repo.glob(pattern):
            doc = repo.doc(rel)
            if doc:
                seen[rel] = doc
    return [seen[k] for k in sorted(seen)]


def check_release(ch: Optional[Charter], repo: Repo, rep: Report, today: _dt.date) -> None:
    crel = ch.rel if ch else "sdlc.charter.yaml"
    records = _service_records(repo)

    # RD001 — one artefact, promoted by digest ----------------------------- #
    if repo.ci and not _signal(repo, "digest"):
        rep.add("RD001", repo.ci_rel, 0,
                "no deployment step references an artefact digest",
                "Promote the digest, never the tag: tags lie, digests do not. Pass the build job's "
                "digest output into the deploy step.")
    if ch and str(ch.get("release.promote_by", "digest")) != "digest":
        rep.add("RD001", crel, ch.line("release.promote_by"),
                f"charter promotes by {snip(ch.get('release.promote_by'), 30)!r} rather than by digest",
                "Never promote by rebuilding. The same digest that passed staging is the one that "
                "runs in production, or the test proved nothing.")

    # RD002 — the three artefacts, verified for that digest ---------------- #
    if ch:
        if str(ch.get("supply_chain.sbom_format", "none")) == "none":
            rep.add("RD002", crel, ch.line("supply_chain.sbom_format"),
                    "charter declares no SBOM format",
                    "Every artefact ships with an SBOM and a signature. Emit one format canonically "
                    "and convert on demand.")
        if str(ch.get("supply_chain.signing", "none")) == "none":
            rep.add("RD002", crel, ch.line("supply_chain.signing"),
                    "charter declares no signing method",
                    "Keyless Sigstore signing means no long-lived key to steal; what you verify later "
                    "is the identity that signed.")
        if str(ch.get("supply_chain.provenance_verified_at", "none")) != "admission":
            rep.add("RD002", crel, ch.line("supply_chain.provenance_verified_at"),
                    f"provenance is verified at {snip(ch.get('supply_chain.provenance_verified_at'), 20)!r}, "
                    "not at admission",
                    "An attestation nobody checks is a build artefact with extra steps. The check must "
                    "live in the deployment path and fail closed.")
        attached = str(ch.get("supply_chain.sbom_attached_to", ""))
        if attached and "digest" not in attached.lower():
            rep.add("RD002", crel, ch.line("supply_chain.sbom_attached_to"),
                    f"the SBOM is attached to {snip(attached, 45)!r} rather than to the digest",
                    "Store it as an attestation on the artefact digest, not a CI job artefact that "
                    "expires in 90 days. The failing question is 'give me the SBOM for what is running "
                    "in prod-eu right now'.")

    # RD003 — versioning and deprecation window ---------------------------- #
    if ch:
        scheme = str(ch.get("release.versioning", ""))
        if scheme in ("semver", "calver"):
            if is_blank(ch.get("release.compatibility_policy")):
                rep.add("RD003", crel, ch.line("release.versioning"),
                        f"versioning is {scheme!r} with no written compatibility policy",
                        "'Breaking' is undefined without a written contract. Publish what is in the "
                        "contract, or your consumers will decide for you.")
            window = ch.get("release.deprecation_window_days")
            if not isinstance(window, int) or isinstance(window, bool) or window <= 0:
                rep.add("RD003", crel, ch.line("release.deprecation_window_days"),
                        "no deprecation window is declared for breaking changes",
                        "A breaking change to a published interface is at least R3 and may not ship "
                        "without a deprecation period already declared and communicated.")

    # RD004 — release notes from the change record -------------------------- #
    if ch:
        source = str(ch.get("release.release_notes_generated_from", ""))
        if source and source != "change-record":
            rep.add("RD004", crel, ch.line("release.release_notes_generated_from"),
                    f"release notes are generated from {source!r}, not from the change record",
                    "Notes assembled by hand are wrong in the direction that matters: they omit "
                    "exactly the change that broke someone, because the author did not know it was "
                    "in the batch.")
    if repo.ci and not _signal(repo, "release-notes"):
        rep.add("RD004", repo.ci_rel, 0,
                "no release-notes generation step found in CI",
                "Generate from the merged PRs between the two digests, grouped by commit type, with "
                "breaking changes hoisted to the top.")

    # RD005 — strategy, metric, threshold, bake window --------------------- #
    if ch:
        strategy = str(ch.get("release.strategy", ""))
        if strategy in ("canary", "progressive"):
            canary = ch.get("release.canary")
            if not isinstance(canary, dict):
                rep.add("RD005", crel, ch.line("release.strategy"),
                        f"strategy is {strategy!r} but no canary block declares the gate",
                        "A canary needs a metric that moves within the bake window; without one, a "
                        "canary is a slow rolling deploy with extra steps.")
            else:
                for name in NESTED_REQUIRED["release.canary"]:
                    if name not in canary or is_blank(canary[name]):
                        rep.add("RD005", crel, ch.line(f"release.canary.{name}"),
                                f"release.canary.{name} is not declared",
                                "Write metric, threshold and window down before the first canary, or "
                                "the decision becomes 'it looks fine to me', which is not a gate.")
                window = canary.get("bake_window_minutes")
                if isinstance(window, int) and not isinstance(window, bool) and window < 5:
                    rep.add("RD005", crel, ch.line("release.canary.bake_window_minutes"),
                            f"bake window is {window} minutes, too short for a metric to move",
                            "A canary at 5% of 200 requests/hour is 10 requests — statistically "
                            "nothing. Size the window against your actual traffic.")

    # RD006 — flags: owner, expiry, safe default ---------------------------- #
    if ch:
        register = ch.get("release.flags.register")
        if is_blank(register):
            rep.add("RD006", crel, ch.line("release.flags"),
                    "no feature-flag register is declared",
                    "Every release and experiment flag is created with an expiry date and an owner, "
                    "in code. Flag debt compounds: every live flag doubles the paths that theoretically run.")
        elif repo.exists(register):
            doc = repo.doc(str(register).strip("/"))
            if doc:
                try:
                    flags, flag_lines = parse_yaml(doc.text)
                except YamlError:
                    flags, flag_lines = {}, {}
                entries = flags.get("flags") if isinstance(flags.get("flags"), list) else None
                if isinstance(entries, list):
                    for idx, entry in enumerate(entries):
                        if not isinstance(entry, dict):
                            continue
                        name = entry.get("name") or entry.get("key") or f"#{idx}"
                        kind = str(entry.get("kind", "release"))
                        line_no = flag_lines.get(f"flags[{idx}]", 1)
                        if is_blank(entry.get("owner")):
                            rep.add("RD006", doc.rel, line_no,
                                    f"flag {snip(name, 30)!r} has no owner",
                                    "An unowned flag is a code path nobody will remove.")
                        if kind in ("release", "experiment") and is_blank(entry.get("expires")):
                            rep.add("RD006", doc.rel, line_no,
                                    f"{kind} flag {snip(name, 30)!r} has no expiry date",
                                    "Removal is mandatory for release and experiment flags. A scheduled "
                                    "job should fail the build when a flag passes expiry.")
                        if entry.get("default") is None and is_blank(entry.get("default_when_unavailable")):
                            rep.add("RD006", doc.rel, line_no,
                                    f"flag {snip(name, 30)!r} declares no default for a provider outage",
                                    "The flag provider is a dependency. Decide its failure mode before "
                                    "it decides for you.")
        if ch.get("release.flags.default_safe_when_provider_down") is False:
            rep.add("RD006", crel, ch.line("release.flags.default_safe_when_provider_down"),
                    "flags are declared not to default safe when the provider is down",
                    "A flag that fails open on a destructive path turns a provider outage into an "
                    "incident of your own.")

    # RD007 / RD008 / RD009 — migrations ------------------------------------ #
    if ch:
        pattern = str(ch.get("release.migrations.pattern", ""))
        if pattern and pattern != "expand-contract":
            rep.add("RD007", crel, ch.line("release.migrations.pattern"),
                    f"migration pattern is {pattern!r}, not expand/contract",
                    "Expand/contract is the only pattern that gives a backward-compatible deploy, and "
                    "it is what makes rolling and canary deploys legal against a live schema.")
        if ch.get("release.migrations.expand_only_per_deploy") is False:
            rep.add("RD007", crel, ch.line("release.migrations.expand_only_per_deploy"),
                    "charter allows expand and contract in the same deploy",
                    "Contract in two deploys and never in one: stop writing the old column, soak for a "
                    "declared period, then drop it in its own migration.")
        if ch.get("release.migrations.backfills_are_jobs") is False:
            rep.add("RD008", crel, ch.line("release.migrations.backfills_are_jobs"),
                    "charter declares backfills are not separate jobs",
                    "A backfill inside a migration blocks the deploy, times out on a table that grew "
                    "since staging, and leaves no way to resume.")
        elif ch.get("release.migrations.backfills_are_jobs") is None and ch.has("release.migrations"):
            rep.add("RD008", crel, ch.line("release.migrations"),
                    "charter does not say whether backfills are separate jobs",
                    "Declare it: batched by primary-key range, rate-limited, idempotent, resumable "
                    "from a persisted cursor, and emitting progress.")
        declared_in = ch.get("release.migrations.irreversible_steps_declared_in")
        if is_blank(declared_in):
            rep.add("RD009", crel, ch.line("release.migrations"),
                    "no location is declared for irreversible-migration records",
                    "A migration that destroys information is at least R3, and its recovery plan is a "
                    "rehearsed restore, not a rollback. Each needs a verified backup and a measured "
                    "restore duration.")
        elif repo.exists(declared_in):
            files = repo.files_in(declared_in) or ([str(declared_in)] if repo.has_file(str(declared_in)) else [])
            for rel_path in files:
                doc = repo.doc(rel_path)
                if not doc:
                    continue
                lowered = doc.text.lower()
                missing = [w for w, probe in (("a verified backup", "backup"),
                                              ("a timed restore", "restore"))
                           if probe not in lowered]
                if missing:
                    rep.add("RD009", rel_path, 1,
                            f"irreversible-migration record names no {' and no '.join(missing)}",
                            "Redeploying the old code does not bring the data back. Record the backup "
                            "taken immediately before, the restore rehearsed on a copy with a measured "
                            "duration, and the named person who decides to invoke it.")

    # RD010 / RD011 — rollback ---------------------------------------------- #
    if ch:
        rollback = ch.get("release.rollback")
        if not isinstance(rollback, dict):
            rep.add("RD010", crel, ch.line("release"),
                    "charter declares no rollback plan",
                    "Every deployment has a tested rollback, or it is not a deployment.")
        else:
            for name in NESTED_REQUIRED["release.rollback"]:
                if name not in rollback or is_blank(rollback[name]):
                    rep.add("RD010", crel, ch.line(f"release.rollback.{name}"),
                            f"rollback plan states no {name!r}",
                            "Five fields: trigger, who decides, the command, expected time to safe, "
                            "and what cannot be rolled back. A plan missing any one of them is prose.")
            rehearsed = as_date(rollback.get("last_rehearsed"))
            period = rollback.get("rehearsal_period_days")
            period = period if isinstance(period, int) and not isinstance(period, bool) else 90
            if rollback.get("last_rehearsed") is not None and rehearsed is None:
                rep.add("RD011", crel, ch.line("release.rollback.last_rehearsed"),
                        f"last_rehearsed is {snip(rollback.get('last_rehearsed'), 40)!r}, not an ISO date",
                        "An untested rollback path is a hypothesis. Record the date it was actually "
                        "executed, quoted as 'YYYY-MM-DD'.")
            elif rehearsed:
                age = days_between(today, rehearsed)
                if age > period:
                    rep.add("RD011", crel, ch.line("release.rollback.last_rehearsed"),
                            f"the rollback was last rehearsed {age} days ago, over the {period}-day period",
                            "Production rollbacks fail because of a step nobody had run: a missing "
                            "image, an unwritten revision history, a migration that had already "
                            "contracted, a flag that defaulted the wrong way.")
            env = str(rollback.get("rehearsal_environment", "")).lower()
            if env and "prod" in env:
                rep.add("RD011", crel, ch.line("release.rollback.rehearsal_environment"),
                        f"the rollback rehearsal environment is {snip(env, 30)!r}",
                        "Execute the rollback at least once OUTSIDE production, before the deploy that "
                        "might need it. A rehearsal in production is an incident with a rehearsal label.")

    # RD012 — change record ------------------------------------------------- #
    if ch:
        record = ch.get("release.change_record")
        if not isinstance(record, dict):
            rep.add("RD012", crel, ch.line("release"),
                    "charter declares no change record",
                    "Every production change leaves a record with a before/after state, and it is "
                    "generated by the pipeline, not typed by a human.")
        else:
            for name in NESTED_REQUIRED["release.change_record"]:
                if name not in record or is_blank(record[name]):
                    rep.add("RD012", crel, ch.line(f"release.change_record.{name}"),
                            f"change record declares no {name!r}",
                            "Emit it from the deploy job as structured JSON to an append-only store, "
                            "and register it with the platform's deployment API.")
            fields = record.get("fields")
            if isinstance(fields, list):
                lowered = {str(f).lower() for f in fields}
                for needed, why in (("digest_before", "the before state"),
                                    ("digest_after", "the after state"),
                                    ("actor", "who made the change"),
                                    ("authorship_class", "whether the author was human or an agent (L17)")):
                    if needed not in lowered:
                        rep.add("RD012", crel, ch.line("release.change_record.fields"),
                                f"change record has no {needed!r} field, so it does not record {why}",
                                "All fields are machine-derivable. A record someone fills in afterwards "
                                "records what they remember, which is precisely the discrepancy an "
                                "auditor looks for.")
    if repo.ci and not _signal(repo, "change-record"):
        rep.add("RD012", repo.ci_rel, 0,
                "no change-record emission step found in CI",
                "This is the same artefact as compliance evidence — generated once, read by two "
                "audiences. Never build a second, parallel record for auditors.")

    # RD013 — owner, SLO, alert, runbook ------------------------------------ #
    missing_ops: List[str] = []
    if ch and not isinstance(ch.get("reliability.slos"), list):
        missing_ops.append("an SLO")
    alert_dir = (ch.get("reliability.alerting.alert_definitions") if ch else None) or "monitoring/alerts"
    runbook_dir = (ch.get("reliability.alerting.runbook_dir") if ch else None) or "runbooks"
    if not repo.exists(alert_dir):
        missing_ops.append("alert definitions")
    if not repo.exists(runbook_dir):
        missing_ops.append("a runbook")
    if not records:
        missing_ops.append("a service record naming an owner")
    if missing_ops:
        rep.add("RD013", repo.root.name or ".", 0,
                f"what is being deployed is missing: {'; '.join(missing_ops)}",
                "Owner, SLO, alert and runbook exist BEFORE first deploy, not after the first "
                "incident. assets/SERVICE-README.template.md is the shape.")

    # RD014 — support and EOL ahead of first release ------------------------ #
    if ch:
        first = as_date(ch.get("support.first_release"))
        until = as_date(ch.get("support.supported_until"))
        eol = as_date(ch.get("support.eol"))
        if first and until and until <= first:
            rep.add("RD014", crel, ch.line("support.supported_until"),
                    f"supported_until ({until.isoformat()}) is not after first_release ({first.isoformat()})",
                    "Declaring at the end is how you discover three customers you did not know "
                    "depended on you.")
        if until and eol and eol < until:
            rep.add("RD014", crel, ch.line("support.eol"),
                    f"eol ({eol.isoformat()}) falls before supported_until ({until.isoformat()})",
                    "The service cannot stop running before its support period ends.")
        frameworks = ch.get("compliance.frameworks_in_scope")
        if isinstance(frameworks, list) and "CRA" in [str(f) for f in frameworks] and first and until:
            if (until - first).days < 5 * 365:
                rep.add("RD014", crel, ch.line("support.supported_until"),
                        f"CRA is in scope but the declared support period is "
                        f"{(until - first).days // 365} year(s)",
                        "A CRA support period is no less than five years unless the product's lifetime "
                        "is shorter, and longer where longer use is reasonably expected. Confirm with "
                        "counsel; this harness only compares two dates.")
    for doc in records:
        if not re.search(r"(?i)\b(end[- ]of[- ]life|eol|supported[- ]until|support period)\b", doc.text):
            rep.add("RD014", doc.rel, 1,
                    "service record declares no support period or end-of-life date",
                    "Row 7 of the ownership contract, and one of the two nobody writes voluntarily. "
                    "Without it the service becomes immortal.")


# --------------------------------------------------------------------------- #
# operate — OP001-OP016 (references/operate-learn.md §11)
# --------------------------------------------------------------------------- #

SEVEN_ARTEFACTS: Tuple[Tuple[str, str], ...] = (
    ("owner", r"(?i)\bowner\b|\baccountable\b"),
    ("SLO", r"(?i)\bslo\b|\bsli\b|error budget"),
    ("alert", r"(?i)\balert"),
    ("runbook", r"(?i)\brunbook"),
    ("on-call rotation", r"(?i)on[- ]call|rotation|escalation"),
    ("dashboard", r"(?i)\bdashboard"),
    ("support period and EOL", r"(?i)end[- ]of[- ]life|\beol\b|supported[- ]until|support period"),
)

POSTMORTEM_FIELDS: Tuple[Tuple[str, str], ...] = (
    ("timeline", r"(?i)\btimeline\b"),
    ("contributing factors", r"(?i)contributing factors?"),
    ("what went well", r"(?i)what went well"),
    ("what was luck", r"(?i)what was luck|\bluck\b"),
    ("actions", r"(?i)\baction items?\b|\bactions\b"),
)

APP_SELF_VIEW_RE = re.compile(r"(?i)\b(the )?(application|service|app)('s)? own|inside the (app|service)|"
                              r"application'?s view|in-process")


def check_operate(ch: Optional[Charter], repo: Repo, rep: Report, today: _dt.date) -> None:
    crel = ch.rel if ch else "sdlc.charter.yaml"
    records = _service_records(repo)

    # OP001 — the seven artefacts in a catalogue ---------------------------- #
    if not records:
        rep.add("OP001", "docs/services/", 0,
                "no machine-readable service record or catalogue entry found",
                "Record all seven beside the code, not on a wiki page. The test: can you answer 'who "
                "owns this and what is its SLO?' with a query, for every service?")
    else:
        for doc in records:
            missing = [label for label, pattern in SEVEN_ARTEFACTS if not re.search(pattern, doc.text)]
            if missing:
                rep.add("OP001", doc.rel, 1,
                        f"service record names no {', no '.join(missing)}",
                        "Each row is a link or a 'no' with a date. The value is almost entirely in the "
                        "runbook and the EOL date, the two nobody writes voluntarily.")

    if ch is None:
        return

    # OP002 — SLI shape ------------------------------------------------------ #
    slos = ch.get("reliability.slos")
    if isinstance(slos, list):
        for idx, slo in enumerate(slos):
            if not isinstance(slo, dict):
                continue
            base = f"reliability.slos[{idx}]"
            name = slo.get("name") or f"#{idx}"
            measured = str(slo.get("measured_at", ""))
            if is_blank(measured):
                rep.add("OP002", crel, ch.line(base),
                        f"SLO {snip(name, 30)!r} does not say where the SLI is measured",
                        "Measure as close to the user as you can — the load balancer, not the "
                        "application's view of itself.")
            elif APP_SELF_VIEW_RE.search(measured):
                rep.add("OP002", crel, ch.line(f"{base}.measured_at"),
                        f"SLO {snip(name, 25)!r} is measured at {snip(measured, 40)!r}",
                        "An application measuring itself cannot see the requests that never reached it. "
                        "Move the measurement to the load balancer or the edge.")
            if slo.get("rolling") is not True:
                rep.add("OP002", crel, ch.line(f"{base}.rolling"),
                        f"SLO {snip(name, 30)!r} does not use a rolling window",
                        "Use a rolling 28-day window, or the budget resets on the first of the month "
                        "and behaviour resets with it.")
            exclusions = slo.get("exclusions")
            if exclusions is None or not str(exclusions).strip():
                rep.add("OP002", crel, ch.line(f"{base}.exclusions"),
                        f"SLO {snip(name, 30)!r} writes down no exclusions",
                        "Exclude nothing without writing down why. Write 'none' if there are none — "
                        "excluding 'planned maintenance' quietly excludes the outages.")

            # OP003 — measured, not aspirational ----------------------------- #
            if slo.get("derived_from_measurement") is not True or is_blank(slo.get("measured_baseline")):
                rep.add("OP003", crel, ch.line(base),
                        f"SLO {snip(name, 30)!r} records no measured baseline it was derived from",
                        "Measure the current level, then set the target slightly better. The "
                        "aspirational SLO burns its budget in week one and everybody learns to ignore it.")
            objective = slo.get("objective")
            if isinstance(objective, float) and objective >= 0.9999:
                rep.add("OP003", crel, ch.line(f"{base}.objective"),
                        f"SLO {snip(name, 25)!r} targets {objective}, which leaves minutes of budget a month",
                        "Raise it later, with the work that earns it. You have one chance to make a "
                        "reliability target mean something.")

    # OP004 / OP005 — error-budget policy ----------------------------------- #
    policy = ch.get("reliability.error_budget_policy")
    if not isinstance(policy, dict) or is_blank(policy.get("exhausted")):
        rep.add("OP004", crel, ch.line("reliability.error_budget_policy"),
                "no written policy says what stops when the error budget is gone",
                "An SLO with no consequence is a dashboard. Agree the rule in advance, in writing, "
                "while nothing is on fire — agreeing it during a breach is negotiation, and delivery "
                "always wins a negotiation.")
    elif not re.search(r"(?i)stop|halt|freeze|pause", str(policy.get("exhausted"))):
        rep.add("OP004", crel, ch.line("reliability.error_budget_policy.exhausted"),
                f"the exhausted-budget rule does not stop anything: "
                f"{snip(policy.get('exhausted'), 55)!r}",
                "Feature work stops until the budget recovers. Only R0 fixes, security patches and "
                "reliability work ship.")
    if isinstance(policy, dict):
        enforced = policy.get("last_enforced")
        if is_blank(enforced) or str(enforced).strip().lower() in ("never", "not yet"):
            rep.add("OP005", crel, ch.line("reliability.error_budget_policy"),
                    "the error-budget policy has never been enforced",
                    "Has it ever actually stopped feature work, or is it a dashboard with a paragraph? "
                    "A budget never spent is also a finding: it means you are over-investing in "
                    "reliability and under-shipping.")

    # OP006 — alerts and runbooks -------------------------------------------- #
    alert_dir = ch.get("reliability.alerting.alert_definitions")
    if ch.get("reliability.alerting.runbook_in_alert_payload") is not True:
        rep.add("OP006", crel, ch.line("reliability.alerting.runbook_in_alert_payload"),
                "runbooks are not linked from the alert payload",
                "Link the runbook from the alert payload, not from a wiki index. If the response is "
                "'wait and see', it was not a page.")
    if alert_dir and repo.exists(alert_dir):
        for rel_path in repo.files_in(alert_dir) or [str(alert_dir)]:
            doc = repo.doc(rel_path)
            if not doc:
                continue
            alerts = re.findall(r"(?im)^\s*-?\s*(?:alert|name)\s*:\s*(\S.*)$", doc.text)
            if alerts and not re.search(r"(?i)runbook", doc.text):
                rep.add("OP006", rel_path, 1,
                        f"{len(alerts)} alert rule(s) here link no runbook",
                        "Every page is actionable and has a runbook. An alert nobody acts on is "
                        "deleted — not silenced, not routed to a channel nobody reads.")

    # OP007 — alert review cadence ------------------------------------------ #
    cadence = ch.get("reliability.alerting.review_cadence")
    if is_blank(cadence):
        rep.add("OP007", crel, ch.line("reliability.alerting"),
                "no cadence is declared for reviewing alert actionability",
                "Monthly is enough: for each rule, how many fired, how many were actioned, how many "
                "were false. Anything below ~50% actionable is repaired or removed.")
    floor = ch.get("reliability.alerting.actionability_floor_percent")
    if not isinstance(floor, int) or isinstance(floor, bool):
        rep.add("OP007", crel, ch.line("reliability.alerting"),
                "no actionability floor is declared for alert rules",
                "Without a threshold the review has no verdict. A rule evaluated every minute with a "
                "0.1% false rate produces about 1.4 false pages a day — over 500 a year, from one rule.")
    last = as_date(ch.get("reliability.alerting.last_reviewed"))
    if last and days_between(today, last) > 120:
        rep.add("OP007", crel, ch.line("reliability.alerting.last_reviewed"),
                f"alerts were last reviewed {days_between(today, last)} days ago",
                "A muted alert is a control you still believe you have.")

    # OP008 — deploy and flag markers ---------------------------------------- #
    for field_name, label in (("deploy_markers_on_dashboards", "deploy"),
                              ("flag_change_markers_on_dashboards", "flag-change")):
        if ch.get(f"reliability.alerting.{field_name}") is not True:
            rep.add("OP008", crel, ch.line(f"reliability.alerting.{field_name}"),
                    f"{label} markers are not on the primary dashboards",
                    "The first question in every incident is 'what changed?'. This is the cheapest "
                    "possible answer.")

    # OP009 — logs ------------------------------------------------------------ #
    if ch.get("reliability.observability.correlation_ids") is not True:
        rep.add("OP009", crel, ch.line("reliability.observability"),
                "logs are not declared to carry a correlation id",
                "Every line carries the correlation id from the trace context, so a customer "
                "complaint becomes a query rather than an investigation.")
    if ch.get("reliability.observability.no_personal_data_in_logs") is not True:
        rep.add("OP009", crel, ch.line("reliability.observability"),
                "the charter does not assert that logs hold no secrets or personal data",
                "No secrets and no personal data in logs, ever. Enforce with a redaction layer and a "
                "CI check, because the leak is always in an exception handler someone added at 02:00.")
    for rel_path in sorted(repo.paths):
        if Path(rel_path).suffix.lower() not in {".py", ".js", ".ts", ".go", ".rb", ".java", ".rs"}:
            continue
        doc = repo.doc(rel_path)
        if not doc:
            continue
        for no, line in enumerate(doc.lines, start=1):
            if LOG_SECRET_RE.search(line) and not SECRET_ALLOW_RE.search(line):
                rep.add("OP009", rel_path, no,
                        f"a log statement writes a sensitive field: {snip(line, 55)!r}",
                        "Redact at the logging layer, not at each call site. A field that reaches one "
                        "log line reaches every copy of that log.",
                        note="Checked as a FACT: read from the source.")

    # OP010 — cardinality ------------------------------------------------------ #
    if ch.get("reliability.observability.metric_labels_bounded") is not True:
        rep.add("OP010", crel, ch.line("reliability.observability"),
                "metric labels are not declared to be bounded sets",
                "A label with unbounded values — customer id, invoice id, a URL with an id in the path "
                "— multiplies time series until the backend falls over or the bill does. Identifiers "
                "belong on traces and logs.")

    # OP011 — on-call -------------------------------------------------------- #
    oncall = ch.get("reliability.oncall")
    if not isinstance(oncall, dict):
        rep.add("OP011", crel, ch.line("reliability"),
                "no on-call rotation is declared",
                "A page that reaches nobody is not an alert. Name the rotation, its second tier and "
                "its compensation.")
    else:
        size = oncall.get("rotation_size")
        if isinstance(size, int) and not isinstance(size, bool) and size < 6:
            rep.add("OP011", crel, ch.line("reliability.oncall.rotation_size"),
                    f"the on-call rotation is {size} people",
                    "At least six. Fewer and the cycle is punishing, and one absence breaks it. An "
                    "unsustainable rotation is an organisational defect that no tooling fixes.")
        for name, why in (("second_tier", "a second tier that is actually used"),
                          ("compensation", "compensation that is real — time off in lieu or payment"),
                          ("written_handover", "a written handover artefact")):
            if is_blank(oncall.get(name)):
                rep.add("OP011", crel, ch.line(f"reliability.oncall.{name}"),
                        f"the rotation declares no {name.replace('_', ' ')}",
                        f"A sustainable rotation needs {why}. Handover by memory is how a "
                        "known-degraded dependency becomes a surprise outage six hours later.")

    # OP012 — incident roles --------------------------------------------------- #
    roles = ch.get("reliability.incidents.roles_separate_at_sev1")
    if not isinstance(roles, list) or len(roles) < 3:
        rep.add("OP012", crel, ch.line("reliability.incidents"),
                f"fewer than three incident roles are named for Sev 1 ({snip(roles, 45)!r})",
                "Incident commander, communications lead, operations lead — and on a Sev 1 they are "
                "three different people.")
    if ch.get("reliability.incidents.ic_does_not_debug") is not True:
        rep.add("OP012", crel, ch.line("reliability.incidents"),
                "the charter does not assert that the incident commander stays out of the debugging",
                "The moment the commander is head down in a stack trace, nobody tracks who is doing "
                "what and nobody decides whether to roll back.")

    # OP013 — post-incident reviews -------------------------------------------- #
    pm_dir = ch.get("reliability.incidents.postmortem_dir")
    required = ch.get("reliability.incidents.postmortem_required_fields")
    if isinstance(required, list):
        lowered = " ".join(str(f).lower() for f in required)
        for label, _ in POSTMORTEM_FIELDS:
            probe = label.split()[-1] if label != "what was luck" else "luck"
            if probe not in lowered:
                rep.add("OP013", crel, ch.line("reliability.incidents.postmortem_required_fields"),
                        f"post-incident reviews do not require a {label!r} field",
                        "Five fields that matter, and 'what was luck' is the one nobody writes: it "
                        "names the gap the same incident at a worse hour would have exposed.")
    if pm_dir and repo.exists(pm_dir):
        reviews = [p for p in repo.files_in(pm_dir) if p.endswith(".md")]
        for rel_path in reviews:
            doc = repo.doc(rel_path)
            if not doc:
                continue
            missing = [label for label, pattern in POSTMORTEM_FIELDS if not re.search(pattern, doc.text)]
            if missing:
                rep.add("OP013", rel_path, 1,
                        f"post-incident review has no {', no '.join(missing)}",
                        "A post-incident review changes something, or it did not happen. "
                        "assets/POSTMORTEM.template.md carries the five fields.",
                        note="Checked as a FACT: the review file was read.")
            if not re.search(r"(?i)\bowner\b", doc.text) or not re.search(r"\b20\d\d-\d\d-\d\d\b", doc.text):
                rep.add("OP013", rel_path, 1,
                        "post-incident actions carry no owner or no date",
                        "An action item without an owner and a date is a wish. The review is not "
                        "complete until each action exists in the backlog with an id.",
                        note="Checked as a FACT: the review file was read.")

    # OP014 — overdue actions --------------------------------------------------- #
    overdue = ch.get("reliability.incidents.action_overdue_percent")
    if not isinstance(overdue, int) or isinstance(overdue, bool):
        rep.add("OP014", crel, ch.line("reliability.incidents"),
                "the share of overdue incident actions is not measured",
                "Track completion rate as a metric. A team whose incident actions are 60% overdue is "
                "not learning, it is writing documents.")
    elif overdue > 40:
        rep.add("OP014", crel, ch.line("reliability.incidents.action_overdue_percent"),
                f"{overdue}% of incident actions are overdue",
                "An overdue action escalates to the accountable owner rather than being silently "
                "re-dated. Above about 40% the loop is not closing.")
    if is_blank(ch.get("reliability.incidents.action_overdue_escalates_to")):
        rep.add("OP014", crel, ch.line("reliability.incidents"),
                "overdue incident actions escalate to nobody",
                "Name the accountable owner the overdue list goes to.")

    # OP015 — support and EOL per service ---------------------------------------- #
    for doc in records:
        if not re.search(r"\b20\d\d-\d\d-\d\d\b", doc.text):
            rep.add("OP015", doc.rel, 1,
                    "service record carries no dated support period or end-of-life date",
                    "Support and end-of-life dates are declared before the first release, not when "
                    "someone wants the service gone.",
                    note="Checked as a FACT: the service record was read.")

    # OP016 — disposal records ---------------------------------------------------- #
    disposal_dir = ch.get("compliance.disposal_record_dir")
    if ch.get("support.disposal_record_required") is not True:
        rep.add("OP016", crel, ch.line("support"),
                "the charter does not require a disposal record per retired service",
                "Without it you cannot answer an erasure request or an audit about a system that no "
                "longer exists — and both questions will be asked.")
    elif is_blank(disposal_dir):
        rep.add("OP016", crel, ch.line("compliance"),
                "no location is declared for disposal records",
                "Record what was deleted, what was retained and under which obligation, when, by "
                "whom, and verified how.")


# --------------------------------------------------------------------------- #
# metrics — MX001-MX009 (references/metrics.md §11)
# --------------------------------------------------------------------------- #


def check_metrics(ch: Optional[Charter], repo: Repo, rep: Report, today: _dt.date) -> None:
    if ch is None:
        return
    crel = ch.rel
    tracked = ch.get("metrics.tracked")
    tracked = tracked if isinstance(tracked, list) else []
    by_name = {str(m.get("name", "")).strip().lower(): m for m in tracked if isinstance(m, dict)}

    # MX001 — the balance rule ---------------------------------------------- #
    dimensions = {str(m.get("dimension", "")) for m in tracked if isinstance(m, dict)}
    if tracked and "instability" not in dimensions:
        rep.add("MX001", crel, ch.line("metrics.tracked"),
                "no tracked metric carries the 'instability' dimension",
                "Throughput and stability metrics are always read as a pair. An intervention that "
                "improves one while silently degrading the other has not improved anything.")
    for idx, metric in enumerate(tracked):
        if not isinstance(metric, dict):
            continue
        base = f"metrics.tracked[{idx}]"
        name = metric.get("name") or f"#{idx}"
        pair = str(metric.get("pair", "")).strip()
        if is_blank(pair):
            rep.add("MX001", crel, ch.line(base),
                    f"metric {snip(name, 35)!r} names no pair",
                    "Every reported figure carries its pair, on the same chart, over the same window. "
                    "Deployment frequency alone is trivially gameable.")
        elif str(metric.get("dimension", "")) == "throughput":
            partner = by_name.get(pair.lower())
            if partner is not None and str(partner.get("dimension", "")) == "throughput":
                rep.add("MX001", crel, ch.line(f"{base}.pair"),
                        f"throughput metric {snip(name, 30)!r} is paired with {snip(pair, 30)!r}, "
                        "another throughput metric",
                        "Pair every speed with its quality. Deployment frequency pairs with change "
                        "fail rate, not with lead time.")

    # MX002 — lead-time boundaries ------------------------------------------ #
    starts = str(ch.get("metrics.lead_time_starts_at", "")).lower()
    ends = str(ch.get("metrics.lead_time_ends_at", "")).lower()
    if starts and "first commit" not in starts:
        rep.add("MX002", crel, ch.line("metrics.lead_time_starts_at"),
                f"lead time starts at {snip(starts, 45)!r}",
                "It starts at the first commit on the branch — not ticket creation and not PR open. "
                "Starting the clock at PR open is how lead time gets gamed.")
    if ends and not re.search(r"production|serving|live traffic", ends):
        rep.add("MX002", crel, ch.line("metrics.lead_time_ends_at"),
                f"lead time ends at {snip(ends, 45)!r}",
                "It ends when the change is serving production traffic, not when it is merged or "
                "published.")

    # MX003 — measurement as code -------------------------------------------- #
    queries_dir = ch.get("metrics.queries_dir")
    if queries_dir and not repo.exists(queries_dir):
        rep.add("MX003", crel, ch.line("metrics.queries_dir"),
                f"metrics.queries_dir {snip(queries_dir, 40)!r} is not in the repository",
                "A metric nobody can reproduce from raw data is a rumour. Not a dashboard someone "
                "configured once, and not a spreadsheet.",
                note="The CLAIM was read from the charter; the ABSENCE is a fact about the repository.")
    for idx, metric in enumerate(tracked):
        if not isinstance(metric, dict):
            continue
        name = metric.get("name") or f"#{idx}"
        query = metric.get("query")
        if is_blank(query):
            rep.add("MX003", crel, ch.line(f"metrics.tracked[{idx}]"),
                    f"metric {snip(name, 35)!r} has no query in version control",
                    "Every number a team quotes must have a query anyone can run against the source "
                    "system and get the same answer.")
        elif looks_like_path(query) and not repo.exists(query):
            rep.add("MX003", crel, ch.line(f"metrics.tracked[{idx}].query"),
                    f"metric {snip(name, 25)!r} names query {snip(query, 40)!r}, which does not exist",
                    "Store the query's output with its inputs, so a number quoted three months ago "
                    "can be re-derived rather than defended.",
                    note="The CLAIM was read from the charter; the ABSENCE is a fact about the repository.")

    # MX004 — percentiles, not means ------------------------------------------ #
    durations = str(ch.get("metrics.durations_as", "")).lower()
    if durations and (re.search(r"\bmean\b|\baverage\b", durations)
                      or not re.search(r"percentile|\bp50\b|\bp90\b|\bp95\b|\bp99\b|median", durations)):
        rep.add("MX004", crel, ch.line("metrics.durations_as"),
                f"durations are reported as {snip(durations, 45)!r}",
                "A '2-hour MTTR' is routinely a 20-minute median with a 14-hour tail, and it is the "
                "tail that customers and regulators care about. Report p50 and p90, with n.")

    # MX005 — a perception measure ---------------------------------------------- #
    perception = [m for m in tracked if isinstance(m, dict) and str(m.get("dimension", "")) == "perception"]
    if not perception:
        rep.add("MX005", crel, ch.line("metrics.tracked"),
                "no tracked measure carries the 'perception' dimension",
                "At least one dimension must be a perception measure from a survey, because the "
                "others cannot see friction. No system of record contains 'staging is broken twice a "
                "week so I batch my changes'.")
    else:
        for metric in perception:
            if is_blank(metric.get("instrument")):
                rep.add("MX005", crel, ch.line("metrics.tracked"),
                        f"perception metric {snip(metric.get('name'), 35)!r} names no instrument",
                        "Ask four or five questions, quarterly, with the same wording each time so "
                        "the trend is readable.")

    # MX006 — failure rate by risk class ----------------------------------------- #
    if ch.get("metrics.change_failure_by_risk_class") is not True:
        rep.add("MX006", crel, ch.line("metrics"),
                "change failure rate is not cross-tabulated by risk class",
                "The cross-tabulation nobody produces and everybody needs. If R1 changes fail as "
                "often as R3 changes, the risk classification is decorative and the ceremony it "
                "drives is misallocated.")

    # MX007 — AI authorship measures ----------------------------------------------- #
    if ch.get("ai.agents_in_use") is not False:
        declared = ch.get("metrics.ai_authorship_tracked")
        declared_text = " ".join(str(d).lower() for d in declared) if isinstance(declared, list) else ""
        for probe, label in (("share", "share of changes by authorship class"),
                             ("review", "review time by class"),
                             ("failure", "change failure rate by class"),
                             ("rework", "rework rate by class")):
            if probe not in declared_text:
                rep.add("MX007", crel, ch.line("metrics"),
                        f"AI-authorship measurement does not track {label}",
                        "All four, or you cannot tell whether agent autonomy is helping, and every "
                        "argument about it is anecdote against anecdote.")
    if ch.get("metrics.ai_acceptance_rate_used_as_target") is True:
        rep.add("MX007", crel, ch.line("metrics.ai_acceptance_rate_used_as_target"),
                "AI acceptance rate is used as a success metric",
                "It counts suggestions taken, which is an input, not an outcome; it is maximised by "
                "accepting more and scrutinising less, which is exactly the behaviour L17 bounds.")

    # MX008 — individual metrics ------------------------------------------------------ #
    if ch.get("metrics.individual_productivity_metrics_published") is True:
        rep.add("MX008", crel, ch.line("metrics.individual_productivity_metrics_published"),
                "individual-level productivity metrics are published",
                "An individual's measured output is dominated by system factors they do not control, "
                "so the number mostly measures the system while appearing to measure the person. "
                "The team is the smallest honest unit of delivery measurement.")

    # MX009 — every metric names its decision -------------------------------------------- #
    for idx, metric in enumerate(tracked):
        if not isinstance(metric, dict):
            continue
        if is_blank(metric.get("decision")):
            rep.add("MX009", crel, ch.line(f"metrics.tracked[{idx}]"),
                    f"metric {snip(metric.get('name'), 35)!r} names no decision it may drive",
                    "Every metric names in advance the decision it is allowed to drive; a metric that "
                    "may drive anything drives blame. One that has driven nothing in a year is deleted.")


# --------------------------------------------------------------------------- #
# security — SEC001-SEC014 (references/security.md §10)
# --------------------------------------------------------------------------- #

ASVS_L3_DATA_RE = re.compile(r"(?i)payment credential|card(holder)? data|\bpan\b|auth(entication)? secret|"
                             r"funds movement|money movement|private key|credential custody")
ASVS_L2_DATA_RE = re.compile(r"(?i)\bpii\b|personal data|customer name|financial record|invoice|"
                             r"billing identifier|tax identifier|payment reference|health")
PEN_TEST_CADENCE: Dict[str, int] = {"R0": 0, "R1": 0, "R2": 24, "R3": 12, "R4": 12}


def check_security(ch: Optional[Charter], repo: Repo, rep: Report, today: _dt.date, risk: str) -> None:
    crel = ch.rel if ch else "sdlc.charter.yaml"

    # SEC001 — classification and risk class at intake ------------------------ #
    if ch:
        classes = ch.get("security.data_classification")
        if not isinstance(classes, list) or not classes:
            rep.add("SEC001", crel, ch.line("security"),
                    "no data classification is recorded",
                    "Data classification and risk class are decided at Intake, because everything "
                    "downstream — the ASVS level, the threat model, the retention rule — is a "
                    "function of them.")
        if is_blank(ch.get("product.default_risk_class")):
            rep.add("SEC001", crel, ch.line("product"),
                    "no default risk class is recorded for the product",
                    "Assigned at Intake; revisable upward by evidence, never downward by deadline.")
    templates = repo.glob(r"^\.github/ISSUE_TEMPLATE/.+") + repo.glob(r"^\.github/.*template.*\.(md|ya?ml)$")
    if templates:
        combined = " ".join((repo.doc(t).text if repo.doc(t) else "") for t in templates).lower()
        if "risk" not in combined:
            rep.add("SEC001", templates[0], 1,
                    "the intake template asks for no risk class",
                    "A required risk-class field at intake is often the cheapest first gate to "
                    "install (lifecycle-models.md §7).",
                    note="Checked as a FACT: the intake template was read.")
    else:
        rep.add("SEC001", ".github/ISSUE_TEMPLATE/", 0,
                "no intake template exists to capture owner, risk class and traceable origin",
                "L1 becomes mechanical when the form will not submit without them.")

    # SEC002 — secret scanning --------------------------------------------------- #
    hit = _signal(repo, "secret-scan")
    if hit is None:
        rep.add("SEC002", repo.ci_rel, 0,
                "no secret-scanning step found in CI",
                "The secret scan blocks at every risk class: a committed credential is compromised "
                "the instant it is pushed, and a false positive costs a minute.")
    else:
        full_history = bool(re.search(r"fetch-depth:\s*0|--no-git|GIT_DEPTH", " ".join(d.text for d in repo.ci))) \
            or repo.has_file(".gitleaks.toml")
        if not full_history:
            rep.add("SEC002", hit[0], hit[1],
                    f"the secret scan runs without full history: {snip(hit[2], 50)!r}",
                    "Scan on commits, on full history, and in build logs and image layers. A secret "
                    "removed from HEAD is still in the history and still compromised.")

    # SEC003 — secret material in the tree ---------------------------------------- #
    for rel_path in sorted(repo.paths):
        suffix = Path(rel_path).suffix.lower()
        if suffix not in SECRET_SCAN_SUFFIXES and Path(rel_path).name not in ("Dockerfile", "Containerfile"):
            continue
        if "/fixtures/" in rel_path and rel_path.endswith(".md"):
            pass
        doc = repo.doc(rel_path)
        if not doc:
            continue
        for label, pattern in SECRET_PATTERNS:
            for no, line in enumerate(doc.lines, start=1):
                if not re.search(pattern, line):
                    continue
                if SECRET_ALLOW_RE.search(line):
                    continue
                rep.add("SEC003", rel_path, no,
                        f"{label} in the repository: {snip(line, 55)!r}",
                        "Revoke first, not investigate first. A revoked working credential costs an "
                        "outage; an unrevoked one costs a breach. Rewriting git history is cleanup, "
                        "not remediation.")
                break

    # SEC004 — SCA and its SLA ------------------------------------------------------ #
    if _signal(repo, "sca") is None:
        rep.add("SEC004", repo.ci_rel, 0,
                "no software-composition analysis step found in CI",
                "SCA runs from the lockfile in CI and continuously against the SBOM: the artefact "
                "does not change, the world does.")
    if ch and not isinstance(ch.get("supply_chain.vulnerability_sla"), dict):
        rep.add("SEC004", crel, ch.line("supply_chain"),
                "no vulnerability SLA is declared for SCA findings",
                "Triage by reachability, not CVSS alone, and give each class a triage clock and a "
                "fix clock. A scanner whose findings nobody triages is worse than no scanner.")

    if ch is None:
        return

    # SEC005 — ASVS level vs data classification -------------------------------------- #
    classes = ch.get("security.data_classification")
    declared = str(ch.get("security.asvs_level", ""))
    if isinstance(classes, list) and classes and declared:
        blob = " ".join(str(c) for c in classes)
        needed = "ASVS L3" if ASVS_L3_DATA_RE.search(blob) else (
            "ASVS L2" if ASVS_L2_DATA_RE.search(blob) else "ASVS L1")
        order = {"ASVS L1": 1, "ASVS L2": 2, "ASVS L3": 3}
        if order.get(declared, 0) < order[needed]:
            rep.add("SEC005", crel, ch.line("security.asvs_level"),
                    f"{declared!r} is declared but the data classification "
                    f"({snip(blob, 45)!r}) implies {needed}",
                    "The ASVS level is a function of the data classification, not of ambition — not "
                    "L1 because the team is busy, not L3 because someone wants to feel rigorous.")
    if is_blank(ch.get("security.asvs_rationale")):
        rep.add("SEC005", crel, ch.line("security"),
                "the ASVS level carries no written rationale",
                "A level chosen and never justified becomes a claim in a customer questionnaire that "
                "nobody can evidence.")

    # SEC006 — threat model ------------------------------------------------------------- #
    tm = ch.get("security.threat_model")
    if is_blank(tm):
        rep.add("SEC006", crel, ch.line("security"),
                "no threat model is declared",
                "A threat model costs half a day and an unmodelled trust boundary costs a rewrite.")
    elif repo.exists(tm):
        doc = repo.doc(str(tm).strip("/"))
        if doc and not re.search(r"(?i)\bowner\b|\baccepted by\b|\bexpiry\b", doc.text):
            rep.add("SEC006", doc.rel, 1,
                    "threat model names no owner for its accepted risks",
                    "The output is a list of accepted risks and mitigations, each with a named owner "
                    "and either a task ID or an expiry — not a diagram. A threat model that produces "
                    "only a diagram has produced documentation.",
                    note="Checked as a FACT: the threat model was read.")
    reviewed = as_date(ch.get("security.threat_model_last_reviewed"))
    if reviewed is None:
        rep.add("SEC006", crel, ch.line("security"),
                "the threat model has no review date",
                "Re-run triggers: a new trust boundary, a new data class, a new external integration, "
                "an authn/authz change, a tenancy change, or an incident in this service.")
    elif days_between(today, reviewed) > 400:
        rep.add("SEC006", crel, ch.line("security.threat_model_last_reviewed"),
                f"the threat model was last reviewed {days_between(today, reviewed)} days ago",
                "Calendar-driven re-runs produce theatre; trigger-driven ones produce findings. But "
                "a model older than a year has almost certainly missed a trigger.")

    # SEC007 — object-level authorisation tests ------------------------------------------ #
    authz = ch.get("security.object_level_authz_tests")
    if is_blank(authz):
        rep.add("SEC007", crel, ch.line("security"),
                "no object-level authorisation tests are declared",
                "Authorisation is checked at the object, not at the route. Broken object-level "
                "authorisation is the single most common serious finding in billing systems.")
    elif not repo.exists(authz):
        rep.add("SEC007", crel, ch.line("security.object_level_authz_tests"),
                f"object-level authorisation tests are declared at {snip(authz, 40)!r}, which does not exist",
                "At least one test per protected resource, asserting that THIS principal may read "
                "THAT object.",
                note="The CLAIM was read from the charter; the ABSENCE is a fact about the repository.")

    # SEC008 — IaC and image scanning ------------------------------------------------------ #
    for key, label in (("iac-scan", "IaC scanning"), ("image-scan", "container image scanning")):
        found = _signal(repo, key)
        if found is None:
            rep.add("SEC008", repo.ci_rel, 0,
                    f"no {label} step found in CI",
                    "IaC scanning gates on a defined critical rule set; image scanning blocks on "
                    "critical-and-fixable and warns otherwise.")
        else:
            soft = _non_blocking(repo, key)
            if soft:
                rep.add("SEC008", soft[0], soft[1],
                        f"{label} is non-blocking: {snip(soft[2], 50)!r}",
                        "Public buckets, permissive security groups and over-broad IAM are exactly "
                        "the rule set that should block.")

    # SEC009 — security alerts and runbooks -------------------------------------------------- #
    sec_runbooks = ch.get("security.security_alerts_runbook_dir")
    if is_blank(sec_runbooks):
        rep.add("SEC009", crel, ch.line("security"),
                "no runbook location is declared for security alerts",
                "The minimum signal set — authentication failures, authorisation denials, privilege "
                "changes, secret-manager access, unexpected egress, admin-path use — each needs an "
                "alert with a runbook, or it is a dashboard nobody opens.")
    elif not repo.files_in(sec_runbooks):
        rep.add("SEC009", crel, ch.line("security.security_alerts_runbook_dir"),
                f"the security runbook directory {snip(sec_runbooks, 40)!r} is empty or absent",
                "Write one runbook per signal before the signal fires.",
                note="The CLAIM was read from the charter; the ABSENCE is a fact about the repository.")

    # SEC010 — ASVS verification record -------------------------------------------------------- #
    record = ch.get("security.asvs_verification_record")
    verified = as_date(ch.get("security.asvs_verified_on"))
    if is_blank(record):
        rep.add("SEC010", crel, ch.line("security"),
                "no ASVS verification record is declared",
                "A level chosen and never verified is worse than none. Verify against the declared "
                "level and date the record.")
    if verified is None:
        rep.add("SEC010", crel, ch.line("security"),
                "the ASVS verification carries no date",
                "Dated this release cycle, or the level is a claim rather than a record.")
    elif days_between(today, verified) > 400:
        rep.add("SEC010", crel, ch.line("security.asvs_verified_on"),
                f"the ASVS verification is {days_between(today, verified)} days old",
                "Re-verify each release cycle; a year-old record does not describe what you ship now.")

    # SEC011 — penetration testing cadence -------------------------------------------------------- #
    required_months = PEN_TEST_CADENCE.get(risk, 24)
    declared_months = ch.get("security.pen_test_cadence_months")
    if required_months:
        if not isinstance(declared_months, int) or isinstance(declared_months, bool) \
                or declared_months > required_months:
            rep.add("SEC011", crel, ch.line("security.pen_test_cadence_months"),
                    f"pen-test cadence is {snip(declared_months, 20)!r} months; {risk} requires "
                    f"no more than {required_months}",
                    "A pen test is a check on your controls, not a substitute for them. Book it after "
                    "the threat model and the ASVS verification, never instead of them.")
        last = as_date(ch.get("security.pen_test_last"))
        if last is None:
            rep.add("SEC011", crel, ch.line("security"),
                    "no penetration test date is recorded",
                    "Scope it with credentials at every privilege level and ask explicitly for "
                    "object-level authorisation testing across tenants.")
        elif days_between(today, last) > required_months * 31:
            rep.add("SEC011", crel, ch.line("security.pen_test_last"),
                    f"the last penetration test was {days_between(today, last)} days ago, "
                    f"outside the {required_months}-month cadence for {risk}",
                    "Every finding becomes a tracked item with an owner and a severity SLA; every "
                    "accepted finding becomes a risk-register entry with an accepter and an expiry.")

    # SEC012 — security.txt ------------------------------------------------------------------------ #
    if repo.security_txt is None:
        rep.add("SEC012", ".well-known/security.txt", 0,
                "no security.txt published",
                "RFC 9116, with at minimum Contact: and Expires:. Make it trivially easy for a "
                "researcher to tell you, because the alternative is a tweet.")
    else:
        text = repo.security_txt.text
        if not re.search(r"(?im)^\s*Contact\s*:", text):
            rep.add("SEC012", repo.security_txt.rel, 1,
                    "security.txt carries no Contact: field",
                    "A monitored intake address that is not one person's inbox, with an "
                    "acknowledgement SLA of three working days.")
        expires = re.search(r"(?im)^\s*Expires\s*:\s*(\S+)", text)
        if not expires:
            rep.add("SEC012", repo.security_txt.rel, 1,
                    "security.txt carries no Expires: field",
                    "RFC 9116 requires it. An unexpired file is the signal that the address is still "
                    "monitored.")
        else:
            stamp = as_date(expires.group(1)[:10])
            if stamp and stamp < today:
                rep.add("SEC012", repo.security_txt.rel, 1,
                        f"security.txt expired on {stamp.isoformat()}",
                        "An expired security.txt tells a researcher the address is abandoned.")

    # SEC013 — fuzzing ---------------------------------------------------------------------------- #
    scanners = ch.get("security.scanners")
    scanner_list = [str(s).lower() for s in scanners] if isinstance(scanners, list) else []
    if "fuzzing" not in scanner_list:
        rep.add("SEC013", crel, ch.line("security.scanners"),
                "fuzzing is not in the declared scanner set",
                "Anything accepting a file format, a bank statement, a remittance advice or an "
                "external webhook payload is a fuzzing target, and most billing platforms have three "
                "and fuzz none.")
    elif _signal(repo, "fuzz") is None and not repo.has_dir("fuzz"):
        rep.add("SEC013", repo.ci_rel, 0,
                "the charter declares fuzzing but no fuzz target or fuzzing job exists",
                "Continuous, out of band, with a seed corpus from real inputs. A crash is a defect, "
                "not a finding.",
                note="The CLAIM was read from the charter; the ABSENCE is a fact about the repository.")

    # SEC014 — independent review of the threat model ----------------------------------------------- #
    if ch.get("security.threat_model_independently_reviewed") is not True:
        rep.add("SEC014", crel, ch.line("security"),
                "the threat model has no recorded independent review",
                "At R4 the model itself is independently reviewed and the sign-off recorded. Nobody "
                "reviews their own threat model at this class.")


# --------------------------------------------------------------------------- #
# supply — SC001-SC010 (references/supply-chain.md §8)
# --------------------------------------------------------------------------- #

USES_RE = re.compile(r"^(\s*-?\s*uses:\s*)([^\s#]+)(.*)$")
FLOATING_REF_RE = re.compile(r"@(main|master|HEAD|latest|develop|trunk)$", re.I)
MAJOR_REF_RE = re.compile(r"@v\d+$")
VERSION_COMMENT_RE = re.compile(r"#.*(v?\d+\.\d+(\.\d+)?|verified|pinned|sha256|[0-9a-f]{40})", re.I)


def check_supply(ch: Optional[Charter], repo: Repo, rep: Report, today: _dt.date) -> None:
    crel = ch.rel if ch else "sdlc.charter.yaml"

    # SC001 / SC002 / SC003 — the three artefacts --------------------------- #
    for check, key, label, why in (
        ("SC001", "sbom", "SBOM",
         "Generate at build time from the graph the build actually resolved, attach it to the "
         "digest, and sign it the same way as the provenance. A post-build scan misses vendored "
         "code, static linking and renamed files."),
        ("SC002", "provenance", "provenance attestation",
         "Provenance identifies the output by cryptographic digest and describes how it was "
         "produced. Provenance you generate and never publish satisfies nothing."),
        ("SC003", "signature", "signing",
         "Keyless signing means no long-lived key to steal: an OIDC identity gets an ephemeral "
         "certificate, signs, and the certificate lands in a transparency log."),
    ):
        if _signal(repo, key) is None:
            rep.add(check, repo.ci_rel, 0,
                    f"no {label} step found anywhere in CI", why)

    # SC004 — verification in the deployment path --------------------------- #
    verify = _signal(repo, "verify")
    if verify is None:
        rep.add("SC004", repo.ci_rel, 0,
                "nothing in the repository verifies provenance before an artefact runs",
                "An attestation nobody checks is a build artefact with extra steps. The check must "
                "live in the deployment path, not a nightly job, and it must fail closed. Verifying "
                "means asserting the subject digest, the signer identity, the builder id AND the "
                "external parameters — skip the last and anyone who can open a pull request can "
                "produce provenance that passes.")
    if ch and str(ch.get("supply_chain.provenance_verified_at", "")) == "none":
        rep.add("SC004", crel, ch.line("supply_chain.provenance_verified_at"),
                "charter declares provenance is never verified",
                "Every other control is decoration until the deploy path refuses an unverified "
                "artefact. Roll out Audit, read the violations, fix the legitimate ones, then Enforce.")

    # SC005 — lockfile and frozen install ------------------------------------ #
    present = [name for name in LOCKFILES if repo.has_file(name) or repo.glob(rf"(^|/){re.escape(name)}$")]
    if not present:
        rep.add("SC005", ".", 0,
                "no committed lockfile for any supported ecosystem",
                "An unlocked build is not reproducible and cannot be attested. Commit the lockfile "
                "and install frozen: npm ci, pip install --require-hashes, cargo --locked.")
    elif repo.ci and _signal(repo, "frozen") is None:
        rep.add("SC005", repo.ci_rel, 0,
                f"lockfile {present[0]!r} is committed but no CI step installs frozen",
                "The lockfile is only authoritative if the install refuses to resolve around it.")

    # SC006 — pinning --------------------------------------------------------- #
    for doc in repo.workflows:
        for no, line in enumerate(doc.lines, start=1):
            match = USES_RE.match(line)
            if not match:
                continue
            ref = match.group(2).strip("\"'")
            trailer = match.group(3) or ""
            if ref.startswith("./") or ref.startswith("docker://"):
                continue
            if FLOATING_REF_RE.search(ref):
                rep.add("SC006", doc.rel, no,
                        f"action is pinned to a floating ref: {snip(ref, 50)!r}",
                        "A branch ref is whatever the action's maintainer pushed this morning. Pin to "
                        "a release tag with the resolved version in a comment, or to a commit SHA.")
            elif "@" not in ref:
                rep.add("SC006", doc.rel, no,
                        f"action reference carries no version at all: {snip(ref, 50)!r}",
                        "Every third-party action reference names a version.")
            elif MAJOR_REF_RE.search(ref) and not VERSION_COMMENT_RE.search(trailer):
                rep.add("SC006", doc.rel, no,
                        f"action {snip(ref, 45)!r} is pinned to a mutable major tag with no "
                        "recorded version",
                        "A major tag moves. references/build-pipeline.md §9 keeps them readable by "
                        "recording the exact version in a trailing comment "
                        "(`uses: actions/cache@v6  # v6.1.0, verified September 2026`); without that "
                        "comment nobody can say what ran.",
                        sev="warn")

    # SC007 — dependency-update automation ------------------------------------- #
    automation = bool(repo.has_file(".github/dependabot.yml") or repo.has_file(".github/dependabot.yaml")
                      or repo.has_file("renovate.json") or repo.has_file("renovate.json5")
                      or repo.has_file(".renovaterc") or repo.has_file(".renovaterc.json")
                      or repo.has_file(".github/renovate.json"))
    if not automation:
        rep.add("SC007", ".github/", 0,
                "no dependency-update automation is configured",
                "Staleness is a defect class: track the age of the dependency set as a number. "
                "Weekly PRs grouped by ecosystem are usually right — but never batch a security "
                "update with a routine one, because it must be separately revertable.")
    if ch and str(ch.get("supply_chain.dependency_update_automation", "")) == "none":
        rep.add("SC007", crel, ch.line("supply_chain.dependency_update_automation"),
                "charter declares no dependency-update automation",
                "'We cannot upgrade' is the finding, not the excuse.")

    # SC008 — licence allowlist -------------------------------------------------- #
    policy = ch.get("supply_chain.licence_policy") if ch else None
    policy_files = repo.glob(r"(?i)(^|/)(licen[cs]es?\.(allow|txt|yml|yaml|json)|"
                             r"\.licen[cs]e-?(policy|allowlist).*|allowed-licen[cs]es.*)$")
    if is_blank(policy) and not policy_files:
        rep.add("SC008", "policy/", 0,
                "no licence allowlist exists in the repository",
                "Licences are an allowlist, enforced in CI, with an exceptions file naming an owner "
                "and an expiry. A denylist silently admits everything nobody thought of.")
    elif policy and not repo.exists(policy) and not policy_files:
        rep.add("SC008", crel, ch.line("supply_chain.licence_policy"),
                f"licence policy is declared at {snip(policy, 40)!r}, which does not exist",
                "Point it at the allowlist the CI step actually reads.",
                note="The CLAIM was read from the charter; the ABSENCE is a fact about the repository.")
    if repo.ci and _signal(repo, "licence") is None:
        rep.add("SC008", repo.ci_rel, 0,
                "no licence check runs in CI",
                "The real exposure is usually not generated code — it is dependencies an agent added "
                "whose licences nobody checked. The CI allowlist handles it.")

    # SC009 — VEX ------------------------------------------------------------------ #
    if ch:
        vex_format = str(ch.get("supply_chain.vex_format", "none"))
        if vex_format == "none":
            rep.add("SC009", crel, ch.line("supply_chain"),
                    "no VEX format is declared for triage decisions",
                    "A triage decision living in a ticket comment is not reusable. The same CVE will "
                    "be asked about by four customers and two scanners; emit VEX as an output of the "
                    "triage and the second question costs nothing.")
        elif _signal(repo, "vex") is None and not repo.has_dir("vex"):
            rep.add("SC009", repo.ci_rel, 0,
                    f"charter declares VEX format {vex_format!r} but no VEX document or step exists",
                    "'not_affected' requires a justification, and that justification is what saves "
                    "the sprint you would otherwise spend on an unreachable CVE.",
                    note="The CLAIM was read from the charter; the ABSENCE is a fact about the repository.")

    # SC010 — SLSA level claimed vs evidenced ---------------------------------------- #
    if ch:
        level = str(ch.get("supply_chain.slsa_build_level", ""))
        if level in ("Build L1", "Build L2", "Build L3") and _signal(repo, "provenance") is None:
            rep.add("SC010", crel, ch.line("supply_chain.slsa_build_level"),
                    f"{level} is claimed but no provenance is generated in CI",
                    "Producer obligations apply at every level: choose a platform capable of the "
                    "level you claim, build consistently, and distribute the provenance.",
                    note="The CLAIM was read from the charter; the ABSENCE is a fact about CI.")
        if level == "Build L3":
            hardened = re.search(
                r"(?i)slsa-github-generator|ephemeral|self-hosted.*ephemeral|actions-runner-controller|"
                r"hardened|isolated runner",
                " ".join(d.text for d in repo.ci) if repo.ci else "")
            if not hardened:
                rep.add("SC010", crel, ch.line("supply_chain.slsa_build_level"),
                        "Build L3 is claimed but CI shows no hardened or isolated build platform",
                        "Build L3 means every provenance field is generated in a trusted control "
                        "plane and secret material is unreachable from user-defined build steps. "
                        "A team at Build L2 that enforces verification is safer than a team at "
                        "Build L3 that verifies nothing — claim the rung you are on.",
                        note="The CLAIM was read from the charter; the ABSENCE is a fact about CI.")
        if str(ch.get("supply_chain.provenance_verified_at", "")) == "admission" and _signal(repo, "verify") is None:
            rep.add("SC010", crel, ch.line("supply_chain.provenance_verified_at"),
                    "charter claims verification at admission but no admission policy or verify step "
                    "exists in the repository",
                    "Commit the Kyverno/Gatekeeper policy or the deploy-time verify command so the "
                    "claim is falsifiable.",
                    note="The CLAIM was read from the charter; the ABSENCE is a fact about the repository.")


# --------------------------------------------------------------------------- #
# compliance — CM001-CM006 (references/compliance.md)
# --------------------------------------------------------------------------- #

MANUAL_EVIDENCE_RE = re.compile(
    r"(?i)\b(manual(ly)?|by hand|on request|hand[- ]written|screenshot|engineer|analyst|"
    r"team member|someone|spreadsheet|wiki|word document|when asked|annually by)\b")


def check_compliance(ch: Optional[Charter], repo: Repo, rep: Report, today: _dt.date) -> None:
    crel = ch.rel if ch else "sdlc.charter.yaml"

    # CM005 — a disclosure contact anywhere ---------------------------------- #
    has_contact = bool(
        (repo.security_txt and re.search(r"(?im)^\s*Contact\s*:", repo.security_txt.text))
        or (repo.security_md and re.search(r"(?i)@|https?://|mailto:", repo.security_md.text)))
    if not has_contact:
        rep.add("CM005", "SECURITY.md", 0,
                "no coordinated-disclosure contact in security.txt or SECURITY.md",
                "Researchers will find things. Publish what is in scope, what you promise, what you "
                "ask, and an explicit safe-harbour statement — and route the intake to an address "
                "that is not one person's inbox.")

    if ch is None:
        return

    obligations = ch.get("compliance.obligations")
    obligations = obligations if isinstance(obligations, list) else []

    # CM001 / CM004 — evidence produced by a mechanism, with a retention ------ #
    for idx, row in enumerate(obligations):
        if not isinstance(row, dict):
            continue
        base = f"compliance.obligations[{idx}]"
        name = row.get("id") or f"#{idx}"
        produced = str(row.get("produced_by", ""))
        owner = str(row.get("owner", ""))
        if is_blank(produced):
            rep.add("CM001", crel, ch.line(base),
                    f"obligation {snip(name, 25)!r} does not say what produces its evidence",
                    "The test for any control: who produces the evidence, and would it exist if "
                    "nobody were watching?")
        elif MANUAL_EVIDENCE_RE.search(produced) or (owner and produced.strip() == owner.strip()):
            rep.add("CM001", crel, ch.line(f"{base}.produced_by"),
                    f"obligation {snip(name, 20)!r} evidence is produced by {snip(produced, 45)!r}",
                    "Any control whose evidence is a human writing a document will fail its second "
                    "audit. Name a pipeline job, a platform API or a policy engine.")
        if is_blank(row.get("retention")):
            rep.add("CM004", crel, ch.line(base),
                    f"obligation {snip(name, 25)!r} declares no retention period for its evidence",
                    "An SBOM you deleted is an obligation you cannot discharge. A CRA support period "
                    "is five years or more, so the evidence has to outlive the artefact.")
        last = as_date(row.get("last_verified"))
        if last and days_between(today, last) > 183:
            rep.add("CM004", crel, ch.line(f"{base}.last_verified"),
                    f"obligation {snip(name, 20)!r} was last verified "
                    f"{days_between(today, last)} days ago",
                    "last_verified older than two quarters means the row is a claim, not a control. "
                    "Re-run the query and see whether it still returns anything.")

    # CM002 — CRA reporting runbook -------------------------------------------- #
    frameworks = ch.get("compliance.frameworks_in_scope")
    frameworks = [str(f) for f in frameworks] if isinstance(frameworks, list) else []
    if "CRA" in frameworks:
        runbook = ch.get("compliance.incident_reporting_runbook")
        if is_blank(runbook):
            rep.add("CM002", crel, ch.line("compliance"),
                    "CRA is in scope but no incident-reporting runbook is declared",
                    "24-hour early warning, 72-hour notification, 14-day final report. These deadlines "
                    "cannot be met by a process invented during the incident: the runbook names the "
                    "CSIRT and the reporting-platform account, and it is exercised.")
        elif not repo.exists(runbook):
            rep.add("CM002", crel, ch.line("compliance.incident_reporting_runbook"),
                    f"the CRA reporting runbook is declared at {snip(runbook, 40)!r}, which does not exist",
                    "The first time you use the platform must not be during a real event. The "
                    "reporting runbook is a release artefact, not a wiki page.",
                    note="The CLAIM was read from the charter; the ABSENCE is a fact about the repository.")

    # CM003 — retention and disposal ------------------------------------------- #
    retention = ch.get("compliance.data_retention_statement")
    if is_blank(retention):
        rep.add("CM003", crel, ch.line("compliance"),
                "no data-retention or disposal statement is declared",
                "Retire is where compliance is actually lost. Everyone builds the create path; almost "
                "nobody tests the delete path — and an erasure request you cannot honour is a finding "
                "you designed in at the Design gate, years earlier.")
    elif not repo.exists(retention):
        rep.add("CM003", crel, ch.line("compliance.data_retention_statement"),
                f"the retention statement is declared at {snip(retention, 40)!r}, which does not exist",
                "Classify, apply the retention rule per class, delete what may go, archive what must "
                "stay — and remember backups and analytics copies, which is where 'deleted' data "
                "survives.",
                note="The CLAIM was read from the charter; the ABSENCE is a fact about the repository.")

    # CM006 — the compliance matrix --------------------------------------------- #
    matrix = ch.get("compliance.matrix")
    if is_blank(matrix):
        rep.add("CM006", crel, ch.line("compliance"),
                "no compliance matrix is declared",
                "One file in the repository, one row per obligation, with the evidence as a query or "
                "a link rather than an attachment. An index pointing at a live query beats a folder "
                "of 400 PDFs: the folder is a snapshot, the query is the system.")
        return
    doc = repo.doc(str(matrix).strip("/")) if repo.exists(matrix) else None
    if doc is None:
        rep.add("CM006", crel, ch.line("compliance.matrix"),
                f"the compliance matrix is declared at {snip(matrix, 40)!r}, which is not readable",
                "Keep it in the repository, versioned and reviewed like code.",
                note="The CLAIM was read from the charter; the ABSENCE is a fact about the repository.")
        return
    try:
        rows = list(csv.DictReader(doc.text.splitlines()))
    except csv.Error as exc:
        rep.add("CM006", doc.rel, 1, f"compliance matrix is not valid CSV: {snip(exc, 50)}",
                "Fix the quoting; a matrix nothing can parse is a matrix nothing reads.")
        return
    header = {(h or "").strip() for h in (rows[0].keys() if rows else [])}
    header |= {MATRIX_ALIASES[h] for h in list(header) if h in MATRIX_ALIASES}
    missing = [col for col in MATRIX_COLUMNS if col not in header]
    if missing:
        rep.add("CM006", doc.rel, 1,
                f"compliance matrix is missing column(s): {', '.join(missing)}",
                "assets/COMPLIANCE-MATRIX.template.csv carries the header. "
                "references/compliance.md §8 spells `evidence_artefact` as `evidence_query`; "
                "either is accepted, nothing else is.")
    for no, row in enumerate(rows, start=2):
        ident = row.get("obligation_id") or f"row {no}"
        evidence = row.get("evidence_artefact") or row.get("evidence_query")
        if is_blank(evidence):
            rep.add("CM006", doc.rel, no,
                    f"matrix row {snip(ident, 25)!r} names no evidence artefact",
                    "An evidence_query that is a person's name is not an evidence query — rewrite "
                    "the control.")
        stamp = as_date(row.get("last_verified", ""))
        if stamp is None:
            rep.add("CM006", doc.rel, no,
                    f"matrix row {snip(ident, 25)!r} has no valid last_verified date",
                    "Audit yourself against the index quarterly, on a sample, and re-date the row.")
        elif days_between(today, stamp) > 183:
            rep.add("CM006", doc.rel, no,
                    f"matrix row {snip(ident, 20)!r} was last verified "
                    f"{days_between(today, stamp)} days ago",
                    "Older than two quarters means the row is a claim, not a control.")


# --------------------------------------------------------------------------- #
# agent — AG001-AG005 (references/ai-in-sdlc.md)
# --------------------------------------------------------------------------- #

# The highest class at which an agent may act without a human in the loop,
# from references/ai-in-sdlc.md §3. R2 is drafting only; R3 is drafting under a
# recorded envelope; R4 is nothing unsupervised.
MAX_UNSUPERVISED_CLASS = "R1"


def check_agent(ch: Optional[Charter], repo: Repo, rep: Report, today: _dt.date) -> None:
    crel = ch.rel if ch else "sdlc.charter.yaml"
    _rule_types, bypass_entries = _ruleset_rule_types(repo)

    # AG001 — attribution ---------------------------------------------------- #
    if ch is None:
        return
    if ch.get("ai.agents_in_use") is False:
        return
    mechanism = str(ch.get("ai.attribution_mechanism", "none"))
    if mechanism == "none" or is_blank(mechanism):
        rep.add("AG001", crel, ch.line("ai"),
                "no attribution mechanism is declared for AI-authored change",
                "Not for blame — for review targeting, incident forensics, licence exposure and "
                "audit. 'Which changes in the regression window were agent-authored?' must be a "
                "query, not an archaeology project.")
    if ch.get("ai.attribution_mandatory") is False:
        rep.add("AG001", crel, ch.line("ai.attribution_mandatory"),
                "attribution is declared optional",
                "Never make attribution retroactive or optional: a field populated only when someone "
                "remembers is worse than none, because the absent values look like human authorship.")
    if mechanism == "commit-trailer" and repo.git.available and repo.git.sampled_messages:
        trailers = ch.get("ai.attribution_trailers")
        trailers = [str(t) for t in trailers] if isinstance(trailers, list) else ["Assisted-by"]
        if not any(t.lower() in repo.git.sampled_messages.lower() for t in trailers):
            rep.add("AG001", ".git", 0,
                    f"charter declares commit-trailer attribution but none of "
                    f"{', '.join(trailers[:3])} appears in the last 25 commit messages",
                    "Either no agent has authored a change, or the trailer is not being written. "
                    "Only one of those is a fact you can evidence.",
                    sev="info", note="Checked as a FACT against the charter's CLAIM: git log was read.")

    # AG002 — autonomy above the class --------------------------------------- #
    declared_max = str(ch.get("ai.max_autonomy_class", ""))
    if declared_max in RISK_ORDER and RISK_ORDER[declared_max] > RISK_ORDER[MAX_UNSUPERVISED_CLASS]:
        rep.add("AG002", crel, ch.line("ai.max_autonomy_class"),
                f"unsupervised agent autonomy is declared up to {declared_max}, above {MAX_UNSUPERVISED_CLASS}",
                "R2 is drafting only — an agent may open a PR for a cross-module change but may not "
                "merge it. R3 is drafting under a scoped, time-bounded envelope with a named owner. "
                "R4 is nothing unsupervised.")
    policy = ch.get("risk_policy")
    if isinstance(policy, dict) and declared_max in RISK_ORDER:
        for klass in RISK_CLASSES:
            block = policy.get(klass)
            if not isinstance(block, dict):
                continue
            text = str(block.get("agent", "")).lower()
            if RISK_ORDER[klass] > RISK_ORDER[MAX_UNSUPERVISED_CLASS] and re.search(
                    r"(?<!nothing )(?<!not )\bunsupervised\b|auto-?merge|merge may be automated",
                    text):
                rep.add("AG002", crel, ch.line(f"risk_policy.{klass}.agent"),
                        f"risk_policy.{klass} permits an agent to act unsupervised",
                        "The risk class bounds the autonomy, not the other way round. The most common "
                        "failure is not an agent exceeding its envelope — it is an envelope that was "
                        "never assigned.")

    # AG003 — bypassable protection ------------------------------------------- #
    claims_no_bypass = ch.get("ai.agent_cannot_bypass_branch_protection")
    always_bypass = [e for e in bypass_entries if str(e.get("bypass_mode", "")) == "always"]
    charter_always = [e for e in (ch.get("branching.bypass_actors") or [])
                      if isinstance(e, dict) and str(e.get("mode", "")) == "always"]
    if claims_no_bypass is False:
        rep.add("AG003", crel, ch.line("ai.agent_cannot_bypass_branch_protection"),
                "charter declares that agents can bypass branch protection",
                "The agent 'fixing' CI by pushing past it is the failure this stops. No force-push, "
                "no self-approval, required checks, no admin override for agent identities.")
    elif always_bypass or charter_always:
        from_ruleset = bool(always_bypass)
        entry = always_bypass[0] if from_ruleset else charter_always[0]
        actor = snip(entry.get("actor_type") or entry.get("actor") or "?", 35)
        where = str(entry.get("_file")) if from_ruleset else crel
        line_no = 1 if from_ruleset else ch.line("branching.bypass_actors")
        rep.add("AG003", where, line_no,
                f"an always-bypass is granted to {actor!r} while the charter claims agents "
                "cannot bypass branch protection",
                "An always-bypass skips the pull request as well as the checks. Narrow it to "
                "'pull_request', or withdraw the claim.",
                note=("Checked as a FACT against the charter's CLAIM: the committed ruleset was "
                      "read." if from_ruleset else
                      "Checked as a CLAIM against another CLAIM: both statements are the "
                      "charter's own, and they contradict each other."))
    if repo.has_dir(".github/workflows"):
        for doc in repo.workflows:
            hit = doc.find(re.compile(r"(?i)--admin\b|--force\b|push\s+--force|gh pr merge.*--admin"))
            if hit:
                rep.add("AG003", doc.rel, hit[0],
                        f"a workflow can push past protection: {snip(hit[1], 50)!r}",
                        "Automation with an admin override is a bypass actor with no entry in the "
                        "bypass list.",
                        note="Checked as a FACT: read from the workflow.")

    # AG004 — human approval above the class ---------------------------------- #
    above = str(ch.get("ai.human_approval_required_above", ""))
    if above not in RISK_ORDER:
        rep.add("AG004", crel, ch.line("ai"),
                "no class is named above which human approval is required",
                "Enforced by CODEOWNERS on the paths that define the class, not by a policy sentence.")
    else:
        if declared_max in RISK_ORDER and RISK_ORDER[above] > RISK_ORDER[declared_max]:
            rep.add("AG004", crel, ch.line("ai.human_approval_required_above"),
                    f"human approval is only required above {above}, yet unsupervised autonomy runs "
                    f"to {declared_max}",
                    "There is a band of classes where an agent may act and nobody must approve. "
                    "Close it: approval starts where autonomy stops.")
        if isinstance(policy, dict):
            for klass in RISK_CLASSES:
                if RISK_ORDER[klass] <= RISK_ORDER[above]:
                    continue
                block = policy.get(klass)
                if isinstance(block, dict) and block.get("approvals") == 0:
                    rep.add("AG004", crel, ch.line(f"risk_policy.{klass}.approvals"),
                            f"{klass} is above the human-approval threshold but requires 0 approvals",
                            "Mandatory human approval above a risk class is what stops R3 changes "
                            "being merged on momentum.")

    # AG005 — identity and protected paths -------------------------------------- #
    if ch.get("ai.distinct_identity_per_agent") is not True:
        rep.add("AG005", crel, ch.line("ai"),
                "agents are not declared to hold a distinct identity each",
                "A shared bot account produces unattributable changes and an unrevocable credential.")
    protected = ch.get("ai.protected_paths")
    if not isinstance(protected, list) or not protected:
        rep.add("AG005", crel, ch.line("ai"),
                "no protected paths are declared for agent edits",
                "Hooks that deny writes to specs/, contracts/, .github/workflows/, IaC and migrations "
                "stop scope escape into the artefacts that define correctness.")
    hook = ch.get("ai.protected_path_hook")
    if protected and is_blank(hook):
        rep.add("AG005", crel, ch.line("ai"),
                "protected paths are declared with no hook that enforces them",
                "Prompt instructions are suggestions. A PreToolUse hook is deterministic.")


# --------------------------------------------------------------------------- #
# Orchestration
# --------------------------------------------------------------------------- #


def find_charter(root: Path, explicit: Optional[str]) -> Tuple[Optional[Path], Optional[str]]:
    """Return (path, error). A missing explicit charter is a usage error."""
    if explicit:
        candidate = Path(explicit)
        if not candidate.is_absolute():
            candidate = root / explicit if not Path(explicit).exists() else Path(explicit)
        if not candidate.is_file():
            return None, f"--charter {explicit} is not a readable file"
        return candidate, None
    for name in CHARTER_CANDIDATES:
        candidate = root / name
        if candidate.is_file():
            return candidate, None
    return None, None


def load_charter(path: Path, rep: Report) -> Optional[Charter]:
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        rep.add("CH002", path.name, 0,
                f"charter could not be read: {type(exc).__name__}",
                "Fix the encoding, or point --charter at the file you meant.")
        return None
    try:
        data, lines = parse_yaml(text)
    except YamlError as exc:
        rep.add("CH002", path.name, exc.line,
                f"charter could not be parsed at line {exc.line}: {exc.message}",
                "This harness parses a deliberate YAML subset — nested maps, block and flow "
                "sequences, scalars, comments and quoted strings. It refuses anchors, aliases, block "
                "scalars, flow mappings, tabs and multiple documents rather than guessing at them. "
                "Keep the charter inside the subset; assets/sdlc.charter.yaml is a working example.")
        return None
    if not isinstance(data, dict) or not data:
        rep.add("CH002", path.name, 1,
                "charter parsed to an empty document",
                "Copy assets/sdlc.charter.yaml and fill it in.")
        return None
    return Charter(data=data, lines=lines, path=path)


def audit(root: Path, charter_path: Optional[Path], risk: str = "R2",
          today: Optional[_dt.date] = None) -> Tuple[List[Finding], int, Optional[Path]]:
    """Run every active check. Returns (findings, files inspected, charter used)."""
    when = today or _dt.date.today()
    rep = Report(risk=risk)
    repo = Repo(root, when, rep)

    charter: Optional[Charter] = None
    if charter_path is None:
        rep.add("CH001", str(root.name) or ".", 0,
                f"no charter found at any of: {', '.join(CHARTER_CANDIDATES[:3])}",
                "Most of what the nine gates ask cannot be decided from repository contents. Copy "
                "assets/sdlc.charter.yaml to the repository root and fill it in; without it every "
                "charter-sourced check is skipped and this audit sees only half the system.")
    else:
        rep.charter_rel = charter_path.name
        charter = load_charter(charter_path, rep)
        rep.has_charter = charter is not None

    check_charter(charter, repo, rep, when)
    check_pipeline(charter, repo, rep, when)
    check_release(charter, repo, rep, when)
    check_operate(charter, repo, rep, when)
    check_metrics(charter, repo, rep, when)
    check_security(charter, repo, rep, when, risk)
    check_supply(charter, repo, rep, when)
    check_compliance(charter, repo, rep, when)
    check_agent(charter, repo, rep, when)

    findings = sorted(rep.findings, key=Finding.sort_key)
    return findings, repo.files_seen, charter_path


# --------------------------------------------------------------------------- #
# Filtering and rendering
# --------------------------------------------------------------------------- #


def parse_selector(spec: Optional[str]) -> Set[str]:
    if not spec:
        return set()
    return {part.strip().lower() for part in spec.split(",") if part.strip()}


def filter_findings(findings: Sequence[Finding], only: Set[str], skip: Set[str]) -> List[Finding]:
    out: List[Finding] = []
    for finding in findings:
        keys = {finding.group.lower(), finding.check.lower(), finding.invariant.lower()}
        if only and not (keys & only):
            continue
        if skip and (keys & skip):
            continue
        out.append(finding)
    return out


def active_checks(risk: str) -> List[str]:
    return sorted(c for c, m in CHECKS.items() if RISK_ORDER[m["min_risk"]] <= RISK_ORDER[risk])


def render_text(findings: Sequence[Finding], root: Path, files_seen: int,
                charter_path: Optional[Path], risk: str, fail_on: str) -> str:
    counts = {"error": 0, "warn": 0, "info": 0}
    for finding in findings:
        counts[finding.severity] += 1

    out: List[str] = []
    out.append(f"Life-cycle audit — {root}")
    charter_label = str(charter_path) if charter_path else "none found"
    out.append(f"audit_sdlc.py {VERSION} · risk {risk} · {len(active_checks(risk))} checks active · "
               f"{files_seen} file(s) inspected")
    out.append(f"charter: {charter_label}")
    out.append("")

    if not findings:
        out.append("No findings. Every mechanically decidable invariant holds at this risk class.")
        out.append("")
        out.append("That is a floor, not a ceiling. The harness cannot tell you whether the risk")
        out.append("classes are honest, whether the threat model found the real threats, or whether")
        out.append("the rollback rehearsal rehearsed the failure that will actually happen. Half of")
        out.append("what it checked was a claim the charter makes, not a fact it verified. Review by")
        out.append("hand from assets/PHASE-GATE.checklist.md.")
        return "\n".join(out)

    by_file: Dict[str, List[Finding]] = {}
    for finding in findings:
        by_file.setdefault(finding.file, []).append(finding)

    for file in sorted(by_file):
        out.append(file)
        for finding in sorted(by_file[file], key=Finding.sort_key):
            where = f"{finding.file}:{finding.line}" if finding.line else finding.file
            out.append(f"  {where}  {finding.severity.upper():<5}  {finding.check}  "
                       f"[{finding.invariant}]  {finding.message}")
            if finding.hint:
                out.append(f"      → {finding.hint}")
        out.append("")

    out.append("-" * 78)
    by_group: Dict[str, int] = {}
    for finding in findings:
        by_group[finding.group] = by_group.get(finding.group, 0) + 1
    out.append("  ".join(f"{g}:{by_group[g]}" for g in GROUPS if g in by_group))
    out.append(f"{counts['error']} error · {counts['warn']} warn · {counts['info']} info")
    out.append(f"Failing at: {fail_on}")
    return "\n".join(out)


def render_list_checks() -> str:
    out = [f"audit_sdlc.py {VERSION} — {len(CHECKS)} checks", ""]
    for group in GROUPS:
        members = [(cid, meta) for cid, meta in sorted(CHECKS.items()) if meta["group"] == group]
        if not members:
            continue
        out.append(f"{group}")
        for cid, meta in members:
            out.append(f"  {cid}  {meta['sev']:<5}  {meta['inv']:<4}  {meta['source']:<7}  "
                       f"{meta['min_risk']}  {meta['title']}")
        out.append("")
    counts: Dict[str, int] = {}
    for meta in CHECKS.values():
        counts[meta["source"]] = counts.get(meta["source"], 0) + 1
    out.append("source  repo    the harness read the repository — it checked a FACT "
               f"({counts.get('repo', 0)} checks)")
    out.append("        charter the harness read the charter — it checked a CLAIM "
               f"({counts.get('charter', 0)} checks)")
    out.append("        both    the claim was compared against the repository "
               f"({counts.get('both', 0)} checks)")
    out.append("")
    out.append("min_risk  the lowest risk class at which the check applies. --risk RN runs only")
    out.append("          checks at or below RN; the default is R2, so the R3 and R4 rows above")
    out.append("          are silent unless you ask for them.")
    out.append("Severities: error (blocks a gate) · warn (justify or fix) · info (worth a look)")
    out.append("Invariants L1-L17 are defined in SKILL.md. SLSA 'Build L3' and 'ASVS L3' are")
    out.append("standards' levels and never the invariant L3.")
    out.append("--only and --skip accept a group name, a check ID, or an invariant (e.g. L8).")
    out.append("Without a charter, every charter-sourced check is skipped and CH001 is reported.")
    return "\n".join(out)


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        prog="audit_sdlc.py",
        description="Audit a repository and its life-cycle charter against the L1-L17 invariants.",
    )
    parser.add_argument("root", nargs="?", help="The repository root to audit")
    parser.add_argument("--charter", help="Path to the life-cycle charter "
                                          f"(default: search {', '.join(CHARTER_CANDIDATES[:3])})")
    parser.add_argument("--json", action="store_true", dest="as_json",
                        help="Emit findings as JSON for CI consumption")
    parser.add_argument("--fail-on", choices=("error", "warn", "info", "never"), default="error",
                        help="Lowest severity that fails the run (default: error)")
    parser.add_argument("--only", help="Comma-separated groups, check IDs or invariants to keep "
                                       f"(groups: {', '.join(GROUPS)})")
    parser.add_argument("--skip", help="Comma-separated check IDs, groups or invariants to drop")
    parser.add_argument("--risk", choices=RISK_CLASSES, default="R2",
                        help="Run only checks whose min_risk is at or below this class (default: R2)")
    parser.add_argument("--today", help="Evaluate date-based checks as of this ISO date instead of "
                                        "today — reproduces a past audit, and pins a test")
    parser.add_argument("--list-checks", action="store_true", help="Print the check catalogue and exit")
    parser.add_argument("--version", action="store_true", help="Print the harness version and exit")

    try:
        args = parser.parse_args(argv)
    except SystemExit:
        return 2

    if args.version:
        print(f"audit_sdlc.py {VERSION}")
        return 0
    if args.list_checks:
        print(render_list_checks())
        return 0
    if not args.root:
        print("audit_sdlc: a repository path is required (try --list-checks)", file=sys.stderr)
        return 2

    root = Path(args.root)
    if not root.exists():
        print(f"audit_sdlc: {root} does not exist", file=sys.stderr)
        return 2
    if not root.is_dir():
        print(f"audit_sdlc: {root} is not a directory", file=sys.stderr)
        return 2

    when: Optional[_dt.date] = None
    if args.today:
        when = as_date(args.today)
        if when is None:
            print(f"audit_sdlc: --today {args.today} is not an ISO date (YYYY-MM-DD)", file=sys.stderr)
            return 2

    unknown = parse_selector(args.only) | parse_selector(args.skip)
    valid = {g.lower() for g in GROUPS} | {c.lower() for c in CHECKS} | \
            {m["inv"].lower() for m in CHECKS.values()}
    bad = sorted(unknown - valid)
    if bad:
        print(f"audit_sdlc: unknown selector(s): {', '.join(bad)}", file=sys.stderr)
        return 2

    charter_path, charter_error = find_charter(root, args.charter)
    if charter_error:
        print(f"audit_sdlc: {charter_error}", file=sys.stderr)
        return 2

    try:
        findings, files_seen, used = audit(root, charter_path, args.risk, when)
    except OSError as exc:
        print(f"audit_sdlc: could not read {root}: {exc}", file=sys.stderr)
        return 2

    if files_seen == 0:
        print(f"audit_sdlc: nothing to audit under {root}", file=sys.stderr)
        return 2

    findings = filter_findings(findings, parse_selector(args.only), parse_selector(args.skip))

    if args.as_json:
        payload = {
            "version": VERSION,
            "root": str(root),
            "charter": str(used) if used else None,
            "risk": args.risk,
            "summary": {
                "error": sum(1 for f in findings if f.severity == "error"),
                "warn": sum(1 for f in findings if f.severity == "warn"),
                "info": sum(1 for f in findings if f.severity == "info"),
                "files": files_seen,
                "checks": len(active_checks(args.risk)),
            },
            "findings": [f.as_dict() for f in findings],
        }
        print(json.dumps(payload, indent=2, sort_keys=False))
    else:
        print(render_text(findings, root.resolve(), files_seen, used, args.risk, args.fail_on))

    if args.fail_on == "never":
        return 0
    threshold = SEVERITY_ORDER[args.fail_on]
    failing = sum(1 for f in findings if SEVERITY_ORDER[f.severity] >= threshold)
    return 1 if failing else 0


if __name__ == "__main__":
    sys.exit(main())
