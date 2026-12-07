# D2, Graphviz, Python `diagrams`, and the rest of the field

_Read when you want diagram-as-code with better layout than Mermaid (D2), a graph engine for generated or very large graphs (Graphviz), a Python script that draws a cloud diagram with official icons (`diagrams`), or when someone names Eraser, Kroki, bpmn-js, Archi, Ilograph, IcePanel, Pikchr, nomnoml or Markmap._

## 1. D2 (Terrastruct, https://d2lang.com)

**Choose D2** for text-sourced diagrams that should look designed:

- real containers, many shapes, layout engines you can switch;
- **legends**, themes including a C4 theme and a colour-blind-safe theme;
- sketch mode, and multi-board compositions (layers, scenarios, steps).

**Do not choose D2** when the destination renders Markdown natively (GitHub won't render D2), or when people will edit by hand.

| Fact           | Value                                                                                                                                                                                                                                | Source                                     |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------ |
| Latest         | **v0.9.0** (2026-09-07). **TALA is open source and bundled** (`--layout=tala`, no key). About 10× faster SVG rendering. PNG/PDF/PPTX/GIF without Playwright                                                                          | https://d2lang.com/releases/0.9.0          |
| Earlier        | 0.8.2 (native Go Dagre/ELK, GIF export); 0.7.x (`c4-person`, **legends**, `d2 validate`, ASCII output, `cross` arrowhead)                                                                                                            | https://github.com/terrastruct/d2/releases |
| Licence        | MPL-2.0. Module path is now `github.com/d2lang/d2`                                                                                                                                                                                   | LICENSE.txt                                |
| Layout engines | `dagre` (default), `elk`, `tala`; `d2 layout` lists them                                                                                                                                                                             | https://d2lang.com/tour/layouts/           |
| Themes         | Light: 0 Neutral Default, 1 Neutral Grey, 3 Flagship, 4 Cool Classics, 5 Mixed Berry Blue, 6 Grape Soda, 7 Aubergine, **8 Colorblind Clear**, 100–105, 300 Terminal, 301 Terminal Grayscale, 302 Origami, **303 C4**. Dark: 200, 201 | d2themes catalog                           |

Verified rendering (D2 WASM build, ELK layout, legend):

```
vars: {
  d2-config: {
    layout-engine: elk
    theme-id: 0
  }
  d2-legend: {
    c: "Container" {class: container}
    q: "Queue" {shape: queue; class: container}
    c -> q: "Asynchronous message" {style.stroke-dash: 5}
  }
}
direction: right
title: "Shop — container view" {
  shape: text
  near: top-center
  style.font-size: 24
}

classes: {
  container: {
    style.fill: "#2D6DB5"
    style.stroke: "#1F4E85"
    style.font-color: "#FFFFFF"
  }
  person: {
    style.fill: "#08427B"
    style.stroke: "#052E56"
    style.font-color: "#052E56"
  }
}

customer: "Customer\n[Person]" {shape: person; class: person}
shop: "Shop [Software System]" {
  style.stroke-dash: 4
  style.fill: transparent
  api: "Orders API\n[Container: Go]" {class: container}
  db: "Orders DB\n[Database: PostgreSQL]" {shape: cylinder; class: container}
  bus: "Order events\n[Queue: Kafka]" {shape: queue; class: container}
}
customer -> shop.api: "Places orders\n[HTTPS :443]"
shop.api -> shop.db: "Reads and writes\n[SQL/TLS :5432]"
shop.api -> shop.bus: "Publishes OrderPlaced\n[Kafka/TLS]" {style.stroke-dash: 5}
```

**Essentials and verified pitfalls:**

- **Containers are nesting or dot paths** (`shop.api`). Edges reference full paths.
- **Shapes:** rectangle, square, page, parallelogram, document, cylinder, queue, package, step, callout, stored_data, person, c4-person, diamond, oval, circle, hexagon, cloud. Special shapes: `sql_table`, `class`, `sequence_diagram`, `image`.
- **`shape: person` draws its label _below_ the figure, on the canvas.** A white label (the usual "white on dark fill") becomes invisible. We hit this and fixed it: the person class uses a dark `font-color`.
- **Legend:** `vars.d2-legend` holds sample shapes and connections. They do not appear in the diagram (D5).
- **Titles:** a `text` shape `near: top-center` is reliable. A Markdown title with a `##` heading was clipped in one of our renders.
- **Icons:** `icon: https://icons.terrastruct.com/…` on any shape, or `shape: image` for icon-only nodes. D2 0.7 adds connection icons.
- **Composition:** `layers` (independent boards), `scenarios` (inherit from the base), `steps` (inherit from the previous step). Export them to PDF/PPTX for slides.
- **Grids:** `grid-rows`, `grid-columns`, `grid-gap` — useful for capability maps and layered "platform" pictures.
- **Engine limits:**
  - dagre and ELK accept `direction` globally only;
  - dagre forbids edges from an ancestor to a descendant;
  - ELK supports container width/height;
  - ASCII output needs ELK or TALA.
- **The WASM build (`@terrastruct/d2`) keeps Node alive after rendering.** Call `process.exit(0)` in scripts, or the CI step times out after a successful render. We hit this.

**CLI:**

```
d2 --layout elk --theme 0 --pad 40 in.d2 out.svg
d2 --sketch in.d2 out.png
d2 validate in.d2
d2 fmt in.d2
d2 -w in.d2 out.svg
```

Other flags: `--dark-theme`, `--scale`, `--center`, `--bundle`, `--timeout`, `--stdout-format`, `--ascii-mode`, `--tala-seeds`. Each flag has a `D2_*` environment variable. Output formats are svg, png, pdf, pptx, gif and txt.

**Generator.** `archdiagram.py render --to d2` emits:

- `direction`, a Markdown title and a class per style key (from the contrast-checked palette);
- nested containers, typed labels, and shapes person/cylinder/queue/oval;
- `icon:` for http(s) icon URLs and `link:` for element URLs;
- dashes per interaction, and stroke/font colour per flow category.

## 2. Graphviz (DOT)

- **Choose it** for generated graphs (dependency graphs, call graphs, Terraform graphs), very large graphs, or as the engine under another tool.
- **Do not choose it** for presentation-grade architecture diagrams: shapes and icons are limited.
- **Versions.** Latest stable on the download page is **16.1.0** (https://graphviz.org/download/). Our runner had 2.43, which proves how far CI images lag: pin the version in CI (D8). Licence EPL.

**Engines:**

| Engine      | Layout                                  |
| ----------- | --------------------------------------- |
| `dot`       | Hierarchical — the one for architecture |
| `neato`     | Spring model                            |
| `fdp`       | Force-directed                          |
| `sfdp`      | Scalable force-directed                 |
| `circo`     | Circular                                |
| `twopi`     | Radial                                  |
| `osage`     | Clustered                               |
| `patchwork` | Treemap                                 |

**Rules and verified pitfalls:**

- **`edge`, `node`, `graph`, `digraph`, `subgraph` and `strict` are keywords.** A model element called `edge` broke our DOT output with "syntax error near 'edge'". **Quote every id** (`"edge" -> "api"`). The generator does.
- **Clusters:** a subgraph whose name starts with `cluster`, or with `cluster=true`. **An edge cannot end on a cluster.** Point it at a member node and clip it with `compound=true` + `lhead="cluster_x"` / `ltail="cluster_x"` (dot only). The generator does this for relations to or from containers.
- **`splines=ortho` drops edge labels in dot.** Use `xlabel` or `splines=polyline`.
- **HTML-like labels** (`label=<<B>Name</B><BR/>[Container: Go]>`) give typed, multi-line labels. Fill colours need `style=filled`.

Verified rendering:

```
digraph "Shop" {
  label="Shop — container view"; labelloc=t; fontname="Helvetica";
  rankdir=LR; compound=true; nodesep=0.6; ranksep=1.0;
  node [fontname="Helvetica", fontsize=11, shape=box, style="filled,rounded"];
  edge [fontname="Helvetica", fontsize=10];
  "customer" [label=<<B>Customer</B><BR/>[Person]>, fillcolor="#08427B", fontcolor="#FFFFFF"];
  subgraph "cluster_shop" {
    label="Shop [Software System]"; style="dashed,rounded";
    "api" [label=<<B>Orders API</B><BR/>[Container: Go]>, fillcolor="#2D6DB5", fontcolor="#FFFFFF"];
    "edge" [label=<<B>Edge proxy</B><BR/>[Container: HAProxy]>, fillcolor="#2D6DB5", fontcolor="#FFFFFF"];
    "db" [label=<<B>Orders DB</B><BR/>[Database: PostgreSQL]>, shape=cylinder, fillcolor="#2D6DB5", fontcolor="#FFFFFF"];
  }
  "customer" -> "edge" [label="Places orders [HTTPS :443]"];
  "edge" -> "api" [label="Forwards [HTTP :8080]"];
  "api" -> "db" [label="Reads and writes [SQL/TLS :5432]"];
}
```

`dot -Tsvg in.dot -o out.svg` (also `-Tpng`, `-Tpdf`).

## 3. Python `diagrams` (mingrammer)

- **Choose it** when a Python-literate team wants a cloud diagram with **bundled vendor icons** in a few lines, rendered by Graphviz.
- **Versions.** **0.25.1** (2025-11-22), MIT, Python ≥ 3.9. Needs the Graphviz binary (https://pypi.org/project/diagrams/).
- **Providers:** OnPrem, AWS, Azure, GCP, IBM, K8S, AlibabaCloud, OCI, OpenStack, Firebase, DigitalOcean, Elastic, Outscale, Generic, Programming, SaaS, C4, Custom, GIS.

Verified rendering (diagrams 0.25.1):

```python
from diagrams import Diagram, Cluster, Edge
from diagrams.aws.compute import ECS
from diagrams.aws.database import RDS
from diagrams.aws.network import ELB
from diagrams.onprem.client import Users

with Diagram("Orders on AWS", show=False, direction="LR", filename="orders", outformat="png"):
    users = Users("Customers")
    with Cluster("VPC 10.0.0.0/16"):
        lb = ELB("ALB")
        api = ECS("Orders API")
        db = RDS("Orders DB")
    users >> Edge(label="HTTPS :443") >> lb >> Edge(label="HTTP :8080") >> api
    api >> Edge(label="SQL/TLS :5432", style="dashed") >> db
```

**Limits:**

- It draws **no legend**: add one, or explain the icons in text (D5).
- Its icons carry the type, but labels must still say what the box _is for_ (D3).
- Layout is Graphviz `dot`, with no manual positioning.

## 4. Eraser (eraser.io)

- **What it is:** a hosted diagramming product with diagram-as-code for flowcharts, ERDs, cloud architecture, sequence and BPMN (https://docs.eraser.io/architecture-diagram-syntax.md).
- **Syntax:** `node [icon: aws-ec2, color: blue, label: "x"]`, groups `name { … }`, `direction right`, connectors `>` `<` `<>` `-` `--` `-->`, and `A > B: label`.
- **DiagramGPT** is linked as a free tool.
- **When to use it:** when the team already uses Eraser. The skill does not emit its syntax: give it the Mermaid or the model description.

## 5. Kroki

One HTTP API that renders PlantUML, C4-PlantUML, Structurizr, D2, Mermaid, Graphviz, BPMN, Excalidraw, Pikchr, Nomnoml, nwdiag and more. Self-host it for private diagrams. Details and security settings are in `references/plantuml-c4.md` §6.

## 6. BPMN — bpmn-js

- **Version:** bpmn-js **18.31.0** (2026-10-01) is the bpmn.io modeller and viewer for **BPMN 2.0.2** XML. Its licence (the bpmn.io licence) states that the code displaying the bpmn.io watermark that links back to https://bpmn.io "MUST NOT be removed or changed" in rendered diagrams (licence text as redistributed in https://codesearch.dokuwiki.org/xref/plugin/bpmnio/LICENSE).
- **When to use it:** draw business processes as BPMN when the process is executable (Camunda) or the audience reads BPMN. For an architecture-level "process view", a sequence or flow diagram is usually clearer.
- draw.io also ships a BPMN2 library (`references/drawio.md` §4).
- **Generated by this skill:** `archdiagram.py render model.json --to bpmn` writes BPMN 2.0 XML **with DI** from a model using the process kinds (`task start end event decision fork`, groups `lane pool`; a top-level `person`/`system` becomes a black-box pool joined by message flows; `database`/`storage` become data stores joined by data associations). Verified 2026-10-18: `bpmn-moddle` 10.3.1 `fromXML` reports 0 warnings and bpmn-js 18.31.0 `importXML` renders it with 0 warnings (example `assets/examples/order-fulfilment-bpmn.json`, 51 shapes). Two things looking at the render caught and that are now fixed: lanes drawn inset in their pool (BPMN lanes must fill it), and flows leaving a gateway a few pixels apart instead of at its vertex.
- **Import:** `archdiagram.py import process.bpmn` reads bpmn.io/Camunda/Signavio files: participants → pools (or black-box systems), lanes and their `flowNodeRef`s → containment, every task/event/gateway type → the nearest kind, sequence/message flows and data associations → relations. Files this skill wrote come back losslessly.

## 7. Enterprise architecture — Archi and ArchiMate

- **Archi 5.10.0** (2026-09-03) supports **ArchiMate 3.2**. coArchi adds Git collaboration (coArchi2 is in early access); jArchi adds scripting (https://www.archimatetool.com/download/).
- **ArchiMate 4** was announced by The Open Group (press release dated April 27; https://www.opengroup.org/The-Open-Group-Announces-ArchiMate%C2%AE-4-Specification). According to a vendor analysis dated 2026-08-20 — not the specification itself — it replaces layers with domains, has about 30 % fewer concepts, a common Process concept and relationship multiplicity (https://bizzdesign.com/blog/archimate-4-changes); check the specification before relying on these details. Tools have not caught up. Model in 3.2 today and note the migration.
- draw.io ships ArchiMate3 **and ArchiMate4** libraries, and PlantUML has `<archimate/Archimate>`.
- **Generated by this skill:** `render --to archimate` writes the **ArchiMate 3.1 Model Exchange File Format** (`.archimate.xml`), which Archi, BiZZdesign Horizzon and Sparx EA import. Each model kind maps to one ArchiMate type (person → BusinessActor, container → ApplicationComponent, database → DataObject, vm/node → Node, firewall/router → Device, network → CommunicationNetwork, region → Location, zone/group → Grouping, task → BusinessProcess, decision/fork → Or/And Junction…). A relation keeps its arrow as Flow, Triggering or Access only when ArchiMate allows that type between the two concepts, and otherwise becomes a named, directed Association. Containment becomes Composition/Aggregation. Validity is checked against **Archi's own relationship table** (`assets/archimate-relationships.json`, extracted from `com.archimatetool.model/model/relationships.xml`, MIT). Verified 2026-10-18: all five examples validate against the Open Group 3.1 XSDs (as shipped in Archi's repository), and all of their relationships are allowed by that table.
- **Import:** `archdiagram.py import model.archimate.xml` (any `.xml` in the Open Group namespace) reads elements, relationships (Serving is reversed to point from the caller), nesting in the first view or Composition/Aggregation, and properties. Files this skill wrote come back losslessly; files from Archi come back with types mapped to the nearest kind and a warning for concepts with no equivalent (motivation, strategy, implementation).

## 8. Interactive and collaborative modelling SaaS (status only)

| Tool           | Verified status                                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **Ilograph**   | Interactive, zoomable diagrams-as-code with "perspectives" and "contexts". Web, desktop, Confluence Cloud (https://www.ilograph.com/) |
| **IcePanel**   | Collaborative C4 modelling in the browser: one model, many diagrams, flows, REST API, AI integrations (https://icepanel.io/)          |
| **Cloudcraft** | Acquired by Datadog (2022). "Live" cloud diagrams from accounts                                                                       |
| **Gaphor**     | 3.3.2, open-source UML/SysML modeller (PyPI)                                                                                          |

Lucidchart, Miro, Visual Paradigm, Sparx EA, yEd, Hava and Brainboard were not verified in this session. Do not state their features from memory.

## 9. Small notations

| Tool        | Status                              | Use                             |
| ----------- | ----------------------------------- | ------------------------------- |
| **Pikchr**  | PIC-like language; Kroki renders it | Precise small technical figures |
| **nomnoml** | 1.7.0, low activity since 2024-12   | Quick UML-ish sketches          |
| **Markmap** | 0.18.12 (2025-06-12)                | Mind maps from Markdown         |

None of them is a good long-term home for architecture diagrams. Prefer Mermaid or D2.
