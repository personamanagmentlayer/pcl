# Diagram catalogue — 48 types, the question each answers, how to draw it

_Read when deciding which kind of diagram to draw, when a request names a diagram type ("make me a
network diagram", "an event storming board"), or when a diagram is not landing and you suspect it is
the wrong type for the question._

Each entry: **Question** it answers · **Elements & notation** · **Tool(s)** (archdiagram emitter in
`code` when the neutral model can produce it) · **Template** in `assets/templates/` · **Pitfall** —
the one mistake that ruins it. All templates were render-verified with Mermaid 12.2 / mermaid-cli
12.0, D2 (wasm), PlantUML, Graphviz and LikeC4 except `workspace.dsl` (no Structurizr runtime
available; syntax per https://docs.structurizr.com/dsl/language).

Arrow semantics (D4): **initiator → responder** for every structural, deployment and network type;
**data direction** for DFDs and lineage; **time order** for sequence/flow types. State the semantic
in the legend.

---

## A. Structure (static)

**1. C4 system context** — _What is the system, who uses it, what does it depend on?_
One system in scope, people, external systems; no technology detail beyond channels
(https://c4model.com/diagrams/system-context). Tools: `mermaid-c4`, `plantuml` (level `context`),
`structurizr`, `likec4`, `drawio`. Template: `c4-context.puml`, `c4-context.mmd`.
Pitfall: showing internal containers — that is level 2.

**2. C4 container** — _Which deployable/runnable units, which protocols, who owns which data?_
Apps, data stores, queues/topics, functions; technology on every element and edge
(https://c4model.com/diagrams/container). Tools: `drawio`, `mermaid`, `d2`, `plantuml`,
`structurizr`, `likec4`, `excalidraw`, `tldraw`. Template: `c4-container.puml`, `model.c4`,
`workspace.dsl`, `assets/examples/shop-containers.json`.
Pitfall: load balancers, replicas and clusters — they belong in the deployment view.

**3. C4 component** — _What is inside one container and how do its parts collaborate?_
Components of one container plus the neighbours they touch
(https://c4model.com/diagrams/component). Tools: `plantuml` level `component`, `structurizr`,
`likec4`. Pitfall: drawing it for every container — only "if it adds value"; automate if long-lived.

**4. C4 code** — _How is one component implemented?_ UML class / ER, generated from the IDE on demand
(https://c4model.com/diagrams/code). Tools: IDE, PlantUML class, Mermaid `classDiagram`.
Pitfall: maintaining it by hand.

**5. System landscape** — _What systems exist across the organisation and how do they relate?_
All software systems and people, no internals. Tools: `structurizr` (systemLandscape),
`likec4`, `drawio`. Pitfall: becoming a 100-box poster — group by domain, split by business unit.

**6. Layered / block view** — _Which layers exist and what may depend on what?_ Stacked blocks;
dependency rules as text. Tools: Mermaid `block-beta`. Template: `block.mmd`.
Pitfall: implying runtime calls with adjacency — add arrows if dependencies matter.

**7. UML component / package** — _Which modules expose which interfaces?_ Provided/required
interfaces (UML 2.5.1, https://www.omg.org/spec/UML/). Tools: PlantUML component.
Pitfall: confusing UML "component" with C4 "component".

## B. Behaviour and runtime

**8. Sequence** — _In what order do participants exchange messages for one scenario?_ Lifelines left
to right from the initiator; solid = sync, dashed = reply, open head = async; `alt/opt/loop/par`
fragments. Tools: `mermaid-seq`, `plantuml-seq`, D2 `sequence_diagram`. Template: `sequence.mmd`,
`sequence.puml`. Pitfall: one diagram for "the whole system" — one scenario per diagram.

**9. C4 dynamic / collaboration** — _Which elements collaborate, in what numbered order?_ Static layout
plus numbered relationships (https://c4model.com/diagrams/dynamic). Tools: archdiagram with
`level: "dynamic"` and `step` on relations (every emitter prints "n. label"), `likec4` dynamic view,
`structurizr` dynamic view. Pitfall: unnumbered steps — the model warns.

**10. Activity / flowchart** — _What steps, decisions and outcomes does a process have?_ Start/end,
action, decision, manual step. Tools: Mermaid flowchart, PlantUML activity. Template:
`flowchart.mmd`. Pitfall: decision diamonds without labelled branches.

**11. State machine** — _What states can this entity be in, and what moves it between them?_
States, transitions labelled `event [guard] / action`. Tools: Mermaid `stateDiagram-v2`, PlantUML.
Template: `state.mmd`. Pitfall: missing terminal states and invalid transitions nobody notices.

**12. Use case** — _Which actors achieve which goals with the system?_ Actors, system boundary, use
cases. Tools: Mermaid `usecase-beta` (Mermaid 12.0+), PlantUML. Pitfall: using it as a feature list.

## C. Deployment, infrastructure, network, cloud

**13. Deployment (C4 / UML)** — _Where does each container run, per environment?_ Nested deployment
nodes, infrastructure nodes (DNS, LB, firewall), container instances; one environment per diagram;
cloud icons allowed if in the key (https://c4model.com/diagrams/deployment). Tools: `plantuml` level
`deployment`, `structurizr`, `drawio` with provider shapes. Template: `c4-deployment.puml`.
Pitfall: mixing prod and staging on one page.

**14. Network L3 (logical)** — _Which host is on which network, which flows cross which boundary on
which port?_ Networks/subnets/VLANs with CIDR, hosts with IPs, gateways, flows `initiator → responder
[protocol :port, encryption]`. Tools: archdiagram kinds `network`, `region`, `vm`, `firewall`…
→ `drawio`, `d2`, `nwdiag`, `flows`. Template: `network-l3.nw.puml`,
`assets/examples/preprod-network.json`. Pitfall: drawing tunnels inbound — the inside initiates
cloudflared/WireGuard/agent connections.

**15. Network L2 / physical** — _How are devices cabled, which switch port, which VLAN?_ Devices
(Cisco icons), links with port ids, VLAN tags, racks. Tools: draw.io `Cisco19`, `Network2`, `Rack`
libraries (`references/icons.md`), NetBox-driven exports. Pitfall: mixing L2 and L3 on one page.

**16. Flow matrix (rule table)** — _Exactly which connections must be allowed?_ Table: source,
zone, destination, zone, protocol, port, encryption, purpose. Tools: `flows`, `flows-csv`.
Pitfall: data direction instead of initiator — firewall rules follow the initiator.

**17. Cloud landing zone / multi-account** — _Which account/subscription/project owns what, and how
does traffic enter and leave?_ Org → OUs → accounts; hub VPC/VNet, transit gateway, egress/ingress
inspection, on-prem link. Tools: `drawio` with aws4 / azure2 / gcp group shapes, `d2`. Template:
`aws-landing-zone.d2`. Pitfall: account boundaries drawn like network boundaries — use distinct
styles and a legend.

**18. Multi-cloud / hybrid interconnect** — _How do clouds and data centres reach each other?_
Provider frames, interconnects (Direct Connect, ExpressRoute, Cloud Interconnect, FastConnect,
exchange fabrics), routing domains, CIDR plan. Tools: `drawio` with provider libraries.
Pitfall: overlapping CIDRs drawn without comment — show the addressing plan.

**19. Kubernetes topology** — _How does a request reach a pod, and what may talk to what?_ Cluster,
namespaces, ingress, services, workloads, NetworkPolicy, secrets, external data stores. Tools: `d2`,
`drawio` Kubernetes library (`prIcon=pod|svc|ing|deploy|…`). Template: `k8s-topology.d2`.
Pitfall: drawing every pod — draw the workload with its replica count.

**20. Service mesh** — _Which calls are mTLS, which policies apply, where are sidecars/ambient
proxies?_ Workloads, proxies, control plane, policies on edges. Tools: `d2`, `drawio`.
Pitfall: proxies everywhere hiding the business calls — show proxies once, in the legend.

**21. DR / multi-region failover** — _What fails over, how is data replicated, who flips traffic,
with which RPO/RTO?_ Regions (active / standby), replication edges (async/sync), global traffic
manager. Tools: `d2`, `drawio`. Template: `multi-region-dr.d2`.
Pitfall: no RPO/RTO on the diagram — the numbers are the point.

## D. Data

**22. ER / logical data model** — _What entities exist and how are they related?_ Crow's-foot
cardinality, keys. Tools: Mermaid `erDiagram`, D2 `sql_table`. Template: `er.mmd`.
Pitfall: physical types in a logical model.

**23. Physical schema** — _Which tables, columns, keys, types?_ Tools: D2 `sql_table`, DBML, schema
generators. Template: `er.d2`. Pitfall: hand-maintained — generate from migrations.

**24. Data flow / lineage** — _Where does this data come from and where does it go?_ Sources,
transforms, sinks; arrows = data direction. Tools: `mermaid`, `d2`, archdiagram with
`interaction: "data"`. Pitfall: mixing data direction and call direction in one diagram.

## E. Security

**25. DFD threat model** — _Where can an attacker cross a trust boundary?_ External entity, process,
data store, data flow, trust boundary (https://community.owasp.org/Threat_Modeling_Process);
STRIDE per element/flow crossing a boundary (Spoofing, Tampering, Repudiation, Information
disclosure, Denial of service, Elevation of privilege). Tools: Mermaid/D2, OWASP Threat Dragon 2.6.2
(https://github.com/OWASP/threat-dragon/releases), draw.io `DFD` and `ThreatModeling` libraries.
Template: `dfd-threat-model.mmd`. Pitfall: no trust boundaries — then there is nothing to analyse.

**26. Attack tree** — _By which paths can an attacker reach a goal, and which controls cut them?_
Root goal, AND/OR refinements, leaves with mitigations. Tools: Graphviz. Template: `attack-tree.dot`.
Pitfall: no AND/OR distinction.

**27. Security zoning / trust boundaries** — _Which zones exist and which flows cross them?_
Zones (archdiagram kind `zone`, dashed red), flows with port and encryption. Tools: `drawio`, `d2`,
`flows`. Pitfall: zone colour as the only cue (D6) — label "Trust boundary: DMZ".

## F. Process, business, enterprise architecture

**28. BPMN process** — _Who does which step, with which events and gateways?_ BPMN 2.0.2 (Jan 2014,
https://www.omg.org/spec/BPMN/): pools, lanes, tasks, events, gateways, message flows. Tools: bpmn-js
18.31.0, draw.io `BPMN2` library; Mermaid flowchart for informal sketches; generated from the model by
`archdiagram.py --to bpmn` (example `order-fulfilment-bpmn.json`). Pitfall: using flowchart
shapes and calling it BPMN.

**29. Value stream** — _Which stages deliver value to the customer, with which lead times?_ Stages,
handoffs, timings. Tools: draw.io `LeanMapping`, Mermaid flowchart LR. Pitfall: no times — then it is
a flowchart.

**30. Capability map** — _What must the business be able to do, and how well?_ Nested capability
boxes, heat-mapped by maturity/investment. Tools: draw.io, D2 `grid-rows`. Pitfall: heat colour
without a value label (D6).

**31. ArchiMate layered view** — _How do business, application and technology layers support each
other?_ ArchiMate 3.2 (Archi 5.10 supports 3.2, https://www.archimatetool.com/download/). ArchiMate 4
was announced by The Open Group (https://www.opengroup.org/The-Open-Group-Announces-ArchiMate%C2%AE-4-Specification):
layers become domains, ~30% fewer concepts. Tools: Archi, PlantUML `archimate` stdlib, draw.io
`Archimate3`/`Archimate4` libraries; Open Exchange file generated by `archdiagram.py --to archimate`.
Template: `archimate-layered.puml`. Pitfall: mixing 3.2 and 4
notation in one repository — pin one (Rule 0).

**32. Org / team topology** — _Which teams own which systems, and how do they interact?_ Teams,
ownership edges, interaction modes; Conway's law check against the container view. Tools: D2,
draw.io. Pitfall: an org chart instead of an ownership map.

## G. Strategy and planning

**33. Wardley map** — _What is visible to users, how evolved is each component, where to
build/buy?_ Y = value chain, X = evolution (genesis → commodity). Tools: Mermaid `wardley-beta`
(Mermaid 11.14+). Template: `wardley.mmd`. Pitfall: positions with no rationale — annotate moves.

**34. Roadmap / Gantt** — _What happens when, what depends on what?_ Tools: Mermaid `gantt`.
Template: `roadmap-gantt.mmd`. Pitfall: dates with false precision.

**35. Timeline** — _What happened when?_ Tools: Mermaid `timeline`. Template: `timeline.mmd`.

**36. Mindmap / concern map** — _What concerns, quality attributes or options exist?_ Tools: Mermaid
`mindmap`. Template: `mindmap.mmd`. Pitfall: more than three levels.

**37. Quality-attribute radar** — _Where are we against targets?_ Tools: Mermaid `radar-beta`
(11.6+). Template: `radar.mmd`. Pitfall: unscaled axes.

**38. Kanban / decision board** — _Which decisions are open, in review, decided?_ Tools: Mermaid
`kanban`. Template: `kanban.mmd`.

## H. AI, ML and agent systems

**39. RAG architecture** — _How are documents ingested, and how is an answer grounded?_ Two flows:
ingestion (sources → parse/chunk → embed → index) and serving (query → embed → retrieve →
guardrails → LLM → answer, logged). Number the steps (1a…, 2…). Tools: `d2`, `drawio` with provider
AI icons. Template: `rag-architecture.d2`. Pitfall: one undifferentiated flow — separate batch and
online paths.

**40. Agentic / multi-agent system** — _What may the agent do, through which tools, under which
controls?_ Orchestrator, sub-agents, tools via MCP servers, memory, retrieval, guardrails,
human-in-the-loop approval, external LLM; make the **authority boundary** explicit (which calls need
approval). Tools: Mermaid flowchart, `d2`, `drawio`. Template: `agentic-system.mmd`.
Pitfall: drawing the LLM as the centre and the controls as decoration.

**41. ML pipeline / feature store** — _How does data become a deployed model, and how is it
monitored?_ Ingest → feature pipelines → feature store (offline/online) → training → registry →
serving → monitoring/drift. Tools: `d2`, Mermaid flowchart. Pitfall: no feedback loop.

## I. Integration and event-driven

**42. Event-driven / async topology** — _Who publishes what, who consumes it?_ Each topic/queue is
its own container ("Incorrect: model the message bus as a C4 container",
https://c4model.com/abstractions/queues-and-topics); publish and consume edges point from the
service that acts; async drawn dashed. Tools: archdiagram kind `queue` + `interaction: "async"`.
Pitfall: one "Kafka" box in the middle.

**43. Event storming** — _Which commands produce which domain events under which policies?_ Sticky
colours: actor (yellow), command (blue), aggregate (pale yellow), event (orange), policy (lilac),
external system (pink), read model (green) — always with the type in text. Tools: D2, Excalidraw,
tldraw (sticky `note` shapes). Template: `event-storming.d2`. Pitfall: colour as the only type cue
(D6) — the template writes "(event)" on each sticky.

**44. Enterprise Integration Patterns** — _Which messaging patterns route and transform data?_
Channels, routers, translators, endpoints (Hohpe/Woolf). Tools: draw.io `Eip` library.
Pitfall: inventing symbols — use the library.

**45. CI/CD pipeline** — _How does a commit reach production, with which gates?_ Stages, gates,
artefact store, environments, rollback. Tools: Mermaid flowchart. Template: `cicd-pipeline.mmd`.
Pitfall: gates hidden in text — draw them as decision points.

## J. Operations

**46. Observability topology** — _Which signal is collected where, stored where, who is paged?_
Tools: `d2`. Template: `observability.d2`. Pitfall: no alert path to a human.

**47. Packet / protocol layout** — _How is this header or frame laid out?_ Tools: Mermaid `packet`.
Template: `packet.mmd`.

**48. Icon overview (architecture-beta)** — _What are the main services, at a glance?_ Mermaid
`architecture-beta` (since 11.1.0, beta): groups, services, junctions, icons; **no edge labels**, so
intent is lost (audit MMD006). Tools: `mermaid-arch`. Template: `architecture-beta.mmd`.
Pitfall: using it as the architecture record — keep it for slides.

---

## Choosing between neighbours

| Confusable pair          | Choose the first when…                           | …the second when                              |
| ------------------------ | ------------------------------------------------ | --------------------------------------------- |
| Container vs deployment  | the question is _what runs and talks_            | the question is _where and how many_          |
| Sequence vs dynamic      | ordering and replies matter                      | spatial layout of collaborators matters       |
| DFD vs container         | the question is _where data crosses trust_       | the question is _how it is built_             |
| Network L3 vs deployment | IPs, CIDRs, ports, zones                         | runtimes, clusters, instances                 |
| ER vs physical schema    | discussing meaning with domain experts           | reviewing migrations                          |
| ArchiMate vs C4          | enterprise architects, portfolio, business layer | delivery teams, one system                    |
| Flowchart vs BPMN        | quick internal sketch                            | process with roles, events, executable intent |
