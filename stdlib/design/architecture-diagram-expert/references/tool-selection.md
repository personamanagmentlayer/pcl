# Tool selection

_Read before choosing a diagram tool or output format, when a user names one tool but the destination suggests another, or when you need to know what each `scripts/archdiagram.py` output keeps and loses._

**D12: the destination decides the tool.** Ask two things, in this order: _where will this be read_, and _who will change it next_. Taste comes third. **Rule 0 comes first:** if the repository or wiki already uses a tool and notation for this kind of diagram, use it. A second notation for the same thing is worse than a mediocre first one. Propose a change of tool as a costed option, never inside a task.

## 1. Decision tree

```
Is there an existing model (workspace.dsl, *.c4) or house tool for this?   → use it (Rule 0)
Where is it read?
├─ Markdown on GitHub / GitLab / Azure DevOps / MkDocs / Docusaurus / Obsidian
│     ├─ ≤ ~20 boxes, labelled flows             → Mermaid flowchart (pinned frontmatter)
│     ├─ needs official cloud icons on GitHub     → render to SVG in CI (D2, draw.io, diagrams), commit source + .svg
│     └─ C4 with several views of one system      → Structurizr or LikeC4 model, exported
├─ Confluence / Jira / slides / a document others edit by hand
│     → draw.io (generated, then edited) — .drawio, or editable .drawio.svg/.drawio.png
├─ A workshop, whiteboard, design session, "draft" feeling
│     ├─ plain file anyone can open              → Excalidraw
│     └─ the team lives on a tldraw canvas        → tldraw (.tldr)
├─ A docs site with many notations              → Kroki (self-hosted) in front of PlantUML/D2/Mermaid/…
├─ Network addressing (L3) / firewall review     → nwdiag + flow matrix (+ draw.io with Cisco/vendor shapes)
├─ Business process                               → BPMN (`--to bpmn`; bpmn-js, Camunda, draw.io BPMN2)
└─ Enterprise architecture                        → ArchiMate (`--to archimate` → Archi 5.10, BiZZdesign, Sparx EA)
```

## 2. Tools at a glance (verified 2026-10-18)

| Tool                   | Version              | Licence                   | Best at                                                 | Weak at                                               | Reference                              |
| ---------------------- | -------------------- | ------------------------- | ------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------- |
| Mermaid                | 12.2.0 / mmdc 12.0.0 | MIT                       | Inline in Markdown, PR review                           | Layout control, icons on hosted renderers, > 20 nodes | `references/mermaid.md`                |
| draw.io                | Desktop 32.3.0       | Apache 2.0                | Hand editing, 22 000+ vendor shapes, Confluence         | Diffs of coordinates; not a model                     | `references/drawio.md`                 |
| Excalidraw             | 0.18.1               | MIT                       | Whiteboard look, plain JSON                             | Formal reference docs, vendor icons                   | `references/excalidraw.md`             |
| tldraw                 | 5.5.2                | tldraw licence (SDK only) | Live canvas, SDK apps                                   | Strict schema, enum colours                           | `references/tldraw.md`                 |
| D2                     | 0.9.0                | MPL-2.0                   | Designed-looking diagram-as-code, legends, themes, TALA | Not rendered natively by code hosts                   | `references/d2-graphviz-and-others.md` |
| PlantUML / C4-PlantUML | 1.2026.9 / 2.14.0    | GPL…MIT jars              | Full C4 with legend/tags, UML, ArchiMate, nwdiag        | GitHub won't render; Graphviz dependency              | `references/plantuml-c4.md`            |
| Structurizr            | vNext 2026.09.19     | open core                 | Strict C4 model, many views                             | Cloud service gone (2026-09-30)                       | `references/structurizr-likec4.md`     |
| LikeC4                 | 1.60.0               | MIT                       | C4-like model with custom kinds, draw.io export         | Young DSL                                             | `references/structurizr-likec4.md`     |
| Graphviz               | 16.1.0               | EPL                       | Generated/huge graphs                                   | Presentation polish                                   | `references/d2-graphviz-and-others.md` |
| Python diagrams        | 0.25.1               | MIT                       | Cloud icons from code                                   | No legend, no manual layout                           | `references/d2-graphviz-and-others.md` |
| Kroki                  | 0.32.1               | MIT                       | One render API for 25+ notations                        | Must be self-hosted for private sources               | `references/plantuml-c4.md`            |

## 3. By destination

