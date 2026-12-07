# Excalidraw

_Read when the diagram is a whiteboard sketch, a design-session artefact, a hand-drawn-looking slide, or when you generate, repair or convert a `.excalidraw` file._

Excalidraw is the whiteboard people enjoy using, and its file is plain JSON under an MIT licence. That makes it the best **file-generation** target among the sketch tools. Choose it when the reader should feel "this is a draft we can still change" and when people will rearrange the picture together (D12). Official vendor icons are possible (the generator embeds the catalogue's SVGs), but when the diagram is a long-lived reference that must look formal everywhere, draw.io or diagram-as-code age better.

## 1. Versions and licence (verified 2026-10-18)

| Item                                | Value                                                                                                                       | Source                                                                       |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `@excalidraw/excalidraw`            | **0.18.1** (2026-04-20, security backport); 0.18.0 was 2025-03-11. MIT. ESM only. React 17–19                               | https://registry.npmjs.org/@excalidraw/excalidraw                            |
| `@excalidraw/utils`                 | 0.1.5 (2026-09-10): `exportToSvg`, `exportToBlob`, `exportToCanvas`                                                         | npm                                                                          |
| `@excalidraw/mermaid-to-excalidraw` | 2.2.2 (2026-03-24)                                                                                                          | https://github.com/excalidraw/mermaid-to-excalidraw                          |
| excalidraw.com                      | deploys from `master`, which differs from npm 0.18.1 in the arrow-binding schema (§3)                                       | https://github.com/excalidraw/excalidraw                                     |
| VS Code                             | `pomdtr.excalidraw-editor`: opens `.excalidraw`, `.excalidraw.svg`, `.excalidraw.png`, `.excalidraw.json`                   | https://marketplace.visualstudio.com/items?itemName=pomdtr.excalidraw-editor |
| Obsidian                            | `obsidian-excalidraw-plugin` 2.29.0: `*.excalidraw.md` with the scene in a `## Drawing` JSON block (possibly LZ-compressed) | https://github.com/zsviczian/obsidian-excalidraw-plugin                      |

## 2. The file a generator writes

**Top level:**

```json
{
  "type": "excalidraw",
  "version": 2,
  "source": "…",
  "elements": [],
  "appState": { "viewBackgroundColor": "#ffffff", "gridSize": 20 },
  "files": {}
}
```

- **Every element** carries `id`, `type`, `x`, `y`, `width`, `height`, `angle`, `strokeColor`, `backgroundColor`, `fillStyle` (`solid` default), `strokeWidth`, `strokeStyle` (`solid`|`dashed`|`dotted`), `roughness` (0 architect, 1 artist, 2 cartoonist), `opacity`, `groupIds` (deepest first), `frameId`, `roundness` (`null` or `{type: 2|3}`), `seed`, `version`, `versionNonce`, `isDeleted`, `boundElements`, `updated`, `link`, `locked`, and `index` (a fractional index since 0.18.0; `null` is accepted and repaired).
- **Text** adds `text`, `originalText`, `fontSize`, `fontFamily`, `textAlign`, `verticalAlign`, `containerId`, `lineHeight` and `autoResize`.
- **Arrows** add `points` (relative to `x`,`y`, the first point `[0,0]`), `startBinding`, `endBinding`, `startArrowhead`, `endArrowhead` and `elbowed`.

**Font ids:**

| Id  | Font                     | lineHeight |
| --- | ------------------------ | ---------- |
| 1   | Virgil                   | 1.25       |
| 2   | Helvetica                | 1.15       |
| 3   | Cascadia                 | 1.2        |
| 5   | **Excalifont** (default) | 1.25       |
| 6   | Nunito                   | 1.25       |
| 7   | Lilita One               | 1.15       |
| 8   | Comic Shanns             | 1.25       |
| 9   | Liberation Sans          | 1.15       |

**Arrowheads:** `arrow`, `bar`, `circle`, `circle_outline`, `triangle`, `triangle_outline`, `diamond`, `diamond_outline`, plus crow's-foot cardinalities on `master`.

Verified with `restore()` + `exportToSvg` of 0.18.1: 6 of 6 elements restored, 0 dangling references.

```json
{
  "type": "excalidraw",
  "version": 2,
  "source": "archdiagram",
  "elements": [
    {
      "id": "api",
      "type": "rectangle",
      "x": 100,
      "y": 100,
      "width": 220,
      "height": 80,
      "angle": 0,
      "strokeColor": "#1F4E85",
      "backgroundColor": "#2D6DB5",
      "fillStyle": "solid",
      "strokeWidth": 2,
      "strokeStyle": "solid",
      "roughness": 0,
      "opacity": 100,
      "groupIds": [],
      "frameId": null,
      "index": null,
      "roundness": { "type": 3 },
      "seed": 1001,
      "version": 1,
      "versionNonce": 2001,
      "isDeleted": false,
      "boundElements": [
        { "type": "text", "id": "api-label" },
        { "type": "arrow", "id": "rel-1" }
      ],
      "updated": 1,
      "link": null,
      "locked": false
    },
    {
      "id": "api-label",
      "type": "text",
      "x": 110,
      "y": 115,
      "width": 200,
      "height": 50,
      "angle": 0,
      "strokeColor": "#FFFFFF",
      "backgroundColor": "transparent",
      "fillStyle": "solid",
      "strokeWidth": 2,
      "strokeStyle": "solid",
      "roughness": 0,
      "opacity": 100,
      "groupIds": [],
      "frameId": null,
      "index": null,
      "roundness": null,
      "seed": 1002,
      "version": 1,
      "versionNonce": 2002,
      "isDeleted": false,
      "boundElements": null,
      "updated": 1,
      "link": null,
      "locked": false,
      "text": "Orders API\n[Container: Go]",
      "originalText": "Orders API\n[Container: Go]",
      "fontSize": 16,
      "fontFamily": 2,
      "textAlign": "center",
      "verticalAlign": "middle",
      "containerId": "api",
      "autoResize": true,
      "lineHeight": 1.15
    },
    {
      "id": "rel-1",
      "type": "arrow",
      "x": 326,
      "y": 140,
      "width": 188,
      "height": 0,
      "angle": 0,
      "strokeColor": "#374151",
      "backgroundColor": "transparent",
      "fillStyle": "solid",
      "strokeWidth": 2,
      "strokeStyle": "solid",
      "roughness": 0,
      "opacity": 100,
      "groupIds": [],
      "frameId": null,
      "index": null,
      "roundness": { "type": 2 },
      "seed": 1005,
      "version": 1,
      "versionNonce": 2005,
      "isDeleted": false,
      "boundElements": [{ "type": "text", "id": "rel-1-label" }],
      "updated": 1,
      "link": null,
      "locked": false,
      "points": [
        [0, 0],
        [188, 0]
      ],
      "startBinding": { "elementId": "api", "focus": 0, "gap": 6 },
      "endBinding": { "elementId": "db", "focus": 0, "gap": 6 },
      "startArrowhead": null,
      "endArrowhead": "triangle",
      "elbowed": false
    }
  ],
  "appState": { "viewBackgroundColor": "#ffffff", "gridSize": 20 },
  "files": {}
}
```

The excerpt omits the `db` rectangle, its label and the arrow label, which follow the same pattern. A label on an arrow is a text with `containerId` set to the arrow id, listed in the arrow's `boundElements`.

## 3. Rules a generator must respect

1. **Write both sides of every binding.**
   - The arrow's `startBinding.elementId`/`endBinding.elementId` point at the shapes.
   - Each shape lists `{type:"arrow", id}` in its `boundElements`. `restore()` in 0.18.1 does **not** add the back-reference, and an arrow with a one-sided binding stops following its shape.
   - Labels work the same way: the text sets `containerId`, and the container lists `{type:"text", id}`.
2. **Emit `fontSize` and `fontFamily` on every text, and its `height`.** `restore()` fills many defaults but left these unset in our test.
3. **Give each element its own fixed `seed`.** The default seed (1) gives every shape the same jitter. A seed derived from the id keeps diffs small (D8). `archdiagram.py` derives seeds from the title with a CRC-seeded RNG.
4. **Binding schema: emit v1** `{elementId, focus, gap}`. npm 0.18.1 accepts it natively, and `master` (excalidraw.com) migrates it to v2 `{elementId, mode, fixedPoint}` on load when the bound element is in the scene. Emitting v2 to 0.18.1 is unverified.
5. **Avoid hand-written elbow arrows.** They need `fixedPoint` ratios and orthogonal points, and 0.18.1 nulls a binding without them. Use straight arrows, or polylines with `elbowed: false` and several points: that is what the generator writes for obstacle detours.
6. **Ids are unique and namespaced.** The generator uses `-label`, `-cap` and `rel-N-…` suffixes, which model ids cannot produce.
7. **Excalidraw has no cylinder, person or queue shape.** The generator adds a grouped ellipse "cap" for databases and queues, so the shape still reads as a store, and the label states the type (D3). The importer ignores those decorations.
8. Containers (boundaries) are **dashed transparent rectangles** placed before their children, so they sit below them. **Frames** (`type: "frame"`, `name`, children carry `frameId`) clip their children and export one slide each: use them for slide decks, not for nested boundaries.

The minimum `restore()` will repair: `id`, `type`, `x`, `y`, `width`, `height`, plus `text`/`fontSize`/`fontFamily` for text and `points` for arrows. Emit the full field set anyway: it is what the app writes, and it removes guesswork.

## 4. Style for architecture

- **Roughness 0** (architect) and **fontFamily 2** (Helvetica) or 6 (Nunito) for formal output. Roughness 1 with Excalifont (5) for a whiteboard feel. Avoid roughness 2.
- **Palette.** Excalidraw accepts any hex. The app's own palette pairs stroke shade 4 with background shade 1:
  - blue `#1971c2`/`#a5d8ff`;
  - green `#2f9e44`/`#b2f2bb`;
  - yellow `#f08c00`/`#ffec99`;
  - red `#e03131`/`#ffc9c9`;
  - violet `#6741d9`/`#d0bfff`;
  - gray `#343a40`/`#e9ecef`.

  Check text contrast (D6). The generator uses the skill's palette (white text on `#2D6DB5` = 5.29:1).

- **Sizes:** grid 20; nodes about 200×80; strokeWidth 2; font 16–20 for nodes, 13–16 for edge labels, 20+ for the title.
- **Dark mode** is a display filter (`invert(93%) hue-rotate(180deg)`). Design for light.

## 5. Icons

- Excalidraw has no shape libraries in the file. Icons are **image elements** (`type: "image"`, `fileId`, `status: "saved"`, `scale: [1,1]`) plus `files[fileId] = {id, mimeType: "image/svg+xml", dataURL: "data:image/svg+xml;base64,…", created}`.
- Only files referenced by live elements are kept.
- **Community `.excalidrawlib` libraries** exist for AWS, Azure, GCP, Kubernetes, C4, system design and network topology (https://libraries.excalidraw.com). Most date from 2021–2023: `restore()` migrates them. A library is `{type:"excalidrawlib", version:2, libraryItems:[{id, status, elements, created, name}]}`.
- **What the generator does** (`archdiagram.py render --to excalidraw`): an element with a catalogue `icon` becomes an `image` element (the icon, 56 px, the arrow binding target) plus a grouped free text below it (name, `[Type: technology]`, address, description); the SVG comes from `scripts/icons.py` (cache, then network) and is stored once per icon in `files`. `--no-icons` or an unreachable SVG falls back to the labelled box. Legend rows for icons are 24 px images.
- Respect vendor icon terms: do not recolour or distort.

## 6. Rendering and conversion

- **Headless export works in Node.** It needs jsdom, the `canvas` package for text metrics, and stubs for `document.fonts`/`FontFace`, and the code must be **bundled with esbuild** (`--platform=node --format=esm --external:jsdom --external:canvas`). A plain ESM import fails on extension-less roughjs imports.
- Then call `restore(data)`, then `exportToSvg({elements, appState, files, skipInliningFonts: true})` or `exportToBlob({…, mimeType: "image/png"})`. The `@excalidraw/utils` signature differs: `exportToSvg({ data: {elements, appState, files}, config: {…} })`.
- **Editable images.** Set `appState.exportEmbedScene: true`:
  - SVG gets a `<metadata>` payload (`payload-type:application/vnd.excalidraw+json`);
  - PNG gets a `tEXt` chunk.

  Name them `.excalidraw.svg` / `.excalidraw.png`. `loadFromBlob` reads them back.

- **Mermaid → Excalidraw.** `parseMermaidToExcalidraw(def)` then `convertToExcalidrawElements(skeletons, {regenerateIds: false})`:
  - flowchart, sequence, class, ER and state become native shapes;
  - every other type becomes **one non-editable image**;
  - `regenerateIds` defaults to `true` and replaces your ids.
- **Skeleton API** (`convertToExcalidrawElements`, beta): containers with `label`, arrows with `start/end: {id}` bindings. Useful inside an app, but the plain JSON above needs no DOM.
- **Kroki** renders Excalidraw to SVG (`references/plantuml-c4.md` §6).

## 7. AI integration

- **excalidraw-mcp** (`github.com/excalidraw/excalidraw-mcp`, MIT; remote `https://mcp.excalidraw.com`):
  - `read_me` (format reference);
  - `create_view` (streams elements into an inline canvas);
  - `export_to_excalidraw` (shareable URL);
  - checkpoints.

  It sits under the excalidraw org, but its install links point to a personal repo: treat it as semi-official.

- **In-app "Text to diagram"** is a chat that, per our unverified reading, produces Mermaid, which is then converted. It is rate-limited.
- **With this skill:** produce the scene with `archdiagram.py render --to excalidraw` (deterministic layout, bindings on both sides, legend, title). Use the MCP only to show it inline.

## 8. Accessibility (D10)

- An Excalidraw SVG has no title or description. Publish `archdiagram.py describe` next to it.
- The hand-drawn look lowers legibility for some readers. Formal diagrams use roughness 0 and Helvetica.

## 9. Generator and round-trip

- **`render --to excalidraw`** emits:
  - title text;
  - dashed boundary rectangles with a free text title in the top-left (a contained label would be centred);
  - leaf rectangles (ellipses for DFD processes) with bound labels and cylinder caps;
  - arrows bound on both sides, as straight lines or orthogonal polylines around obstacles, offset when parallel, coloured per flow category, labels bound to the arrows;
  - a legend box with swatches and line samples.
- **`import file.excalidraw`** rebuilds the model:
  - containment from dashed rectangles and frames;
  - names and kinds from bound labels;
  - relations from arrow bindings, with dashed = async and dotted = data.

  It ignores caps and the legend.

- **`audit_diagrams.py`** checks:

| Check    | Problem             |
| -------- | ------------------- |
| `EXC001` | Dangling references |
| `EXC002` | One-sided bindings  |
| `EXC003` | Duplicate ids       |
| `EXC004` | Unsized text        |
