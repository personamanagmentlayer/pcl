"""Tests for scripts/archdiagram.py — the model → every-tool generator.

Every regression found while building the skill has a test here: id collisions between relations
and elements (draw.io silently dropped the cell), Mermaid/DOT reserved words, parallel edges drawn on
top of each other, fan-in labels stacked on one segment, and import fidelity per format.
No network: icons are disabled or served from a temporary cache.
"""

import json
import os
import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "archdiagram.py"
EXAMPLES = sorted((ROOT / "assets" / "examples").glob("*.json"))
sys.path.insert(0, str(ROOT / "scripts"))
import archdiagram as ad  # noqa: E402


def run(*args, env=None):
    e = dict(os.environ, ARCHDIAGRAM_ICON_CACHE=str(ROOT / "tests" / ".no-cache"))
    e.update(env or {})
    return subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True, env=e)


def model_of(path):
    m, problems = ad.parse_model(json.loads(Path(path).read_text(encoding="utf-8")))
    assert not problems, problems
    return m


@pytest.fixture(autouse=True)
def no_icon_network(monkeypatch):
    monkeypatch.setitem(ad.ICON_OPTS, "network", False)
    monkeypatch.setitem(ad.ICON_OPTS, "embed", False)
    ad.icon_svg.cache_clear()
    yield
    ad.icon_svg.cache_clear()


# ---- model ----------------------------------------------------------------------------------

@pytest.mark.parametrize("path", EXAMPLES, ids=lambda p: p.stem)
def test_examples_validate(path):
    r = run("validate", str(path))
    assert r.returncode == 0, r.stdout + r.stderr


def test_invalid_model_reports_every_problem(tmp_path):
    bad = {"elements": [{"id": "a", "kind": "container", "name": "A", "parent": "nope"},
                        {"id": "a", "kind": "blob", "name": ""},
                        {"id": "x", "kind": "service", "name": "X", "icon": "aws/lambdaa"}],
           "relations": [{"from": "a", "to": "ghost", "label": "x", "interaction": "maybe"}],
           "level": "galaxy", "direction": "UP"}
    p = tmp_path / "bad.json"
    p.write_text(json.dumps(bad))
    r = run("validate", str(p))
    assert r.returncode == 1
    for needle in ("title is required", "duplicate id", "unknown kind", "name is required", "parent 'nope'",
                   "'ghost' does not exist", "interaction 'maybe'", "level 'galaxy'", "direction 'UP'",
                   "unknown icon 'aws/lambdaa'", "aws/lambda"):
        assert needle in r.stdout, needle


def test_containment_cycle_is_an_error():
    m, problems = ad.parse_model({"title": "t", "elements": [
        {"id": "a", "kind": "group", "name": "A", "parent": "b"},
        {"id": "b", "kind": "group", "name": "B", "parent": "a"}]})
    assert any("cycle" in p for p in problems)


def test_quality_warnings():
    m, _ = ad.parse_model({"title": "t", "level": "container", "elements": [
        {"id": "a", "kind": "container", "name": "A"}, {"id": "b", "kind": "container", "name": "B"},
        {"id": "c", "kind": "container", "name": "C"}],
        "relations": [{"from": "a", "to": "b", "label": "uses"}]})
    w = "\n".join(ad.semantic_warnings(m))
    assert "generic" in w and "no relationship" in w and "no technology" in w and "D1" in w and "D9" in w


def test_strict_turns_warnings_into_failure(tmp_path):
    p = tmp_path / "m.json"
    p.write_text(json.dumps({"title": "t", "elements": [{"id": "a", "kind": "person", "name": "A"}]}))
    assert run("validate", str(p)).returncode == 0
    assert run("validate", str(p), "--strict").returncode == 1


# ---- rendering ------------------------------------------------------------------------------

@pytest.mark.parametrize("path", EXAMPLES, ids=lambda p: p.stem)
def test_render_all_is_deterministic(path, tmp_path):
    a, b = tmp_path / "a", tmp_path / "b"
    for out in (a, b):
        r = run("render", str(path), "--to", "all", "-o", str(out), "--name", "d", "--no-icons", "--offline")
        assert r.returncode == 0, r.stderr
    files = sorted(p.name for p in a.iterdir() if p.is_file())
    assert len(files) >= 12
    for f in files:
        assert (a / f).read_bytes() == (b / f).read_bytes(), f


