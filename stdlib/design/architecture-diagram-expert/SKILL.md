---
name: architecture-diagram-expert
version: 1.0.0
category: design
description: >-
  Designs, generates, converts and audits architecture diagrams of every kind — C4, cloud and
  multi-cloud topologies with official AWS/Azure/GCP/Kubernetes icons, network diagrams (subnets,
  CIDR, zones, firewall flows), sequence, DFD/threat models, ER, event-driven, RAG and agentic systems,
  BPMN, ArchiMate, Wardley — in draw.io, Excalidraw, tldraw, Mermaid, D2, PlantUML/C4-PlantUML,
  Structurizr, LikeC4, Graphviz, nwdiag, BPMN 2.0 and ArchiMate exchange. One neutral model renders to all of them with a real
  layout, every output proven by the real renderer; lossless import back from draw.io, Excalidraw,
  tldraw and Mermaid; verified icon catalogue; audit harness. Use whenever someone asks for an
  architecture, infrastructure, network, cloud, deployment, sequence or data-flow diagram or schema,
  wants one converted, reviewed, reproduced from a screenshot or kept in sync with the code — even if
  they only say "draw", "schéma", "diagramme", "draw.io", "Excalidraw", "tldraw", "Mermaid" or paste an
  image of a diagram.
license: Apache-2.0
tags:
  [
    architecture-diagrams,
    c4-model,
    drawio,
    excalidraw,
    tldraw,
    mermaid,
    d2,
    plantuml,
    structurizr,
    likec4,
    graphviz,
    network-diagrams,
    cloud-icons,
    aws,
    azure,
    gcp,
    kubernetes,
    threat-modeling,
    docs-as-code,
    accessibility,
  ]
allowed-tools:
  - Read
  - Write
  - Edit
  - Grep
  - Glob
  - Bash(python:*, python3:*, pip:*, npm:*, npx:*, node:*, mmdc:*, d2:*, java:*, plantuml:*, dot:*, drawio:*, xvfb-run:*, likec4:*, docker:*, git:*)
dependencies: []
author: pcl-stdlib
---

# Architecture Diagram Expert

A diagram is an argument about a system, made with shapes. It has a reader, a question, and a
claim; everything on the page either serves the claim or competes with it. Almost every bad
architecture diagram fails the same way: it answers no particular question for no particular
reader, so it shows everything at once — boxes of four abstraction levels, unlabeled lines, icons
nobody can name, a colour code nobody wrote down — and it is wrong six weeks later because the
picture was the only copy of the model.

