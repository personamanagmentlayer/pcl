# Fundamentals — what a diagram is for

_Read when starting any diagram, when a diagram "looks fine" but nobody uses it, when choosing which
views a system needs, or when reviewing someone else's picture._

An architecture diagram is an **argument in picture form**: it claims that a system is built a
certain way, so that a specific reader can make a specific decision. Every rule in this skill derives
from that sentence. A diagram with no stated question cannot be checked, so it cannot be wrong, so it
is not useful — it is decoration (D1).

---

## 1. Question, audience, decision (D1)

Before the first box, write three lines. If you cannot, you are not ready to draw.

| Line                     | Example (good)                                                                      | Example (bad)       |
| ------------------------ | ----------------------------------------------------------------------------------- | ------------------- |
| **Question**             | "Which deployable units make up the Shop, and how does an order flow between them?" | "Shop architecture" |
| **Audience**             | On-call engineers who were not in the design meetings                               | "Everyone"          |
| **Decision it supports** | Where to look first when checkout latency spikes                                    | —                   |

The title of the diagram is the question compressed: `Shop — container view` plus the question as a
subtitle. The archdiagram model makes this explicit: `title`, `question`, `audience`, `level`
(`scripts/archdiagram.py validate` warns when `question` is missing).

**One question per diagram.** "How is it deployed _and_ how does checkout work _and_ who owns what"
is three diagrams. Trying to answer all three in one picture is the single most common cause of
unreadable diagrams (D7).

**Audience sets vocabulary and depth.** Executives: systems, people, money flows, risks.
Architects: containers, protocols, data ownership, trust boundaries. On-call: hosts, ports, queues,
failure domains. Auditors: data stores, encryption, who can reach what. The same system yields
different diagrams; none of them is "the" architecture.

---

## 2. Vocabulary — ISO/IEC/IEEE 42010:2022, used practically