def _drawio_cells(text):
    root = ET.fromstring(text).find(".//root")
    cells = []
    for node in root:
        if node.tag == "object":
            inner = node.find("mxCell")
            d = dict(inner.attrib)
            d["id"] = node.get("id")
            d["_geo"] = inner.find("mxGeometry")
        else:
            d = dict(node.attrib)
            d["_geo"] = node.find("mxGeometry")
        cells.append(d)
    return cells


@pytest.mark.parametrize("path", EXAMPLES, ids=lambda p: p.stem)
def test_drawio_integrity(path):
    m = model_of(path)
    cells = _drawio_cells(ad.emit_drawio(m))
    ids = [c["id"] for c in cells]
    assert len(ids) == len(set(ids)), "duplicate draw.io ids"
    assert "0" in ids and "1" in ids
    for c in cells:
        if c.get("parent"):
            assert c["parent"] in ids
        if c.get("edge") == "1":
            assert c["_geo"] is not None
            for k in ("source", "target"):
                if c.get(k):
                    assert c[k] in ids


def test_generated_ids_never_collide_with_model_ids():
    """Regression: relation id 'r2' overwrote element 'r2' (Cloudflare R2) and draw.io dropped it."""
    names = ["r1", "r2", "title", "legend", "lg0", "lg_0", "arch_title"]
    raw = {"title": "t", "elements": [{"id": n, "kind": "container", "name": n.upper(), "technology": "x"}
                                      for n in names],
           "relations": [{"from": names[i], "to": names[i + 1], "label": "Sends", "technology": "HTTPS"}
                         for i in range(len(names) - 1)]}
    m, problems = ad.parse_model(raw)
    assert not problems
    ids = [c["id"] for c in _drawio_cells(ad.emit_drawio(m))]
    assert len(ids) == len(set(ids))
    ex = json.loads(ad.emit_excalidraw(m))["elements"]
    assert len({e["id"] for e in ex}) == len(ex)
    tl = json.loads(ad.emit_tldraw(m))["records"]
    assert len({r["id"] for r in tl}) == len(tl)


@pytest.mark.parametrize("path", EXAMPLES, ids=lambda p: p.stem)
def test_excalidraw_bindings_are_two_sided(path):
    els = json.loads(ad.emit_excalidraw(model_of(path)))["elements"]
    by = {e["id"]: e for e in els}
    for e in els:
        for k in ("startBinding", "endBinding"):
            b = e.get(k)
            if b:
                assert b["elementId"] in by
                assert any(x["id"] == e["id"] for x in by[b["elementId"]]["boundElements"])
        if e.get("containerId"):
            assert e["containerId"] in by
        if e["type"] == "text":
            assert e.get("fontSize") and e.get("fontFamily")


@pytest.mark.parametrize("path", EXAMPLES, ids=lambda p: p.stem)
def test_tldraw_records(path):
    doc = json.loads(ad.emit_tldraw(model_of(path)))
    assert doc["schema"] == ad.TLDRAW_SCHEMA
    recs = doc["records"]
    ids = {r["id"] for r in recs}
    seen = set()
    for r in recs:
        if r["typeName"] == "shape":
            assert r["id"].startswith("shape:")
            assert r["parentId"] in ids
            assert (r["parentId"], r["index"]) not in seen
            seen.add((r["parentId"], r["index"]))
            for k in ("color", "labelColor"):
                if k in r["props"]:
                    assert r["props"][k] in ad.TLDRAW_COLOR.values() or r["props"][k] in ad.CATEGORY_TLDRAW
            assert "text" not in r["props"]  # tldraw >= 3.10 uses richText
        if r["typeName"] == "binding":
            assert r["fromId"] in ids and r["toId"] in ids


def test_tl_index_keys_strictly_increase():
    keys = [ad._tl_index(i) for i in range(1, 400)]
    assert keys == sorted(keys) and len(set(keys)) == len(keys)


