"""``check``, ``generate``, ``evaluate``, ``registry`` and the grants that make them possible (ADR-073 D4, D8, P11, P15).

The engine runs under Node's permission model with exactly the grants the host's own
arguments imply. These tests go through the real engine and the real filesystem, and
compare the SDK's answers with the CLI's where the ADR demands parity.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

import pcl_sdk
from pcl_sdk import (
    AuditLog,
    DirectoryCheckpoints,
    Engine,
    EngineError,
    GenerationRequest,
    GenerationResponse,
    PclError,
    ProgramError,
    ProgramText,
    RegistryBackend,
    Secret,
    WorkflowConfigurationError,
)
from pcl_sdk._options import Settings
from pcl_sdk._session import open_session
from support import PERSONA, WORKFLOW, ScriptedProvider

pytestmark = pytest.mark.engine

REPO = Path(__file__).resolve().parents[3]
TSX = REPO / "node_modules" / "tsx" / "dist" / "cli.mjs"

BAD = 'persona A {\n  intent: "x"\n  provider: nope\n  tone: sparkly\n}\npersona A {\n  intent: "y"\n}\n'
GOOD = 'persona Analyst {\n  intent: "Summarize incidents"\n  tone: formal\n}\n'


def cli(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["node", str(TSX), str(REPO / "src/cli/index.ts"), *args],
        capture_output=True,
        text=True,
        cwd=REPO,
        timeout=240,
        check=False,
        env={"PATH": __import__("os").environ["PATH"], "SystemRoot": __import__("os").environ.get("SystemRoot", ""), "NO_COLOR": "1"},
    )


needs_cli = pytest.mark.skipif(
    shutil.which("node") is None or not TSX.is_file(), reason="the CLI cannot be run here: node or node_modules/tsx is missing"
)


Parsed = tuple[str, str, str | None, int | None, int | None]


def cli_diagnostics(output: str) -> list[Parsed]:
    """``pcl check``'s text as (code, message, suggestion, line, column).

    The CLI prints the message, then the span in a frame, then ``= help: <suggestion>``.
    """
    found: list[Parsed] = []
    lines = output.splitlines()
    for index, line in enumerate(lines):
        match = re.match(r"^(?:error|warning)\[(\w+)\]: (.*)$", line)
        if match is None:
            continue
        where = re.match(r"^\s*--> .*:(\d+):(\d+)$", lines[index + 1]) if index + 1 < len(lines) else None
        suggestion = None
        for later in lines[index + 1 :]:
            if re.match(r"^(?:error|warning)\[", later):
                break
            help_line = re.match(r"^\s*= help: (.*)$", later)
            if help_line:
                suggestion = help_line[1]
                break
        found.append((match[1], match[2], suggestion, int(where[1]) if where else None, int(where[2]) if where else None))
    return found


def sdk_diagnostics(result: pcl_sdk.Diagnostics) -> list[Parsed]:
    """The SDK's diagnostics in the same shape: the engine folds the suggestion into the message."""
    out: list[Parsed] = []
    for file in result.files:
        for diagnostic in [*file.errors, *file.warnings]:
            span = diagnostic.span
            message, _, suggestion = diagnostic.message.partition("\n\nSuggestion: ")
            out.append(
                (
                    diagnostic.code,
                    message,
                    suggestion or None,
                    span.start.line if span else None,
                    span.start.column if span else None,
                )
            )
    return out


@needs_cli
async def test_check_is_pcl_check(engine: Engine, tmp_path: Path) -> None:
    """Diagnostics parity (ADR-073 D8): the same codes, messages and spans as the CLI."""
    (tmp_path / "pcl.json").write_text('{"name": "p", "version": "0.0.0"}', encoding="utf8")
    bad = tmp_path / "bad.pcl"
    bad.write_text(BAD, encoding="utf8")
    good = tmp_path / "good.pcl"
    good.write_text(GOOD, encoding="utf8")

    sdk_bad = await pcl_sdk.check(bad, root=tmp_path, engine=engine)
    cli_bad = cli("check", str(bad))
    assert sdk_bad.ok is False and cli_bad.returncode != 0
    assert sdk_diagnostics(sdk_bad) == cli_diagnostics(cli_bad.stdout + cli_bad.stderr)
    assert [d[0] for d in sdk_diagnostics(sdk_bad)] == ["E_SEMANTIC_007", "E_SEMANTIC_104"]

    sdk_good = await pcl_sdk.check(good, root=tmp_path, engine=engine)
    cli_good = cli("check", str(good))
    assert sdk_good.ok is True and cli_good.returncode == 0
    assert sdk_diagnostics(sdk_good) == cli_diagnostics(cli_good.stdout + cli_good.stderr) == []