ISO/IEC/IEEE 42010:2022 (published 2022-11-07, https://www.iso.org/standard/74393.html) defines the
vocabulary of architecture descriptions. It prescribes **no** notation, method or tool — which is
why it is useful: it tells you what you must decide, not how to draw it. Concepts per
http://www.iso-architecture.org/42010/cm/:

| 42010 concept                                     | Meaning                                                                                        | What it becomes in practice                                                                                                            |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **Entity of interest** (was "system of interest") | What is being described                                                                        | The scope box of every diagram                                                                                                         |
| **Stakeholder**                                   | Someone with concerns about it                                                                 | The `audience` line                                                                                                                    |
| **Concern**                                       | An interest: cost, latency, safety, compliance…                                                | The `question` line                                                                                                                    |
| **Architecture viewpoint**                        | Conventions for building one _kind_ of view: which concerns, which model kinds, which notation | Your diagram _type_ + its legend rules (e.g. "network view: groups are networks with CIDR, edges are initiator → responder with port") |
| **Architecture view**                             | One concrete expression of the architecture for some concerns                                  | One diagram (or a small set)                                                                                                           |
| **Model kind** / view component                   | Conventions for one type of model (was "architecture model")                                   | The neutral model, a C4 model, a BPMN model…                                                                                           |
| **Correspondence** (+ rules)                      | Relations between elements in different views                                                  | "Container `api` in the container view is deployed as pods in the deployment view" — keep ids identical across views                   |
| **Stakeholder perspective** (new 2022)            | Groups concerns                                                                                | e.g. "security perspective" = threat model + network view + flow matrix                                                                |
| **Architecture aspect** (new 2022)                | Links concerns to views                                                                        | e.g. "availability aspect" spans deployment + DR views                                                                                 |
| **Architecture rationale**                        | Why, and alternatives rejected                                                                 | ADRs linked from the diagram, not text on it                                                                                           |

Two practical consequences:

1. **Define the viewpoint before drawing the view.** "Arrows mean who opens the connection" is a
   viewpoint rule. Write it in the legend (D4, D5). Different diagram types may legitimately use
   different arrow semantics (dependency vs data flow), but never inside one diagram.
2. **Correspondence is cheap if ids are stable.** Use the same element ids across the context,
   container, deployment and network views. The archdiagram model does this by construction: one
   model, many emitters; and `parent` nesting expresses containment consistently.

---

## 3. Choosing the views: question → view

| If the reader asks…                                                        | Draw                            | Level / notation               | Emitter / template                                                             |
| -------------------------------------------------------------------------- | ------------------------------- | ------------------------------ | ------------------------------------------------------------------------------ |
| What is this system, who uses it, what does it depend on?                  | System context                  | C4 L1                          | `mermaid-c4`, `plantuml` (level `context`), `assets/templates/c4-context.puml` |
| What systems exist in the enterprise and how do they relate?               | System landscape                | C4 supplementary               | `structurizr` (systemLandscape), `likec4`                                      |
| What are the deployable/runnable units and their protocols?                | Container view                  | C4 L2                          | `drawio`, `mermaid`, `d2`, `structurizr`, `likec4`                             |
| What is inside one container?                                              | Component view                  | C4 L3                          | `plantuml` level `component`                                                   |
| How does one scenario unfold over time?                                    | Sequence / dynamic view         | UML sequence, C4 dynamic       | `mermaid-seq`, `plantuml-seq`, `sequence.mmd`                                  |
| Where does each unit run, on what infrastructure, per environment?         | Deployment view                 | C4 deployment / UML deployment | `plantuml` level `deployment`, `c4-deployment.puml`                            |
| Which host is on which network, what crosses which boundary on which port? | Network view (L3) + flow matrix | nwdiag, cloud group shapes     | `nwdiag`, `flows`, `drawio`                                                    |
| Where can an attacker cross a trust boundary?                              | DFD threat model                | DFD + STRIDE                   | `dfd-threat-model.mmd`                                                         |
| What data exists and how is it keyed?                                      | ER / logical data model         | Crow's foot                    | `er.mmd`, `er.d2`                                                              |
| What states can this entity be in?                                         | State machine                   | UML state                      | `state.mmd`                                                                    |
| What steps does a process take, who does them?                             | Activity / BPMN                 | BPMN 2.0.2, flowchart          | `flowchart.mmd`, bpmn.io                                                       |
| What business capabilities, which apps realise them?                       | Capability map / ArchiMate      | ArchiMate 3.2                  | `archimate-layered.puml`                                                       |
| Where should we invest / what is commodity?                                | Wardley map                     | Wardley                        | `wardley.mmd`                                                                  |
| What happens when, and in which order do we migrate?                       | Roadmap / timeline              | Gantt                          | `roadmap-gantt.mmd`, `timeline.mmd`                                            |

The full catalogue (35+ types with pitfalls) is `references/diagram-catalog.md`.

**Minimum viable set** for a typical product team (consistent with c4model.com's guidance that
context and container diagrams "are sufficient for most software development teams",
https://c4model.com/diagrams): system context, container view, one deployment view per environment
that differs materially, and a sequence diagram for each critical or confusing scenario. Add a network
view and a threat model as soon as anything is internet-facing or regulated.

---

## 4. The 4+1 view model and arc42 — where diagrams live

**4+1** (Philippe Kruchten, _IEEE Software_ 12(6), Nov 1995,
https://en.wikipedia.org/wiki/4%2B1_architectural_view_model): logical (structure for end users),
process (runtime concurrency), development (code organisation), physical (deployment), plus
scenarios that tie them together. Still the best one-line reminder that **one view is never
enough**, and that scenarios (sequence diagrams) are what validates the static views.

**arc42** (12 sections, https://docs.arc42.org/home/) gives every diagram a home:

| arc42 section                     | Diagrams that belong there                                              |
| --------------------------------- | ----------------------------------------------------------------------- |
| 3 Context and Scope               | System context (business and technical context: add protocols/channels) |
| 5 Building Block View (mandatory) | Level 1 = container view, level 2 = component view, level 3 = code      |
| 6 Runtime View                    | Sequence / dynamic diagrams for key scenarios, state machines           |
| 7 Deployment View                 | Deployment and network views, per environment                           |
| 8 Crosscutting Concepts           | Security zoning, data model, observability topology                     |
| 9 Architecture Decisions          | ADRs; link from diagrams, do not embed                                  |
| 11 Risks and Technical Debt       | Threat model, attack trees, DR diagrams with gaps marked                |

C4 ↔ arc42 mapping per https://c4model.com/faq: Context ↔ §3, Container ↔ §5 level 1,
Component ↔ §5 level 2, Code ↔ §5 level 3.

---

## 5. Model, diagram, picture

|             | What it is                                            | Example                                               | Can answer "what calls the DB?" |
| ----------- | ----------------------------------------------------- | ----------------------------------------------------- | ------------------------------- |
| **Model**   | Structured facts: elements, relationships, properties | archdiagram JSON, Structurizr workspace, LikeC4 `.c4` | Yes, by query                   |
| **Diagram** | A view of a model, laid out with a notation           | `.drawio`, `.mmd`, `.d2` generated or written         | Only by reading                 |
| **Picture** | Pixels                                                | PNG in a slide                                        | No                              |

Rules that follow:

- **Keep the model or the diagram-as-code in version control; treat pictures as build artefacts**
  (D8). An SVG committed alone is a fact nobody can update.
- **When two views must agree, derive them from one model** (correspondence for free). This is what
  `scripts/archdiagram.py render model.json --to all` does: 17 outputs, one source.
- **Hand-drawn is fine for thinking**, not for records. Whiteboard → photo → model the result.

---

## 6. Abstraction levels (D2)

One diagram, one level. Mixing levels is the second most common defect after "no question".

| Level                  | Typical elements                                                     | Wrong neighbours         |
| ---------------------- | -------------------------------------------------------------------- | ------------------------ |
| Enterprise / landscape | Business units, software systems                                     | Databases, classes       |
| System context         | One system, people, external systems                                 | Containers, servers      |
| Container              | Apps, databases, queues/topics, functions                            | Classes, VLANs           |
| Component              | Modules/services inside one container                                | Other systems' internals |
| Code                   | Classes, tables                                                      | Anything deployable      |
| Deployment / infra     | Nodes, clusters, networks, container _instances_                     | Business capabilities    |
| Network                | Networks/subnets/VLANs with CIDR, devices with IPs, flows with ports | Business processes       |

**Tell-tale signs of mixed levels**: a database next to a "Payments System"; a class name next to a
Kubernetes cluster; a firewall in a context diagram. Fix by moving the detail to a lower-level view
and linking (draw.io `link`, D2 `link`, archdiagram `url`).

The archdiagram `level` field records the intended level; `kind` should agree with it (e.g. level
`container` → kinds person/system/container/database/queue). Network kinds (`router`, `firewall`,
`vm`…) belong in `deployment` or `network` levels.

---

## 7. The diagram brief

Fill it before drawing anything non-trivial. Two minutes; saves a redraw.

```markdown
## Diagram brief

- Title / question: Shop — container view: which deployable units, how does an order flow?
- Audience: on-call engineers; secondary: new joiners
- Decision supported: where to look first when checkout fails
- Level (one): container # D2
- Scope boundary: the Shop system; externals shown as one box each
- Arrow meaning: initiator → responder (sync solid, async dashed) # D4
- Must show: every container, protocol on every cross-container edge, queues as containers
- Must NOT show: replicas, load balancers, classes, cloud accounts (→ deployment view)
- Destination: docs/architecture in Git, rendered in MkDocs; editable by the team # D12
- Format chosen: archdiagram model → drawio + mermaid + describe
- Owner / review date: platform-architecture / every release # D9
```

---

## 8. Definition of done

A diagram is done when **all** of these are true. `scripts/audit_diagrams.py` checks the mechanical
ones; the rest is review.

| #   | Check                                                                                                 | Invariant | Mechanical?                        |
| --- | ----------------------------------------------------------------------------------------------------- | --------- | ---------------------------------- |
| 1   | Title states scope; subtitle states the question                                                      | D1        | partly (SEM001)                    |
| 2   | One abstraction level                                                                                 | D2        | no                                 |
| 3   | Every element: name, type, technology (if technical), responsibility                                  | D3        | partly (SEM007, model D3 warnings) |
| 4   | Every edge labelled with a verb phrase; protocol/port where it crosses a boundary; one arrow semantic | D4        | partly (SEM003/SEM004, model D4)   |
| 5   | Legend covers every shape, colour, line style, icon, border                                           | D5        | partly (SEM002)                    |
| 6   | Meaning survives greyscale; text ≥ 4.5:1; marks ≥ 3:1                                                 | D6        | partly (DIO007)                    |
| 7   | ≲ 20 elements, minimal crossings, one flow direction                                                  | D7        | partly (SEM005)                    |
| 8   | Source in Git; rendered output reproducible; editable exports embed source                            | D8        | partly (DOC001, DOC002, MMD001)    |
| 9   | Owner, date, version, status visible                                                                  | D9        | model D9 warning                   |
| 10  | Short alt text + long description exist and match                                                     | D10       | partly (A11Y001/002, MMD003)       |
| 11  | Rendered by the target tool without repair                                                            | D11       | **yes — render it**                |
| 12  | Format matches where it is read and who edits it                                                      | D12       | no                                 |

"Rendered" means opened by the real tool or its CLI, not "the XML looks plausible". Generated
draw.io files with duplicate ids open fine and silently drop cells; tldraw files with dangling
bindings load without error. Only a render proves D11.

---

## 9. Anti-patterns (and the fix)

| Anti-pattern                           | Symptom                                                                                           | Fix                                                                                                   |
| -------------------------------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| **Boxes-and-arrows soup**              | Unlabelled boxes, unlabelled lines, no legend; every reader invents a meaning                     | Brief first; label types (D3) and edges (D4); add legend (D5)                                         |
| **Mixed abstractions**                 | A class, a database and a whole system as peers                                                   | Split per level (D2); link down                                                                       |
| **The everything diagram**             | 60 boxes, crossings everywhere, 6-pt text                                                         | Split by question and scope (D1, D7); one view per concern                                            |
| **Unlabelled or "uses" lines**         | Arrows that only say "uses", "calls", "data"                                                      | Verb phrase + protocol: "Publishes OrderPlaced [Kafka/TLS]"                                           |
| **Bidirectional arrows**               | `<->` hides who depends on whom and who opens the connection                                      | Two directed edges, or one edge in the initiator direction with the response implied                  |
| **Ambiguous arrow direction**          | Some arrows show calls, others data                                                               | Declare one meaning in the legend (D4); DFDs are data-direction, everything else initiator            |
| **Stale diagram**                      | Shows a service decommissioned last year                                                          | Owner + date + status on the diagram (D9); render from source in CI; audit DOC002                     |
| **Marketing diagram**                  | Glossy, icon-heavy, no protocols, no boundaries; looks great, answers nothing                     | Keep for slides; never as the architecture record                                                     |
| **Icon soup**                          | 40 vendor icons, no text labels, three icon styles                                                | One icon set; icon **plus** text label; type in label; icons in the legend (D5)                       |
| **Colour-only meaning**                | "Red boxes are PCI scope" with no other cue                                                       | Add text/pattern/border; check greyscale (D6)                                                         |
| **Message bus as one box**             | "Kafka" in the middle, everything connected to it                                                 | Model each topic/queue as its own container (C4 guidance), label publish/consume                      |
| **Load balancers in a container view** | Infra noise in a logical view                                                                     | Move to deployment/network view (C4 container guidance)                                               |
| **Picture-only**                       | PNG in a wiki, source lost                                                                        | Commit source; prefer `.drawio.svg` / `.excalidraw.svg` editable exports (D8)                         |
| **Generated but unverified**           | Agent emits draw.io XML that "should" work                                                        | Render with the target CLI/library (D11); run `audit_diagrams.py`                                     |
| **Tunnel drawn backwards**             | Inbound arrow for a tunnel the inside opens outward (cloudflared, reverse SSH, pull-based agents) | Arrow from initiator; note "traffic flows back over this connection"; flow matrix lists the initiator |

---

## 10. Working order (the whole skill in eight steps)

1. **Brief** (§7): question, audience, level, arrow meaning, destination.
2. **Rule 0**: if the repository already has diagrams, use their tool, notation, palette and icon set.
3. **Model**: write or extend the archdiagram model (or the existing Structurizr/LikeC4 model).
4. **Validate**: `archdiagram.py validate model.json` — fix errors, read every warning.
5. **Render** to the destination formats (`--to drawio,mermaid,describe` …).
6. **Verify by rendering** with the target tool (D11) and look at the result.
7. **Audit**: `audit_diagrams.py docs/` — zero errors, warnings justified.
8. **Publish** source + output + long description; set owner/date/status.

---

## 11. Five questions to ask of any diagram you are handed

1. **What question does it answer, for whom?** If the title cannot tell you, nothing else will (D1).
2. **What is a box here?** Pick three boxes and say their type. If you cannot, D3 failed.
3. **What does an arrow mean?** Calls, data, dependency, deployment? Is it the same for every arrow
   (D4)?
4. **What is missing on purpose?** A good diagram states its scope boundary; ask what was left out
   and where it lives.
5. **Is it still true?** Owner, date, status (D9). If unknown, verify against the code, the
   infrastructure or the model before relying on it.
