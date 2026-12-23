"""The generated vocabulary is the schema's and the taxonomy's, and a stale one fails (ADR-073 D4 amended H, I).

Three things are pinned:

- the checked-in files carry the SHA-256 of the sources they were generated from,
  recomputed here in pure Python (line endings normalised), and the generator's own
  ``--check`` agrees (it regenerates in memory);
- the error classes are the taxonomy: one per ``WorkflowErrorCode``, the schema's and
  ``errors.ts``'s sets equal;
- every frame of the conformance corpus the engine writes decodes into the generated
  models and encodes back to the same JSON: the generated code has a consumer, and it
  is the corpus both languages share (ADR-073 D8).
"""

from __future__ import annotations

import hashlib
import json
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any

import pytest

from pcl_sdk import _generated_errors as errors
from pcl_sdk import _generated_protocol as proto
from pcl_sdk._errors import PclError

REPO = Path(__file__).resolve().parents[3]
SCHEMA = REPO / "src/engine/protocol/pcl.engine.v1.schema.json"
ERRORS_TS = REPO / "src/runtime/workflow/errors.ts"
EXECUTE_TS = REPO / "src/http/routes/execute.ts"
GENERATED = Path(proto.__file__)
GENERATED_ERRORS = Path(errors.__file__)
GENERATOR = REPO / "scripts/generate-python-protocol.mjs"
CORPUS = REPO / "tests/engine-protocol/conformance"


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()


def header_hashes(path: Path) -> dict[str, str]:
    found = re.findall(r"^# source: (\S+) sha256:([0-9a-f]{64})$", path.read_text("utf8"), re.M)
    return dict(found)


def test_generated_protocol_records_the_hash_of_its_source() -> None:
    assert header_hashes(GENERATED) == {"src/engine/protocol/pcl.engine.v1.schema.json": sha(SCHEMA)}, (
        "the schema changed since the models were generated: run "
        "`node scripts/generate-python-protocol.mjs` and commit the result"
    )


def test_generated_errors_record_the_hash_of_their_sources() -> None:
    assert header_hashes(GENERATED_ERRORS) == {
        "src/engine/protocol/pcl.engine.v1.schema.json": sha(SCHEMA),
        "src/runtime/workflow/errors.ts": sha(ERRORS_TS),
        "src/http/routes/execute.ts": sha(EXECUTE_TS),
    }, "a source of the error vocabulary changed: run `node scripts/generate-python-protocol.mjs`"


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed: the generator cannot run")
def test_generator_check_agrees_the_checked_in_files_are_current() -> None:
    done = subprocess.run(
        ["node", str(GENERATOR), "--check"], capture_output=True, text=True, cwd=REPO, timeout=120, check=False
    )
    assert done.returncode == 0, done.stderr


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed: the generator cannot run")
def test_a_stale_generated_file_fails_the_generator_check(tmp_path: Path) -> None:
    """Mutation, on a copy: a closed vocabulary that grew in the schema makes `--check` fail."""
    for relative in (
        "scripts/generate-python-protocol.mjs",
        "src/engine/protocol/pcl.engine.v1.schema.json",
        "src/runtime/workflow/errors.ts",
        "src/http/routes/execute.ts",
        "sdk/python/src/pcl_sdk/_generated_protocol.py",
        "sdk/python/src/pcl_sdk/_generated_errors.py",
    ):
        target = tmp_path / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(REPO / relative, target)
    schema = tmp_path / "src/engine/protocol/pcl.engine.v1.schema.json"
    document = json.loads(schema.read_text("utf8"))
    document["$defs"]["FinishReason"]["enum"].append("paused")
    schema.write_text(json.dumps(document, indent=2), encoding="utf8")
    done = subprocess.run(
        ["node", str(tmp_path / "scripts/generate-python-protocol.mjs"), "--check"],
        capture_output=True,
        text=True,
        cwd=tmp_path,
        timeout=120,
        check=False,
    )
    assert done.returncode == 1
    assert "_generated_protocol.py" in done.stderr
    # And the pure-Python check names the same drift.
    assert header_hashes(tmp_path / "sdk/python/src/pcl_sdk/_generated_protocol.py") != {
        "src/engine/protocol/pcl.engine.v1.schema.json": sha(schema)
    }


