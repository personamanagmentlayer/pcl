"""The calculation behind `fn scan` in ../showcase.pcl — any language, one protocol.

PCL starts this program with an argv array (never a shell line), writes one JSON
request on stdin and reads one JSON reply on stdout (ADR-026 D6):

    {"capability": "scan", "arguments": {"url": "..."}, "persona": "Auditor"}
    {"ok": true, "result": {"findings": ["..."]}}

A timeout, a non-zero exit, unparsable output or {"ok": false} fails the
invocation; none of them is turned into a value.
"""
import json
import sys

request = json.load(sys.stdin)
url = request["arguments"]["url"]
findings = [] if url.startswith("https://") else [f"{url} is served in clear text"]
json.dump({"ok": True, "result": {"findings": findings}}, sys.stdout)
