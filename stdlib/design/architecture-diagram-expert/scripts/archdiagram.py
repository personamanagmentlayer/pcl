#!/usr/bin/env python3
"""archdiagram — model once, render to every diagram tool.

One neutral architecture model (JSON, or YAML when PyYAML is installed) is the
source of truth. This script validates it, lays it out, and emits:

  mermaid        Mermaid flowchart (portable: GitHub, GitLab, Notion, Obsidian…)
  mermaid-c4     Mermaid C4 diagram (C4Context / C4Container / C4Component / C4Deployment)
  mermaid-arch   Mermaid architecture-beta (icon-centric cloud diagrams)
  drawio         draw.io / diagrams.net file, uncompressed, with geometry
  excalidraw     .excalidraw scene, shapes + bound labels + bound arrows
  tldraw         .tldr file, geo shapes + frames + arrows with binding records
  d2             D2 source
  plantuml       C4-PlantUML source
  structurizr    Structurizr DSL workspace
  likec4         LikeC4 source
  dot            Graphviz DOT
  describe       Markdown long description (the accessible text equivalent)

It can also IMPORT drawio, excalidraw, tldraw and simple Mermaid flowcharts back
into the model, so any-to-any conversion goes through one representation:

  archdiagram.py validate model.json
  archdiagram.py render   model.json --to drawio,excalidraw,tldraw,mermaid -o out/
  archdiagram.py describe model.json
  archdiagram.py import   diagram.drawio -o model.json
  archdiagram.py formats

Standard library only. Exit codes: 0 ok, 1 model invalid, 2 usage / IO error.
"""

from __future__ import annotations

import argparse
import base64
import html
import json
import math
import random
import re
import sys
import textwrap
import urllib.parse
import xml.etree.ElementTree as ET
import zlib
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
try:
    import icons as _icons  # bundled: scripts/icons.py
except ImportError:  # pragma: no cover
    _icons = None

__version__ = "1.0.0"

# --------------------------------------------------------------------------------------
# 1. Model
# --------------------------------------------------------------------------------------

KINDS = {
    # kind:        (C4 label,          default shape)
    "person":    ("Person",            "person"),
    "system":    ("Software System",   "box"),
    "container": ("Container",         "box"),
    "component": ("Component",         "box"),
    "database":  ("Database",          "cylinder"),
    "queue":     ("Queue",             "queue"),
    "storage":   ("Storage",           "cylinder"),
    "node":      ("Deployment Node",   "box"),
    "service":   ("Service",           "box"),
    "process":   ("Process",           "rounded"),     # DFD process
    "actor":     ("External Entity",   "box"),         # DFD external entity
    "group":     ("Group",             "boundary"),
    "zone":      ("Trust Boundary",    "boundary"),
    # network & infrastructure ---------------------------------------------------------
    "network":   ("Network",           "boundary"),    # VPC / VNet / subnet / VLAN — carries 'cidr'
    "region":    ("Region",            "boundary"),    # cloud region / AZ / data centre / site
    "cluster":   ("Cluster",           "boundary"),    # Kubernetes cluster / namespace
    "server":    ("Server",            "box"),
    "vm":        ("Virtual Machine",   "box"),
    "client":    ("Client Device",     "box"),
    "router":    ("Router",            "box"),
    "switch":    ("Switch",            "box"),
    "firewall":  ("Firewall",          "box"),
    "loadbalancer": ("Load Balancer",  "box"),
    "gateway":   ("Gateway",           "box"),         # API / NAT / internet / VPN gateway
    "vpn":       ("VPN",               "box"),
    "dns":       ("DNS",               "box"),
    "cdn":       ("CDN",               "box"),
    "waf":       ("WAF",               "box"),
    "internet":  ("Internet",          "cloud"),
    # process (BPMN-style flows) -------------------------------------------------------
    "task":      ("Task",              "box"),
    "start":     ("Start Event",       "circle"),
    "end":       ("End Event",         "circle"),
    "event":     ("Event",             "circle"),     # intermediate event (timer, message, signal…)
    "decision":  ("Decision (XOR)",    "diamond"),    # exclusive gateway
    "fork":      ("Parallel (AND)",    "diamond"),    # parallel gateway: fork or join
    "lane":      ("Lane",              "boundary"),   # role / team inside a pool
    "pool":      ("Pool",              "boundary"),   # participant (organisation, system)
}
GROUP_KINDS = {"group", "zone", "network", "region", "cluster", "lane", "pool"}
NETWORK_KINDS = {"server", "vm", "client", "router", "switch", "firewall", "loadbalancer", "gateway",
                 "vpn", "dns", "cdn", "waf", "internet"}
PROCESS_KINDS = {"task", "start", "end", "event", "decision", "fork", "lane", "pool"}
LEVELS = {"landscape", "context", "container", "component", "deployment", "dynamic",
          "dataflow", "network", "process", "generic"}
INTERACTIONS = {"sync", "async", "data", "dependency"}
DIRECTIONS = {"LR", "TB", "RL", "BT"}
STATUSES = {"draft", "current", "proposed", "deprecated"}

ID_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_]*$")


class ModelError(Exception):
    pass


@dataclass
class Element:
    id: str
    kind: str
    name: str
    description: str = ""
    technology: str = ""
    parent: str | None = None
    external: bool = False
    icon: str = ""
    tags: list = field(default_factory=list)
    url: str = ""
    cidr: str = ""      # network groups: 10.0.1.0/24, 2001:db8::/48
    ip: str = ""        # nodes: 10.0.1.10
    badges: list = field(default_factory=list)   # icon refs pinned on a group (NSG, SG…)


@dataclass
class Relation:
    source: str
    target: str
    label: str
    technology: str = ""
    interaction: str = "sync"
    step: int | None = None
    id: str = ""
    category: str = ""        # flow family ("SQL", "ingress", "secrets"…) -> own colour + legend entry
    port: str = ""            # "443", "5432", "8000-8100", "udp/53"
    encrypted: bool | None = None   # True = TLS/mTLS/IPsec…, False = plaintext, None = not stated


@dataclass
class Model:
    title: str
    elements: list
    relations: list
    question: str = ""
    audience: str = ""
    level: str = "generic"
    direction: str = "LR"
    owner: str = ""
    version: str = ""
    updated: str = ""
    status: str = "draft"
    legend: bool = True
    notes: str = ""
    layout: str = "uniform"     # uniform: one flow direction everywhere; balanced: containers may turn

    # helpers ---------------------------------------------------------------
    def by_id(self) -> dict:
        return {e.id: e for e in self.elements}

    def children(self, pid):
        return [e for e in self.elements if e.parent == pid]

    def is_container(self, eid) -> bool:
        return any(e.parent == eid for e in self.elements) or \
            self.by_id()[eid].kind in GROUP_KINDS

    def ancestors(self, eid) -> list:
        idx, out, cur = self.by_id(), [], idx_parent(self, eid)
        while cur:
            out.append(cur)
            cur = idx[cur].parent
        return out

    def leaves(self):
        return [e for e in self.elements if not self.is_container(e.id)]


# ---- icons ----------------------------------------------------------------------------
ICON_OPTS = {"embed": True, "network": True, "mermaid": False, "files": {}}


@lru_cache(maxsize=None)
def icon_info(ref: str):
    """Resolved icon (see scripts/icons.py) or None when the reference is unknown."""
    if not ref or _icons is None:
        return None
    try:
        return _icons.resolve(ref)
    except _icons.IconError:
        return None


@lru_cache(maxsize=None)
def icon_svg(ref: str):
    """Data URL of the icon's SVG, or None (offline and not cached, or draw.io-only icon)."""
    if not ICON_OPTS["embed"] or icon_info(ref) is None:
        return None
    try:
        return _icons.svg_data_url(ref, allow_network=ICON_OPTS["network"])
    except Exception:  # noqa: BLE001 - icons are an enhancement, never a failure
        return None


def icon_size(ref: str) -> tuple:
    info = icon_info(ref) or {}
    w, h = (info.get("size") or [56, 56])[:2]
    k = 56 / max(w, h, 1)
    return round(w * k), round(h * k)


def iconified(m, e) -> bool:
    """Leaf drawn as 'icon + label below' (the cloud-vendor convention)."""
    return bool(e.icon) and not m.is_container(e.id) and icon_info(e.icon) is not None


def idx_parent(model, eid):
    return model.by_id()[eid].parent


def load_model_file(path: Path) -> dict:
    text = path.read_text(encoding="utf-8")
    if path.suffix.lower() in (".yaml", ".yml"):
        try:
            import yaml  # type: ignore
        except ImportError as exc:  # pragma: no cover - depends on env
            raise ModelError("YAML model needs PyYAML (pip install pyyaml) — or use JSON") from exc
        return yaml.safe_load(text)
    return json.loads(text)


def parse_model(raw: dict) -> tuple[Model, list]:
    """Return (model, problems). Problems are strings; any problem = invalid model."""
    problems: list[str] = []
    if not isinstance(raw, dict):
        raise ModelError("model root must be an object")

    def s(d, k, default=""):
        v = d.get(k, default)
        return "" if v is None else str(v)

    elements = []
    seen = set()
    for i, e in enumerate(raw.get("elements") or []):
        eid = s(e, "id")
        where = f"elements[{i}]"
        if not ID_RE.match(eid):
            problems.append(f"{where}: id {eid!r} must match {ID_RE.pattern} (portable across all tools)")
        if eid in seen:
            problems.append(f"{where}: duplicate id {eid!r}")
        elif eid.lower() in {x.lower() for x in seen}:
            problems.append(f"{where}: id {eid!r} differs from another id only by case — D2 and Structurizr "
                            f"treat them as one element")
        seen.add(eid)
        kind = s(e, "kind", "container")
        if kind not in KINDS:
            problems.append(f"{where}: unknown kind {kind!r} (one of {', '.join(KINDS)})")
        if not s(e, "name"):
            problems.append(f"{where}: name is required")
        elements.append(Element(
            id=eid, kind=kind, name=s(e, "name"), description=s(e, "description"),
            technology=s(e, "technology"), parent=e.get("parent") or None,
            external=bool(e.get("external", False)), icon=s(e, "icon"),
            tags=list(e.get("tags") or []), url=s(e, "url"), cidr=s(e, "cidr"), ip=s(e, "ip"),
            badges=list(e.get("badges") or [])))
        for ref in [s(e, "icon")] + list(e.get("badges") or []):
            if ref and icon_info(ref) is None:
                hint = ""
                if _icons is not None:
                    hits = [h["id"] for h in _icons.search(ref.replace("/", " "), limit=3)]
                    hint = f" (closest: {', '.join(hits)})" if hits else ""
                problems.append(f"{where}: unknown icon {ref!r}{hint} — search with scripts/icons.py, never guess")
    ids = {e.id for e in elements}
    for e in elements:
        if e.parent and e.parent not in ids:
            problems.append(f"element {e.id}: parent {e.parent!r} does not exist")
    # cycles in containment
    parent = {e.id: e.parent for e in elements}
    for e in elements:
        seen_p, cur = set(), e.parent
        while cur:
            if cur in seen_p or cur == e.id:
                problems.append(f"element {e.id}: containment cycle")
                break
            seen_p.add(cur)
            cur = parent.get(cur)

    relations = []
    for i, r in enumerate(raw.get("relations") or []):
        where = f"relations[{i}]"
        src, dst = s(r, "from"), s(r, "to")
        for end, v in (("from", src), ("to", dst)):
            if v not in ids:
                problems.append(f"{where}: {end} {v!r} does not exist")
        inter = s(r, "interaction", "sync")
        if inter not in INTERACTIONS:
            problems.append(f"{where}: interaction {inter!r} not in {sorted(INTERACTIONS)}")
        step = r.get("step")
        enc = r.get("encrypted")
        if enc is not None and not isinstance(enc, bool):
            problems.append(f"{where}: encrypted must be true/false")
            enc = None
        relations.append(Relation(source=src, target=dst, label=s(r, "label"),
                                  technology=s(r, "technology") or s(r, "protocol"), interaction=inter,
                                  step=int(step) if step not in (None, "") else None,
                                  id=f"rel-{i + 1}", port=s(r, "port"), encrypted=enc,
                                  category=s(r, "category")))
    level = s(raw, "level", "generic")
    if level not in LEVELS:
        problems.append(f"level {level!r} not in {sorted(LEVELS)}")
    direction = s(raw, "direction", "LR").upper()
    if direction not in DIRECTIONS:
        problems.append(f"direction {direction!r} not in {sorted(DIRECTIONS)}")
    status = s(raw, "status", "draft")
    if status not in STATUSES:
        problems.append(f"status {status!r} not in {sorted(STATUSES)}")
    if not s(raw, "title"):
        problems.append("title is required (D1: a diagram answers one stated question)")
    if not elements:
        problems.append("elements is empty")
    m = Model(title=s(raw, "title"), elements=elements, relations=relations,
              question=s(raw, "question"), audience=s(raw, "audience"), level=level,
              direction=direction, owner=s(raw, "owner"), version=s(raw, "version"),
              updated=s(raw, "updated"), status=status,
              legend=bool(raw.get("legend", True)), notes=s(raw, "notes"),
              layout=s(raw, "layout", "uniform"))
    if m.layout not in ("uniform", "balanced"):
        problems.append(f"layout {m.layout!r} not in ['balanced', 'uniform']")
    return m, problems


def model_to_dict(m: Model) -> dict:
    out = {"title": m.title}
    for k in ("question", "audience", "level", "direction", "owner", "version", "updated", "status", "notes"):
        v = getattr(m, k)
        if v:
            out[k] = v
    out["legend"] = m.legend
    if m.layout != "uniform":
        out["layout"] = m.layout
    els = []
    for e in m.elements:
        d = {"id": e.id, "kind": e.kind, "name": e.name}
        if e.badges:
            d["badges"] = e.badges
        for k in ("technology", "description", "parent", "icon", "url", "cidr", "ip"):
            if getattr(e, k):
                d[k] = getattr(e, k)
        if e.external:
            d["external"] = True
        if e.tags:
            d["tags"] = e.tags
        els.append(d)
    out["elements"] = els
    rels = []
    for r in m.relations:
        d = {"from": r.source, "to": r.target, "label": r.label}
        if r.technology:
            d["technology"] = r.technology
        if r.interaction != "sync":
            d["interaction"] = r.interaction
        if r.step is not None:
            d["step"] = r.step
        if r.category:
            d["category"] = r.category
        if r.port:
            d["port"] = r.port
        if r.encrypted is not None:
            d["encrypted"] = r.encrypted
        rels.append(d)
    out["relations"] = rels
    return out


def element_dicts(m: Model) -> dict:
    """{element id: its model dict} — embedded in generated files so `import` is lossless."""
    return {d["id"]: d for d in model_to_dict(m)["elements"]}


def relation_dicts(m: Model) -> dict:
    return {r.id: d for r, d in zip(m.relations, model_to_dict(m)["relations"])}


def header_dict(m: Model) -> dict:
    d = model_to_dict(m)
    return {k: v for k, v in d.items() if k not in ("elements", "relations")}


def _emb(text):
    try:
        v = json.loads(text) if isinstance(text, str) else text
        return v if isinstance(v, dict) else None
    except (TypeError, ValueError):
        return None


def merge_embedded(visual: dict, embedded: dict | None, label_unchanged: bool = True) -> dict:
    """Embedded model data is the base; what the user changed in the diagram wins.

    Visual facts that override: name (if the label was edited), parent (containment), from/to (bindings).
    Everything the picture cannot show (icon, badges, cidr, ip, port, category, encrypted, full
    description…) comes back from the embedded dict.
    """
    if not embedded:
        return visual
    out = dict(embedded)
    for k in ("id", "parent", "from", "to"):
        if k in visual:
            out[k] = visual[k]
        elif k == "parent":
            out.pop("parent", None)
    if not label_unchanged:
        for k in ("name", "label", "technology", "description", "step"):
            if k in visual:
                out[k] = visual[k]
            elif k in out and k not in ("name", "label"):
                out.pop(k)
    return out


def semantic_warnings(m: Model) -> list:
    """Diagram-quality findings that do not make the model unusable (see audit_diagrams.py)."""
    w = []
    idx = m.by_id()
    leaves = m.leaves()
    if len(leaves) > 20:
        w.append(f"D7: {len(leaves)} elements — above ~20 a diagram stops being read; split by scope or level")
    linked = {r.source for r in m.relations} | {r.target for r in m.relations}
    for e in leaves:
        anc_linked = any(a in linked for a in m.ancestors(e.id))
        if e.id not in linked and not anc_linked and len(leaves) > 1:
            w.append(f"D4: element {e.id} has no relationship — remove it or say why it is shown")
        if e.kind in ("container", "component", "database", "queue", "storage", "service") and not e.technology \
                and m.level in ("container", "component", "deployment"):
            w.append(f"D3: element {e.id} ({e.kind}) has no technology")
        if not e.description and e.kind in ("person", "system", "container", "component"):
            w.append(f"D3: element {e.id} has no description (responsibility)")
    for r in m.relations:
        if not r.label.strip():
            w.append(f"D4: relation {r.source}->{r.target} has no label (state intent: a verb phrase)")
        elif r.label.strip().lower() in {"uses", "calls", "use", "call", "data", "talks to", "connects"}:
            w.append(f"D4: relation {r.source}->{r.target} label {r.label!r} is generic — say what for")
        crosses = idx[r.source].parent != idx[r.target].parent or idx[r.source].kind == "person"
        if crosses and not r.technology and m.level in ("container", "component", "deployment", "dynamic"):
            w.append(f"D4: relation {r.source}->{r.target} crosses a boundary without technology/protocol")
    if m.level == "dynamic" and any(r.step is None for r in m.relations):
        w.append("D4: dynamic view with relations lacking 'step' order")
    if not m.question:
        w.append("D1: no 'question' — state what this diagram answers, for whom")
    if not (m.owner and m.updated):
        w.append("D9: missing owner/updated — provenance makes staleness visible")
    return w


# --------------------------------------------------------------------------------------
# 2. Text measurement & labels
# --------------------------------------------------------------------------------------

def kind_label(e: Element) -> str:
    base = KINDS[e.kind][0]
    if e.external and e.kind in ("system", "container", "service"):
        base = "External " + base
    detail = ", ".join(x for x in (e.technology, e.cidr) if x)
    return f"[{base}: {detail}]" if detail else f"[{base}]"


def wrap(text: str, width: int = 30, max_lines: int = 3) -> list:
    if not text:
        return []
    lines = textwrap.wrap(text, width=width) or [""]
    if len(lines) > max_lines:
        lines = lines[:max_lines]
        lines[-1] = lines[-1].rstrip(". ") + "…"
    return lines


def label_lines(e: Element) -> list:
    if KINDS[e.kind][1] in ("circle", "diamond"):  # events and gateways: name + kind; the description is in describe
        return [e.name, kind_label(e)]
    return [e.name, kind_label(e)] + ([e.ip] if e.ip else []) + wrap(e.description)


ENCRYPTED_PROTOCOLS = re.compile(r"TLS|SSL|HTTPS|IPsec|WireGuard|SSH|mTLS|SFTP|encrypt", re.I)


def rel_tech(r: Relation) -> str:
    """'HTTPS :443, TLS' — protocol, port and encryption in one bracketable string."""
    t = r.technology
    if r.port:
        t = f"{t} :{r.port}" if t else f":{r.port}"
    if r.encrypted is True and not ENCRYPTED_PROTOCOLS.search(t):
        t = f"{t}, encrypted" if t else "encrypted"
    if r.encrypted is False:
        t = f"{t}, plaintext" if t else "plaintext"
    return t


def rel_text(r: Relation, sep="\n") -> str:
    parts = [r.label] if r.label else []
    if r.step is not None:
        parts[0:1] = [f"{r.step}. {r.label}"]
    t = rel_tech(r)
    if t:
        parts.append(f"[{t}]")
    return sep.join(parts)


NODE_W = 240
LINE_H = 18


def node_size(e: Element) -> tuple[int, int]:
    lines = label_lines(e)
    if e.icon and icon_info(e.icon) is not None:  # icon + label underneath
        iw, ih = icon_size(e.icon)
        longest = max(len(x) for x in lines)
        return int(max(150, min(260, 7 * longest + 20))), int(ih + 12 + 16 * len(lines))
    longest = max(len(x) for x in lines)
    shape = KINDS[e.kind][1]
    if shape == "circle":   # BPMN-style event: a circle that still holds its name
        d = max(110, min(240, int(7.5 * longest) + 40))
        return d, d
    if shape == "diamond":  # gateway: text sits in the inner half of the diamond
        d = max(140, min(320, 12 * longest + 40))
        return d, int(d * 0.75)
    w = max(NODE_W, min(320, 9 * longest + 30))
    h = 34 + LINE_H * len(lines)
    if e.kind == "person":
        h += 30  # head
    if e.kind in ("database", "storage", "queue"):
        h += 20
    return int(w), int(h)


# --------------------------------------------------------------------------------------
# 3. Layout — compound layered (Sugiyama-lite), containers laid out recursively
# --------------------------------------------------------------------------------------

@dataclass
class Box:
    x: float
    y: float
    w: float
    h: float

    @property
    def cx(self):
        return self.x + self.w / 2

    @property
    def cy(self):
        return self.y + self.h / 2


PAD_SIDE, PAD_TOP, PAD_BOTTOM = 30, 56, 30
GAP_RANK, GAP_IN_RANK = 140, 50
TITLE_H = 70


def layout(m: Model, size_fn=None) -> dict:
    """Return {element id: absolute Box}. Deterministic for a given model.

    size_fn(element) -> (w, h) overrides leaf sizes (BPMN draws events and gateways at standard sizes).
    """
    size_fn = size_fn or node_size
    idx = m.by_id()
    horizontal = m.direction in ("LR", "RL")
    gap_rank = rank_gap(m) if horizontal else max(GAP_RANK, 110)

    def lift(eid, container):
        """The ancestor of eid (or eid) that is a direct child of `container`, or None."""
        cur = eid
        while cur is not None:
            if idx[cur].parent == container:
                return cur
            cur = idx[cur].parent
        return None

    rel_sizes: dict[str, tuple] = {}
    rel_pos: dict[str, tuple] = {}  # position relative to the parent's content origin

    def arrange(kids, edges, horiz):
        gap = rank_gap(m) if horiz else max(GAP_RANK, 110)
        ranks = _rank(kids, edges)
        order = _order(kids, edges, ranks)
        nranks = max(ranks.values()) + 1 if ranks else 1
        layers = [[k for k in order if ranks[k] == i] for i in range(nranks)]
        main, cross = [], []
        for layer in layers:
            if horiz:
                main.append(max((rel_sizes[k][0] for k in layer), default=0))
                cross.append(sum(rel_sizes[k][1] for k in layer) + GAP_IN_RANK * max(0, len(layer) - 1))
            else:
                main.append(max((rel_sizes[k][1] for k in layer), default=0))
                cross.append(sum(rel_sizes[k][0] for k in layer) + GAP_IN_RANK * max(0, len(layer) - 1))
        total_cross = max(cross) if cross else 0
        pos, pos_main = {}, 0.0
        for li, layer in enumerate(layers):
            offset = (total_cross - cross[li]) / 2
            for k in layer:
                w, h = rel_sizes[k]
                if horiz:
                    pos[k] = (pos_main + (main[li] - w) / 2, offset)
                    offset += h + GAP_IN_RANK
                else:
                    pos[k] = (offset, pos_main + (main[li] - h) / 2)
                    offset += w + GAP_IN_RANK
            pos_main += main[li] + gap
        extent_main = pos_main - gap if layers else 0
        return pos, extent_main, total_cross

    def place_lanes(container, lanes):
        """Swimlanes: lanes stacked full-width; one global column per rank so flows read left to right."""
        leaves = [e.id for e in m.elements if e.parent in lanes]
        for k in leaves:
            rel_sizes[k] = size_fn(idx[k])
        leafset = set(leaves)
        edges = [(r.source, r.target) for r in m.relations
                 if r.source in leafset and r.target in leafset and r.source != r.target]
        ranks = _rank(leaves, edges)
        nr = max(ranks.values()) + 1 if ranks else 1
        gap = rank_gap(m)
        col_w = [max((rel_sizes[k][0] for k in leaves if ranks[k] == i), default=0) for i in range(nr)]
        col_x, x = [], 0.0
        for w in col_w:
            col_x.append(x)
            x += w + gap
        total_w = max(x - gap, 200)
        y = 0.0
        for lane in lanes:
            mine = [k for k in leaves if idx[k].parent == lane]
            stacks = {i: [k for k in mine if ranks[k] == i] for i in range(nr)}
            hs = {i: sum(rel_sizes[k][1] for k in ks) + GAP_IN_RANK * max(0, len(ks) - 1) for i, ks in stacks.items()}
            lane_h = max([120 - PAD_TOP - PAD_BOTTOM] + list(hs.values()))
            for i, ks in stacks.items():
                yy = (lane_h - hs[i]) / 2
                for k in ks:
                    w, h = rel_sizes[k]
                    rel_pos[k] = (col_x[i] + (col_w[i] - w) / 2, yy)
                    yy += h + GAP_IN_RANK
            rel_sizes[lane] = (total_w + 2 * PAD_SIDE, lane_h + PAD_TOP + PAD_BOTTOM)
            rel_pos[lane] = (0.0, y)
            y += rel_sizes[lane][1]
        if container is not None:
            title_w = 10 * len(idx[container].name) + 60
            rel_sizes[container] = (max(total_w + 4 * PAD_SIDE, title_w), y + PAD_TOP + PAD_BOTTOM)
        return total_w + 2 * PAD_SIDE, y

    def place(container):
        kids = [e.id for e in m.elements if e.parent == container]
        lanes = [k for k in kids if idx[k].kind == "lane"]
        if lanes and len(lanes) == len(kids) and (container is None or idx[container].kind == "pool") \
                and not any(m.is_container(e.id) for e in m.elements if e.parent in lanes):
            return place_lanes(container, lanes)
        for k in kids:
            if m.is_container(k):
                place(k)
            else:
                rel_sizes[k] = size_fn(idx[k])
        edges = []
        for r in m.relations:
            a, b = lift(r.source, container), lift(r.target, container)
            if a and b and a != b:
                edges.append((a, b))
        options = [horizontal]
        if m.layout == "balanced" and container is not None:
            options = [horizontal, not horizontal]  # nested containers may turn to keep proportions sane
        best = None
        for horiz in options:
            pos, em, tc = arrange(kids, edges, horiz)
            cw, ch = (em, tc) if horiz else (tc, em)
            aspect = (cw + 1) / (ch + 1)
            score = abs(math.log(aspect / 1.6))
            if best is None or score < best[0] - 0.05:
                best = (score, horiz, pos, em, tc)
        _, horiz, pos, extent_main, total_cross = best
        rel_pos.update(pos)
        if container is not None:
            cw, ch = (extent_main, total_cross) if horiz else (total_cross, extent_main)
            title_w = 10 * len(idx[container].name) + 60
            rel_sizes[container] = (max(cw + 2 * PAD_SIDE, title_w, 200),
                                    max(ch + PAD_TOP + PAD_BOTTOM, 120))
        if m.direction in ("RL", "BT") and horiz == horizontal:  # mirror
            for k in kids:
                x, y = rel_pos[k]
                w, h = rel_sizes[k]
                if horiz:
                    rel_pos[k] = (extent_main - x - w, y)
                else:
                    rel_pos[k] = (x, extent_main - y - h)
        return extent_main, total_cross

    place(None)
    boxes: dict[str, Box] = {}

    def absolute(container, ox, oy):
        for e in m.elements:
            if e.parent != container:
                continue
            x, y = rel_pos[e.id]
            w, h = rel_sizes[e.id]
            b = Box(ox + x, oy + y, w, h)
            boxes[e.id] = b
            if m.is_container(e.id):
                # centre content inside the container's padded box (lanes keep the pool's shared columns)
                inner_w = w - 2 * PAD_SIDE
                content_w = _content_extent(m, e.id, rel_pos, rel_sizes)[0]
                shift = 0 if e.kind == "lane" else max(0, (inner_w - content_w) / 2)
                absolute(e.id, b.x + PAD_SIDE + shift, b.y + PAD_TOP)

    absolute(None, 40, TITLE_H + 20)
    return boxes


