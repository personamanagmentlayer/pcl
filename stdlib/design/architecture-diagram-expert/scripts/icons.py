#!/usr/bin/env python3
"""icons — find, resolve and fetch architecture icons for every diagram tool.

Two bundled data sets (assets/icons/):

  catalog.json           217 canonical icons (aws/…, azure/…, gcp/…, k8s/…, net/…, tech/…) mapped to
                         draw.io styles, Iconify ids (Mermaid), LikeC4 icons, Structurizr theme tags and
                         an SVG source (for Excalidraw, tldraw, D2). Every mapping was verified against
                         its real source when the catalog was built.
  drawio-shapes.json.gz  8,619 shapes indexed from draw.io 32.5.5's own sidebar code (35 libraries:
                         AWS4, Azure2, GCP2/GCP3/GCPIcons, Kubernetes, Cisco19, Network/Network2,
                         AlibabaCloud, IBM, Office, C4, DFD, ThreatModeling, ArchiMate3/4, BPMN2, EIP…)
                         — the exact style string draw.io itself inserts.

  icons.py search WORDS... [--lib AWS4] [--limit 20] [--json]   search catalog + draw.io index
  icons.py show ID                                              every tool mapping of one icon
  icons.py style ID|WORDS                                       draw.io style string
  icons.py svg ID [-o FILE]                                     the SVG (fetches + caches if needed)
  icons.py fetch [--provider aws,azure,...] [--all]             pre-fill the offline cache
  icons.py verify                                               re-check catalog names against the packs
  icons.py list [--provider aws]                                list canonical ids

Icon references accepted everywhere (model 'icon' field):
  aws/lambda          canonical id from the catalog
  drawio:<style>      a literal draw.io style (escape hatch for any of the 8,619 indexed shapes)
  iconify:logos:go    any Iconify icon (Mermaid packs; SVG fetched from the pack JSON)
  https://…/x.svg     a URL to an SVG (D2, Excalidraw, tldraw)

Cache: $ARCHDIAGRAM_ICON_CACHE or ~/.cache/archdiagram-icons. Network is only used to fill it.
Vendor terms travel with the icons: never recolour, crop, rotate or distort official cloud icons.
Exit codes: 0 ok, 1 not found / verification failed, 2 usage or network error. Standard library only.
"""

from __future__ import annotations

import argparse
import base64
import gzip
import json
import os
import re
import sys
import urllib.parse
import urllib.request
from functools import lru_cache
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CATALOG = ROOT / "assets" / "icons" / "catalog.json"
INDEX = ROOT / "assets" / "icons" / "drawio-shapes.json.gz"


def cache_dir() -> Path:
    d = Path(os.environ.get("ARCHDIAGRAM_ICON_CACHE", Path.home() / ".cache" / "archdiagram-icons"))
    return d


class IconError(Exception):
    pass


@lru_cache(maxsize=1)
def catalog() -> dict:
    return json.loads(CATALOG.read_text(encoding="utf-8"))


@lru_cache(maxsize=1)
def by_id() -> dict:
    return {e["id"]: e for e in catalog()["icons"]}


@lru_cache(maxsize=1)
def index() -> list:
    """[[library, palette, title, style, w, h], ...] — draw.io's own sidebar entries."""
    with gzip.open(INDEX, "rt", encoding="utf-8") as fh:
        return json.load(fh)


def _norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()


def search(words: str, lib: str | None = None, limit: int = 20) -> list:
    """Rank catalog entries first, then draw.io index entries, by word overlap with title/id."""
    q = _norm(words).split()
    if not q:
        return []
    out = []
    for e in catalog()["icons"]:
        hay = _norm(f"{e['id']} {e['label']} {e.get('provider', '')} {e.get('category', '')}")
        score = sum(3 if w in hay.split() else (1 if w in hay else 0) for w in q)
        if score and (not lib or lib.lower() in (e.get("provider", "").lower(), "catalog")):
            out.append((score + 2, {"source": "catalog", "id": e["id"], "title": e["label"],
                                    "library": e.get("provider")}))
    for lib_, pal, title, style, w, h in index():
        if lib and lib_.lower() != lib.lower():
            continue
        hay = _norm(f"{title} {pal} {lib_}")
        score = sum(3 if w_ in hay.split() else (1 if w_ in hay else 0) for w_ in q)
        if score >= len(q):
            out.append((score, {"source": "drawio", "id": f"drawio:{lib_}:{title}", "title": title, "library": lib_,
                                "palette": pal, "size": [w, h]}))
    out.sort(key=lambda x: (-x[0], x[1]["title"]))
    seen, res = set(), []
    for _, r in out:
        k = (r["source"], r["library"], r["title"])
        if k in seen:
            continue
        seen.add(k)
        res.append(r)
        if len(res) >= limit:
            break
    return res


def _index_style(lib: str, title: str) -> tuple | None:
    for lib_, pal, t, style, w, h in index():
        if lib_ == lib and t == title:
            return style, w, h
    return None


