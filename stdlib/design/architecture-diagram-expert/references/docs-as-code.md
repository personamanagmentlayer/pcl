# Docs-as-code for diagrams — repository, CI, review, embedding, freshness

_Read when setting up where diagrams live in a repository, wiring diagram rendering and auditing into
CI, reviewing diagram changes in a pull request, embedding diagrams in a docs site or wiki, or
fighting stale diagrams._

The invariant is D8: **the source of truth is text in version control; images are build artefacts;
renderer versions are pinned.** Everything here operationalises it, plus D9 (freshness) and D11
(proven by rendering).

---

## 1. Repository layout

```
docs/architecture/
├── README.md                    index: which views exist, owner, review cadence
├── models/
│   ├── shop.json                archdiagram model (source of truth for boxes-and-arrows views)
│   ├── shop-prod-network.json   one model per environment that differs
│   └── workspace.dsl | *.c4     Structurizr / LikeC4 model if that is the house tool (Rule 0)
├── diagrams/                    hand-authored diagram-as-code (no model behind them)
│   ├── checkout.seq.mmd
│   ├── orders.er.mmd
│   └── threat-model.dfd.mmd
├── editable/                    files people edit in a GUI — committed uncompressed
│   ├── shop.drawio              or .drawio.svg (editable AND viewable)
│   └── workshop.excalidraw
└── out/                         GENERATED — never edited by hand
    ├── shop.svg  shop.drawio  shop.md (long description)  shop.flows.md
    └── ...
```

Rules:

- **Source next to output**, same stem: `shop.json` → `out/shop.svg`, `out/shop.md`. The audit's
  DOC001 flags an image with no source beside it; DOC002 flags an image older than its source.
- **Generated output is either committed by CI or not committed at all.** Commit it when the docs
  host cannot render (Confluence, plain GitHub browsing of `.d2`); do not commit it when the site
  builds diagrams at publish time (MkDocs/Docusaurus with Mermaid).
- **Editable exports embed their source**: `.drawio.svg` / `.drawio.png` (the `<svg content="…">`
  attribute or PNG `zTXt` chunk carries the `<mxfile>`), `.excalidraw.svg` / `.excalidraw.png`
  (`exportEmbedScene`). They render in Markdown _and_ reopen in the editor — the best format for
  GUI-edited diagrams on GitHub.
- **Naming**: `<scope>-<view>.<ext>` — `shop-container.drawio`, `shop-prod-deployment.puml`,
  `checkout.seq.mmd`. The view type in the name is what makes a directory of 40 diagrams navigable.

---

## 2. Formats that review well

| Format                                      | Diffable  | Notes for PR review                                                                                                                                        |
| ------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| archdiagram JSON / Structurizr DSL / LikeC4 | Excellent | Review the model; regenerate pictures in CI                                                                                                                |
| Mermaid, D2, PlantUML, DOT                  | Excellent | Text; layout is computed, so diffs are semantic                                                                                                            |
| draw.io **uncompressed**                    | Good      | XML; ids and geometry visible. draw.io saves uncompressed by default (`Editor.defaultCompressed = false`); never commit `compressed="true"` (audit DIO006) |
| draw.io compressed                          | None      | deflate+base64 blob; decode with `archdiagram.decode_drawio_diagram`                                                                                       |
| Excalidraw                                  | Fair      | JSON; keep stable `id`, `seed`, `versionNonce` so diffs stay small (archdiagram seeds from the title, deterministic)                                       |
| tldraw `.tldr`                              | Fair      | JSON records; stable ids and indices; schema block must match the pinned tldraw version                                                                    |
| PNG/JPG                                     | None      | Artefact only                                                                                                                                              |

**Determinism matters**: a generator that randomises ids or seeds produces a 100 % diff for a
one-label change. archdiagram derives ids from the model and seeds from the title, so re-rendering
an unchanged model is byte-identical.

Review checklist for a diagram PR: model diff makes sense → regenerated outputs present → audit
clean → rendered image attached in the PR (CI artefact) → long description updated → owner/date
bumped (D9).

---