This skill treats a diagram as **a view of a model** (ISO/IEC/IEEE 42010 vocabulary: a view, for
stakeholders, addressing concerns, built with a viewpoint's conventions). The model is text in the
repository; pictures are rendered from it, in whichever tool the reader uses, and are proven to open
by rendering them — never by reading the generated file and hoping.

## Rule 0 — the convention that exists wins

If the repository or the team already has diagrams, their **tool, notation, palette, icon set and
file location are decided**. Add the new view in that convention even where this skill would choose
otherwise: a documentation set in two notations is worse than one in a mediocre notation, because
every reader must learn both and nothing can check either.

Two things override Rule 0, because they are defects, not conventions:

- **A diagram that cannot be read without its author** — no title, no legend, unlabeled arrows,
  colour as the only carrier of meaning. Fix it, and say what you fixed.
- **A diagram whose only source is a binary picture** (PNG/JPG with no editable source, a compressed
  draw.io file nobody can diff). Recover it into a model (mode REVERSE) and keep the picture as an
  export.

Changing the team's tool or notation is a **costed proposal**, never a side effect of a task.

## 1. Pick a mode

| Mode          | Trigger                                                                                | Output                                                                                              |
| ------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| **CREATE**    | "Draw / make a diagram / schéma of…", a design to explain, a doc that needs a picture  | Brief → model → rendered views in the target tool(s) → legend, alt text, long description           |
| **CONVERT**   | "Turn this Mermaid into draw.io", "we're moving to Excalidraw/tldraw/D2/Structurizr"   | `import` → model → `render` in the new tool(s), with what each format loses stated                  |
| **REVERSE**   | A screenshot, a whiteboard photo, a PNG in a wiki, a slide                             | An inventory of what the image shows → a model → re-rendered editable diagram + list of ambiguities |
| **REVIEW**    | "Is this diagram good?", a PR touching diagrams, a diagram set you inherited           | Findings ranked by what misleads the reader, each with its fix (audit harness + checklist)          |
| **ESTABLISH** | "How should we do diagrams?", docs-as-code, C4 for a whole estate, diagrams that drift | Viewpoint set, model-based toolchain, repo layout, CI render + audit, ownership                     |

Modes compose: a REVIEW that finds a picture-only diagram becomes REVERSE then CREATE; ESTABLISH
starts with REVIEW of what exists (Rule 0).

## 2. The invariants

|         | Invariant                                                                                                                                                                                                                                          | Checked by                                                                      |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| **D1**  | One question, one audience: the title states scope and the question the diagram answers.                                                                                                                                                           | `validate` (D1), `SEM001`                                                       |
| **D2**  | One level of abstraction per diagram (C4 level, network layer…).                                                                                                                                                                                   | brief + review                                                                  |
| **D3**  | Every element states what it is: name, type, technology (when technical), responsibility.                                                                                                                                                          | `validate` (D3), `SEM007`                                                       |
| **D4**  | Every relationship is directed and labelled with intent (a verb phrase); across a process or network boundary it states protocol/port; arrows have **one declared meaning** — initiator for dependency and network views, data direction for DFDs. | `validate` (D4), `SEM003`, `SEM004`, `MMD006`, flow-matrix gaps                 |
| **D5**  | Notation is self-describing: a legend explains every shape, colour, line style, icon and border.                                                                                                                                                   | generator legends, `SEM002`, `PUML002`                                          |
| **D6**  | Colour never carries meaning alone; text ≥ 4.5:1, graphical marks ≥ 3:1 (WCAG 1.4.1/1.4.3/1.4.11); readable in greyscale.                                                                                                                          | palette (measured), `DIO007`, review                                            |
| **D7**  | Bounded density: ≲ 20 elements, minimal crossings, one flow direction; split by scope or level rather than shrink.                                                                                                                                 | `validate` (D7), `SEM005`, `SEM006`                                             |
| **D8**  | The source of truth is text in version control (model or diagram-as-code); images are build artefacts; editable exports embed their source; renderer versions pinned.                                                                              | `DIO006`, `MMD001`, `MMD004`, `PUML001`, `DSL001`, `DOC001`                     |
| **D9**  | Provenance & freshness on the diagram: owner, date, version, status.                                                                                                                                                                               | `validate` (D9), `DOC002`                                                       |
| **D10** | Accessible equivalent: short alt text + long description generated from the same model.                                                                                                                                                            | `render --to describe`, `MMD003`, `A11Y001`, `A11Y002`                          |
| **D11** | Format integrity: generated files open in the target tool without repair — proven by rendering.                                                                                                                                                    | `DIO001`–`DIO005`, `EXC001`–`EXC004`, `TLD001`–`TLD006`, `MMD002`, real renders |
| **D12** | The destination decides the tool: where it is read, who edits it, what renders it.                                                                                                                                                                 | brief (§3), `references/tool-selection.md`                                      |

## 3. The brief — answer before drawing

1. **Question** — what must the reader be able to answer after 30 seconds? (becomes the title + `question`)
2. **Reader** — who, and what do they already know? (sets level, vocabulary, density)
3. **Level / viewpoint** — C4 level, network layer, runtime vs static, data vs control flow (D2).
4. **Destination** — GitHub/GitLab Markdown, Confluence, a slide, a whiteboard session, a printed
   runbook, an architecture repository (D12 → tool).
5. **Editors** — who changes it next, with what (diagram-as-code for engineers, draw.io for mixed
   teams, Excalidraw/tldraw for workshops).
6. **Lifetime** — one meeting (sketch it) or the system's life (model it, render it in CI).

`assets/DIAGRAM-BRIEF.template.md` is the one-page form. Its first line — "This diagram answers **_
for _**" — is the most useful sentence in the whole process.

## 4. Choose the diagram, then the tool

**Diagram type** from the question — `references/diagram-catalog.md` (48 types in 10 families, each
with its notation, best tool, template in `assets/templates/` and top pitfall). The usual answers:

| Question                                                                 | Diagram                                 |
| ------------------------------------------------------------------------ | --------------------------------------- |
| What is this system and who/what does it touch?                          | C4 system context                       |
| What are the deployable units and how do they talk?                      | C4 container                            |
| What runs where, on which infrastructure?                                | C4 deployment / cloud topology          |
| What happens, in order, for one scenario?                                | dynamic (numbered) or sequence          |
| Where can data be attacked?                                              | DFD with trust boundaries (STRIDE)      |
| Which networks, addresses and flows exist?                               | L3 network + flow matrix                |
| How is data structured?                                                  | ER / logical data model                 |
| How does an AI request flow (RAG, agents)?                               | container + numbered steps, or sequence |
| Who does which step, where are the decisions and hand-offs?              | BPMN process (pools, lanes, gateways)   |
| How do business, application and technology layers depend on each other? | ArchiMate view                          |

**Tool** from the destination (D12) — `references/tool-selection.md`:

| Destination / need                                               | First choice                               | Also                                       |
| ---------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------ |
| Markdown on GitHub/GitLab, rendered inline                       | Mermaid (pinned frontmatter)               | D2/PlantUML via CI-rendered SVG            |
| Polished, hand-tuned, vendor icons, mixed-skill editors          | draw.io (`.drawio`, `.drawio.svg`)         | —                                          |
| Workshop / whiteboard / sketch                                   | Excalidraw, tldraw                         | —                                          |
| Many views of one model, kept consistent                         | LikeC4, Structurizr                        | —                                          |
| Text-first, beautiful layout                                     | D2 (dagre, ELK, TALA bundled since 0.9)    | Graphviz                                   |
| Existing PlantUML estate, C4 macros, UML breadth                 | C4-PlantUML / PlantUML                     | Kroki for rendering                        |
| L3 network addressing                                            | nwdiag (PlantUML)                          | draw.io network libraries                  |
| Business process for analysts, Camunda, bpmn.io                  | BPMN 2.0 XML (`--to bpmn`)                 | draw.io / D2 / Mermaid from the same model |
| Enterprise-architecture repository (Archi, BiZZdesign, Sparx EA) | ArchiMate Open Exchange (`--to archimate`) | PlantUML ArchiMate template                |

## 5. The workflow — model, render, look, audit

```bash
S=scripts                                       # paths relative to this skill
python3 $S/archdiagram.py validate model.json   # structure errors + D1/D3/D4/D7/D9 warnings
python3 $S/archdiagram.py render model.json --to drawio,excalidraw,tldraw,mermaid,describe -o out/
python3 $S/archdiagram.py render model.json --to all -o out/   # every format that can express the model
python3 $S/archdiagram.py import legacy.drawio -o model.json    # also .excalidraw, .tldr, Mermaid, .bpmn, ArchiMate .xml
python3 $S/audit_diagrams.py docs/ --fail-on warn             # lint every diagram in a tree
python3 $S/icons.py search "api gateway"                      # never guess an icon name
```

1. **Write the brief** (§3), then the **model** (`assets/model.schema.json`; examples in
   `assets/examples/`). Model the system, not the picture: elements with `kind`, `technology`,
   `description`, `parent`; relations with `label` (verb phrase), `technology`, `port`,
   `interaction`, `step`, `category`.
2. **Validate** until no errors and no warning you cannot defend.
3. **Render** to the destination's tool. The generator lays out a compound layered graph (containers
   laid out recursively, orthogonal channel routing that spreads edges over separate channels, labels on distinct
   segments, obstacle detours) and writes the legend, title block and provenance line itself.