def resolve(ref: str) -> dict:
    """Normalise any icon reference to {'id', 'drawio', 'iconify', 'likec4', 'structurizr', 'svg', 'size', 'group'}."""
    if not ref:
        raise IconError("empty icon reference")
    if ref in by_id():
        e = dict(by_id()[ref])
        if e.get("drawio_lookup"):
            found = _index_style(e["drawio_lookup"]["lib"], e["drawio_lookup"]["title"])
            if found:
                e["drawio"] = found[0]
        return e
    if ref.startswith("drawio:"):
        body = ref[len("drawio:"):]
        m = re.match(r"^([A-Za-z0-9]+):(.+)$", body)
        if m and "=" not in body:  # drawio:<Library>:<Title> from `search`
            found = _index_style(m.group(1), m.group(2))
            if not found:
                raise IconError(f"draw.io shape {body!r} not in the index (try: icons.py search)")
            return {"id": ref, "drawio": found[0], "size": [found[1] or 64, found[2] or 64]}
        return {"id": ref, "drawio": body, "size": [64, 64]}
    if ref.startswith("iconify:"):
        ic = ref[len("iconify:"):]
        return {"id": ref, "iconify": ic, "svg": {"iconify": ic}, "size": [48, 48]}
    if ref.startswith(("http://", "https://")):
        return {"id": ref, "svg": {"url": ref}, "size": [48, 48]}
    import difflib
    close = difflib.get_close_matches(ref, list(by_id()), n=3, cutoff=0.6)
    if not close:
        close = [h["id"] for h in search(ref.replace("/", " "), limit=3) if h["source"] == "catalog"]
    hint = f" — did you mean {', '.join(close)}?" if close else ""
    raise IconError(f"unknown icon {ref!r}{hint}")


# ---- SVG retrieval ----------------------------------------------------------------------------

def _get(url: str, timeout=30) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "archdiagram-icons/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as r:  # noqa: S310 - fixed https sources
        return r.read()


def _pack(prefix: str, allow_network=True) -> dict:
    f = cache_dir() / "packs" / f"{prefix}.json"
    if f.exists():
        return json.loads(f.read_text(encoding="utf-8"))
    url = catalog()["packs"].get(prefix) or f"https://cdn.jsdelivr.net/npm/@iconify-json/{prefix}/icons.json"
    if not allow_network:
        raise IconError(f"Iconify pack {prefix!r} not cached (run: icons.py fetch)")
    data = _get(url)
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_bytes(data)
    return json.loads(data)


def iconify_svg(icon: str, allow_network=True) -> str:
    """Build a standalone SVG from an Iconify pack (resolving aliases), exactly like the Iconify API."""
    prefix, name = icon.split(":", 1)
    pack = _pack(prefix, allow_network)
    icons, aliases = pack.get("icons", {}), pack.get("aliases", {})
    seen = 0
    hflip = vflip = False
    rotate = 0
    while name not in icons and name in aliases and seen < 8:
        a = aliases[name]
        hflip ^= bool(a.get("hFlip"))
        vflip ^= bool(a.get("vFlip"))
        rotate += a.get("rotate", 0)
        name = a["parent"]
        seen += 1
    if name not in icons:
        raise IconError(f"{icon}: not in pack {prefix!r}")
    ic = icons[name]
    w = ic.get("width", pack.get("width", 16))
    h = ic.get("height", pack.get("height", 16))
    left, top = ic.get("left", pack.get("left", 0)), ic.get("top", pack.get("top", 0))
    body = ic["body"]
    tr = []
    if hflip or vflip:
        tr.append(f"translate({w if hflip else 0} {h if vflip else 0}) scale({-1 if hflip else 1} {-1 if vflip else 1})")
    if rotate % 4:
        tr.append(f"rotate({90 * (rotate % 4)} {w / 2} {h / 2})")
    if tr:
        body = f'<g transform="{" ".join(tr)}">{body}</g>'
    return (f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" '
            f'width="{w}" height="{h}" viewBox="{left} {top} {w} {h}">{body}</svg>')


def svg_for(ref: str, allow_network=True) -> str:
    e = resolve(ref)
    src = e.get("svg")
    if not src:
        raise IconError(f"{ref}: no SVG source in the catalog (draw.io-only icon)")
    if "iconify" in src:
        return iconify_svg(src["iconify"], allow_network)
    if "url" in src:
        key = re.sub(r"[^A-Za-z0-9._-]+", "_", src["url"])[-150:]
        f = cache_dir() / "svg" / key
        if f.exists():
            return f.read_text(encoding="utf-8")
        if not allow_network:
            raise IconError(f"{ref}: not cached (run: icons.py fetch)")
        data = _get(src["url"]).decode("utf-8")
        if "<svg" not in data[:2000]:
            raise IconError(f"{ref}: {src['url']} did not return an SVG")
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(data, encoding="utf-8")
        return data
    if "drawio_data" in src:
        found = _index_style(src["drawio_data"]["lib"], src["drawio_data"]["title"])
        if not found:
            raise IconError(f"{ref}: draw.io data icon missing from index")
        m = re.search(r"image=data:image/svg\+xml,([A-Za-z0-9+/=]+)", found[0])
        if not m:
            raise IconError(f"{ref}: draw.io style has no inline SVG")
        return base64.b64decode(m.group(1)).decode("utf-8")
    raise IconError(f"{ref}: unsupported SVG source {src}")


