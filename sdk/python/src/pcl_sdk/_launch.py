"""Locating, verifying and launching the engine (ADR-073 D2, P6, P8, P9, P15).

What a launch does, in order, and refuses at the first thing that is wrong:

1. finds the engine directory (the package's ``_engine/``, or the one the host
   names) and reads ``engine-manifest.json`` there;
2. checks the manifest is for this platform, this protocol, this SDK version;
3. hashes the binary (or, for the Node variant, the single-file bundle) and
   compares it with the manifest. What this protects, said plainly (P8): a
   corrupt or partial installation, and a mix of versions between this package
   and its engine. It does **not** protect against someone who can write the
   package directory: they can rewrite the manifest too. The integrity that
   defends against that is the installer's: wheel hashes (``pip install
   --require-hashes``) and the release attestations;
4. builds a minimal, explicit environment (never ``os.environ``);
5. launches by absolute path, no shell, in place.

The Node variant (``Engine(node=...)``, or ``PCL_ENGINE=node`` with
``PCL_NODE``) runs the same engine as a single embedded bundle under a Node
the host names by absolute path. It is **not** the same digest as the
executable (it is the bundle's), a Node 22 cannot verify ML-DSA, so
``require_hybrid_signatures`` is refused there (P9).
"""

from __future__ import annotations

import hashlib
import json
import os
import platform
import re
import subprocess
import sys
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Final, Literal

from pcl_sdk._errors import EngineError, UsageError
from pcl_sdk._generated_protocol import PROTOCOL
from pcl_sdk._permissions import FsGrants
from pcl_sdk._permissions import flags as permission_flags
from pcl_sdk._version import __version__

MANIFEST_NAME: Final = "engine-manifest.json"
MANIFEST_FORMAT: Final = "pcl.engine.manifest.v1"
_MAX_MANIFEST_BYTES: Final = 1 << 20

#: The only variables of this process's environment the engine receives (P6).
ENV_ALLOWLIST: Final[tuple[str, ...]] = ("SystemRoot",) if sys.platform == "win32" else ()


@dataclass(frozen=True, slots=True)
class Engine:
    """Where the engine is, when it is not the one this package carries.

    ``directory`` is a directory holding ``engine-manifest.json`` and the files it
    names (what ``scripts/build-engine-sea.mjs`` writes to
    ``dist/engine/<platform>-<arch>/``). ``node`` selects the Node variant: the
    absolute path of a ``node`` executable that runs the embedded bundle; it is
    never looked up in ``PATH`` or the working directory.
    """

    directory: str | os.PathLike[str] | None = None
    node: str | os.PathLike[str] | None = None


@dataclass(frozen=True, slots=True)
class EngineManifest:
    """``engine-manifest.json``, as far as the SDK reads it."""

    version: str
    protocol: str
    release: bool
    platform: str
    arch: str
    libc: str | None
    binary_file: str
    binary_sha256: str
    bundle_file: str | None
    bundle_sha256: str | None
    node_version: str
    commit: str | None
    dirty: bool | None


@dataclass(frozen=True, slots=True)
class VerifiedEngine:
    """An engine that passed every check; ``argv`` starts with an absolute path."""

    argv: tuple[str, ...]
    cwd: str
    variant: Literal["sea", "node"]
    manifest: EngineManifest
    #: The digest ``engine/initialize`` must announce (a self-declaration, P8).
    digest: str
    #: The Node the engine runs on, ``(major, minor, patch)``.
    node: tuple[int, int, int]
    #: The engine accepts ``--allow-net`` (Node 25+).
    allow_net_flag: bool

    def command(self, grants: FsGrants) -> list[str]:
        """The command line: the engine, under the permission flags of ``grants`` (P15)."""
        if self.variant == "sea":
            # The SEA is built with `--permission` and takes extra Node flags only
            # through `--node-options`; it ignores the NODE_OPTIONS variable.
            given = permission_flags(grants, quoted=True, allow_net=self.allow_net_flag)
            return [self.argv[0], "--node-options=" + " ".join(given)] if given else [self.argv[0]]
        node, bundle = self.argv
        return [
            node,
            "--permission",
            *permission_flags(grants, quoted=False, allow_net=self.allow_net_flag),
            f"--allow-fs-read={bundle.replace(chr(92), '/')}",
            bundle,
        ]


_NODE_VERSION = re.compile(r"^v(\d+)\.(\d+)\.(\d+)$")


def parse_node_version(text: str) -> tuple[int, int, int]:
    match = _NODE_VERSION.match(text.strip())
    if match is None:
        raise EngineError(
            "the executable named as Node did not answer `--version` with a Node version",
            code="ENGINE_NODE_UNSUPPORTED",
        )
    return (int(match[1]), int(match[2]), int(match[3]))


def supports_ml_dsa(version: tuple[int, int, int]) -> bool:
    """ML-DSA needs OpenSSL 3.5: Node 24+ has it, Node 22 does not (ADR-012 D3)."""
    return version[0] >= 24