4. **Render with the real tool and look at it** — `references/ai-generation.md` §verification: mmdc,
   draw.io CLI, d2, PlantUML, Excalidraw `restore()`+export, tldraw store load, bpmn-moddle + bpmn-js,
   ArchiMate XSD + Archi's relationship table, Structurizr CLI `validate`. Generated ≠ correct
   until a real renderer has opened it (D11). Then look at the picture as the reader would.
5. **Audit** (`audit_diagrams.py`) and run the human pass (`assets/REVIEW.checklist.md`): the
   30-second test, the greyscale test, the read-aloud test with the long description.
6. **Deliver** the source and the export side by side, with alt text and the long description (D10).
   Hand-tune positions in draw.io/Excalidraw/tldraw if needed, then `import` the file back: every
   generated file embeds its elements' and relations' full model data, so the round-trip is lossless
   (icons, badges, CIDR, IP, port, encryption, category, provenance) while what you changed in the
   picture — names, labels, containment, connections — wins. Generated layout is not kept: either keep
   regenerating from the model, or declare the hand-tuned file the source and stop regenerating it.

### The neutral model in one screen

```json
{
  "title": "Shop — container view",
  "question": "Which deployable units…?",
  "audience": "Engineering",
  "level": "container",
  "direction": "LR",
  "layout": "uniform",
  "owner": "platform-architecture",
  "version": "1.2.0",
  "updated": "2026-10-18",
  "status": "current",
  "elements": [
    { "id": "aws", "kind": "region", "name": "AWS Cloud", "icon": "aws/cloud" },
    {
      "id": "vpc",
      "kind": "network",
      "name": "Prod VPC",
      "cidr": "10.0.0.0/16",
      "icon": "aws/vpc-group",
      "parent": "aws"
    },
    {
      "id": "web",
      "kind": "container",
      "name": "Web App",
      "technology": "Next.js",
      "parent": "vpc"
    },
    {
      "id": "api",
      "kind": "container",
      "name": "Orders API",
      "technology": "Go on Lambda",
      "description": "Validates and places orders",
      "parent": "vpc",
      "icon": "aws/lambda"
    }
  ],
  "relations": [
    {
      "from": "web",
      "to": "api",
      "label": "Places orders",
      "technology": "HTTPS",
      "port": "443",
      "encrypted": true,
      "interaction": "sync",
      "step": 2,
      "category": "ingress"
    }
  ]
}
```

