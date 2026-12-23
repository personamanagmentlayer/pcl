# Structurizr and LikeC4 — model-based architecture as code

_Read when one model must produce many consistent views (context, container, deployment, dynamic), when a team wants C4 "done properly" in a repository, or when you emit `structurizr` or `likec4` from `scripts/archdiagram.py`._

Diagramming tools draw pictures. Modelling tools hold **one model** and generate **views** from it, so a renamed container is renamed in every diagram at once. The C4 authors recommend modelling tools for long-lived documentation (https://c4model.com/tooling). This is D8 at its strongest. Choose a modelling tool when there are three or more views of the same system, several teams, or drift problems. Do not choose one for a one-off sketch or a single README diagram: Mermaid is lighter there.

|             | Structurizr                                                           | LikeC4                                                                          |
| ----------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Language    | Structurizr DSL (`workspace.dsl`)                                     | LikeC4 DSL (`*.c4`, `*.likec4`)                                                 |
| Notation    | C4 abstractions, fixed                                                | C4-inspired, **custom element kinds**, any depth                                |
| Status 2026 | Cloud service **shut down 2026-09-30**; "vNext" single tool           | 1.60.0 (2026-10-15), MIT, very active                                           |
| Licence     | Open core: `local`/`export`/`playground` free, `server` licensed      | MIT                                                                             |
| Viewer      | `structurizr local` (Docker or JAR)                                   | `likec4 serve`, static site with `likec4 build`                                 |
| Exports     | PlantUML, C4-PlantUML, Mermaid, WebSequenceDiagrams, PNG/SVG, JSON    | PNG/JPG, JSON, **draw.io** (with round-trip), Mermaid, DOT, D2, PlantUML, React |
| MCP         | Official: `structurizr/mcp`, hosted `https://mcp.structurizr.com/mcp` | Official: `@likec4/mcp` 1.60.0                                                  |

## 1. Structurizr (verified 2026-10-18)

**Product changes you must know:**

- **The Structurizr cloud service shut down on 2026-09-30.** Sign-ups closed 2025-12-31, everything was read-only from 2026-07-01 (https://www.patreon.com/posts/142577083). A workspace that still pushes to `api.structurizr.com` is dead (`audit_diagrams.py` `DSL001`).
- **"Structurizr vNext"** merged CLI, Lite, on-premises and the libraries into **one tool, one repo** (https://github.com/structurizr/structurizr). It is a single JAR with commands `local`, `server`, `playground`, `export`, `push`, `pull`, `validate`, `inspect` and more. App releases are date-tagged; the latest is 2026.09.19. Java 21 is required.
- **Graphviz auto-layout was removed from the UI** in favour of Dagre.
- **Mapping from the old products** (https://docs.structurizr.com/eol):

  | Old product | Now                         |
  | ----------- | --------------------------- |
  | Lite        | `local`                     |
  | CLI         | `push`, `pull`, `export`, … |
  | On-premises | `server`                    |

- **Running locally:**

  ```
  docker run -it --rm -p 8080:8080 -v $PWD:/usr/local/structurizr structurizr/structurizr local
  ```

  Then open http://localhost:8080. `workspace.dsl` is created in the mounted folder.

**DSL essentials** (https://docs.structurizr.com/dsl/language):

```
workspace "Shop" "How an order flows through the Shop" {
    !identifiers hierarchical
    model {
        customer = person "Customer" "Buys products online"
        shop = softwareSystem "Shop" "Online store" {
            web = container "Web App" "Catalogue and checkout UI" "Next.js"
            api = container "Orders API" "Validates and places orders" "Go"
            db = container "Orders DB" "Orders" "PostgreSQL" {
                tags "Database"
            }
        }
        pay = softwareSystem "Payment Provider" "Card payments" {
            tags "External"
        }
        customer -> shop.web "Browses and orders using" "HTTPS"
        shop.web -> shop.api "Places orders" "HTTPS/JSON"
        shop.api -> shop.db "Reads and writes" "SQL/TLS"
        shop.api -> pay "Authorises payment" "HTTPS"
    }
    views {
        systemContext shop "context" {
            include *
            autolayout lr
        }
        container shop "containers" {
            include *
            autolayout lr
        }
        styles {
            element "Person" {
                shape person
            }
            element "Database" {
                shape cylinder
            }
            element "External" {
                background "#6B6B6B"
                color "#FFFFFF"
            }
            relationship "Async" {
                dashed true
            }
        }
    }
}
```

- **`!identifiers hierarchical`** lets you reference `shop.api`, so renames stay local. The default is flat, global ids (`DSL002` suggests hierarchical).
- **Views:** `systemLandscape`, `systemContext`, `container`, `component`, `filtered`, `dynamic` (ordered steps), `deployment` (one environment), `custom`, `image` (PlantUML/Mermaid/Kroki images inside the workspace). In each view: `include`/`exclude` (`*`, expressions), `autoLayout tb|bt|lr|rl [rankSep] [nodeSep]`, `animation`, `title`, `description`.
- **Shapes:** Box, RoundedBox, Circle, Ellipse, Hexagon, Diamond, Cylinder, Bucket, **Pipe** (a queue), Person, Robot, Folder, WebBrowser, Window, Terminal, Shell, MobileDevice\*, Component. **Borders:** solid, dashed, dotted. **Relationships:** `routing Direct|Orthogonal|Curved`, `style solid|dashed|dotted`, `thickness`.
- **Deployment:** `deploymentEnvironment "Live" { deploymentNode "AWS" { deploymentNode "ECS" { containerInstance shop.api } } }`, plus `infrastructureNode` for load balancers, DNS and firewalls. Use a separate view per environment (C4 rule: one environment per deployment diagram).
- `theme`/`themes <url>` apply icon themes by tag. Also `!docs`, `!adrs`, `!include`, `!script`. `!ref` and `!extend` are deprecated.
- **Export:**

  ```
  export -workspace <path|URL> -format plantuml|plantuml/structurizr|plantuml/c4plantuml|mermaid|websequencediagrams|static|png|svg|json|theme
  ```

  DOT and Ilograph are not listed for vNext.

- **MCP (official):**
  - Docker image `structurizr/mcp` (port 3000), hosted at `https://mcp.structurizr.com/mcp`.
  - Flags enable DSL, PlantUML, Mermaid and server-CRUD tools.
  - Tools validate, parse and inspect DSL, and export a view to Mermaid or C4-PlantUML (https://docs.structurizr.com/ai/mcp).
  - Use it to **validate** DSL that `archdiagram.py` or an agent generated. Verified 2026-10-18 with the Structurizr CLI 2025.11.09 on Java 21: `structurizr.sh validate -workspace d.dsl` exits 0 for the generator's DSL and for `assets/templates/workspace.dsl`, and exits 1 with the line number on a dangling relationship (`The destination element "zz" does not exist at line 4`). `structurizr.sh export -format plantuml/c4plantuml` then produced 6 views, all of which render in PlantUML 1.2026.9. The CLI needs Java 17+; on Java 11 it fails with `UnsupportedClassVersionError`. vNext (2026.09.19) ships no JAR asset on its GitHub release, so the last standalone CLI is what CI can download.

**Rules the generator enforces.** C4 in Structurizr is strict:

- containers (`container`, `database`, `queue`, `service`) must sit inside a `softwareSystem` element;
- components must sit inside a container;
- DFD kinds are refused;
- network/infra models are refused (use `infrastructureNode` by hand, or LikeC4, which has custom kinds).

**Mapping:** `person` → `person`; `system` → `softwareSystem`; container kinds → `container` tagged `Database`/`Queue`; `group`/`zone` → `group`; `interaction != sync` → a relationship tag styled dashed.

## 2. LikeC4 (verified 2026-10-18; validated with likec4 1.56.0 in this session)

- **What it is:** an architecture-as-code language with **your own element kinds** and nesting. Files are `.c4`/`.likec4`, merged into one model, with blocks `specification`, `model`, `views` and `global` (https://likec4.dev/dsl/intro/). MIT.
- **CLI** (https://likec4.dev/tooling/cli/):

  | Command                                        | Does                                                           |
  | ---------------------------------------------- | -------------------------------------------------------------- |
  | `npx likec4 serve`                             | Live preview, port 5173                                        |
  | `likec4 build -o dist`                         | Static site                                                    |
  | `likec4 export png -o assets`                  | Playwright export                                              |
  | `likec4 export json`                           | Model as JSON                                                  |
  | `likec4 export drawio --roundtrip`             | draw.io output that reads back                                 |
  | `likec4 gen mermaid\|dot\|d2\|plantuml\|react` | Code generation                                                |
  | `likec4 validate`                              | **Exits 1** on errors and layout drift; verified, use it in CI |
  | `likec4 format --check`                        | Formatting check                                               |
  | `--use-dot`                                    | Graphviz layout                                                |

- **MCP:** `@likec4/mcp` 1.60.0 (binary `likec4-mcp`), from the same monorepo. Its tool list is not verified here.

Verified (`likec4 validate` exit 0; `gen mermaid` produced one file per view):

```
specification {
  element person {
    style { shape person }
  }
  element system
  element container
  element database {
    style { shape storage }
  }
  element queue {
    style { shape queue }
  }
  tag external
  relationship async {
    line dashed
  }
}

model {
  customer = person 'Customer' {
    description 'Buys products online'
  }
  shop = system 'Shop' {
    api = container 'Orders API' {
      technology 'Go'
      description 'Validates and places orders'
    }
    db = database 'Orders DB' {
      technology 'PostgreSQL'
    }
    bus = queue 'Order events' {
      technology 'Kafka'
    }
  }
  pay = system 'Payment Provider' {
    #external
  }
  customer -> shop.api 'Places orders using' {
    technology 'HTTPS'
  }
  shop.api -> shop.db 'Reads and writes' {
    technology 'SQL/TLS'
  }
  shop.api -[async]-> shop.bus 'Publishes OrderPlaced'
  shop.api -> pay 'Authorises payment'
}

views {
  view index {
    title 'Shop — landscape'
    include *
  }
  view containers of shop {
    title 'Shop — containers'
    include *
    autoLayout LeftRight
  }
  dynamic view checkout {
    title 'Checkout'
    customer -> shop.api 'POST /orders'
    shop.api -> shop.db 'INSERT order'
    shop.api -> shop.bus 'OrderPlaced'
  }
}
```

- **Name your views** (`view containers of shop`). An anonymous `view of shop` gets a generated id (`view_1hsxfx7`) that changes file names on every export.
- **Dynamic views:** `->` steps, `<-` responses, `parallel { }`, and a `sequence` variant that supports only leaf elements.
- **Deployment views:** `deployment { environment prod { vm vm1 { instanceOf cloud.api } } }` plus `deployment view prod { include prod.** }`. That syntax came from docs we could not fetch: validate it with `likec4 validate`.
- **Why LikeC4 for network/infra models:** you can declare `element vm`, `element firewall` or `element subnet` with their own shapes. The generator does exactly this, declaring one element kind per model kind used, and it validates.

## 3. Choosing between them, and versus diagram tools

| Situation                                                                                             | Pick                                                                                                         |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Strict C4, many systems, documentation and ADRs next to the model                                     | Structurizr                                                                                                  |
| C4-like but you need your own kinds (VM, subnet, agent, bucket), a modern viewer, draw.io export, MIT | LikeC4                                                                                                       |
| One diagram in a README                                                                               | Mermaid (`references/mermaid.md`)                                                                            |
| Humans will rearrange the picture                                                                     | draw.io: generate it (`likec4 export drawio --roundtrip`, or `archdiagram.py render model.json --to drawio`) |

**Rule 0 still applies:** if the repository already has a `workspace.dsl` or `.c4` files, that model is the source of truth. Add the new view there; do not start a parallel model in `archdiagram` JSON. `archdiagram.py` is for repositories with no model yet, and for converting between pictures.

## 4. Generator notes

- `render --to structurizr` emits a hierarchical-identifier workspace with tags, a context view per internal system with children, a container view when `level` is container or below, and styles for Person, Database, Queue (pipe), External and Async. It **fails with a clear message** when the model cannot be C4: a container outside a system, or DFD kinds. `render --to all` reports it as `skip`.
- `render --to likec4` emits a specification of the kinds actually used, with person/storage/queue shapes, an `external` tag and `async`/`data` relationship kinds with dashed/dotted lines. It also emits the model with technology and description, and an `index` view including every container's children with `autoLayout`. It validated for both the C4 example and the network example in this session.
- There is no importer for DSL or `.c4`: they are already models. Export them to the format you need with their own CLIs.