def check_node_supported(version: tuple[int, int, int]) -> None:
    """``engines.node`` of ``@pcl/sdk``: ``^22.13.0 || >=24.0.0``."""
    major, minor, _ = version
    if (major == 22 and minor >= 13) or major >= 24:
        return
    raise EngineError(
        f"Node v{version[0]}.{version[1]}.{version[2]} cannot run the engine: it needs "
        "22.13 or later (23 excluded), or 24 or later",
        code="ENGINE_NODE_UNSUPPORTED",
    )


def engine_environment(source: Mapping[str, str] | None = None) -> dict[str, str]:
    """The engine's whole environment: the allowlisted variables, nothing else (P6).

    Every ``NODE_*`` variable is dropped, every key, token and proxy setting of the
    host is dropped, and so is ``PATH``: the engine starts no process.
    """
    environ = os.environ if source is None else source
    out: dict[str, str] = {}
    for name in ENV_ALLOWLIST:
        if sys.platform == "win32":
            # Windows spells environment names without case.
            value = next((v for k, v in environ.items() if k.upper() == name.upper()), None)
        else:
            value = environ.get(name)
        if value is not None:
            out[name] = value
    return out


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(1 << 20):
            digest.update(chunk)
    return digest.hexdigest()


def _plain_name(name: str) -> bool:
    return bool(name) and name == os.path.basename(name) and name not in (".", "..") and "\\" not in name and "/" not in name


def _read_manifest(directory: Path) -> EngineManifest:
    path = directory / MANIFEST_NAME
    try:
        size = path.stat().st_size
        if size > _MAX_MANIFEST_BYTES:
            raise ValueError("too large")
        data = json.loads(path.read_bytes())
    except FileNotFoundError:
        raise EngineError(
            f"no {MANIFEST_NAME} in {directory}: this installation carries no engine. "
            "Install the platform wheel of pcl-sdk for this machine, or build one with "
            "`node scripts/build-engine-sea.mjs` and pass Engine(directory=...)",
            code="ENGINE_NOT_FOUND",
        ) from None
    except (OSError, ValueError):
        raise EngineError(
            f"{MANIFEST_NAME} in {directory} cannot be read as JSON", code="ENGINE_MANIFEST_INVALID"
        ) from None

    def bad(why: str) -> EngineError:
        return EngineError(f"{MANIFEST_NAME} is not valid: {why}", code="ENGINE_MANIFEST_INVALID")

    if not isinstance(data, dict) or data.get("format") != MANIFEST_FORMAT:
        raise bad(f"its format is not {MANIFEST_FORMAT}")

    def section(name: str) -> dict[str, object]:
        value = data.get(name)
        if not isinstance(value, dict):
            raise bad(f"{name} is missing")
        return value

    def text(source: dict[str, object], key: str, where: str) -> str:
        value = source.get(key)
        if not isinstance(value, str) or not value:
            raise bad(f"{where}.{key} is missing")
        return value

    engine = section("engine")
    target = section("target")
    binary = section("binary")
    node = section("node")
    bundle = data.get("bundle")
    if bundle is not None and not isinstance(bundle, dict):
        raise bad("bundle is not an object")
    source = data.get("source")
    commit = source.get("commit") if isinstance(source, dict) else None
    dirty = source.get("dirty") if isinstance(source, dict) else None
    libc = target.get("libc")
    release = data.get("release")
    if not isinstance(release, bool):
        raise bad("release is missing")
    sha_pattern = re.compile(r"^[0-9a-f]{64}$")
    binary_sha = text(binary, "sha256", "binary")
    if not sha_pattern.match(binary_sha):
        raise bad("binary.sha256 is not a SHA-256")
    bundle_sha = None if bundle is None else text(bundle, "sha256", "bundle")
    if bundle_sha is not None and not sha_pattern.match(bundle_sha):
        raise bad("bundle.sha256 is not a SHA-256")
    return EngineManifest(
        version=text(engine, "version", "engine"),
        protocol=text(engine, "protocol", "engine"),
        release=release,
        platform=text(target, "platform", "target"),
        arch=text(target, "arch", "target"),
        libc=libc if isinstance(libc, str) else None,
        binary_file=text(binary, "file", "binary"),
        binary_sha256=binary_sha,
        bundle_file=None if bundle is None else text(bundle, "file", "bundle"),
        bundle_sha256=bundle_sha,
        node_version=text(node, "version", "node"),
        commit=commit if isinstance(commit, str) else None,
        dirty=dirty if isinstance(dirty, bool) else None,
    )


def host_target() -> tuple[str, str]:
    """``(platform, arch)`` as the manifest spells them (Node's ``process.*``)."""
    name = "win32" if sys.platform == "win32" else "darwin" if sys.platform == "darwin" else "linux"
    machine = platform.machine().lower()
    arch = "x64" if machine in ("amd64", "x86_64", "x64") else "arm64" if machine in ("arm64", "aarch64") else machine
    return name, arch


def package_version() -> str:
    return __version__


