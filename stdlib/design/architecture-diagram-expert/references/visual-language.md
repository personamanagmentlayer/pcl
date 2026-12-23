# Visual language — layout, colour, labels, legends, icons, accessibility

_Read when laying out a diagram by hand, choosing colours or icons, writing labels, building a
legend, making a diagram accessible, or deciding between a sketchy and a formal look._

A diagram is read in this order: overall shape → groups → the biggest labels → arrows → small text.
Everything below serves that order. When in doubt, remove rather than add (D7).

---

## 1. Layout

### Direction — one per diagram (D7)

| Diagram                                                                                         | Direction                                              | Why                                 |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------- |
| Context, container, request flows, pipelines                                                    | **Left → right**                                       | Matches reading order; wide screens |
| Layered architecture, deployment nesting, org charts, network tiers (internet → DMZ → internal) | **Top → bottom**                                       | Depth = trust or layer              |
| Sequence                                                                                        | Participants L→R in order of first involvement, time ↓ | Convention                          |
| Wardley                                                                                         | Fixed axes                                             | Position carries meaning            |

The initiator sits upstream (left or top). Feedback edges (responses, callbacks, async consumers)
going "backwards" are fine if few; many backward edges mean the direction or the ranking is wrong.

The archdiagram layout is a compound layered layout: ranks follow the relationships (longest path
after breaking cycles), order within a rank minimises crossings (barycentre sweeps), containers are
laid out recursively, and the gap between ranks grows with the longest edge label so labels never
cover their arrows. Set `direction` to `LR`, `TB`, `RL` or `BT` in the model.

### Grid and alignment

- Snap to a grid: **10 px** in draw.io (`gridSize="10"`), **20** in Excalidraw (`gridSize: 20`).
- Same element type → same size. Align centres along the flow axis; equal gaps between ranks.
- Whitespace separates groups better than lines do. Leave ≥ 40 px between sibling groups.
- Keep a **title band** at the top (title, question, provenance — D1, D9) and the **legend** at the
  right or bottom, outside the content.

### Edges and crossings

- **Orthogonal** routing for architecture and network diagrams (draw.io `edgeStyle=orthogonalEdgeStyle`,
  `rounded=1`); straight for UML; curved only for mind maps.
- Crossings: reorder before rerouting. When unavoidable, use **line jumps** (`jumpStyle=arc` in
  draw.io) so the reader sees two lines, not a junction.
- An edge must never pass **through** an unrelated box. archdiagram's router detects that and detours
  through a free lane above/below (LR) or left/right (TB); draw.io gets the lane as waypoints.
- **Parallel edges** between the same two nodes are offset (distinct ports in draw.io, perpendicular
  shift in Excalidraw) so both remain visible and labelled.
- Label each edge once, near its middle, on a white label background. 1–3 words + protocol.
- Fan-out of 5+ arrows from one node: consider a junction (Mermaid architecture-beta `junction`) or
  splitting the diagram.

### Grouping and nesting

- Enclosure (a boundary box) is the strongest grouping cue; use it for real boundaries only: system,
  trust zone, network, region, cluster, account.
- **Nesting depth ≤ 3** visible levels (e.g. region → network → cluster). Deeper → split the view.
- Distinguish boundary _kinds_ by border style **and** label: archdiagram uses dashed grey (group),
  dashed red (trust boundary), dashed blue with CIDR (network), solid grey with light fill (region/
  site), dashed light-blue (cluster) — and always writes "[Network: 172.20.8.0/24]" in the title.

---

## 2. Colour system (D6)

### Rules

1. Colour **reinforces** meaning that is already in text, shape or line style — never the only cue
   (WCAG 1.4.1 Use of Color, Level A).
2. Text vs its background **≥ 4.5:1** (WCAG 1.4.3 AA); **≥ 3:1** for large text.
3. Graphical objects needed to understand the content (borders, arrows, icons) **≥ 3:1** against
   adjacent colours (WCAG 1.4.11 AA, https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html);
   2.999:1 fails. Exempt only if the same information is available as text (e.g. a table).
4. One meaning per colour per diagram set; same palette across all views of a system (Rule 0).
5. Check in **greyscale** and with a colour-vision-deficiency simulator before publishing.

### The archdiagram palette (measured)

