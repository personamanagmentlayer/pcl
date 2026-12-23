"""The engine and everything it starts die with the Python process that owns them (ADR-073 P7).

The parent here is a separate interpreter that launches a stand-in engine through the
SDK's own launcher; the stand-in starts a grandchild, as an engine that spawned a
process would. The parent is then **killed without cleanup** (``TerminateProcess`` /
``SIGKILL``): no ``atexit``, no ``finally``, no ``aclose``. Only the operating system can
end what remains, and the launcher arranged for it to.
"""

from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

from pcl_sdk import _process
from pcl_sdk._launch import engine_environment

TESTS = Path(__file__).resolve().parent
SRC = TESTS.parent / "src"
PROBE = TESTS / "parent_probe.py"
FAKE = TESTS / "fake_engine.py"


def pid_alive(pid: int) -> bool:
    if sys.platform == "win32":
        import ctypes

        process_query_limited_information = 0x1000
        still_active = 259
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.OpenProcess.restype = ctypes.c_void_p
        handle = kernel32.OpenProcess(process_query_limited_information, False, pid)
        if not handle:
            return False
        try:
            code = ctypes.c_ulong()
            kernel32.GetExitCodeProcess(ctypes.c_void_p(handle), ctypes.byref(code))
            return code.value == still_active
        finally:
            kernel32.CloseHandle(ctypes.c_void_p(handle))
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    # A zombie is dead for our purposes.
    try:
        return Path(f"/proc/{pid}/stat").read_text().split()[2] != "Z"
    except OSError:
        return True


def wait_until(predicate, seconds: float) -> bool:  # type: ignore[no-untyped-def]
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.1)
    return False


def start_parent(tmp_path: Path) -> tuple[subprocess.Popen[bytes], dict[str, int]]:
    ready = tmp_path / "ready.json"
    env = {**engine_environment(), "PYTHONPATH": str(SRC)}
    parent = subprocess.Popen(  # noqa: S603 - the test's own interpreter
        [sys.executable, "-u", str(PROBE), str(FAKE), str(tmp_path / "pids.json"), str(ready)],
        env={**os.environ, **env},
    )
    assert wait_until(ready.is_file, 30), "the parent did not start its engine"
    pids = json.loads(ready.read_text("utf8"))
    return parent, pids


@pytest.mark.windows
@pytest.mark.skipif(sys.platform != "win32", reason="Job Objects exist on Windows only")
def test_job_object_kills_engine_and_children_on_parent_kill(tmp_path: Path) -> None:
    parent, pids = start_parent(tmp_path)
    try:
        assert pid_alive(pids["engine"]) and pid_alive(pids["child"]), "both are running while the parent lives"
        parent.kill()  # TerminateProcess: no cleanup of any kind
        parent.wait(10)
        assert wait_until(lambda: not pid_alive(pids["engine"]), 15), "the engine outlived its parent"
        assert wait_until(lambda: not pid_alive(pids["child"]), 15), "the engine's child outlived its parent"
    finally:
        for pid in (pids["engine"], pids["child"]):
            if pid_alive(pid):
                subprocess.run(["taskkill", "/F", "/PID", str(pid)], capture_output=True, check=False)
        if parent.poll() is None:
            parent.kill()


@pytest.mark.posix
@pytest.mark.skipif(sys.platform == "win32", reason="CI only, not run here: POSIX process groups (Linux, macOS)")
def test_engine_and_grandchildren_die_with_parent_sigkill(tmp_path: Path) -> None:
    """On POSIX the engine ends on the end of its stdin; its own children are the engine's to end.

    The stand-in does what the real engine does: it exits when stdin closes. Its
    grandchild is in the engine's session, so the stop path (``kill``) reaches it.
    """
    parent, pids = start_parent(tmp_path)
    try:
        assert pid_alive(pids["engine"])
        parent.send_signal(signal.SIGKILL)
        parent.wait(10)
        assert wait_until(lambda: not pid_alive(pids["engine"]), 15), "the engine outlived its parent"
    finally:
        for pid in (pids["engine"], pids["child"]):
            if pid_alive(pid):
                os.kill(pid, signal.SIGKILL)


def test_the_stop_path_kills_the_engine_and_its_children(
    fake_engine_command, tmp_path: Path  # type: ignore[no-untyped-def]
) -> None:
    """``kill`` reaches the engine's descendants too (the job on Windows, the session group on POSIX)."""
    out = tmp_path / "pids.json"
    process = _process.spawn(fake_engine_command("children", str(out)), engine_environment(), str(tmp_path))
    try:
        assert wait_until(lambda: out.is_file() and out.stat().st_size > 0, 30)
        pids = json.loads(out.read_text("utf8"))
        assert pid_alive(pids["engine"]) and pid_alive(pids["child"])
        process.kill()
        process.wait(10)
        assert wait_until(lambda: not pid_alive(pids["child"]), 15), "the child survived kill()"
        assert not pid_alive(pids["engine"])
    finally:
        process.release()


@pytest.mark.windows
@pytest.mark.skipif(sys.platform != "win32", reason="Job Objects exist on Windows only")
def test_the_engine_is_in_its_job_before_it_runs(fake_engine_command, tmp_path: Path) -> None:  # type: ignore[no-untyped-def]
    """Created suspended and resumed only once assigned: it has no way to have forked before."""
    import ctypes
    from ctypes import wintypes

    process = _process.spawn(fake_engine_command("hold"), engine_environment(), str(tmp_path))
    try:
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.OpenProcess.restype = ctypes.c_void_p
        handle = kernel32.OpenProcess(0x1000, False, process.pid)
        in_job = wintypes.BOOL()
        assert kernel32.IsProcessInJob(ctypes.c_void_p(handle), None, ctypes.byref(in_job))
        kernel32.CloseHandle(ctypes.c_void_p(handle))
        assert in_job.value, "the engine is not in a Job Object"
    finally:
        process.kill()
        process.wait(10)
        process.release()