def _content_extent(m, container, rel_pos, rel_sizes):
    kids = [e.id for e in m.elements if e.parent == container]
    if not kids:
        return (0, 0)
    xs = [rel_pos[k][0] + rel_sizes[k][0] for k in kids]
    ys = [rel_pos[k][1] + rel_sizes[k][1] for k in kids]
    return (max(xs), max(ys))


def _rank(nodes, edges):
    """Longest-path layering after breaking cycles with a DFS in model order."""
    succ = {n: [] for n in nodes}
    for a, b in edges:
        if b not in succ[a]:
            succ[a].append(b)
    state, back = {}, set()

    def dfs(n):
        state[n] = 1
        for v in succ[n]:
            if state.get(v) == 1:
                back.add((n, v))
            elif v not in state:
                dfs(v)
        state[n] = 2

    for n in nodes:
        if n not in state:
            dfs(n)
    dag = {n: [v for v in succ[n] if (n, v) not in back and v != n] for n in nodes}
    rank = {n: 0 for n in nodes}
    changed = True
    guard = 0
    while changed and guard < len(nodes) + 2:
        changed = False
        guard += 1
        for a in nodes:
            for b in dag[a]:
                if rank[b] < rank[a] + 1:
                    rank[b] = rank[a] + 1
                    changed = True
    # pull pure sources next to their first successor (keeps actors adjacent to what they use)
    preds = {n: [a for a in nodes if n in dag[a]] for n in nodes}
    for n in nodes:
        if not preds[n] and dag[n]:
            rank[n] = max(rank[n], min(rank[v] for v in dag[n]) - 1)
    return rank


def _order(nodes, edges, rank):
    order = list(nodes)
    pos = {n: i for i, n in enumerate(order)}
    nb = {n: set() for n in nodes}
    for a, b in edges:
        nb[a].add(b)
        nb[b].add(a)
    for _ in range(6):
        for r in sorted(set(rank.values())):
            layer = [n for n in order if rank[n] == r]

            def bary(n):
                ns = [pos[v] for v in nb[n] if rank[v] != r]
                return sum(ns) / len(ns) if ns else pos[n]
            layer.sort(key=lambda n: (bary(n), pos[n]))
            for i, n in enumerate(layer):
                pos[n] = i + r * 0.0001  # stable within layer
        order.sort(key=lambda n: (rank[n], pos[n]))
        pos = {n: i for i, n in enumerate(order)}
    return order


def rank_gap(m: Model) -> int:
    """Gap between ranks: wide enough for the longest edge-label line plus visible arrow on both sides."""
    longest = max((len(x) for r in m.relations for x in rel_text(r).split("\n")), default=0)
    return int(max(GAP_RANK, 7 * longest + 70))


def _seg_hits_box(p, q, b: Box, pad=4.0) -> bool:
    """Liang–Barsky: does segment p->q intersect box b (inflated by pad)?"""
    x0, y0, x1, y1 = b.x - pad, b.y - pad, b.x + b.w + pad, b.y + b.h + pad
    dx, dy = q[0] - p[0], q[1] - p[1]
    t0, t1 = 0.0, 1.0
    for pp, qq in ((-dx, p[0] - x0), (dx, x1 - p[0]), (-dy, p[1] - y0), (dy, y1 - p[1])):
        if pp == 0:
            if qq < 0:
                return False
        else:
            t = qq / pp
            if pp < 0:
                t0 = max(t0, t)
            else:
                t1 = min(t1, t)
            if t0 > t1:
                return False
    return True


def _fan_offsets(m: Model) -> dict:
    """Per-relation channel offset so edges fanning out of (or into) one node get separate channels."""
    out, groups = {}, {}
    for r in m.relations:
        groups.setdefault(("s", r.source), []).append(r.id)
    for ids in groups.values():
        n = len(ids)
        for i, rid in enumerate(ids):
            out[rid] = (i - (n - 1) / 2) * 16
    return out


def _port_spread(m: Model) -> dict:
    """{(rel id, 'out'|'in'): offset} — distinct attach points for edges sharing a node."""
    out = {}
    for end, key in (("out", "source"), ("in", "target")):
        groups = {}
        for r in m.relations:
            groups.setdefault(getattr(r, key), []).append(r.id)
        idx = m.by_id()
        for node, ids in groups.items():
            n = len(ids)
            pointy = KINDS[idx[node].kind][1] in ("circle", "diamond")  # attach at the vertex, fan out after it
            for i, rid in enumerate(ids):
                out[(rid, end)] = 0 if pointy else (i - (n - 1) / 2)
    return out


def route(m: Model, boxes: dict, r: Relation) -> list:
    """Absolute orthogonal polyline [start, bends..., end] for a relation.

    Straight when the two ends face each other; otherwise a Z-shaped path whose middle channel is
    offset per edge of the same source (no shared segments, no stacked labels); an obstacle detour
    through a free lane when a leaf box sits in the way. Containers are crossed on purpose.
    """
    a, b = anchor_box(m, boxes, r.source), anchor_box(m, boxes, r.target)
    if r.source == r.target:  # self-relation: a loop outside the box, never across it
        k = 1 + abs(parallel_offsets(m).get(r.id, 0))
        if m.direction in ("LR", "RL"):
            y0, y1 = a.y + a.h * 0.3, a.y + a.h * 0.7
            x = a.x + a.w + 28 * k
            return [(a.x + a.w, y0), (x, y0), (x, y1), (a.x + a.w, y1)]
        x0, x1 = a.x + a.w * 0.3, a.x + a.w * 0.7
        y = a.y + a.h + 28 * k
        return [(x0, a.y + a.h), (x0, y), (x1, y), (x1, a.y + a.h)]
    obstacles = [boxes[e.id] for e in m.leaves() if e.id not in (r.source, r.target)]
    off = parallel_offsets(m).get(r.id, 0) * 14
    if r.source > r.target:
        off = -off
    fan = _fan_offsets(m).get(r.id, 0)
    horizontal = m.direction in ("LR", "RL")
    overlap_x = a.x < b.x + b.w and b.x < a.x + a.w
    overlap_y = a.y < b.y + b.h and b.y < a.y + a.h
    if horizontal and overlap_x and not overlap_y:
        horizontal = False      # same rank, stacked: connect vertically
    elif not horizontal and overlap_y and not overlap_x:
        horizontal = True

    def hits(path):
        return sum(1 for p, q in zip(path, path[1:]) for o in obstacles if _seg_hits_box(p, q, o))

    def clear(path):
        return hits(path) == 0

    def best_of(cands):
        """First obstacle-free candidate, else the one crossing the fewest boxes."""
        for c in cands:
            if clear(c):
                return c
        return min(cands, key=hits)

    spread = _port_spread(m)
    so, to = spread.get((r.id, "out"), 0), spread.get((r.id, "in"), 0)
    if horizontal:
        fwd = b.cx >= a.cx
        sx, tx = (a.x + a.w, b.x) if fwd else (a.x, b.x + b.w)
        ys = a.cy + off + max(-a.h / 2 + 6, min(a.h / 2 - 6, so * 10))
        yt = b.cy + off + max(-b.h / 2 + 6, min(b.h / 2 - 6, to * 10))
        src_pointy = KINDS[m.by_id()[r.source].kind][1] in ("circle", "diamond")
        if abs(ys - yt) < 3 or (not src_pointy and a.y < yt < a.y + a.h and abs(a.cy - b.cy) < min(a.h, b.h) / 2):
            path = [(sx, yt), (tx, yt)]
        else:
            mid = (sx + tx) / 2 + fan
            path = [(sx, ys), (mid, ys), (mid, yt), (tx, yt)]
        if clear(path):
            return path
        lo, hi = sorted((sx, tx))
        span = [o for o in obstacles if o.x + o.w > lo and o.x < hi]
        up = min([o.y for o in span] + [a.y, b.y]) - 24
        down = max([o.y + o.h for o in span] + [a.y + a.h, b.y + b.h]) + 24
        lanes = sorted((up, down), key=lambda ln: abs(ln - a.cy) + abs(ln - b.cy))
        A, B = boxes[r.source], boxes[r.target]  # full layout boxes: clear the label column, not just the icon
        ax = (A.x + A.w) if fwd else A.x
        bx = B.x if fwd else (B.x + B.w)
        cands = []
        for lane in lanes:
            for st in (24, 14, 50, 90, 140):
                step = st if fwd else -st
                cands.append([(sx, ys), (ax + step, ys), (ax + step, lane), (bx - step, lane), (bx - step, yt), (tx, yt)])
        return best_of(cands)
    fwd = b.cy >= a.cy
    sy, ty = (a.y + a.h, b.y) if fwd else (a.y, b.y + b.h)
    xs = a.cx + off + max(-a.w / 2 + 6, min(a.w / 2 - 6, so * 12))
    xt = b.cx + off + max(-b.w / 2 + 6, min(b.w / 2 - 6, to * 12))
    if abs(xs - xt) < 3:
        path = [(xs, sy), (xt, ty)]
    else:
        mid = (sy + ty) / 2 + fan
        path = [(xs, sy), (xs, mid), (xt, mid), (xt, ty)]
    if clear(path):
        return path
    lo, hi = sorted((sy, ty))
    span = [o for o in obstacles if o.y + o.h > lo and o.y < hi]
    left = min([o.x for o in span] + [a.x, b.x]) - 24
    right = max([o.x + o.w for o in span] + [a.x + a.w, b.x + b.w]) + 24
    lanes = sorted((left, right), key=lambda ln: abs(ln - a.cx) + abs(ln - b.cx))
    A, B = boxes[r.source], boxes[r.target]
    ay = (A.y + A.h) if fwd else A.y
    by_ = B.y if fwd else (B.y + B.h)
    cands = []
    for lane in lanes:
        for st in (24, 14, 50, 90, 140):
            step = st if fwd else -st
            cands.append([(xs, sy), (xs, ay + step), (lane, ay + step), (lane, by_ - step), (xt, by_ - step), (xt, ty)])
    return best_of(cands)


def place_labels(m: Model, boxes: dict) -> dict:
    """{relation id: fraction along the path (0..1)} chosen so edge labels avoid each other, container
    title bands and boxes. Greedy, deterministic: candidates slide along every segment of the path."""
    placed: list = []
    blocked = [boxes[e.id] for e in m.leaves()]
    blocked += [Box(boxes[e.id].x, boxes[e.id].y, boxes[e.id].w, 40) for e in m.elements if m.is_container(e.id)]

    def size(r):
        lines = rel_text(r).split("\n")
        return 6.2 * max(len(x) for x in lines) + 8, 14 * len(lines) + 4

    def collides(bx):
        for o in placed + blocked:
            if bx.x < o.x + o.w and o.x < bx.x + bx.w and bx.y < o.y + o.h and o.y < bx.y + bx.h:
                return True
        return False

    out = {}
    for r in m.relations:
        pts = route(m, boxes, r)
        segs = list(zip(pts, pts[1:]))
        lens = [math.dist(p, q) for p, q in segs]
        total = sum(lens) or 1
        w, h = size(r)
        pref = label_end(m, r)
        order = sorted(range(len(segs)), key=lambda i: (-lens[i] if lens[i] >= 70 else 1e9 - lens[i],
                                                        -i if pref == "last" else i))
        best = None
        for i in order:
            for t in (0.5, 0.35, 0.65, 0.2, 0.8):
                (x0, y0), (x1, y1) = segs[i]
                cx, cy = x0 + (x1 - x0) * t, y0 + (y1 - y0) * t
                bx = Box(cx - w / 2, cy - h / 2, w, h)
                frac = (sum(lens[:i]) + lens[i] * t) / total
                if best is None:
                    best = (bx, frac)
                if not collides(bx):
                    best = (bx, frac)
                    break
            else:
                continue
            break
        placed.append(best[0])
        out[r.id] = best[1]
    return out


def label_end(m: Model, r: Relation) -> str:
    """Which end the label hugs: fan-in edges share their last segment area, so label near the source."""
    fan_in = sum(1 for x in m.relations if x.target == r.target)
    fan_out = sum(1 for x in m.relations if x.source == r.source)
    return "first" if fan_in > 1 and fan_out <= fan_in else "last"


