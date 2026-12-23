"""A stand-in for the engine, for what the real one cannot be made to do on demand.

It speaks just enough of ``pcl.engine.v1`` to be started and initialised, then does
what its script says when the first request after ``engine/initialize`` arrives: a
garbage line, an oversized frame, a callback, a crash, silence. The real engine is
used everywhere it can be (``test_e2e_*``); this is for the faults.

Usage::

    fake_engine.py <mode> [--out FILE] [--script FILE] [--log FILE]

modes: ``hold`` (never answers), ``echo`` (answers every request ``{}``), ``script``
(runs ``--script``, then behaves as ``echo``), ``env-dump`` (writes its environment
to ``--out``, then holds), ``children`` (starts a grandchild, writes both pids to
``--out``, then holds).

A script is a JSON list of steps: ``{"frame": {...}}`` (``"$trigger"`` stands for the
id of the request that triggered it), ``{"raw": "text"}``, ``{"big": nbytes}``,
``{"sleep": seconds}``, ``{"stderr": nbytes}``, ``{"reply": {...}}``, ``{"error": {"code": ..., "message": ...}}``,
``{"exit": code}``. ``--log`` records every line received, for the test to read.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time

ANNOUNCE = {
    "protocol": "pcl.engine.v1",
    "engine": {"version": "26.2.2", "node": "v26.8.1", "digest": "sha256:" + "0" * 64},
}


def send(frame: object) -> None:
    sys.stdout.write(json.dumps(frame) + "\n")
    sys.stdout.flush()


def substitute(value: object, trigger: object) -> object:
    if value == "$trigger":
        return trigger
    if isinstance(value, dict):
        return {k: substitute(v, trigger) for k, v in value.items()}
    if isinstance(value, list):
        return [substitute(v, trigger) for v in value]
    return value


def run_script(steps: list[dict[str, object]], trigger: object) -> None:
    for step in steps:
        if "frame" in step:
            send(substitute(step["frame"], trigger))
        elif "raw" in step:
            sys.stdout.write(str(step["raw"]) + "\n")
            sys.stdout.flush()
        elif "big" in step:
            sys.stdout.write("x" * int(str(step["big"])) + "\n")
            sys.stdout.flush()
        elif "stderr" in step:
            sys.stderr.write("e" * int(str(step["stderr"])) + "\n")
            sys.stderr.flush()
        elif "sleep" in step:
            time.sleep(float(str(step["sleep"])))
        elif "reply" in step:
            send({"jsonrpc": "2.0", "id": trigger, "result": step["reply"]})
        elif "error" in step:
            send({"jsonrpc": "2.0", "id": trigger, "error": step["error"]})
        elif "exit" in step:
            sys.exit(int(str(step["exit"])))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("mode")
    parser.add_argument("--out")
    parser.add_argument("--script")
    parser.add_argument("--log")
    args = parser.parse_args()

    if args.mode == "env-dump" and args.out:
        with open(args.out, "w", encoding="utf8") as handle:
            json.dump(dict(os.environ), handle)
    if args.mode == "children" and args.out:
        child = subprocess.Popen(
            [sys.executable, "-c", "import time; time.sleep(120)"],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        with open(args.out, "w", encoding="utf8") as handle:
            json.dump({"engine": os.getpid(), "child": child.pid}, handle)
    script: list[dict[str, object]] = []
    if args.script:
        with open(args.script, encoding="utf8") as handle:
            script = json.load(handle)
    log = open(args.log, "a", encoding="utf8") if args.log else None  # noqa: SIM115 - lives with the process
    triggered = False
    for line in sys.stdin:
        if log is not None:
            log.write(line if line.endswith("\n") else line + "\n")
            log.flush()
        try:
            frame = json.loads(line)
        except ValueError:
            continue
        if frame.get("method") == "engine/initialize":
            send({"jsonrpc": "2.0", "id": frame["id"], "result": ANNOUNCE})
            continue
        if "method" not in frame:
            continue  # an answer to a callback of ours
        if args.mode == "script" and not triggered:
            triggered = True
            run_script(script, frame["id"])
            continue
        if args.mode in ("echo", "script"):
            send({"jsonrpc": "2.0", "id": frame["id"], "result": {}})
    sys.exit(0)


main()