def test_mermaid_reserved_and_escaping():
    m, _ = ad.parse_model({"title": "t", "elements": [
        {"id": "end", "kind": "container", "name": 'Say "hi" | <b>', "technology": "Go"},
        {"id": "o1", "kind": "container", "name": "O", "technology": "Go"}],
        "relations": [{"from": "end", "to": "o1", "label": "Calls a|b", "technology": "HTTPS"}]})
    out = ad.emit_mermaid(m)
    assert "\n    end[" not in out and "n_end[" in out
    assert "n_o1" in out  # an id starting with o/x right after an arrow becomes a circle/cross edge
    assert "#quot;hi#quot;" in out and "#124;" in out
    assert "look: classic" in out and "accTitle" in out


def test_dot_quotes_reserved_ids():
    m, _ = ad.parse_model({"title": "t", "elements": [
        {"id": "edge", "kind": "vm", "name": "edge"}, {"id": "node", "kind": "vm", "name": "node"}],
        "relations": [{"from": "edge", "to": "node", "label": "Forwards", "technology": "HTTP"}]})
    out = ad.emit_dot(m)
    assert '"edge" -> "node"' in out and '"edge" [label=' in out


def test_layout_containment_and_no_sibling_overlap():
    for path in EXAMPLES:
        m = model_of(path)
        boxes = ad.layout(m)
        for e in m.elements:
            b = boxes[e.id]
            if e.parent:
                p = boxes[e.parent]
                assert p.x <= b.x and p.y <= b.y and b.x + b.w <= p.x + p.w + 0.5 and b.y + b.h <= p.y + p.h + 0.5, e.id
        for e in m.elements:
            sibs = [o for o in m.elements if o.parent == e.parent and o.id != e.id]
            a = boxes[e.id]
            for o in sibs:
                b = boxes[o.id]
                overlap = a.x < b.x + b.w and b.x < a.x + a.w and a.y < b.y + b.h and b.y < a.y + a.h
                assert not overlap, (path.stem, e.id, o.id)


def test_routes_avoid_unrelated_boxes():
    for path in EXAMPLES:
        m = model_of(path)
        boxes = ad.layout(m)
        for r in m.relations:
            pts = ad.route(m, boxes, r)
            obstacles = [boxes[e.id] for e in m.leaves() if e.id not in (r.source, r.target)]
            for p, q in zip(pts, pts[1:]):
                for o in obstacles:
                    assert not ad._seg_hits_box(p, q, o, pad=0), (path.stem, r.source, r.target)


def test_parallel_edges_do_not_share_a_path():
    m, _ = ad.parse_model({"title": "t", "elements": [
        {"id": "a", "kind": "container", "name": "A", "technology": "x"},
        {"id": "b", "kind": "container", "name": "B", "technology": "x"}],
        "relations": [{"from": "a", "to": "b", "label": "Primary", "technology": "HTTPS"},
                      {"from": "a", "to": "b", "label": "Fallback", "technology": "HTTPS", "interaction": "dependency"}]})
    boxes = ad.layout(m)
    p1, p2 = (ad.route(m, boxes, r) for r in m.relations)
    assert p1 != p2


def test_fan_in_labels_land_on_distinct_segments():
    m, _ = ad.parse_model({"title": "t", "elements": [
        {"id": "u", "kind": "person", "name": "U"}, {"id": "g", "kind": "system", "name": "G"},
        {"id": "w", "kind": "container", "name": "W", "technology": "x"}],
        "relations": [{"from": "u", "to": "w", "label": "Uses it", "technology": "HTTPS"},
                      {"from": "g", "to": "w", "label": "Deploys", "technology": "Git"}]})
    boxes = ad.layout(m)
    pos = [ad.label_position(ad.route(m, boxes, r), ad.label_end(m, r))[:2] for r in m.relations]
    assert abs(pos[0][1] - pos[1][1]) > 20 or abs(pos[0][0] - pos[1][0]) > 60


def test_c4_emitters_refuse_dfd_kinds():
    m, _ = ad.parse_model({"title": "t", "elements": [{"id": "p", "kind": "process", "name": "P"}]})
    with pytest.raises(ad.ModelError):
        ad.emit_plantuml(m)


def test_structurizr_requires_containers_in_systems():
    m, _ = ad.parse_model({"title": "t", "level": "container",
                           "elements": [{"id": "c", "kind": "container", "name": "C", "technology": "x"},
                                        {"id": "d", "kind": "container", "name": "D", "technology": "x",
                                         "parent": "c"}]})
    with pytest.raises(ad.ModelError):
        ad.emit_structurizr(m)