| Key                                              | Fill       | Stroke    | Text      | Text/fill | Stroke/white |
| ------------------------------------------------ | ---------- | --------- | --------- | --------- | ------------ |
| person                                           | `#08427B`  | `#052E56` | `#FFFFFF` | 10.12     | 13.71        |
| system                                           | `#1168BD`  | `#0B4884` | `#FFFFFF` | 5.62      | 9.23         |
| container / database / queue / storage / service | `#2D6DB5`  | `#1F4E85` | `#FFFFFF` | 5.29      | 8.44         |
| component                                        | `#B9D8F5`  | `#2D6DB5` | `#0B2545` | 10.41     | 5.29         |
| external                                         | `#6B6B6B`  | `#4A4A4A` | `#FFFFFF` | 5.33      | 8.86         |
| process / actor / node / device                  | `#FFFFFF`  | `#1F2937` | `#1F2937` | 14.68     | 14.68        |
| boundary (group)                                 | none       | `#4B5563` | `#1F2937` | —         | 7.56         |
| zone (trust boundary)                            | none       | `#B42318` | `#B42318` | —         | 6.57         |
| network                                          | none       | `#1F5FA8` | `#1F4E85` | —         | 6.44         |
| region                                           | light fill | `#4B5563` | `#1F2937` | —         | 7.56         |
| cluster                                          | none       | `#326CE5` | `#1F4E85` | —         | 4.76         |
| edge                                             | —          | `#374151` | `#1F2937` | —         | 10.31        |

The classic C4 blue `#438DD5` with white text measures **3.49:1** — below 4.5:1 for normal text; the
palette darkens it to `#2D6DB5` (5.29:1). Light fills (component) get a dark stroke so the shape
edge still clears 3:1 against white.

### Flow categories

Relations with a `category` (e.g. "SQL", "ingress", "secrets", "backup") get their own colour; each
is ≥ 4.5:1 on white so the edge label can be drawn in the line colour:

| #   | Hex       | vs white | tldraw name  |
| --- | --------- | -------- | ------------ |
| 1   | `#B45309` | 5.02     | orange       |
| 2   | `#6D28D9` | 7.10     | violet       |
| 3   | `#0F766E` | 5.47     | green        |
| 4   | `#BE185D` | 6.04     | red          |
| 5   | `#1D4ED8` | 6.70     | blue         |
| 6   | `#15803D` | 5.02     | light-green  |
| 7   | `#9A3412` | 7.31     | light-red    |
| 8   | `#4338CA` | 7.90     | light-violet |

The protocol is always repeated in the label ("[PostgreSQL :5432]") and the legend lists each
category — colour is a reading aid, not the carrier (D6). More than ~6 categories stops being
distinguishable: merge categories or split the diagram.

### Colour-blind safety and tool limits

- Red/green is the classic failure; never pair them as the only distinction. Prefer blue/orange.
- Okabe–Ito is colour-blind-friendly but several of its colours fail 3:1 on white (the yellow,
  orange and sky blue) — use it for fills with dark text, not for lines on white.
- D2 theme 8 "Colorblind Clear" and theme 303 "C4" exist (D2 theme catalogue).
- **tldraw accepts only 13 named colours** (black, grey, light-violet, violet, blue, light-blue,
  yellow, orange, green, light-green, light-red, red, white); a hex value fails validation. Map
  semantics to names; never rely on a specific shade.
- **Excalidraw** accepts any CSS colour; its own palette is open-color based (stroke `#1e1e1e`,
  `#e03131`, `#2f9e44`, `#1971c2`, `#f08c00`).
- **Mermaid C4** styling is fixed; themes do not restyle C4.

### Dark mode

Design on light; test dark. Excalidraw dark mode is an inversion filter (`invert(93%)
hue-rotate(180deg)`); draw.io supports `light-dark(#light,#dark)` colours and `--theme dark` export;
Mermaid has dark themes; D2 has `--dark-theme`. Never encode meaning in "light vs dark" of the same
hue — inversion swaps them.

---

## 3. Typography and label grammar (D3, D4)

### Elements

```
Name                          ← bold, 12–16 px, the stakeholder's word, not an acronym
[Type: Technology]            ← "[Container: Go]", "[Database: PostgreSQL 17]", "[Network: 172.20.8.0/24]"
172.20.8.60                   ← address, monospace, network views only
Responsibility in ≤ 3 lines   ← "Validates and places orders" — a verb phrase
```

archdiagram writes exactly this (`label_lines()`); external elements read "[External Software
System]".

### Relationships

```
Verb phrase stating intent            "Publishes OrderPlaced", "Reads and writes orders"
[protocol :port, encryption]          "[Kafka/TLS]", "[PostgreSQL :5432]", "[cloudflared :7844, encrypted]"
```

- Numbered steps prefix the verb: "3. Authorises payment".
- Forbidden alone: "uses", "calls", "data", "connects" (audit SEM004).
- One arrow semantic per diagram, stated in the legend (D4).

### Fonts and sizes

