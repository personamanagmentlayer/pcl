# Generating diagrams reliably as an agent

_Read before an agent (you) produces, converts or reproduces any diagram, and whenever a generated diagram "looks fine" but has not been rendered and inspected._

A language model writes plausible diagram code fluently. That is the risk: the syntax parses, but the picture has invented icons, unlabelled arrows, mixed abstraction levels and arrows pointing the wrong way. This file is the procedure that removes those failure modes. Its spine is **model before picture** and **render, then look**.

## 1. The loop

```
brief  →  model (JSON)  →  validate  →  render (tool chosen by destination)  →  look  →  audit  →  deliver source + image + text
  D1          D2–D4, D9        archdiagram.py validate     D12              D11      audit_diagrams.py        D5, D8, D10
```

1. **Brief (D1).** Settle in one sentence each: the question the diagram answers, the audience, the level (`landscape`, `context`, `container`, `component`, `deployment`, `dynamic`, `dataflow`, `network`), and the destination. If the request is "draw our architecture", the brief is not done. Ask which question, or propose two or three views (context + container + deployment) rather than one diagram that answers everything.
2. **Model.** Write the neutral model (`assets/examples/*.json` show the shape):
   - `elements` with `id`, `kind`, `name`, `technology`, `description`, `parent`, `external`, `icon`, `cidr`, `ip`;
   - `relations` with `from`, `to`, `label` (a verb phrase), `technology`/`protocol`, `port`, `encrypted`, `interaction` (sync | async | data | dependency), `category`, `step`;
   - provenance: `owner`, `version`, `updated`, `status`.

   Rule 0 applies first: if the repository has a Structurizr or LikeC4 model, edit that instead.

3. **Validate.** `python3 scripts/archdiagram.py validate model.json`. Errors block. Warnings name the invariant (D3 missing technology, D4 generic label, D7 too many elements, D9 missing provenance). Fix them or say why not.
4. **Render.** `python3 scripts/archdiagram.py render model.json --to <formats> -o out/`. Choose formats from `references/tool-selection.md`. Never hand-write coordinates for draw.io, Excalidraw or tldraw: the generator's compound layered layout, rank gaps sized to labels, obstacle-avoiding waypoints and parallel-edge offsets already beat hand placement.
5. **Look.** Render the file with the real tool and **look at the image**:
   - `mmdc` for Mermaid;
   - the draw.io CLI for `.drawio`;
   - Excalidraw `restore()` + `exportToSvg`;
   - tldraw: `createTLStore({schema: createTLSchema(), snapshot})` proves the schema; for the picture,
     mount `<Tldraw store={parseTldrawJsonFile(...).value}>` in a headless browser (Playwright) and call
     `editor.getSvgString([...editor.getCurrentPageShapeIds()])` — localhost needs no licence key;
   - D2, PlantUML, `dot`, `likec4 validate`;
   - Structurizr: `structurizr.sh validate -workspace d.dsl` (CLI needs Java 17+; exit 1 with the line on errors);
   - BPMN: `new BpmnModdle().fromXML(xml)` must report 0 warnings, then `new BpmnJS({container}).importXML(xml)`
     in a headless browser (Playwright, `bpmn-viewer.production.min.js`) and a screenshot;
   - ArchiMate: validate against the Open Group 3.1 XSDs (`archimate3_Diagram.xsd`, also in Archi's repository
     under `org.opengroup.archimate.xmlexchange/xsd/`) with `lxml`; relationship validity is not in the XSD,
     which is why the emitter checks Archi's table.

   Parsing is not rendering. Rendering is not reading. In this skill's own development, looking at renders caught:
   - a region whose children vanished (an id collision draw.io drops silently);
   - an edge drawn through an unrelated box;
   - two parallel flows drawn on top of each other;
   - labels of edges converging on one node stacked on the same segment;
   - an invisible white person label in D2;
   - a legend whose swatches were all identical rectangles;
   - tldraw labels overflowing onto the next icon (its smallest text is larger than the layout assumed)
     and tldraw's own elbow router crossing a box the generator had routed around;
   - BPMN lanes inset in their pool, and flows leaving a gateway or event off its vertex (the bounding box
     is not the shape);
   - nwdiag files that the 2022 PlantUML accepted and PlantUML 1.2026.9 rejects (`nwdiag {` inside
     `@startuml`) — only rendering with the _current_ release showed it.
     None of these was visible in the generated file or caught by a schema check.