def test_nwdiag_needs_networks_and_groups_one_member_per_line():
    pre = model_of(ROOT / "assets" / "examples" / "preprod-network.json")
    out = ad.emit_nwdiag(pre)
    assert 'address = "172.20.8.0/24"' in out
    # PlantUML 1.2026.9 refuses `nwdiag {` inside @startuml (verified); the dedicated block works in old and new
    assert out.startswith("@startnwdiag\n") and out.rstrip().endswith("@endnwdiag") and "@startuml" not in out
    assert "    lb;\n    cp1;" in out
    with pytest.raises(ad.ModelError):
        ad.emit_nwdiag(model_of(ROOT / "assets" / "examples" / "shop-containers.json"))


def test_flow_matrix_and_gaps():
    m, _ = ad.parse_model({"title": "t", "elements": [
        {"id": "dmz", "kind": "zone", "name": "DMZ"}, {"id": "lan", "kind": "network", "name": "LAN", "cidr": "10.0.0.0/24"},
        {"id": "proxy", "kind": "gateway", "name": "Proxy", "parent": "dmz", "ip": "203.0.113.5"},
        {"id": "app", "kind": "server", "name": "App", "parent": "lan", "ip": "10.0.0.5"}],
        "relations": [{"from": "proxy", "to": "app", "label": "Forwards", "technology": "HTTP", "encrypted": False},
                      {"from": "app", "to": "proxy", "label": "Egress", "technology": "HTTPS", "port": "3128"}]})
    out = ad.emit_flows(m)
    assert "| 1 | Proxy | 203.0.113.5 | DMZ | App | 10.0.0.5 | LAN (10.0.0.0/24) | HTTP |  | NO (plaintext)" in out
    assert "crosses zones without a port" in out and "crosses zones in plaintext" in out
    assert "yes (by protocol)" in out
    assert ad.emit_flows_csv(m).splitlines()[0].startswith("#,Source,Source address")


def test_sequence_emitters_follow_steps():
    m = model_of(ROOT / "assets" / "examples" / "rag-aws.json")
    seq = ad.emit_mermaid_seq(m)
    i3, i4 = seq.index("Retrieve relevant passages"), seq.index("Generate the answer")
    assert i3 < i4 and "autonumber" in seq
    assert "@startuml" in ad.emit_plantuml_seq(m)


def test_describe_is_a_complete_text_equivalent():
    m = model_of(ROOT / "assets" / "examples" / "shop-containers.json")
    text = ad.emit_describe(m)
    for e in m.elements:
        assert e.name in text
    assert text.count("→") == len(m.relations)


def test_icons_in_drawio_and_legend():
    m = model_of(ROOT / "assets" / "examples" / "rag-aws.json")
    out = ad.emit_drawio(m)
    assert "resIcon=mxgraph.aws4.lambda" in out
    assert "grIcon=mxgraph.aws4.group_aws_cloud_alt" in out  # official AWS Cloud container
    labels = [t for k, t in ad.legend_entries(m)]
    assert "AWS Lambda" in labels and any("AWS Cloud" in t for t in labels)


def test_badges_on_groups():
    m = model_of(ROOT / "assets" / "examples" / "azure-ebs-network.json")
    out = ad.emit_drawio(m)
    assert out.count("Network_Security_Groups.svg") >= 4  # 4 subnets + legend


def test_layout_balanced_is_valid_and_less_wide():
    raw = json.loads((ROOT / "assets" / "examples" / "azure-ebs-network.json").read_text())
    raw["layout"] = "uniform"
    m_u, _ = ad.parse_model(raw)
    raw["layout"] = "balanced"
    m_b, _ = ad.parse_model(raw)
    wu, hu = ad.canvas_size(ad.layout(m_u))
    wb, hb = ad.canvas_size(ad.layout(m_b))
    assert abs((wb / hb) - 1.6) < abs((wu / hu) - 1.6)


# ---- import round-trips --------------------------------------------------------------------

