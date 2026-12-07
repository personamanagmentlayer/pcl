# tldraw

_Read when the diagram goes onto a tldraw canvas (tldraw.com, tldraw offline, an app built on the tldraw SDK), when you generate or repair a `.tldr` file, or when someone asks whether tldraw's licence affects them._

tldraw is an infinite canvas with a strict, migrated record schema. Choose it when the team already thinks on a tldraw canvas, or when the diagram is the starting point of a live session or an SDK app (D12). For a static file that many tools must open, Excalidraw (plain JSON, MIT, tolerant `restore()`) is the safer target. Generating `.tldr` is fully supported here, and every file the generator writes is validated against the real schema.

## 1. Versions and licence (verified 2026-10-18)

| Item           | Value                                                                                                                                                                                                                    | Source                                 |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------- |
| `tldraw`       | **5.5.2** (2026-10-02); 5.0.0 was 2026-05-06; latest 4.x is 4.5.12                                                                                                                                                       | https://registry.npmjs.org/tldraw      |
| Packages       | `@tldraw/tlschema` (records, validators, migrations, `toRichText`), `@tldraw/editor`, `@tldraw/store`, `@tldraw/utils` (`getIndices`, `getIndexBetween`), `@tldraw/mermaid`, `@tldraw/driver`, `@tldraw/sync`, all 5.5.2 | npm                                    |
| tldraw offline | Desktop app (2026-07-16) with its own `.tldraw` format; opens legacy `.tldr`                                                                                                                                             | https://tldraw.dev/blog/tldraw-offline |
| Licence        | "tldraw license", source-available. Free in development; **production SDK use needs a key** (trial 100 days, commercial, or hobby with a mandatory watermark)                                                            | https://tldraw.dev/community/license   |

**What the licence does and does not touch:**

- **Writing `.tldr` JSON is data and involves no SDK licence.**
- It matters only when you **embed the SDK** in a deployed app: a viewer, or an export service on a public domain.
- Without a key in production, the editor renders for 5 s and then blanks (`LICENSE_TIMEOUT = 5000`).
- localhost counts as development.

## 2. `.tldr` structure

```json
{ "tldrawFileFormatVersion": 1, "schema": { "schemaVersion": 2, "sequences": { … } }, "records": [ … ] }
```

- **`schema.sequences`** says how many migrations of each record type the records already have.
- **On load**, missing migrations run up to the runtime's version. The table shows what we verified:

| The file declares                    | Result                                                                                  |
| ------------------------------------ | --------------------------------------------------------------------------------------- |
| Exactly the current versions         | Loads                                                                                   |
| Older versions with old-shaped props | Migrates and loads                                                                      |
| `{}`, or one sequence omitted        | **Fails**: a missing sequence counts as 0, so migrations re-run on current-shaped props |
| A newer version than the runtime     | **Fails**: "file format version too new"                                                |

- **Rule:** write the exact sequences that match the props you emit, and pin them to a known tldraw. Older pins open in newer apps, never the reverse. `archdiagram.py` embeds the serialized schema of **tldraw 5.5.2**, obtained with `createTLSchema().serialize()`:

```
com.tldraw.shape.geo 12 · shape.arrow 8 · binding.arrow 1 · shape.frame 1 · shape.text 4 · shape.note 13 · shape.image 5
document 2 · page 1 · shape 4 · store 5 · asset.image 6 … (28 sequences in total)
```

**Records:**

- **`document`**: id exactly `document:document`, plus `gridSize`, `name`, `meta`.
- **`page`**: `page:…`, plus `name`, `index`, `meta`.
- **Session records** (`instance`, `camera`, `pointer`, `instance_page_state`) are optional and created on load.
- **Always emit the document and page.** Shapes parented to a page that does not exist are silently orphaned (invisible).

**Shapes.** Every base field is required: `id: "shape:…"`, `typeName: "shape"`, `type`, `x`, `y`, `rotation`, `index` (a fractional key like `a1`; `"1"` is rejected), `parentId` (`page:…` or `shape:…`), `isLocked`, `opacity` (0..1), `meta`, `props`. **Props are validated strictly**: a missing or extra key is rejected.

Verified: `createTLStore` with tldraw 5.5.2 loaded it, giving 11 records with 0 problems. The excerpt shows one of the two geo shapes:

```json
{
  "id": "shape:api",
  "typeName": "shape",
  "type": "geo",
  "parentId": "page:main",
  "index": "a1",
  "x": 0,
  "y": 0,
  "rotation": 0,
  "isLocked": false,
  "opacity": 1,
  "meta": {},
  "props": {
    "geo": "rectangle",
    "w": 220,
    "h": 90,
    "growY": 0,
    "scale": 1,
    "flipX": false,
    "flipY": false,
    "color": "light-blue",
    "labelColor": "black",
    "fill": "semi",
    "dash": "solid",
    "size": "s",
    "font": "sans",
    "align": "middle",
    "verticalAlign": "middle",
    "url": "",
    "richText": {
      "type": "doc",
      "content": [
        {
          "type": "paragraph",
          "content": [{ "type": "text", "text": "Orders API" }]
        },
        {
          "type": "paragraph",
          "content": [{ "type": "text", "text": "[Container: Go]" }]
        }
      ]
    }
  }
}
```