6. **Audit.** `python3 scripts/audit_diagrams.py out/ docs/` checks integrity (ids, bindings, geometry, schema), semantics (title, legend, labels, density), accessibility (alt text, contrast) and docs-as-code (sources next to images, stale renders).
7. **Deliver three artefacts:**
   - the **source** (model JSON + the editable file);
   - the **image**;
   - the **text equivalent** (`archdiagram.py describe`).

   Add the **flow matrix** (`--to flows`) for any network or security diagram.

## 2. Icons: verify, never guess

- **draw.io.** A wrong `resIcon`/`prIcon`/`image=` name renders an empty box without an error. Look the style up:

  ```
  python3 scripts/icons.py search lambda --lib AWS4 --limit 5
  python3 scripts/icons.py show aws/lambda        # canonical id → per-tool references
  python3 scripts/icons.py style aws/lambda       # exact draw.io style
  python3 scripts/icons.py verify                 # every catalog entry resolves in the shape index
  ```

  The shape index (`assets/icons/drawio-shapes.json.gz`, 8 619 shapes from 35 libraries) was extracted by executing draw.io 32.5.5's own sidebar code. The official draw.io MCP `search_shapes` is the online equivalent.

- **Mermaid.** On GitHub only the five built-in architecture icons and FontAwesome exist. An Iconify name works only where the pack is registered, e.g. `mmdc --iconPacks @iconify-json/logos`.
- **Excalidraw and tldraw** need the SVG itself, embedded as a file or asset. Use `python3 scripts/icons.py svg <id> -o icon.svg` (and `fetch` to cache a provider set), then embed.
- **Every icon used appears in the legend** (C4 deployment guidance), and vendor icons are never recoloured.

## 3. Reproducing a diagram from an image

Users paste screenshots: "redo this in draw.io", "make it maintainable", "same but for prod". Do not trace pixels. Recover the _model_, then render.

1. **Inventory the boxes.** For each one, record its name, what it is (VM, container, managed service, person, external system), technology, and any IP or port written on it. A box with a vendor icon is that vendor's service; record the icon as a canonical id (`aws/s3`, `azure/front-door`) and verify it exists.
2. **Inventory the groups.** Nested rectangles become `parent` chains. Name each group by kind:
   - `region` for sites, hosts, clouds, regions and data centres;
   - `network` for VPC, VNet, subnet, bridge or VLAN, with its `cidr`;
   - `cluster` for Kubernetes or a VM group;
   - `zone` for a trust boundary.

   CIDRs and public IPs written on group labels belong in `cidr`/`ip`.

3. **Inventory the arrows.** For each arrow record source, target, the label text, the protocol and port, and its line style and colour.
4. **Recover arrow semantics. This is where generated diagrams most often lie.**
   - **Initiator vs data direction.** A firewall rule, a flow matrix and C4 all draw the arrow from the party that **opens the connection**.
     - An outbound tunnel (`cloudflared`, an ngrok-style agent, a reverse SSH tunnel, an AWS SSM agent) is initiated **from inside**, even though user traffic flows inward. In the staging example (`preprod-network.json`, fictitious names and addresses), the arrow "tunnel provider → edge" of a hand-drawn picture becomes `edge-01 → zero-trust tunnel provider : opens the outbound tunnel [tunnel agent (QUIC) :8443]`. The flow matrix then shows correctly that no inbound port is open for the nominal path.
     - A _pull_ (image pull, Prometheus scrape, a GitOps agent) points from the puller.
     - A _push_ (`remote_write`, a webhook) points from the pusher.
   - **Bidirectional arrows** hide two flows with two initiators. Split them into two relations with different labels.
   - **Colour-coded families** in the picture (SQL in purple, SMTP in teal) become `category`. The generator assigns contrast-checked colours and legend entries, and the label still carries the protocol (D6).
   - **Fallback or secondary paths** drawn dashed become `interaction: dependency`, with the reason in the label.
   - **Numbered steps** become `step`.
5. **Fill the gaps explicitly.** Information the image does not show (a port, encryption, an owner) is **not invented**. Leave it empty: `validate` and the flow matrix's "Gaps" section will list it, and you ask.
6. **Render and diff.** Render, look at your render next to the original, and list the differences you introduced on purpose (fixed semantics, added legend, split arrows) and anything you could not read. That list goes in your reply.