Sans-serif for formal diagrams (Helvetica/Inter/Nunito); monospace for addresses, ports and
identifiers; hand-drawn fonts (Excalifont, tldraw `draw`) only for sketches. Minimum 11 px for edge
labels, 12 px for element text at 100 % zoom (AWS community conventions ask for ≥ 12 px,
https://aws.github.io/aws-networking-best-practices/community/conventions/).

---

## 4. Legends (D5)

A legend lists **every** visual variable used — shape, fill, border style, line style, arrowhead,
icon, colour category, numbering — and **nothing unused**.

| Tool                           | How                                                                                                |
| ------------------------------ | -------------------------------------------------------------------------------------------------- |
| archdiagram                    | Built from what the model actually uses (`legend_entries()`), with the real shapes as swatches     |
| C4-PlantUML                    | `SHOW_LEGEND()` as the **last line**; custom tags need `SHOW_LEGEND()`, not `LAYOUT_WITH_LEGEND()` |
| Structurizr                    | Key generated in exports                                                                           |
| D2                             | `legend` container (D2 ≥ 0.7 has diagram legends) or a `near: bottom-center` container             |
| Mermaid flowchart              | A `legend` subgraph with one sample node per class, linked with `~~~`                              |
| Mermaid C4 / architecture-beta | **No legend support** — put the key in the long description                                        |
| draw.io                        | A legend container with sample shapes and lines                                                    |

State the arrow semantic in the legend title when it matters: "Legend — arrows show DATA direction"
(DFD template) vs "arrows point from the initiator" (network views).

---

## 5. Icons vs boxes

- **Icon + text label, always.** An icon is a recognition aid; the label carries the meaning. Write
  the type in text too ("[Load Balancer]").
- **One icon set per diagram** (and per diagram set): all AWS 2025-style, or all Azure V24, never a
  mix of generations or styles.
- **Official icons, unmodified**: Azure's terms forbid cropping, flipping, rotating, distorting or
  reshaping icons and using Microsoft icons for your own product
  (https://learn.microsoft.com/en-us/azure/architecture/icons/); AWS community conventions say use
  current icons, only for what they represent, and do not recolour them
  (https://aws.github.io/aws-networking-best-practices/community/conventions/).
- Every icon used appears **in the legend** (C4 deployment rule).
- Icons do not replace boundaries: a VPC is a group with a CIDR label, not an icon floating near
  servers.
- Generic boxes beat wrong icons. If the exact service icon is not available in the target tool,
  use a typed box ("[Queue: Kafka]") rather than a look-alike icon.

---

## 6. Numbered steps

For flows inside structural diagrams (RAG, checkout, provisioning): number the edges `1., 2., 3a.,
3b.` in the label (archdiagram `step`), keep the numbers in reading order, and list the steps in the
long description. Parallel branches get letters. More than ~9 steps → a sequence diagram.

---

## 7. Density (D7)

| Signal                | Threshold             | Action                                            |
| --------------------- | --------------------- | ------------------------------------------------- |
| Elements              | > ~20                 | Split by scope (one service per diagram) or level |
| Crossings             | > ~3 after reordering | Re-rank, change direction, or split               |
| Edge labels > 6 words | —                     | Move detail to the long description / flow matrix |
| Nesting               | > 3 levels            | Separate deployment and network views             |
| Colour categories     | > 6                   | Merge categories or split                         |

No official C4 maximum exists; ~20 is a working limit (audit SEM005). Shrinking text to fit is never
the fix.

---

## 8. Accessibility (D10)

A diagram is a **complex image** (https://www.w3.org/WAI/tutorials/images/complex/). It needs:

1. **Short alt text** that identifies the image and says where the long description is:
   `![Shop container view — 7 elements, 6 relationships; described below](shop.svg)`.
2. **Long description** with the essential information as text, ideally visible to everyone: element
   list grouped by boundary, relationships with protocols, numbered steps. `archdiagram.py describe`
   produces it from the same model, so it cannot drift from the picture.
3. Markup: `<figure role="group">` + `<figcaption>`, or an adjacent "Text description" section;
   `aria-describedby` flattens headings and tables, so prefer visible text.
4. Mermaid: `accTitle` / `accDescr` become the SVG `<title>` / `<desc>` — every template sets them.
5. Contrast and colour rules of §2.
6. Never ship a diagram as the only place where a fact lives; the flow matrix (`flows`) is the
   tabular equivalent of a network diagram.

---

## 9. Sketch vs formal

| Use a **sketch** look (Excalidraw roughness 1, tldraw `draw` font, Mermaid `look: handDrawn`, D2 `--sketch`) when… | Use a **formal** look (Excalidraw roughness 0, sans fonts, classic look) when… |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| The design is tentative and you want critique                                                                      | The diagram is a record (ADR, arc42, audit)                                    |
| Workshops, event storming, whiteboarding                                                                           | Operational docs, runbooks, compliance                                         |
| You want readers to feel free to redraw                                                                            | Precision matters (ports, CIDRs, versions)                                     |

A sketch look on a decided architecture signals "not final" — misleading. A formal look on a
brainstorm discourages input. archdiagram emits Excalidraw with `roughness: 0` and tldraw with
`font: "sans"`, `dash: "solid"` (formal); switch both in the editor for workshops.
