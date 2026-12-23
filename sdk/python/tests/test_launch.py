"""Locating, verifying and launching the engine (ADR-073 P6, P8, P9, P15).

Everything that needs no real engine uses a directory of small stand-in files with
a manifest that is right for them; the properties are the launcher's, not Node's.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

import pcl_sdk
from pcl_sdk import Engine, EngineError, UsageError
from pcl_sdk import _launch, _process
from pcl_sdk._counters import PROCESS_COUNTERS
from pcl_sdk._launch import engine_environment, host_target, resolve
from support import ENGINE_VERSION

PLATFORM, ARCH = host_target()


def make_engine_dir(
    root: Path,
    *,
    version: str = ENGINE_VERSION,
    binary: bytes = b"binary-bytes",
    bundle: bytes | None = b"bundle-bytes",
    platform_: str = PLATFORM,
    arch: str = ARCH,
    binary_name: str = "pcl-engine.bin",
    bundle_name: str = "pcl-engine.mjs",
    node_version: str = "v26.8.1",
) -> Path:
    root.mkdir(parents=True, exist_ok=True)
    (root / binary_name).write_bytes(binary)
    manifest: dict[str, Any] = {
        "format": "pcl.engine.manifest.v1",
        "engine": {"version": version, "protocol": "pcl.engine.v1"},
        "release": False,
        "target": {"platform": platform_, "arch": arch, "libc": None},
        "binary": {"file": binary_name, "sha256": hashlib.sha256(binary).hexdigest(), "bytes": len(binary)},
        "node": {"version": node_version, "lts": None, "versions": {}},
        "packages": [],
        "source": {"commit": "abc", "dirty": False},
    }
    if bundle is not None:
        (root / bundle_name).write_bytes(bundle)
        manifest["bundle"] = {"file": bundle_name, "sha256": hashlib.sha256(bundle).hexdigest(), "bytes": len(bundle)}
    (root / "engine-manifest.json").write_text(json.dumps(manifest), encoding="utf8")
    return root


# ── P6: the environment ───────────────────────────────────────────────────────

POLLUTED = {
    "NODE_OPTIONS": "--require /tmp/evil.js",
    "NODE_PATH": "/tmp/evil",
    "NODE_EXTRA_CA_CERTS": "/tmp/ca.pem",
    "NODE_DEBUG": "http",
    "OPENAI_API_KEY": "sk-from-the-host-environment",
    "ANTHROPIC_API_KEY": "sk-ant-from-the-host-environment",
    "PCL_REGISTRY_PASSWORD": "registry-secret",
    "HTTPS_PROXY": "http://proxy.invalid:3128",
    "PATH": os.environ.get("PATH", "/usr/bin"),
    "HOME": "/home/someone",
    "AWS_SECRET_ACCESS_KEY": "aws-secret",
    "SystemRoot": os.environ.get("SystemRoot", "C:\\Windows"),
}

ALLOWED = {"SystemRoot": POLLUTED["SystemRoot"]} if sys.platform == "win32" else {}


def test_engine_env_is_exactly_the_allowlist(
    fake_engine_command: Callable[..., list[str]], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The function, over a polluted environment...
    assert engine_environment(POLLUTED) == ALLOWED
    assert _launch.ENV_ALLOWLIST == tuple(ALLOWED)
    # ...and the process that really starts, whose environment a stand-in dumps.
    for name, value in POLLUTED.items():
        monkeypatch.setenv(name, value)
    out = tmp_path / "environ.json"
    process = _process.spawn(fake_engine_command("env-dump", str(out)), engine_environment(), str(tmp_path))
    try:
        for _ in range(100):
            if out.is_file() and out.stat().st_size > 0:
                break
            process.wait(0.1)
    finally:
        process.kill()
        process.wait(5)
        process.release()
    seen = json.loads(out.read_text("utf8"))
    if sys.platform == "win32":
        # Windows names have no case; the interpreter spells them upper-case.
        seen = {k.upper(): v for k, v in seen.items()}
        expected = {k.upper(): v for k, v in ALLOWED.items()}
        assert not [k for k in seen if k.startswith("NODE_")]
        assert not [k for k in seen if k not in expected and not k.startswith("PY")]
        assert {k: v for k, v in seen.items() if k in expected} == expected
    else:
        assert seen == ALLOWED


@pytest.mark.posix
@pytest.mark.skipif(sys.platform == "win32", reason="CI only, not run here: reads /proc/<pid>/environ (Linux)")
def test_engine_env_in_proc_environ_is_exactly_the_allowlist(
    fake_engine_command: Callable[..., list[str]], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "sk-from-the-host-environment")
    process = _process.spawn(fake_engine_command("hold"), engine_environment(), str(tmp_path))
    try:
        data = Path(f"/proc/{process.pid}/environ").read_bytes()
        assert data == b""
    finally:
        process.kill()
        process.wait(5)
        process.release()


@pytest.mark.engine
def test_node_options_is_not_honoured(engine_dir: Path, tmp_path: Path) -> None:
    """The packaged engine ignores ``NODE_OPTIONS`` (ADR-073 T8, P6), proved on the real binary.

    The binary is started directly, with a poisoned environment the launcher would never
    pass: a ``--require`` of a file that leaves a mark, and a flag that breaks Ajv's code
    generation. Had either been honoured the mark would exist, or ``engine/initialize``
    would fail. It answers.
    """
    manifest = json.loads((engine_dir / "engine-manifest.json").read_text("utf8"))
    exe = engine_dir / manifest["binary"]["file"]
    mark = tmp_path / "evil-ran.txt"
    evil = tmp_path / "evil.cjs"
    evil.write_text(f"require('fs').writeFileSync({json.dumps(str(mark))}, 'ran')", encoding="utf8")
    env = {**engine_environment(), "NODE_OPTIONS": f'--disallow-code-generation-from-strings --require "{evil.as_posix()}"'}
    corpus = Path(__file__).resolve().parents[3] / "tests/engine-protocol/conformance/01-initialize.json"
    frame = json.loads(corpus.read_text("utf8"))["exchange"][0]["frame"]
    process = subprocess.Popen(  # noqa: S603 - the test's own binary
        [str(exe)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=env, cwd=str(engine_dir)
    )
    try:
        assert process.stdin is not None and process.stdout is not None
        process.stdin.write((json.dumps(frame) + "\n").encode())
        process.stdin.flush()
        reply = json.loads(process.stdout.readline())
    finally:
        if process.stdin:
            process.stdin.close()
        process.wait(30)
    assert "result" in reply, reply
    assert not mark.exists(), "NODE_OPTIONS ran code inside the engine"
    # And the launcher never passes one.
    assert not any(k.startswith("NODE_") for k in engine_environment({**os.environ, **POLLUTED}))


# ── P8: the digest, honestly ──────────────────────────────────────────────────


def test_a_clean_engine_directory_verifies(tmp_path: Path) -> None:
    verified = resolve(Engine(directory=make_engine_dir(tmp_path)))
    assert verified.variant == "sea"
    assert os.path.isabs(verified.argv[0])
    assert verified.digest == "sha256:" + hashlib.sha256(b"binary-bytes").hexdigest()
    assert verified.node == (26, 8, 1)


def test_tampered_engine_digest_refused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    root = make_engine_dir(tmp_path)
    (root / "pcl-engine.bin").write_bytes(b"binary-bytez")  # one byte differs
    before = PROCESS_COUNTERS.snapshot()["digest-refused"]
    spawned: list[object] = []
    monkeypatch.setattr(_process.subprocess, "Popen", lambda *a, **k: spawned.append(a))
    with pytest.raises(EngineError) as refused:
        pcl_sdk.engine_info(Engine(directory=root))
    assert refused.value.code == "ENGINE_DIGEST_MISMATCH"
    text = refused.value.message
    # P8: said honestly. What the check protects, and what it does not.
    assert "corrupt or partly installed" in text and "mix of versions" in text
    assert "not a defence against someone who can write to the package directory" in text
    assert "--require-hashes" in text
    assert spawned == [], "nothing was launched"
    assert before == PROCESS_COUNTERS.snapshot()["digest-refused"]  # engine_info is not a launch


async def test_a_tampered_engine_is_refused_by_open_before_any_process_exists_and_is_counted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = make_engine_dir(tmp_path)
    (root / "pcl-engine.bin").write_bytes(b"binary-bytez")
    spawned: list[object] = []
    monkeypatch.setattr(_process.subprocess, "Popen", lambda *a, **k: spawned.append(a))
    before = PROCESS_COUNTERS.snapshot()["digest-refused"]
    with pytest.raises(EngineError) as refused:
        await pcl_sdk.Runtime.start(pcl_sdk.ProgramText("persona A { intent: \"x\" }"), engine=Engine(directory=root))
    assert refused.value.code == "ENGINE_DIGEST_MISMATCH"
    assert spawned == []
    assert PROCESS_COUNTERS.snapshot()["digest-refused"] == before + 1


@pytest.mark.parametrize(
    ("change", "code", "fragment"),
    [
        ({"version": "1.0.0"}, "ENGINE_MANIFEST_INVALID", "a mix of versions"),
        ({"platform_": "plan9"}, "ENGINE_MANIFEST_INVALID", "is built for plan9"),
        ({"binary_name": "../escape.bin"}, "ENGINE_MANIFEST_INVALID", "not a plain file name"),
    ],
)
def test_a_manifest_that_does_not_fit_this_installation_is_refused(
    tmp_path: Path, change: dict[str, str], code: str, fragment: str
) -> None:
    root = tmp_path / "e"
    if "binary_name" in change:
        # The manifest names a file outside its own directory.
        root = make_engine_dir(root)
        manifest = json.loads((root / "engine-manifest.json").read_text("utf8"))
        manifest["binary"]["file"] = change["binary_name"]
        (root / "engine-manifest.json").write_text(json.dumps(manifest), encoding="utf8")
    else:
        make_engine_dir(root, **change)  # type: ignore[arg-type]
    with pytest.raises(EngineError) as refused:
        resolve(Engine(directory=root))
    assert refused.value.code == code and fragment in refused.value.message


def test_a_directory_with_no_manifest_says_what_would_unblock_it(tmp_path: Path) -> None:
    with pytest.raises(EngineError) as refused:
        resolve(Engine(directory=tmp_path))
    assert refused.value.code == "ENGINE_NOT_FOUND"
    assert "platform wheel" in refused.value.message and "build-engine-sea.mjs" in refused.value.message


def test_a_post_release_of_the_sdk_still_finds_its_engine(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    root = make_engine_dir(tmp_path)
    monkeypatch.setattr(_launch, "__version__", ENGINE_VERSION + ".post3")
    assert resolve(Engine(directory=root)).manifest.version == ENGINE_VERSION


def test_a_dev_wheel_finds_the_engine_it_was_built_around(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    root = make_engine_dir(tmp_path)
    monkeypatch.setattr(_launch, "__version__", ENGINE_VERSION + "+dev.7075514a1041")
    assert resolve(Engine(directory=root)).manifest.version == ENGINE_VERSION


def test_another_engine_version_is_still_a_mix_of_versions(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    root = make_engine_dir(tmp_path, version="0.0.1")
    monkeypatch.setattr(_launch, "__version__", ENGINE_VERSION + "+dev.7075514a1041")
    with pytest.raises(EngineError) as refused:
        resolve(Engine(directory=root))
    assert "a mix of versions" in refused.value.message


def test_engine_launched_by_absolute_path_without_shell(
    fake_engine_command: Callable[..., list[str]], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[tuple[Any, dict[str, Any]]] = []
    real = subprocess.Popen

    def recording(*args: Any, **kwargs: Any) -> Any:
        calls.append((args, kwargs))
        return real(*args, **kwargs)

    monkeypatch.setattr(_process.subprocess, "Popen", recording)
    process = _process.spawn(fake_engine_command("hold"), engine_environment(), str(tmp_path))
    try:
        (args, kwargs), = calls
        assert os.path.isabs(args[0][0])
        assert kwargs["shell"] is False
        assert kwargs["env"] == engine_environment()
        assert os.path.isabs(kwargs["cwd"])
        assert kwargs["close_fds"] is True
        if sys.platform == "win32":
            assert kwargs["creationflags"] & 0x4, "created suspended: it must be in its job before it runs"
        else:
            assert kwargs["start_new_session"] is True
    finally:
        process.kill()
        process.wait(5)
        process.release()
    for relative in ("python", "./python", "pcl-engine"):
        with pytest.raises(EngineError) as refused:
            _process.spawn([relative], {}, str(tmp_path))
        assert refused.value.code == "ENGINE_START_FAILED" and "absolute path" in refused.value.message
    assert len(calls) == 1, "a relative command never reached Popen"


# ── P9: the Node variant ──────────────────────────────────────────────────────


def test_node_variant_refuses_path_lookup(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    root = make_engine_dir(tmp_path)

    def forbidden(*_a: object, **_k: object) -> None:
        raise AssertionError("node was looked up in PATH")

    monkeypatch.setattr(shutil, "which", forbidden)
    for relative in ("node", "./node", "node.exe", "bin/node"):
        with pytest.raises(UsageError) as refused:
            resolve(Engine(directory=root, node=relative))
        assert "never looked up in PATH or the working directory" in str(refused.value)
    monkeypatch.setenv("PCL_ENGINE", "node")
    monkeypatch.delenv("PCL_NODE", raising=False)
    with pytest.raises(UsageError) as missing:
        resolve(Engine(directory=root))
    assert "PCL_NODE" in str(missing.value)
    monkeypatch.setenv("PCL_NODE", "node")
    with pytest.raises(UsageError):
        resolve(Engine(directory=root))


def test_node_variant_refuses_a_modified_chunk(tmp_path: Path) -> None:
    root = make_engine_dir(tmp_path)
    (root / "pcl-engine.mjs").write_bytes(b"bundle-bytez")
    with pytest.raises(EngineError) as refused:
        resolve(Engine(directory=root, node=sys.executable))
    assert refused.value.code == "ENGINE_DIGEST_MISMATCH"
    assert "pcl-engine.mjs" in refused.value.message


def test_node_variant_refuses_hybrid_without_mldsa(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    root = make_engine_dir(tmp_path)
    monkeypatch.setattr(_launch, "_run_node_version", lambda _node: (22, 13, 0))
    engine = Engine(directory=root, node=sys.executable)
    assert resolve(engine).node == (22, 13, 0)  # Node 22.13 runs the engine...
    with pytest.raises(UsageError) as refused:
        resolve(engine, require_hybrid_signatures=True)  # ...but cannot verify ML-DSA
    assert "ML-DSA" in str(refused.value) and "classical half alone is never accepted" in str(refused.value)
    monkeypatch.setattr(_launch, "_run_node_version", lambda _node: (24, 0, 0))
    assert resolve(engine, require_hybrid_signatures=True).node == (24, 0, 0)


@pytest.mark.parametrize("version", [(18, 20, 0), (20, 0, 0), (22, 12, 9), (23, 5, 0)])
def test_a_node_the_engine_cannot_run_on_is_refused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, version: tuple[int, int, int]) -> None:
    root = make_engine_dir(tmp_path)
    monkeypatch.setattr(_launch, "_run_node_version", lambda _node: version)
    with pytest.raises(EngineError) as refused:
        resolve(Engine(directory=root, node=sys.executable))
    assert refused.value.code == "ENGINE_NODE_UNSUPPORTED"


def test_the_executable_named_as_node_must_answer_with_a_node_version(tmp_path: Path) -> None:
    root = make_engine_dir(tmp_path)
    with pytest.raises(EngineError) as refused:
        resolve(Engine(directory=root, node=sys.executable))  # python --version: "Python 3.13.0"
    assert refused.value.code == "ENGINE_NODE_UNSUPPORTED"


def test_the_node_variant_launch_line_is_the_bundle_under_explicit_permissions(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from pcl_sdk._permissions import FsGrants

    root = make_engine_dir(tmp_path)
    monkeypatch.setattr(_launch, "_run_node_version", lambda _node: (26, 8, 1))
    verified = resolve(Engine(directory=root, node=sys.executable))
    command = verified.command(FsGrants(read=("C:/a b",), write=("C:/w",), net=True))
    assert command[0] == sys.executable and command[1] == "--permission"
    assert "--allow-fs-read=C:/a b" in command and "--allow-fs-write=C:/w" in command and "--allow-net" in command
    assert command[-1].endswith("pcl-engine.mjs")
    assert not any(c.startswith(("--allow-child-process", "--allow-worker", "--allow-addons")) for c in command)
    sea = resolve(Engine(directory=root)).command(FsGrants(read=("C:/a b",)))
    assert sea[1] == '--node-options=--allow-fs-read="C:/a b"', "the SEA takes its flags in one quoted string"


def test_engine_info_shows_the_embedded_node(tmp_path: Path) -> None:
    info = pcl_sdk.engine_info(Engine(directory=make_engine_dir(tmp_path)))
    assert info.node == "v26.8.1" and info.protocol == "pcl.engine.v1" and info.variant == "sea"
    assert info.release is False and info.commit == "abc"
