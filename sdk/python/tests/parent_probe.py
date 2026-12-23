"""A parent for the process-lifecycle tests: starts a stand-in engine through the SDK's own
launcher, announces it, and then waits to be killed from outside, without any cleanup."""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path

from pcl_sdk._launch import engine_environment
from pcl_sdk._process import spawn

fake, out, ready = sys.argv[1], sys.argv[2], sys.argv[3]
process = spawn([sys.executable, "-u", fake, "children", "--out", out], engine_environment(), str(Path(out).parent))
for _ in range(200):
    if Path(out).is_file() and Path(out).stat().st_size > 0:
        break
    time.sleep(0.05)
pids = json.loads(Path(out).read_text("utf8"))
Path(ready).write_text(json.dumps({"parent": __import__("os").getpid(), "engine": process.pid, **pids}), encoding="utf8")
time.sleep(600)
