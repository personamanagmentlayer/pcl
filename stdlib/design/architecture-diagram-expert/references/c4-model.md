# The C4 model in depth

_Read when drawing or reviewing C4 diagrams (context, container, component, code, landscape, dynamic,
deployment), when someone asks "is this a container?", or when mapping the neutral model to C4
tooling (Mermaid C4, C4-PlantUML, Structurizr, LikeC4)._

C4 (Simon Brown, https://c4model.com/) is a set of **abstractions** plus **zoom levels**, deliberately
**notation independent** (https://c4model.com/diagrams/notation). Its value is not the boxes' colour;
it is that every element has a declared type at a declared level, so a reader knows what a box _is_.
That maps directly onto D2 (one level) and D3 (every element states what it is). The book _The C4
Model: Visualizing Software Architecture_ (O'Reilly, ISBN 9798341660120) appeared in 2026.

---

## 1. Abstractions

| Abstraction         | Definition (paraphrased from c4model.com)                                                         | Neutral-model kind                                     |
| ------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| **Person**          | A human user, actor, role or persona                                                              | `person`                                               |
| **Software system** | The highest level of abstraction; something that delivers value; owned by one team                | `system` (`external: true` for others' systems)        |
| **Container**       | An application or data store that must be **running** for the system to work — a runtime boundary | `container`, `database`, `queue`, `storage`, `service` |
| **Component**       | A grouping of related functionality behind an interface, inside one container                     | `component`                                            |
| **Code**            | Classes, functions, tables implementing a component                                               | (not modelled — generate)                              |

### "Container" is not Docker

c4model.com's container page carries the heading "Not Docker!"
(https://c4model.com/abstractions/container). A C4 container is anything that must be running:

- client-side web app (SPA), server-side web app, mobile and desktop apps, console apps;
- a **serverless function** (one Lambda / Azure Function = one container);
- a **database schema**, blob store, file system, a **queue or topic**;
- a shell script, a batch job.

Not containers: JARs, DLLs, assemblies, modules, namespaces — they "organise the code within those
applications". A Docker container _may_ happen to coincide with a C4 container ("sometimes a nice
parity"), but replicas, pods and nodes belong to the **deployment** diagram.

---

## 2. Diagrams and levels

| Diagram           | Scope                            | Shows                                                                | Audience               | Recommended                            | Neutral `level` |
| ----------------- | -------------------------------- | -------------------------------------------------------------------- | ---------------------- | -------------------------------------- | --------------- |
| L1 System context | 1 software system                | The system, people, external systems directly connected              | Everyone               | Yes                                    | `context`       |
| L2 Container      | 1 software system                | Containers + directly connected people/systems                       | Technical, incl. ops   | Yes                                    | `container`     |
| L3 Component      | 1 container                      | Components + neighbouring containers/systems/people                  | Architects, developers | Only if it adds value; automate        | `component`     |
| L4 Code           | 1 component                      | Classes / ER                                                         | Developers             | Generate from the IDE on demand        | —               |
| System landscape  | Enterprise / set of systems      | Systems and people                                                   | Everyone               | When there are many systems            | `landscape`     |
| Dynamic           | 1 feature / story                | Elements at runtime, numbered interactions                           | Technical and not      | Sparingly, for complex/recurring flows | `dynamic`       |
| Deployment        | ≥1 system in **one** environment | Deployment nodes (nested), infrastructure nodes, container instances | Architects, infra, ops | Yes                                    | `deployment`    |

Sources: https://c4model.com/diagrams and the per-diagram pages linked from it.

> "System context and container diagrams are sufficient for most software development teams."
> — https://c4model.com/diagrams

### What does NOT belong where

| In this diagram | Leave out                                         | Put it in                                       |
| --------------- | ------------------------------------------------- | ----------------------------------------------- |
| Context         | Technologies, protocols, containers               | Container diagram                               |
| Container       | Clustering, load balancers, replication, failover | Deployment diagram (one per environment)        |
| Component       | Other containers' internals                       | Their own component diagram                     |
| Deployment      | Business processes                                | BPMN / dynamic                                  |
| Any C4 diagram  | Business processes, state machines, data models   | BPMN, state, ER diagrams (C4 FAQ: out of scope) |

---

## 3. Notation rules (https://c4model.com/diagrams/notation)

- **Title** stating the diagram type and scope — "Container diagram for Internet Banking System".
- **Key / legend** — always; explain every shape, colour, border style, line style, arrowhead and
  icon. Explain acronyms.
- **Elements**: name, **type** ("[Container: Go]"), short **description** of responsibility,
  **technology** for containers and components.
- **Relationships**: **unidirectional** lines; each labelled consistently with its direction and
  **intent** — avoid "Uses"; container-level lines state **technology/protocol**.
- **Colour**: any, but consistent; check the diagram in **black and white** and for
  **colour-blind** readers (D6).
- C4 can be expressed in UML (packages, components, stereotypes) or ArchiMate — still needs a key.

The neutral model enforces most of this: `kind_label()` writes "[Container: Go]" on every element,
`rel_text()` writes "label [protocol :port]" on every edge, every emitter that supports it draws a
legend from `legend_entries()`, and `validate` warns on missing technology, descriptions and generic
labels.

---

## 4. The official review checklist (https://c4model.com/diagrams/checklist)

Answer Yes/No; every No is a fix.

**General**

- [ ] Does the diagram have a title?
- [ ] Do you understand what the diagram type is?
- [ ] Do you understand what the diagram scope is?
- [ ] Does the diagram have a key/legend?

**Elements**

- [ ] Does every element have a name?
- [ ] Do you understand the type of every element (abstraction level)?
- [ ] Do you understand what every element does?
- [ ] Where applicable, do you understand the technology choices of every element?
- [ ] Do you understand the meaning of all acronyms and abbreviations?
- [ ] Do you understand the meaning of all colours, shapes, icons, border styles and element sizes?

**Relationships**

- [ ] Does every line have a label describing the intent of that relationship?
- [ ] Does the description match the relationship direction?
- [ ] Where applicable, do you understand the technology choices (protocols) of every relationship?
- [ ] Do you understand the meaning of all acronyms and abbreviations?
- [ ] Do you understand the meaning of all colours, arrow heads and line styles?

---

## 5. Modelling patterns

### Queues and topics (https://c4model.com/abstractions/queues-and-topics)

- **Wrong**: one "Message bus" container connected to everything.
- **Right**: each **queue/topic** is its own container (it is effectively a data store), independent
  of how the broker is deployed.
- Alternative for point-to-point: drop the queue box and label the arrow "… via `order-events`" —
  simpler, less explicit.
- Use a distinct line style for messaging (dashed in this skill's palette) and put it in the legend.
- Pub/sub: arrows from publisher → topic ("Publishes OrderPlaced") and subscriber → topic
  ("Consumes OrderPlaced") make publishers and subscribers obvious; reversing the arrows is also
  acceptable if declared.
- Decide and show who **owns** each topic and its schema.

Neutral model:

```json
{ "id": "topic", "kind": "queue", "name": "order-events", "technology": "Kafka", "parent": "shop" },
{ "from": "api", "to": "topic", "label": "Publishes OrderPlaced", "technology": "Kafka/TLS", "interaction": "async" },
{ "from": "worker", "to": "topic", "label": "Consumes OrderPlaced", "technology": "Kafka/TLS", "interaction": "async" }
```

### Microservices (https://c4model.com/abstractions/microservices)

- **One team owns them all**: each microservice = a group of containers (API + its DB schema) inside
  one software system; use a `group` element per service.
- **Several teams (Conway's law)**: promote each service to its own **software system** with its own
  context and container diagrams; draw a landscape to connect them.
- Scale by drawing **one diagram per service** with its inbound/outbound dependencies, generated from
  a model (C4 FAQ).

### Shared libraries, frameworks, SDKs

C4 targets systems; UML is likely better for libraries (https://c4model.com/faq). Do not draw a
library as a container.

### Deployment diagrams (https://c4model.com/diagrams/deployment)

- One environment per diagram (prod, staging, dev).
- **Deployment nodes** nest: region → VPC → subnet → cluster → node → runtime.
- **Infrastructure nodes**: DNS, load balancers, firewalls, gateways.
- **Container instances** are placed in nodes; the same container may have several instances.
- Cloud icons (AWS, Azure…) are allowed **if every icon appears in the key**.

Neutral model mapping: groups of kind `region` / `network` / `cluster` / `node` →
`Deployment_Node`; network kinds (`loadbalancer`, `firewall`, `gateway`, `dns`…) → infrastructure
nodes (`Node` in C4-PlantUML; Mermaid's parser needs a body on `Node`, so the Mermaid emitter writes
these as typed `Container`s). Template: `assets/templates/c4-deployment.puml`.

### Dynamic diagrams (https://c4model.com/diagrams/dynamic)

Two styles: **collaboration** (static layout, numbered arrows — based on UML communication diagrams)
and **sequence**. In the neutral model, set `"level": "dynamic"` and a `step` on each relation;
every emitter prints "n. label"; `mermaid-seq` / `plantuml-seq` produce the sequence style from the
same model. Structurizr and LikeC4 have native dynamic views (`assets/templates/workspace.dsl`,
`assets/templates/model.c4`).

---

## 6. Common mistakes

| Mistake                                          | Fix                                                                   |
| ------------------------------------------------ | --------------------------------------------------------------------- |
| No title, no key                                 | Title = type + scope; key for every visual variable                   |
| "Uses" on every arrow                            | Verb phrase stating intent + protocol                                 |
| Bidirectional arrows                             | One directed relationship per intent                                  |
| Mixed levels (container next to component)       | One level per diagram (D2)                                            |
| Message bus as one container                     | One container per queue/topic                                         |
| Docker container = C4 container                  | Runtime boundary, not packaging                                       |
| LBs and replicas in the container view           | Deployment view                                                       |
| Unexplained colours, icons, borders              | Key; type written in text (D6)                                        |
| Assigning levels to roles ("L1 is for managers") | The C4 FAQ calls this a misconception; levels are zoom, not org chart |
| Adding custom levels loosely                     | Only if precisely defined, otherwise "ad hoc abstractions" return     |

---

## 7. Tooling: modelling vs drawing

c4model.com recommends **modelling tools** (one model, many views) for long-lived documentation;
drawing tools give no validation, encourage copy-paste and produce hard-to-diff files; whiteboards
are fine for design sessions (https://c4model.com/tooling).

| Tool                         | Kind            | Status (verified 2026-10-18)                                                                                                                                                                                                                    | Use when                                                                       |
| ---------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| **Structurizr** DSL          | Model           | Cloud service **shut down 2026-09-30** (https://www.patreon.com/posts/142577083); "vNext" single tool `structurizr` with `local`, `server`, `export`, `playground` (https://docs.structurizr.com/); app release 2026.09.19; official MCP server | Rule 0: the repo already has `workspace.dsl`; you want exports to many formats |
| **LikeC4**                   | Model           | 1.60.0 (npm), MIT; custom element kinds; `validate`, `export png`, `gen mermaid/d2/plantuml`, MCP server `@likec4/mcp` (https://likec4.dev/)                                                                                                    | New model-based setups; custom notations; CI validation                        |
| **C4-PlantUML**              | Diagram-as-code | v2.14.0; `!include <C4/C4_Container>` stdlib (https://github.com/plantuml-stdlib/C4-PlantUML)                                                                                                                                                   | Teams already on PlantUML; legends via `SHOW_LEGEND()` (last line)             |
| **Mermaid C4**               | Diagram-as-code | **Experimental**; no legend, tags, sprites or `Lay_*`; layout = statement order (https://mermaid.js.org/syntax/c4.html)                                                                                                                         | Quick C4 in Markdown that renders on GitHub/GitLab                             |
| **archdiagram** (this skill) | Model → many    | Neutral JSON model → C4-PlantUML, Mermaid C4, Structurizr, LikeC4, drawio, Excalidraw, tldraw, D2…                                                                                                                                              | Same C4 content in several tools; generated draw.io with layout                |
| **draw.io** C4 library       | Drawing         | `c4` sidebar: `shape=mxgraph.c4.person2`, `c4Name/c4Type/c4Description` placeholders                                                                                                                                                            | Hand-tuned diagrams; Confluence                                                |

### Mapping the neutral model to each C4 tool

| Neutral kind                           | C4-PlantUML / Mermaid C4                                                      | Structurizr DSL                               | LikeC4 (emitted spec)                       |
| -------------------------------------- | ----------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------- |
| `person`                               | `Person` / `Person_Ext`                                                       | `person`                                      | `element person { style { shape person } }` |
| `system`                               | `System` / `System_Ext`; with children → `System_Boundary`                    | `softwareSystem`                              | `element system`                            |
| `container`, `service`                 | `Container` / `Container_Ext`                                                 | `container`                                   | `element container`                         |
| `database`, `storage`                  | `ContainerDb` (`SystemDb` at context level, `ComponentDb` at component level) | `container` + tag `Database` (shape cylinder) | `shape storage`                             |
| `queue`                                | `ContainerQueue` / `SystemQueue` / `ComponentQueue`                           | `container` + tag `Queue` (shape pipe)        | `shape queue`                               |
| `component`                            | `Component`                                                                   | `component`                                   | `element component`                         |
| `group`, `zone`                        | `Boundary`                                                                    | `group`                                       | nested element                              |
| `region`, `network`, `cluster`, `node` | `Deployment_Node`                                                             | (deployment environment — model by hand)      | nested element                              |
| network kinds                          | `Node` (PlantUML), typed `Container` (Mermaid)                                | —                                             | custom element                              |
| `interaction: async`                   | `$tags="async"` + `AddRelTag(... DashedLine())` (PlantUML)                    | tag `Async` → `style dashed`                  | `-[async]->` with `line dashed`             |
| DFD kinds `process`, `actor`           | refused (not C4)                                                              | refused                                       | —                                           |

Structurizr requires container-level elements to sit inside a `system`; the emitter refuses models
that violate it rather than producing a workspace that will not parse.

---

## 8. Recipe: a C4 set for one system

```bash
# one model, three C4 views + the accessible description
python scripts/archdiagram.py validate docs/arch/shop.json
python scripts/archdiagram.py render docs/arch/shop.json \
    --to plantuml,mermaid-c4,structurizr,likec4,drawio,describe -o docs/arch/out
```

Then change `level` to `context` in a copy (or keep a separate context model with the same ids) for
the L1 view, and add one deployment model per environment. Keep ids identical across models so the
views correspond (42010 correspondence; see `references/fundamentals.md`).

---

## 9. Worked example — from brief to C4 container view

Brief: _"Which deployable units make up the Shop, and how does an order flow?"_, audience on-call,
level container, arrows = initiator. The model (`assets/examples/shop-containers.json`) has seven
elements: Customer (person), Shop (system, boundary), Web App, Orders API, Fulfilment Worker
(containers), Orders DB (database), Order events (queue), Payment Provider (external system).

What the C4 rules force, and where the model enforces them:

| C4 rule                           | In the model                                             | Checked by                   |
| --------------------------------- | -------------------------------------------------------- | ---------------------------- |
| Type on every element             | `kind` → "[Container: Go]"                               | `kind_label()`, audit SEM007 |
| Technology on containers          | `technology`                                             | `validate` D3 warning        |
| Queue as its own container        | `kind: queue` with publish/consume edges                 | review (§5)                  |
| Protocol on container-level edges | `technology` (+ `port`) on relations crossing a boundary | `validate` D4 warning        |
| No LBs/replicas                   | not modelled here; they go in the deployment model       | review                       |
| Key                               | `legend: true` (default)                                 | audit SEM002                 |
