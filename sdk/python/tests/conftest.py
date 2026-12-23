"""Shared fixtures: the real engine when there is one, a fake engine for faults.

The real engine is a build artefact (``node scripts/build-engine-sea.mjs`` writes
``dist/engine/<platform>-<arch>/``). Tests that need it are marked ``engine`` and
look for it in ``PCL_TEST_ENGINE_DIR`` first, then in the repository's ``dist``.
When there is none they are **skipped, naming how to get one**; with
``PCL_REQUIRE_ENGINE=1`` (CI) a missing engine is a failure, never a skip.
"""

from __future__ import annotations

import json
import os
import sys
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest

from pcl_sdk import Engine
from pcl_sdk._launch import host_target

REPO = Path(__file__).resolve().parents[3]
TESTS = Path(__file__).resolve().parent
FAKE_ENGINE = TESTS / "fake_engine.py"


def _engine_dir() -> Path | None:
    explicit = os.environ.get("PCL_TEST_ENGINE_DIR")
    if explicit:
        return Path(explicit)
    platform_, arch = host_target()
    candidate = REPO / "dist" / "engine" / f"{platform_}-{arch}"
    return candidate if (candidate / "engine-manifest.json").is_file() else None


ENGINE_DIR = _engine_dir()


def pytest_collection_modifyitems(config: pytest.Config, items: list[pytest.Item]) -> None:
    if ENGINE_DIR is not None and (ENGINE_DIR / "engine-manifest.json").is_file():
        return
    needs_engine = [item for item in items if "engine" in item.keywords]
    if os.environ.get("PCL_REQUIRE_ENGINE") == "1" and needs_engine:
        pytest.exit("PCL_REQUIRE_ENGINE=1 and no engine was found (PCL_TEST_ENGINE_DIR, dist/engine)", returncode=2)
    skip = pytest.mark.skip(
        reason=(
            "no engine built here: run `node scripts/build-engine-sea.mjs` (dist/engine/<platform>-<arch>) "
            "or set PCL_TEST_ENGINE_DIR"
        )
    )
    for item in needs_engine:
        item.add_marker(skip)


@pytest.fixture(autouse=True)
def generous_engine_start(monkeypatch: pytest.MonkeyPatch) -> None:
    """A 112 MB engine starts in seconds on an idle host and in minutes on a saturated one.

    The SDK's default (``Bridge.start_timeout``, 60 s) is a production bound; a test must not turn host
    load into a failure, so the tests' runtimes wait up to ten minutes unless a test asks otherwise.
    """
    from datetime import timedelta

    from pcl_sdk._extensions import Bridge

    original = Bridge.__init__

    def init(self: Bridge, *args: Any, **kwargs: Any) -> None:
        kwargs.setdefault("start_timeout", timedelta(minutes=10))
        original(self, *args, **kwargs)

    monkeypatch.setattr(Bridge, "__init__", init)


@pytest.fixture(scope="session")
def engine() -> Engine:
    """The real engine this run uses."""
    assert ENGINE_DIR is not None
    return Engine(directory=ENGINE_DIR)


@pytest.fixture(scope="session")
def engine_dir() -> Path:
    assert ENGINE_DIR is not None
    return ENGINE_DIR


@pytest.fixture
def fake_engine_command(tmp_path: Path) -> Callable[..., list[str]]:
    """``fake_engine_command("script", script=[...], log=path)`` → the argv starting the stand-in."""

    counter = [0]

    def command(
        mode: str,
        output: str | None = None,
        *,
        script: list[dict[str, Any]] | None = None,
        log: str | os.PathLike[str] | None = None,
    ) -> list[str]:
        argv = [sys.executable, "-u", str(FAKE_ENGINE), mode]
        if output is not None:
            argv += ["--out", output]
        if script is not None:
            counter[0] += 1
            path = tmp_path / f"script-{counter[0]}.json"
            path.write_text(json.dumps(script), encoding="utf8")
            argv += ["--script", str(path)]
        if log is not None:
            argv += ["--log", os.fspath(log)]
        return argv

    return command


@dataclass(slots=True)
class FrameTap:
    """Every frame a channel wrote and read, for tests that look at the wire."""

    sent: list[bytes] = field(default_factory=list)
    received: list[dict[str, Any]] = field(default_factory=list)

    def text(self) -> str:
        return b"\n".join(self.sent).decode("utf-8", "replace") + "\n" + "\n".join(str(f) for f in self.received)


@pytest.fixture
def tap(monkeypatch: pytest.MonkeyPatch) -> FrameTap:
    """Records every frame of every channel opened while the test runs."""
    from pcl_sdk import _channel

    recorded = FrameTap()
    write = _channel.Channel._write
    handle = _channel.Channel._handle_frame

    def spy_write(self: Any, data: bytes) -> None:
        recorded.sent.append(data)
        write(self, data)

    def spy_handle(self: Any, frame: Any) -> None:
        recorded.received.append(dict(frame))
        handle(self, frame)

    monkeypatch.setattr(_channel.Channel, "_write", spy_write)
    monkeypatch.setattr(_channel.Channel, "_handle_frame", spy_handle)
    return recorded


@pytest.fixture
async def workdir(tmp_path: Path) -> AsyncIterator[Path]:
    """A scratch directory that is its own project (a ``pcl.json`` marks it)."""
    (tmp_path / "pcl.json").write_text('{"name": "scratch", "version": "0.0.0"}', encoding="utf8")
    yield tmp_path