| Destination                       | Native                                                                     | Recommended                                                                                                                                                        |
| --------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GitHub                            | Mermaid (version unpublished, no custom icon packs)                        | Mermaid flowchart pinned to `look: classic`/`theme: default`/`layout: dagre`. Icon-heavy diagrams: committed `.drawio.svg` or a CI-rendered SVG next to its source |
| GitLab                            | Mermaid 11; PlantUML (GitLab.com); Kroki if the admin enables it           | Mermaid or PlantUML                                                                                                                                                |
| Azure DevOps wiki                 | Old Mermaid (8.13.9 on Server 2022.1): `graph`, not `flowchart`            | Mermaid `graph LR` with plain labels, or a committed SVG                                                                                                           |
| Confluence                        | draw.io app (Cloud and DC)                                                 | draw.io                                                                                                                                                            |
| Notion                            | Not confirmed by official docs                                             | Embed a rendered SVG/PNG                                                                                                                                           |
| Obsidian                          | Mermaid; Excalidraw plugin (`*.excalidraw.md`)                             | Mermaid or Excalidraw                                                                                                                                              |
| MkDocs Material                   | Mermaid via superfences (flowchart, sequence, state, class, ER officially) | Mermaid; other notations through Kroki                                                                                                                             |
| Docusaurus                        | `@docusaurus/theme-mermaid` (Mermaid 12)                                   | Mermaid                                                                                                                                                            |
| Slides                            | —                                                                          | draw.io → PDF/PNG; D2 → PPTX/PDF; Excalidraw frames                                                                                                                |
| Live workshop                     | —                                                                          | Excalidraw or tldraw                                                                                                                                               |
| Architecture review board / audit | —                                                                          | Structurizr/LikeC4 views + flow matrix + long description                                                                                                          |

## 4. By who edits next

| Next editor                           | Choose                                     | Why                         |
| ------------------------------------- | ------------------------------------------ | --------------------------- |
| Developers, in PRs                    | Mermaid, D2, PlantUML, LikeC4, Structurizr | Text diffs (D8)             |
| Architects maintaining many views     | Structurizr, LikeC4                        | One model, consistent views |
| Non-developers, by hand               | draw.io                                    | Familiar editor; Confluence |
| A workshop                            | Excalidraw, tldraw                         | Low ceremony                |
| Nobody (generated from code or infra) | Graphviz, D2, `diagrams`, LikeC4           | Regenerate instead of edit  |

A hand-edited copy of a generated diagram is a **fork**. Either regenerate it and give up the edits, or move the edits back into the model (`archdiagram.py import` reads draw.io, Excalidraw, tldraw and Mermaid flowcharts).

## 5. By diagram type

| Diagram                 | First choice                                              | Alternatives                                                          |
| ----------------------- | --------------------------------------------------------- | --------------------------------------------------------------------- |
| C4 context / container  | Mermaid flowchart (repo) or Structurizr/LikeC4 (model)    | C4-PlantUML, draw.io C4 library, D2 theme 303                         |
| C4 component            | Structurizr/LikeC4 (only if it adds value)                | C4-PlantUML                                                           |
| C4 dynamic / runtime    | Mermaid or PlantUML sequence                              | Structurizr `dynamic`, LikeC4 dynamic                                 |
| Deployment / cloud      | draw.io with vendor shapes; D2 with icons                 | Python diagrams, C4 deployment, Mermaid architecture-beta (no labels) |
| Network L3              | nwdiag + flow matrix                                      | draw.io Cisco19/Network2                                              |
| Threat model (DFD)      | draw.io DFD/ThreatModeling libraries, OWASP Threat Dragon | Mermaid flowchart with zones                                          |
| Data model              | Mermaid `erDiagram`                                       | draw.io ER, D2 `sql_table`                                            |
| Process                 | BPMN (bpmn-js, draw.io BPMN2)                             | Mermaid flowchart for simple flows                                    |
| Enterprise architecture | ArchiMate in Archi                                        | draw.io ArchiMate4, PlantUML ArchiMate                                |
| Strategy                | Mermaid `wardley-beta`                                    | —                                                                     |
| Workshop sketch         | Excalidraw                                                | tldraw                                                                |

## 6. What `archdiagram.py` produces from one model, and what each output loses