## 3. Pinned renderer versions (verified 2026-10-18)

| Renderer                | Pin                    | Note                                                                                                                                                                                    |
| ----------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| mermaid                 | 12.2.0 (2026-10-13)    | v12 changed defaults: ELK layout, `neo` look, `redux-color` theme for ten diagram types — pin `look`/`theme`/`layout` in frontmatter (audit MMD001); https://registry.npmjs.org/mermaid |
| @mermaid-js/mermaid-cli | 12.0.0 (2026-09-24)    | Node ≥ 22.13; `-w/-H` removed, use `--size`; `--iconPacks` for Iconify packs                                                                                                            |
| D2                      | v0.9.0 (2026-09-07)    | TALA layout now bundled and open source; built-in PNG/PDF/PPTX/GIF; https://d2lang.com/releases/0.9.0                                                                                   |
| PlantUML                | v1.2026.9 (2026-10-17) | GPL default jar; MIT/Apache/BSD/EPL/LGPL jars also published; https://plantuml.com/download                                                                                             |
| C4-PlantUML             | v2.14.0                | Prefer `!include <C4/…>` (stdlib, offline) or pin a tag; never `master` (audit PUML001)                                                                                                 |
| draw.io desktop         | 32.3.0 (2026-10-07)    | CLI export; `--normalize` repairs edges without geometry and parenting; https://github.com/jgraph/drawio-desktop/releases                                                               |
| LikeC4                  | 1.60.0 (2026-10-15)    | `likec4 validate` fails on errors and layout drift                                                                                                                                      |
| Structurizr             | app 2026.09.19         | Single `structurizr` tool (`local`, `server`, `export`, `validate`…); **cloud service shut down 2026-09-30** (audit DSL001)                                                             |
| Graphviz                | 16.1.0                 | `splines=ortho` drops edge labels in `dot` — use `xlabel` or `polyline`                                                                                                                 |
| tldraw                  | 5.5.2                  | `.tldr` schema pinned in archdiagram (`TLDRAW_SCHEMA`); newer files will not open in older tldraw                                                                                       |
| @excalidraw/excalidraw  | 0.18.1                 | Emit binding schema v1 `{elementId, focus, gap}`; excalidraw.com master migrates to v2 on load                                                                                          |

Pin them in `package.json` / a container image / CI variables, and upgrade deliberately (render the
whole corpus before and after; review the visual diff).

---

## 4. CI pipeline

Stages: **validate models → render → audit → publish artefacts**. Fail the build on model errors,
render failures and audit errors; surface warnings.

### GitHub Actions

```yaml
name: diagrams
on:
  pull_request:
    paths: ['docs/architecture/**']
  push:
    branches: [main]
    paths: ['docs/architecture/**']

jobs:
  diagrams:
    runs-on: ubuntu-24.04
    env:
      DRAWIO_VERSION: '32.3.0'
      D2_VERSION: 'v0.9.0'
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '22.13' }
      - uses: actions/setup-python@v5
        with: { python-version: '3.12' }

      - name: Install renderers (pinned)
        run: |
          npm i -g @mermaid-js/mermaid-cli@12.0.0 likec4@1.60.0
          curl -fsSL https://d2lang.com/install.sh | sh -s -- --version "$D2_VERSION"
          sudo apt-get update && sudo apt-get install -y graphviz xvfb default-jre-headless
          curl -fsSLo drawio.deb "https://github.com/jgraph/drawio-desktop/releases/download/v${DRAWIO_VERSION}/drawio-amd64-${DRAWIO_VERSION}.deb"
          sudo apt-get install -y ./drawio.deb
          curl -fsSLo plantuml.jar https://github.com/plantuml/plantuml/releases/download/v1.2026.9/plantuml-1.2026.9.jar

      - name: Validate models
        run: |
          for m in docs/architecture/models/*.json; do
            python skills/architecture-diagram-expert/scripts/archdiagram.py validate "$m"
          done

      - name: Generate from models
        run: |
          for m in docs/architecture/models/*.json; do
            python skills/architecture-diagram-expert/scripts/archdiagram.py render "$m" \
              --to drawio,mermaid,d2,describe,flows -o docs/architecture/out
          done

      - name: Render (proves D11)
        run: |
          echo '{"args":["--no-sandbox"]}' > puppeteer.json
          for f in docs/architecture/out/*.mmd docs/architecture/diagrams/*.mmd; do
            mmdc -p puppeteer.json -i "$f" -o "${f%.mmd}.svg"
          done
          for f in docs/architecture/out/*.d2; do d2 "$f" "${f%.d2}.svg"; done
          for f in docs/architecture/out/*.drawio docs/architecture/editable/*.drawio; do
            xvfb-run -a drawio --no-sandbox --disable-gpu -x -f svg -o "${f%.drawio}.svg" "$f"
          done
          java -jar plantuml.jar -tsvg docs/architecture/diagrams/*.puml || true
          (cd docs/architecture/models && likec4 validate .) || true   # if LikeC4 is the house tool

      - name: Audit
        run: |
          python skills/architecture-diagram-expert/scripts/audit_diagrams.py \
            docs/architecture --fail-on error --json > diagram-audit.json
          python skills/architecture-diagram-expert/scripts/audit_diagrams.py \
            docs/architecture --fail-on error

      - uses: actions/upload-artifact@v4
        with:
          name: diagrams
          path: |
            docs/architecture/out/
            diagram-audit.json
```

