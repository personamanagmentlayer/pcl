"""Turns the pure wheel setuptools built into the platform wheel ADR-073 D7 ships.

    python scripts/finish-python-wheel.py --wheel W --platform-tag T \
        --sbom S --manifest M --out DIR

- tags it ``py3-none-<T>`` and marks it not purelib: it carries a binary;
- adds the CycloneDX SBOM at ``<dist-info>/sboms/pcl-sdk.cdx.json`` (PEP 770);
- marks the engine binary executable;
- checks that every engine file the manifest names is in the wheel with the
  manifest's SHA-256, and that nothing else is under ``pcl_sdk/_engine/``;
- rewrites RECORD (SHA-256 of every member) with fixed timestamps and order,
  so the same inputs give the same bytes.

Standard library only. Prints the path of the wheel it wrote.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import re
import sys
import zipfile
from pathlib import Path

FIXED_TIME = (1980, 1, 1, 0, 0, 0)
ENGINE_DIR = "pcl_sdk/_engine/"
SBOM_NAME = "pcl-sdk.cdx.json"
TAG = re.compile(r"^[a-z0-9_]+$")


class Refused(Exception):
    pass


def record_hash(data: bytes) -> str:
    digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=")
    return "sha256=" + digest.decode("ascii")


def finish(wheel: Path, platform_tag: str, sbom: Path, manifest_path: Path, out: Path) -> Path:
    if not TAG.match(platform_tag):
        raise Refused("the platform tag is not a wheel platform tag")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    sbom_bytes = sbom.read_bytes()
    json.loads(sbom_bytes)

    match = re.match(r"^(?P<dist>[A-Za-z0-9_]+)-(?P<version>[^-]+)-py3-none-any\.whl$", wheel.name)
    if match is None:
        raise Refused(f"{wheel.name} is not the pure py3-none-any wheel setuptools builds")
    dist, version = match["dist"], match["version"]
    dist_info = f"{dist}-{version}.dist-info/"

    with zipfile.ZipFile(wheel) as source:
        members = {
            info.filename: source.read(info)
            for info in source.infolist()
            if not info.is_dir() and info.filename != f"{dist_info}RECORD"
        }

    wheel_meta = members.get(f"{dist_info}WHEEL")
    if wheel_meta is None:
        raise Refused("the wheel has no WHEEL metadata")
    lines = [
        line
        for line in wheel_meta.decode("utf-8").splitlines()
        if not line.startswith(("Tag:", "Root-Is-Purelib:"))
    ]
    lines += ["Root-Is-Purelib: false", f"Tag: py3-none-{platform_tag}"]
    members[f"{dist_info}WHEEL"] = ("\n".join(lines) + "\n").encode("utf-8")
    members[f"{dist_info}sboms/{SBOM_NAME}"] = sbom_bytes

    binary = ENGINE_DIR + manifest["binary"]["file"]
    expected = {
        binary: manifest["binary"]["sha256"],
        ENGINE_DIR + manifest["bundle"]["file"]: manifest["bundle"]["sha256"],
    }
    engine_files = {name for name in members if name.startswith(ENGINE_DIR)}
    allowed = set(expected) | {ENGINE_DIR + "engine-manifest.json"}
    if engine_files != allowed:
        raise Refused(
            "pcl_sdk/_engine/ must hold exactly the manifest, the binary and the bundle; "
            f"found {sorted(engine_files)}"
        )
    for name, sha in expected.items():
        if hashlib.sha256(members[name]).hexdigest() != sha:
            raise Refused(f"{name} in the wheel is not the file the manifest names")
    if json.loads(members[ENGINE_DIR + "engine-manifest.json"]) != manifest:
        raise Refused("the manifest in the wheel is not the manifest given")

    out.mkdir(parents=True, exist_ok=True)
    target = out / f"{dist}-{version}-py3-none-{platform_tag}.whl"
    record_rows = []
    with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_DEFLATED) as sink:
        for name in sorted(members):
            data = members[name]
            info = zipfile.ZipInfo(name, date_time=FIXED_TIME)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = 3
            info.external_attr = (0o100755 if name == binary else 0o100644) << 16
            sink.writestr(info, data)
            record_rows.append(f"{name},{record_hash(data)},{len(data)}")
        record_rows.append(f"{dist_info}RECORD,,")
        info = zipfile.ZipInfo(f"{dist_info}RECORD", date_time=FIXED_TIME)
        info.compress_type = zipfile.ZIP_DEFLATED
        info.create_system = 3
        info.external_attr = 0o100644 << 16
        sink.writestr(info, "\n".join(record_rows) + "\n")
    return target


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--wheel", required=True, type=Path)
    parser.add_argument("--platform-tag", required=True)
    parser.add_argument("--sbom", required=True, type=Path)
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    options = parser.parse_args(argv)
    try:
        target = finish(options.wheel, options.platform_tag, options.sbom, options.manifest, options.out)
    except (Refused, OSError, KeyError, ValueError, zipfile.BadZipFile) as error:
        reason = str(error) if isinstance(error, Refused) else type(error).__name__
        print(f"finish-python-wheel: refused: {reason}", file=sys.stderr)
        return 1
    print(target)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
