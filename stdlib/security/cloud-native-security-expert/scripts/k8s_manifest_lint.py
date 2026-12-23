#!/usr/bin/env python3
"""Lint Kubernetes workload manifests (JSON) against the restricted Pod Security
Standard plus hardening checks that PSA does not cover.

Input is JSON, so the script stays standard-library only. Produce it with any of:

    kubectl get deploy,sts,ds,job,cronjob,pod -A -o json > live.json
    kubectl create --dry-run=client -o json -f manifests/ > rendered.json
    helm template ./chart | kubectl create --dry-run=client -o json -f - > rendered.json
    yq -o=json '.' deployment.yaml > deployment.json        # single document

Exit codes: 0 = no finding at or above --fail-on, 1 = findings at or above
--fail-on, 2 = usage or input error.
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Iterator

SEVERITIES = ("low", "medium", "high", "critical")
RANK = {s: i for i, s in enumerate(SEVERITIES)}

# Where the PodSpec lives for each workload kind.
POD_SPEC_PATHS: dict[str, tuple[str, ...]] = {
    "Pod": ("spec",),
    "Deployment": ("spec", "template", "spec"),
    "ReplicaSet": ("spec", "template", "spec"),
    "StatefulSet": ("spec", "template", "spec"),
    "DaemonSet": ("spec", "template", "spec"),
    "ReplicationController": ("spec", "template", "spec"),
    "Job": ("spec", "template", "spec"),
    "CronJob": ("spec", "jobTemplate", "spec", "template", "spec"),
    "PodTemplate": ("template", "spec"),
}

# Volume types allowed by the restricted Pod Security Standard.
RESTRICTED_VOLUME_TYPES = {
    "configMap", "csi", "downwardAPI", "emptyDir", "ephemeral",
    "persistentVolumeClaim", "projected", "secret", "image",
}
# Capabilities PSA "baseline" allows to be added; "restricted" allows only NET_BIND_SERVICE.
RESTRICTED_ADD_CAPS = {"NET_BIND_SERVICE"}
ALLOWED_SECCOMP = {"RuntimeDefault", "Localhost"}
SAFE_SYSCTLS = {
    "kernel.shm_rmid_forced", "net.ipv4.ip_local_port_range", "net.ipv4.ip_unprivileged_port_start",
    "net.ipv4.tcp_syncookies", "net.ipv4.ping_group_range", "net.ipv4.ip_local_reserved_ports",
    "net.ipv4.tcp_keepalive_time", "net.ipv4.tcp_fin_timeout", "net.ipv4.tcp_keepalive_intvl",
    "net.ipv4.tcp_keepalive_probes",
}


@dataclass(frozen=True)
class Finding:
    severity: str
    rule: str
    resource: str
    container: str
    message: str


def dig(obj: Any, path: tuple[str, ...]) -> Any:
    for key in path:
        if not isinstance(obj, dict):
            return None
        obj = obj.get(key)
    return obj


def iter_objects(doc: Any) -> Iterator[dict]:
    """Yield objects from a single object, a v1 List, or a JSON array."""
    if isinstance(doc, list):
        for item in doc:
            yield from iter_objects(item)
    elif isinstance(doc, dict):
        if doc.get("kind", "").endswith("List") and isinstance(doc.get("items"), list):
            for item in doc["items"]:
                yield from iter_objects(item)
        elif "kind" in doc:
            yield doc


def all_containers(spec: dict) -> Iterator[tuple[str, dict]]:
    for field in ("initContainers", "containers", "ephemeralContainers"):
        for c in spec.get(field) or []:
            if isinstance(c, dict):
                yield field, c


def effective(container: dict, pod_sc: dict, key: str) -> Any:
    """Container securityContext overrides pod securityContext where both define the key."""
    csc = container.get("securityContext") or {}
    return csc[key] if key in csc else pod_sc.get(key)


def check_pod_spec(ref: str, spec: dict, owner_kind: str) -> list[Finding]:
    out: list[Finding] = []
    pod_sc = spec.get("securityContext") or {}

    def add(sev: str, rule: str, msg: str, container: str = "-") -> None:
        out.append(Finding(sev, rule, ref, container, msg))

    # Host namespaces and ports (PSA baseline)
    for field in ("hostNetwork", "hostPID", "hostIPC"):
        if spec.get(field) is True:
            add("critical", f"host-namespace-{field}", f"{field}: true shares a node namespace with the pod")
    if spec.get("hostUsers") is not False:
        add("low", "user-namespace", "set hostUsers: false so container root is not node root (stable since 1.36)")

    for vol in spec.get("volumes") or []:
        vtype = next((k for k in vol if k != "name"), None)
        if vtype == "hostPath":
            add("critical", "hostpath-volume", f"volume {vol.get('name')!r} mounts host path {dig(vol, ('hostPath', 'path'))!r}")
        elif vtype and vtype not in RESTRICTED_VOLUME_TYPES:
            add("medium", "restricted-volume-type", f"volume {vol.get('name')!r} uses type {vtype!r}, not allowed by restricted PSS")

    for sysctl in pod_sc.get("sysctls") or []:
        if sysctl.get("name") not in SAFE_SYSCTLS:
            add("high", "unsafe-sysctl", f"sysctl {sysctl.get('name')!r} is not in the safe set")

    if spec.get("automountServiceAccountToken") is not False:
        add("medium", "sa-token-automount",
            "automountServiceAccountToken is not false; mount a token only if the pod calls the API")

    if owner_kind != "Pod" and not spec.get("serviceAccountName"):
        add("low", "default-service-account", "pod runs as the namespace 'default' service account")

    for field, c in all_containers(spec):
        name = c.get("name", "?")
        csc = c.get("securityContext") or {}

        if csc.get("privileged") is True:
            add("critical", "privileged", "privileged: true disables almost all isolation", name)

        if effective(c, pod_sc, "runAsNonRoot") is not True:
            add("high", "run-as-non-root", "runAsNonRoot must be true (pod or container)", name)
        if effective(c, pod_sc, "runAsUser") == 0:
            add("high", "run-as-uid-0", "runAsUser: 0 runs the process as root", name)

        if csc.get("allowPrivilegeEscalation") is not False:
            add("high", "privilege-escalation", "allowPrivilegeEscalation must be false", name)

        caps = csc.get("capabilities") or {}
        drops = {str(x).upper() for x in caps.get("drop") or []}
        if "ALL" not in drops:
            add("high", "capabilities-drop-all", 'capabilities.drop must include "ALL"', name)
        extra = {str(x).upper() for x in caps.get("add") or []} - RESTRICTED_ADD_CAPS
        if extra:
            add("high", "capabilities-add", f"adds capabilities {sorted(extra)}; only NET_BIND_SERVICE is allowed", name)

        seccomp = (csc.get("seccompProfile") or pod_sc.get("seccompProfile") or {}).get("type")
        if seccomp not in ALLOWED_SECCOMP:
            add("high", "seccomp", f"seccompProfile.type is {seccomp!r}; use RuntimeDefault or Localhost", name)

        apparmor = (csc.get("appArmorProfile") or pod_sc.get("appArmorProfile") or {}).get("type")
        if apparmor == "Unconfined":
            add("high", "apparmor-unconfined", "appArmorProfile Unconfined removes the AppArmor confinement", name)

        if csc.get("procMount") not in (None, "Default"):
            add("high", "proc-mount", f"procMount {csc.get('procMount')!r} unmasks /proc", name)

        if field != "ephemeralContainers":
            for port in c.get("ports") or []:
                if port.get("hostPort"):
                    add("high", "host-port", f"hostPort {port['hostPort']} binds directly on the node", name)

            if csc.get("readOnlyRootFilesystem") is not True:
                add("medium", "read-only-rootfs", "readOnlyRootFilesystem should be true; mount emptyDir for scratch space", name)

            limits = dig(c, ("resources", "limits")) or {}
            if "memory" not in limits:
                add("medium", "memory-limit", "no memory limit: one pod can exhaust the node", name)

        image = c.get("image", "")
        if "@sha256:" not in image:
            tag = image.rsplit("/", 1)[-1].partition(":")[2]
            if tag in ("", "latest"):
                add("medium", "image-tag", f"image {image!r} uses latest/no tag; pin by digest", name)
            else:
                add("low", "image-digest", f"image {image!r} is pinned by tag only; tags are mutable", name)

        for env in c.get("env") or []:
            lowered = env.get("name", "").lower()
            if "value" in env and any(k in lowered for k in ("password", "secret", "token", "apikey", "api_key")):
                add("high", "literal-secret-env", f"env {env['name']!r} holds a literal value; use a Secret or workload identity", name)

    return out


def parse_json_stream(text: str) -> list[Any]:
    """Parse one JSON value or several concatenated ones (kubectl prints one object per
    document when given a multi-document file)."""
    decoder = json.JSONDecoder()
    values: list[Any] = []
    idx, end = 0, len(text)
    while True:
        while idx < end and text[idx].isspace():
            idx += 1
        if idx >= end:
            break
        value, idx = decoder.raw_decode(text, idx)
        values.append(value)
    if not values:
        raise json.JSONDecodeError("no JSON value found", text, 0)
    return values


def lint(doc: Any) -> list[Finding]:
    findings: list[Finding] = []
    for obj in iter_objects(doc):
        kind = obj.get("kind", "")
        path = POD_SPEC_PATHS.get(kind)
        if not path:
            continue
        meta = obj.get("metadata") or {}
        ref = f"{kind}/{meta.get('namespace', '-')}/{meta.get('name', '?')}"
        spec = dig(obj, path)
        if isinstance(spec, dict):
            findings.extend(check_pod_spec(ref, spec, kind))
    return findings


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Lint Kubernetes workload JSON against the restricted Pod Security Standard and hardening rules.",
        epilog="Input must be JSON (kubectl ... -o json). Use '-' to read stdin.",
    )
    parser.add_argument("files", nargs="+",
                        help="JSON files (object, v1 List, array, or concatenated objects); '-' for stdin")
    parser.add_argument("--fail-on", choices=SEVERITIES, default="high",
                        help="lowest severity that makes the exit code 1 (default: high)")
    parser.add_argument("--min-severity", choices=SEVERITIES, default="low",
                        help="hide findings below this severity (default: low)")
    parser.add_argument("--json", action="store_true", help="emit findings as JSON")
    args = parser.parse_args(argv)

    findings: list[Finding] = []
    for name in args.files:
        try:
            text = sys.stdin.read() if name == "-" else Path(name).read_text(encoding="utf-8")
            findings.extend(lint(parse_json_stream(text)))
        except (OSError, json.JSONDecodeError) as exc:
            print(f"error: {name}: {exc}", file=sys.stderr)
            return 2

    shown = [f for f in findings if RANK[f.severity] >= RANK[args.min_severity]]
    shown.sort(key=lambda f: (-RANK[f.severity], f.resource, f.container, f.rule))

    if args.json:
        print(json.dumps([asdict(f) for f in shown], indent=2))
    else:
        for f in shown:
            print(f"{f.severity.upper():8} {f.rule:26} {f.resource} [{f.container}] {f.message}")
        counts = {s: sum(1 for f in shown if f.severity == s) for s in reversed(SEVERITIES)}
        print("summary: " + ", ".join(f"{s}={n}" for s, n in counts.items()), file=sys.stderr)

    return 1 if any(RANK[f.severity] >= RANK[args.fail_on] for f in findings) else 0


if __name__ == "__main__":
    sys.exit(main())
