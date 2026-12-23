"""Tests for scripts/icons.py and the bundled icon data. No network: a temporary cache is used."""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "icons.py"
sys.path.insert(0, str(ROOT / "scripts"))
import icons  # noqa: E402


@pytest.fixture()
def cache(tmp_path, monkeypatch):
    monkeypatch.setenv("ARCHDIAGRAM_ICON_CACHE", str(tmp_path))
    return tmp_path


def test_catalog_shape():
    cat = icons.catalog()
    ids = [e["id"] for e in cat["icons"]]
    assert len(ids) == len(set(ids)) >= 200
    for e in cat["icons"]:
        assert e["provider"] and e["label"] and e["kind"]
        assert e.get("drawio") or e.get("drawio_lookup") or e.get("iconify"), e["id"]


def test_catalog_drawio_names_exist_in_the_shape_index():
    styles = "\n".join(o[3] for o in icons.index())
    import re
    for e in icons.catalog()["icons"]:
        st = e.get("drawio") or ""
        for m in re.finditer(r"resIcon=mxgraph\.aws4\.(\w+)", st):
            assert f"resIcon=mxgraph.aws4.{m.group(1)};" in styles, e["id"]
        for m in re.finditer(r"image=(img/lib/azure2/[^;]+)", st):
            assert m.group(1) in styles, e["id"]
        for m in re.finditer(r"prIcon=(\w+)", st):
            assert f"prIcon={m.group(1)}" in styles, e["id"]
        if e.get("drawio_lookup"):
            assert icons._index_style(e["drawio_lookup"]["lib"], e["drawio_lookup"]["title"]), e["id"]


def test_index_covers_the_main_libraries():
    libs = {o[0] for o in icons.index()}
    for lib in ("AWS4", "Azure2", "GCPIcons", "Kubernetes", "Cisco19", "C4", "DFD", "ThreatModeling", "Archimate4"):
        assert lib in libs
    assert len(icons.index()) > 8000


def test_search_ranks_catalog_first():
    res = icons.search("lambda")
    assert res[0]["id"] == "aws/lambda"
    res = icons.search("firewall", lib="Cisco19")
    assert all(r["library"] == "Cisco19" for r in res) and res


def test_resolve_forms():
    assert "resIcon=mxgraph.aws4.lambda" in icons.resolve("aws/lambda")["drawio"]
    assert icons.resolve("gcp/cloud-run")["drawio"].count("image=data:image/svg+xml,") == 1
    assert icons.resolve("drawio:Cisco19:Firewall")["drawio"]
    assert icons.resolve("iconify:logos:go")["iconify"] == "logos:go"
    assert icons.resolve("https://example.org/x.svg")["svg"]["url"].endswith("x.svg")
    with pytest.raises(icons.IconError) as exc:
        icons.resolve("aws/lamda")
    assert "aws/lambda" in str(exc.value)


def test_gcp_svg_decodes_offline(cache):
    svg = icons.svg_for("gcp/bigquery", allow_network=False)
    assert "<svg" in svg


def test_iconify_svg_with_aliases_from_cached_pack(cache):
    pack = {"prefix": "t", "width": 24, "height": 24,
            "icons": {"box": {"body": '<path d="M0 0h24v24H0z"/>'}},
            "aliases": {"box-flipped": {"parent": "box", "hFlip": True}}}
    (cache / "packs").mkdir()
    (cache / "packs" / "t.json").write_text(json.dumps(pack))
    svg = icons.iconify_svg("t:box-flipped", allow_network=False)
    assert 'viewBox="0 0 24 24"' in svg and "scale(-1 1)" in svg
    with pytest.raises(icons.IconError):
        icons.iconify_svg("t:missing", allow_network=False)


def test_offline_without_cache_is_a_clean_error(cache):
    with pytest.raises(icons.IconError):
        icons.svg_for("aws/lambda", allow_network=False)


def test_cli(cache):
    env = dict(os.environ, ARCHDIAGRAM_ICON_CACHE=str(cache))

    def run(*a):
        return subprocess.run([sys.executable, str(SCRIPT), *a], capture_output=True, text=True, env=env)
    assert run("search", "nat", "gateway").returncode == 0
    assert run("search", "zzzzqqq").returncode == 1
    assert "mxgraph.aws4" in run("style", "aws/s3").stdout
    assert run("show", "nope/nope").returncode == 1
    r = run("verify", "--offline")
    assert r.returncode == 0 and "skipped" in r.stdout
    assert run("list", "--provider", "azure").stdout.count("azure/") >= 30