def _sdk_engine_version(version: str) -> str:
    """``X.Y.Z.postN`` embeds the engine ``X.Y.Z`` (ADR-073 D7).

    A dev wheel is ``X.Y.Z+dev.<commit>``: a local version PyPI refuses to host
    (``scripts/build-python-wheels.mjs --dev``), around the same engine ``X.Y.Z``.
    """
    return re.sub(r"(\.post\d+)?(\+[A-Za-z0-9.]+)?$", "", version, count=1)


def _run_node_version(node: str) -> tuple[int, int, int]:
    try:
        done = subprocess.run(  # noqa: S603 - absolute path, no shell, closed environment
            [node, "--version"],
            shell=False,
            capture_output=True,
            timeout=15,
            env=engine_environment(),
            cwd=os.path.dirname(node),
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        raise EngineError(
            "the executable named as Node could not be run to read its version",
            code="ENGINE_NODE_UNSUPPORTED",
        ) from None
    return parse_node_version(done.stdout.decode("ascii", "replace"))


def resolve(
    engine: Engine | None = None, *, require_hybrid_signatures: bool = False
) -> VerifiedEngine:
    """Finds and verifies the engine. Raises :class:`EngineError` or :class:`UsageError`."""
    chosen = Engine() if engine is None else engine
    node_arg = chosen.node
    if node_arg is None and os.environ.get("PCL_ENGINE") == "node":
        node_arg = os.environ.get("PCL_NODE")
        if not node_arg:
            raise UsageError(
                "PCL_ENGINE=node needs PCL_NODE, the absolute path of a node executable: "
                "node is never looked up in PATH or the working directory"
            )
    directory = Path(os.fspath(chosen.directory)) if chosen.directory is not None else Path(__file__).resolve().parent / "_engine"
    directory = directory.resolve()
    manifest = _read_manifest(directory)

    if manifest.protocol != PROTOCOL:
        raise EngineError(
            f"this engine speaks {manifest.protocol}; this SDK speaks {PROTOCOL}",
            code="ENGINE_MANIFEST_INVALID",
        )
    wanted = host_target()
    if (manifest.platform, manifest.arch) != wanted:
        raise EngineError(
            f"this engine is built for {manifest.platform}-{manifest.arch}, this machine is "
            f"{wanted[0]}-{wanted[1]}",
            code="ENGINE_MANIFEST_INVALID",
        )
    if manifest.version != _sdk_engine_version(package_version()):
        raise EngineError(
            f"pcl-sdk {package_version()} embeds engine {_sdk_engine_version(package_version())}, "
            f"but this directory holds engine {manifest.version}: a mix of versions",
            code="ENGINE_MANIFEST_INVALID",
        )

    variant: Literal["sea", "node"] = "sea" if node_arg is None else "node"
    if variant == "sea":
        name, expected = manifest.binary_file, manifest.binary_sha256
    else:
        if manifest.bundle_file is None or manifest.bundle_sha256 is None:
            raise EngineError(
                f"{MANIFEST_NAME} lists no bundle: this installation cannot run the Node variant",
                code="ENGINE_MANIFEST_INVALID",
            )
        name, expected = manifest.bundle_file, manifest.bundle_sha256
    if not _plain_name(name):
        raise EngineError(
            f"{MANIFEST_NAME} names {name!r}, which is not a plain file name in its own directory",
            code="ENGINE_MANIFEST_INVALID",
        )
    target = directory / name
    if not target.is_file():
        raise EngineError(f"{target} does not exist", code="ENGINE_NOT_FOUND")
    found = _sha256(target)
    if found != expected:
        raise EngineError(
            f"{name} does not match the digest recorded in {MANIFEST_NAME} "
            f"(expected sha256:{expected}, found sha256:{found}). This check detects a corrupt or "
            "partly installed package and a mix of versions between pcl-sdk and its engine; it is "
            "not a defence against someone who can write to the package directory, who could "
            "rewrite the manifest too. Reinstall pcl-sdk, with `pip install --require-hashes`.",
            code="ENGINE_DIGEST_MISMATCH",
        )

    if variant == "sea":
        node_version = parse_node_version(manifest.node_version)
        argv: tuple[str, ...] = (str(target),)
    else:
        assert node_arg is not None
        node_exe = os.fspath(node_arg)
        if not os.path.isabs(node_exe):
            raise UsageError(
                f"the Node path {node_exe!r} is not absolute: node is never looked up in PATH or "
                "the working directory"
            )
        if not os.path.isfile(node_exe):
            raise EngineError(f"{node_exe} is not a file", code="ENGINE_NOT_FOUND")
        node_version = _run_node_version(node_exe)
        check_node_supported(node_version)
        argv = (node_exe, str(target))
    if require_hybrid_signatures and not supports_ml_dsa(node_version):
        raise UsageError(
            f"require_hybrid_signatures needs ML-DSA, which Node v{node_version[0]}.{node_version[1]} "
            "cannot verify (it needs OpenSSL 3.5, in Node 24 and later): the classical half alone "
            "is never accepted. Use Node 24 or later, or the packaged engine"
        )
    return VerifiedEngine(
        argv=argv,
        cwd=str(directory),
        variant=variant,
        manifest=manifest,
        digest=f"sha256:{expected}",
        node=node_version,
        allow_net_flag=node_version[0] >= 25,
    )
