"""The engine as a child process, and how it is made to die (ADR-073 P7, P8).

- launched by **absolute path**, ``shell=False``, in place (never extracted to a
  shared temporary directory);
- Windows: created suspended, assigned to a Job Object with
  ``KILL_ON_JOB_CLOSE``, then resumed (``_winjob``): the engine and any child it
  spawns die with this process, whatever kills it;
- POSIX: a session of its own (``start_new_session``): ``Ctrl+C`` at the terminal
  is not delivered to it, and it is stopped by group, ``SIGTERM`` then
  ``SIGKILL`` after a grace period. A ``SIGKILLed`` parent closes the pipes: the
  engine exits on the end of its stdin (P7), which is the contract this relies
  on, and which the engine's own tests pin;
- an ``atexit`` net kills any engine still alive when Python exits.
"""

from __future__ import annotations

import atexit
import io
import os
import signal
import subprocess
import sys
import weakref
from collections.abc import Mapping, Sequence
from typing import IO, cast

from pcl_sdk._errors import EngineError

if sys.platform == "win32":
    from pcl_sdk._winjob import JobObject, resume_process

_CREATE_SUSPENDED = 0x00000004
_CREATE_NEW_PROCESS_GROUP = 0x00000200
_CREATE_NO_WINDOW = 0x08000000

_LIVE: weakref.WeakSet[EngineProcess] = weakref.WeakSet()


class EngineProcess:
    """A launched engine: its pipes, its exit, and the means to end it."""

    def __init__(self, popen: subprocess.Popen[bytes], job: object | None) -> None:
        self._popen = popen
        self._job = job
        assert popen.stdin is not None and popen.stdout is not None and popen.stderr is not None
        self.stdin: IO[bytes] = popen.stdin
        # ``Popen`` buffers its pipes: the stream has ``readline(n)`` and ``read1``.
        self.stdout: io.BufferedReader = cast(io.BufferedReader, popen.stdout)
        self.stderr: io.BufferedReader = cast(io.BufferedReader, popen.stderr)
        self.pid: int = popen.pid
        _LIVE.add(self)

    def poll(self) -> int | None:
        return self._popen.poll()

    def wait(self, timeout: float | None = None) -> int | None:
        """The exit code, or ``None`` when ``timeout`` elapsed first."""
        try:
            return self._popen.wait(timeout)
        except subprocess.TimeoutExpired:
            return None

    def close_stdin(self) -> None:
        """Ends the engine's input: it exits when stdin ends (P7)."""
        try:
            self.stdin.close()
        except OSError:
            pass

    def terminate(self) -> None:
        """Asks the engine to stop: ``SIGTERM`` to its group (POSIX); on Windows the
        end of stdin is the polite request, so this does nothing there."""
        if sys.platform != "win32":
            try:
                os.killpg(self.pid, signal.SIGTERM)
            except (ProcessLookupError, PermissionError):
                pass

    def kill(self) -> None:
        """Kills the engine and everything it started."""
        if sys.platform == "win32":
            job = self._job
            if isinstance(job, JobObject):
                job.terminate()
        else:
            try:
                os.killpg(self.pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass
        try:
            self._popen.kill()
        except OSError:
            pass

    def release(self) -> None:
        """Closes the pipes and, on Windows, the job (which kills what is left)."""
        for stream in (self.stdin, self.stdout, self.stderr):
            try:
                stream.close()
            except OSError:
                pass
        if sys.platform == "win32":
            job = self._job
            if isinstance(job, JobObject):
                job.close()
        _LIVE.discard(self)


def spawn(argv: Sequence[str], env: Mapping[str, str], cwd: str) -> EngineProcess:
    """Starts the engine. ``argv[0]`` is an absolute path; nothing is looked up."""
    if not argv or not os.path.isabs(argv[0]):
        raise EngineError(
            "the engine is launched by absolute path only; nothing is looked up in PATH "
            "or the working directory",
            code="ENGINE_START_FAILED",
        )
    job: object | None = None
    try:
        if sys.platform == "win32":
            job = JobObject()
            popen = subprocess.Popen(
                list(argv),
                shell=False,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                env=dict(env),
                cwd=cwd,
                close_fds=True,
                creationflags=_CREATE_SUSPENDED | _CREATE_NEW_PROCESS_GROUP | _CREATE_NO_WINDOW,
            )
            try:
                assert isinstance(job, JobObject)
                job.assign(popen.pid)
                resume_process(popen.pid)
            except BaseException:
                popen.kill()
                popen.wait()
                raise
        else:
            popen = subprocess.Popen(
                list(argv),
                shell=False,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                env=dict(env),
                cwd=cwd,
                close_fds=True,
                start_new_session=True,
            )
    except OSError as error:
        if sys.platform == "win32" and isinstance(job, JobObject):
            job.close()
        raise EngineError(
            f"the engine could not be started ({type(error).__name__}, errno {error.errno}); "
            "on Windows it must be placed in a Job Object before it runs (ADR-073 P7), "
            "and no fallback exists",
            code="ENGINE_START_FAILED",
        ) from None
    return EngineProcess(popen, job)


def _kill_survivors() -> None:
    for process in list(_LIVE):
        process.kill()


atexit.register(_kill_survivors)
