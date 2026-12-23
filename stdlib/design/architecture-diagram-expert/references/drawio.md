# draw.io (diagrams.net)

_Read when the diagram must be edited by hand afterwards, needs official cloud/vendor shapes, goes to Confluence/Jira or slides, or when you generate, repair or convert a `.drawio` file._

draw.io is the tool people already know how to edit, with 22 000+ vendor shapes. Its file is plain XML that a generator can write exactly and that draw.io keeps uncompressed by default. Choose it when **humans will keep editing** the picture or **official icons are mandatory** (D12). Do not choose it as the _source of truth_ for a model that also feeds other views: generate the `.drawio` from the model and treat hand edits as a fork (D8, `references/ai-generation.md`).

## 1. Versions, licence, surfaces (verified 2026-10-18)

| Item                 | Value                                                                                 | Source                                                                   |
| -------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| draw.io Desktop      | **32.3.0** (2026-10-07, Electron 44.6.0)                                              | https://github.com/jgraph/drawio-desktop/releases                        |
| draw.io core (`dev`) | 32.5.5                                                                                | https://raw.githubusercontent.com/jgraph/drawio/dev/VERSION              |
| Licence              | Apache 2.0                                                                            | https://en.wikipedia.org/wiki/Diagrams.net                               |
| Official MCP         | `@drawio/mcp` 1.9.0 (2026-10-18; it moves fast)                                       | https://registry.npmjs.org/@drawio/mcp                                   |
| VS Code              | `hediet.vscode-drawio`: edits `.drawio`, `.dio`, `.drawio.svg`, `.drawio.png` offline | https://marketplace.visualstudio.com/items?itemName=hediet.vscode-drawio |
| Confluence / Jira    | "draw.io for Confluence / Jira" apps (Cloud and Data Center)                          | https://www.drawio.com/docs/integrations/atlassian/                      |

The company is **draw.io Ltd**. The editor runs at `app.diagrams.net`, and embed mode only at `embed.diagrams.net`.

## 2. The file format a generator must get right

```
mxfile > diagram (one per page, unique id) > mxGraphModel > root > mxCell | object | UserObject
```

Verified with draw.io 32.3.0 CLI (renders, and the `-e` export embeds the source):

```xml
<mxfile host="archdiagram" compressed="false">
  <diagram id="p1" name="Architecture">
    <mxGraphModel dx="1000" dy="600" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="850" pageHeight="600" math="0" shadow="0">
      <root>
        <mxCell id="0" />
        <mxCell id="1" parent="0" />
        <mxCell id="vpc" value="&lt;b&gt;VPC&lt;/b&gt; [Network: 10.0.0.0/16]" style="rounded=1;arcSize=2;html=1;whiteSpace=wrap;container=1;collapsible=0;dashed=1;dashPattern=8 4;fillColor=none;strokeColor=#1F5FA8;fontColor=#1F4E85;verticalAlign=top;align=left;spacingLeft=10;" vertex="1" parent="1">
          <mxGeometry x="40" y="40" width="520" height="200" as="geometry" />
        </mxCell>
        <object id="api" label="&lt;b&gt;Orders API&lt;/b&gt;&lt;br&gt;[Container: Go]" technology="Go" kind="container" placeholders="1">
          <mxCell style="rounded=1;whiteSpace=wrap;html=1;fillColor=#2D6DB5;strokeColor=#1F4E85;fontColor=#FFFFFF;" vertex="1" parent="vpc">
            <mxGeometry x="30" y="70" width="180" height="70" as="geometry" />
          </mxCell>
        </object>
        <mxCell id="db" value="&lt;b&gt;Orders DB&lt;/b&gt;&lt;br&gt;[Database: PostgreSQL]" style="shape=cylinder3;boundedLbl=1;backgroundOutline=1;size=15;whiteSpace=wrap;html=1;fillColor=#2D6DB5;strokeColor=#1F4E85;fontColor=#FFFFFF;" vertex="1" parent="vpc">
          <mxGeometry x="320" y="55" width="170" height="100" as="geometry" />
        </mxCell>
        <mxCell id="rel-1" value="Reads and writes&lt;br&gt;[SQL/TLS :5432]" style="edgeStyle=orthogonalEdgeStyle;rounded=1;html=1;endArrow=block;endFill=1;strokeColor=#374151;labelBackgroundColor=#FFFFFF;" edge="1" parent="1" source="api" target="db">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>
```