Notes: `drawio` exits **1** on an export failure ("Error: Export failed"), so a broken file fails the
step; dbus warnings on stderr are harmless. Remove `|| true` where that tool is mandatory in your
repository. The audit uses `--fail-on error` in CI; run `--fail-on warn` locally before review.

### GitLab CI

```yaml
diagrams:
  image: node:22-bookworm
  rules:
    - changes: ['docs/architecture/**/*']
  before_script:
    - apt-get update && apt-get install -y python3 graphviz xvfb default-jre-headless curl
    - npm i -g @mermaid-js/mermaid-cli@12.0.0
    - npx puppeteer browsers install chrome-headless-shell
    - curl -fsSL https://d2lang.com/install.sh | sh -s -- --version v0.9.0
  script:
    - for m in docs/architecture/models/*.json; do python3 tools/archdiagram.py validate "$m"; done
    - for m in docs/architecture/models/*.json; do python3 tools/archdiagram.py render "$m" --to mermaid,d2,describe -o docs/architecture/out; done
    - echo '{"args":["--no-sandbox"]}' > p.json
    - for f in docs/architecture/out/*.mmd; do mmdc -p p.json -i "$f" -o "${f%.mmd}.svg"; done
    - for f in docs/architecture/out/*.d2; do d2 "$f" "${f%.d2}.svg"; done
    - python3 tools/audit_diagrams.py docs/architecture --fail-on error
  artifacts:
    paths: [docs/architecture/out/]
```

### Structurizr and Kroki in CI

