# Diagram review checklist

Walk it in order: the first section finds most of what misleads readers. Each item names the
invariant it protects. A "no" is a finding; write the fix next to it.

## 1. The 30-second test (do this first, with someone who did not draw it)

- [ ] Show the diagram for 30 seconds, hide it, ask: "what does this answer?" — the answer matches
      the title/question (D1).
- [ ] They can name the level of abstraction (system / container / component / deployment / network
      layer) — and every box is at that level (D2).
- [ ] They can say what one arrow means without asking you (D4, D5).

## 2. Title, scope, provenance

- [ ] Title states diagram type and scope ("Shop — container view"), not just a system name (D1).
- [ ] Owner, date or version, and status are on the diagram (D9).
- [ ] Stale or superseded? Marked as such, or deleted (D9).

## 3. Elements

- [ ] Every element has a name in the reader's vocabulary (D3).
- [ ] Every element states its type — `[Container: Go]`, `[Database: PostgreSQL 17]` — in text, not
      only via shape or icon (D3, D6).
- [ ] Technical elements state their technology; responsibilities are one short phrase (D3).
- [ ] Every acronym is expanded once or in the legend (D5).
- [ ] No element without a relationship, unless its presence is the point (D4/D7).
- [ ] Message buses: each queue/topic is its own element (C4 guidance), not one "Kafka" box (D2).
- [ ] Icons: from the official set, unmodified, one family per provider, labelled, in the legend.

## 4. Relationships

- [ ] Every arrow is unidirectional and labelled with intent — a verb phrase, not "uses"/"calls" (D4).
- [ ] Arrows crossing a process or network boundary state protocol and port (D4).
- [ ] The page has one declared arrow meaning (initiator vs data direction), and it is in the legend (D4, D5).
- [ ] Tunnels, pull-based agents, webhooks, replication: arrow drawn from the side that opens the connection (network views).
- [ ] Async vs sync is visible in line style _and_ named in the legend (D5, D6).
- [ ] Numbered steps (dynamic views) are complete and in order.

## 5. Notation and visual design

- [ ] A legend/key explains every shape, colour, line style, border and icon used (D5).
- [ ] Colour never carries meaning alone: print in greyscale — still readable? (D6)
- [ ] Text contrast ≥ 4.5:1, lines and shape borders ≥ 3:1 against their background (D6).
- [ ] ≲ 20 elements; minimal crossings; one main flow direction; no edge passes under a box (D7).
- [ ] Labels never overlap lines or each other; nothing below ~11 px at the published size.
- [ ] Containers/boundaries are labelled with name and type (trust boundary, VPC + CIDR, AZ…).

## 6. Accessibility

- [ ] Short alt text names the diagram and where the long description is (D10).
- [ ] Long description exists (generated: `archdiagram.py describe`), lists elements and relationships,
      and is enough on its own when read aloud (D10).
- [ ] Mermaid: `accTitle` / `accDescr` set; SVG exports keep `<title>`/`<desc>` (D10).

## 7. Source, format, toolchain

- [ ] The editable source is committed next to the export (or the export embeds it:
      `.drawio.svg`, `.excalidraw.svg`) (D8).
- [ ] draw.io files are uncompressed (diffable); renderer versions and Mermaid look/theme pinned (D8).
- [ ] It renders in the real target tool without repair (D11) — open it, do not trust the text.
- [ ] `audit_diagrams.py` has no warnings left unexplained.
- [ ] The tool matches where it is read and who edits it (D12); the team's existing convention was
      followed or a change was proposed with its cost (Rule 0).