# ── the taxonomy ──────────────────────────────────────────────────────────────


def schema_codes() -> list[str]:
    return list(json.loads(SCHEMA.read_text("utf8"))["$defs"]["WorkflowErrorCode"]["enum"])


def typescript_classes() -> dict[str, str]:
    text = ERRORS_TS.read_text("utf8").replace("\r\n", "\n")
    pattern = r"export class (\w+) extends WorkflowError \{\s*readonly code = '(\w+)' as const;"
    return {code: name for name, code in re.findall(pattern, text)}


def test_one_class_per_code_of_the_taxonomy_with_the_typescript_name() -> None:
    assert sorted(errors.ERROR_CLASSES) == sorted(schema_codes())
    for code, name in typescript_classes().items():
        cls = errors.ERROR_CLASSES[code]
        assert cls.__name__ == name
        assert cls.CODE == code
        assert issubclass(cls, PclError)
        assert cls("a message").code == code


def test_a_workflow_timeout_is_also_a_timeout_error() -> None:
    assert issubclass(errors.WorkflowTimeoutError, TimeoutError)
    assert errors.WorkflowTimeoutError("late").code == "WORKFLOW_TIMEOUT"


def test_the_closed_code_vocabularies_are_the_sources() -> None:
    execute = EXECUTE_TS.read_text("utf8").replace("\r\n", "\n")
    block = re.search(r"export const EXECUTE_ERRORS = \{([\s\S]*?)\n\} as const;", execute)
    assert block is not None
    expected = set(re.findall(r"^  ([A-Z_]+): \{", block.group(1), re.M))
    assert errors.REMOTE_CODES == expected
    assert errors.BRIDGE_CODES == set(json.loads(SCHEMA.read_text("utf8"))["$defs"]["BridgeErrorCode"]["enum"])


def test_every_closed_vocabulary_of_the_schema_is_a_literal() -> None:
    schema = json.loads(SCHEMA.read_text("utf8"))["$defs"]
    for name in ("FinishReason", "ImageMediaType", "MessagePriority", "EventLevel", "BridgeReason", "DiagnosticCode"):
        values = schema[name]["enum"]
        assert list(__import__("typing").get_args(getattr(proto, name))) == values


def test_a_secret_field_and_the_caller_never_appear_in_a_repr() -> None:
    from pcl_sdk import Secret

    options = proto.AuditOptions(directory="/x", subject_salt=Secret(b"0123456789abcdef0123"))
    assert "0123456789" not in repr(options)
    assert "subject_salt" not in repr(options)
    sent = proto.SendParams(target="A", text="t", caller="alice@example.com")
    assert "alice" not in repr(sent)
    context = proto.CapabilityInvokeParamsContext(persona="P", agent=None, caller="alice@example.com")
    assert "alice" not in repr(context)
    event = proto.PersonaMessageEvent(level="debug", message="m", data={}, content={"text": "a prompt"})
    assert "a prompt" not in repr(event)


# ── the conformance corpus, decoded and re-encoded ────────────────────────────


def fixtures() -> list[Path]:
    return sorted(CORPUS.glob("*.json"))


DECODERS: dict[str, Any] = {}


def decoder(def_name: str) -> Any:
    """The decoder of a `$def`: its class, or its union's decode function."""
    if def_name in DECODERS:
        return DECODERS[def_name]
    renamed = {"ResponseConfidence": "Confidence", "EngineError": "EngineErrorFrame", "CallbackError": "CallbackErrorFrame"}
    name = renamed.get(def_name, def_name)
    fn = getattr(proto, f"decode_{name}", None) or getattr(proto, name).from_wire_value
    DECODERS[def_name] = fn
    return fn