@needs_cli
async def test_generate_json_is_pcl_gen_and_the_prompt_is_the_one_the_runtime_applies(engine: Engine, tmp_path: Path) -> None:
    (tmp_path / "pcl.json").write_text('{"name": "p", "version": "0.0.0"}', encoding="utf8")
    source = tmp_path / "good.pcl"
    source.write_text(GOOD, encoding="utf8")
    sdk_json = await pcl_sdk.generate(source, "json", root=tmp_path, engine=engine)
    gen = cli("gen", str(source), "-t", "json")
    assert gen.returncode == 0, gen.stderr
    assert json.loads(sdk_json) == json.loads(gen.stdout)

    sdk_prompt = await pcl_sdk.generate(source, "prompt", root=tmp_path, engine=engine)
    cli_prompt = cli("gen", str(source), "-t", "prompt")
    assert cli_prompt.returncode == 0, cli_prompt.stderr
    assert sdk_prompt.strip() == cli_prompt.stdout.strip()
    # And it is what the runtime sends to a provider (the system prompt of the first request).
    provider = ScriptedProvider()
    wired = source.read_text("utf8").replace("tone: formal", "tone: formal\n  provider: py")
    async with pcl_sdk.Runtime.open(ProgramText(wired, "w.pcl"), providers={"py": provider}, engine=engine) as rt:
        await rt.activate("Analyst")
        await rt.send("Analyst", "hello")
    assert provider.requests[0].system_prompt is not None
    assert "Summarize incidents" in provider.requests[0].system_prompt and "Summarize incidents" in sdk_prompt


async def test_check_of_a_text_reads_no_file_and_a_project_above_a_file_is_refused_naming_the_fix(
    engine: Engine, tmp_path: Path
) -> None:
    result = await pcl_sdk.check(ProgramText('import { X } from "./other.pcl"\npersona A { intent: "x" }\n'), engine=engine)
    assert result.ok is False and any("E_SEMANTIC" in d.code for f in result.files for d in f.errors)
    project = tmp_path / "project"
    (project / "sub").mkdir(parents=True)
    (project / "pcl.json").write_text('{"name": "p", "version": "0.0.0"}', encoding="utf8")
    nested = project / "sub" / "a.pcl"
    nested.write_text(GOOD, encoding="utf8")
    with pytest.raises(EngineError) as refused:
        await pcl_sdk.check(nested, engine=engine)  # root defaults to the file's own directory
    assert refused.value.code == "INVALID_PARAMS" and "pcl.json lies outside root" in refused.value.message
    assert (await pcl_sdk.check(nested, root=project, engine=engine)).ok is True


async def test_imports_resolve_under_the_root_and_the_grants_cover_a_path_with_spaces_and_accents(
    engine: Engine, tmp_path: Path
) -> None:
    project = tmp_path / "mon projet é"
    (project / "lib").mkdir(parents=True)
    (project / "pcl.json").write_text('{"name": "p", "version": "0.0.0"}', encoding="utf8")
    (project / "lib" / "roles.pcl").write_text('export persona Critic {\n  intent: "Review"\n  provider: py\n}\n', encoding="utf8")
    (project / "main.pcl").write_text(
        'import { Critic } from "./lib/roles.pcl"\n\npersona Auditor {\n  intent: "Audit"\n  provider: py\n}\n'
        "team Review {\n  members: [Auditor, Critic]\n}\n",
        encoding="utf8",
    )
    async with pcl_sdk.Runtime.open(
        project / "main.pcl", root=project, providers={"py": ScriptedProvider()}, engine=engine
    ) as rt:
        assert rt.diagnostics is not None and rt.diagnostics.ok
        await rt.activate_team("Review")
        assert (await rt.send_to_team("Review", "hello")).content


