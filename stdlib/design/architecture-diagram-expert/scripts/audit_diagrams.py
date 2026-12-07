#!/usr/bin/env python3
"""audit_diagrams — lint architecture diagrams in every common format.

Finds what makes a diagram fail its reader or its toolchain:

  integrity      the file will not open, or opens and silently drops content
                 (duplicate ids, dangling bindings, edges without geometry, schema drift)
  semantics      the picture does not say what it shows (no title, unlabeled or generic
                 arrows, no legend, too many elements, orphan boxes)
  accessibility  no text equivalent, contrast below WCAG, colour as the only carrier
  docs-as-code   rendered images without a source, images older than their source,
                 unpinned renderer versions, dead services

Formats: .drawio (.xml), .excalidraw, .tldr, .mmd/.mermaid and ```mermaid blocks in .md,
.puml/.plantuml, .d2, .dsl (Structurizr), archdiagram model .json; SVG/PNG next to sources.

  audit_diagrams.py PATH... [--json] [--fail-on error|warn|info|never]
                    [--only IDS] [--skip IDS] [--list-checks]

Exit codes: 0 no finding at or above --fail-on, 1 findings, 2 usage/IO error.
Standard library only.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import xml.etree.ElementTree as ET
from dataclasses import dataclass, asdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import archdiagram as ad  # noqa: E402

SEVERITY = {"error": 3, "warn": 2, "info": 1}

CHECKS = {
    # id: (severity, invariant, summary)
    "DIO001": ("error", "D11", "draw.io: duplicate cell id — the later cell is silently dropped"),
    "DIO002": ("error", "D11", "draw.io: root cells id=0 / id=1 missing"),
    "DIO003": ("error", "D11", "draw.io: cell parent does not exist"),
    "DIO004": ("error", "D11", "draw.io: edge source/target does not exist"),
    "DIO005": ("error", "D11", "draw.io: edge without <mxGeometry> — draw.io does not draw it"),
    "DIO006": ("warn", "D8", "draw.io: compressed diagram — not diffable or reviewable in a PR"),
    "DIO007": ("warn", "D6", "draw.io: label text contrast below 4.5:1 against its fill"),
    "EXC001": ("error", "D11", "Excalidraw: dangling reference (containerId, boundElements, binding)"),
    "EXC002": ("warn", "D11", "Excalidraw: one-sided binding — the arrow will not follow the shape"),
    "EXC003": ("error", "D11", "Excalidraw: duplicate element id"),
    "EXC004": ("warn", "D11", "Excalidraw: text without fontSize/fontFamily — restore() leaves it unsized"),
    "TLD001": ("error", "D11", "tldraw: schema.sequences missing or empty — migrations re-run and fail"),
    "TLD002": ("error", "D11", "tldraw: binding points at a shape that does not exist"),
    "TLD003": ("error", "D11", "tldraw: shape parent does not exist — shape is orphaned (invisible)"),
    "TLD004": ("warn", "D11", "tldraw: duplicate index among siblings — z-order undefined"),
    "TLD005": ("error", "D11", "tldraw: record id without its type prefix (shape:, binding:, page:…)"),
    "TLD006": ("error", "D11", "tldraw: colour is not one of tldraw's named colours"),
    "MMD001": ("info", "D8", "Mermaid: look/theme not pinned — v12 defaults (neo, redux-color, ELK) differ by host"),
    "MMD002": ("error", "D11", "Mermaid: 'end' used as a node id in an edge breaks the flowchart parser"),
    "MMD003": ("warn", "D10", "Mermaid: no accTitle/accDescr — the SVG has no accessible name"),
    "MMD004": ("info", "D8", "Mermaid: %%{init}%% directive is deprecated — use frontmatter config"),
    "MMD005": ("info", "D12", "Mermaid C4 is experimental: no legend, no tags, layout by statement order"),
    "MMD006": ("warn", "D4", "Mermaid architecture-beta has no edge labels — intent is lost"),
    "PUML001": ("warn", "D8", "PlantUML: !include from a moving branch (master/main) — pin a tag or use <C4/...>"),
    "PUML002": ("warn", "D5", "C4-PlantUML diagram without SHOW_LEGEND()/LAYOUT_WITH_LEGEND()"),
    "PUML003": ("warn", "D1", "PlantUML diagram without a title"),
    "BPMN001": ("error", "D11", "BPMN file without diagram interchange (BPMNDiagram/BPMNShape) — tools display nothing"),
    "BPMN002": ("warn", "D4", "BPMN: a flow leaving a decision gateway has no name — which branch is which?"),
    "AMX001": ("warn", "D11", "ArchiMate exchange file without a view — importers get elements but no diagram"),
    "PUML004": ("error", "D11", "nwdiag block inside @startuml — PlantUML ≥1.2026 refuses it; use @startnwdiag … @endnwdiag"),
    "D2001": ("warn", "D1", "D2 diagram without a title"),
    "DSL001": ("error", "D8", "Structurizr workspace pushes to the Structurizr cloud service (shut down 2026-09-30)"),
    "DSL002": ("info", "D11", "Structurizr DSL with flat identifiers — renames break references; prefer hierarchical"),
    "MODEL001": ("error", "D11", "archdiagram model does not validate (scripts/archdiagram.py validate)"),
    "FILE001": ("error", "D11", "file could not be parsed — the target tool will not open it either"),
    "SEM001": ("warn", "D1", "no title"),
    "SEM002": ("warn", "D5", "no legend / key"),
    "SEM003": ("warn", "D4", "relationship without a label"),
    "SEM004": ("info", "D4", "generic relationship label ('uses', 'calls', 'data'…)"),
    "SEM005": ("warn", "D7", "more than 20 elements in one diagram — split it"),
    "SEM006": ("info", "D4", "element with no relationship"),
    "SEM007": ("info", "D3", "element type not stated in its label"),
    "A11Y001": ("warn", "D10", "diagram image in Markdown without alt text"),
    "A11Y002": ("info", "D10", "alt text that only says 'diagram' — name what it shows"),
    "DOC001": ("warn", "D8", "rendered diagram image with no editable source next to it"),
    "DOC002": ("warn", "D9", "rendered image older than its source — the published picture is stale"),
}

LEGEND_RE = re.compile(r"\b(legend|légende|legende)\b", re.I)


def _has_legend(texts: list) -> bool:
    """'Legend'/'Légende' as a word, or a label that is exactly 'Key' — not 'Key Vault' or 'API key'."""
    return any(LEGEND_RE.search(t) or t.strip().lower().rstrip(":") == "key" for t in texts)


GENERIC = {"uses", "use", "calls", "call", "data", "talks to", "connects", "connects to", "link", "flow"}
TL_COLORS = {"black", "grey", "light-violet", "violet", "blue", "light-blue", "yellow", "orange", "green",
             "light-green", "light-red", "red", "white"}
TL_PREFIX = {"shape": "shape:", "binding": "binding:", "page": "page:", "asset": "asset:",
             "document": "document:", "camera": "camera:", "instance": "instance", "pointer": "pointer:"}
SOURCE_EXTS = (".drawio", ".excalidraw", ".tldr", ".mmd", ".mermaid", ".puml", ".plantuml", ".d2", ".dsl", ".bpmn",
               ".c4", ".likec4", ".dot", ".gv", ".json", ".md")


@dataclass
class Finding:
    check: str
    severity: str
    file: str
    line: int
    message: str
    invariant: str


class Auditor:
    def __init__(self, only=None, skip=None):
        self.findings: list[Finding] = []
        self.only, self.skip = only, skip or set()

    def add(self, check, path, message, line=0):
        if self.only and check not in self.only:
            return
        if check in self.skip:
            return
        sev, inv, _ = CHECKS[check]
        self.findings.append(Finding(check, sev, str(path), line, message, inv))

    # ---- semantic checks shared by every format that imports to the model ----------
    def semantic(self, path, data: dict, legend_found: bool, title_found: bool):
        if not title_found:
            self.add("SEM001", path, "no title text found — say what the diagram answers")
        if not legend_found:
            self.add("SEM002", path, "no legend/key found — every shape, colour and line style needs one")
        els = data.get("elements", [])
        leaves = [e for e in els if not any(o.get("parent") == e["id"] for o in els)
                  and e.get("kind") not in ad.GROUP_KINDS]
        if len(leaves) > 20:
            self.add("SEM005", path, f"{len(leaves)} elements")
        linked = set()
        for r in data.get("relations", []):
            linked |= {r["from"], r["to"]}
            lbl = (r.get("label") or "").strip()
            if not lbl:
                self.add("SEM003", path, f"{r['from']} → {r['to']}")
            elif lbl.lower() in GENERIC:
                self.add("SEM004", path, f"{r['from']} → {r['to']}: {lbl!r}")
        parents = {}
        for e in els:
            parents[e["id"]] = e.get("parent")
        for e in leaves:
            if e.get("_untyped"):
                self.add("SEM007", path, f"{e['name']!r} — add [Type: technology] to the label")
        for e in leaves:
            cur, ok = e["id"], False
            while cur:
                if cur in linked:
                    ok = True
                    break
                cur = parents.get(cur)
            if not ok and len(leaves) > 1:
                self.add("SEM006", path, f"{e['name']!r}")

    # ---- formats -----------------------------------------------------------------
    def drawio(self, path: Path, text: str):
        try:
            root = ET.fromstring(text)
        except ET.ParseError as exc:
            self.add("FILE001", path, f"XML does not parse: {exc}")
            return
        diagrams = root.findall("diagram") if root.tag == "mxfile" else []
        models = []
        for d in diagrams:
            if d.find("mxGraphModel") is None and (d.text or "").strip():
                self.add("DIO006", path, f"page {d.get('name')!r} is compressed")
            try:
                models.append(ad.decode_drawio_diagram(d))
            except Exception as exc:  # noqa: BLE001
                self.add("DIO002", path, f"page {d.get('name')!r} cannot be decoded: {exc}")
        if root.tag == "mxGraphModel":
            models.append(root)
        for gm in models:
            r = gm.find("root")
            if r is None:
                self.add("DIO002", path, "<root> missing")
                continue
            cells, ids, dup = [], set(), set()
            for node in r:
                if node.tag in ("object", "UserObject"):
                    inner = node.find("mxCell")
                    attrs = dict(inner.attrib) if inner is not None else {}
                    attrs["id"] = node.get("id")
                    attrs["_label"] = node.get("label", "")
                    attrs["_el"] = inner
                else:
                    attrs = dict(node.attrib)
                    attrs["_label"] = node.get("value", "")
                    attrs["_el"] = node
                if attrs.get("id") in ids:
                    dup.add(attrs["id"])
                ids.add(attrs.get("id"))
                cells.append(attrs)
            for d in sorted(dup):
                self.add("DIO001", path, f"id {d!r} defined more than once")
            if "0" not in ids or "1" not in ids:
                self.add("DIO002", path, "cells id='0' and id='1' (root and default layer) are required")
            for c in cells:
                if c.get("parent") and c["parent"] not in ids:
                    self.add("DIO003", path, f"cell {c.get('id')!r} → parent {c['parent']!r}")
                if c.get("edge") == "1":
                    for end in ("source", "target"):
                        if c.get(end) and c[end] not in ids:
                            self.add("DIO004", path, f"edge {c.get('id')!r} {end} {c[end]!r}")
                    el = c["_el"]
                    if el is None or el.find("mxGeometry") is None:
                        self.add("DIO005", path, f"edge {c.get('id')!r}")
                st = c.get("style", "")
                fill = re.search(r"fillColor=(#[0-9A-Fa-f]{6})", st)
                font = re.search(r"fontColor=(#[0-9A-Fa-f]{6})", st)
                if fill and font and c.get("vertex") == "1" and "labelPosition" not in st \
                        and "verticalLabelPosition=bottom" not in st:
                    ratio = contrast(fill.group(1), font.group(1))
                    if ratio < 4.5:
                        self.add("DIO007", path, f"cell {c.get('id')!r}: {font.group(1)} on {fill.group(1)} = "
                                                 f"{ratio:.2f}:1")
        try:
            data = ad.import_drawio(text)
        except Exception:  # noqa: BLE001
            return
        labels = [re.sub(r"<[^>]+>|&lt;[^&]*&gt;", " ", c) for c in re.findall(r'(?:value|label)="([^"]*)"', text)]
        self.semantic(path, data, legend_found=_has_legend(labels),
                      title_found=bool(re.search(r'id="(arch-)?title"', text)) or _has_title_cell(text))

    def excalidraw(self, path: Path, text: str):
        scene = json.loads(text)
        els = [e for e in scene.get("elements", []) if not e.get("isDeleted")]
        ids = [e.get("id") for e in els]
        for d in sorted({i for i in ids if ids.count(i) > 1}):
            self.add("EXC003", path, f"id {d!r}")
        idset = set(ids)
        by = {e["id"]: e for e in els}
        for e in els:
            if e.get("containerId") and e["containerId"] not in idset:
                self.add("EXC001", path, f"{e['id']}: containerId {e['containerId']!r}")
            for b in e.get("boundElements") or []:
                if b.get("id") not in idset:
                    self.add("EXC001", path, f"{e['id']}: boundElements → {b.get('id')!r}")
            for k in ("startBinding", "endBinding"):
                b = e.get(k)
                if b and b.get("elementId"):
                    if b["elementId"] not in idset:
                        self.add("EXC001", path, f"{e['id']}: {k} → {b['elementId']!r}")
                    else:
                        back = by[b["elementId"]].get("boundElements") or []
                        if not any(x.get("id") == e["id"] for x in back):
                            self.add("EXC002", path, f"arrow {e['id']} → {b['elementId']} (shape does not list it)")
            if e.get("type") == "text" and (e.get("fontSize") is None or e.get("fontFamily") is None):
                self.add("EXC004", path, f"text {e['id']}")
        data = ad.import_excalidraw(text)
        texts = [ln for e in els if e.get("type") == "text" for ln in e.get("text", "").split("\n")]
        self.semantic(path, data, legend_found=_has_legend(texts),
                      title_found=any(e.get("type") == "text" and not e.get("containerId")
                                      and (e.get("fontSize") or 0) >= 20 for e in els))

    def tldraw(self, path: Path, text: str):
        doc = json.loads(text)
        seq = (doc.get("schema") or {}).get("sequences")
        if not seq and (doc.get("schema") or {}).get("schemaVersion", 2) >= 2:
            self.add("TLD001", path, "schema.sequences is empty")
        recs = doc.get("records", [])
        ids = {r.get("id") for r in recs}
        sib = {}
        for r in recs:
            tn = r.get("typeName")
            pre = TL_PREFIX.get(tn)
            if pre and not str(r.get("id", "")).startswith(pre):
                self.add("TLD005", path, f"{tn} record id {r.get('id')!r}")
            if tn == "binding":
                for k in ("fromId", "toId"):
                    if r.get(k) not in ids:
                        self.add("TLD002", path, f"{r.get('id')}: {k} {r.get(k)!r}")
            if tn == "shape":
                if r.get("parentId") not in ids:
                    self.add("TLD003", path, f"{r.get('id')} → {r.get('parentId')!r}")
                key = (r.get("parentId"), r.get("index"))
                if key in sib:
                    self.add("TLD004", path, f"{r.get('id')} and {sib[key]} share index {r.get('index')!r}")
                sib[key] = r.get("id")
                for k in ("color", "labelColor"):
                    v = (r.get("props") or {}).get(k)
                    if v is not None and v not in TL_COLORS:
                        self.add("TLD006", path, f"{r.get('id')}: {k}={v!r}")
        data = ad.import_tldraw(text)
        alltext = [ln for r in recs if r.get("typeName") == "shape"
                   for ln in ad._rich_to_text((r.get("props") or {}).get("richText")).split("\n")]
        self.semantic(path, data, legend_found=_has_legend(alltext),
                      title_found=any(r.get("type") == "text" for r in recs if r.get("typeName") == "shape"))

    def mermaid_block(self, path: Path, src: str, line0: int):
        first = next((ln.strip() for ln in src.splitlines() if ln.strip() and ln.strip() != "---"
                      and not ln.startswith((" ", "\t")) and ":" not in ln.split()[0][:-1]), "")
        body_start = re.search(r"^(flowchart|graph|sequenceDiagram|classDiagram|C4\w+|architecture(-beta)?|"
                               r"erDiagram|stateDiagram|block|packet|kanban|\w+-beta)\b", src, re.M)
        kind = body_start.group(1) if body_start else first
        if "%%{init" in src:
            self.add("MMD004", path, "", line0)
        if not re.search(r"^\s*(look|theme)\s*:", src, re.M) and "%%{init" not in src:
            self.add("MMD001", path, "", line0)
        if "accTitle" not in src and "accDescr" not in src:
            self.add("MMD003", path, "", line0)
        if kind.startswith("C4"):
            self.add("MMD005", path, "", line0)
        if kind.startswith("architecture"):
            self.add("MMD006", path, "", line0)
        if kind in ("flowchart", "graph"):
            arrow = r"(-->|---|==>|-\.->|-\.-|<-->)"
            for i, ln in enumerate(src.splitlines()):
                if re.search(arrow + r"\s*(\|[^|]*\|\s*)?end\b(?![\w-])", ln) or re.search(r"^\s*end\s*" + arrow, ln) \
                        or re.search(r"(&\s*end\b|\bend\s*&)", ln):
                    self.add("MMD002", path, ln.strip(), line0 + i)
            try:
                data = ad.import_mermaid(src)
                self.semantic(path, data, legend_found=bool(re.search(r"subgraph\s+[\w-]*legend|\b(legend|légende)\b",
                                                                      src, re.I)),
                              title_found=bool(re.search(r"^title:|accTitle", src, re.M)))
            except Exception:  # noqa: BLE001
                pass

    def markdown(self, path: Path, text: str):
        for mm in re.finditer(r"```mermaid\n(.*?)```", text, re.S):
            self.mermaid_block(path, mm.group(1), text[:mm.start()].count("\n") + 1)
        for mm in re.finditer(r"!\[([^\]]*)\]\(([^)\s]+)", text):
            alt, target = mm.group(1).strip(), mm.group(2)
            if not re.search(r"\.(svg|png|jpe?g|webp|gif)$", target, re.I):
                continue
            line = text[:mm.start()].count("\n") + 1
            if not alt:
                self.add("A11Y001", path, f"![]({target})", line)
            elif alt.lower() in {"diagram", "image", "architecture", "schema", "schéma", "architecture diagram"}:
                self.add("A11Y002", path, f"![{alt}]({target})", line)

    def plantuml(self, path: Path, text: str):
        for i, ln in enumerate(text.splitlines(), 1):
            if re.search(r"!include(url)?\s+https?://\S+/(master|main)/", ln):
                self.add("PUML001", path, ln.strip(), i)
        if re.search(r"C4_(Context|Container|Component|Deployment|Dynamic)|C4/", text) and \
                not re.search(r"SHOW_LEGEND|LAYOUT_WITH_LEGEND|SHOW_FLOATING_LEGEND", text):
            self.add("PUML002", path, "")
        if not re.search(r"^\s*title\b", text, re.M) and not path.name.lower().endswith((".iuml", ".pu.inc")) \
                and "@startuml" in text:
            self.add("PUML003", path, "")
        m = re.search(r"^\s*nwdiag\s*\{", text, re.M)
        if m:
            start = text.rfind("@start", 0, m.start())
            if start >= 0 and text.startswith("@startuml", start):
                self.add("PUML004", path, "", text.count("\n", 0, m.start()) + 1)

    def bpmn(self, path: Path, text: str):
        root = ET.fromstring(text)
        B, DI = "{http://www.omg.org/spec/BPMN/20100524/MODEL}", "{http://www.omg.org/spec/BPMN/20100524/DI}"
        nodes = [e for e in root.iter() if e.tag.startswith(B) and e.get("id") and
                 e.tag[len(B):].endswith(("Task", "task", "Event", "Gateway", "subProcess", "callActivity"))]
        shaped = {s.get("bpmnElement") for s in root.iter(DI + "BPMNShape")}
        if nodes and not shaped:
            self.add("BPMN001", path, f"{len(nodes)} flow node(s), no BPMNShape")
        elif nodes:
            missing = [n.get("id") for n in nodes if n.get("id") not in shaped]
            if missing:
                self.add("BPMN001", path, "no shape for: " + ", ".join(missing[:5]))
        xor = {e.get("id") for e in root.iter(B + "exclusiveGateway")}
        for f in root.iter(B + "sequenceFlow"):
            if f.get("sourceRef") in xor and not (f.get("name") or "").strip() and \
                    f.find(B + "conditionExpression") is None:
                self.add("BPMN002", path, f"flow {f.get('id')} from gateway {f.get('sourceRef')}")

    def archimate(self, path: Path, text: str):
        root = ET.fromstring(text)
        if not any(e.tag.endswith("}view") for e in root.iter()):
            self.add("AMX001", path, "")

    def d2(self, path: Path, text: str):
        if not re.search(r"^\s*title\s*:", text, re.M):
            self.add("D2001", path, "")

    def structurizr(self, path: Path, text: str):
        if re.search(r"api\.structurizr\.com|structurizr\.com/workspace", text):
            self.add("DSL001", path, "")
        if "!identifiers hierarchical" not in text and re.search(r"\bcontainer\b", text):
            self.add("DSL002", path, "")

    def model(self, path: Path, raw: dict):
        try:
            model, problems = ad.parse_model(raw)
        except Exception as exc:  # noqa: BLE001
            problems = [f"model cannot be read: {exc}"]
        for p in problems:
            self.add("MODEL001", path, p)
        if problems:
            return
        self.semantic(path, raw, legend_found=raw.get("legend", True) is not False,
                      title_found=bool(raw.get("title")))

    # ---- docs-as-code --------------------------------------------------------------
    def images(self, root: Path, files: list):
        referenced = set()
        for f in files:
            if f.suffix.lower() == ".d2" and f.stat().st_size < 2_000_000:
                for ref in re.findall(r"""icon:\s*"?([^"\s]+\.(?:svg|png))""",
                                      f.read_text(encoding="utf-8", errors="ignore")):
                    referenced.add((f.parent / ref).resolve())
        for f in files:
            low = f.name.lower()
            if f.parent.name == "icons" or f.resolve() in referenced:
                continue  # icon assets used by a diagram source, not rendered diagrams
            if not re.search(r"\.(svg|png)$", low) or re.search(r"\.(drawio|excalidraw)\.(svg|png)$", low):
                continue
            stem = re.sub(r"\.(svg|png)$", "", f.name, flags=re.I)
            if stem.endswith((".mmd", ".d2", ".puml", ".dot", ".c4", ".drawio", ".excalidraw", ".tldr", ".bpmn")):
                sources = [f.parent / stem]
            else:
                sources = [f.parent / (stem + ext) for ext in SOURCE_EXTS if ext not in (".json", ".md")]
            existing = [s for s in sources if s.exists()]
            if not existing:
                if _looks_like_diagram_image(f):
                    self.add("DOC001", f, "commit the source (.drawio, .mmd, .d2…) next to the image, or export "
                                          "an editable .drawio.svg / .excalidraw.svg")
                continue
            src = existing[0]
            if src.stat().st_mtime > f.stat().st_mtime + 1:
                self.add("DOC002", f, f"{src.name} changed after {f.name} was rendered")


def _has_title_cell(text: str) -> bool:
    return bool(re.search(r'style="text;[^"]*fontSize=(1[6-9]|[2-9]\d)', text))


def _looks_like_diagram_image(f: Path) -> bool:
    return bool(re.search(r"(diagram|archi|topolog|network|c4|context|container|deploy|flow|schema|schéma)",
                          f.name, re.I))


def _lum(h: str) -> float:
    h = h.lstrip("#")
    r, g, b = (int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))
    f = lambda c: c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4  # noqa: E731
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)


def contrast(a: str, b: str) -> float:
    la, lb = sorted((_lum(a), _lum(b)), reverse=True)
    return (la + 0.05) / (lb + 0.05)


def collect(paths: list) -> tuple[list, list]:
    files, missing = [], []
    for p in paths:
        pp = Path(p)
        if not pp.exists():
            missing.append(p)
            continue
        if pp.is_file():
            files.append(pp)
            continue
        for dirpath, dirnames, filenames in os.walk(pp):
            dirnames[:] = [d for d in dirnames if d not in {".git", "node_modules", ".venv", "dist", "build",
                                                            "__pycache__", ".pytest_cache"}]
            for fn in filenames:
                files.append(Path(dirpath) / fn)
    return files, missing


def audit(paths: list, only=None, skip=None) -> tuple[list, list]:
    a = Auditor(only, skip)
    files, missing = collect(paths)
    for f in files:
        low = f.name.lower()
        try:
            if low.endswith(".bpmn") or (low.endswith(".xml") and _peek(f, "BPMN/20100524/MODEL")):
                a.bpmn(f, f.read_text(encoding="utf-8"))
            elif low.endswith(".xml") and _peek(f, "opengroup.org/xsd/archimate"):
                a.archimate(f, f.read_text(encoding="utf-8"))
            elif low.endswith((".drawio", ".dio")) or (low.endswith(".xml") and _peek(f, "<mxfile")):
                a.drawio(f, f.read_text(encoding="utf-8"))
            elif low.endswith(".excalidraw"):
                a.excalidraw(f, f.read_text(encoding="utf-8"))
            elif low.endswith(".tldr"):
                a.tldraw(f, f.read_text(encoding="utf-8"))
            elif low.endswith((".mmd", ".mermaid")):
                a.mermaid_block(f, f.read_text(encoding="utf-8"), 1)
            elif low.endswith((".md", ".markdown", ".mdx")):
                a.markdown(f, f.read_text(encoding="utf-8"))
            elif low.endswith((".puml", ".plantuml", ".pu", ".iuml")):
                a.plantuml(f, f.read_text(encoding="utf-8"))
            elif low.endswith(".d2"):
                a.d2(f, f.read_text(encoding="utf-8"))
            elif low.endswith(".dsl"):
                a.structurizr(f, f.read_text(encoding="utf-8"))
            elif low.endswith(".json"):
                raw = json.loads(f.read_text(encoding="utf-8"))
                if isinstance(raw, dict) and "elements" in raw and "relations" in raw:
                    a.model(f, raw)
        except (json.JSONDecodeError, UnicodeDecodeError, OSError, ET.ParseError) as exc:
            a.add("FILE001", f, f"cannot parse: {exc}")
        except Exception as exc:  # noqa: BLE001 - one bad file must never hide the findings of the others
            a.add("FILE001", f, f"audit failed ({type(exc).__name__}: {exc})")
    a.images(Path("."), files)
    return a.findings, missing


def _peek(f: Path, needle: str) -> bool:
    try:
        with open(f, encoding="utf-8", errors="ignore") as fh:
            return needle in fh.read(4096)
    except OSError:
        return False


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="audit_diagrams", description=__doc__.split("\n\n")[0])
    ap.add_argument("paths", nargs="*")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--fail-on", default="warn", choices=["error", "warn", "info", "never"])
    ap.add_argument("--only", help="comma-separated check ids")
    ap.add_argument("--skip", help="comma-separated check ids")
    ap.add_argument("--list-checks", action="store_true")
    args = ap.parse_args(argv)
    try:
        if args.list_checks:
            for cid, (sev, inv, summary) in CHECKS.items():
                print(f"{cid:8s} {sev:5s} {inv:4s} {summary}")
            return 0
        if not args.paths:
            ap.print_usage(sys.stderr)
            return 2
        only = {x.strip() for x in args.only.split(",")} if args.only else None
        skip = {x.strip() for x in args.skip.split(",")} if args.skip else set()
        bad = sorted((only or set()) | skip - set(CHECKS))
        bad = [b for b in bad if b not in CHECKS]
        if bad:
            print(f"error: unknown check id(s): {', '.join(bad)}", file=sys.stderr)
            return 2
        findings, missing = audit(args.paths, only, skip)
        for m in missing:
            print(f"error: {m}: no such file or directory", file=sys.stderr)
        if args.json:
            print(json.dumps({"findings": [asdict(f) for f in findings],
                              "missing": missing}, indent=2, ensure_ascii=False))
        else:
            for f in sorted(findings, key=lambda x: (-SEVERITY[x.severity], x.file, x.line)):
                loc = f"{f.file}:{f.line}" if f.line else f.file
                print(f"{f.severity.upper():5s} {f.check:8s} {loc}  {f.message}".rstrip())
            counts = {s: sum(1 for f in findings if f.severity == s) for s in SEVERITY}
            print(f"\n{len(findings)} finding(s): {counts['error']} error, {counts['warn']} warn, "
                  f"{counts['info']} info", file=sys.stderr)
        if missing:
            return 2
        if args.fail_on == "never":
            return 0
        threshold = SEVERITY[args.fail_on]
        return 1 if any(SEVERITY[f.severity] >= threshold for f in findings) else 0
    except BrokenPipeError:  # pragma: no cover
        try:
            sys.stdout.close()
        except Exception:  # noqa: BLE001
            pass
        return 0


if __name__ == "__main__":
    sys.exit(main())