```json
{
  "id": "shape:rel-1",
  "typeName": "shape",
  "type": "arrow",
  "parentId": "page:main",
  "index": "a3",
  "x": 226,
  "y": 45,
  "rotation": 0,
  "isLocked": false,
  "opacity": 1,
  "meta": {},
  "props": {
    "kind": "arc",
    "start": { "x": 0, "y": 0 },
    "end": { "x": 188, "y": 0 },
    "bend": 0,
    "arrowheadStart": "none",
    "arrowheadEnd": "triangle",
    "color": "black",
    "labelColor": "black",
    "fill": "none",
    "dash": "solid",
    "size": "s",
    "font": "sans",
    "scale": 1,
    "labelPosition": 0.5,
    "elbowMidPoint": 0.5,
    "richText": {
      "type": "doc",
      "content": [
        {
          "type": "paragraph",
          "content": [{ "type": "text", "text": "Reads and writes" }]
        }
      ]
    }
  }
}
```

```json
{
  "id": "binding:rel-1-start",
  "typeName": "binding",
  "type": "arrow",
  "fromId": "shape:rel-1",
  "toId": "shape:api",
  "meta": {},
  "props": {
    "terminal": "start",
    "normalizedAnchor": { "x": 0.5, "y": 0.5 },
    "isExact": false,
    "isPrecise": false,
    "snap": "none"
  }
}
```

## 3. Props worth knowing

| Shape   | Props (5.5.2)                                                                                                                                                                                                                                                                                                    |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `geo`   | `geo` (rectangle, ellipse, oval, diamond, rhombus, rhombus-2, hexagon, octagon, pentagon, triangle, trapezoid, cloud, star, heart, x-box, check-box, arrow-\*), `w`, `h`, `growY`, `scale`, `flipX`, `flipY`, `color`, `labelColor`, `fill`, `dash`, `size`, `font`, `align`, `verticalAlign`, `url`, `richText` |
| `text`  | `color`, `size`, `font`, `textAlign` (start/middle/end), `w`, `richText`, `scale`, `autoSize`. **No `h`, no `align`**                                                                                                                                                                                            |
| `note`  | sticky with fixed size: `color`, `labelColor`, `size`, `font`, `fontSizeAdjustment`, `align`, `verticalAlign`, `growY`, `url`, `richText`, `scale`, `textLastEditedBy`                                                                                                                                           |
| `frame` | `w`, `h`, `name`, `color`. Clips its children and shows `name` as a heading                                                                                                                                                                                                                                      |
| `group` | `{}`. **Needs ≥ 2 children**: the runtime deletes an empty group and dissolves a one-child group                                                                                                                                                                                                                 |
| `arrow` | `kind` (`arc` or `elbow`), `start`, `end` (seed points; the bindings recompute them), `bend`, `arrowheadStart/End` (arrow, triangle, square, dot, pipe, diamond, inverted, bar, none), `labelPosition`, `elbowMidPoint`, `richText`, style props                                                                 |
| `image` | `w`, `h`, `playing`, `url`, `assetId`, `crop`, `flipX`, `flipY`, `altText`, plus an asset record `{id:"asset:…", typeName:"asset", type:"image", props:{w,h,name,isAnimated,mimeType,src:"data:…"}}`                                                                                                             |

**Style enums:**

| Style                  | Values                                                                                                         |
| ---------------------- | -------------------------------------------------------------------------------------------------------------- |
| `color` / `labelColor` | black, grey, light-violet, violet, blue, light-blue, yellow, orange, green, light-green, light-red, red, white |
| `fill`                 | none, semi, solid, pattern, fill, lined-fill                                                                   |
| `dash`                 | draw, solid, dashed, dotted, none                                                                              |
| `size`                 | s, m, l, xl                                                                                                    |
| `font`                 | draw, sans, serif, mono                                                                                        |

## 4. Rules a generator must respect (each one verified)