| Emitter              | Output                               | Keeps                                                                                                                                                                                | Loses or refuses                                                                                                                                                                                                                 |
| -------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mermaid`            | `.mmd` flowchart                     | Containment, kinds, labels with protocol/port, async dashes, category colours, legend subgraph, accTitle/accDescr                                                                    | Geometry (Mermaid lays out)                                                                                                                                                                                                      |
| `mermaid-c4`         | `.c4.mmd`                            | C4 vocabulary by `level`; network devices as typed containers                                                                                                                        | Legend, dashed lines (experimental C4); refuses DFD kinds                                                                                                                                                                        |
| `mermaid-arch`       | `.arch.mmd`                          | Icons, groups, sides consistent with the layout                                                                                                                                      | **Edge labels**, protocols, categories; one edge per pair                                                                                                                                                                        |
| `mermaid-seq`        | `.seq.mmd`                           | `step` order, typed participants, async arrows                                                                                                                                       | Containment                                                                                                                                                                                                                      |
| `drawio`             | `.drawio`                            | Everything: geometry, waypoints, vendor icon styles (`icon`), metadata in `<object>`, legend with real shapes                                                                        | —                                                                                                                                                                                                                                |
| `excalidraw`         | `.excalidraw`                        | Geometry, bound labels and arrows, cylinder caps, legend                                                                                                                             | Vendor shapes (no stencil library; icons need embedding)                                                                                                                                                                         |
| `tldraw`             | `.tldr`                              | Frames, bound elbow arrows, metadata                                                                                                                                                 | **Exact colours** (13-name enum: approximated, the legend states the mapping)                                                                                                                                                    |
| `d2`                 | `.d2`                                | Containers, shapes, classes, category colours, http icons                                                                                                                            | Geometry (D2 lays out)                                                                                                                                                                                                           |
| `plantuml`           | `.puml` (C4-PlantUML)                | C4 macros, tags with legend text, `SHOW_LEGEND()`                                                                                                                                    | Refuses DFD kinds                                                                                                                                                                                                                |
| `plantuml-seq`       | `.seq.puml`                          | Ordered steps                                                                                                                                                                        | Containment                                                                                                                                                                                                                      |
| `structurizr`        | `.dsl`                               | Model + context/container views + styles                                                                                                                                             | **Refuses** containers outside a `system`, and DFD/network models                                                                                                                                                                |
| `likec4`             | `.c4`                                | Custom kinds per model kind, async/data relationship kinds, index view                                                                                                               | Geometry                                                                                                                                                                                                                         |
| `dot`                | `.dot`                               | Clusters, HTML labels, `lhead`/`ltail` for container edges                                                                                                                           | Legend                                                                                                                                                                                                                           |
| `nwdiag`             | `.nw.puml`                           | Networks with CIDR, node IPs, cluster groups                                                                                                                                         | Flows (pair with `flows`)                                                                                                                                                                                                        |
| `flows`, `flows-csv` | Flow matrix                          | Initiator, zones, addresses, protocol, port, encryption, purpose; a "Gaps" section                                                                                                   | Picture                                                                                                                                                                                                                          |
| `archimate`          | `.archimate.xml` (Open Exchange 3.1) | Elements typed by layer, containment as Composition/Aggregation, one view with the generator's geometry and bendpoints, provenance and model data as properties (lossless re-import) | Arrows become named directed **Association** wherever ArchiMate forbids a Flow/Triggering/Access between the two types (checked against Archi's table); C4 has no 1:1 ArchiMate mapping (e.g. a `database` becomes a DataObject) |
| `bpmn`               | `.bpmn` (BPMN 2.0 + DI)              | Pools, lanes, tasks, events, XOR/AND gateways, data stores, sequence/message flows, layout with lanes filling the pool; model data in `documentation` (lossless re-import)           | **Refuses** models without process kinds and C4/network kinds (except a top-level person/system as a black-box pool); event types (timer, message) are not inferred: intermediate events are written as _none_ events            |
| `describe`           | Markdown                             | The accessible long description (D10)                                                                                                                                                | —                                                                                                                                                                                                                                |

`render --to all` writes every format that can express the model, and reports the others as `skip` with the reason.

## 7. MCP servers for diagramming

| Server                                                                     | Official?                                                        | Use with this skill                                                                                                                          |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| draw.io `@drawio/mcp` 1.9.0, hosted `https://mcp.draw.io/mcp`              | Yes (jgraph)                                                     | `search_shapes` to confirm vendor styles; `open_drawio_xml` to hand a generated `.drawio` to an editor; `create_diagram` for inline previews |
| Structurizr MCP (`structurizr/mcp`, `https://mcp.structurizr.com/mcp`)     | Yes                                                              | Validate generated DSL; export a view to Mermaid or C4-PlantUML                                                                              |
| LikeC4 `@likec4/mcp` 1.60.0                                                | Yes (monorepo)                                                   | Query and edit a LikeC4 model                                                                                                                |
| Excalidraw MCP (`https://mcp.excalidraw.com`)                              | Under the excalidraw org; install links point to a personal repo | Show a generated scene inline; export a share URL                                                                                            |
| Mermaid Chart MCP                                                          | Publisher-listed as official (third-party directory)             | Mermaid rendering and editing in Mermaid Chart                                                                                               |
| `mcp-mermaid` (hustcc), `drawio-mcp` (Sujimoshi), other Excalidraw servers | Community                                                        | Only when the official ones do not fit; review what they send where                                                                          |

An MCP server renders or edits. It does not decide what the diagram should say. Keep the brief, the model, the legend and the verification in the skill's workflow (`references/ai-generation.md`), and use the servers as output devices.

## 8. Licensing quick check

- **Rendering your own diagrams** with Mermaid (MIT), draw.io (Apache 2.0), Excalidraw (MIT), D2 (MPL-2.0), Graphviz (EPL), LikeC4 (MIT) or Kroki (MIT) carries no obligation on the diagram.
- **PlantUML** ships one jar per licence (GPL, LGPL, Apache, BSD, EPL, MIT). Pick the jar that matches your distribution if you _ship_ PlantUML.
- **tldraw**: the licence applies only when the SDK runs in production. A `.tldr` file is data.
- **Structurizr**: `local`, `export` and `playground` are free; prebuilt `server` binaries need a licence.
- **Vendor icons** (AWS, Azure, GCP) come with usage terms: unmodified, for the product they name, in architecture diagrams and documentation. They are not yours to recolour.
