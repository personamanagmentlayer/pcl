"""The API as a type checker sees it (ADR-073 D4 amended E, J; mypy 1.19.1, ``--strict``).

What is claimed, and only that:

- a ``Program[C]`` checks the handlers against ``C`` (a forgotten capability is an error)
  when ``C`` is bound to an **annotated variable**; with an inline dict literal mypy
  answers "Cannot infer value of type parameter" (measured on 1.19.1), which is not the
  check, so inline checking is not claimed;
- ``send(Persona[A], args=...)`` checks ``args``;
- the two colours are different types: an ``async`` provider is refused by the sync
  facade by the type checker, and a sync one by the async facade;
- ``Runtime`` and ``RemoteRuntime`` both satisfy ``Runner``;
- ``RemoteRuntime`` has no ``caller`` and no ``args``: a call that passes one is an error.

``pyright`` is not installed on the host this was written on and is not run here.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

SRC = Path(__file__).resolve().parents[1] / "src"

pytest.importorskip("mypy", reason="mypy is the type checker this suite exercises")


def mypy(tmp_path: Path, source: str) -> tuple[int, str]:
    target = tmp_path / "sample.py"
    target.write_text(source, encoding="utf8")
    done = subprocess.run(
        [sys.executable, "-m", "mypy", "--strict", "--no-incremental", "--cache-dir", str(tmp_path / ".cache"), str(target)],
        capture_output=True,
        text=True,
        env={"MYPYPATH": str(SRC), "PATH": __import__("os").environ["PATH"], "SystemRoot": __import__("os").environ.get("SystemRoot", "")},
        cwd=tmp_path,
        timeout=600,
        check=False,
    )
    return done.returncode, done.stdout + done.stderr


PRELUDE = '''
from __future__ import annotations

import asyncio
from collections.abc import Mapping
from typing import Literal, NotRequired, TypedDict

import pcl_sdk
import pcl_sdk.sync as psync
from pcl_sdk import CapabilityContext, JsonValue, Persona, Program, Runner, Workflow


class SearchInput(TypedDict):
    query: str


class SearchOutput(TypedDict):
    total: int


class ReviewerArgs(TypedDict):
    rigor: Literal["Quick", "Audit"]


class OtherArgs(TypedDict):
    depth: int


class Capabilities(TypedDict):
    Search: "object"
    Fetch: "object"


PROGRAM: Program[Capabilities] = Program(entry="app.pcl", surface="x")
REVIEWER: Persona[ReviewerArgs] = Persona("Reviewer")
'''


def test_the_documented_calls_type_check(tmp_path: Path) -> None:
    code, output = mypy(
        tmp_path,
        PRELUDE
        + '''

async def search(args: SearchInput, ctx: CapabilityContext) -> SearchOutput:
    return {"total": 1}


async def main(remote: pcl_sdk.RemoteRuntime) -> None:
    caps: Capabilities = {"Search": search, "Fetch": search}
    audit: ReviewerArgs = {"rigor": "Audit"}
    quick: ReviewerArgs = {"rigor": "Quick"}
    async with pcl_sdk.Runtime.open(PROGRAM, root=".", capabilities=caps) as rt:
        await rt.send(REVIEWER, "go", args=audit)
        await rt.send("Reviewer", "go", args={"anything": "goes"})
        runner: Runner = rt
        other: Runner = remote
        await runner.send("Reviewer", "x")
        await other.send("Reviewer", "x")
        async for piece in rt.stream("Reviewer", "x"):
            print(piece.text)
    with psync.Runtime.open("app.pcl", root=".") as srt:
        srt.send(REVIEWER, "go", args=quick)


asyncio.run(main(pcl_sdk.RemoteRuntime("https://pcl.internal", token="t")))
''',
    )
    assert code == 0, output


@pytest.mark.parametrize(
    ("body", "message"),
    [
        pytest.param(
            '''
async def go() -> None:
    caps: Capabilities = {"Search": 1}  # a capability is forgotten
    async with pcl_sdk.Runtime.open(PROGRAM, root=".", capabilities=caps) as rt:
        pass
''',
            'Missing key "Fetch"',
            id="a-capability-is-left-out",
        ),
        pytest.param(
            '''
async def go(rt: pcl_sdk.Runtime) -> None:
    other: OtherArgs = {"depth": 1}
    await rt.send(REVIEWER, "go", args=other)
''',
            'Cannot infer value of type parameter "A" of "send" of "Runtime"',
            id="args-of-another-persona-are-refused",
        ),
        pytest.param(
            '''
async def go(rt: pcl_sdk.Runtime) -> None:
    await rt.send(REVIEWER, "go", args={"rigor": "Audit"})
''',
            'Cannot infer value of type parameter "A" of "send" of "Runtime"',
            id="inline-args-literal-is-not-checked-and-says-so",
        ),
        pytest.param(
            '''
async def go(rt: pcl_sdk.Runtime) -> None:
    async with pcl_sdk.Runtime.open(PROGRAM, root=".", capabilities={"Search": 1, "Fetch": 2}) as rt2:
        pass
''',
            "Cannot infer value of type parameter",
            id="an-inline-literal-is-not-checked-and-says-so",
        ),
        pytest.param(
            '''
class Mine(pcl_sdk.Provider):
    name = "x"
    async def generate(self, request: pcl_sdk.GenerationRequest) -> pcl_sdk.GenerationResponse:
        raise NotImplementedError


def go() -> None:
    psync.Runtime.open("app.pcl", providers={"py": Mine()})
''',
            "Dict entry 0 has incompatible type",
            id="an-async-provider-in-the-sync-facade",
        ),
        pytest.param(
            '''
async def go(remote: pcl_sdk.RemoteRuntime) -> None:
    await remote.send("Reviewer", "x", caller="alice")
''',
            'Unexpected keyword argument "caller"',
            id="the-remote-has-no-caller",
        ),
        pytest.param(
            '''
async def go(remote: pcl_sdk.RemoteRuntime) -> None:
    await remote.send("Reviewer", "x", args={"a": "b"})
''',
            'Unexpected keyword argument "args"',
            id="the-remote-has-no-args",
        ),
        pytest.param(
            '''
async def go() -> None:
    await pcl_sdk.Runtime.start("app.pcl", sharedBudgets={})
''',
            'No overload variant of "start" of "Runtime" matches argument types',
            id="an-option-the-sdk-does-not-expose",
        ),
    ],
)
def test_what_the_checker_refuses(tmp_path: Path, body: str, message: str) -> None:
    code, output = mypy(tmp_path, PRELUDE + body)
    assert code == 1, output
    assert message in output, output


