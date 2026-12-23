# Mermaid

_Read when the diagram will live in Markdown (GitHub, GitLab, wikis, MkDocs, Docusaurus, Obsidian), when you emit `mermaid`, `mermaid-c4`, `mermaid-arch` or `mermaid-seq` from `scripts/archdiagram.py`, or when a Mermaid diagram renders differently in two places._

Mermaid is text that lives next to the Markdown it illustrates. It is reviewed in pull requests and renders natively on the main code hosts. That makes it the default when the destination is a repository (D12) and the diagram is small enough to read (D7). It is the wrong tool when you need pixel control, official cloud icons on GitHub, or more than about 20 boxes with a legible layout.

## 1. Versions and what changed (verified 2026-10-18)

| Item                               | Value                                                                             | Source                                             |
| ---------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------- |
| `mermaid`                          | **12.2.0** (2026-10-13). 12.0.0 shipped 2026-09-10, 11.x lines ended with 11.17.2 | https://registry.npmjs.org/mermaid                 |
| `@mermaid-js/mermaid-cli` (`mmdc`) | **12.0.0** (2026-09-24), Node ≥ 22.13, puppeteer ^25 peer                         | https://registry.npmjs.org/@mermaid-js/mermaid-cli |
| `@mermaid-js/layout-elk`           | 1.0.1. Only needed for the _tiny_ build: v12 bundles ELK                          | https://registry.npmjs.org/@mermaid-js/layout-elk  |