**Rules.** Each one matches a failure we reproduced or one the official reference documents (https://github.com/jgraph/drawio-mcp/blob/main/shared/xml-reference.md):

1. **Cells `0` and `1` are mandatory.** `0` is the root, `1` the default layer. More layers are cells with `parent="0"`, and later layers draw on top.
2. **Ids are unique across the whole page, including edges, legend and title cells.** A duplicate id does not error: **the later cell is silently dropped**. We hit this when a relation id `r2` collided with an element id `r2`, and a whole Cloudflare R2 region vanished from the render. `archdiagram.py` therefore namespaces every generated id with a hyphen (`rel-3`, `arch-title`, `arch-legend`, `lg-2`), which model ids cannot contain.
3. **Every edge needs `<mxGeometry relative="1" as="geometry"/>`.** Without it the edge is not drawn at all. `--normalize` repairs that.
4. **Children of a container use coordinates relative to the container.** Write the container cell **before** its children. A cell becomes a container with `container=1` (plus `collapsible=0` to hide the fold button), or `swimlane;startSize=24;`.
5. **File edges in the nearest common ancestor**, or in `parent="1"` with absolute waypoints. `archdiagram.py` puts every edge on layer `1` and gives detour waypoints in page coordinates.
6. **Escaping is two layers.** The `value`/`label` attribute is XML-escaped, and with `html=1` its content is HTML. A visible `<` is `&amp;lt;`. Line breaks are `&lt;br&gt;` with `html=1`, or `&#xa;` without it, never `\n`. Do not combine `fontStyle=1` with `<b>`.
7. **Custom properties** go on an `<object>` wrapper (`id` and `label` move onto it). With `placeholders="1"`, `%key%` resolves from the shape, then the container, layer and root. `tooltip`, `link` (clickable) and `tags` (space-separated filter tags) are first-class. The generator stores `kind`, `technology`, `description`, `port`, `category` and `interaction` there, so `import` can rebuild the model.
8. **Never write `compressed="true"`.** Current draw.io saves **uncompressed** by default (`Editor.defaultCompressed = false`). Compression is raw DEFLATE + Base64 of `encodeURIComponent(xml)`. To detect it, check whether `<diagram>` has element children or only text: the CLI kept `compressed="true"` on an uncompressed rewrite, so the attribute is not reliable. `archdiagram.py` decodes compressed pages on import (`decode_drawio_diagram`).
9. **Non-rectangular shapes need a matching perimeter** (`ellipsePerimeter`, `rhombusPerimeter`, `hexagonPerimeter2`). Otherwise edges attach to the bounding box.
10. **No XML comments** in generated files.

Official XSD: https://github.com/jgraph/drawio-mcp/blob/main/shared/mxfile.xsd. Validate against it in CI if you ship hand-written XML.

## 3. Style strings

The grammar is `key=value;`: no spaces, case-sensitive, unknown keys silently ignored. A bare token (`ellipse;`, `text;`, `swimlane;`, `edgeLabel;`, `group;`) names a shape. See https://www.drawio.com/doc/faq/drawio-style-reference.

| Area      | Keys you will use                                                                                                                                                                                                                                                                                                                                                |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Text      | `html=1;whiteSpace=wrap;fontSize;fontFamily;fontColor;fontStyle` (bitmask: 1 bold, 2 italic, 4 underline), `align`, `verticalAlign`, `labelPosition`/`verticalLabelPosition=bottom` (icon label below), `labelBackgroundColor`                                                                                                                                   |
| Fill      | `fillColor;strokeColor;strokeWidth;dashed=1;dashPattern=8 4;opacity;rounded=1;arcSize`; `light-dark(#light,#dark)` for theme-aware colour                                                                                                                                                                                                                        |
| Edges     | `edgeStyle=orthogonalEdgeStyle` (architecture), `elbowEdgeStyle`, `entityRelationEdgeStyle` (ER), none = straight; `curved=1`; `jumpStyle=arc;jumpSize=8` (line jumps at crossings); `endArrow`/`startArrow` (`block`, `classic`, `open`, `oval`, `diamond`, `none`, …) and `endFill=0` for hollow; `exitX/exitY/entryX/entryY` + `exitPerimeter=0` to pin ports |
| Shapes    | `cylinder3;boundedLbl=1;size=15` (database); `cylinder3;direction=south` (queue); `shape=image;image=…`; stencils `shape=mxgraph.<lib>.<name>`                                                                                                                                                                                                                   |
| Behaviour | `container=1`, `collapsible=0`, `movable`, `resizable`, `connectable`, `metaEdit=1` (double-click opens properties), `sketch=1` for a hand-drawn look                                                                                                                                                                                                            |

**Parallel edges.** Two edges between the same pair draw on top of each other: we verified it on the Cloudflare tunnel + fallback pair. Pin distinct ports (`exitX=0.32;…;entryX=0.32` and `0.68`). The generator does this automatically.

## 4. Shapes and icons

Shapes render even when their sidebar library is not enabled. Stencils load on demand, so **a generated file only needs the right `style`**.

| Library            | Style pattern                                                                                                                                                                                                                                           | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **AWS (aws4)**     | `…;shape=mxgraph.aws4.resourceIcon;resIcon=mxgraph.aws4.lambda;` (78×78)                                                                                                                                                                                | `fillColor` = category colour: Compute/Containers `#ED7100`, Analytics/Networking `#8C4FFF`, App Integration/Management `#E7157B`, AI/ML `#01A88D`, Database `#C925D1`, Security `#DD344C`, Storage `#7AA116`. Small resource icons: `shape=mxgraph.aws4.lambda_function`. Groups: `shape=mxgraph.aws4.group;grIcon=mxgraph.aws4.group_aws_cloud_alt` (also `group_region`, `groupCenter;grIcon=mxgraph.aws4.group_auto_scaling_group`); AZ = dashed rectangle `#147EBA` |
| **Azure (azure2)** | `image;aspect=fixed;html=1;image=img/lib/azure2/<category>/<Icon>.svg;`                                                                                                                                                                                 | e.g. `compute/Function_Apps.svg`. Legacy `azure`, older `mscae`                                                                                                                                                                                                                                                                                                                                                                                                          |
| **GCP**            | `gcp2` (`shape=mxgraph.gcp2.*` + product cards), **`gcp3`** "Google Cloud Platform 2026", `gcpicons` (inline base64 SVG)                                                                                                                                | alias `gcp` → `gcp2`                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Kubernetes**     | `shape=mxgraph.kubernetes.icon2;prIcon=pod`                                                                                                                                                                                                             | `prIcon`: `api c_c_m c_m c_role cm control_plane crb crd cronjob deploy ds ep etcd group hpa ing job k_proxy kubelet limits netpol node ns pod psp pv pvc quota rb role rs sa sc sched secret sts svc user vol`                                                                                                                                                                                                                                                          |
| **C4**             | `shape=mxgraph.c4.person2;metaEdit=1;…` + `<object c4Name c4Type c4Description c4Technology placeholders="1">`                                                                                                                                          | Person `#083F75`, System `#1061B0`, Container `#23A2D9`, Component `#63BEF2`, external `#8C8496`; boundary dashed `#666666`                                                                                                                                                                                                                                                                                                                                              |
| **Network**        | `cisco19` (`shape=mxgraph.cisco19.rect;prIcon=router;fillColor=#FAFAFA;strokeColor=#005073;`), `network2` (`…firewall;network2IconW=…`), `network`                                                                                                      |                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Others             | AlibabaCloud, IBM / IBMCloud, Office (servers, clouds, users), DFD, ThreatModeling, ArchiMate3/**ArchiMate4**, BPMN2, EIP, ER, UML25, SysML, Citrix2, Veeam2, Salesforce, Atlassian2, Dynamics365, ActiveDirectory, OpenStack, Rack, WebIcons, WebLogos |                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

**Find the exact style instead of guessing.** The skill ships `assets/icons/drawio-shapes.json.gz`. We built it by _executing_ the draw.io 32.5.5 sidebar sources with a recorder (22 018 entries, 8 619 kept after de-duplication across 35 libraries). Query it with:

```
python3 scripts/icons.py search lambda --lib AWS4 --limit 5
python3 scripts/icons.py show aws/lambda
python3 scripts/icons.py style aws/lambda
```

The official MCP's `search_shapes` does the same online (10 000+ shapes). Never invent `resIcon`/`prIcon` names: a wrong name renders as an empty box and does not error.

**Enabling libraries in the UI.** Use "More Shapes", or the URL `?libs=aws4;azure;gcp2`. The documented list omits `c4`, `kubernetes`, `azure2`, `gcp3`, `aws4b`, but they exist as sidebar ids. A custom library from a URL goes in `clibs=U<urlencoded>`. https://www.drawio.com/doc/faq/supported-url-parameters

**Usage terms.** Cloud vendors forbid altering their icons (no recolour, crop, rotate or distortion) and require them to represent the product they name (Azure terms: https://learn.microsoft.com/en-us/azure/architecture/icons/). Put each icon used in the legend (C4 deployment guidance, https://c4model.com/diagrams/deployment).

## 5. Layout

- draw.io lays out nothing unless asked. Coordinates come from you (or from the generator's layered layout) or from **Arrange > Layout**: flows, trees, organic, circle, org chart. The new layout dialogs use ELK (https://www.drawio.com/blog/auto-layouts/).
- Pick one routing approach: none (sparse), `libavoid` (keeps positions, routes around shapes), or ELK (re-places everything). Use one `edgeStyle` per diagram.
- Snap to `gridSize="10"`. Reference sizes: rectangle 140×60, cylinder 100×70. Keep labels short.
- `archdiagram.py` computes a compound layered layout: containers are laid out recursively, ranks come from the relations, and rank gaps widen for long edge labels. When a straight line would cross a box, it adds **orthogonal waypoints** through a free lane.

## 6. Desktop CLI (verified with 32.3.0, headless)

```
xvfb-run -a drawio --no-sandbox --disable-gpu -x -f png -o out.png in.drawio
drawio -x -f svg -e -o arch.drawio.svg arch.drawio     # -e embeds the diagram: editable SVG
drawio -x -f png -e -o arch.drawio.png arch.drawio     # PNG with zTXt "mxGraphModel" chunk
drawio -x -f xml --normalize -o fixed.drawio broken.drawio
drawio -x -f png -o out.png services.csv               # CSV and .mmd inputs are converted too
```

| Flag                                                                                       | Meaning                                                                                           |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `-f pdf`(default) `\|png\|jpg\|svg\|xml\|html`                                             | Output format. `vsdx` is not an export format                                                     |
| `-p N` / `-a` / `-g a..b` / `-l 0,2`                                                       | Page / all pages (PDF, HTML) / range (PDF) / layers                                               |
| `-t`                                                                                       | Transparent background                                                                            |
| `-b N`                                                                                     | Border                                                                                            |
| `-s N`                                                                                     | Scale                                                                                             |
| `--width` / `--height`                                                                     | Fit to size                                                                                       |
| `--crop`                                                                                   | Crop to content                                                                                   |
| `--size diagram\|page`                                                                     | Export the diagram or the whole page                                                              |
| `-u`                                                                                       | Uncompressed XML/SVG                                                                              |
| `--embed-svg-images`, `--embed-svg-fonts`                                                  | Embed images/fonts in SVG                                                                         |
| `--embed-svg-metadata`                                                                     | Adds `data-meta-*` attributes (32.3.0)                                                            |
| `--theme dark\|light\|auto`                                                                | Replaces the deprecated `--svg-theme`                                                             |
| `--layout verticalFlow\|horizontalFlow\|verticalTree\|horizontalTree\|radialTree\|organic` | Auto-layout preset, or JSON like `[{"layout":"elkLayered","config":{"elk.direction":"RIGHT"}}]`   |
| `--normalize`                                                                              | Files edges in the nearest common ancestor, adds missing edge geometry, grows clipping containers |
| `--timeout`                                                                                | Seconds                                                                                           |

- A failed export prints `Error: Export failed` and **exits 1**. Use that as the CI gate (D11).
- dbus noise on stderr is harmless. Set `DRAWIO_DISABLE_UPDATE=true` in CI.
- Docker: `rlespinasse/drawio-desktop-headless`.

**Editable images.** `.drawio.svg` keeps the `<mxfile>` in the root `content` attribute; `.drawio.png` keeps it in a `zTXt` chunk. Both reopen in Desktop and VS Code. They are the right thing to commit when a Markdown page must show the picture _and_ stay editable (D8): https://www.drawio.com/docs/integrations/github/diagrams-in-github-markdown/

## 7. Text imports

- **CSV** (Arrange > Insert > Advanced > CSV, or the CLI). Verified:

```
## Services and calls
# label: <b>%name%</b><br>[%kind%: %tech%]
# style: rounded=1;whiteSpace=wrap;html=1;fillColor=#2D6DB5;strokeColor=#1F4E85;fontColor=#FFFFFF;
# connect: {"from": "calls", "to": "id", "invert": false, "label": "calls", "style": "endArrow=block;endFill=1;"}
# width: 180
# height: 70
# layout: horizontalflow
id,name,kind,tech,calls
web,Web App,Container,Next.js,api
api,Orders API,Container,Go,
```

Directives: `label`, `style`, `parentstyle`, `stylename`, `styles`, `namespace`, `connect`, `ignore`, `identity`, `parent`, `link`, `width`, `height`, `padding`, `nodespacing`, `levelspacing`, `edgespacing`, `layout`, `container`. CSV is good for **inventories** (a list of servers with attributes). It is weak for labelled relationships: one `connect` rule gives every edge the same label.

- **Mermaid** (Arrange > Insert > Mermaid, or the CLI on `.mmd`). By default it produces native shapes in a "Mermaid container group" that keeps the source for regeneration. Style edits survive regeneration, geometry edits do not (https://www.drawio.com/blog/mermaid-updates/).
- **PlantUML**: a partial client-side implementation, "in active development".

## 8. Opening generated diagrams without a file

- **URL:** `https://app.diagrams.net/?pv=0&grid=0#create=<encodeURIComponent(JSON)>` with `{"type":"xml"|"csv"|"mermaid","compressed":true,"data":"<base64 deflated>"}` (https://www2.drawio.com/doc/faq/ai-drawio-generation).
- **Read-only viewer:** `viewer.diagrams.net/js/viewer-static.min.js` + `<div class="mxgraph" data-mxgraph='{"xml":"…"}'>`.
- **Embed mode:** JSON messages `load`/`save`/`export`/`merge` (https://www.drawio.com/docs/reference/embed-mode/).

## 9. AI integration

- **Hosted MCP app** `https://mcp.draw.io/mcp`: `create_diagram` (XML or Mermaid, rendered inline), `search_shapes` (10 000+ shapes → style strings), `get_drawio_reference`.
- **Tool server** `npx @drawio/mcp`: `open_drawio_xml` opens XML, CSV or Mermaid in the editor.
- Claude Code plugin: `/plugin marketplace add jgraph/drawio-mcp`. Source: https://github.com/jgraph/drawio-mcp
- **Using them alongside this skill.** Generate the model and the `.drawio` with `scripts/archdiagram.py`. Use `search_shapes` (or `scripts/icons.py`) to confirm icon styles, and `open_drawio_xml` to hand the result to a human editor.

## 10. Accessibility (D6, D10)

- draw.io exports no alt text. Publish `archdiagram.py describe` next to the image.
- Keep `fontColor`/`fillColor` ≥ 4.5:1 for text and stroke ≥ 3:1 against the page. `scripts/audit_diagrams.py` checks label contrast (`DIO007`).
- Do not rely on line colour alone. Labels repeat the protocol, and dash patterns differ by interaction.

## 11. Generator and round-trip

- **`archdiagram.py render --to drawio`** emits:
  - a title cell with question and provenance;
  - containers before children, with relative coordinates;
  - leaf styles from the contrast-checked palette, or the vendor icon style when `icon` names one;
  - `<object>` metadata on every element and relation;
  - orthogonal edges with `jumpStyle=arc`, detour waypoints and parallel-edge ports;
  - a legend container drawing **the real shapes** and line styles.
- **`archdiagram.py import file.drawio`** reads uncompressed or compressed pages back into the model. It uses the `<object>` metadata when present and otherwise parses the `[Kind: tech]` label convention. Title and legend cells are skipped.
- **`audit_diagrams.py`** checks:

| Check    | Problem                |
| -------- | ---------------------- |
| `DIO001` | Duplicate ids          |
| `DIO002` | Missing `0`/`1`        |
| `DIO003` | Dangling parents       |
| `DIO004` | Dangling edge ends     |
| `DIO005` | Edges without geometry |
| `DIO006` | Compressed pages       |
| `DIO007` | Contrast               |
