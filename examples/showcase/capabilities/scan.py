"""The calculation behind `fn scan` in ../showcase.pcl — any language, one protocol.

PCL starts this program with an argv array (never a shell line), writes one JSON
request on stdin and reads one JSON reply on stdout (ADR-026 D6):

    {"capability": "scan", "arguments": {"url": "...", "depth": 2}, "persona": "Auditor"}
    {"ok": true, "result": {"findings": ["..."]}}

A timeout, a non-zero exit, unparsable output or {"ok": false} fails the
invocation; none of them is turned into a value.

`depth` bounds how many linked pages below `url` this scan follows (1: only
`url` itself; each extra level simulates one more hop into the site, since
this stub has no real crawler behind it). Absent, it defaults to 1 — the
model is offered a real knob, not a declared argument nothing reads.
"""
import json
import sys

request = json.load(sys.stdin)
arguments = request["arguments"]
url = arguments["url"]
depth = arguments.get("depth")
if depth is None:
    depth = 1
depth = max(1, int(depth))


def findings_for(target):
    return [] if target.startswith("https://") else [f"{target} is served in clear text"]


findings = list(findings_for(url))
page = url
for level in range(1, depth):
    page = f"{page}/page{level}"
    findings.extend(findings_for(page))

json.dump({"ok": True, "result": {"findings": findings}}, sys.stdout)