- Structurizr (vNext): run the `structurizr` image with `export -workspace workspace.dsl -format
mermaid|plantuml/c4plantuml|svg …` (formats per https://docs.structurizr.com/export); `validate`
  and `inspect` exist as commands. Do not `push` to the retired cloud service.
- Kroki (https://kroki.io/, self-host `docker run -d -p 8000:8000 yuzutech/kroki`) renders PlantUML,
  C4-PlantUML, Structurizr, D2, Mermaid (companion container), Graphviz, BPMN, Excalidraw through one
  HTTP API: `GET /{type}/{format}/{deflate+base64url}`. Default `SECURE` mode blocks PlantUML
  `!include` from URLs — prefer stdlib includes (`<C4/…>`).

---

## 5. Embedding where people read

| Destination           | What renders natively                                                                                                                                                                                                                       | Recommendation                                                                                                                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **GitHub** Markdown   | ` ```mermaid ` blocks; SVG/PNG images; `.drawio.svg` as an image                                                                                                                                                                            | Mermaid for simple views (no custom icon packs — architecture-beta Iconify icons will not resolve); `.drawio.svg` for rich diagrams; check the Mermaid version with an `info` block (GitHub's version is not published) |
| **GitLab**            | Mermaid ("GitLab supports Mermaid version 11", https://docs.gitlab.com/user/markdown/); PlantUML enabled on GitLab.com; Kroki if an admin enables it                                                                                        | Pin frontmatter config so v11 and v12 render alike                                                                                                                                                                      |
| **Azure DevOps wiki** | `::: mermaid … :::`; the `flowchart` keyword is **not supported — use `graph`**; no Font Awesome, most HTML tags unsupported; links to/from subgraphs unsupported (https://learn.microsoft.com/azure/devops/project/wiki/markdown-guidance) | Generate Mermaid with `graph`, or embed SVG                                                                                                                                                                             |
| **MkDocs Material**   | Mermaid via `pymdownx.superfences` custom fence; officially flowchart, sequence, state, class, ER                                                                                                                                           | Render other types to SVG in CI                                                                                                                                                                                         |
| **Docusaurus**        | `@docusaurus/theme-mermaid` 3.10.2 (mermaid ≥ 11.6 → resolves to 12.x)                                                                                                                                                                      | Pin `look`/`theme` in frontmatter                                                                                                                                                                                       |
| **Obsidian**          | Mermaid blocks; Excalidraw via the plugin (`.excalidraw.md`)                                                                                                                                                                                | Fine for personal notes, not the record                                                                                                                                                                                 |
| **Confluence**        | No native Mermaid; draw.io for Confluence app (Cloud and Data Center)                                                                                                                                                                       | draw.io files, or SVG attachments generated in CI                                                                                                                                                                       |
| **Slides**            | Images                                                                                                                                                                                                                                      | Export SVG/PNG from the same source; never redraw in the slide tool                                                                                                                                                     |

Always pair the image with its long description (D10): `archdiagram.py describe model.json > out/x.md`
and include it under the figure.

---

## 6. Freshness (D9)

Stale diagrams are worse than none — they are believed.

1. **Provenance on the diagram**: owner, `updated`, `version`, `status` (draft/current/proposed/
   deprecated). archdiagram prints them under the title in draw.io and in the long description; the
   model warns when owner or date is missing.
2. **CI regeneration** from models: the picture cannot drift from the source.
3. **Staleness checks**: audit DOC002 (image older than source); a scheduled job that flags
   diagrams whose `updated` is older than the review cadence in `docs/architecture/README.md`.
4. **Status visible**: a `proposed` diagram must not look like a `current` one (watermark or title
   suffix "— PROPOSED").
5. **Delete** deprecated diagrams, or move them to `archive/` with the date they stopped being true.

---

## 7. Generating diagrams from code and infrastructure

| Source              | Tooling                                                      | Produces                       | Caveat                                                                  |
| ------------------- | ------------------------------------------------------------ | ------------------------------ | ----------------------------------------------------------------------- | ----------------------------------------- | ---------------- | --------------------------------------------------- |
| Architecture model  | LikeC4 (`gen mermaid                                         | d2                             | plantuml`, `export png                                                  | drawio`), Structurizr export, archdiagram | Consistent views | Model must be maintained — make it the review point |
| Terraform           | `terraform graph` (DOT)                                      | Resource dependency graph      | Shows resources, not architecture; filter heavily                       |
| Live cloud accounts | Cloud discovery tools (e.g. Cloudcraft, now part of Datadog) | "Live" infrastructure diagrams | Truthful about _what exists_, silent about _why_; never a design record |
| Kubernetes          | Cluster inspection → D2/Mermaid                              | Topology snapshots             | Snapshot drift; label with capture time                                 |
| Code                | IDE / class-diagram generators                               | C4 level 4                     | Generate on demand; do not commit                                       |

**When "live" beats drawn**: inventory questions ("what is actually deployed?", audits, incident
response) — generate from the source of truth and stamp the capture time. **When drawn beats live**:
intent, boundaries, rationale, proposed changes — no scanner knows them.

A useful hybrid: keep the intended architecture as a model; periodically generate the observed
inventory; diff the two (names, edges); treat differences as findings.