`assets/examples/preprod-network.json` follows this method on a hand-drawn topology (all names, addresses and providers in it are fictitious; public IPs use the RFC 5737 documentation ranges): 26 elements, 18 flows, seven flow categories. It renders in every format the model can express.

## 4. Converting between tools

Go through the model, never format to format:

```
python3 scripts/archdiagram.py import legacy.drawio -o model.json      # also .excalidraw, .tldr, .mmd, .bpmn, ArchiMate .xml
python3 scripts/archdiagram.py validate model.json                     # fix what the old picture never said
python3 scripts/archdiagram.py render model.json --to mermaid,likec4,describe -o docs/arch/
```

- **Importers read** containment, `[Kind: technology]` label conventions, the generator's metadata (`<object>` attributes in draw.io, `meta` in tldraw), arrow bindings and line styles.
- **What a picture cannot tell the importer** (zone semantics, ports, initiator) needs review. The validate warnings are the review list.
- **Tool-native converters exist and are fine for one-shot previews:**
  - draw.io imports Mermaid and CSV;
  - `@excalidraw/mermaid-to-excalidraw`;
  - `@tldraw/mermaid`;
  - `likec4 export drawio`, `likec4 gen mermaid|d2|plantuml|dot`;
  - Structurizr `export`.

  They do not carry the legend, provenance or text equivalent.

## 5. Using MCP servers

Use MCP servers as **output and lookup devices**, after the model exists:

- **draw.io** `search_shapes` confirms icon styles; `open_drawio_xml` hands the generated file to a human.
- **Structurizr MCP** validates DSL.
- **LikeC4 MCP** queries an existing model.
- **Excalidraw MCP** shows a scene inline.

Asking an MCP server to "draw the architecture" from a vague prompt reproduces every failure in §6.

## 6. Failure modes of LLM-made diagrams, and the guard for each

| Failure                                                                               | Guard                                                                                      |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Invented icon or shape names (render as blank boxes)                                  | `scripts/icons.py search/show/verify`; look at the render                                  |
| Unlabelled arrows, or "uses" everywhere                                               | D4: `validate` warns, `audit` `SEM003`/`SEM004`                                            |
| Arrows pointing in the data direction instead of from the initiator, or bidirectional | §3 step 4; flow matrix review                                                              |
| Containers, classes and servers on one diagram                                        | D2: choose `level` first; split views                                                      |
| 40 boxes on one canvas                                                                | D7: `validate` warns above 20; split by scope or level                                     |
| Overlapping boxes, edges through boxes, stacked parallel edges                        | Generator layout; look at the render                                                       |
| Colour as the only difference between flows                                           | D6: labels carry the protocol; legend explains colours                                     |
| No legend, no title, no date                                                          | D5, D1, D9: generator writes them; `audit` `SEM001`/`SEM002`                               |
| Duplicate ids after a merge or hand edit (silent loss in draw.io)                     | `audit` `DIO001`, namespaced generated ids                                                 |
| Unpinned renderer: looks different on GitHub                                          | D8: pinned Mermaid frontmatter, pinned includes, pinned versions in CI                     |
| Plausible but wrong facts (service limits, versions) inside labels                    | Labels describe _your_ system. Facts about tools come from the references, which are dated |

**Determinism (D8).** The generator derives ids from model ids, namespaces generated ids (`rel-3`, `arch-legend`), derives Excalidraw seeds from the title, and uses no randomness or timestamps. Rendering the same model twice gives byte-identical files (verified for every format), so diffs show real changes.

## 7. Verification checklist before you reply

- [ ] The brief is stated in the diagram title or question (D1); one level only (D2).
- [ ] Every element states what it is; technology is given where it matters (D3).
- [ ] Every relation has a verb label, protocol/port where it crosses a boundary, and an initiator direction; there are no bidirectional arrows (D4).
- [ ] A legend covers shapes, colours, line styles and icons (D5); colour never stands alone, and contrast ≥ 4.5:1 for text, ≥ 3:1 for marks (D6).
- [ ] ≤ about 20 elements, or a stated reason (D7).
- [ ] The source is committed next to the image; the renderer is pinned (D8). Owner, version and date are present (D9).
- [ ] An alt text and a long description are published (D10).
- [ ] **The file was rendered with the real tool and the image was looked at** (D11); `audit_diagrams.py` is clean or the findings are explained.
- [ ] The tool matches the destination and the next editor (D12).