@pytest.mark.parametrize("fmt,emit,imp", [
    ("drawio", ad.emit_drawio, ad.import_drawio),
    ("excalidraw", ad.emit_excalidraw, ad.import_excalidraw),
    ("tldraw", ad.emit_tldraw, ad.import_tldraw),
    ("mermaid", ad.emit_mermaid, ad.import_mermaid),
])
@pytest.mark.parametrize("path", EXAMPLES, ids=lambda p: p.stem)
def test_round_trip(fmt, emit, imp, path):
    m = model_of(path)
    data = imp(emit(m))
    names = {e["name"] for e in data["elements"]}
    assert {e.name for e in m.elements} <= names, fmt
    got = {(r["from"], r["to"], r["label"]) for r in data["relations"]}
    idx = {e.name: e for e in m.elements}
    byid_new = {e["id"]: e["name"] for e in data["elements"]}
    want = {(m.by_id()[r.source].name, m.by_id()[r.target].name) for r in m.relations}
    have = {(byid_new[a], byid_new[b]) for a, b, _ in got}
    assert want <= have, fmt
    kinds = {e["name"]: e["kind"] for e in data["elements"]}
    for e in m.elements:
        if not m.is_container(e.id):
            assert kinds[e.name] == e.kind, (fmt, e.name)
    assert idx


def test_import_cli_strips_internal_keys(tmp_path):
    src = tmp_path / "x.mmd"
    src.write_text("flowchart LR\n  a[Alpha] --> b[Beta]\n")
    out = tmp_path / "m.json"
    r = run("import", str(src), "-o", str(out))
    assert r.returncode == 0 and "kind guessed" in r.stderr
    assert "_untyped" not in out.read_text()


def test_import_compressed_drawio():
    import base64
    import urllib.parse
    import zlib
    inner = ('<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>'
             '<mxCell id="a" value="API&lt;br&gt;[Container: Go]" vertex="1" parent="1"><mxGeometry as="geometry"/></mxCell>'
             '</root></mxGraphModel>')
    c = zlib.compressobj(9, zlib.DEFLATED, -15)
    data = base64.b64encode(c.compress(urllib.parse.quote(inner, safe="~()*!.'-_").encode()) + c.flush()).decode()
    doc = f'<mxfile><diagram id="d" name="P">{data}</diagram></mxfile>'
    m = ad.import_drawio(doc)
    assert m["elements"][0]["name"] == "API" and m["elements"][0]["technology"] == "Go"


# ---- CLI contract ---------------------------------------------------------------------------

def test_cli_exit_codes(tmp_path):
    assert run("validate", str(tmp_path / "missing.json")).returncode == 2
    assert run("render", str(EXAMPLES[0]), "--to", "nope").returncode == 2
    assert run("formats").returncode == 0
    bad = tmp_path / "bad.json"
    bad.write_text("{not json")
    assert run("validate", str(bad)).returncode in (1, 2)
    r = run("render", str(ROOT / "assets/examples/shop-containers.json"), "--to", "nwdiag", "-o", str(tmp_path))
    assert r.returncode == 1 and "skip" in r.stderr  # explicitly requested and impossible -> failure
    r = run("render", str(ROOT / "assets/examples/shop-containers.json"), "--to", "all", "-o", str(tmp_path),
            "--no-icons")
    assert r.returncode == 0  # 'all' = every format that can express the model


def test_stdout_single_format():
    r = run("render", str(EXAMPLES[0]), "--to", "describe", "--stdout", "--no-icons")
    assert r.returncode == 0 and r.stdout.startswith("# ")
    assert run("render", str(EXAMPLES[0]), "--to", "describe,mermaid", "--stdout").returncode == 2


# ---- regressions from the independent review -------------------------------------------------

