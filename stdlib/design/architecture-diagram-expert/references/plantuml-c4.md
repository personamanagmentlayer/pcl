# PlantUML, C4-PlantUML, nwdiag, ArchiMate and Kroki

_Read when the diagram is C4 with a real legend and tags, a UML/ArchiMate/network (nwdiag) diagram, when GitLab or a Kroki server renders your docs, or when you emit `plantuml`, `plantuml-seq` or `nwdiag` from `scripts/archdiagram.py`._

PlantUML is the broadest text notation: UML, C4, ArchiMate, network, sequence, Gantt. C4-PlantUML is the most complete C4 implementation in text, with tags, legends, sprites and layout hints. Choose it when the notation matters more than native rendering on GitHub (D12). GitHub does not render PlantUML; GitLab and Kroki do. For a model that feeds many views, prefer Structurizr or LikeC4 (`references/structurizr-likec4.md`), which can export C4-PlantUML.

## 1. Versions and licences (verified 2026-10-18)

| Item                   | Value                                                                                                           | Source                                                      |
| ---------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| PlantUML               | **v1.2026.9** (2026-10-17). Native binaries and `js-plantuml` exist alongside the jar                           | https://github.com/plantuml/plantuml/releases/tag/v1.2026.9 |
| Licences               | One jar per licence: GPL (default), GPLv2, LGPL, Apache 2.0, BSD, EPL 2.0, MIT                                  | https://plantuml.com/download                               |
| C4-PlantUML            | **v2.14.0** (`SHOW_ELEMENT_TYPE`); master is `2.15.0beta1`. v2.13 added `!NEW_C4_STYLE=1` and https-only images | https://github.com/plantuml-stdlib/C4-PlantUML/releases     |
| aws-icons-for-plantuml | upstream **v23.1**; the PlantUML stdlib copy is older (Release 14-2022.07.31)                                   | https://github.com/awslabs/aws-icons-for-plantuml           |
| Kroki                  | v0.32.1. Gateway runs in `SECURE` mode by default                                                               | https://github.com/yuzutech/kroki/releases                  |

**Layout engines:**

- **Graphviz `dot`** (external) for class, component, deployment, state and use case diagrams; sequence diagrams need none. Diagnose with `java -jar plantuml.jar -testdot`.
- **Smetana**, an embedded Java port: `!pragma layout smetana`, no Graphviz needed.
- **ELK**: `!pragma layout elk`, bundled since 1.2024.6, alpha.

## 2. C4-PlantUML

Verified rendering (PlantUML 1.2022.12 and 1.2026.9, stdlib C4; every `plantuml`, `plantuml-seq` and `nwdiag` output of the four examples, plus the templates):

```
@startuml
!include <C4/C4_Container>
title Shop — container view
LAYOUT_LEFT_RIGHT()
AddRelTag("async", $lineStyle = DashedLine(), $legendText = "asynchronous message")
Person(customer, "Customer", "Buys products online")
System_Boundary(shop, "Shop") {
  Container(api, "Orders API", "Go", "Validates and places orders")
  ContainerDb(db, "Orders DB", "PostgreSQL", "Orders")
  ContainerQueue(bus, "Order events", "Kafka", "OrderPlaced")
}
System_Ext(pay, "Payment Provider", "Card payments")
Rel(customer, api, "Places orders using", "HTTPS :443")
Rel(api, db, "Reads and writes", "SQL/TLS :5432")
Rel(api, pay, "Authorises payment", "HTTPS")
Rel(api, bus, "Publishes OrderPlaced", "Kafka/TLS", $tags="async")
SHOW_LEGEND()
@enduml
```