async def test_the_engine_cannot_read_outside_the_roots_the_host_named_even_when_the_loader_would(
    engine: Engine, tmp_path: Path
) -> None:
    """P15: Node's permission model holds the line the loader's confinement also draws.

    The host names root A. The request names root B, which the loader would read happily
    (it is a valid project). Only the platform's grants stand between: the refusal is
    Node's, not the loader's.
    """
    a, b = tmp_path / "a", tmp_path / "b"
    for directory in (a, b):
        directory.mkdir()
        (directory / "pcl.json").write_text('{"name": "p", "version": "0.0.0"}', encoding="utf8")
        (directory / "p.pcl").write_text(GOOD, encoding="utf8")
    session = await open_session(Settings(roots=(str(a),)), color="async", engine=engine)
    try:
        inside = await session.channel.request("program/check", {"source": {"root": str(a), "path": "p.pcl"}})
        assert isinstance(inside, dict) and inside["ok"] is True
        with pytest.raises(WorkflowConfigurationError) as refused:
            await session.channel.request("program/check", {"source": {"root": str(b), "path": "p.pcl"}})
        assert "restricted" in refused.value.message.lower() and "--allow-fs-read" in refused.value.message
    finally:
        await session.aclose(5.0)


async def test_evaluate_replays_a_suite_offline_and_refuses_a_path_outside_its_root(engine: Engine, tmp_path: Path) -> None:
    (tmp_path / "pcl.json").write_text('{"name": "p", "version": "0.0.0"}', encoding="utf8")
    suite = tmp_path / "suite.json"
    suite.write_text(
        json.dumps(
            {
                "name": "smoke",
                "cases": [
                    {
                        "name": "greets",
                        "source": 'persona Greeter {\n  intent: "Greet"\n}\nworkflow Hello {\n  input: String\n  steps: Greeter\n}\n',
                        "workflow": "Hello",
                        "input": "hi",
                        "script": {"Greeter": [{"content": "Hello!"}]},
                        "expect": {"status": "completed", "output": {"equals": "Hello!"}},
                    }
                ],
            }
        ),
        encoding="utf8",
    )
    lines: list[pcl_sdk.Observation] = []
    report = await pcl_sdk.evaluate(suite, root=tmp_path, observations=lines.append, engine=engine)
    assert (report.suite, report.total, report.passed, report.failed) == ("smoke", 1, 1, 0)
    assert report.cases[0].metrics.output == "Hello!" and report.cases[0].metrics.invocations == 1
    with pytest.raises(pcl_sdk.UsageError):
        await pcl_sdk.evaluate(suite, root=tmp_path / "sub", engine=engine)


async def test_registry_goes_through_the_engine_against_a_backend_the_host_names(engine: Engine, tmp_path: Path) -> None:
    backend = RegistryBackend(type="memory")
    found = await pcl_sdk.registry.search(backend, "analyst", engine=engine)
    assert list(found.results) == []
    with pytest.raises(EngineError) as missing:
        await pcl_sdk.registry.info(backend, "no-such-artifact", engine=engine)
    assert missing.value.code == "INVALID_PARAMS" and "Artifact not found" in missing.value.message
    # registry/install is refused by the engine today, and says why (an engine gap, reported).
    with pytest.raises(WorkflowConfigurationError) as refused:
        await pcl_sdk.registry.install(backend, tmp_path, ["pkg"], engine=engine)
    assert "not available in engine mode yet" in refused.value.message


async def test_a_backend_secret_never_shows_and_a_server_backend_is_refused_by_the_engine(engine: Engine) -> None:
    backend = RegistryBackend(type="postgres", host="db.example", database="pcl", user="pcl", password=Secret("pg-pass-MARKER"))
    assert "MARKER" not in repr(backend) and "MARKER" not in str(backend)
    with pytest.raises(EngineError) as refused:
        await pcl_sdk.registry.search(backend, "x", engine=engine)
    assert "MARKER" not in str(refused.value) and "cannot be opened in engine mode yet" in refused.value.message