- **kinds** — C4: `person system container component database queue storage node service`; DFD:
  `process actor`; groups: `group zone network region cluster`; network: `server vm client router
switch firewall loadbalancer gateway vpn dns cdn waf internet`; process (BPMN-style): `task start end
event decision fork`, groups `lane pool` (lanes are stacked full-width in their pool and share one
  column per step, so parallel branches line up). Any element with children is drawn as a boundary.
- **interaction** — `sync` (solid), `async` (dashed), `data` (dotted), `dependency` (dashed, open head).
- **category** — a flow family (SQL, ingress, secrets…): its own colour (all ≥ 4.5:1 on white) and its
  own legend row; the label still states the protocol, so colour is never alone (D6).
- **layout** — `uniform` keeps one flow direction everywhere (D7); `balanced` lets nested containers
  turn to keep a 16:10-ish page for deep network nesting.
- **icon / badges** — canonical ids from the catalogue (§6); unknown icons are a validation error.

### Emitters and what each loses

| `--to`                        | Output                                                                                                     | Loses / requires                                                                                                                                                               |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `drawio`                      | `.drawio` uncompressed, geometry, vendor icons & containers, legend                                        | — (most faithful)                                                                                                                                                              |
| `excalidraw`                  | `.excalidraw` scene, bound arrows & labels, embedded SVG icons                                             | cylinders drawn as box + cap                                                                                                                                                   |
| `tldraw`                      | `.tldr` pinned to tldraw 5.5.2 schema, bindings, frames, embedded icons                                    | palette mapped to tldraw's 13 named colours                                                                                                                                    |
| `mermaid`                     | flowchart, pinned `look`/`theme`, classDefs, legend subgraph, accTitle/accDescr                            | `--mermaid-icons` needs registered packs (not on GitHub)                                                                                                                       |
| `mermaid-c4`                  | C4Context/Container/Component/Deployment                                                                   | experimental in Mermaid: no legend, order-driven layout                                                                                                                        |
| `mermaid-arch`                | architecture-beta with Iconify icons                                                                       | **no edge labels**; one edge per pair                                                                                                                                          |
| `mermaid-seq`, `plantuml-seq` | sequence from `step`-ordered relations                                                                     | structure (groups)                                                                                                                                                             |
| `d2`                          | D2 with classes, containers, icons written to `icons/`                                                     | —                                                                                                                                                                              |
| `plantuml`                    | C4-PlantUML with tags and `SHOW_LEGEND()`                                                                  | DFD kinds; icons                                                                                                                                                               |
| `structurizr`                 | workspace DSL, hierarchical ids, theme tags                                                                | requires containers inside a `system`                                                                                                                                          |
| `likec4`                      | specification + model + view, bundled icons                                                                | —                                                                                                                                                                              |
| `dot`                         | Graphviz with clusters (`lhead`/`ltail`)                                                                   | icons                                                                                                                                                                          |
| `nwdiag`                      | PlantUML L3 network view                                                                                   | needs `network` elements with `cidr`                                                                                                                                           |
| `flows`, `flows-csv`          | flow matrix (initiator → listener, port, encryption, zones) + gaps                                         | —                                                                                                                                                                              |
| `archimate`                   | ArchiMate 3.1 Open Exchange (elements, relationships, layer folders, one laid-out view)                    | arrow kept only where ArchiMate allows it (Flow / Triggering / Access); otherwise a named, directed Association — every relationship is checked against Archi's validity table |
| `bpmn`                        | BPMN 2.0 XML with DI: pools, lanes, tasks, events, XOR/AND gateways, data stores, sequence & message flows | needs process kinds; C4/network kinds other than a top-level person/system (black-box pool) are refused                                                                        |
| `describe`                    | long description (Markdown) for alt text / screen readers (D10)                                            | —                                                                                                                                                                              |