**Essentials** (from the README: https://github.com/plantuml-stdlib/C4-PlantUML):

- **Includes.**
  - `!include <C4/C4_Container>` uses the copy bundled with PlantUML: offline and reproducible (D8).
  - `!include https://raw.githubusercontent.com/plantuml-stdlib/C4-PlantUML/master/C4_Container.puml` tracks master, so it changes under you. If you must use a URL, pin a **tag** (`audit_diagrams.py` flags master/main includes as `PUML001`).
  - Kroki's default `SECURE` mode **blocks URL includes** altogether.
  - Files available: `C4_Context`, `C4_Container`, `C4_Component`, `C4_Dynamic`, `C4_Deployment`, `C4_Sequence`.
- **Elements:**
  - `Person`/`Person_Ext`;
  - `System`, `SystemDb`, `SystemQueue` (+ `_Ext`);
  - `Container`, `ContainerDb`, `ContainerQueue` (+ `_Ext`);
  - `Component*`;
  - `Deployment_Node`/`Node`/`Node_L`/`Node_R`, which nest; a body-less `Node` is an infrastructure node.
- **Boundaries:** `Boundary`, `Enterprise_Boundary`, `System_Boundary`, `Container_Boundary`.
- **Relations:**
  - `Rel(from, to, label, ?techn, ?descr, ?sprite, ?tags, ?link)`, `BiRel`;
  - `Rel_U/D/L/R` to hint direction;
  - `Lay_U/D/L/R(a, b)` for invisible positioning.

  Dynamic diagrams add `Index()`/`SetIndex()`.

- **Legend (D5).**
  - `SHOW_LEGEND()` must be the **last line**.
  - `LAYOUT_WITH_LEGEND()` cannot show custom tags.
  - `SHOW_FLOATING_LEGEND()` + `LEGEND()` place it yourself.
  - `PUML002` flags a C4 diagram without any of these.
- **Tags:**
  - `AddElementTag(tag, ?bgColor, ?fontColor, ?borderColor, ?shadowing, ?shape, ?sprite, ?techn, ?legendText, ?legendSprite, ?borderStyle, ?borderThickness)`;
  - `AddRelTag(tag, ?textColor, ?lineColor, ?lineStyle, ?sprite, ?techn, ?legendText, ?legendSprite, ?lineThickness)`;
  - helpers `DashedLine()`, `DottedLine()`, `BoldLine()`, `RoundedBoxShape()`, `EightSidedShape()`.

  Tags with a `$legendText` appear in the legend.

- **Layout:** `LAYOUT_TOP_DOWN()`, `LAYOUT_LEFT_RIGHT()`, `LAYOUT_LANDSCAPE()`, `LAYOUT_AS_SKETCH()`, `HIDE_STEREOTYPE()`, `SHOW_PERSON_OUTLINE()`. `!NO_LAY_ROTATE=1` restores the pre-2.12 behaviour of `Lay_*` with landscape.
- **Sprites:** built-in `person`, `person2`, `robot`, `robot2`. Devicons, Font Awesome and others come from tupadr3 (`!include <tupadr3/devicons/mysql>` and similar), passed as `$sprite="mysql"`.

## 3. Icon libraries (stdlib)

| Set                                           | Include                                                                                                                                                                                              | Notes                                             |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| AWS                                           | `!include <awslib/AWSCommon>` + service files; or pin upstream: `!define AWSPuml https://raw.githubusercontent.com/awslabs/aws-icons-for-plantuml/v23.1/dist` then `!include AWSPuml/AWSCommon.puml` | Pin a tag. The stdlib copy is from 2022           |
| Azure                                         | `!include <azure/AzureCommon>`, `<azure/Analytics/AzureEventHub>`                                                                                                                                    | https://github.com/plantuml-stdlib/Azure-PlantUML |
| Kubernetes                                    | `!include <kubernetes/k8s-sprites-unlabeled-25pct>`                                                                                                                                                  |                                                   |
| Font Awesome / devicons / material / govicons | `!include <tupadr3/common>` then `<tupadr3/font-awesome/server>` and similar                                                                                                                         |                                                   |
| ArchiMate                                     | `!include <archimate/Archimate>`                                                                                                                                                                     |                                                   |
| Others                                        | `<cloudinsight/…>`, `<elastic/common>`, `<logos/…>`, `<material/common>`, `<office/Servers/database_server>`, `<osa/…>`                                                                              |                                                   |

GCP icons are not in the stdlib list (a community project exists).

## 4. nwdiag — L3 network view

`archdiagram.py render --to nwdiag` emits one `network` per `network` element (with `address` = CIDR), its member nodes with IPs, and a `group` per cluster. Wrap it in `@startnwdiag … @endnwdiag`: PlantUML 1.2026.9 no longer parses `nwdiag {` inside `@startuml` (older releases accepted both). Verified with PlantUML 1.2022.12 and 1.2026.9:

```
@startnwdiag
title Staging — L3 view
nwdiag {
  internet [shape = cloud];
  network brstg {
    address = "172.20.8.0/24"
    description = "br-stg — NAT"
    edge [address = "172.20.8.11", description = "edge-01"];
    db [address = "172.20.8.50", description = "db-01 — MariaDB"];
    apps [address = "172.20.8.60", description = "apps-01"];
  }
  network wgdev {
    address = "172.31.255.0/24"
    apps [address = "172.31.255.5"];
    registry [address = "172.31.255.9", description = "Zot registry"];
  }
  group app_tier {
    description = "Application VMs"
    apps;
    db;
  }
}
@endnwdiag
```

- A node listed in two networks is drawn as **one** node attached to both. That is how a multi-homed host or a router looks in an L3 view.
- **Put group members one per line**, each ending with `;`. One-per-line parsed in our tests. A variant with all members on one line failed in our PlantUML 1.2022.12 build; one per line is safe everywhere.
- nwdiag shows addressing, not flows. Pair it with the flow matrix (`archdiagram.py render --to flows`) and a flow diagram.

## 5. Other PlantUML diagrams relevant to architecture

- **Sequence** (verified; `archdiagram.py render --to plantuml-seq` emits this from a dynamic model):

  ```
  @startuml
  title Checkout — dynamic
  autonumber
  actor "Customer" as c
  participant "Orders API" as api
  database "Orders DB" as db
  queue "Order events" as bus
  c -> api : POST /orders [HTTPS :443]
  api -> db : INSERT order [SQL/TLS]
  api ->> bus : OrderPlaced [Kafka/TLS]
  api --> c : 201 Created
  @enduml
  ```

- **ArchiMate:** `archimate #Technology "VPN Server" as vpn <<technology-device>>`, or the stdlib macros `Business_Service(BS, "…")` and `Rel_Composition_Down(A, BS, "…")`. ArchiMate 4 was announced by The Open Group on 27 April (the year, 2026, is inferred from the page) (https://www.opengroup.org/The-Open-Group-Announces-ArchiMate%C2%AE-4-Specification). Tools such as Archi 5.10 still support 3.2 only (`references/d2-graphviz-and-others.md` §7).
- Component, deployment, state, activity, class, use case, Gantt, mind map: see https://plantuml.com.

## 6. Kroki — one HTTP API for many notations

- **What it is:** a gateway (`docker run -d -p 8000:8000 yuzutech/kroki`) plus companions: `kroki-mermaid` (port 8002), `kroki-bpmn` (8003), `kroki-excalidraw`, and `kroki-diagramsnet` (experimental).
- **Types:** PlantUML, C4-PlantUML, Structurizr, D2, Mermaid, GraphViz, BPMN, Excalidraw, Nomnoml, Pikchr, nwdiag/blockdiag family, ERD, DBML, WireViz, Vega, TikZ, and more (https://kroki.io/).
- **API:**
  - `GET /{type}/{format}/{payload}`, where payload = `base64url(zlib.compress(src, 9))`;
  - `POST /` with `{diagram_source, diagram_type, output_format}`;
  - `POST /{type}/{format}` with a text body.
- **Security.** `KROKI_SAFE_MODE=secure` (default) blocks PlantUML `!include` from URLs. Prefer stdlib includes, or whitelist with `KROKI_PLANTUML_INCLUDE_WHITELIST_0…`. URIs over 4096 characters return 414 (`KROKI_MAX_URI_LENGTH`).
- **Choose Kroki** when a wiki, GitLab or a docs site must render several notations without installing each toolchain. Self-host it for private diagrams: a public kroki.io URL puts the source in the request.

PlantUML's own server encoding is different from Kroki's: UTF-8 → Deflate → base64 with the alphabet `0-9A-Za-z-_` (https://plantuml.com/text-encoding).

## 7. CLI and CI

```
java -jar plantuml.jar --svg docs/**/*.puml         # also --png (default), --pdf, --txt
java -jar plantuml.jar --check-syntax file.puml     # fail fast in CI
java -jar plantuml.jar -Playout=smetana file.puml   # no Graphviz on the runner
```

- A file with errors **still produces an image containing the error text**. Gate CI on the exit code or on `--check-syntax`, never on "an image was produced" (D11).
- GitLab.com renders PlantUML fences; self-managed GitLab needs an admin to enable it.

## 8. Generator mapping

| Model                                                             | `plantuml` emitter                                                                                                  |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `level`                                                           | Picks `C4_Context` / `C4_Container` / `C4_Component` / `C4_Deployment` / `C4_Dynamic`; `network` maps to deployment |
| `person`, `system`, `container`, `database`, `queue`, `component` | Matching macro, `_Ext` when `external`                                                                              |
| `system`/`container` with children                                | `System_Boundary` / `Container_Boundary`; other groups `Boundary` or `Deployment_Node` (deployment/network)         |
| network devices (`loadbalancer`, `firewall`, `vm`…)               | Body-less `Node(id, name, "Kind, tech, ip", desc)`                                                                  |
| `interaction: async/data/dependency`                              | `AddRelTag` with dashed or dotted line and `$legendText`                                                            |
| protocol / port / encryption                                      | Technology argument, e.g. `"HTTPS :443"`                                                                            |
| `legend: true`                                                    | `SHOW_LEGEND()` last                                                                                                |

**Refused:** DFD kinds (`process`, `actor`), which have no C4 meaning. Use `mermaid`, `drawio` or `d2` for DFDs.