# ── durable stores under --permission ──────────────────────────────────────────
# Node's permission model disables fsync; the engine writes these through with
# O_SYNC instead (src/utils/durable-write.ts). Both were strict xfails until then.


async def test_the_audit_log_directory_is_written_by_the_engine(engine: Engine, tmp_path: Path) -> None:
    audit = tmp_path / "audit"
    async with pcl_sdk.Runtime.open(
        ProgramText(PERSONA, "app.pcl"),
        providers={"py": ScriptedProvider()},
        audit=AuditLog(directory=audit, subject_salt=Secret(b"0123456789abcdef0123")),
        engine=engine,
    ) as rt:
        digest = rt.engine.digest
        await rt.activate("Analyst")
        await rt.send("Analyst", "go", caller="alice")
    text = "\n".join(path.read_text(encoding="utf8") for path in audit.rglob("*") if path.is_file())
    # P8/T24: the log names the engine that judged the run; the caller is never in clear.
    assert digest in text
    assert "alice" not in text


async def test_workflow_checkpoints_are_kept_by_the_engine(engine: Engine, tmp_path: Path) -> None:
    """A run that does not complete keeps its checkpoint, to be resumed.

    A completed run's checkpoint is erased when the run closes (by design,
    ``checkpoint.ts`` ``close``), so the run here fails: its provider raises.
    """

    async def down(_request: GenerationRequest) -> GenerationResponse:
        raise RuntimeError("the model is down")

    async with pcl_sdk.Runtime.open(
        ProgramText(WORKFLOW, "app.pcl"),
        providers={"py": ScriptedProvider(down)},
        checkpoints=DirectoryCheckpoints(
            directory=tmp_path / "ck", root=tmp_path, retain=__import__("datetime").timedelta(days=1), key=Secret(b"k" * 32)
        ),
        engine=engine,
    ) as rt:
        await rt.activate("Analyst")
        with pytest.raises(PclError):
            await rt.run_workflow("Greet", "hello")
    kept = [path for path in (tmp_path / "ck").iterdir() if path.is_file()]
    assert len(kept) == 1 and kept[0].stat().st_size > 0


async def test_a_directory_the_host_names_is_made_by_the_host_so_that_its_grant_covers_what_is_in_it(
    engine: Engine, tmp_path: Path
) -> None:
    """Node reads a granted path that does not exist at launch as a file: the host creates the directory first."""
    from pcl_sdk._permissions import GrantBuilder

    target = tmp_path / "audit" / "deep"
    builder = GrantBuilder()
    builder.read_write_tree(str(target))
    assert target.is_dir()
    assert str(target).replace("\\", "/") in builder.build().write


async def test_a_program_that_declares_a_fn_is_refused_by_name_never_a_fn_that_does_not_run(
    engine: Engine, tmp_path: Path
) -> None:
    """P11: the engine loads no code from the disk. A ``fn`` promises project code, so it is refused."""
    (tmp_path / "pcl.json").write_text('{"name": "p", "version": "0.0.0"}', encoding="utf8")
    (tmp_path / "capabilities").mkdir()
    (tmp_path / "capabilities" / "analyze.ts").write_text("export default async () => ({ ok: true });", encoding="utf8")
    (tmp_path / "main.pcl").write_text(
        'fn analyze(target: String) -> { ok: Bool }\npersona A {\n  intent: "x"\n  provider: py\n  capabilities: [analyze]\n}\n',
        encoding="utf8",
    )
    with pytest.raises(WorkflowConfigurationError) as refused:
        await pcl_sdk.Runtime.start(tmp_path / "main.pcl", root=tmp_path, providers={"py": ScriptedProvider()}, engine=engine)
    assert "declares fn analyze" in str(refused.value) and "register its handler as a host extension" in str(refused.value)
    # A program that is not even valid is a ProgramError carrying the diagnostics, not a fn refusal.
    with pytest.raises(ProgramError):
        await pcl_sdk.Runtime.start(ProgramText("persona {", "x.pcl"), engine=engine)