def encode(value: Any) -> Any:
    from pcl_sdk._wire import encode as wire_encode

    return wire_encode(value)


@pytest.mark.parametrize("fixture", fixtures(), ids=lambda p: p.name)
def test_every_frame_of_the_corpus_roundtrips_through_the_generated_models(fixture: Path) -> None:
    document = json.loads(fixture.read_text("utf8"))
    schema = json.loads(SCHEMA.read_text("utf8"))
    methods = schema["x-pcl-methods"]
    notifications = schema["x-pcl-notifications"]
    host_requests: dict[int, str] = {}
    engine_requests: dict[int, str] = {}
    refused = {
        step["frame"]["id"]
        for step in document["exchange"]
        if step.get("from") == "engine" and "error" in step.get("frame", {}) and "method" not in step["frame"]
    }
    checked = 0
    for step in document["exchange"]:
        if "frame" not in step:
            continue
        frame = step["frame"]
        method = frame.get("method")
        if step["from"] == "host":
            if method is not None and "id" in frame:
                host_requests[frame["id"]] = method
            params_of = methods.get(method) or notifications.get(method)
            if params_of is None or "params" not in frame or frame.get("id") in refused:
                # A frame the engine refuses is the point of its fixture: it is not the schema's.
                continue
            target = params_of["params"]
            where = f"{fixture.name} host {method} params"
            payload = frame["params"]
        else:
            if method == "event":
                decoded_event = proto.decode_event(frame["params"])
                assert encode(decoded_event) is not None
                assert proto.encode_event(decoded_event) == frame["params"], fixture.name
                checked += 1
                continue
            if method is not None and "id" in frame:
                engine_requests[frame["id"]] = method
            if method is not None:
                entry = methods.get(method) or notifications.get(method)
                if entry is None:
                    continue
                target, payload, where = entry["params"], frame["params"], f"{fixture.name} engine {method} params"
            elif "result" in frame and frame["id"] in host_requests:
                target = methods[host_requests[frame["id"]]]["result"]
                payload, where = frame["result"], f"{fixture.name} result of {host_requests[frame['id']]}"
            elif "error" in frame and "code" in frame["error"] and "message" in frame["error"]:
                target, payload, where = "EngineError", frame["error"], f"{fixture.name} engine error"
            else:
                continue
        decoded = decoder(target)(payload)
        assert encode(decoded) == payload, where
        checked += 1
    assert checked > 0, f"{fixture.name}: nothing in it reached the generated models"


def test_callback_replies_of_the_corpus_encode_from_the_models() -> None:
    """What the host sends back (provider, capability results) is built from the models."""
    response = proto.GenerationResponse(
        content="Two incidents.",
        finish_reason="stop",
        usage=proto.TokenUsage(prompt_tokens=30, completion_tokens=4, total_tokens=34),
    )
    assert response.to_wire() == {
        "content": "Two incidents.",
        "finishReason": "stop",
        "usage": {"promptTokens": 30, "completionTokens": 4, "totalTokens": 34},
    }
    assert proto.CallbackErrorFrame(code="CALLBACK_FAILED", type="RuntimeError").to_wire() == {
        "code": "CALLBACK_FAILED",
        "type": "RuntimeError",
    }


def test_an_unknown_key_and_a_value_outside_a_closed_vocabulary_are_refused() -> None:
    from pcl_sdk._wire import WireError

    with pytest.raises(WireError):
        proto.TokenUsage.from_wire({"promptTokens": 1, "completionTokens": 1, "totalTokens": 2, "extra": 1})
    with pytest.raises(WireError):
        proto.GenerationResponse.from_wire(
            {"content": "x", "finishReason": "maybe", "usage": {"promptTokens": 1, "completionTokens": 1, "totalTokens": 2}}
        )
    with pytest.raises(WireError):
        # 1 is not True, and True is not an integer, in JSON as in the schema.
        proto.TokenUsage.from_wire({"promptTokens": True, "completionTokens": 1, "totalTokens": 2})