def svg_data_url(ref: str, allow_network=True) -> str:
    return "data:image/svg+xml;base64," + base64.b64encode(svg_for(ref, allow_network).encode()).decode()


# ---- CLI --------------------------------------------------------------------------------------

def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="icons", description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("search")
    s.add_argument("words", nargs="+")
    s.add_argument("--lib")
    s.add_argument("--limit", type=int, default=20)
    s.add_argument("--json", action="store_true")
    sh = sub.add_parser("show")
    sh.add_argument("id")
    st = sub.add_parser("style")
    st.add_argument("ref", nargs="+")
    sv = sub.add_parser("svg")
    sv.add_argument("id")
    sv.add_argument("-o", "--out")
    sv.add_argument("--offline", action="store_true")
    f = sub.add_parser("fetch")
    f.add_argument("--provider", help="comma list: aws,azure,gcp,kubernetes,network,tech")
    f.add_argument("--all", action="store_true")
    vf = sub.add_parser("verify")
    vf.add_argument("--offline", action="store_true", help="check only packs already in the cache")
    ls = sub.add_parser("list")
    ls.add_argument("--provider")
    args = ap.parse_args(argv)
    try:
        if args.cmd == "search":
            res = search(" ".join(args.words), args.lib, args.limit)
            if args.json:
                print(json.dumps(res, indent=2, ensure_ascii=False))
            else:
                for r in res:
                    extra = f"  [{r['palette']}]" if r.get("palette") else ""
                    print(f"{r['id']:48s} {r['title']}{extra}")
            return 0 if res else 1
        if args.cmd == "show":
            print(json.dumps(resolve(args.id), indent=2, ensure_ascii=False))
            return 0
        if args.cmd == "style":
            ref = " ".join(args.ref)
            try:
                e = resolve(ref)
            except IconError:
                hits = search(ref, limit=1)
                if not hits:
                    raise
                e = resolve(hits[0]["id"])
            if not e.get("drawio"):
                raise IconError(f"{ref}: no draw.io style")
            print(e["drawio"])
            return 0
        if args.cmd == "svg":
            data = svg_for(args.id, allow_network=not args.offline)
            if args.out:
                Path(args.out).write_text(data, encoding="utf-8")
                print(f"wrote   {args.out}")
            else:
                sys.stdout.write(data + "\n")
            return 0
        if args.cmd == "fetch":
            provs = None if args.all or not args.provider else set(args.provider.split(","))
            ok = bad = 0
            for e in catalog()["icons"]:
                if provs and e.get("provider") not in provs:
                    continue
                if not e.get("svg"):
                    continue
                try:
                    svg_for(e["id"])
                    ok += 1
                except Exception as exc:  # noqa: BLE001
                    bad += 1
                    print(f"fail    {e['id']}: {exc}", file=sys.stderr)
            print(f"cached  {ok} icon(s) in {cache_dir()}" + (f", {bad} failed" if bad else ""))
            return 1 if bad else 0
        if args.cmd == "verify":
            errors = 0
            skipped: set = set()
            for e in catalog()["icons"]:
                for key in ("iconify",):
                    if e.get(key):
                        try:
                            pfx = e[key].split(":")[0]
                            if args.offline and not (cache_dir() / "packs" / f"{pfx}.json").exists():
                                skipped.add(pfx)
                                continue
                            pack = _pack(pfx)
                            name = e[key].split(":", 1)[1]
                            if name not in pack.get("icons", {}) and name not in pack.get("aliases", {}):
                                print(f"missing {e['id']}: {e[key]}")
                                errors += 1
                        except Exception as exc:  # noqa: BLE001
                            print(f"error   {e['id']}: {exc}")
                            errors += 1
                if e.get("drawio_lookup") and not _index_style(e["drawio_lookup"]["lib"], e["drawio_lookup"]["title"]):
                    print(f"missing {e['id']}: draw.io {e['drawio_lookup']}")
                    errors += 1
            if skipped:
                print(f"skipped (not cached): {', '.join(sorted(skipped))}")
            print("ok" if not errors else f"{errors} problem(s)")
            return 1 if errors else 0
        if args.cmd == "list":
            alias = {"k8s": "kubernetes", "net": "network", "google": "gcp", "microsoft": "azure", "amazon": "aws"}
            prov = alias.get(args.provider, args.provider) if args.provider else None
            known = {e.get("provider") for e in catalog()["icons"]}
            if prov and prov not in known:
                print(f"error: unknown provider {args.provider!r} (one of {', '.join(sorted(known))})", file=sys.stderr)
                return 1
            for e in catalog()["icons"]:
                if prov and e.get("provider") != prov:
                    continue
                tools = [t for t in ("drawio", "drawio_lookup", "iconify", "likec4", "structurizr", "svg") if e.get(t)]
                print(f"{e['id']:32s} {e['label']:36s} {','.join(tools)}")
            return 0
    except IconError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    except OSError as exc:
        print(f"error: network/IO: {exc}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