**What v12 changed, and why it matters to you** (https://raw.githubusercontent.com/mermaid-js/mermaid/develop/packages/mermaid/CHANGELOG.md):

- **ELK is the default layout** for flowchart, state, class, ER, requirement, use-case and agentflow. Mindmap stays on cose-bilkent. `layout: dagre` restores the old engine.
- **New default theme and look** for 10 diagram types: theme `redux-color`, look `neo`. `theme: default` + `look: classic` restores the old appearance.
- `defaultRenderer` is gone; `theme`, `look` and `layout` can be set per diagram type.
- Hosts run **different** Mermaid versions. GitHub does not publish its version; GitLab says "Mermaid version 11". The same source can therefore look different on GitHub, in CI and in a wiki.

**Consequence (D8): pin the renderer-visible choices in frontmatter, every time.**

```
---
title: Shop — container view
config:
  look: classic
  theme: default
  layout: dagre
---
```

`archdiagram.py` writes exactly this block. `dagre` is the choice that exists in every Mermaid ≥ 9, so the picture is the same on an old host and a new one. Use `layout: elk` only when every destination runs v12 and you have rendered it there. `%%{init: …}%%` directives still parse but are deprecated since v10.5.0: use frontmatter.

## 2. Choose the diagram type

| Need                                      | Mermaid type                                                                                                                                                                 | Status in 12.2.0       |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| Boxes and arrows, C4-like, network sketch | `flowchart`                                                                                                                                                                  | stable — the workhorse |
| C4 with C4 vocabulary                     | `C4Context` / `C4Container` / `C4Component` / `C4Dynamic` / `C4Deployment`                                                                                                   | **experimental**       |
| Icon-first cloud picture                  | `architecture-beta`                                                                                                                                                          | beta since v11.1       |
| Runtime interaction                       | `sequenceDiagram`                                                                                                                                                            | stable                 |
| Data model                                | `erDiagram`, `classDiagram`                                                                                                                                                  | stable                 |
| Lifecycle                                 | `stateDiagram-v2`                                                                                                                                                            | stable                 |
| Plans                                     | `gantt`, `timeline`, `kanban`                                                                                                                                                | stable                 |
| Strategy                                  | `wardley-beta` (v11.14+), `quadrantChart`, `mindmap`                                                                                                                         | beta / stable          |
| Use cases                                 | `usecase-beta` (12.0+)                                                                                                                                                       | beta                   |
| Agent workflows                           | `agentflow-beta` (12.0+)                                                                                                                                                     | beta                   |
| Protocol headers                          | `packet`                                                                                                                                                                     | stable                 |
| Others                                    | `block`, `sankey`, `xychart`, `radar-beta`, `treemap-beta`, `venn-beta`, `ishikawa-beta`, `treeView-beta`, `eventmodeling`, `swimlane-beta`, `cynefin-beta`, `railroad-beta` | see the docs           |

No BPMN diagram type is detectable in the 12.2.0 bundle: draw BPMN with a BPMN tool (`references/d2-graphviz-and-others.md`). A process model (`task`, `decision`, `lane`…) still renders as a flowchart (stadium tasks, `((circle))` events, `{diamond}` gateways, lanes as subgraphs) for an informal view next to the `.bpmn`. Note: `classDef end` is a parse error (`end` is reserved), so the generator names that class `endKind`.

## 3. Flowchart — the portable architecture diagram

Verified rendering with mmdc 12.0.0:

```
---
title: Shop — container view
config:
  look: classic
  theme: default
  layout: dagre
---
flowchart LR
    accTitle: Shop — container view
    accDescr: Customer orders through the web app; the Orders API stores orders and publishes events.
    customer(["<b>Customer</b><br/>[Person]"])
    subgraph shop["Shop [Software System]"]
        web["<b>Web App</b><br/>[Container: Next.js]"]
        api["<b>Orders API</b><br/>[Container: Go]"]
        db[("<b>Orders DB</b><br/>[Database: PostgreSQL]")]
        bus[["<b>Order events</b><br/>[Queue: Kafka]"]]
    end
    customer -->|"Places orders<br/>[HTTPS]"| web
    web -->|"Submits orders to<br/>[HTTPS/JSON :443]"| api
    api -->|"Reads and writes<br/>[SQL/TLS :5432]"| db
    api -.->|"Publishes OrderPlaced<br/>[Kafka/TLS]"| bus
    classDef person fill:#08427B,stroke:#052E56,color:#FFFFFF
    classDef container fill:#2D6DB5,stroke:#1F4E85,color:#FFFFFF
    classDef boundary fill:transparent,stroke:#4B5563,color:#1F2937,stroke-dasharray:6 4
    class customer person
    class web,api,db,bus container
    class shop boundary
```

Rules that keep it correct:

- **The type is written in the label** (`[Container: Go]`). Colour is decoration, never the only signal (D3, D6). Every fill/text pair above is ≥ 4.5:1.
- **Edge label = verb phrase + `[protocol :port]`** (D4). Solid `-->` = synchronous request from the caller, dotted `-.->` = asynchronous message. Say so in a legend.
- **Classic shapes are portable.** `([ ])` stadium, `[( )]` cylinder, `[[ ]]` subroutine and `( )` rounded work in every version. The v11.3+ generic syntax `A@{ shape: cyl, label: "Orders DB" }` adds `h-cyl` (horizontal cylinder, a queue), `doc`, `docs`, `hex`, `lin-cyl` and many more. The 12.2.0 bundle also contains `datastore`, `folder`, `bucket`, `console`, `browser` and `person`, which are useful but not yet in the documented list. Use them only when every host runs ≥ 11.3.
- **Icons in nodes** (v11.3+): `A@{ icon: "fa:user", form: "square", label: "User", pos: "t", h: 60 }`, or an image with `B@{ img: "https://…/x.png", label: "L", pos: "t", w: 60, h: 60, constraint: "on" }`. Custom icon packs need `registerIconPacks` (§6).
- **Per-edge style**: `linkStyle 3 stroke:#6D28D9,color:#6D28D9` addresses edges by declaration order (0-based). `archdiagram.py` uses this to colour flow categories. Edge ids (`A e1@--> B`, then `e1@{ animate: true }`) allow animation; keep it out of documentation.
- **Subgraph `direction`** is ignored as soon as any node inside links outside. Do not rely on it.
- **Legend.** Mermaid has no legend primitive. Use a `subgraph` of sample nodes styled with the real classes, plus one text node listing the line styles (this is what the generator emits), and repeat the legend in prose.

## 4. C4 diagrams in Mermaid — use with care

Official status: **experimental, "syntax and properties can change"** (https://mermaid.js.org/syntax/c4.html). The syntax mirrors C4-PlantUML, but:

- **Not supported:** sprites, tags, links, Legend, `AddElementTag`/`AddRelTag`, `RoundedBoxShape`, `EightSidedShape`, `DashedLine`/`DottedLine`/`BoldLine`, and **`Lay_U/D/L/R`**. There is no legend: give one in the surrounding text (D5).
- **Layout is statement order.** Tune it with `UpdateLayoutConfig($c4ShapeInRow="3", $c4BoundaryInRow="1")` (defaults 4 and 2), `UpdateRelStyle(from, to, $offsetX, $offsetY, …)` and `UpdateElementStyle`. `RelIndex` ignores the index you give.
- **`Node(...)` needs a body.** We verified it: a body-less `Node(x, …)` fails with "Expecting 'LBRACE'", and an empty body `{ }` fails too. The generator therefore writes network devices as `Container(id, name, "Load Balancer, …", desc)` inside `Deployment_Node`s.
- Text wraps by default since v11.17.1. 12.0.0 allows boundaries as relationship endpoints.

Verified rendering:

```
C4Deployment
    title Prod — deployment
    accTitle: Prod deployment
    accDescr: One region, one cluster, one database
    Deployment_Node(region, "eu-west-3", "AWS Region") {
        Deployment_Node(eks, "EKS cluster", "Kubernetes") {
            Container(api, "Orders API", "Go", "Places orders")
        }
        Container(lb, "ALB", "Load Balancer", "Terminates TLS")
        ContainerDb(rds, "Orders DB", "RDS PostgreSQL", "Orders")
    }
    Rel(lb, api, "Forwards", "HTTP :8080")
    Rel(api, rds, "Reads/writes", "SQL/TLS :5432")
```

Prefer C4-PlantUML or Structurizr/LikeC4 when C4 is the point (`references/plantuml-c4.md`, `references/structurizr-likec4.md`). Use Mermaid C4 when the diagram must render inline on GitHub and you accept the limits.

## 5. `architecture-beta` — icon-first, but no edge labels

Grammar (https://mermaid.js.org/syntax/architecture.html):

- `group id(icon)[Title] (in parent)?` and `service id(icon)[Title] (in parent)?`.
- `junction id`.
- Edges `a:R --> L:b`: the sides are T|B|L|R, and the arrows `<` / `>` are optional.
- `svc{group}:B --> T:other` draws the edge from the group boundary.
- `align row a b c` / `align column a b` (v11.16+) fix overlaps.

Built-in icons are `cloud`, `database`, `disk`, `internet`, `server`. Any Iconify icon works as `pack:name` once its pack is registered (§6).

**What we verified the hard way:**

- **Edges carry no labels.** Intent, protocol and port are lost (D4). Use architecture-beta only for an icon overview that sits next to a labelled view or a flow matrix. The generator says this in the `accDescr`.
- **Edge sides place the nodes.** The fcose layout honours side constraints, so contradictory sides produce a tangled picture. Give each neighbour of a node a different side, with opposite sides at the two ends. `archdiagram.py` assigns sides from its own layered layout with these rules.
- **Two edges between the same pair crash the renderer**: "Can not create second element with ID `a-b`". Draw one edge per pair.
- Groups cannot be edge endpoints except through the `{group}` modifier. Siblings that share a position can overlap (issue #6120): fix that with `align`, not with fcose tuning.

```
architecture-beta
    title Edge and data tier
    accTitle: Edge and data tier
    accDescr: Gateway in a VPC fronts a server that uses a database. Edge labels are not supported.
    group vpc(cloud)[VPC]
    service gw(internet)[Gateway] in vpc
    service app(server)[App] in vpc
    service db(database)[Database] in vpc
    gw:R --> L:app
    app:B --> T:db
```

## 6. Icons

- **Registering a pack in a page:** `mermaid.registerIconPacks([{ name: 'logos', loader: () => fetch('https://unpkg.com/@iconify-json/logos@1/icons.json').then(r => r.json()) }])`.
- **With the CLI:** `mmdc --iconPacks @iconify-json/logos`, or `--iconPacksNamesAndUrls "azure#file:///tmp/icons.json"`.
- **GitHub, GitLab and other hosted renderers cannot register packs.** On those hosts only the five built-in architecture icons and FontAwesome (`fa:`) work. An icon-dependent diagram for GitHub must be rendered to SVG in CI and committed (D8).
- **Official AWS, Azure and GCP icons are not on Iconify** (licensing). awslabs ships an experimental `aws-icons-mermaid.json` in aws-icons-for-plantuml (https://github.com/mermaid-js/mermaid/issues/6109).

## 7. Sequence diagrams

- **Participant types:** `participant DB@{ "type" : "database" }`. The types are `boundary`, `control`, `entity`, `database`, `collections`, `queue` and `actor`.
- **A typed participant shows its id unless you alias it.** We verified that both `participant db@{ "type" : "database" } as Orders DB` and `participant db@{ "type" : "database", "alias": "Orders DB" }` render the name.
- **Arrows:** `->>` synchronous, `-)` asynchronous, `-->>` reply. `autonumber` numbers the steps. Use `box … end` to group participants and `alt`/`opt`/`loop`/`par`/`critical`/`break` for fragments.

`archdiagram.py render --to mermaid-seq` turns the `step`-ordered relations of a dynamic model into this, typing participants by kind.

## 8. Accessibility (D10)

- `accTitle: …` is a single line; `accDescr: …` is a single line, and `accDescr { … }` spans several. Mermaid writes them as `<title>` and `<desc>` plus aria attributes on the SVG. We verified this for flowchart and architecture-beta. C4 emitted the `<desc>` but no `<title>`, so keep the `title` line too.
- The accessible text is a summary. The full text equivalent is `archdiagram.py describe`, published next to the diagram.

## 9. Security and limits

- **`securityLevel`:** `strict` (default; HTML encoded, clicks off), `antiscript`, `loose`, `sandbox` (beta). It can only be set through `mermaid.initialize`.
- **Size limits:** `maxTextSize` 50 000 characters and `maxEdges` 500 by default. A diagram that hits them is far beyond D7 anyway.

## 10. Rendering and CI

````
mmdc -i arch.mmd -o arch.svg -b transparent             # svg | png | pdf by extension, or -e
mmdc -i README.template.md -o README.md                   # renders every ```mermaid block, rewrites as images
mmdc -i arch.mmd -o arch.png --size 2000 -s 2 -p puppeteer.json   # --size replaces -w/-H (removed in 12.0.0)
````

- `-p puppeteer.json` with `{"args":["--no-sandbox"]}` is needed in containers, plus `"executablePath"` when Chromium is pre-installed.
- Other flags: `-t theme`, `-c config.json`, `-C style.css`, `-I svgId`, `-q`, `-j jobs`, `--no-font-embed`.
- **Fail the build on render errors.** `mmdc` exits non-zero on a parse error, which is the cheapest D11 check there is.
- **Kroki** renders Mermaid (png, svg) behind one HTTP API (`references/plantuml-c4.md` §6).

## 11. Where it renders natively

| Host               | Notes                                                                                                                                                                                                                                                                                                                                                |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub             | ` ```mermaid ` in issues, PRs, wikis and `.md` files. Version unpublished: probe with an `info` block. No custom icon packs.                                                                                                                                                                                                                         |
| GitLab             | "Mermaid version 11". Self-managed needs CORP header `cross-origin`. PlantUML and Kroki are admin-enabled (https://docs.gitlab.com/user/markdown/).                                                                                                                                                                                                  |
| Azure DevOps wiki  | `::: mermaid` or a fence. **`flowchart` is not supported: use `graph`.** Most HTML tags, Font Awesome, long arrows and subgraph links are unsupported. Server 2022.1 ships Mermaid 8.13.9 (https://learn.microsoft.com/azure/devops/project/wiki/markdown-guidance). For Azure DevOps, generate with `graph LR`, plain labels and no subgraph edges. |
| Docusaurus         | `@docusaurus/theme-mermaid` 3.10.2, `markdown: {mermaid: true}`. Resolves to Mermaid 12.                                                                                                                                                                                                                                                             |
| MkDocs Material    | `pymdownx.superfences` custom fence. Officially flowchart, sequence, state, class and ER.                                                                                                                                                                                                                                                            |
| Obsidian           | Fenced blocks. Version not stated.                                                                                                                                                                                                                                                                                                                   |
| Notion, Confluence | Native support not confirmed by official docs. Confluence needs a Marketplace app. Render to SVG and embed.                                                                                                                                                                                                                                          |

## 12. Pitfalls we hit or verified

| Symptom                                                 | Cause                                              | Fix                                                                   |
| ------------------------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Diagram looks different on GitHub and in CI             | v12 defaults (neo, redux-color, ELK) vs older host | Pin `look`, `theme` and `layout` in frontmatter                       |
| Parse error on a node                                   | Lowercase `end` as label text                      | Capitalise or quote it; the generator prefixes reserved ids (`n_end`) |
| `A---oB` draws a circle end                             | `o`/`x` right after a link                         | Add a space; ids starting with `o`/`x` are prefixed by the generator  |
| Label breaks parsing                                    | `"`, `                                             | `, `<`, `>` in text                                                   | Quote the label; use `#quot;`, `#124;`, `#lt;`, `#gt;` (base-10 entity codes) |
| `%%` comment eaten                                      | Comment not on its own line                        | Keep comments on their own line                                       |
| architecture-beta render crash "second element with ID" | Two edges between the same pair                    | One edge per pair                                                     |
| C4 "Expecting 'LBRACE'"                                 | `Node(...)` without children                       | Use `Container` typed as the device, or give the node children        |
| Typed participant shows its id                          | `participant x@{...}` without `as`                 | Add `as Name`                                                         |
| Azure DevOps shows raw text                             | `flowchart` keyword                                | Use `graph`                                                           |

## 13. What `archdiagram.py` emits and what round-trips

| Emitter        | Output                                                                                                                                                                                     | Lossy on                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| `mermaid`      | Pinned frontmatter, `flowchart`, `accTitle`/`accDescr`, subgraphs for every container, classDefs from the contrast-checked palette, `linkStyle` colours per flow category, legend subgraph | Exact geometry (Mermaid lays out)                                          |
| `mermaid-c4`   | `C4Context/Container/Component/Deployment/Dynamic` by `level`                                                                                                                              | No legend, no dashed lines (async is in the label only), refuses DFD kinds |
| `mermaid-arch` | architecture-beta with consistent sides, one edge per pair                                                                                                                                 | Edge labels, protocols, categories                                         |
| `mermaid-seq`  | sequenceDiagram from `step` order                                                                                                                                                          | Containment                                                                |

`archdiagram.py import diagram.mmd` reads a **flowchart** back into the model: node shapes, `[Kind: tech]` labels, subgraphs, edges with labels, dotted = async. Other Mermaid types are not imported.