## 6. Icons — cloud, services, apps, network

`references/icons.md`. The bundled catalogue maps **217 canonical icons** (AWS 59 incl. official
containers AWS Cloud/Region/VPC/AZ/public & private subnet/security group, Azure 38, Google Cloud 26,
Kubernetes 21, network 20, technology logos 53) to every tool, and an index of **8,619 draw.io shapes**
from 35 libraries (AWS4, Azure2, GCP, Kubernetes, Cisco19, Network, Alibaba, IBM, Office, ArchiMate 3/4,
BPMN, EIP, DFD, Threat Modeling…) gives the exact style draw.io itself uses. Rules: search, never
guess; never alter vendor artwork (AWS CC-BY-ND, Azure "don't crop, flip, rotate, distort", Cisco "may
not alter"); every icon used appears in the legend; every icon keeps a text label with name and type.

## 7. Networks and flows

`references/network-diagrams.md`. Choose the layer (L1/L2/L3/flows/cloud topology) before drawing.
On network views the **arrow goes from the initiator to the listener** with `protocol :port` — which
exposes outbound tunnels (cloudflared, SSM, ngrok: the inside opens the connection), pull-based agents
and replication direction. `render --to flows` turns the diagram into the firewall/NSG/SG flow
matrix and flags zone-crossing flows without a port or in plaintext.

## 8. REVERSE — from an image to a model

1. Inventory, in this order: containers (outermost first) with their labels, CIDRs, addresses; nodes
   with name/type/technology/icon; arrows with label, direction, line style, colour.
2. Recover the semantics the picture blurred: arrow meaning (initiator vs data), which colour means
   what (write the legend the original lacked), what icons depict (search the catalogue).
3. Write the model; render to the original tool and to the destination; compare side by side; list
   every ambiguity you resolved by assumption (e.g. "arrow 'tunnel provider → edge' reversed: the
   tunnel agent on edge opens the tunnel outbound").

`assets/examples/preprod-network.json` (a fictitious staging network) shows the result: the flow
matrix makes the outbound tunnel and the single inbound fallback path explicit.

## 9. Verification levels

| Level         | What                                                                                                          | How                                                                                                                                                                                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 — structure | model valid, files parse, ids unique, bindings resolve                                                        | `validate`, `audit_diagrams.py`                                                                                                                                                                                                                                          |
| 2 — render    | the real tool opens and draws it                                                                              | mmdc 12, draw.io CLI (`xvfb-run`), d2, PlantUML, Graphviz, LikeC4 `validate`, Structurizr CLI `validate`, Excalidraw `restore()`+`exportToSvg`, tldraw `createTLStore`, bpmn-moddle + bpmn-js `importXML`, ArchiMate 3.1 XSD (commands in `references/ai-generation.md`) |
| 3 — reading   | a person answers the question in 30 s; greyscale print still works; the long description read aloud is enough | `assets/REVIEW.checklist.md`                                                                                                                                                                                                                                             |

Level 3 is the one that finds the most and the one no script can do. Never skip it on a diagram
that will be published.

## 10. Reference map

| Read                                                                                                                                             | When                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| `references/fundamentals.md`                                                                                                                     | framing a diagram, viewpoints, 42010/arc42/4+1, what "done" means                 |
| `references/diagram-catalog.md`                                                                                                                  | choosing among 48 diagram types; templates                                        |
| `references/c4-model.md`                                                                                                                         | anything C4: levels, notation, checklist, queues, microservices                   |
| `references/visual-language.md`                                                                                                                  | layout, routing, colour, typography, legends, accessibility                       |
| `references/icons.md`                                                                                                                            | cloud/service/app/network icons, licences, per-tool integration                   |
| `references/network-diagrams.md`                                                                                                                 | L2/L3, cloud networks, zoning, initiator rule, flow matrix                        |
| `references/tool-selection.md`                                                                                                                   | which tool for which destination; what each emitter loses; MCP servers            |
| `references/mermaid.md` · `drawio.md` · `excalidraw.md` · `tldraw.md` · `plantuml-c4.md` · `structurizr-likec4.md` · `d2-graphviz-and-others.md` | tool specifics, versions, pitfalls verified by rendering                          |
| `references/ai-generation.md`                                                                                                                    | generating reliably as an agent; render-and-look loop; reverse-engineering images |
| `references/docs-as-code.md`                                                                                                                     | repo layout, CI rendering + audit, embedding, freshness                           |

## 11. Scripts and assets

| Path                                  | What                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/archdiagram.py`              | model → 19 formats; `validate`, `render`, `describe`, `import` (draw.io, Excalidraw, tldraw, Mermaid, BPMN, ArchiMate), `formats`                                                                                                                                                                                                                 |
| `scripts/audit_diagrams.py`           | 46 checks across draw.io, Excalidraw, tldraw, Mermaid, PlantUML, D2, Structurizr, BPMN, ArchiMate, Markdown, model JSON; `--json`, `--fail-on`, `--only/--skip`, `--list-checks`                                                                                                                                                                  |
| `scripts/icons.py`                    | icon search / resolve / SVG fetch & cache / verify                                                                                                                                                                                                                                                                                                |
| `assets/model.schema.json`            | JSON Schema of the neutral model                                                                                                                                                                                                                                                                                                                  |
| `assets/DIAGRAM-BRIEF.template.md`    | the one-page brief                                                                                                                                                                                                                                                                                                                                |
| `assets/REVIEW.checklist.md`          | the human review pass                                                                                                                                                                                                                                                                                                                             |
| `assets/examples/`                    | `shop-containers` (C4 container), `rag-aws` (AWS icons, numbered RAG flow), `preprod-network` (fictitious staging: KVM host, NAT bridge, K3s, WireGuard link to DEV, zero-trust tunnel, S3 backups), `azure-ebs-network` (VNet/subnets/AZ/NSG, Azure icons), `order-fulfilment-bpmn` (pool, 3 lanes, XOR + AND gateways, timer event, data store) |
| `assets/templates/`                   | 33 ready-to-edit templates (sequence, state, ER, DFD, Wardley, roadmap, mindmap, C4-PlantUML, ArchiMate, nwdiag, Structurizr, LikeC4, k8s, RAG, agentic system, landing zone, DR…)                                                                                                                                                                |
| `assets/icons/`                       | `catalog.json` (217 verified icons), `drawio-shapes.json.gz` (8,619 shapes)                                                                                                                                                                                                                                                                       |
| `assets/archimate-relationships.json` | Archi's ArchiMate 3.2 relationship validity table (MIT, notice inside) used by the `archimate` emitter                                                                                                                                                                                                                                            |
| `tests/`                              | pytest suite for the three scripts (clean + defective fixtures)                                                                                                                                                                                                                                                                                   |

Tool versions this skill was verified against (2026-10-18): Mermaid 12.2 / mermaid-cli 12.0, draw.io
32.5.5 (Desktop CLI 32.3.0), Excalidraw 0.18.1, tldraw 5.5.2, D2 0.9, PlantUML 1.2026.9 (C4-PlantUML
2.14), LikeC4 1.60, Structurizr vNext (2026.09.19; DSL validated with the standalone CLI 2025.11.09 on
Java 21), Graphviz 16.1, bpmn-js 18.31 / bpmn-moddle 10.3, ArchiMate Open Exchange XSD 3.1. A version named here is a starting
point to confirm against the project's lockfile, never a fact to quote.