NASTY = {"title": "Shop: view #1 | test", "question": "What | runs ||| where?", "level": "container",
         "elements": [{"id": "label", "kind": "person", "name": "User's \"name\" <x> & y"},
                      {"id": "style", "kind": "system", "name": "Sys"},
                      {"id": "title", "kind": "container", "name": "API", "technology": "Go", "parent": "style",
                       "url": "https://wiki/p?a=1;b=2#sec"},
                      {"id": "participant", "kind": "database", "name": "DB\nline2", "technology": "Postgres' wire",
                       "parent": "style"},
                      {"id": "group", "kind": "queue", "name": "Q", "technology": "Kafka", "parent": "style"},
                      {"id": "fw", "kind": "firewall", "name": "FW"}],
         "relations": [{"from": "label", "to": "title", "label": "Uses | it\nnow", "technology": "Postgres' wire",
                        "port": "443"},
                       {"from": "title", "to": "participant", "label": "Reads", "technology": "SQL"},
                       {"from": "title", "to": "title", "label": "Retries", "technology": "in-process"},
                       {"from": "title", "to": "group", "label": "Publishes", "technology": "Kafka",
                        "interaction": "async"},
                       {"from": "style", "to": "title", "label": "Contains", "technology": "x"},
                       {"from": "fw", "to": "title", "label": "Filters", "technology": "TCP"}]}


def test_torture_model_every_emitter_and_targets():
    m, problems = ad.parse_model(NASTY)
    assert not problems
    for name, (fn, _) in ad.EMITTERS.items():
        try:
            out = fn(m, ad.layout(m))
        except ad.ModelError:
            assert name in ("structurizr", "nwdiag", "bpmn"), name  # documented refusals
            continue
        assert out.strip(), name
    mm = ad.emit_mermaid(m)
    assert 'title: "Shop: view #1 | test"' in mm                      # YAML-safe frontmatter
    assert "title Shop: view  1 | test" in ad.emit_mermaid_c4(m)      # '#' removed from statement lines
    d2 = ad.emit_d2(m)
    assert '"e_label":' in d2 and '"e_style"."e_title"' in d2 and '"https://wiki/p?a=1;b=2#sec"' in d2
    assert "|||md" in d2
    lk = ad.emit_likec4(m)
    assert "e_style = system" in lk and "// not expressible in LikeC4" in lk and "Postgres’ wire" in lk
    seq = ad.emit_mermaid_seq(m)
    assert "e_participant" in seq and "e_title" in seq and "<br/>" in seq
    pseq = ad.emit_plantuml_seq(m)
    assert "as p_participant" in pseq and "\\n" not in pseq.split("@startuml")[1].split("autonumber")[1].replace(
        "\\n[", "")  # newlines in messages are flattened
    puml = ad.emit_plantuml(m)
    assert "Node(" not in puml and 'Container(fw, "FW", "Firewall"' in puml   # Node() exists only in C4_Deployment
    arch = ad.emit_mermaid_arch(m)
    assert "service e_title" in arch and "service e_group" in arch and "e_title:R --> L:e_title" not in arch


def test_case_insensitive_duplicate_ids_rejected():
    _, problems = ad.parse_model({"title": "t", "elements": [{"id": "api", "kind": "container", "name": "a"},
                                                             {"id": "API", "kind": "container", "name": "b"}]})
    assert any("only by case" in p for p in problems)


def test_structurizr_refuses_what_it_cannot_express():
    for raw in ({"title": "t", "elements": [{"id": "n", "kind": "node", "name": "N"}]},
                {"title": "t", "elements": [{"id": "s", "kind": "system", "name": "S"},
                                            {"id": "c", "kind": "container", "name": "C", "parent": "s"}],
                 "relations": [{"from": "s", "to": "c", "label": "Has"}]}):
        m, _ = ad.parse_model(raw)
        with pytest.raises(ad.ModelError):
            ad.emit_structurizr(m)


def test_empty_boundary_and_no_relations():
    m, _ = ad.parse_model({"title": "t", "elements": [{"id": "g", "kind": "group", "name": "Empty"},
                                                      {"id": "a", "kind": "person", "name": "A"}]})
    assert "Boundary(g" not in ad.emit_mermaid_c4(m)
    with pytest.raises(ad.ModelError):
        ad.emit_mermaid_seq(m)


def test_self_relation_loops_outside_the_box():
    m, _ = ad.parse_model({"title": "t", "elements": [{"id": "a", "kind": "container", "name": "A", "technology": "x"}],
                           "relations": [{"from": "a", "to": "a", "label": "Retries", "technology": "x"}]})
    boxes = ad.layout(m)
    pts = ad.route(m, boxes, m.relations[0])
    b = boxes["a"]
    assert len(pts) == 4 and all(p[0] >= b.x + b.w - 0.1 or p[1] >= b.y + b.h - 0.1 for p in pts[1:-1])