1. **Labels are `richText`, a TipTap document, not `text`.** A plain string is rejected ("Expected object, got a string"). One paragraph per line, and an empty line is `{type:"paragraph"}`. `archdiagram.rich_text()` reproduces `toRichText()` exactly. The `text` → `richText` migration dates from tlschema 3.10.0.
2. **Colours are an enum.** A hex colour is rejected. Map the palette to the nearest names: the generator uses person → violet, system → blue, container → light-blue, database → green, queue → orange, external → grey (with `fill: pattern`), trust zone → red, network → blue frame, flow categories → orange/violet/green/red/blue…. Exact brand colours require your own SDK app with v5 themes, and such a file **will not validate on stock tldraw**. Because colours are approximate, the type stays in the label and the legend states the mapping (D6).
3. **`growY` is not computed when a file loads.** Snapshot load disables side effects. Size `w`/`h` for the label yourself: the generator measures lines.
4. **Dangling bindings are not rejected.** A binding to `shape:nope` loads silently. Check referential integrity yourself: `audit_diagrams.py` `TLD002`, and the generator only binds to emitted shapes.
5. **Indices must be valid fractional keys, unique among siblings.** Duplicates load but z-order becomes ambiguous (`TLD004`). Frames sort below their siblings and arrows above the boxes.
6. **Children use coordinates local to their parent frame or group.**
7. **Ids carry their type prefix** (`shape:`, `binding:`, `page:`, `asset:`), checked as `TLD005`. Readable suffixes (`shape:api`) are fine. The generator namespaces generated shapes (`shape:arch-title`, `shape:rel-3`, `binding:rel-3-start`) so they cannot collide with model ids.
8. **Unreferenced assets are pruned** on parse. Icons need an image shape pointing at the asset.

## 5. Layout, icons, Mermaid

- **No general auto-layout in the SDK.** There is only align, distribute and stack. Compute coordinates first: the generator's compound layered layout does this.
- `kind: "elbow"` arrows route orthogonally between bound shapes by themselves. The generator uses them, so obstacle detours are left to tldraw.
- **Icons.** Embed an SVG as an asset with a `data:` URL plus an image shape. Vendor-icon terms still apply. The generator emits one `asset` record per distinct icon (`type: image`, `mimeType: image/svg+xml`, `src` = data URL), an `image` shape (56 px, `altText` = "<icon label> icon: <name>", the arrow binding target) and a `text` shape below with the label lines; validated against tldraw 5.5.2 with `createTLStore`. `--no-icons` falls back to geo boxes.
- **`@tldraw/mermaid`**: `createMermaidDiagram(editor, text)` converts flowchart, sequence, state and mindmap into one group. Pie, gantt, class and ER throw. Paste support must be registered by the app. tldraw.com support is unverified.

## 6. Rendering and validation

- **Validate in Node without a DOM:**

  ```js
  createTLStore({
    schema: createTLSchema(),
    snapshot: {
      store: Object.fromEntries(file.records.map((r) => [r.id, r])),
      schema: file.schema,
    },
  });
  ```

  Call `process.exit` afterwards: the store keeps Node alive. This is the check the skill's verification uses.

- **SVG/PNG in a browser:** `editor.getSvgString(shapes, {padding, background, darkMode})` or `editor.toImage(…)`. Mount `<Tldraw snapshot={…}>` on localhost (no licence needed there) and drive it with Playwright.
- **No official CLI.** The community `@kitschpatrol/tldraw-cli` 6.1.0 exports `.tldr` to SVG/PNG through Puppeteer: `npx @kitschpatrol/tldraw-cli file.tldr --format svg`. Its bundled tldraw version is unverified, so validate first.

## 7. AI integration

- The Agent starter kit (`npm create tldraw@latest`) drives the editor with an LLM: create, update, align, distribute. tldraw recommends Anthropic models (https://tldraw.dev/starter-kits/agent).
- tldraw offline lets coding agents run scripts in the editor context.
- **With this skill:** generate the `.tldr` with `archdiagram.py` (deterministic, validated), then open it in tldraw offline or load it in your SDK app. Use agent tooling for later interactive edits.

## 8. Accessibility (D10)

- Image shapes have `altText`. Text in geo shapes is real text in exported SVG.
- Approximate enum colours make D6 doubly important: the type is in every label, and dashes differ by interaction.
- Publish `archdiagram.py describe` next to any export.

## 9. Generator and round-trip

- **`render --to tldraw`** emits:
  - document + page;
  - a title text;
  - **frames** for every container (relative coordinates, coloured by group kind);
  - geo rectangles with `richText` labels and `meta` (`kind`, `technology`, `description`, `modelId`);
  - elbow arrows with two binding records each, dashed or dotted per interaction and coloured per category;
  - a legend box (a geo rectangle listing shapes, colour names and line styles).
- **`import file.tldr`** reads geo shapes and frames, `richText` labels, `meta`, parents, and arrow bindings back into the model.
- **`audit_diagrams.py`** checks:

| Check    | Problem                 |
| -------- | ----------------------- |
| `TLD001` | Empty sequences         |
| `TLD002` | Dangling binding        |
| `TLD003` | Orphan parent           |
| `TLD004` | Duplicate sibling index |
| `TLD005` | Id prefix               |
| `TLD006` | Non-enum colour         |