def label_position(points: list, prefer: str = "last") -> tuple:
    """(x, y, fraction along the path) for an edge label: the middle of the last long segment,
    so labels of edges that share a source never stack on their shared first segments."""
    segs = list(zip(points, points[1:]))
    lens = [math.dist(p, q) for p, q in segs]
    total = sum(lens) or 1
    order = range(len(segs)) if prefer == "first" else range(len(segs) - 1, -1, -1)
    pick = None
    for i in order:
        if lens[i] >= 70:
            pick = i
            break
    if pick is None:
        pick = max(range(len(segs)), key=lambda i: lens[i])
    before = sum(lens[:pick])
    p, q = segs[pick]
    return (p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (before + lens[pick] / 2) / total


def parallel_offsets(m: Model) -> dict:
    """{relation id: offset} — 0 for a lone edge, ±1, ±2… for edges sharing the same two endpoints."""
    groups: dict = {}
    for r in m.relations:
        groups.setdefault(frozenset((r.source, r.target)), []).append(r.id)
    out = {}
    for ids in groups.values():
        n = len(ids)
        for i, rid in enumerate(ids):
            out[rid] = 0 if n == 1 else (i - (n - 1) / 2)
    return out


def anchor_box(m: Model, boxes: dict, eid: str) -> Box:
    """Where edges attach: the icon itself for iconified nodes (label sits below), else the whole box."""
    b = boxes[eid]
    e = m.by_id()[eid]
    if iconified(m, e):
        iw, ih = icon_size(e.icon)
        return Box(b.x + (b.w - iw) / 2, b.y, iw, ih)
    return b


def label_anchor(points: list) -> tuple:
    """Midpoint of the longest segment — where an edge label reads best."""
    best, bp = -1.0, points[0]
    for p, q in zip(points, points[1:]):
        d = math.dist(p, q)
        if d > best:
            best, bp = d, ((p[0] + q[0]) / 2, (p[1] + q[1]) / 2)
    return bp


def canvas_size(boxes: dict) -> tuple:
    if not boxes:
        return (800, 600)
    return (max(b.x + b.w for b in boxes.values()) + 40, max(b.y + b.h for b in boxes.values()) + 40)


# --------------------------------------------------------------------------------------
# 4. Palette & legend (shared by every emitter)
# --------------------------------------------------------------------------------------
# Every fill/text pair is >= 4.5:1 (WCAG 1.4.3) and every fill/stroke vs white >= 3:1
# (1.4.11). Colour never carries meaning alone: the type is always written in the label.

PALETTE = {
    "person":    {"fill": "#08427B", "stroke": "#052E56", "font": "#FFFFFF"},
    "system":    {"fill": "#1168BD", "stroke": "#0B4884", "font": "#FFFFFF"},
    "container": {"fill": "#2D6DB5", "stroke": "#1F4E85", "font": "#FFFFFF"},
    "component": {"fill": "#B9D8F5", "stroke": "#2D6DB5", "font": "#0B2545"},
    "database":  {"fill": "#2D6DB5", "stroke": "#1F4E85", "font": "#FFFFFF"},
    "queue":     {"fill": "#2D6DB5", "stroke": "#1F4E85", "font": "#FFFFFF"},
    "storage":   {"fill": "#2D6DB5", "stroke": "#1F4E85", "font": "#FFFFFF"},
    "service":   {"fill": "#2D6DB5", "stroke": "#1F4E85", "font": "#FFFFFF"},
    "process":   {"fill": "#FFFFFF", "stroke": "#1F2937", "font": "#1F2937"},
    "actor":     {"fill": "#FFFFFF", "stroke": "#1F2937", "font": "#1F2937"},
    "node":      {"fill": "#FFFFFF", "stroke": "#1F2937", "font": "#1F2937"},
    "external":  {"fill": "#6B6B6B", "stroke": "#4A4A4A", "font": "#FFFFFF"},
    "boundary":  {"fill": "none",    "stroke": "#4B5563", "font": "#1F2937"},
    "zone":      {"fill": "none",    "stroke": "#B42318", "font": "#B42318"},
    "network":   {"fill": "none",    "stroke": "#1F5FA8", "font": "#1F4E85"},
    "region":    {"fill": "none",    "stroke": "#4B5563", "font": "#1F2937"},
    "cluster":   {"fill": "none",    "stroke": "#326CE5", "font": "#1F4E85"},
    "device":    {"fill": "#FFFFFF", "stroke": "#1F2937", "font": "#1F2937"},
    "task":      {"fill": "#FFFFFF", "stroke": "#1F2937", "font": "#1F2937"},
    "start":     {"fill": "#E8F5E9", "stroke": "#15803D", "font": "#14532D"},
    "end":       {"fill": "#FDECEC", "stroke": "#B42318", "font": "#7A1A12"},
    "event":     {"fill": "#FFFBEB", "stroke": "#B45309", "font": "#78350F"},
    "decision":  {"fill": "#FEF3C7", "stroke": "#92400E", "font": "#78350F"},
    "fork":      {"fill": "#FEF3C7", "stroke": "#92400E", "font": "#78350F"},
    "lane":      {"fill": "none",    "stroke": "#4B5563", "font": "#1F2937"},
    "pool":      {"fill": "none",    "stroke": "#1F2937", "font": "#1F2937"},
    "edge":      {"stroke": "#374151", "font": "#1F2937"},
}

# Flow categories: every colour >= 4.5:1 on white so the label can be drawn in the line colour.
CATEGORY_COLORS = ["#B45309", "#6D28D9", "#0F766E", "#BE185D", "#1D4ED8", "#15803D", "#9A3412", "#4338CA"]
CATEGORY_TLDRAW = ["orange", "violet", "green", "red", "blue", "light-green", "light-red", "light-violet"]


def is_line_key(k: str) -> bool:
    return k.startswith("edge-") or k.startswith("cat-")


def line_key_style(m: Model, k: str) -> tuple:
    """(interaction-like dash name, colour) for a legend line key."""
    if k.startswith("cat-"):
        cats = categories(m)
        c = k[4:]
        return "sync", CATEGORY_COLORS[cats.index(c) % len(CATEGORY_COLORS)]
    return {"edge-sync": "sync", "edge-async": "async", "edge-data": "data", "edge-dep": "dependency"}[k], \
        PALETTE["edge"]["stroke"]


def categories(m: Model) -> list:
    out = []
    for r in m.relations:
        if r.category and r.category not in out:
            out.append(r.category)
    return out


def edge_color(m: Model, r: Relation) -> str:
    cats = categories(m)
    return CATEGORY_COLORS[cats.index(r.category) % len(CATEGORY_COLORS)] if r.category else PALETTE["edge"]["stroke"]


def edge_tl_color(m: Model, r: Relation) -> str:
    cats = categories(m)
    return CATEGORY_TLDRAW[cats.index(r.category) % len(CATEGORY_TLDRAW)] if r.category else "black"


# tldraw only accepts its own colour enum
TLDRAW_COLOR = {"person": "violet", "system": "blue", "container": "light-blue", "component": "light-blue",
                "database": "green", "queue": "orange", "storage": "green", "service": "light-blue",
                "process": "black", "actor": "black", "node": "grey", "external": "grey",
                "boundary": "grey", "zone": "red", "network": "blue", "region": "grey", "cluster": "light-blue",
                "device": "black", "task": "black", "start": "green", "end": "red", "event": "orange",
                "decision": "yellow", "fork": "yellow", "lane": "grey", "pool": "black"}


GROUP_STYLE = {"zone": "zone", "network": "network", "region": "region", "cluster": "cluster",
               "lane": "lane", "pool": "pool"}
GROUP_DASHED = {"boundary": True, "zone": True, "network": True, "region": False, "cluster": True,
                "lane": False, "pool": False}


def group_key(e: Element) -> str:
    """Palette key for an element drawn as a boundary."""
    return GROUP_STYLE.get(e.kind, "boundary")


def style_key(e: Element) -> str:
    if e.kind in GROUP_KINDS:
        return group_key(e)
    if e.kind in NETWORK_KINDS:
        return "device"
    if e.external and e.kind in ("system", "container", "service", "person", "component"):
        return "external" if e.kind != "person" else "person"
    return e.kind


def legend_entries(m: Model) -> list:
    """[(key, text)] for every shape style and line style actually used."""
    seen, out = set(), []
    for e in m.elements:
        if m.is_container(e.id) and e.icon and (icon_info(e.icon) or {}).get("group"):
            k, text = f"icon-{e.icon}", f"{icon_info(e.icon)['label']} (vendor container)"
            if k + text not in seen:
                seen.add(k + text)
                out.append((k, text))
            continue
        if m.is_container(e.id):
            k = group_key(e)
            text = {"zone": "Trust boundary (dashed red)", "network": "Network / subnet (dashed blue, CIDR shown)",
                    "region": "Region / site / data centre (solid)",
                    "cluster": "Cluster / namespace (dashed)",
                    "lane": "Lane: role or team (solid)", "pool": "Pool: participant (solid, bold)"}.get(k, "Boundary / grouping (dashed)")
        else:
            if iconified(m, e):
                continue  # its icon gets a legend entry of its own
            k = style_key(e)
            text = kind_label(Element("x", e.kind, "", external=e.external)).strip("[]")
            text = text.split(":")[0]
        if k + text not in seen:
            seen.add(k + text)
            out.append((k, text))
    inter = {r.interaction for r in m.relations}
    if "sync" in inter:
        out.append(("edge-sync", "Solid arrow: synchronous request (points from caller)"))
    if "async" in inter:
        out.append(("edge-async", "Dashed arrow: asynchronous message / event"))
    if "data" in inter:
        out.append(("edge-data", "Dotted arrow: data flow (direction of data)"))
    if "dependency" in inter:
        out.append(("edge-dep", "Dashed open arrow: dependency / fallback path"))
    for c in categories(m):
        out.append((f"cat-{c}", f"{c} flows (coloured line, label repeats the protocol)"))
    seen_icons = []
    for e in m.elements:
        for ref in ([e.icon] if e.icon else []) + list(e.badges):
            info = icon_info(ref)
            if info and ref not in seen_icons and not (m.is_container(e.id) and ref == e.icon and info.get("group")):
                seen_icons.append(ref)
                out.append((f"icon-{ref}", info.get("label") or ref))
    return out


def _legend_rep(m: Model, key: str, text: str):
    """The first element drawn with this legend key (its real shape goes in the swatch)."""
    for e in m.elements:
        if m.is_container(e.id):
            continue
        if style_key(e) == key and text in kind_label(e):
            return e
    for e in m.elements:
        if not m.is_container(e.id) and style_key(e) == key:
            return e
    return None


# --------------------------------------------------------------------------------------
# 5. Emitters
# --------------------------------------------------------------------------------------

def _yaml(s: str) -> str:
    """A YAML scalar that survives ':', '#', quotes and newlines (JSON strings are valid YAML)."""
    return json.dumps(s.replace("\n", " "), ensure_ascii=False)


def _stmt(s: str) -> str:
    """Text for single-line statements ('title …' in Mermaid C4/arch/seq, PlantUML): no #, ;, newline."""
    return re.sub(r"[#;\r\n]+", " ", s).strip()


RESERVED = {
    "mermaid-seq": {"participant", "actor", "note", "loop", "alt", "else", "opt", "par", "and", "box", "rect",
                    "critical", "break", "autonumber", "title", "end", "activate", "deactivate", "create",
                    "destroy", "links", "link", "over", "left", "right", "of", "as", "accTitle", "accDescr"},
    "mermaid-arch": {"group", "service", "junction", "title", "in", "align", "accTitle", "accDescr"},
    "d2": {"title", "label", "style", "shape", "icon", "near", "width", "height", "link", "tooltip", "top", "left",
           "classes", "class", "vars", "direction", "constraint", "grid-rows", "grid-columns", "layers",
           "scenarios", "steps", "source-arrowhead", "target-arrowhead", "filled", "level", "imports"},
    "likec4": {"style", "title", "views", "view", "it", "this", "extend", "specification", "model", "element",
               "tag", "relationship", "description", "technology", "include", "exclude", "deployment",
               "dynamic", "global", "of", "with", "where", "and", "or", "not", "is", "icon", "color", "shape",
               "link", "metadata", "navigateTo", "parallel", "par", "instanceOf", "notation", "group",
               "import", "from", "kind", "type"},
    "structurizr": {"model", "views", "workspace", "group", "person", "softwareSystem", "container",
                    "component", "styles", "element", "relationship", "tags", "url", "properties",
                    "perspectives", "this", "description", "technology", "deploymentEnvironment"},
}


def tid(eid: str, target: str) -> str:
    """Target-safe identifier: reserved words get an 'e_' prefix (ids are unique case-insensitively)."""
    return f"e_{eid}" if eid in RESERVED.get(target, set()) or eid.lower() in RESERVED.get(target, set()) else eid


def _pq(s: str) -> str:
    """PlantUML / Mermaid-C4 string: their parsers mishandle escaped quotes, so use typographic ones."""
    return (s.replace("\\", "/").replace('"', "″").replace("'", "’")   # ” is a PlantUML quote; ″ is not
             .replace("<", "‹").replace(">", "›")                           # creole reads <x> as a tag
             .replace("\r", "").replace("\n", " "))


def _q(s: str) -> str:
    """Escape for double-quoted strings in DSLs (PlantUML, Structurizr, D2, DOT)."""
    return s.replace("\\", "\\\\").replace('"', '\\"').replace("\n", " ")


MERMAID_LAYOUT = ["dagre"]  # dagre exists in every Mermaid >= 9; 'elk' is v12's default (set via --mermaid-layout)
MERMAID_RESERVED = {"end", "graph", "flowchart", "subgraph", "class", "classDef", "click", "style",
                    "linkStyle", "direction", "default"}


def _mid(eid: str) -> str:
    return f"n_{eid}" if eid.lower() in {r.lower() for r in MERMAID_RESERVED} or eid[0] in "ox" else eid


def _mtext(s: str) -> str:
    """Mermaid label text: quotes and markdown-ish chars as entities."""
    return (s.replace("&", "#amp;").replace('"', "#quot;").replace("<", "#lt;")
             .replace(">", "#gt;").replace("|", "#124;"))


def emit_mermaid(m: Model, boxes=None) -> str:
    idx = m.by_id()
    # Pin look/theme: Mermaid 12 changed defaults (neo look, redux-color theme, ELK layout) and hosts run
    # different versions — an unpinned diagram renders differently on GitHub, in CI and in a wiki.
    out = ["---", f"title: {_yaml(m.title)}", "config:", "  look: classic", "  theme: default",
           f"  layout: {MERMAID_LAYOUT[0]}", "---", f"flowchart {m.direction}"]
    out.append(f"    accTitle: {_mtext(_stmt(m.title))}")
    out.append(f"    accDescr: {_mtext(_stmt(m.question or describe_one_line(m)))}")

    def node(e, ind):
        info = icon_info(e.icon) if e.icon else None
        if ICON_OPTS["mermaid"] and info and info.get("iconify"):
            # icon shape (Mermaid >= 11.3): needs the pack registered — mmdc --iconPacks / registerIconPacks.
            lbl = _mtext(" ".join([e.name, kind_label(e)] + ([e.ip] if e.ip else [])))
            return f'{ind}{_mid(e.id)}@{{ icon: "{info["iconify"]}", form: "square", label: "{lbl}", pos: "b", h: 56 }}'
        lines = [f"<b>{_mtext(e.name)}</b>", _mtext(kind_label(e))]
        if e.description:
            lines.append(f"<small>{_mtext(e.description)}</small>")
        lbl = "<br/>".join(lines)
        shape = KINDS[e.kind][1]
        open_, close = {"person": ('(["', '"])'), "cylinder": ('[("', '")]'), "queue": ('[["', '"]]'),
                        "rounded": ('("', '")'), "circle": ('(("', '"))'), "diamond": ('{"', '"}')}.get(shape, ('["', '"]'))
        return f"{ind}{_mid(e.id)}{open_}{lbl}{close}"

    def walk(container, ind):
        for e in m.elements:
            if e.parent != container:
                continue
            if m.is_container(e.id):
                out.append(f'{ind}subgraph {_mid(e.id)}["{_mtext(e.name)} {_mtext(kind_label(e))}"]')
                walk(e.id, ind + "    ")
                out.append(f"{ind}end")
            else:
                out.append(node(e, ind))

    walk(None, "    ")
    arrows = {"sync": "-->", "async": "-.->", "data": "-.->", "dependency": "-.->"}
    for r in m.relations:
        t = _mtext(rel_text(r, "\n")).replace("\n", "<br/>")
        out.append(f'    {_mid(r.source)} {arrows[r.interaction]}|"{t}"| {_mid(r.target)}')
    # styling
    classes = {}
    for e in m.elements:
        k = group_key(e) if m.is_container(e.id) else style_key(e)
        classes.setdefault(k, []).append(_mid(e.id))
    for k, ids in classes.items():
        p = PALETTE[k]
        fill = "transparent" if p["fill"] == "none" else p["fill"]
        dash = ",stroke-dasharray:6 4" if GROUP_DASHED.get(k) else ""
        cls = k + "Kind" if k in MERMAID_RESERVED else k  # `classDef end` is a parse error
        out.append(f"    classDef {cls} fill:{fill},stroke:{p['stroke']},color:{p['font']}{dash}")
        out.append(f"    class {','.join(ids)} {cls}")
    for i, r in enumerate(m.relations):
        st = []
        if r.interaction == "data":
            st.append("stroke-dasharray:2 4")
        if r.category:
            st.append(f"stroke:{edge_color(m, r)}")
            st.append(f"color:{edge_color(m, r)}")
        if st:
            out.append(f"    linkStyle {i} {','.join(st)}")
    if m.legend:
        out.append('    subgraph arch-legend["Legend"]')
        out.append("        direction TB")
        styled = []
        for j, (k, text) in enumerate(legend_entries(m)):
            if is_line_key(k):
                continue  # line styles are explained in the accessible description; Mermaid has no free lines
            rep = _legend_rep(m, k, text)
            shape = KINDS[rep.kind][1] if rep is not None else "box"
            open_, close = {"person": ('(["', '"])'), "cylinder": ('[("', '")]'), "queue": ('[["', '"]]'),
                            "rounded": ('("', '")'), "circle": ('(("', '"))'),
                            "diamond": ('{"', '"}')}.get(shape, ('["', '"]'))
            out.append(f"        lg-{j}{open_}{_mtext(text)}{close}")
            styled.append((f"lg-{j}", k))
        lines_ = [t for k, t in legend_entries(m) if is_line_key(k)]
        if lines_:
            out.append(f'        lg-lines["{"<br/>".join(_mtext(t) for t in lines_)}"]')
            styled.append(("lg-lines", "legendText"))
        out.append("    end")
        out.append("    classDef legendText fill:#FFFFFF,stroke:#4B5563,color:#1F2937")
        for nid, k in styled:
            out.append(f"    class {nid} {k + 'Kind' if k in MERMAID_RESERVED else k}")
    out.append("%% archdiagram-model: " + json.dumps(model_to_dict(m), ensure_ascii=False, separators=(",", ":")))
    return "\n".join(out) + "\n"


def describe_one_line(m: Model) -> str:
    leaves = m.leaves()
    names = ", ".join(e.name for e in leaves[:6]) + ("…" if len(leaves) > 6 else "")
    n, k = len(leaves), len(m.relations)
    return (f"{n} element{'s' * (n != 1)} ({names}) and {k} relationship{'s' * (k != 1)}. "
            f"See the long description for the full list.")


C4_MACRO = {
    ("person", False): "Person", ("person", True): "Person_Ext",
    ("system", False): "System", ("system", True): "System_Ext",
    ("container", False): "Container", ("container", True): "Container_Ext",
    ("database", False): "ContainerDb", ("database", True): "ContainerDb_Ext",
    ("queue", False): "ContainerQueue", ("queue", True): "ContainerQueue_Ext",
    ("storage", False): "ContainerDb", ("storage", True): "ContainerDb_Ext",
    ("service", False): "Container", ("service", True): "Container_Ext",
    ("component", False): "Component", ("component", True): "Component_Ext",
}


def _c4_check(m: Model):
    bad = [e.id for e in m.elements if e.kind in ("process", "actor")]
    if bad:
        raise ModelError(f"C4 output cannot express DFD kinds ({', '.join(bad)}); use mermaid/drawio/d2")
    bad = [e.id for e in m.elements if e.kind in PROCESS_KINDS]
    if bad:
        raise ModelError(f"C4 output cannot express process kinds ({', '.join(bad[:5])}); use bpmn, mermaid, drawio or d2")


def _c4_macro(m, e):
    if m.level == "component" and e.kind in ("database", "queue", "storage"):
        return {"database": "ComponentDb", "queue": "ComponentQueue", "storage": "ComponentDb"}[e.kind] + \
            ("_Ext" if e.external else "")
    if m.level in ("context", "landscape") and e.kind in ("database", "queue", "storage", "container", "service"):
        return {"database": "SystemDb", "queue": "SystemQueue", "storage": "SystemDb"}.get(e.kind, "System") + \
            ("_Ext" if e.external else "")
    return C4_MACRO.get((e.kind, e.external), "Container")


def _c4_body(m: Model, flavour: str) -> list:
    out = []
    rel_macro = "Rel"

    def walk(container, ind):
        for e in m.elements:
            if e.parent != container:
                continue
            if m.is_container(e.id) and not m.children(e.id):
                out.append(f"{ind}' empty boundary {e.id} omitted" if flavour == "plantuml"
                           else f"{ind}%% empty boundary {e.id} omitted")
                continue
            if m.is_container(e.id):
                if m.level in ("deployment", "network") or e.kind == "node":
                    typ = ", ".join(x for x in (e.technology, e.cidr, e.ip) if x)
                    out.append(f'{ind}Deployment_Node({e.id}, "{_pq(e.name)}", "{_pq(typ)}", '
                               f'"{_pq(e.description)}") {{')
                else:
                    macro = {"system": "System_Boundary", "container": "Container_Boundary"}.get(e.kind, "Boundary")  # noqa
                    if macro == "Boundary":
                        out.append(f'{ind}Boundary({e.id}, "{_pq(e.name)}", "{_pq(KINDS[e.kind][0])}") {{')
                    else:
                        out.append(f'{ind}{macro}({e.id}, "{_pq(e.name)}") {{')
                walk(e.id, ind + "    ")
                out.append(f"{ind}}}")
            elif e.kind in NETWORK_KINDS:
                typ = ", ".join(x for x in (KINDS[e.kind][0], e.technology, e.ip) if x)
                # C4-PlantUML: a body-less Node is an infrastructure node. Mermaid's parser rejects a Node
                # without children, so there the device becomes a Container typed with its kind.
                macro = "Node" if flavour == "plantuml" and m.level in ("deployment", "network") else "Container"
                out.append(f'{ind}{macro}({e.id}, "{_pq(e.name)}", "{_pq(typ)}", "{_pq(e.description)}")')
            else:
                macro = _c4_macro(m, e)
                if e.kind == "person" or macro.startswith("System"):
                    out.append(f'{ind}{macro}({e.id}, "{_pq(e.name)}", "{_pq(e.description)}")')
                else:
                    out.append(f'{ind}{macro}({e.id}, "{_pq(e.name)}", "{_pq(e.technology)}", "{_pq(e.description)}")')
    walk(None, "")
    for r in m.relations:
        label = f"{r.step}. {r.label}" if r.step is not None else r.label
        if flavour == "plantuml" and r.interaction != "sync":
            out.append(f'{rel_macro}({r.source}, {r.target}, "{_pq(label)}", "{_pq(rel_tech(r))}", '
                       f'$tags="{r.interaction}")')
        else:
            out.append(f'{rel_macro}({r.source}, {r.target}, "{_pq(label)}", "{_pq(rel_tech(r))}")')
    return out


def emit_mermaid_c4(m: Model, boxes=None) -> str:
    _c4_check(m)
    head = {"landscape": "C4Context", "context": "C4Context", "container": "C4Container",
            "component": "C4Component", "deployment": "C4Deployment", "dynamic": "C4Dynamic",
            "network": "C4Deployment"}.get(m.level, "C4Container")
    out = ["---", "config:", "  look: classic", "  theme: default", "---", head, f"    title {_stmt(m.title)}",
           f"    accTitle: {_mtext(_stmt(m.title))}", f"    accDescr: {_mtext(_stmt(m.question or describe_one_line(m)))}"]
    out += ["    " + line for line in _c4_body(m, "mermaid")]
    async_rels = [r for r in m.relations if r.interaction != "sync"]
    for r in async_rels:  # mermaid C4 has no dashed lines: make it visible in text instead
        pass
    out.append('    UpdateLayoutConfig($c4ShapeInRow="3", $c4BoundaryInRow="1")')
    return "\n".join(out) + "\n"


ARCH_ICON = {"person": "internet", "system": "server", "container": "server", "component": "server",
             "database": "database", "queue": "disk", "storage": "disk", "service": "server",
             "node": "cloud", "group": "cloud", "zone": "cloud", "process": "server", "actor": "internet",
             "network": "cloud", "region": "cloud", "cluster": "cloud", "internet": "internet",
             "client": "internet", "dns": "internet", "cdn": "internet"}


def emit_mermaid_arch(m: Model, boxes=None) -> str:
    if any(e.kind in PROCESS_KINDS for e in m.elements):
        raise ModelError("architecture-beta draws infrastructure, not process flows (no gateways, no edge labels); "
                         "use bpmn, mermaid, drawio or d2")
    boxes = boxes or layout(m)
    desc = (m.question or describe_one_line(m)) + \
        " Edge labels are not supported by architecture-beta: see the long description."
    out = ["---", "config:", "  look: classic", "  theme: default", "---", "architecture-beta",
           "    title " + re.sub(r"[\[\]]", " ", _stmt(m.title)), f"    accTitle: {_mtext(_stmt(m.title))}",
           f"    accDescr: {_mtext(_stmt(desc))}"]

    def esc(s):  # architecture-beta labels are bracketed, keep them simple
        return re.sub(r"[\[\]\n]", " ", s).strip()

    def walk(container, ind):
        for e in m.elements:
            if e.parent != container:
                continue
            info = icon_info(e.icon) if e.icon else None
            icon = info["iconify"] if info and info.get("iconify") else ARCH_ICON.get(e.kind, "server")
            inn = f" in {tid(e.parent, 'mermaid-arch')}" if e.parent else ""
            if m.is_container(e.id):
                out.append(f"{ind}group {tid(e.id, 'mermaid-arch')}({icon})[{esc(e.name)}]{inn}")
                walk(e.id, ind)
            else:
                label = esc(e.name + (f" - {e.technology}" if e.technology else ""))
                out.append(f"{ind}service {tid(e.id, 'mermaid-arch')}({icon})[{label}]{inn}")
    walk(None, "    ")
    # architecture-beta PLACES nodes from edge sides (fcose with side constraints), so sides must be
    # consistent: one node side per neighbour, opposite sides on the two ends, geometry-first preference.
    opposite = {"L": "R", "R": "L", "T": "B", "B": "T"}
    used: dict = {}
    leaf_ids = {e.id for e in m.leaves()}
    done = set()
    for r in m.relations:
        # architecture-beta: endpoints must be services, one edge per pair (duplicate edge ids crash it)
        if r.source not in leaf_ids or r.target not in leaf_ids or r.source == r.target \
                or frozenset((r.source, r.target)) in done:
            continue
        done.add(frozenset((r.source, r.target)))
        a, b = boxes[r.source], boxes[r.target]
        dx, dy = b.cx - a.cx, b.cy - a.cy
        prim = ("R" if dx >= 0 else "L") if abs(dx) >= abs(dy) else ("B" if dy >= 0 else "T")
        sec = ("B" if dy >= 0 else "T") if prim in "LR" else ("R" if dx >= 0 else "L")
        order = [prim, sec, opposite[sec], opposite[prim]]
        s1 = next((c for c in order if c not in used.get(r.source, set())
                   and opposite[c] not in used.get(r.target, set())), prim)
        s2 = opposite[s1]
        used.setdefault(r.source, set()).add(s1)
        used.setdefault(r.target, set()).add(s2)
        out.append(f"    {tid(r.source, 'mermaid-arch')}:{s1} --> {s2}:{tid(r.target, 'mermaid-arch')}")
    return "\n".join(out) + "\n"


# ---- draw.io ---------------------------------------------------------------------------



def _drawio_icon_style(ref: str) -> str:
    info = icon_info(ref) or {}
    st = info.get("drawio")
    if not st:
        data = icon_svg(ref)
        if data:  # draw.io takes inline SVG as data:image/svg+xml,<base64> (no ';base64' — ';' ends the key)
            st = ("shape=image;verticalLabelPosition=bottom;verticalAlign=top;aspect=fixed;imageAspect=0;"
                  "image=data:image/svg+xml," + data.split(",", 1)[1] + ";")
        else:
            st = "shape=mxgraph.basic.rect;fillColor=#FFFFFF;strokeColor=#1F2937;verticalLabelPosition=bottom;verticalAlign=top;"
    st = re.sub(r"points=\[\[.*?\]\];?", "", st)
    if "html=1" not in st:
        st += ";html=1;" if not st.endswith(";") else "html=1;"
    return st + ("" if st.endswith(";") else ";") + "labelBackgroundColor=#FFFFFF;"


def _drawio_style(m: Model, e: Element) -> str:
    if m.is_container(e.id) and e.icon and (icon_info(e.icon) or {}).get("drawio"):
        st = icon_info(e.icon)["drawio"]  # official vendor container (AWS Cloud, Region, VPC, subnet…)
        if "container=1" not in st:
            st += ("" if st.endswith(";") else ";") + "container=1;collapsible=0;"
        return st + "html=1;fontSize=13;"
    if m.is_container(e.id):
        k = group_key(e)
        p = PALETTE[k]
        dash = "dashed=1;dashPattern=8 4;" if GROUP_DASHED.get(k, True) else ""
        fill = "#F8FAFC" if k == "region" else "none"
        return (f"rounded=1;arcSize=2;whiteSpace=wrap;html=1;container=1;collapsible=0;{dash}"
                f"fillColor={fill};strokeColor={p['stroke']};fontColor={p['font']};"
                f"verticalAlign=top;align=left;spacingLeft=10;spacingTop=4;fontSize=13;strokeWidth=2;")
    p = PALETTE[style_key(e)]
    base = (f"whiteSpace=wrap;html=1;fillColor={p['fill']};strokeColor={p['stroke']};"
            f"fontColor={p['font']};fontSize=12;strokeWidth=1.5;")
    shape = KINDS[e.kind][1]
    if shape == "person":
        return "shape=mxgraph.c4.person2;" + base + "align=center;metaEdit=1;points=[[0.5,0,0],[1,0.5,0],[1,0.75,0],[0.75,1,0],[0.5,1,0],[0.25,1,0],[0,0.75,0],[0,0.5,0]];resizable=0;"
    if shape == "cylinder":
        return "shape=cylinder3;boundedLbl=1;backgroundOutline=1;size=15;" + base
    if shape == "queue":
        return "shape=cylinder3;direction=south;boundedLbl=1;backgroundOutline=1;size=15;horizontal=1;" + base
    if shape == "rounded":
        return "ellipse;" + base
    if shape == "circle":  # BPMN-style event: thick ring = end, double ring = intermediate
        extra = {"end": "strokeWidth=4;", "event": "double=1;"}.get(e.kind, "")
        return "ellipse;aspect=fixed;whiteSpace=wrap;" + base + extra
    if shape == "diamond":
        return "rhombus;whiteSpace=wrap;" + base
    return "rounded=1;arcSize=8;" + base


def _drawio_label(e: Element) -> str:
    parts = [f"<b>{html.escape(e.name)}</b>",
             f"<span style=\"font-size:11px\">{html.escape(kind_label(e))}</span>"]
    if e.ip:
        parts.append(f"<span style=\"font-size:11px;font-family:monospace\">{html.escape(e.ip)}</span>")
    if e.description:
        parts.append(f"<span style=\"font-size:11px\">{html.escape(e.description)}</span>")
    return "<br>".join(parts)


def emit_drawio(m: Model, boxes=None) -> str:
    boxes = boxes or layout(m)
    W, H = canvas_size(boxes)
    legend = legend_entries(m) if m.legend else []
    legend_w = 300 if legend else 0
    mxfile = ET.Element("mxfile", host="archdiagram", version=__version__, type="device")
    diagram = ET.SubElement(mxfile, "diagram", id="arch-" + _slug(m.title)[:20], name=m.title[:60] or "Page-1")
    model = ET.SubElement(diagram, "mxGraphModel", dx="1400", dy="900", grid="1", gridSize="10", guides="1",
                          tooltips="1", connect="1", arrows="1", fold="1", page="1", pageScale="1",
                          pageWidth=str(int(W + legend_w + 40)), pageHeight=str(int(max(H, 300 + 30 * len(legend)))),
                          math="0", shadow="0")
    root = ET.SubElement(model, "root")
    ET.SubElement(root, "mxCell", id="0")
    ET.SubElement(root, "mxCell", id="1", parent="0")
    idx = m.by_id()

    def geo(cell, x, y, w, h):
        ET.SubElement(cell, "mxGeometry", x=_n(x), y=_n(y), width=_n(w), height=_n(h), **{"as": "geometry"})

    edicts, rdicts = element_dicts(m), relation_dicts(m)
    # title + provenance
    meta = " · ".join(x for x in (m.level and f"{m.level} view", m.status, m.owner, m.version, m.updated) if x)
    tobj = ET.SubElement(root, "object", id="arch-title",
                         label=f"<b>{html.escape(m.title)}</b><br><span style=\"font-size:11px\">"
                               f"{html.escape(m.question)}</span><br><span style=\"font-size:10px;color:#4B5563\">"
                               f"{html.escape(meta)}</span>",
                         archdiagram=json.dumps(header_dict(m), ensure_ascii=False, separators=(",", ":")))
    t = ET.SubElement(tobj, "mxCell", parent="1", vertex="1",
                      style="text;html=1;align=left;verticalAlign=top;whiteSpace=wrap;fontSize=16;fontColor=#1F2937;")
    geo(t, 40, 16, max(400, W - 80), TITLE_H)

    # parents before children: draw.io needs container cells to precede their children
    def walk(container):
        for e in m.elements:
            if e.parent != container:
                continue
            b = boxes[e.id]
            pb = boxes[e.parent] if e.parent else Box(0, 0, 0, 0)
            value = (f"<b>{html.escape(e.name)}</b> <span style=\"font-size:11px\">{html.escape(kind_label(e))}"
                     f"{(' ' + html.escape(e.ip)) if e.ip else ''}</span>"
                     if m.is_container(e.id) else _drawio_label(e))
            obj = ET.SubElement(root, "object", id=e.id, label=value,
                                **({"technology": e.technology} if e.technology else {}),
                                **({"description": e.description} if e.description else {}),
                                **({"kind": e.kind}),
                                **({"link": e.url} if e.url else {}),
                                **({"tags": " ".join(e.tags)} if e.tags else {}))
            obj.set("placeholders", "1")
            obj.set("archdiagram", json.dumps(edicts[e.id], ensure_ascii=False, separators=(",", ":")))
            if e.icon:
                obj.set("icon", e.icon)
            if iconified(m, e):
                # vendor convention: the icon IS the node, the label sits underneath
                iw, ih = icon_size(e.icon)
                cell = ET.SubElement(obj, "mxCell", style=_drawio_icon_style(e.icon), vertex="1",
                                     parent=e.parent or "1")
                geo(cell, b.x - pb.x + (b.w - iw) / 2, b.y - pb.y, iw, ih)
            else:
                cell = ET.SubElement(obj, "mxCell", style=_drawio_style(m, e), vertex="1",
                                     parent=e.parent or "1")
                geo(cell, b.x - pb.x, b.y - pb.y, b.w, b.h)
            for j, ref in enumerate(e.badges):  # NSG / SG markers pinned to the group's top-right corner
                bc = ET.SubElement(root, "mxCell", id=f"{e.id}-badge-{j}", value="", vertex="1", parent=e.id,
                                   style=_drawio_icon_style(ref) + "noLabel=1;")
                geo(bc, b.w - 34 - 30 * j, 6, 26, 26)
            if m.is_container(e.id):
                walk(e.id)
    walk(None)

    label_fracs = place_labels(m, boxes)
    for r in m.relations:
        dash = {"sync": "", "async": "dashed=1;dashPattern=8 4;", "data": "dashed=1;dashPattern=2 4;",
                "dependency": "dashed=1;endArrow=open;"}[r.interaction]
        end = "" if "endArrow" in dash else "endArrow=block;endFill=1;"
        col = edge_color(m, r)
        font = col if r.category else PALETTE["edge"]["font"]
        style = (f"edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;jettySize=auto;html=1;"
                 f"jumpStyle=arc;jumpSize=8;strokeWidth=1.5;strokeColor={col};"
                 f"fontColor={font};fontSize=11;labelBackgroundColor=#FFFFFF;{end}{dash}")
        value = html.escape(r.label if r.step is None else f"{r.step}. {r.label}")
        tech = rel_tech(r)
        if tech:
            value += f"<br><span style=\"font-size:10px\">[{html.escape(tech)}]</span>"
        attrs = {"id": r.id, "label": value, "interaction": r.interaction,
                 "archdiagram": json.dumps(rdicts[r.id], ensure_ascii=False, separators=(",", ":"))}
        for k_ in ("technology", "port", "category"):
            if getattr(r, k_):
                attrs[k_] = getattr(r, k_)
        if r.encrypted is not None:
            attrs["encrypted"] = "true" if r.encrypted else "false"
        obj = ET.SubElement(root, "object", **attrs)
        cell = ET.SubElement(obj, "mxCell", style=style, edge="1", parent="1", source=r.source, target=r.target)
        g = ET.SubElement(cell, "mxGeometry", relative="1", **{"as": "geometry"})
        pts = route(m, boxes, r)
        if len(pts) > 2:  # hand draw.io the bends: it keeps them, and our channels never overlap
            arr = ET.SubElement(g, "Array", **{"as": "points"})
            for x, y in pts[1:-1]:
                ET.SubElement(arr, "mxPoint", x=_n(x), y=_n(y))
        if len(pts) >= 2:
            a_, b_ = anchor_box(m, boxes, r.source), anchor_box(m, boxes, r.target)
            (x0, y0), (x1, y1) = pts[0], pts[-1]
            ex, ey = (x0 - a_.x) / a_.w, (y0 - a_.y) / a_.h
            nx, ny = (x1 - b_.x) / b_.w, (y1 - b_.y) / b_.h
            st_ = cell.get("style") + (f"exitX={ex:.3f};exitY={ey:.3f};exitDx=0;exitDy=0;exitPerimeter=0;"
                                       f"entryX={nx:.3f};entryY={ny:.3f};entryDx=0;entryDy=0;entryPerimeter=0;")
            cell.set("style", st_)
        frac = label_fracs.get(r.id, label_position(pts, label_end(m, r))[2])
        g.set("x", _n(round(frac * 2 - 1, 3)))  # draw.io: -1 = source end … +1 = target end
        ET.SubElement(g, "mxPoint", **{"as": "offset"})

    if legend:
        lx, ly = W + 10, TITLE_H + 20
        lg = ET.SubElement(root, "mxCell", id="arch-legend", parent="1", vertex="1", value="<b>Legend</b>",
                           style="rounded=0;whiteSpace=wrap;html=1;container=1;collapsible=0;fillColor=#FFFFFF;"
                                 "strokeColor=#4B5563;verticalAlign=top;align=left;spacingLeft=8;fontColor=#1F2937;")
        geo(lg, lx, ly, legend_w - 20, 40 + 36 * len(legend))
        for j, (k, text) in enumerate(legend):
            y = 34 + 36 * j
            if is_line_key(k):
                inter, col = line_key_style(m, k)
                st = {"sync": "", "async": "dashed=1;dashPattern=8 4;",
                      "data": "dashed=1;dashPattern=2 4;", "dependency": "dashed=1;endArrow=open;"}[inter]
                ln = ET.SubElement(root, "mxCell", id=f"lg-{j}", parent="arch-legend", edge="1", value="",
                                   style=f"html=1;endArrow=block;endFill=1;strokeWidth=1.5;"
                                         f"strokeColor={col};{st}")
                g = ET.SubElement(ln, "mxGeometry", width="50", height="50", relative="1", **{"as": "geometry"})
                ET.SubElement(g, "mxPoint", x="10", y=_n(y + 12), **{"as": "sourcePoint"})
                ET.SubElement(g, "mxPoint", x="60", y=_n(y + 12), **{"as": "targetPoint"})
            elif k.startswith("icon-"):
                sw = ET.SubElement(root, "mxCell", id=f"lg-{j}", parent="arch-legend", vertex="1", value="",
                                   style=_drawio_icon_style(k[5:]) + "noLabel=1;")
                geo(sw, 22, y - 2, 26, 26)
            else:
                rep = _legend_rep(m, k, text)
                st = _drawio_style(m, rep) if rep is not None else ""
                st = re.sub(r"container=1;|verticalLabelPosition=bottom;|resizable=0;", "", st)
                if k in GROUP_DASHED:
                    st = (f"rounded=1;html=1;fillColor=none;strokeColor={PALETTE[k]['stroke']};"
                          + ("dashed=1;" if GROUP_DASHED[k] else ""))
                sw = ET.SubElement(root, "mxCell", id=f"lg-{j}", parent="arch-legend", vertex="1", value="", style=st)
                shape_ = KINDS[rep.kind][1] if rep is not None else "box"
                if shape_ == "person":
                    geo(sw, 22, y - 2, 26, 28)
                elif shape_ in ("cylinder", "queue"):
                    geo(sw, 20, y - 6, 30, 34)  # a flat 50×24 cylinder reads as an ellipse
                elif shape_ == "circle":
                    geo(sw, 21, y - 4, 28, 28)
                elif shape_ == "diamond":
                    geo(sw, 17, y - 6, 36, 32)
                else:
                    geo(sw, 10, y, 50, 24)
            tx = ET.SubElement(root, "mxCell", id=f"lgt-{j}", parent="arch-legend", vertex="1",
                               value=html.escape(text),
                               style="text;html=1;align=left;verticalAlign=middle;whiteSpace=wrap;fontSize=11;fontColor=#1F2937;")
            geo(tx, 70, y - 4, legend_w - 100, 32)
    ET.indent(mxfile, space="  ")
    return ET.tostring(mxfile, encoding="unicode") + "\n"


def _n(v) -> str:
    v = round(float(v), 1)
    return str(int(v)) if v == int(v) else str(v)


def _slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-") or "diagram"


# ---- Excalidraw -----------------------------------------------------------------------

def _rng(seed_text: str) -> random.Random:
    return random.Random(zlib.crc32(seed_text.encode()))


def _xbase(rng, eid, typ, x, y, w, h, **kw):
    d = {
        "id": eid, "type": typ, "x": round(x, 2), "y": round(y, 2), "width": round(w, 2), "height": round(h, 2),
        "angle": 0, "strokeColor": "#1e1e1e", "backgroundColor": "transparent", "fillStyle": "solid",
        "strokeWidth": 2, "strokeStyle": "solid", "roughness": 0, "opacity": 100, "groupIds": [],
        "frameId": None, "roundness": None, "seed": rng.randint(1, 2**31 - 1),
        "version": 1, "versionNonce": rng.randint(1, 2**31 - 1), "isDeleted": False,
        "boundElements": [], "updated": 1, "link": None, "locked": False,
    }
    d.update(kw)
    return d


def _xtext(rng, eid, text, x, y, w, h, container=None, size=16, align="center", valign="middle", color="#1e1e1e"):
    lines = text.split("\n")
    return _xbase(rng, eid, "text", x, y, w, h, strokeColor=color, text=text, originalText=text,
                  fontSize=size, fontFamily=5, textAlign=align, verticalAlign=valign,
                  containerId=container, lineHeight=1.25, autoResize=True,
                  height=round(size * 1.25 * len(lines), 2))


def _border_point(b: Box, toward: tuple, gap=6.0) -> tuple:
    """Point on the border of b (plus gap) on the segment from its centre toward `toward`."""
    cx, cy = b.cx, b.cy
    dx, dy = toward[0] - cx, toward[1] - cy
    if dx == 0 and dy == 0:
        return cx, cy
    sx = (b.w / 2 + gap) / abs(dx) if dx else math.inf
    sy = (b.h / 2 + gap) / abs(dy) if dy else math.inf
    s = min(sx, sy)
    return cx + dx * s, cy + dy * s


def emit_excalidraw(m: Model, boxes=None) -> str:
    boxes = boxes or layout(m)
    rng = _rng(m.title)
    els = []
    by = {}
    title = m.title + (f"\n{m.question}" if m.question else "")
    edicts, rdicts = element_dicts(m), relation_dicts(m)
    els.append(_xtext(rng, "arch-title", title, 40, 16, 900, 40, align="left", valign="top", size=20))
    els[-1]["customData"] = {"archdiagram": header_dict(m)}
    # containers first (z-order: behind), then leaves
    ordered = [e for e in m.elements if m.is_container(e.id)] + [e for e in m.elements if not m.is_container(e.id)]
    files = {}

    def add_file(ref):
        data = icon_svg(ref)
        if not data:
            return None
        fid = "icon-" + re.sub(r"[^A-Za-z0-9]+", "-", ref).strip("-")
        files[fid] = {"mimeType": "image/svg+xml", "id": fid, "dataURL": data, "created": 1}
        return fid

    for e in ordered:
        b = boxes[e.id]
        if iconified(m, e) and add_file(e.icon):
            # icon + label below; arrows bind to the image (Excalidraw image elements are bindable)
            iw, ih = icon_size(e.icon)
            img = _xbase(rng, e.id, "image", b.x + (b.w - iw) / 2, b.y, iw, ih, strokeColor="transparent",
                         fileId=add_file(e.icon), status="saved", scale=[1, 1], crop=None,
                         groupIds=[f"g-{e.id}"], customData={"archdiagram": edicts[e.id]})
            if e.url:
                img["link"] = e.url
            els.append(img)
            by[e.id] = img
            t = _xtext(rng, f"{e.id}-label", "\n".join(label_lines(e)), b.x, b.y + ih + 6, b.w, b.h - ih - 6,
                       size=13, valign="top")
            t["groupIds"] = [f"g-{e.id}"]
            els.append(t)
            continue
        k = group_key(e) if m.is_container(e.id) else style_key(e)
        p = PALETTE[k]
        shape = KINDS[e.kind][1]
        typ = {"rounded": "ellipse", "circle": "ellipse", "diamond": "diamond"}.get(shape, "rectangle")
        kw = {"strokeColor": p["stroke"], "backgroundColor": "transparent" if p["fill"] == "none" else p["fill"],
              "roundness": {"type": 3}}
        if m.is_container(e.id):
            kw.update(strokeStyle="dashed" if GROUP_DASHED.get(k, True) else "solid",
                      backgroundColor="#F8FAFC" if k == "region" else "transparent")
        if e.kind == "end":
            kw["strokeWidth"] = 4
        r = _xbase(rng, e.id, typ, b.x, b.y, b.w, b.h, **kw)
        r["customData"] = {"archdiagram": edicts[e.id]}
        if e.url:
            r["link"] = e.url
        els.append(r)
        if shape in ("cylinder", "queue") and not m.is_container(e.id):
            # Excalidraw has no cylinder: add the cap as a grouped ellipse so the shape still says "store"
            cap = (b.x + 4, b.y + 4, b.w - 8, 18) if shape == "cylinder" else (b.x + b.w - 26, b.y + 4, 22, b.h - 8)
            els.append(_xbase(rng, f"{e.id}-cap", "ellipse", *cap, strokeColor=p["font"],
                              backgroundColor="transparent", strokeWidth=1, groupIds=[f"g-{e.id}"]))
            r["groupIds"] = [f"g-{e.id}"]
        by[e.id] = r
        tid = f"{e.id}-label"
        if m.is_container(e.id):
            # boundary title is a free text inside the top-left corner (a contained label would be centred)
            t = _xtext(rng, tid, f"{e.name} {kind_label(e)}", b.x + 12, b.y + 10, b.w - 24, 20,
                       size=16, align="left", valign="top", color=p["font"])
            t["groupIds"] = [f"g-{e.id}"]
            r["groupIds"] = [f"g-{e.id}"]
        else:
            text = "\n".join(label_lines(e))
            t = _xtext(rng, tid, text, b.x + 10, b.y + 10, b.w - 20, b.h - 20, container=e.id,
                       size=14 if len(text) > 40 else 16, color=p["font"])
            t["y"] = round(b.cy - t["height"] / 2, 2)
            r["boundElements"].append({"id": tid, "type": "text"})
        els.append(t)
    for r_ in m.relations:
        pts = route(m, boxes, r_)
        p1, p2 = pts[0], pts[-1]
        aid = f"{r_.id}-{r_.source}-{r_.target}"
        style = {"sync": "solid", "async": "dashed", "data": "dotted", "dependency": "dashed"}[r_.interaction]
        rel_pts = [[round(x - p1[0], 2), round(y - p1[1], 2)] for x, y in pts]
        xs, ys = [q[0] for q in rel_pts], [q[1] for q in rel_pts]
        arrow = _xbase(rng, aid, "arrow", p1[0], p1[1], max(xs) - min(xs), max(ys) - min(ys),
                       strokeColor=edge_color(m, r_), strokeStyle=style,
                       roundness=None if len(pts) > 2 else {"type": 2},
                       points=rel_pts,
                       lastCommittedPoint=None,
                       startBinding={"elementId": r_.source, "focus": 0, "gap": 6},
                       endBinding={"elementId": r_.target, "focus": 0, "gap": 6},
                       startArrowhead=None, endArrowhead="triangle" if r_.interaction != "dependency" else "arrow",
                       elbowed=False, customData={"archdiagram": rdicts[r_.id]})
        by[r_.source]["boundElements"].append({"id": aid, "type": "arrow"})
        by[r_.target]["boundElements"].append({"id": aid, "type": "arrow"})
        els.append(arrow)
        lbl = rel_text(r_)
        if lbl:
            tid = f"{aid}-label"
            mx, my, _ = label_position(pts, label_end(m, r_))
            w = 7 * max(len(x) for x in lbl.split("\n")) + 10
            t = _xtext(rng, tid, lbl, mx - w / 2, my - 20, w, 40, container=aid, size=13,
                       color=edge_color(m, r_) if r_.category else PALETTE["edge"]["font"])
            arrow["boundElements"].append({"id": tid, "type": "text"})
            els.append(t)
    if m.legend:
        W, _ = canvas_size(boxes)
        lx, ly = W + 20, TITLE_H + 20
        entries = legend_entries(m)
        els.append(_xbase(rng, "arch-legend", "rectangle", lx, ly, 420, 50 + 34 * len(entries),
                          strokeColor="#4B5563", backgroundColor="#FFFFFF", roundness=None))
        els.append(_xtext(rng, "arch-legend-title", "Legend", lx + 10, ly + 8, 200, 20, align="left", valign="top"))
        for j, (k, text) in enumerate(entries):
            y = ly + 44 + 34 * j
            if is_line_key(k):
                inter, col = line_key_style(m, k)
                st = {"sync": "solid", "async": "dashed", "data": "dotted", "dependency": "dashed"}[inter]
                els.append(_xbase(rng, f"lg-{j}", "arrow", lx + 10, y + 10, 50, 0, strokeStyle=st,
                                  strokeColor=col, points=[[0, 0], [50, 0]],
                                  lastCommittedPoint=None, startBinding=None, endBinding=None,
                                  startArrowhead=None, endArrowhead="triangle", elbowed=False,
                                  roundness={"type": 2}))
            elif k.startswith("icon-"):
                els.append(_xbase(rng, f"lg-{j}", "rectangle", lx + 22, y, 24, 24, customData={"icon": k[5:]}))
            else:
                p = PALETTE[k]
                els.append(_xbase(rng, f"lg-{j}", "rectangle", lx + 10, y, 50, 22, strokeColor=p["stroke"],
                                  backgroundColor="transparent" if p["fill"] == "none" else p["fill"],
                                  strokeStyle="dashed" if GROUP_DASHED.get(k) else "solid",
                                  roundness={"type": 3}))
            els.append(_xtext(rng, f"lgt-{j}", text, lx + 70, y + 2, 340, 18, size=13, align="left"))
    for el in els:  # legend swatches for icons
        if el["type"] == "rectangle" and str(el["id"]).startswith("lg-") and el.get("customData", {}).get("icon"):
            fid = add_file(el["customData"]["icon"])
            if fid:
                el.update(type="image", fileId=fid, status="saved", scale=[1, 1], crop=None,
                          strokeColor="transparent", backgroundColor="transparent", width=24, height=24)
    scene = {"type": "excalidraw", "version": 2, "source": f"archdiagram/{__version__}",
             "elements": els, "appState": {"viewBackgroundColor": "#ffffff", "gridSize": 20},
             "files": files}
    return json.dumps(scene, indent=2, ensure_ascii=False) + "\n"


# ---- tldraw -----------------------------------------------------------------------------

# Serialized schema of tldraw 5.5.2 (createTLSchema().serialize()). Files written against an
# older schema are migrated up on load; files with a NEWER schema than the app are refused,
# so this pins a version every tldraw >= 5.5 can open. Re-derive when bumping.
TLDRAW_SCHEMA = {"schemaVersion": 2, "sequences": {
    "com.tldraw.store": 5, "com.tldraw.asset": 1, "com.tldraw.camera": 1, "com.tldraw.document": 2,
    "com.tldraw.instance": 26, "com.tldraw.instance_page_state": 5, "com.tldraw.page": 1,
    "com.tldraw.instance_presence": 6, "com.tldraw.pointer": 1, "com.tldraw.shape": 4, "com.tldraw.user": 1,
    "com.tldraw.asset.image": 6, "com.tldraw.asset.video": 5, "com.tldraw.asset.bookmark": 2,
    "com.tldraw.shape.arrow": 8, "com.tldraw.shape.bookmark": 2, "com.tldraw.shape.draw": 5,
    "com.tldraw.shape.embed": 4, "com.tldraw.shape.frame": 1, "com.tldraw.shape.geo": 12,
    "com.tldraw.shape.group": 0, "com.tldraw.shape.highlight": 4, "com.tldraw.shape.image": 5,
    "com.tldraw.shape.line": 5, "com.tldraw.shape.note": 13, "com.tldraw.shape.text": 4,
    "com.tldraw.shape.video": 4, "com.tldraw.binding.arrow": 1}}


TL_TEXT_SCALE = 0.72


def rich_text(text: str) -> dict:
    """Plain text -> tldraw TLRichText (TipTap doc), identical to tldraw's toRichText()."""
    paras = []
    for line in text.split("\n"):
        paras.append({"type": "paragraph", "content": [{"type": "text", "text": line}]} if line
                     else {"type": "paragraph"})
    return {"type": "doc", "content": paras}


def _tl_index(i: int) -> str:
    """Valid, strictly increasing fractional-index keys: a1..a9, aA..aZ, aa..az, then b-range (2 digits)."""
    digits = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
    if i < 61:
        return "a" + digits[i + 1]
    j = i - 61
    return "b" + digits[1 + j // 62] + digits[j % 62] if j // 62 < 61 else f"c{j:03d}"


def emit_tldraw(m: Model, boxes=None) -> str:
    boxes = boxes or layout(m)
    page = "page:page"
    recs = [
        {"gridSize": 10, "name": m.title[:80], "meta": {}, "id": "document:document", "typeName": "document"},
        {"meta": {}, "id": page, "name": "Architecture", "index": "a1", "typeName": "page"},
    ]
    counter = {"n": 0}

    def nxt():
        counter["n"] += 1
        return _tl_index(counter["n"])

    def shape(sid, typ, x, y, parent, props, meta=None):
        return {"x": round(x, 2), "y": round(y, 2), "rotation": 0, "isLocked": False, "opacity": 1,
                "meta": meta or {}, "id": sid, "type": typ, "parentId": parent, "index": nxt(),
                "props": props, "typeName": "shape"}

    def geo_props(w, h, geo, color, text, fill="semi", dash="solid", size="s", align="middle", valign="middle",
                  url=""):
        return {"w": round(w, 2), "h": round(h, 2), "geo": geo, "color": color, "labelColor": "black",
                "fill": fill, "dash": dash, "size": size, "font": "sans", "align": align,
                "verticalAlign": valign, "growY": 0, "url": url, "scale": 1, "flipX": False, "flipY": False,
                "richText": rich_text(text)}

    W_, _ = canvas_size(boxes)
    t_props = {"color": "black", "size": "m", "font": "sans", "textAlign": "start", "w": max(900, W_ - 80) / 0.8,
               "richText": rich_text(m.title + (f"\n{m.question}" if m.question else "")),
               "scale": 0.8, "autoSize": False}
    edicts, rdicts = element_dicts(m), relation_dicts(m)
    recs.append(shape("shape:arch-title", "text", 40, 8, page, t_props, {"archdiagram": header_dict(m)}))
    sid = {e.id: f"shape:{e.id}" for e in m.elements}

    def walk(container):
        for e in m.elements:
            if e.parent != container:
                continue
            b = boxes[e.id]
            pb = boxes[e.parent] if e.parent else Box(0, 0, 0, 0)
            parent = sid[e.parent] if e.parent else page
            meta = {"modelId": e.id, "archdiagram": edicts[e.id]}
            if m.is_container(e.id):
                color = TLDRAW_COLOR[group_key(e)]
                props = {"w": round(b.w, 2), "h": round(b.h, 2), "name": f"{e.name} {kind_label(e)}",
                         "color": color}
                recs.append(shape(sid[e.id], "frame", b.x - pb.x, b.y - pb.y, parent, props, meta))
                walk(e.id)
            elif iconified(m, e) and icon_svg(e.icon):
                iw, ih = icon_size(e.icon)
                aid_ = "asset:" + re.sub(r"[^A-Za-z0-9]+", "-", e.icon).strip("-")
                if aid_ not in assets:
                    assets[aid_] = {"meta": {}, "id": aid_, "type": "image", "typeName": "asset",
                                    "props": {"w": iw, "h": ih, "name": aid_[6:] + ".svg", "isAnimated": False,
                                              "mimeType": "image/svg+xml", "src": icon_svg(e.icon)}}
                info = icon_info(e.icon) or {}
                recs.append(shape(sid[e.id], "image", b.x - pb.x + (b.w - iw) / 2, b.y - pb.y, parent,
                                  {"w": iw, "h": ih, "playing": True, "url": e.url, "assetId": aid_, "crop": None,
                                   "flipX": False, "flipY": False,
                                   "altText": f"{info.get('label', e.icon)} icon: {e.name}"},
                                  dict(meta, icon=e.icon, name=e.name)))
                # tldraw's smallest text ('s') is ~18 px; scale it to the layout's 13 px so the label fits
                # the space the layout reserved (w is in unscaled units, hence / TL_TEXT_SCALE)
                recs.append(shape(f"shape:{e.id}-label", "text", b.x - pb.x - 10, b.y - pb.y + ih + 4, parent,
                                  {"color": "black", "size": "s", "font": "sans", "textAlign": "middle",
                                   "w": round((b.w + 20) / TL_TEXT_SCALE, 2),
                                   "richText": rich_text("\n".join(label_lines(e))),
                                   "scale": TL_TEXT_SCALE, "autoSize": False}, {"labelOf": e.id}))
            else:
                geo = {"rounded": "oval", "circle": "ellipse", "diamond": "diamond"}.get(KINDS[e.kind][1], "rectangle")
                fill = "solid" if not e.external else "pattern"
                props = geo_props(b.w, b.h, geo, TLDRAW_COLOR[style_key(e)], "\n".join(label_lines(e)),
                                  fill=fill, url=e.url)
                if e.kind in ("person",):
                    props["dash"] = "solid"
                recs.append(shape(sid[e.id], "geo", b.x - pb.x, b.y - pb.y, parent, props, meta))
    assets: dict = {}
    walk(None)
    recs.extend(assets.values())
    for r in m.relations:
        a, b = anchor_box(m, boxes, r.source), anchor_box(m, boxes, r.target)
        p1, p2 = _border_point(a, (b.cx, b.cy)), _border_point(b, (a.cx, a.cy))
        anchors = ({"x": 0.5, "y": 0.5}, {"x": 0.5, "y": 0.5})
        precise = False
        if r.source == r.target:  # self-loop: two precise anchors on the right side, curved
            loop = route(m, boxes, r)
            p1, p2 = loop[0], loop[-1]
            anchors = ({"x": (p1[0] - a.x) / a.w, "y": (p1[1] - a.y) / a.h},
                       {"x": (p2[0] - a.x) / a.w, "y": (p2[1] - a.y) / a.h})
            precise = True
        aid = f"shape:{r.id}"
        dash = {"sync": "solid", "async": "dashed", "data": "dotted", "dependency": "dashed"}[r.interaction]
        kind_, bend = "elbow", 0.0
        path_ = route(m, boxes, r)
        if r.source == r.target:
            kind_, bend = "arc", -60.0
        elif len(path_) == 6:  # our router needed an obstacle detour: tldraw's elbow router would not
            mx_, my_ = (p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2
            lane_pt = ((path_[2][0] + path_[3][0]) / 2, (path_[2][1] + path_[3][1]) / 2)
            dx_, dy_ = p2[0] - p1[0], p2[1] - p1[1]
            ln_ = math.hypot(dx_, dy_) or 1
            nx_, ny_ = -dy_ / ln_, dx_ / ln_
            bend = -((lane_pt[0] - mx_) * nx_ + (lane_pt[1] - my_) * ny_)
            bend += math.copysign(40, bend)  # an arc is fuller near its ends than a lane: add margin
            kind_ = "arc"
        props = {"kind": kind_, "labelColor": "black", "color": edge_tl_color(m, r), "fill": "none", "dash": dash,
                 "size": "s", "arrowheadStart": "none",
                 "arrowheadEnd": "arrow" if r.interaction == "dependency" else "triangle", "font": "sans",
                 "start": {"x": 0, "y": 0}, "end": {"x": round(p2[0] - p1[0], 2), "y": round(p2[1] - p1[1], 2)},
                 "bend": round(bend, 2), "richText": rich_text(rel_text(r)), "labelPosition": 0.5, "scale": 0.75,
                 "elbowMidPoint": 0.5}
        recs.append(shape(aid, "arrow", p1[0], p1[1], page, props,
                          {"archdiagram": rdicts[r.id]}))
        for (term, target), anchor in zip((("start", r.source), ("end", r.target)), anchors):
            recs.append({"meta": {}, "id": f"binding:{r.id}-{term}", "type": "arrow", "fromId": aid,
                         "toId": sid[target], "props": {"terminal": term, "normalizedAnchor": anchor,
                                                         "isExact": False, "isPrecise": precise, "snap": "none"},
                         "typeName": "binding"})
    if m.legend:
        W, _ = canvas_size(boxes)
        entries = legend_entries(m)
        cats = categories(m)
        lines = ["Legend"] + [
            (f"── {CATEGORY_TLDRAW[cats.index(k[4:]) % len(CATEGORY_TLDRAW)]}" if k.startswith("cat-")
             else "▣ icon" if k.startswith("icon-") else _legend_glyph(k)) + f"  {t}" for k, t in entries]
        legend_lines = sum(1 + len(x) // 46 for x in lines)  # wrapped lines at 440 px, size 's'
        recs.append(shape("shape:arch-legend", "geo", W + 20, TITLE_H + 20, page,
                          geo_props(440, 40 + 27 * legend_lines, "rectangle", "black", "\n".join(lines),
                                    fill="none", align="start", valign="start")))
    doc = {"tldrawFileFormatVersion": 1, "schema": TLDRAW_SCHEMA, "records": recs}
    return json.dumps(doc, indent=2, ensure_ascii=False) + "\n"


def _legend_glyph(k: str) -> str:
    return {"edge-sync": "──▶", "edge-async": "- - ▶", "edge-data": "··▶", "edge-dep": "- - >",
            "boundary": "┄┄ frame", "zone": "┄┄ red frame", "network": "┄┄ blue frame",
            "region": "── grey frame", "cluster": "┄┄ light-blue frame"}.get(k, "■ " + TLDRAW_COLOR.get(k, ""))


# ---- D2 ---------------------------------------------------------------------------------

def _d2_icon(ref: str):
    """Local file written by `render` (ICON_OPTS['files']), else a public SVG URL, else None."""
    if ref in ICON_OPTS["files"]:
        return ICON_OPTS["files"][ref]
    info = icon_info(ref) or {}
    src = info.get("svg") or {}
    if "url" in src:
        return src["url"]
    ic = src.get("iconify")
    if ic and not ic.startswith("aws:"):  # the awslabs pack is not served by the public Iconify API
        p_, n_ = ic.split(":", 1)
        return f"https://api.iconify.design/{p_}/{n_}.svg"
    return None


def _d2k(eid: str) -> str:
    """A D2 key: reserved words prefixed, always quoted (D2 keys are case-insensitive — see validate)."""
    return '"' + tid(eid, "d2") + '"'


def emit_d2(m: Model, boxes=None) -> str:
    dirmap = {"LR": "right", "RL": "left", "TB": "down", "BT": "up"}
    md = [f"  ## {_stmt(m.title).replace('|||', '| | |')}"]
    if m.question:
        md.append("  " + _stmt(m.question).replace("|||", "| | |"))
    out = [f"# {_stmt(m.title)}", f"direction: {dirmap[m.direction]}", "",
           "title: |||md", *md, "||| {near: top-center}", ""]
    out.append("classes: {")
    used = sorted({style_key(e) if not m.is_container(e.id) else group_key(e)
                   for e in m.elements})
    for k in used:
        p = PALETTE[k]
        out.append(f"  {k}: {{")
        if p["fill"] != "none":
            out.append(f'    style.fill: "{p["fill"]}"')
        else:
            out.append('    style.fill: transparent')
            out.append("    style.stroke-dash: 4")
        out.append(f'    style.stroke: "{p["stroke"]}"')
        font = p["stroke"] if k == "person" else p["font"]  # D2 draws a person's label below the shape
        out.append(f'    style.font-color: "{font}"')
        out.append("  }")
    out.append("}")
    out.append("")
    path = {}

    def walk(container, ind, prefix):
        for e in m.elements:
            if e.parent != container:
                continue
            path[e.id] = prefix + _d2k(e.id)
            if m.is_container(e.id):
                k = group_key(e)
                out.append(f'{ind}{_d2k(e.id)}: "{_q(e.name)} {_q(kind_label(e))}" {{')
                out.append(f"{ind}  class: {k}")
                walk(e.id, ind + "  ", path[e.id] + ".")
                out.append(f"{ind}}}")
            else:
                label = "\\n".join(_q(x) for x in label_lines(e))
                shape = {"person": "person", "cylinder": "cylinder", "queue": "queue", "rounded": "oval",
                         "circle": "circle", "diamond": "diamond"}.get(
                    KINDS[e.kind][1], "rectangle")
                out.append(f'{ind}{_d2k(e.id)}: "{label}" {{')
                out.append(f"{ind}  shape: {shape}")
                out.append(f"{ind}  class: {style_key(e)}")
                ic = _d2_icon(e.icon) if e.icon else None
                if ic:
                    out.append(f'{ind}  icon: "{_q(ic)}"')
                if e.url:
                    out.append(f'{ind}  link: "{_q(e.url)}"')
                out.append(f"{ind}}}")
    walk(None, "", "")
    out.append("")
    for r in m.relations:
        label = "\\n".join(_q(x) for x in rel_text(r).split("\n"))
        style = {"sync": "", "async": "style.stroke-dash: 5", "data": "style.stroke-dash: 2",
                 "dependency": "style.stroke-dash: 5"}[r.interaction]
        if r.category:
            col = edge_color(m, r)
            style = "; ".join(x for x in (style, f'style.stroke: "{col}"', f'style.font-color: "{col}"') if x)
        line = f'{path[r.source]} -> {path[r.target]}: "{label}"'
        out.append(line + (f" {{{style}}}" if style else ""))
    return "\n".join(out) + "\n"


# ---- PlantUML (C4-PlantUML) -----------------------------------------------------------

def emit_plantuml(m: Model, boxes=None) -> str:
    _c4_check(m)
    inc = {"landscape": "C4_Context", "context": "C4_Context", "container": "C4_Container",
           "component": "C4_Component", "deployment": "C4_Deployment", "dynamic": "C4_Dynamic",
           "network": "C4_Deployment"}.get(m.level, "C4_Container")
    out = ["@startuml", f"!include <C4/{inc}>", "",
           f"title {_stmt(m.title)}", "LAYOUT_LEFT_RIGHT()" if m.direction in ("LR", "RL") else "LAYOUT_TOP_DOWN()"]
    inter = {r.interaction for r in m.relations}
    if "async" in inter:
        out.append('AddRelTag("async", $lineStyle = DashedLine(), $legendText = "asynchronous message")')
    if "data" in inter:
        out.append('AddRelTag("data", $lineStyle = DottedLine(), $legendText = "data flow")')
    if "dependency" in inter:
        out.append('AddRelTag("dependency", $lineStyle = DashedLine(), $legendText = "dependency")')
    out.append("")
    out += _c4_body(m, "plantuml")
    if m.legend:
        out += ["", "SHOW_LEGEND()"]
    out.append("@enduml")
    return "\n".join(out) + "\n"


# ---- Structurizr DSL -------------------------------------------------------------------

def emit_structurizr(m: Model, boxes=None) -> str:
    _c4_check(m)
    idx = m.by_id()
    bad = [e.id for e in m.elements if e.kind in NETWORK_KINDS or e.kind in ("node", "region", "network", "cluster")]
    if bad:
        raise ModelError(f"Structurizr expresses C4 abstractions only — not {', '.join(bad[:5])} "
                         f"(use likec4, drawio or d2 for infrastructure/network views)")
    for e in m.elements:
        if e.kind in ("container", "database", "queue", "storage", "service") and m.level != "context":
            p = idx.get(e.parent) if e.parent else None
            if not (p and p.kind == "system") and not e.external:
                raise ModelError(f"Structurizr: container-level element {e.id} must be inside a 'system' element")
    for r in m.relations:
        if _nested(m, r.source, r.target):
            raise ModelError(f"Structurizr: relationship {r.source} -> {r.target} links a parent and its child "
                             f"(or an element to itself)")
        for end in (r.source, r.target):
            if idx[end].kind in ("group", "zone"):
                raise ModelError(f"Structurizr: relationship {r.source} -> {r.target} targets group {end!r}, "
                                 f"which has no identifier in the DSL")
    out = [f'workspace "{_q(m.title)}" "{_q(m.question)}" {{', "", "    !identifiers hierarchical", "",
           "    model {"]
    path = {}

    def tags(e):
        t = []
        if e.kind in ("database", "storage"):
            t.append("Database")
        if e.kind == "queue":
            t.append("Queue")
        if e.external:
            t.append("External")
        st = (icon_info(e.icon) or {}).get("structurizr") if e.icon else None
        if st:
            t.append(st)
        t += e.tags
        return t

    def walk(container, ind, prefix):
        for e in m.elements:
            if e.parent != container:
                continue
            path[e.id] = prefix + tid(e.id, "structurizr")
            if e.kind == "person":
                kw = f'person "{_q(e.name)}" "{_q(e.description)}"'
            elif e.kind == "system" or (container is None and e.kind in ("container", "database", "queue",
                                                                           "storage", "service")):
                kw = f'softwareSystem "{_q(e.name)}" "{_q(e.description)}"'
            elif e.kind == "component":
                kw = f'component "{_q(e.name)}" "{_q(e.description)}" "{_q(e.technology)}"'
            elif e.kind in GROUP_KINDS:
                out.append(f'{ind}group "{_q(e.name)}" {{')
                walk(e.id, ind + "    ", prefix)
                out.append(f"{ind}}}")
                continue
            else:
                kw = f'container "{_q(e.name)}" "{_q(e.description)}" "{_q(e.technology)}"'
            t = tags(e)
            kids = [c for c in m.elements if c.parent == e.id]
            if t or kids:
                out.append(f"{ind}{tid(e.id, 'structurizr')} = {kw} {{")
                if t:
                    out.append(f'{ind}    tags {" ".join(chr(34) + x + chr(34) for x in t)}')
                walk(e.id, ind + "    ", path[e.id] + ".")
                out.append(f"{ind}}}")
            else:
                out.append(f"{ind}{tid(e.id, 'structurizr')} = {kw}")

    walk(None, "        ", "")
    out.append("")
    for r in m.relations:
        t = f' "{r.interaction.capitalize()}"' if r.interaction != "sync" else ""
        out.append(f'        {path[r.source]} -> {path[r.target]} "{_q(r.label)}" "{_q(rel_tech(r))}"{t}')
    out += ["    }", "", "    views {"]
    systems = [e for e in m.elements if e.kind == "system" and not e.external and m.children(e.id)]
    ad = "lr" if m.direction in ("LR", "RL") else "tb"
    if m.level in ("context", "landscape") or not systems:
        out += ["        systemLandscape \"landscape\" {", "            include *", f"            autolayout {ad}",
                "        }"]
    for s in systems:
        out += [f'        systemContext {tid(s.id, "structurizr")} "{s.id}_context" {{', "            include *",
                f"            autolayout {ad}", "        }"]
        if m.level in ("container", "component", "deployment", "dynamic"):
            out += [f'        container {tid(s.id, "structurizr")} "{s.id}_containers" {{', "            include *",
                    f"            autolayout {ad}", "        }"]
    providers = {(icon_info(e.icon) or {}).get("provider") for e in m.elements if e.icon}
    theme_for = {"aws": "amazon-web-services-2023.01.31", "azure": "microsoft-azure-2023.01.24",
                 "gcp": "google-cloud-platform-v1.5", "kubernetes": "kubernetes-v0.3"}
    urls = [f"https://static.structurizr.com/themes/{theme_for[p_]}/theme.json" for p_ in sorted(providers - {None})
            if p_ in theme_for]
    if urls:
        out.append("        themes " + " ".join(urls))
    out += ["        styles {",
            '            element "Person" {', "                shape person", "            }",
            '            element "Database" {', "                shape cylinder", "            }",
            '            element "Queue" {', "                shape pipe", "            }",
            '            element "External" {', '                background "#6B6B6B"', '                color "#FFFFFF"',
            "            }",
            '            relationship "Async" {', "                dashed true", "            }",
            "        }", "    }", "}"]
    return "\n".join(out) + "\n"


# ---- LikeC4 ----------------------------------------------------------------------------

def _lq(s: str) -> str:
    """LikeC4 single-quoted string: no raw quote, no newline."""
    return s.replace("'", "’").replace("\n", " ").replace("\\", "/")


def _nested(m: Model, a: str, b: str) -> bool:
    """True when one element contains the other (or they are the same element)."""
    return a == b or a in m.ancestors(b) or b in m.ancestors(a)


def emit_likec4(m: Model, boxes=None) -> str:
    _c4_check(m)
    kinds_used = sorted({e.kind for e in m.elements})
    kname = {k: tid(k, "likec4") for k in kinds_used}
    shape = {"person": "person", "database": "storage", "storage": "storage", "queue": "queue"}
    out = ["specification {"]
    for k in kinds_used:
        if k in shape:
            out += [f"  element {kname[k]} {{", f"    style {{ shape {shape[k]} }}", "  }"]
        else:
            out.append(f"  element {kname[k]}")
    out += ["  tag external", "  relationship async {", "    line dashed", "  }",
            "  relationship data {", "    line dotted", "  }", "}", "", "model {"]
    path = {}

    def walk(container, ind, prefix):
        for e in m.elements:
            if e.parent != container:
                continue
            path[e.id] = prefix + tid(e.id, "likec4")
            out.append(f"{ind}{tid(e.id, 'likec4')} = {kname[e.kind]} '{_lq(e.name)}' {{")
            if e.external:
                out.append(f"{ind}  #external")
            lk = (icon_info(e.icon) or {}).get("likec4") if e.icon else None
            if lk:
                out.append(f"{ind}  icon {lk}")
            if e.technology:
                out.append(f"{ind}  technology '{_lq(e.technology)}'")
            if e.description:
                out.append(f"{ind}  description '{_lq(e.description)}'")
            walk(e.id, ind + "  ", path[e.id] + ".")
            out.append(f"{ind}}}")
    walk(None, "  ", "")
    out.append("")
    for r in m.relations:
        if _nested(m, r.source, r.target):  # LikeC4 rejects self and parent↔child relationships
            out.append(f"  // not expressible in LikeC4 (self or parent-child): {r.source} -> {r.target} "
                       f"'{_lq(r.label)}'")
            continue
        kind = f" -[{r.interaction}]->" if r.interaction in ("async", "data") else " ->"
        tech = rel_tech(r)
        body = f" {{ technology '{_lq(tech)}' }}" if tech else ""
        out.append(f"  {path[r.source]}{kind} {path[r.target]} '{_lq(r.label)}'{body}")
    out += ["}", "", "views {", "  view index {", f"    title '{_lq(m.title)}'", "    include *"]
    for e in m.elements:
        if m.is_container(e.id):
            out.append(f"    include {path[e.id]}.*")
    out += [f"    autoLayout {'LeftRight' if m.direction in ('LR', 'RL') else 'TopBottom'}", "  }", "}"]
    return "\n".join(out) + "\n"


# ---- Graphviz DOT ----------------------------------------------------------------------

def _dot_anchor(m: Model, cid: str) -> str:
    """First leaf inside a container (DOT edges need a node; ltail/lhead clip them to the cluster)."""
    for e in m.elements:
        if e.parent == cid:
            return e.id if not m.is_container(e.id) else _dot_anchor(m, e.id)
    return cid


def emit_dot(m: Model, boxes=None) -> str:
    out = [f'digraph "{_q(m.title)}" {{', f'  label="{_q(m.title)}"; labelloc=t; fontsize=18; fontname="Helvetica";',
           f"  rankdir={m.direction}; compound=true; splines=true; nodesep=0.6; ranksep=1.0;",
           '  node [fontname="Helvetica", fontsize=11, style="filled,rounded", shape=box, margin="0.2,0.1"];',
           '  edge [fontname="Helvetica", fontsize=10, color="#374151", fontcolor="#1F2937"];']

    def hl(e):
        rows = [f"<B>{html.escape(e.name)}</B>", html.escape(kind_label(e))] + \
               [f'<FONT POINT-SIZE="9">{html.escape(x)}</FONT>' for x in wrap(e.description)]
        return "<" + "<BR/>".join(rows) + ">"

    def walk(container, ind):
        for e in m.elements:
            if e.parent != container:
                continue
            if m.is_container(e.id):
                p = PALETTE[group_key(e)]
                out.append(f'{ind}subgraph "cluster_{e.id}" {{')
                out.append(f'{ind}  label="{_q(e.name)} {_q(kind_label(e))}"; style="dashed,rounded"; '
                           f'color="{p["stroke"]}"; fontcolor="{p["font"]}";')
                walk(e.id, ind + "  ")
                out.append(f"{ind}}}")
            else:
                p = PALETTE[style_key(e)]
                shape = {"cylinder": "cylinder", "person": "box", "queue": "box", "rounded": "ellipse",
                         "circle": "circle", "diamond": "diamond"}.get(
                    KINDS[e.kind][1], "box")
                out.append(f'{ind}"{e.id}" [label={hl(e)}, shape={shape}, fillcolor="{p["fill"]}", '
                           f'color="{p["stroke"]}", fontcolor="{p["font"]}"];')
    walk(None, "  ")
    for r in m.relations:
        style = {"sync": "solid", "async": "dashed", "data": "dotted", "dependency": "dashed"}[r.interaction]
        col = edge_color(m, r)
        attrs = f'label="{_q(rel_text(r, " "))}", style={style}' + (f', color="{col}", fontcolor="{col}"' if r.category else "")
        src, dst = r.source, r.target
        extra = ""
        if m.is_container(src):  # DOT cannot attach an edge to a cluster: use a member + ltail
            src, extra = _dot_anchor(m, src), extra + f', ltail="cluster_{r.source}"'
        if m.is_container(dst):
            dst, extra = _dot_anchor(m, dst), extra + f', lhead="cluster_{r.target}"'
        out.append(f'  "{src}" -> "{dst}" [{attrs}{extra}];')
    out.append("}")
    return "\n".join(out) + "\n"


# ---- Accessible long description -------------------------------------------------------

def emit_describe(m: Model, boxes=None) -> str:
    idx = m.by_id()
    out = [f"# {m.title}", ""]
    if m.question:
        out += [f"**Question answered:** {m.question}", ""]
    meta = [f"{k}: {getattr(m, k)}" for k in ("level", "audience", "status", "owner", "version", "updated")
            if getattr(m, k)]
    if meta:
        out += ["_" + " · ".join(meta) + "_", ""]
    out += ["**Short alt text:** " + f"{m.title}. {describe_one_line(m)}", "", "## Elements", ""]

    def walk(container, depth):
        for e in m.elements:
            if e.parent != container:
                continue
            desc = f" — {e.description}" if e.description else ""
            ic = f" (icon: {(icon_info(e.icon) or {}).get('label', e.icon)})" if e.icon else ""
            ipx = f" `{e.ip}`" if e.ip else ""
            out.append(f"{'  ' * depth}- **{e.name}** {kind_label(e)}{ipx}{desc}{ic}")
            walk(e.id, depth + 1)
    walk(None, 0)
    out += ["", "## Relationships", ""]
    rels = sorted(m.relations, key=lambda r: (r.step is None, r.step or 0))
    for r in rels:
        step = f"{r.step}. " if r.step is not None else ""
        t = rel_tech(r)
        tech = f" [{t}]" if t else ""
        extra = [x for x in (r.interaction if r.interaction != "sync" else "",
                             f"{r.category} flow" if r.category else "") if x]
        kind = f" ({', '.join(extra)})" if extra else ""
        out.append(f"- {step}{idx[r.source].name} → {idx[r.target].name}: {r.label}{tech}{kind}")
    if m.notes:
        out += ["", "## Notes", "", m.notes]
    return "\n".join(out) + "\n"


# ---- Sequence views (from the ordered relations of a dynamic model) ------------------

def _seq_relations(m: Model) -> list:
    if not m.relations:
        raise ModelError("a sequence view needs relations (ordered by 'step')")
    rels = [r for r in m.relations if r.step is not None] or list(m.relations)
    return sorted(rels, key=lambda r: (r.step is None, r.step or 0))


def emit_mermaid_seq(m: Model, boxes=None) -> str:
    """sequenceDiagram: participants in first-appearance order, typed by kind, async as open arrows."""
    idx = m.by_id()
    rels = _seq_relations(m)
    order = []
    for r in rels:
        for x in (r.source, r.target):
            if x not in order:
                order.append(x)
    ptype = {"person": "actor", "database": 'participant {0}@{{ "type" : "database" }}',
             "storage": 'participant {0}@{{ "type" : "database" }}', "queue": 'participant {0}@{{ "type" : "queue" }}'}
    out = ["---", "config:", "  look: classic", "  theme: default", "---", "sequenceDiagram",
           f"    title {_stmt(m.title)}", f"    accTitle: {_mtext(_stmt(m.title))}",
           f"    accDescr: {_mtext(_stmt(m.question or describe_one_line(m)))}", "    autonumber"]
    for pid in order:
        e = idx[pid]
        alias = _mid(tid(pid, "mermaid-seq"))
        name = _mtext(_stmt(f"{e.name} {kind_label(e)}"))
        if e.kind == "person":
            out.append(f"    actor {alias} as {name}")
        elif e.kind in ptype:
            out.append("    " + ptype[e.kind].format(alias) + f" as {name}")
        else:
            out.append(f"    participant {alias} as {name}")
    for r in rels:
        arrow = {"sync": "->>", "async": "-)", "data": "->>", "dependency": "-->>"}[r.interaction]
        txt = _mtext(r.label + (f" [{rel_tech(r)}]" if rel_tech(r) else "")).replace(";", ",")
        txt = txt.replace("\r", "").replace("\n", "<br/>")
        out.append(f"    {_mid(tid(r.source, 'mermaid-seq'))}{arrow}{_mid(tid(r.target, 'mermaid-seq'))}: {txt}")
    return "\n".join(out) + "\n"


def emit_plantuml_seq(m: Model, boxes=None) -> str:
    idx = m.by_id()
    rels = _seq_relations(m)
    order = []
    for r in rels:
        for x in (r.source, r.target):
            if x not in order:
                order.append(x)
    kw = {"person": "actor", "database": "database", "storage": "database", "queue": "queue",
          "client": "boundary", "internet": "cloud"}
    out = ["@startuml", f"title {_stmt(m.title)}", "autonumber", "skinparam responseMessageBelowArrow true"]
    for pid in order:
        e = idx[pid]
        # aliases are prefixed: PlantUML sequence keywords (participant, group, note, box…) are valid ids elsewhere
        out.append(f'{kw.get(e.kind, "participant")} "{_pq(e.name)}\\n{_pq(kind_label(e))}" as p_{pid}')
    for r in rels:
        arrow = {"sync": "->", "async": "->>", "data": "->", "dependency": "-->"}[r.interaction]
        t = rel_tech(r)
        msg = _pq(r.label + (f" [{t}]" if t else ""))
        out.append(f"p_{r.source} {arrow} p_{r.target} : {msg}")
    out.append("@enduml")
    return "\n".join(out) + "\n"


# ---- Network: flow matrix & nwdiag ---------------------------------------------------

def _zone_of(m: Model, eid: str) -> str:
    """Nearest enclosing network/zone/region (the thing a firewall rule talks about)."""
    idx = m.by_id()
    cur = idx[eid].parent if not m.is_container(eid) or idx[eid].kind not in GROUP_KINDS else eid
    while cur:
        e = idx[cur]
        if e.kind in ("network", "zone", "region"):
            return e.name + (f" ({e.cidr})" if e.cidr else "")
        cur = e.parent
    return "—"


def _addr(m: Model, eid: str) -> str:
    e = m.by_id()[eid]
    return e.ip or e.cidr or ""


FLOW_COLUMNS = ["#", "Source", "Source address", "Source zone", "Destination", "Destination address",
                "Destination zone", "Protocol", "Port", "Encryption", "Interaction", "Purpose"]


def flow_rows(m: Model) -> list:
    idx = m.by_id()
    rows = []
    for i, r in enumerate(m.relations, 1):
        enc = {True: "yes", False: "NO (plaintext)", None: "not stated"}[r.encrypted]
        if r.encrypted is None and ENCRYPTED_PROTOCOLS.search(r.technology):
            enc = "yes (by protocol)"
        rows.append([str(r.step if r.step is not None else i), idx[r.source].name, _addr(m, r.source),
                     _zone_of(m, r.source), idx[r.target].name, _addr(m, r.target), _zone_of(m, r.target),
                     r.technology or "", r.port or "", enc, r.interaction, r.label])
    return rows


def emit_flows(m: Model, boxes=None) -> str:
    """Flow matrix: one row per relationship, source = initiator. The firewall/NSG/SG rule set is derived
    from this table — if a flow is not here it should not be open, and vice versa."""
    rows = flow_rows(m)
    out = [f"# Flow matrix — {m.title}", "",
           "Direction is the **initiator** of the connection (who opens it), not the direction data travels.", ""]
    out.append("| " + " | ".join(FLOW_COLUMNS) + " |")
    out.append("|" + "|".join("---" for _ in FLOW_COLUMNS) + "|")
    for row in rows:
        out.append("| " + " | ".join(c.replace("|", "\\|") for c in row) + " |")
    gaps = [r for r in rows if r[8] == "" and r[3] != r[6]]
    plain = [r for r in rows if r[9].startswith("NO") and r[3] != r[6]]
    if gaps or plain:
        out += ["", "## Gaps", ""]
        out += [f"- Flow {r[0]} ({r[1]} → {r[4]}) crosses zones without a port." for r in gaps]
        out += [f"- Flow {r[0]} ({r[1]} → {r[4]}) crosses zones in plaintext." for r in plain]
    return "\n".join(out) + "\n"


def emit_flows_csv(m: Model, boxes=None) -> str:
    import csv
    import io
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(FLOW_COLUMNS)
    w.writerows(flow_rows(m))
    return buf.getvalue()


def emit_nwdiag(m: Model, boxes=None) -> str:
    """PlantUML nwdiag (L3 view): one 'network' per network element with a CIDR, member nodes with IPs."""
    nets = [e for e in m.elements if e.kind == "network"]
    if not nets:
        raise ModelError("nwdiag needs at least one element of kind 'network' (with a cidr)")
    idx = m.by_id()

    def members(nid):
        out = []
        for e in m.elements:
            if m.is_container(e.id):
                continue
            cur = e.parent
            while cur and cur != nid:
                if idx[cur].kind == "network":
                    cur = None
                    break
                cur = idx[cur].parent
            if cur == nid:
                out.append(e)
        return out

    out = ["@startnwdiag", f"title {_stmt(m.title)}", "nwdiag {"]  # PlantUML ≥1.2026 rejects nwdiag inside @startuml
    ext = [e for e in m.elements if not m.is_container(e.id) and e.kind in ("internet",)]
    for e in ext:
        out.append(f'  {e.id} [shape = cloud, description = "{_pq(e.name)}"];')
    for n in nets:
        out.append(f'  network {n.id} {{')
        if n.cidr:
            out.append(f'    address = "{_pq(n.cidr)}"')
        out.append(f'    description = "{_pq(n.name)}"')
        for e in members(n.id):
            attrs = [f'description = "{_pq(e.name)}"']
            if e.ip:
                attrs.insert(0, f'address = "{_pq(e.ip)}"')
            out.append(f"    {e.id} [{', '.join(attrs)}];")
        out.append("  }")
    for g in m.elements:
        if g.kind in ("cluster", "group") and m.is_container(g.id):
            kids = [e.id for e in m.elements if e.parent == g.id and not m.is_container(e.id)]
            if kids:
                out.append(f'  group {g.id} {{')
                out.append(f'    description = "{_pq(g.name)}"')
                out += [f"    {k};" for k in kids]  # nwdiag: one member per line
                out.append("  }")
    out += ["}", "@endnwdiag"]
    return "\n".join(out) + "\n"


# ---- ArchiMate 3.1 Open Exchange Format ---------------------------------------------------
# One element type per model kind; relationship types chosen only where ArchiMate allows them,
# directed Association otherwise (always valid). Verified against the Open Group 3.1 XSDs.

AM_NS = "http://www.opengroup.org/xsd/archimate/3.0/"
AM_XSI = "http://www.w3.org/2001/XMLSchema-instance"
ARCHIMATE_TYPES = {
    "person": "BusinessActor", "actor": "BusinessActor",
    "system": "ApplicationComponent", "container": "ApplicationComponent",
    "component": "ApplicationComponent", "service": "ApplicationComponent",
    "process": "ApplicationProcess",
    "database": "DataObject", "storage": "DataObject", "queue": "SystemSoftware",
    "node": "Node", "vm": "Node", "cluster": "Node", "server": "Device", "client": "Device",
    "router": "Device", "switch": "Device", "firewall": "Device",
    "loadbalancer": "Node", "gateway": "Node", "vpn": "Node", "dns": "Node", "cdn": "Node", "waf": "Node",
    "network": "CommunicationNetwork", "internet": "CommunicationNetwork",
    "region": "Location", "zone": "Grouping", "group": "Grouping",
    # process kinds (BPMN-style flows)
    "task": "BusinessProcess", "start": "BusinessEvent", "end": "BusinessEvent", "event": "BusinessEvent",
    "decision": "OrJunction", "fork": "AndJunction", "lane": "BusinessRole", "pool": "BusinessActor",
}
_AM_APP = {"ApplicationComponent"}
_AM_TECH = {"Node", "Device", "SystemSoftware"}
_AM_PASSIVE = {"DataObject"}
_AM_BEHAVIOUR = {"BusinessProcess", "ApplicationProcess", "BusinessEvent", "OrJunction", "AndJunction"}


_AM_LETTERS = {"a": "Access", "c": "Composition", "f": "Flow", "g": "Aggregation", "i": "Assignment",
               "n": "Influence", "o": "Association", "r": "Realization", "s": "Specialization", "t": "Triggering",
               "v": "Serving"}
_AM_TABLE: dict = {}


def archimate_allowed(src_type: str, dst_type: str) -> set:
    """Relationship types ArchiMate allows from src_type to dst_type — Archi's own validity table."""
    if not _AM_TABLE:
        raw = json.loads((Path(__file__).resolve().parent.parent / "assets" / "archimate-relationships.json")
                         .read_text(encoding="utf-8"))
        _AM_TABLE.update(raw["table"])
    j = lambda t: "Junction" if t in ("OrJunction", "AndJunction") else t  # noqa: E731 — Archi: one Junction concept
    return {_AM_LETTERS[c] for c in _AM_TABLE.get(j(src_type), {}).get(j(dst_type), "")}


def _am_pick(src_type, dst_type, preferred):
    ok = archimate_allowed(src_type, dst_type)
    return next((k for k in preferred if k in ok), "Association")


def archimate_relationship(src_type: str, dst_type: str, interaction: str) -> tuple:
    """(relationship type, swap source/target, extra attributes) for one model relation.

    Arrow direction is kept (initiator → listener) wherever ArchiMate allows it: Flow between
    active structure of one layer, Triggering/Flow between behaviour, Access towards passive data.
    Anything else becomes a directed Association named with the label — always valid, never wrong.
    """
    if dst_type in _AM_PASSIVE and "Access" in archimate_allowed(src_type, dst_type):
        return "Access", False, {"accessType": "Write" if interaction == "data" else "Access"}
    if src_type in _AM_PASSIVE and "Access" in archimate_allowed(dst_type, src_type):
        return "Access", True, {"accessType": "Read"}          # "DB → app" = the app reads it
    if interaction != "dependency":
        same_layer = (src_type in _AM_APP and dst_type in _AM_APP) or (src_type in _AM_TECH and dst_type in _AM_TECH)
        if same_layer:
            k = _am_pick(src_type, dst_type, ["Flow"])
        elif src_type in _AM_BEHAVIOUR and dst_type in _AM_BEHAVIOUR:
            k = _am_pick(src_type, dst_type, ["Flow", "Triggering"] if interaction == "data" else ["Triggering", "Flow"])
        else:
            k = "Association"
        if k != "Association":
            return k, False, {}
    return "Association", False, {"isDirected": "true"}


def archimate_containment(parent_type: str, child_type: str) -> str:
    """Nesting as a structural relationship: Composition, else Aggregation, else Association (all checked)."""
    pref = ["Composition", "Aggregation"] if parent_type == child_type else ["Aggregation", "Composition"]
    return _am_pick(parent_type, child_type, pref)


def emit_archimate(m: Model, boxes=None) -> str:
    boxes = boxes or layout(m)
    idx = m.by_id()
    ET.register_namespace("", AM_NS)
    ET.register_namespace("xsi", AM_XSI)
    q = lambda t: f"{{{AM_NS}}}{t}"  # noqa: E731
    xt = f"{{{AM_XSI}}}type"
    root = ET.Element(q("model"), {"identifier": "id-model-" + _slug(m.title)[:40] or "id-model",
                                   f"{{{AM_XSI}}}schemaLocation": f"{AM_NS} http://www.opengroup.org/xsd/archimate/3.1/archimate3_Diagram.xsd"})

    def lang(parent, tag, text):
        el = ET.SubElement(parent, q(tag), {"{http://www.w3.org/XML/1998/namespace}lang": "en"})
        el.text = text
        return el

    lang(root, "name", m.title)
    if m.question:
        lang(root, "documentation", m.question)
    pdefs = ["technology", "kind", "cidr", "ip", "port", "encrypted", "category", "step", "owner", "version",
             "updated", "status", "archdiagram"]
    pid = {k: f"propid-{k}" for k in pdefs}

    def props(parent, values: dict):
        vals = [(k, v) for k, v in values.items() if v not in (None, "")]
        if not vals:
            return
        ps = ET.SubElement(parent, q("properties"))
        for k, v in vals:
            p = ET.SubElement(ps, q("property"), propertyDefinitionRef=pid[k])
            lang(p, "value", str(v).lower() if isinstance(v, bool) else str(v))

    props(root, {"owner": m.owner, "version": m.version, "updated": m.updated, "status": m.status,
                 "archdiagram": json.dumps(header_dict(m), ensure_ascii=False, separators=(",", ":"))})
    eid = {e.id: f"id-{e.id}" for e in m.elements}
    types = {e.id: ARCHIMATE_TYPES.get(e.kind, "Grouping") for e in m.elements}
    edicts, rdicts = element_dicts(m), relation_dicts(m)
    els = ET.SubElement(root, q("elements"))
    for e in m.elements:
        el = ET.SubElement(els, q("element"), {"identifier": eid[e.id], xt: types[e.id]})
        if types[e.id] not in ("OrJunction", "AndJunction"):
            lang(el, "name", e.name)
        if e.description:
            lang(el, "documentation", e.description)
        props(el, {"kind": e.kind, "technology": e.technology, "cidr": e.cidr, "ip": e.ip,
                   "archdiagram": json.dumps(edicts[e.id], ensure_ascii=False, separators=(",", ":"))})
    rels = ET.SubElement(root, q("relationships"))
    rel_ends = {}
    for e in m.elements:  # containment as structural relationships, so tools see it without the view
        if e.parent:
            rid = f"id-nest-{e.id}"
            ET.SubElement(rels, q("relationship"), {"identifier": rid, "source": eid[e.parent], "target": eid[e.id],
                                                   xt: archimate_containment(types[e.parent], types[e.id])})
    for r in m.relations:
        typ, swap, extra = archimate_relationship(types[r.source], types[r.target], r.interaction)
        s, t = (r.target, r.source) if swap else (r.source, r.target)
        rid = f"id-{r.id}"
        rel_ends[r.id] = (rid, s, t)
        el = ET.SubElement(rels, q("relationship"), {"identifier": rid, "source": eid[s], "target": eid[t], xt: typ,
                                                    **extra})
        lang(el, "name", r.label if r.step is None else f"{r.step}. {r.label}")
        props(el, {"technology": rel_tech(r), "port": r.port, "encrypted": r.encrypted, "category": r.category,
                   "step": r.step,
                   "archdiagram": json.dumps(rdicts[r.id], ensure_ascii=False, separators=(",", ":"))})
    # organizations: one folder per ArchiMate layer, as Archi and BiZZdesign expect
    folders = {}
    for e in m.elements:
        t = types[e.id]
        layer = ("Business" if t.startswith("Business") or t in ("OrJunction", "AndJunction") else
                 "Application" if t.startswith("Application") or t in _AM_PASSIVE else
                 "Technology & Physical" if t in _AM_TECH | {"CommunicationNetwork"} else "Other")
        folders.setdefault(layer, []).append(eid[e.id])
    orgs = ET.SubElement(root, q("organizations"))
    for layer in ("Business", "Application", "Technology & Physical", "Other"):
        if layer in folders:
            it = ET.SubElement(orgs, q("item"))
            lang(it, "label", layer)
            for ref in folders[layer]:
                ET.SubElement(it, q("item"), identifierRef=ref)
    if m.relations or any(e.parent for e in m.elements):
        it = ET.SubElement(orgs, q("item"))
        lang(it, "label", "Relations")
        for r in m.relations:
            ET.SubElement(it, q("item"), identifierRef=rel_ends[r.id][0])
        for e in m.elements:
            if e.parent:
                ET.SubElement(it, q("item"), identifierRef=f"id-nest-{e.id}")
    pd = ET.SubElement(root, q("propertyDefinitions"))
    for k in pdefs:
        d = ET.SubElement(pd, q("propertyDefinition"), {"identifier": pid[k], "type": "string"})
        lang(d, "name", k)
    # one view, laid out by the generator (absolute coordinates, as the format requires)
    ox = min([b.x for b in boxes.values()] + [0])
    oy = min([b.y for b in boxes.values()] + [0])
    iv = lambda v, o: str(max(0, int(round(v - o + 20))))  # noqa: E731
    views = ET.SubElement(root, q("views"))
    diagrams = ET.SubElement(views, q("diagrams"))
    view = ET.SubElement(diagrams, q("view"), {"identifier": "id-view-1", xt: "Diagram"})
    lang(view, "name", m.title)
    if m.question:
        lang(view, "documentation", m.question)
    nid = {e.id: f"id-node-{e.id}" for e in m.elements}

    def node(parent, e):
        b = boxes[e.id]
        n = ET.SubElement(parent, q("node"), {"identifier": nid[e.id], "elementRef": eid[e.id], xt: "Element",
                                             "x": iv(b.x, ox), "y": iv(b.y, oy),
                                             "w": str(max(1, int(round(b.w)))), "h": str(max(1, int(round(b.h))))})
        for c in m.elements:
            if c.parent == e.id:
                node(n, c)

    for e in m.elements:
        if not e.parent:
            node(view, e)
    for r in m.relations:
        rid, s, t = rel_ends[r.id]
        c = ET.SubElement(view, q("connection"), {"identifier": f"id-conn-{r.id}", "relationshipRef": rid,
                                                 xt: "Relationship", "source": nid[s], "target": nid[t]})
        pts = route(m, boxes, r)
        if s != r.source:
            pts = list(reversed(pts))
        for x, y in pts[1:-1]:
            ET.SubElement(c, q("bendpoint"), x=iv(x, ox), y=iv(y, oy))
    ET.indent(root)
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(root, encoding="unicode") + "\n"


# ---- BPMN 2.0 XML (with DI) ---------------------------------------------------------------
# Pools → participants (+ one process each), lanes → laneSet, task/start/end/event/decision/fork →
# flow nodes, relations inside a process → sequence flows, across participants → message flows,
# to/from a database or storage → data associations. A top-level person/system/actor/container/service
# becomes a black-box participant. Verified with bpmn-moddle and a bpmn-js render.

BPMN_NS = {"bpmn": "http://www.omg.org/spec/BPMN/20100524/MODEL",
           "bpmndi": "http://www.omg.org/spec/BPMN/20100524/DI",
           "dc": "http://www.omg.org/spec/DD/20100524/DC", "di": "http://www.omg.org/spec/DD/20100524/DI"}
BPMN_NODE = {"task": "task", "start": "startEvent", "end": "endEvent", "event": "intermediateThrowEvent",
             "decision": "exclusiveGateway", "fork": "parallelGateway"}
BPMN_BLACKBOX = {"person", "system", "actor", "container", "service"}
BPMN_DATA = {"database", "storage"}


def bpmn_size(e: Element) -> tuple:
    if e.kind in ("start", "end", "event"):
        return 36, 36
    if e.kind in ("decision", "fork"):
        return 50, 50
    if e.kind in BPMN_DATA:
        return 50, 50
    if e.kind in BPMN_BLACKBOX:
        return max(300, 9 * len(e.name) + 80), 70
    return max(120, min(200, 8 * len(e.name) + 24)), 80


def _bpmn_participant_of(m: Model, eid: str):
    """The pool (or None = implicit main participant) a flow node or lane belongs to."""
    idx = m.by_id()
    cur = idx[eid].parent
    while cur:
        if idx[cur].kind == "pool":
            return cur
        cur = idx[cur].parent
    return None


def bpmn_problems(m: Model) -> list:
    """Why a model cannot be written as BPMN (empty list = it can)."""
    idx, out = m.by_id(), []
    nodes = [e for e in m.elements if e.kind in BPMN_NODE]
    if not nodes:
        return ["BPMN needs at least one task, event or gateway (kinds task/start/end/event/decision/fork)"]
    for e in m.elements:
        if e.kind in BPMN_NODE or e.kind in BPMN_DATA or e.kind in ("lane", "pool"):
            if e.kind == "pool" and e.parent:
                out.append(f"pool '{e.id}' must be top-level")
            if e.kind == "lane" and e.parent and idx[e.parent].kind != "pool":
                out.append(f"lane '{e.id}' must sit in a pool (or at top level)")
            if e.kind in BPMN_NODE and e.parent and idx[e.parent].kind not in ("lane", "pool"):
                out.append(f"'{e.id}' sits in a {idx[e.parent].kind}; BPMN nodes live in a lane or pool")
            continue
        if e.kind in BPMN_BLACKBOX and not e.parent and not m.is_container(e.id):
            continue
        out.append(f"'{e.id}' ({e.kind}) has no BPMN equivalent here; use a task, an event, a gateway, "
                   f"a data store, or a top-level person/system as a black-box pool")
    for r in m.relations:
        for x in (r.source, r.target):
            if idx[x].kind == "lane":
                out.append(f"relation {r.source} → {r.target}: a lane cannot send or receive flows")
        if idx[r.source].kind in BPMN_DATA and idx[r.target].kind in BPMN_DATA:
            out.append(f"relation {r.source} → {r.target}: data store to data store is not BPMN")
    return out


def emit_bpmn(m: Model, boxes=None) -> str:
    probs = bpmn_problems(m)
    if probs:
        raise ModelError("BPMN: " + "; ".join(probs[:4]))
    boxes = layout(m, size_fn=bpmn_size)  # own sizes: BPMN draws events/gateways small, labels outside
    idx = m.by_id()
    for p_ in [e for e in m.elements if e.kind == "pool"]:  # BPMN lanes fill their pool: no inset, no title band
        lanes_ = [boxes[e.id] for e in m.elements if e.parent == p_.id and e.kind == "lane"]
        if lanes_:
            x0, y0 = min(b.x for b in lanes_), min(b.y for b in lanes_)
            x1, y1 = max(b.x + b.w for b in lanes_), max(b.y + b.h for b in lanes_)
            boxes[p_.id] = Box(x0 - 30, y0, x1 - x0 + 30, y1 - y0)
    for k, v in BPMN_NS.items():
        ET.register_namespace(k, v)
    B = lambda t: f"{{{BPMN_NS['bpmn']}}}{t}"  # noqa: E731
    D = lambda t: f"{{{BPMN_NS['bpmndi']}}}{t}"  # noqa: E731
    pools = [e for e in m.elements if e.kind == "pool"]
    blackboxes = [e for e in m.elements if e.kind in BPMN_BLACKBOX]
    has_main = any(_bpmn_participant_of(m, e.id) is None for e in m.elements if e.kind in BPMN_NODE)
    top_lanes = [e for e in m.elements if e.kind == "lane" and not e.parent]
    collab = bool(pools or blackboxes or top_lanes)
    defs = ET.Element(B("definitions"), {"id": "arch-defs", "targetNamespace": "http://bpmn.io/schema/bpmn",
                                         "exporter": "archdiagram", "exporterVersion": __version__})
    doc = ET.SubElement(defs, B("documentation"))
    doc.text = "archdiagram:" + json.dumps(header_dict(m), ensure_ascii=False, separators=(",", ":"))
    part = {p.id: p.id for p in pools}           # participant id = pool id
    proc = {p.id: f"arch-proc-{p.id}" for p in pools}
    if has_main or (collab and not pools):
        part[None], proc[None] = "arch-main", "arch-proc-main"
    owner = {}                                   # element id -> participant key (pool id or None)
    for e in m.elements:
        if e.kind in BPMN_NODE or e.kind == "lane":
            owner[e.id] = _bpmn_participant_of(m, e.id) if e.kind != "lane" or e.parent else None
    # a data store belongs to the process of the first node that touches it
    for e in m.elements:
        if e.kind in BPMN_DATA:
            near = [r.target if r.source == e.id else r.source for r in m.relations if e.id in (r.source, r.target)]
            near = [x for x in near if x in owner]
            owner[e.id] = owner[near[0]] if near else (None if None in proc else pools[0].id)
    seq, msg, assoc = [], [], []
    for r in m.relations:
        ks, kt = idx[r.source].kind, idx[r.target].kind
        if ks in BPMN_DATA or kt in BPMN_DATA:
            assoc.append(r)
        elif r.source in owner and r.target in owner and owner[r.source] == owner[r.target] \
                and ks not in ("pool",) and kt not in ("pool",):
            seq.append(r)
        else:
            msg.append(r)
    edicts, rdicts = element_dicts(m), relation_dicts(m)

    def documentation(el, text, payload):
        d_ = ET.SubElement(el, B("documentation"))
        d_.text = text or ""
        d_.set("textFormat", "text/plain")
        d_.text = (text + "\n\n" if text else "") + "archdiagram:" + json.dumps(payload, ensure_ascii=False,
                                                                               separators=(",", ":"))

    def ref(x):  # message-flow end: a flow node, or the black-box participant itself
        return part[x] if idx[x].kind == "pool" else (x if x in owner else x)

    if collab:
        co = ET.SubElement(defs, B("collaboration"), id="arch-collab")
        if None in part:
            ET.SubElement(co, B("participant"), id=part[None], name=m.title, processRef=proc[None])
        for p in pools:
            pe = ET.SubElement(co, B("participant"), id=p.id, name=p.name, processRef=proc[p.id])
            documentation(pe, p.description, edicts[p.id])
        for e in blackboxes:
            pe = ET.SubElement(co, B("participant"), id=e.id, name=e.name)
            documentation(pe, e.description, edicts[e.id])
        for r in msg:
            mf = ET.SubElement(co, B("messageFlow"), id=r.id, name=rel_text(r, " "), sourceRef=ref(r.source),
                               targetRef=ref(r.target))
            documentation(mf, "", rdicts[r.id])
    for key in ([None] if None in proc else []) + [p.id for p in pools]:
        pr = ET.SubElement(defs, B("process"), id=proc[key], isExecutable="false")
        lanes = [e for e in m.elements if e.kind == "lane" and owner.get(e.id, "x") == key]
        if lanes:
            ls = ET.SubElement(pr, B("laneSet"), id=f"arch-lanes-{key or 'main'}")
            for ln in lanes:
                le = ET.SubElement(ls, B("lane"), id=ln.id, name=ln.name)
                documentation(le, ln.description, edicts[ln.id])
                for e in m.elements:
                    if e.parent == ln.id and e.kind in BPMN_NODE:
                        ET.SubElement(le, B("flowNodeRef")).text = e.id
        for e in m.elements:
            if e.kind in BPMN_NODE and owner[e.id] == key:
                fe = ET.SubElement(pr, B(BPMN_NODE[e.kind]), id=e.id, name=e.name)
                documentation(fe, e.description, edicts[e.id])
                for r in seq:
                    if r.target == e.id:
                        ET.SubElement(fe, B("incoming")).text = r.id
                for r in seq:
                    if r.source == e.id:
                        ET.SubElement(fe, B("outgoing")).text = r.id
                for r in assoc:
                    if r.source == e.id and idx[r.target].kind in BPMN_DATA:
                        a = ET.SubElement(fe, B("dataOutputAssociation"), id=r.id)
                        documentation(a, rel_text(r, " "), rdicts[r.id])  # associations have no name
                        ET.SubElement(a, B("targetRef")).text = r.target
                    elif r.target == e.id and idx[r.source].kind in BPMN_DATA:
                        a = ET.SubElement(fe, B("dataInputAssociation"), id=r.id)
                        documentation(a, rel_text(r, " "), rdicts[r.id])
                        ET.SubElement(a, B("sourceRef")).text = r.source
        for r in seq:
            if owner[r.source] == key:
                sf = ET.SubElement(pr, B("sequenceFlow"), id=r.id, name=rel_text(r, " "), sourceRef=r.source,
                                   targetRef=r.target)
                documentation(sf, "", rdicts[r.id])
        for e in m.elements:
            if e.kind in BPMN_DATA and owner[e.id] == key:
                ds = ET.SubElement(pr, B("dataStoreReference"), id=e.id, name=e.name)
                documentation(ds, e.description, edicts[e.id])
    # ---- DI ----
    dia = ET.SubElement(defs, D("BPMNDiagram"), id="arch-diagram", name=m.title)
    plane = ET.SubElement(dia, D("BPMNPlane"), id="arch-plane",
                          bpmnElement="arch-collab" if collab else proc[None])
    dc = lambda t: f"{{{BPMN_NS['dc']}}}{t}"  # noqa: E731
    di = lambda t: f"{{{BPMN_NS['di']}}}{t}"  # noqa: E731

    def shape(el_id, b, **kw):
        sh = ET.SubElement(plane, D("BPMNShape"), id=f"arch-di-{el_id}", bpmnElement=el_id, **kw)
        ET.SubElement(sh, dc("Bounds"), x=_n(b.x), y=_n(b.y), width=_n(b.w), height=_n(b.h))
        return sh

    if None in part and collab:  # implicit main participant: bounds around its content
        mine = [boxes[e.id] for e in m.elements if owner.get(e.id, "x") is None and e.id in boxes
                and e.kind not in BPMN_DATA]
        x0, y0 = min(b.x for b in mine) - 50, min(b.y for b in mine) - 30
        x1, y1 = max(b.x + b.w for b in mine) + 30, max(b.y + b.h for b in mine) + 40
        shape(part[None], Box(x0, y0, x1 - x0, y1 - y0), isHorizontal="true")
    for e in m.elements:
        b = boxes[e.id]
        if e.kind in ("pool", "lane"):
            shape(e.id, b, isHorizontal="true")
        elif e.kind in BPMN_BLACKBOX:
            shape(e.id, b, isHorizontal="true")
        elif e.kind in BPMN_NODE or e.kind in BPMN_DATA:
            sh = shape(e.id, b)
            if e.kind != "task":  # events, gateways, stores: label under the shape
                lb = ET.SubElement(sh, D("BPMNLabel"))
                lw = max(80, 7 * len(e.name))
                ET.SubElement(lb, dc("Bounds"), x=_n(b.cx - lw / 2), y=_n(b.y + b.h + 4), width=_n(lw), height="28")
    small = {"start", "end", "event", "decision", "fork"}
    for r in m.relations:
        ed = ET.SubElement(plane, D("BPMNEdge"), id=f"arch-di-{r.id}", bpmnElement=r.id)
        pts = [list(p_) for p_ in route(m, boxes, r)]
        if len(pts) == 2 and (idx[r.source].kind in small or idx[r.target].kind in small):
            (x0, y0), (x1, y1) = pts
            if abs(y0 - y1) < 0.5 and abs(x0 - x1) > 1:   # straight horizontal: add a dog-leg so ends can centre
                mx = (x0 + x1) / 2
                pts = [[x0, y0], [mx, y0], [mx, y1], [x1, y1]]
            elif abs(x0 - x1) < 0.5 and abs(y0 - y1) > 1:
                my = (y0 + y1) / 2
                pts = [[x0, y0], [x0, my], [x1, my], [x1, y1]]
        if len(pts) >= 3:  # events/gateways: flows leave and enter at the vertex, not at spread ports
            for end_, nxt in ((0, 1), (-1, -2)):
                eid_ = r.source if end_ == 0 else r.target
                if idx[eid_].kind in small:
                    b = boxes[eid_]
                    if abs(pts[end_][1] - pts[nxt][1]) < 0.5:      # horizontal end segment
                        pts[end_][1] = pts[nxt][1] = b.cy
                    elif abs(pts[end_][0] - pts[nxt][0]) < 0.5:    # vertical end segment
                        pts[end_][0] = pts[nxt][0] = b.cx
        clean = [pts[0]]
        for p_ in pts[1:]:
            if abs(p_[0] - clean[-1][0]) > 0.5 or abs(p_[1] - clean[-1][1]) > 0.5:
                clean.append(p_)
        while len(clean) >= 3 and (abs(clean[0][1] - clean[1][1]) < 0.5 and abs(clean[1][1] - clean[2][1]) < 0.5
                                   or abs(clean[0][0] - clean[1][0]) < 0.5 and abs(clean[1][0] - clean[2][0]) < 0.5):
            del clean[1]  # collinear: a straight line needs no bend
        for x, y in clean:
            ET.SubElement(ed, di("waypoint"), x=_n(x), y=_n(y))
    ET.indent(defs)
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(defs, encoding="unicode") + "\n"


EMITTERS = {
    "mermaid": (emit_mermaid, ".mmd"),
    "mermaid-c4": (emit_mermaid_c4, ".c4.mmd"),
    "mermaid-arch": (emit_mermaid_arch, ".arch.mmd"),
    "drawio": (emit_drawio, ".drawio"),
    "excalidraw": (emit_excalidraw, ".excalidraw"),
    "tldraw": (emit_tldraw, ".tldr"),
    "d2": (emit_d2, ".d2"),
    "plantuml": (emit_plantuml, ".puml"),
    "structurizr": (emit_structurizr, ".dsl"),
    "likec4": (emit_likec4, ".c4"),
    "dot": (emit_dot, ".dot"),
    "describe": (emit_describe, ".md"),
    "mermaid-seq": (emit_mermaid_seq, ".seq.mmd"),
    "plantuml-seq": (emit_plantuml_seq, ".seq.puml"),
    "flows": (emit_flows, ".flows.md"),
    "flows-csv": (emit_flows_csv, ".flows.csv"),
    "nwdiag": (emit_nwdiag, ".nw.puml"),
    "archimate": (emit_archimate, ".archimate.xml"),
    "bpmn": (emit_bpmn, ".bpmn"),
}


# --------------------------------------------------------------------------------------
# 6. Importers — any supported file back to the model
# --------------------------------------------------------------------------------------

def _strip_html(s: str) -> list:
    s = re.sub(r"<br\s*/?>", "\n", s or "", flags=re.I)
    s = re.sub(r"</(div|p)>", "\n", s, flags=re.I)
    s = re.sub(r"<[^>]+>", "", s)
    return [html.unescape(x).strip() for x in s.split("\n") if html.unescape(x).strip()]


_KIND_RE = re.compile(r"^\[(External )?([A-Za-z ]+?)(?::\s*(.+))?\]$")


def _parse_label_lines(lines: list) -> dict:
    """Recover name / kind / technology / description from the label convention used by emitters."""
    out = {"name": lines[0] if lines else "", "kind": None, "technology": "", "description": "", "external": False}
    rest = lines[1:]
    for i, ln in enumerate(rest):
        mm = _KIND_RE.match(ln)
        if mm:
            label = mm.group(2).strip().lower()
            for k, (lab, _) in KINDS.items():
                if lab.lower() == label:
                    out["kind"] = k
            out["external"] = bool(mm.group(1))
            out["technology"] = (mm.group(3) or "").strip()
            out["description"] = " ".join(rest[i + 1:])
            break
    else:
        out["description"] = " ".join(rest)
    return out


def _safe_id(raw: str, used: set) -> str:
    base = re.sub(r"[^A-Za-z0-9_]", "_", raw or "n")
    if not base or not base[0].isalpha():
        base = "n_" + base
    cand, i = base, 2
    while cand in used:
        cand = f"{base}_{i}"
        i += 1
    used.add(cand)
    return cand


def decode_drawio_diagram(diagram: ET.Element) -> ET.Element:
    """Return the <mxGraphModel> of a <diagram>, inflating the compressed form if needed."""
    model = diagram.find("mxGraphModel")
    if model is not None:
        return model
    data = (diagram.text or "").strip()
    if not data:
        raise ModelError("empty <diagram>")
    raw = zlib.decompress(base64.b64decode(data), -15).decode("utf-8")
    return ET.fromstring(urllib.parse.unquote(raw))


def _parse_tech(t: str) -> dict:
    """Inverse of rel_tech(): 'HTTPS :443, encrypted' -> {'technology': 'HTTPS', 'port': '443', 'encrypted': True}."""
    out = {}
    t = (t or "").strip()
    mm = re.match(r"^(.*?)(?:,\s*(encrypted|plaintext))?$", t)
    if mm and mm.group(2):
        out["encrypted"] = mm.group(2) == "encrypted"
        t = mm.group(1).strip()
    mm = re.match(r"^(.*?)\s*:(\S[^,]*)$", t)
    if mm and not re.match(r"^[a-z]+://", t):
        t, out["port"] = mm.group(1).strip(), mm.group(2).strip()
    if t:
        out["technology"] = t
    return out


def _rel_from_text(lines: list) -> dict:
    """Relation label lines ('2. Places orders', '[HTTPS :443]') -> label, step, technology, port…"""
    tech_lines = [ln for ln in lines if ln.startswith("[") and ln.endswith("]")]
    label = " ".join(ln for ln in lines if ln not in tech_lines)
    rel = {"label": label}
    mm = re.match(r"^(\d+)\.\s+(.*)$", label)
    if mm:
        rel["step"], rel["label"] = int(mm.group(1)), mm.group(2)
    if tech_lines:
        rel.update(_parse_tech(tech_lines[0][1:-1]))
    return rel


def _expected_rel_lines(d: dict) -> list:
    r = Relation(source="", target="", label=d.get("label", ""), technology=d.get("technology", ""),
                 step=d.get("step"), port=d.get("port", ""), encrypted=d.get("encrypted"))
    return [x for x in rel_text(r).split("\n") if x.strip()]


def import_drawio(text: str, page=None) -> dict:
    root = ET.fromstring(text)
    warnings = []
    diagrams = root.findall("diagram") if root.tag == "mxfile" else []
    diagram = None
    if diagrams:
        if page is None:
            diagram = diagrams[0]
            if len(diagrams) > 1:
                warnings.append(f"{len(diagrams)} pages; imported page 1 {diagram.get('name')!r} "
                                f"(choose another with --page N or --page NAME)")
        else:
            pick = [d for i, d in enumerate(diagrams, 1) if str(i) == str(page) or d.get("name") == str(page)]
            if not pick:
                raise ModelError(f"page {page!r} not found (pages: {', '.join(d.get('name', '?') for d in diagrams)})")
            diagram = pick[0]
    gm = decode_drawio_diagram(diagram) if diagram is not None else (root if root.tag == "mxGraphModel" else None)
    if gm is None:
        raise ModelError("not a draw.io file")
    cells = {}
    for node in gm.find("root"):
        if node.tag in ("object", "UserObject"):
            cell = node.find("mxCell")
            if cell is None:
                continue
            attrs = dict(cell.attrib)
            attrs["id"] = node.get("id")
            attrs["value"] = node.get("label", "")
            attrs["_obj"] = dict(node.attrib)
            cells[attrs["id"]] = attrs
        elif node.tag == "mxCell":
            cells[node.get("id")] = dict(node.attrib)
    # edge labels stored as child cells of the edge (what draw.io writes when a label is dragged)
    edge_ids = {cid for cid, c in cells.items() if c.get("edge") == "1"}
    child_labels: dict = {}
    for cid, c in list(cells.items()):
        if c.get("parent") in edge_ids and c.get("vertex") == "1":
            if c.get("value"):
                child_labels.setdefault(c["parent"], []).append(c["value"])
            del cells[cid]
    layers = {cid for cid, c in cells.items() if c.get("parent") == "0" or cid == "0"}
    skip = {"title", "legend", "arch-title", "arch-legend"}
    skip |= {cid for cid, c in cells.items() if c.get("parent") in ("legend", "arch-legend")}
    skip |= {cid for cid in cells if re.search(r"-badge-\d+$", cid or "")}
    header = _emb(cells.get("arch-title", {}).get("_obj", {}).get("archdiagram")) or {}
    used, ids, elements, relations = set(), {}, [], []
    for cid, c in cells.items():
        if c.get("vertex") == "1" and cid not in layers and cid not in skip:
            if c.get("style", "").startswith("text;") and not c.get("value"):
                continue
            ids[cid] = _safe_id(cid, used)
    for cid, c in cells.items():
        if cid not in ids:
            continue
        obj = c.get("_obj", {})
        lines = _strip_html(c.get("value", ""))
        if len(lines) == 1:
            m2 = re.match(r"^(.*?)\s+(\[[^\]]*\])(?:\s+(\S+))?$", lines[0])
            if m2:
                lines = [m2.group(1), m2.group(2)] + ([m2.group(3)] if m2.group(3) else [])
        info = _parse_label_lines(lines)
        style = c.get("style", "")
        kind = obj.get("kind") or info["kind"] or (
            "database" if "cylinder" in style and "direction=south" not in style else
            "queue" if "cylinder" in style else "person" if "person" in style or "umlActor" in style else
            "decision" if "rhombus" in style or "bpmn.gateway" in style else
            "event" if "bpmn.event" in style or ("ellipse" in style and "aspect=fixed" in style) else
            "task" if "bpmn.task" in style else
            "group" if "container=1" in style or "swimlane" in style else "container")
        el = {"id": ids[cid], "kind": kind, "name": info["name"] or cid}
        if not (obj.get("kind") or info["kind"]) and kind not in GROUP_KINDS:
            el["_untyped"] = True  # audit SEM007; stripped by `import`
        tech = obj.get("technology") or info["technology"]
        desc = obj.get("description") or info["description"]
        if tech:
            el["technology"] = tech
        if desc:
            el["description"] = desc
        if info["external"]:
            el["external"] = True
        if c.get("parent") in ids:
            el["parent"] = ids[c["parent"]]
        if obj.get("link"):
            el["url"] = obj["link"]
        emb = _emb(obj.get("archdiagram"))
        elements.append(merge_embedded(el, emb, label_unchanged=bool(emb) and emb.get("name") == el["name"]))
    dropped = 0
    for cid, c in cells.items():
        if c.get("edge") != "1":
            continue
        if not (c.get("source") in ids and c.get("target") in ids):
            if c.get("source") or c.get("target") or c.get("value"):
                dropped += 1
            continue
        raw = c.get("value", "")
        if child_labels.get(cid):
            raw = "<br>".join([raw] * bool(raw) + child_labels[cid])
        lines = _strip_html(raw)
        obj = c.get("_obj", {})
        rel = {"from": ids[c["source"]], "to": ids[c["target"]], **_rel_from_text(lines)}
        if obj.get("technology") and "technology" not in rel:
            rel["technology"] = obj["technology"]
        style = c.get("style", "")
        inter = obj.get("interaction") or ("async" if "dashed=1" in style else "sync")
        if inter != "sync":
            rel["interaction"] = inter
        emb = _emb(obj.get("archdiagram"))
        relations.append(merge_embedded(rel, emb, label_unchanged=bool(emb) and _expected_rel_lines(emb) == lines))
    if dropped:
        warnings.append(f"{dropped} arrow(s) not attached to shapes at both ends were not imported")
    data = dict(header)
    if not data.get("title"):
        data["title"] = diagram.get("name", "Imported diagram") if diagram is not None else "Imported diagram"
    data.update(elements=elements, relations=relations)
    if warnings:
        data["_warnings"] = warnings
    return data


def import_excalidraw(text: str) -> dict:
    scene = json.loads(text)
    els = [e for e in scene.get("elements", []) if not e.get("isDeleted")]
    by = {e["id"]: e for e in els}
    texts = {e["containerId"]: e for e in els if e.get("type") == "text" and e.get("containerId")}
    legend_box = by.get("arch-legend")

    def emb(e):
        return (e.get("customData") or {}).get("archdiagram") if isinstance(e.get("customData"), dict) else None

    def in_legend(e):
        lb = legend_box
        return lb is not None and e is not lb and lb["x"] <= e["x"] <= lb["x"] + lb["width"] \
            and lb["y"] <= e["y"] <= lb["y"] + lb["height"]

    def grouped_text(e):
        g = set(e.get("groupIds") or [])
        return next((t for t in els if t.get("type") == "text" and not t.get("containerId")
                     and g & set(t.get("groupIds") or [])), None)

    def decorative(e):
        """A text-less shape grouped with a labelled shape (cylinder cap, icon frame…)."""
        if e["id"] in texts or not e.get("groupIds") or e.get("type") == "image" or emb(e):
            return False
        g = set(e["groupIds"])
        return any(o is not e and (o["id"] in texts or emb(o)) and g & set(o.get("groupIds") or []) for o in els)

    shapes = [e for e in els if e.get("type") in ("rectangle", "ellipse", "diamond", "frame", "image")
              and not str(e["id"]).startswith(("lg-", "arch-legend")) and not in_legend(e) and not decorative(e)]
    used, ids = set(), {}
    for s_ in shapes:
        ids[s_["id"]] = _safe_id(str(s_["id"]), used)

    def inside(a, b):
        return (a is not b and a["x"] >= b["x"] and a["y"] >= b["y"] and
                a["x"] + a["width"] <= b["x"] + b["width"] and a["y"] + a["height"] <= b["y"] + b["height"])

    def is_container(c):
        e_ = emb(c)
        if e_:
            return e_.get("kind") in GROUP_KINDS or any((emb(o) or {}).get("parent") == e_.get("id") for o in els)
        if c["type"] == "frame" or c.get("strokeStyle") == "dashed":
            return True
        return c["type"] == "rectangle" and any(inside(o, c) for o in shapes if o is not c)

    containers_all = [c for c in shapes if c["type"] != "image" and is_container(c)]
    elements = []
    for s_ in shapes:
        if s_["type"] == "frame":
            lines = [s_.get("name") or s_["id"]]
        elif s_["type"] == "image":
            gt = grouped_text(s_)
            lines = [x for x in (gt or {}).get("text", "").split("\n") if x.strip()] or [s_["id"]]
        elif s_["id"] in texts:
            lines = [x for x in texts[s_["id"]].get("text", "").split("\n") if x.strip()]
        else:  # free text inside the top band (boundary title convention)
            cands = [t for t in els if t.get("type") == "text" and not t.get("containerId")
                     and s_["x"] <= t["x"] <= s_["x"] + s_["width"] and s_["y"] <= t["y"] <= s_["y"] + 40]
            lines = [cands[0]["text"]] if cands else [s_["id"]]
        info = _parse_label_lines(lines)
        if len(lines) == 1:
            mm = re.match(r"^(.*?)\s+(\[.*\])$", lines[0])
            if mm:
                info = _parse_label_lines([mm.group(1), mm.group(2)])
        parents = [c for c in containers_all if inside(s_, c)]
        parent = min(parents, key=lambda c: c["width"] * c["height"]) if parents else None
        if s_.get("frameId") and s_["frameId"] in ids:
            parent = by[s_["frameId"]]
        is_group = s_ in containers_all
        kind = info["kind"] or ("group" if is_group else "container")
        el = {"id": ids[s_["id"]], "kind": kind, "name": info["name"] or s_["id"]}
        if not info["kind"] and not is_group:
            el["_untyped"] = True
        for k in ("technology", "description"):
            if info[k]:
                el[k] = info[k]
        if info["external"]:
            el["external"] = True
        if parent is not None:
            el["parent"] = ids[parent["id"]]
        e_ = emb(s_)
        elements.append(merge_embedded(el, e_, label_unchanged=bool(e_) and e_.get("name") == el["name"]))
    relations, dropped = [], 0
    for a in els:
        if a.get("type") != "arrow" or str(a.get("id", "")).startswith("lg-"):
            continue
        sb, eb = a.get("startBinding") or {}, a.get("endBinding") or {}
        if sb.get("elementId") in ids and eb.get("elementId") in ids:
            lines = [x for x in texts.get(a["id"], {}).get("text", "").split("\n") if x.strip()]
            rel = {"from": ids[sb["elementId"]], "to": ids[eb["elementId"]], **_rel_from_text(lines)}
            inter = {"dashed": "async", "dotted": "data"}.get(a.get("strokeStyle"), "sync")
            if inter != "sync":
                rel["interaction"] = inter
            e_ = emb(a)
            relations.append(merge_embedded(rel, e_, label_unchanged=bool(e_) and _expected_rel_lines(e_) == lines))
        elif not in_legend(a):
            dropped += 1
    title_el = by.get("arch-title")
    data = dict(emb(title_el) or {}) if title_el else {}
    if not data.get("title"):
        data["title"] = title_el["text"].split("\n")[0] if title_el else "Imported diagram"
    data.update(elements=elements, relations=relations)
    if dropped:
        data["_warnings"] = [f"{dropped} arrow(s) not bound to shapes at both ends were not imported"]
    return data


def _rich_to_text(rt) -> str:
    if not isinstance(rt, dict):
        return str(rt or "")
    lines = []
    for p in rt.get("content", []) or []:
        lines.append("".join(n.get("text", "") for n in p.get("content", []) or []))
    return "\n".join(lines)


def import_tldraw(text: str) -> dict:
    doc = json.loads(text)
    recs = doc.get("records", [])
    shapes = {r["id"]: r for r in recs if r.get("typeName") == "shape"}
    labels_of = {(r.get("meta") or {}).get("labelOf"): r for r in shapes.values() if (r.get("meta") or {}).get("labelOf")}
    used, ids = set(), {}
    for sid, s_ in shapes.items():
        if s_["type"] in ("geo", "frame", "image") and sid not in ("shape:arch-legend",):
            ids[sid] = _safe_id((s_.get("meta") or {}).get("modelId") or sid.split(":", 1)[-1], used)
    elements = []
    for sid, s_ in shapes.items():
        if sid not in ids:
            continue
        meta = s_.get("meta") or {}
        if s_["type"] == "frame":
            lines = [s_["props"].get("name", sid)]
        elif s_["type"] == "image":
            lab = labels_of.get(meta.get("modelId"))
            lines = [x for x in _rich_to_text((lab or {}).get("props", {}).get("richText")).split("\n") if x.strip()]
            lines = lines or [meta.get("name") or sid]
        else:
            lines = [x for x in (_rich_to_text(s_["props"].get("richText")) or s_["props"].get("text", "")).split("\n")
                     if x.strip()]
        info = _parse_label_lines(lines)
        if len(lines) == 1:
            mm = re.match(r"^(.*?)\s+(\[.*\])$", lines[0])
            if mm:
                info = _parse_label_lines([mm.group(1), mm.group(2)])
        kind = info["kind"] or ("group" if s_["type"] == "frame" else "container")
        el = {"id": ids[sid], "kind": kind, "name": info["name"] or sid}
        if not info["kind"] and s_["type"] != "frame":
            el["_untyped"] = True
        for k in ("technology", "description"):
            if info[k]:
                el[k] = info[k]
        if info["external"]:
            el["external"] = True
        if s_.get("parentId") in ids:
            el["parent"] = ids[s_["parentId"]]
        e_ = _emb(meta.get("archdiagram"))
        elements.append(merge_embedded(el, e_, label_unchanged=bool(e_) and e_.get("name") == el["name"]))
    binds = {}
    for b in recs:
        if b.get("typeName") == "binding" and b.get("type") == "arrow":
            binds.setdefault(b["fromId"], {})[b["props"]["terminal"]] = b["toId"]
    relations, dropped = [], 0
    for sid, s_ in shapes.items():
        if s_["type"] != "arrow":
            continue
        ends = binds.get(sid, {})
        if ends.get("start") in ids and ends.get("end") in ids:
            lines = [x for x in _rich_to_text(s_["props"].get("richText")).split("\n") if x.strip()]
            rel = {"from": ids[ends["start"]], "to": ids[ends["end"]], **_rel_from_text(lines)}
            inter = {"dashed": "async", "dotted": "data"}.get(s_["props"].get("dash"), "sync")
            if inter != "sync":
                rel["interaction"] = inter
            e_ = _emb((s_.get("meta") or {}).get("archdiagram"))
            relations.append(merge_embedded(rel, e_, label_unchanged=bool(e_) and _expected_rel_lines(e_) == lines))
        else:
            dropped += 1
    title_rec = shapes.get("shape:arch-title")
    data = dict(_emb((title_rec or {}).get("meta", {}).get("archdiagram")) or {})
    if not data.get("title"):
        data["title"] = next((r.get("name") for r in recs if r.get("typeName") == "document"), "") or "Imported diagram"
    data.update(elements=elements, relations=relations)
    if dropped:
        data["_warnings"] = [f"{dropped} arrow(s) not bound at both ends were not imported"]
    return data


_MM_OPEN = ["(((", "([", "[(", "[[", "((", "[/", "[\\", "{{", "[", "(", "{", ">"]
_MM_CLOSE = {"(((": ")))", "([": "])", "[(": ")]", "[[": "]]", "((": "))", "[/": "/]", "[\\": "\\]", "{{": "}}",
             "[": "]", "(": ")", "{": "}", ">": "]"}
_MM_LINK_TEXT = re.compile(r'\s*(<?)(--|==|-\.)\s+(?!>)("[^"]*"|[^"|]+?)\s+(-{2,}>|={2,}>|\.-+>|-{3,}|={3,}|\.-+)\s*')
_MM_LINK = re.compile(r'\s*(<?)(-{2,}>|={2,}>|-\.+->|-{3,}|={3,}|-\.+-|-{2,}o|-{2,}x|~~~)\s*(?:\|\s*("[^"]*"|[^|]*)\s*\|\s*)?')


def _mm_unescape(t: str) -> str:
    t = re.sub(r"#(\d+);", lambda m_: chr(int(m_.group(1))), t)
    return t.replace("#quot;", '"').replace("#amp;", "&").replace("#lt;", "<").replace("#gt;", ">")


def _mm_node_at(line: str, pos: int):
    """Parse one node reference at pos → (id, shape, label, end) or None."""
    m_ = re.compile(r"\s*([A-Za-z_][\w-]*)").match(line, pos)
    if not m_:
        return None
    nid, i = m_.group(1), m_.end()
    rest = line[i:]
    if rest.startswith("@{"):
        depth, j = 0, 0
        while j < len(rest):
            if rest[j] == "{":
                depth += 1
            elif rest[j] == "}":
                depth -= 1
                if depth == 0:
                    break
            elif rest[j] == '"':
                j = rest.find('"', j + 1)
                if j < 0:
                    j = len(rest)
            j += 1
        body = rest[:j + 1]
        lm = re.search(r'label:\s*"((?:[^"\\]|\\.)*)"', body)
        return nid, "@", _mm_unescape(lm.group(1)) if lm else None, i + j + 1
    for op in _MM_OPEN:
        if rest.startswith(op):
            close = _MM_CLOSE[op]
            body = rest[len(op):]
            if body.lstrip().startswith('"'):
                q0 = body.index('"')
                q1 = body.find('"', q0 + 1)
                label = body[q0 + 1:q1] if q1 > 0 else body[q0 + 1:]
                k = body.find(close, (q1 if q1 > 0 else q0) + 1)
            else:
                k = body.find(close)
                label = body[:k] if k >= 0 else body
            end = i + len(op) + (k + len(close) if k >= 0 else len(body))
            return nid, op, _mm_unescape(label), end
    return nid, None, None, i


def _mm_node(fragment: str):
    r_ = _mm_node_at(fragment, 0)
    return r_[:3] if r_ else None


def import_mermaid(text: str) -> dict:
    """Import a Mermaid *flowchart*: shapes, labels, subgraphs, chains (A --> B --> C), `&`, every link
    form (-->, --->, -.->, ==>, -- text -->, -->|text|). Lines it cannot read are reported, never dropped
    silently. A `%% archdiagram-model:` comment written by the generator restores the full model."""
    raw_lines = text.splitlines()
    embedded = None
    for ln in raw_lines:
        if ln.strip().startswith("%% archdiagram-model:"):
            embedded = _emb(ln.strip()[len("%% archdiagram-model:"):].strip())
    title, used = "Imported diagram", set()
    elements, relations, stack, known = [], [], [], {}
    direction = "LR"
    in_front, warnings = False, []
    for n, raw in enumerate(raw_lines, 1):
        ln = raw.strip()
        if ln == "---":
            in_front = not in_front
            continue
        if in_front:
            if ln.startswith("title:"):
                t_ = ln.split(":", 1)[1].strip()
                title = _emb(f'{{"t": {t_}}}')["t"] if t_.startswith('"') and _emb(f'{{"t": {t_}}}') else t_
            continue
        if not ln or ln.startswith("%%") or re.match(r"^(classDef|class|linkStyle|style|click|accTitle|accDescr|"
                                                     r"direction|%%\{)\b", ln):
            continue
        mm = re.match(r"^(flowchart|graph)\s*(LR|RL|TB|TD|BT)?", ln)
        if mm:
            direction = {"TD": "TB", None: "TB"}.get(mm.group(2), mm.group(2))
            continue
        mm = re.match(r'^subgraph\s+(.+)$', ln)
        if mm:
            body = mm.group(1).strip()
            m2 = re.match(r'^([\w-]+)\s*\[\s*"?(.*?)"?\s*\]$', body)
            if m2:
                sid, title_ = m2.group(1), m2.group(2)
            elif re.match(r"^[\w-]+$", body):
                sid, title_ = body, body
            else:  # subgraph Cloud Services  /  subgraph "Cloud Services"
                title_ = body.strip('"')
                sid = re.sub(r"[^A-Za-z0-9_]+", "_", title_).strip("_") or "group"
            if sid in ("legend", "arch-legend"):
                stack.append("__legend__")
                continue
            name_lines = _strip_html(_mm_unescape(title_))
            info = _parse_label_lines(name_lines[:1] + name_lines[1:])
            if len(name_lines) == 1:
                m3 = re.match(r"^(.*?)\s+(\[.*\])$", name_lines[0])
                if m3:
                    info = _parse_label_lines([m3.group(1), m3.group(2)])
            el = {"id": _safe_id(sid[2:] if sid.startswith("n_") and embedded else sid, used),
                  "kind": info["kind"] or "group", "name": info["name"] or sid}
            if stack and stack[-1] != "__legend__":
                el["parent"] = stack[-1]
            known[sid] = el["id"]
            elements.append(el)
            stack.append(el["id"])
            continue
        if ln == "end":
            if stack:
                stack.pop()
            continue
        if "__legend__" in stack:
            continue

        def declare(nid, shape, label):
            if nid in known:
                return known[nid]
            lines_ = _strip_html(label) if label else []
            info = _parse_label_lines(lines_ or [nid])
            if len(lines_) == 1:
                m2 = re.match(r"^(.*?)\s+(\[.*\])$", lines_[0])
                if m2:
                    info = _parse_label_lines([m2.group(1), m2.group(2)])
            kind = info["kind"] or {"[(": "database", "([": "person", "[[": "queue", "((": "process"}.get(
                shape, "container")
            el = {"id": _safe_id(nid[2:] if nid.startswith("n_") and embedded else nid, used), "kind": kind,
                  "name": info["name"] or nid}
            if not info["kind"]:
                el["_untyped"] = True
            for k in ("technology", "description"):
                if info[k]:
                    el[k] = info[k]
            if info["external"]:
                el["external"] = True
            if stack:
                el["parent"] = stack[-1]
            known[nid] = el["id"]
            elements.append(el)
            return el["id"]

        # tokenise: group (& group)* (link group (& group)*)*
        masked = re.sub(r'"[^"]*"', lambda m_: '"' + "_" * (len(m_.group(0)) - 2) + '"', raw)
        pos, groups, links, ok = 0, [], [], True
        while True:
            grp = []
            while True:
                nd = _mm_node_at(masked, pos)
                if not nd:
                    ok = False
                    break
                real = _mm_node_at(raw, pos)
                grp.append(real[:3])
                pos = nd[3]
                amp = re.compile(r"\s*&\s*").match(masked, pos)
                if not amp:
                    break
                pos = amp.end()
            if not ok:
                break
            groups.append(grp)
            lt = _MM_LINK_TEXT.match(masked, pos)
            lp = _MM_LINK.match(masked, pos)
            if lt:
                links.append((lt.group(2) + lt.group(4), raw[lt.start(3):lt.end(3)].strip().strip('"')))
                pos = lt.end()
            elif lp:
                t_ = raw[lp.start(3):lp.end(3)].strip().strip('"') if lp.group(3) else ""
                links.append((lp.group(2), t_))
                pos = lp.end()
            else:
                break
        if not ok or masked[pos:].strip():
            warnings.append(f"line {n} not understood, skipped: {ln[:60]}")
            continue
        ids_groups = [[declare(*nd) for nd in grp] for grp in groups]
        for (arrow, ltxt), g1, g2 in zip(links, ids_groups, ids_groups[1:]):
            for a_ in g1:
                for b_ in g2:
                    lbl_lines = _strip_html(_mm_unescape(ltxt))
                    rel = {"from": a_, "to": b_, **_rel_from_text(lbl_lines)}
                    if "." in arrow:
                        rel["interaction"] = "async"
                    relations.append(rel)
    data = {"title": title, "direction": direction, "elements": elements, "relations": relations}
    if embedded:  # generator output: the comment carries the full model, the diagram text wins on edits
        emb_el = {e["id"]: e for e in embedded.get("elements", [])}
        data["elements"] = [merge_embedded(e, emb_el.get(e["id"]),
                                           label_unchanged=emb_el.get(e["id"], {}).get("name") == e["name"])
                            for e in elements]
        emb_rel = embedded.get("relations", [])
        merged = []
        for r_ in relations:
            cand = next((x for x in emb_rel if x["from"] == r_["from"] and x["to"] == r_["to"]
                         and x.get("label") == r_.get("label")), None)
            merged.append(merge_embedded(r_, cand, label_unchanged=cand is not None))
        data["relations"] = merged
        for k, v in embedded.items():
            if k not in ("elements", "relations"):
                data.setdefault(k, v) if k != "title" else None
        data["title"] = embedded.get("title", title) if title in ("Imported diagram", embedded.get("title")) else title
        for k, v in embedded.items():
            if k not in ("elements", "relations", "title"):
                data[k] = v
    if warnings:
        data["_warnings"] = warnings
    return data


ARCHIMATE_KIND = {  # ArchiMate element type -> nearest model kind (when the file carries no archdiagram data)
    "BusinessActor": "person", "BusinessRole": "person", "BusinessCollaboration": "person",
    "BusinessInterface": "service", "BusinessService": "service", "BusinessProcess": "task",
    "BusinessFunction": "task", "BusinessInteraction": "task", "BusinessEvent": "event",
    "BusinessObject": "storage", "Contract": "storage", "Representation": "storage", "Product": "service",
    "ApplicationComponent": "container", "ApplicationCollaboration": "container",
    "ApplicationInterface": "service", "ApplicationService": "service", "ApplicationFunction": "process",
    "ApplicationInteraction": "process", "ApplicationProcess": "process", "ApplicationEvent": "event",
    "DataObject": "database", "Node": "node", "Device": "server", "SystemSoftware": "service",
    "TechnologyCollaboration": "node", "TechnologyInterface": "service", "TechnologyService": "service",
    "Path": "network", "CommunicationNetwork": "network", "TechnologyFunction": "process",
    "TechnologyProcess": "process", "TechnologyInteraction": "process", "TechnologyEvent": "event",
    "Artifact": "storage", "Equipment": "server", "Facility": "region", "DistributionNetwork": "network",
    "Material": "storage", "Location": "region", "Grouping": "group", "OrJunction": "decision",
    "AndJunction": "fork",
}


def _ns_local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def import_archimate(text: str) -> dict:
    """ArchiMate 3.x Open Exchange file -> model. Lossless for files this tool wrote."""
    root = ET.fromstring(text)
    NS = root.tag[:-len("model")] if root.tag.endswith("model") else ""
    XT = "{http://www.w3.org/2001/XMLSchema-instance}type"
    if NS != f"{{{AM_NS}}}":
        raise ModelError("not an ArchiMate Open Exchange file (root must be <model> in the Open Group namespace)")
    pnames = {d.get("identifier"): (d.findtext(NS + "name") or "") for d in root.iter(NS + "propertyDefinition")}

    def props(el):
        out = {}
        for p in el.findall(f"{NS}properties/{NS}property"):
            out[pnames.get(p.get("propertyDefinitionRef"), "")] = p.findtext(NS + "value") or ""
        return out

    def first(el, tag):
        return el.findtext(NS + tag) or ""

    ids, used, elements, warnings = {}, set(), [], []
    types = {}
    for el in root.iter(NS + "element"):
        ident, typ = el.get("identifier"), el.get(XT, "")
        types[ident] = typ
        pr = props(el)
        nid = _safe_id(re.sub(r"^id-", "", ident), used)
        ids[ident] = nid
        kind = pr.get("kind") if pr.get("kind") in KINDS else ARCHIMATE_KIND.get(typ, "component")
        if typ not in ARCHIMATE_KIND:
            warnings.append(f"ArchiMate {typ} '{first(el, 'name')}' has no direct equivalent; imported as {kind}")
        d = {"id": nid, "kind": kind, "name": first(el, "name") or typ}
        if first(el, "documentation"):
            d["description"] = first(el, "documentation")
        for k in ("technology", "cidr", "ip"):
            if pr.get(k):
                d[k] = pr[k]
        emb = _emb(pr.get("archdiagram"))
        if emb and not first(el, "name"):  # junctions carry no name in ArchiMate: keep the model's
            d["name"] = emb.get("name", d["name"])
        elements.append(merge_embedded(d, emb, label_unchanged=bool(emb) and emb.get("name") == d["name"]))
    # containment: nesting in the first view wins, else Composition/Aggregation from a container-ish element
    parent = {}
    view = next(root.iter(NS + "view"), None)
    node_el = {}
    if view is not None:
        def walk(n, par):
            ref = n.get("elementRef")
            if ref in ids:
                node_el[n.get("identifier")] = ref
                if par:
                    parent[ref] = par
            for c in n.findall(NS + "node"):
                walk(c, ref if ref in ids else par)
        for n in view.findall(NS + "node"):
            walk(n, None)
    rels, structural = [], set()
    for r in root.iter(NS + "relationship"):
        typ = r.get(XT, "")
        s, t = r.get("source"), r.get("target")
        if s not in ids or t not in ids:
            continue
        if typ in ("Composition", "Aggregation") and not r.findtext(NS + "name"):
            structural.add(r.get("identifier"))
            parent.setdefault(t, s)
            continue
        if r.get("identifier", "").startswith("id-nest-"):
            structural.add(r.get("identifier"))
            parent.setdefault(t, s)
            continue
        pr = props(r)
        frm, to = (t, s) if typ == "Serving" else (s, t)   # "A serves B": B is the one that calls
        d = {"from": ids[frm], "to": ids[to], "label": re.sub(r"^\d+\.\s+", "", r.findtext(NS + "name") or typ.lower())}
        if pr.get("technology"):
            d["technology"] = pr["technology"]
        if typ == "Access":
            d["interaction"] = "data"
        emb = _emb(pr.get("archdiagram"))
        rels.append(merge_embedded(d, emb, label_unchanged=bool(emb) and (emb.get("label") or "") == d["label"]))
    for e in elements:
        src = next((k for k, v in ids.items() if v == e["id"]), None)
        if src in parent and parent[src] in ids:
            e["parent"] = ids[parent[src]]
        else:
            e.pop("parent", None)
    data = dict(_emb(props(root).get("archdiagram")) or {})
    data.setdefault("title", first(root, "name") or "Imported ArchiMate model")
    data.update(elements=elements, relations=rels)
    if warnings:
        data["_warnings"] = warnings
    return data


BPMN_KIND = {"task": "task", "userTask": "task", "serviceTask": "task", "scriptTask": "task", "sendTask": "task",
             "receiveTask": "task", "manualTask": "task", "businessRuleTask": "task", "callActivity": "task",
             "subProcess": "task", "transaction": "task", "startEvent": "start", "endEvent": "end",
             "intermediateThrowEvent": "event", "intermediateCatchEvent": "event", "boundaryEvent": "event",
             "exclusiveGateway": "decision", "inclusiveGateway": "decision", "eventBasedGateway": "decision",
             "complexGateway": "decision", "parallelGateway": "fork",
             "dataStoreReference": "database", "dataObjectReference": "storage"}


def import_bpmn(text: str) -> dict:
    """BPMN 2.0 XML (bpmn.io, Camunda, Signavio…) -> model. Lossless for files this tool wrote."""
    root = ET.fromstring(text)
    BNS = "{" + BPMN_NS["bpmn"] + "}"
    if root.tag != BNS + "definitions":
        raise ModelError("not a BPMN 2.0 file (root must be bpmn:definitions)")

    def payload(el):
        doc = el.findtext(BNS + "documentation") or ""
        mm = re.search(r"archdiagram:(\{.*\})\s*$", doc, re.S)
        return (_emb(mm.group(1)) if mm else None), (doc[:mm.start()].strip() if mm else doc.strip())

    used, ids, elements, rels, warnings = set(), {}, [], [], []

    def nid(x):
        if x not in ids:
            ids[x] = _safe_id(x, used)
        return ids[x]

    def add(el, kind, parent=None):
        emb, doc = payload(el)
        d = {"id": nid(el.get("id")), "kind": kind, "name": el.get("name") or kind}
        if doc:
            d["description"] = doc
        if parent:
            d["parent"] = parent
        elements.append(merge_embedded(d, emb, label_unchanged=bool(emb) and emb.get("name") == d["name"]))

    proc_pool = {}
    for p in root.iter(BNS + "participant"):
        if p.get("processRef"):
            if p.get("id") == "arch-main":
                proc_pool[p.get("processRef")] = None   # the implicit participant this tool adds
                continue
            add(p, "pool")
            proc_pool[p.get("processRef")] = nid(p.get("id"))
        else:
            add(p, "system")
    lane_of = {}
    for proc in root.iter(BNS + "process"):
        pool = proc_pool.get(proc.get("id"))
        for ln in proc.iter(BNS + "lane"):
            add(ln, "lane", pool)
            for ref in ln.findall(BNS + "flowNodeRef"):
                lane_of[(ref.text or "").strip()] = nid(ln.get("id"))
        for el in proc:
            tag = _ns_local(el.tag)
            if tag in BPMN_KIND:
                data_ = BPMN_KIND[tag] in BPMN_DATA  # stores belong to a process, not visually to its pool
                add(el, BPMN_KIND[tag], lane_of.get(el.get("id")) if data_ else lane_of.get(el.get("id"), pool))
                for a in el.findall(BNS + "dataOutputAssociation"):
                    t = (a.findtext(BNS + "targetRef") or "").strip()
                    rels.append((a, el.get("id"), t, "data"))
                for a in el.findall(BNS + "dataInputAssociation"):
                    s = (a.findtext(BNS + "sourceRef") or "").strip()
                    rels.append((a, s, el.get("id"), "data"))
            elif tag == "sequenceFlow":
                rels.append((el, el.get("sourceRef"), el.get("targetRef"), "sync"))
            elif tag not in ("laneSet", "documentation", "extensionElements", "association", "textAnnotation",
                             "dataObject", "ioSpecification", "property"):
                warnings.append(f"BPMN {tag} '{el.get('name') or el.get('id')}' not imported")
    for mf in root.iter(BNS + "messageFlow"):
        rels.append((mf, mf.get("sourceRef"), mf.get("targetRef"), "async"))
    relations = []
    for el, s, t, inter in rels:
        if s not in ids or t not in ids:
            warnings.append(f"flow {el.get('id')} references an unknown element; skipped")
            continue
        emb, _doc = payload(el)
        name = el.get("name") or _doc
        d = {"from": ids[s], "to": ids[t], "label": name or ("data" if inter == "data" else "then")}
        if inter != "sync":
            d["interaction"] = inter
        relations.append(merge_embedded(d, emb, label_unchanged=bool(emb) and " ".join(_expected_rel_lines(emb)) == name))
    hdr, _ = payload(root)
    data = dict(hdr or {})
    if not data.get("title"):
        dia = next(root.iter("{" + BPMN_NS["bpmndi"] + "}BPMNDiagram"), None)
        data["title"] = (dia.get("name") if dia is not None else "") or "Imported BPMN process"
    data.setdefault("level", "process")
    data.update(elements=elements, relations=relations)
    if warnings:
        data["_warnings"] = warnings
    return data


IMPORTERS = {".drawio": import_drawio, ".xml": import_drawio, ".excalidraw": import_excalidraw,
             ".tldr": import_tldraw, ".mmd": import_mermaid, ".mermaid": import_mermaid, ".bpmn": import_bpmn}


def _drawio_from_png(data: bytes) -> str:
    """Editable .drawio.png: the diagram is a zTXt/tEXt chunk keyed 'mxGraphModel' (URI-encoded XML)."""
    import struct
    pos = 8
    while pos + 8 <= len(data):
        ln, typ = struct.unpack(">I4s", data[pos:pos + 8])
        body = data[pos + 8:pos + 8 + ln]
        if typ in (b"zTXt", b"tEXt") and body.startswith(b"mxGraphModel\x00"):
            payload = body[len(b"mxGraphModel\x00"):]
            text = zlib.decompress(payload[1:]).decode("utf-8") if typ == b"zTXt" else payload.decode("latin-1")
            return urllib.parse.unquote(text)
        pos += 12 + ln
    raise ModelError("no embedded draw.io diagram in this PNG (export with 'Include a copy of my diagram')")


def import_file(path: Path, page=None) -> dict:
    name = path.name.lower()
    if name.endswith(".drawio.svg") or name.endswith(".dio.svg"):
        svg = ET.fromstring(path.read_text(encoding="utf-8"))
        content = svg.get("content")
        if not content:
            raise ModelError("this SVG carries no draw.io diagram (export with 'Include a copy of my diagram')")
        return import_drawio(content, page)
    if name.endswith(".drawio.png") or name.endswith(".dio.png"):
        return import_drawio(_drawio_from_png(path.read_bytes()), page)
    fn = IMPORTERS.get(path.suffix.lower())
    if not fn:
        raise ModelError(f"no importer for {path.suffix} (supported: {', '.join(IMPORTERS)}, .drawio.svg, .drawio.png)")
    text = path.read_text(encoding="utf-8")
    if fn is import_drawio:  # .xml is shared: sniff ArchiMate Open Exchange and BPMN before draw.io
        head = text[:2000]
        if AM_NS in head and "<model" in head:
            return import_archimate(text)
        if BPMN_NS["bpmn"] in head and "definitions" in head:
            return import_bpmn(text)
    return fn(text, page) if fn is import_drawio else fn(text)


# --------------------------------------------------------------------------------------
# 7. CLI
# --------------------------------------------------------------------------------------

def _load(path: str) -> Model:
    p = Path(path)
    if not p.is_file():
        raise FileNotFoundError(path)
    raw = load_model_file(p)
    model, problems = parse_model(raw)
    if problems:
        raise ModelError("\n".join(problems))
    return model


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="archdiagram", description=__doc__.split("\n\n")[0])
    ap.add_argument("--version", action="version", version=__version__)
    sub = ap.add_subparsers(dest="cmd", required=True)
    v = sub.add_parser("validate", help="validate a model; print quality warnings")
    v.add_argument("model")
    v.add_argument("--strict", action="store_true", help="exit 1 on quality warnings too")
    v.add_argument("--json", action="store_true")
    r = sub.add_parser("render", help="emit one or more formats")
    r.add_argument("model")
    r.add_argument("--to", default="mermaid,drawio,excalidraw,tldraw,describe",
                   help=f"comma list or 'all': {','.join(EMITTERS)}")
    r.add_argument("-o", "--out", default=".", help="output directory")
    r.add_argument("--name", help="base file name (default: model file stem)")
    r.add_argument("--stdout", action="store_true", help="print a single format to stdout")
    r.add_argument("--no-icons", action="store_true", help="do not embed icon SVGs (Excalidraw/tldraw/D2 fall back to boxes)")
    r.add_argument("--offline", action="store_true", help="use only the icon cache (scripts/icons.py fetch)")
    r.add_argument("--mermaid-icons", action="store_true",
                   help="Mermaid flowchart icon shapes (needs registered packs: not on GitHub/GitLab)")
    r.add_argument("--mermaid-layout", choices=["dagre", "elk"], default="dagre")
    d = sub.add_parser("describe", help="print the accessible long description")
    d.add_argument("model")
    i = sub.add_parser("import", help="convert drawio/excalidraw/tldraw/mermaid-flowchart to a model")
    i.add_argument("file")
    i.add_argument("-o", "--out", help="write model JSON here (default stdout)")
    i.add_argument("--page", help="draw.io page to import (1-based index or name; default: first)")
    sub.add_parser("formats", help="list output formats")
    args = ap.parse_args(argv)
    try:
        if args.cmd == "formats":
            for k, (_, ext) in EMITTERS.items():
                print(f"{k:14s} {ext}")
            return 0
        if args.cmd == "validate":
            p = Path(args.model)
            if not p.is_file():
                print(f"error: {args.model}: no such file", file=sys.stderr)
                return 2
            model, problems = parse_model(load_model_file(p))
            warnings = [] if problems else semantic_warnings(model)
            if args.json:
                print(json.dumps({"errors": problems, "warnings": warnings}, indent=2))
            else:
                for x in problems:
                    print(f"ERROR   {x}")
                for x in warnings:
                    print(f"WARN    {x}")
                if not problems and not warnings:
                    print("ok")
            return 1 if problems or (args.strict and warnings) else 0
        if args.cmd == "describe":
            sys.stdout.write(emit_describe(_load(args.model)))
            return 0
        if args.cmd == "render":
            model = _load(args.model)
            fmts = list(EMITTERS) if args.to == "all" else [f.strip() for f in args.to.split(",") if f.strip()]
            bad = [f for f in fmts if f not in EMITTERS]
            if bad:
                print(f"error: unknown format(s): {', '.join(bad)}", file=sys.stderr)
                return 2
            ICON_OPTS.update(embed=not args.no_icons, network=not args.offline, mermaid=args.mermaid_icons)
            MERMAID_LAYOUT[0] = args.mermaid_layout
            icon_svg.cache_clear()
            boxes = layout(model)
            if not args.stdout and not args.no_icons and "d2" in fmts:
                # D2 references icons by path: materialise the SVGs next to the .d2 file
                idir = Path(args.out) / "icons"
                for e in model.elements:
                    for ref in ([e.icon] if e.icon else []):
                        if ref in ICON_OPTS["files"] or icon_info(ref) is None:
                            continue
                        try:
                            svg = _icons.svg_for(ref, allow_network=not args.offline)
                        except Exception:  # noqa: BLE001
                            continue
                        idir.mkdir(parents=True, exist_ok=True)
                        fn = re.sub(r"[^A-Za-z0-9]+", "-", ref).strip("-") + ".svg"
                        (idir / fn).write_text(svg, encoding="utf-8")
                        ICON_OPTS["files"][ref] = f"icons/{fn}"
            if args.stdout:
                if len(fmts) != 1:
                    print("error: --stdout takes exactly one format", file=sys.stderr)
                    return 2
                sys.stdout.write(EMITTERS[fmts[0]][0](model, boxes))
                return 0
            out = Path(args.out)
            out.mkdir(parents=True, exist_ok=True)
            stem = args.name or Path(args.model).name.split(".")[0]
            rc = 0
            for f in fmts:
                fn, ext = EMITTERS[f]
                try:
                    text = fn(model, boxes)
                except ModelError as exc:
                    print(f"skip    {f}: {exc}", file=sys.stderr)
                    if args.to != "all":  # 'all' = every format that can express this model
                        rc = 1
                    continue
                target = out / (stem + ext)
                target.write_text(text, encoding="utf-8")
                print(f"wrote   {target}")
            return rc
        if args.cmd == "import":
            data = import_file(Path(args.file), page=args.page)
            for w_ in data.pop("_warnings", []):
                print(f"warn    {w_}", file=sys.stderr)
            untyped = [e["name"] for e in data["elements"] if e.pop("_untyped", False)]
            if untyped:
                print(f"note    {len(untyped)} element(s) had no [Type] in their label; kind guessed: "
                      f"{', '.join(untyped[:8])}{'…' if len(untyped) > 8 else ''}", file=sys.stderr)
            text = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
            if args.out:
                Path(args.out).write_text(text, encoding="utf-8")
                print(f"wrote   {args.out}")
            else:
                sys.stdout.write(text)
            return 0
    except FileNotFoundError as exc:
        print(f"error: {exc}: no such file", file=sys.stderr)
        return 2
    except (ModelError, json.JSONDecodeError, ET.ParseError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    except BrokenPipeError:  # pragma: no cover
        return 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