def _canon(d):
    d = dict(d)
    d.pop("_warnings", None)
    for e in d.get("elements", []):
        e.pop("_untyped", None)
    m, problems = ad.parse_model(d)
    assert not problems, problems
    out = ad.model_to_dict(m)
    out["elements"] = sorted(out["elements"], key=lambda e: e["id"])
    out["relations"] = sorted(out["relations"], key=lambda r: json.dumps(r, sort_keys=True))
    return out


@pytest.mark.parametrize("fmt,emit,imp", [
    ("drawio", ad.emit_drawio, ad.import_drawio), ("excalidraw", ad.emit_excalidraw, ad.import_excalidraw),
    ("tldraw", ad.emit_tldraw, ad.import_tldraw), ("mermaid", ad.emit_mermaid, ad.import_mermaid),
    ("archimate", ad.emit_archimate, ad.import_archimate)])
@pytest.mark.parametrize("path", EXAMPLES, ids=lambda p: p.stem)
def test_round_trip_is_lossless(fmt, emit, imp, path):
    m = model_of(path)
    assert _canon(imp(emit(m))) == _canon(ad.model_to_dict(m)), fmt


def test_edits_in_the_diagram_win_over_embedded_data():
    m = model_of(ROOT / "assets" / "examples" / "rag-aws.json")
    text = ad.emit_drawio(m).replace("&lt;b&gt;Orchestrator&lt;/b&gt;", "&lt;b&gt;Agent runtime&lt;/b&gt;")
    assert "Agent runtime" in text
    data = ad.import_drawio(text)
    el = {e["id"]: e for e in data["elements"]}["orchestrator"]
    assert el["name"] == "Agent runtime" and el["icon"] == "aws/lambda"   # edit kept, icon restored


def test_drawio_edge_label_children_pages_and_dangling_edges():
    doc = """<mxfile><diagram id="a" name="One"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
<mxCell id="x" value="Web [Container: React]" vertex="1" parent="1"><mxGeometry as="geometry"/></mxCell>
<mxCell id="y" value="API [Container: Go]" vertex="1" parent="1"><mxGeometry as="geometry"/></mxCell>
<mxCell id="e" value="" edge="1" parent="1" source="x" target="y"><mxGeometry relative="1" as="geometry"/></mxCell>
<mxCell id="l" value="Places orders" style="edgeLabel;html=1;" vertex="1" connectable="0" parent="e">
<mxGeometry x="-0.5" relative="1" as="geometry"/></mxCell>
<mxCell id="d" value="loose" edge="1" parent="1" source="x"><mxGeometry relative="1" as="geometry"/></mxCell>
</root></mxGraphModel></diagram><diagram id="b" name="Two"><mxGraphModel><root><mxCell id="0"/>
<mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>"""
    data = ad.import_drawio(doc)
    assert [e["name"] for e in data["elements"]] == ["Web", "API"]
    assert data["relations"][0]["label"] == "Places orders"
    assert any("2 pages" in w for w in data["_warnings"]) and any("not attached" in w for w in data["_warnings"])
    assert ad.import_drawio(doc, page="Two")["elements"] == []


def test_import_editable_drawio_svg(tmp_path):
    m = model_of(ROOT / "assets" / "examples" / "shop-containers.json")
    xml = ad.emit_drawio(m)
    svg = ET.Element("svg", xmlns="http://www.w3.org/2000/svg", content=xml)
    p = tmp_path / "shop.drawio.svg"
    p.write_text(ET.tostring(svg, encoding="unicode"))
    assert _canon(ad.import_file(p)) == _canon(ad.model_to_dict(m))


def test_mermaid_importer_handles_real_world_syntax():
    src = """flowchart TD
  subgraph Cloud Services
    A[Gateway] --> B(Service) --> C[(DB)]
  end
  A -- calls --> D{Router}
  B ---> E
  G & H --> B
  B -.->|events| Q[[Bus]]
  weird line here !!
"""
    d = ad.import_mermaid(src)
    names = {e["id"] for e in d["elements"]}
    assert {"A", "B", "C", "D", "E", "G", "H", "Q", "Cloud_Services"} <= names and "subgraph" not in names
    rels = {(r["from"], r["to"], r["label"]) for r in d["relations"]}
    assert {("A", "B", ""), ("B", "C", ""), ("A", "D", "calls"), ("B", "E", ""), ("G", "B", ""),
            ("H", "B", ""), ("B", "Q", "events")} <= rels
    assert any("line 9" in w for w in d["_warnings"])


def test_describe_carries_ports_encryption_and_flow_family():
    m = model_of(ROOT / "assets" / "examples" / "preprod-network.json")
    text = ad.emit_describe(m)
    assert ":8443" in text and "encrypted" in text and "ingress flow" in text
    one, _ = ad.parse_model({"title": "t", "elements": [{"id": "a", "kind": "person", "name": "A"}]})
    assert "1 element " in ad.describe_one_line(one)


BPMN_EXAMPLE = ROOT / "assets" / "examples" / "order-fulfilment-bpmn.json"


def test_bpmn_round_trip_is_lossless():
    m = model_of(BPMN_EXAMPLE)
    assert _canon(ad.import_bpmn(ad.emit_bpmn(m))) == _canon(ad.model_to_dict(m))


def test_bpmn_structure_and_refusals():
    m = model_of(BPMN_EXAMPLE)
    x = ad.emit_bpmn(m)
    assert x.count("<bpmn:lane ") == 3 and "<bpmn:exclusiveGateway" in x and x.count("<bpmn:parallelGateway") == 2
    assert "<bpmn:dataOutputAssociation" in x and "<bpmn:dataStoreReference" in x
    assert x.count("<bpmn:sequenceFlow ") == 12 and "<bpmn:messageFlow" not in x
    with pytest.raises(ad.ModelError):  # C4 container model: nothing to say in BPMN
        ad.emit_bpmn(model_of(ROOT / "assets" / "examples" / "shop-containers.json"))
    with pytest.raises(ad.ModelError):  # process kinds have no C4 meaning
        ad.emit_plantuml(m)


def test_bpmn_lanes_fill_the_pool_and_share_columns():
    m = model_of(BPMN_EXAMPLE)
    boxes = ad.layout(m)
    lanes = [boxes[i] for i in ("customer_lane", "system_lane", "warehouse_lane")]
    assert len({round(b.w) for b in lanes}) == 1 and len({round(b.x) for b in lanes}) == 1
    for a, b in zip(lanes, lanes[1:]):
        assert abs(a.y + a.h - b.y) < 0.5           # stacked, adjoining
    # one global column per rank: the parallel branches line up across lanes
    assert abs(boxes["invoice"].cx - boxes["pick"].cx) < 0.5


def test_gateway_and_event_edges_attach_at_the_vertex():
    m = model_of(BPMN_EXAMPLE)
    boxes = ad.layout(m)
    for r in m.relations:
        pts = ad.route(m, boxes, r)
        for end, eid in ((pts[0], r.source), (pts[-1], r.target)):
            if ad.KINDS[m.by_id()[eid].kind][1] in ("circle", "diamond"):
                b = boxes[eid]
                assert abs(end[0] - b.cx) < 0.5 or abs(end[1] - b.cy) < 0.5, (r.id, eid, end)


def test_archimate_relationships_are_all_valid_per_archi():
    for path in EXAMPLES:
        m = model_of(path)
        x = ET.fromstring(ad.emit_archimate(m))
        NS, XT = "{%s}" % ad.AM_NS, "{http://www.w3.org/2001/XMLSchema-instance}type"
        typ = {e.get("identifier"): e.get(XT) for e in x.iter(NS + "element")}
        for r in x.iter(NS + "relationship"):
            k = r.get(XT)
            assert k in ad.archimate_allowed(typ[r.get("source")], typ[r.get("target")]), (path.stem, k, r.attrib)


def test_import_sniffs_xml_flavours(tmp_path):
    m = model_of(BPMN_EXAMPLE)
    (tmp_path / "a.archimate.xml").write_text(ad.emit_archimate(m))
    (tmp_path / "b.xml").write_text(ad.emit_bpmn(m))
    assert ad.import_file(tmp_path / "a.archimate.xml")["elements"]
    assert ad.import_file(tmp_path / "b.xml")["level"] == "process"
