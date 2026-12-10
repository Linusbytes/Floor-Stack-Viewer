# Floor Stack Viewer

Cycle through aligned floor plans as see-through layers to trace risers and services between floors.
The tool speeds up an engineer's judgement; it does not make the judgement.

Set up here for **P26079 Block 5**: 16 ACMV layout sheets and 9 architectural sheets, levels B1 to L8.

## Start

Double-click **`start.bat`**. It opens the viewer in your browser (http://127.0.0.1:4173/).
Leave the black window open while you work; close it to stop.

First run on a new machine installs dependencies, renders tiles and builds the viewer. That needs
[Node.js](https://nodejs.org) 22 or newer.

## Interface

The window is laid out like a desktop PDF editor, so nothing needs learning twice:

- **Title bar**: Add drawings, save `markups.json`, Snapshot, Undo, Redo.
- **Ribbon**: *File* (drawings, comments import / export, snapshot, register, settings), *Home*
  (the everyday tools), *Stack* (ghost levels, depth window, compare aids, register, bookmarks),
  *View* (go to, zoom, line weights, locator, panes, dark theme), *Comment* (all markup and
  measuring tools, import / export, flatten) and *Review* (step through comments, issue register).
  *Format* and *Arrange* appear while a markup tool is armed or a markup is selected. Ctrl+F1 or a
  double-click on a tab collapses the ribbon; a collapsed ribbon opens over the plan and closes
  again, so the plan never moves. Every button's tooltip names its key.
- **Sheet tabs** above the plan choose which sheet sets are drawn (ACMV `_01` (AC), ACMV `_02`
  (MV), Architectural); several can be on together; "+" adds drawings.
- **Level rail** on the left, **plan** in the middle with the floor badge and the locator.
- **Right pane**: Layers (levels, services, risers, bookmarks), Comments, Issues, Find and
  Properties, chosen by the tabs at its top. Drag its left edge to resize (each view keeps its
  own width, double-click for the default), "×" closes it.
- **Status bar**: sheet size (mm), cursor X / Y on the sheet (mm from its top left), level picker, sheet scale, zoom. Hints show only while a tool needs them.

A light theme is the default; *View › Dark Theme* switches. Icons are from
[Lucide](https://lucide.dev) (ISC licence) plus the app's own drawings.

## Controls

| Input | Action |
| --- | --- |
| Mouse wheel | Change level, snapping to each floor. Wheel up = down the building (reversible in *File › Settings*) |
| Ctrl + wheel, pinch | Zoom at the cursor |
| Drag | Pan. Pan and zoom are shared by all levels and never change when you switch level |
| PgUp / PgDn, `]` / `[` | Level up / down |
| `1`–`9` | Jump to a level (1 = B1 … 9 = L8) |
| Ctrl + click rail (or cell dot) | Pick exact non-adjacent floors to view together (e.g. L1 + L6 only); drag a range handle or pick a preset to return to range mode |
| `G` | Ghost levels on / off |
| `U` / `Shift+U`, `J` / `Shift+J` | Depth window: one floor more / fewer above (`U`) or below (`J`) |
| `W`, `0` | Cycle depth presets (±1, above only, below only, all, focus); `0` = this floor only |
| `N` | Back to the previous level (flip between two floors in place) |
| `M` | Locator: hide / show (click = go there, drag = pan, wheel = zoom) |
| `H` | Floor badge legend on / off |
| `O` | Cycle ghost opacity 15 / 35 / 60 / 100 % |
| `F`, `+`, `-` | Fit to window, zoom in, zoom out |
| `E` | Edit risers |
| `A` | Alignment mode |
| Ctrl+Z / Ctrl+Y | Undo / redo register edits |
| `D` | Compare two levels: focus level red, the other blue, linework that is the same on both reads black. The legend picks the level below, above, or any fixed level |
| `L` | Spyglass lens: a circle at the cursor shows another level alone, as drawn. Shift+L flips below/above, Alt+wheel resizes |
| `S` | Swipe: drag the divider; focus level on the left, the other level on the right. Shift+S flips below/above |
| `X` | Crosshair at the cursor to compare a point between floors. Shift+click (or Shift+X) pins it to that building point; the status bar shows the pinned X/Y and the cursor's offset from it |
| `V` | 3D exploded view. Drag rotates/tilts, Shift+drag pans, Ctrl+wheel zooms, wheel changes level, `F` refits. Click a level to open it flat; `V` or Esc returns to the flat view with its pan/zoom unchanged |
| `B` | Bookmark the current view (level, pan/zoom, sheet sets, optionally ghost depth/opacity). Click a bookmark in the *Bookmarks* panel to return to it |
| `C` | Comment: the next click pins a note to that point on the focus level. Hover a pin to read it, click it to edit; the *Comments* panel lists, resolves and deletes them |
| `P` | Export the current view as a one-page A3 PDF (the *PNG* button exports an image) |
| Esc | Leave 3D, deselect, lens/swipe off, unpin/hide the crosshair, then leave the current mode |
| Shift+C, Shift+I, Shift+P, Ctrl+F | Comment list, issue register, properties of the selected markup, find |
| Ctrl+F1 | Collapse / expand the ribbon |
| `?` | Help |

Every floor—both the focus level (at 100% opacity) and visible ghost levels—retains its **original
CAD drawing colours** untouched (cyan supply ducts, yellow exhaust ducts, magenta dampers, tenancy
boundaries, etc.), fading smoothly in opacity the further a ghost floor sits from the focus. The
badge at the top left names the floor and lists the visible ghost floors above and below; it flashes
when the level changes.

On the level rail, ghost floors above and below the focus fill in warm/cool indicator colours in
proportion to how strongly each ghost is drawn. You can choose visible ghost floors in two ways:
- **Contiguous range:** drag the two handles beside the floor cells to set how many floors **above**
  and **below** the focus are shown (or click the track, pick a preset underneath, or use *Above* /
  *Below* on the *Stack* tab's *Depth Window* group).
- **Non-adjacent floor picking:** **Ctrl+click** (or Shift+click, or click the small dot in the
  top-right corner of) any floor cell on the rail to show **only** those exact picked floors alongside
  the focus floor (for example, **L1 and L6** with L2–L5 hidden). Dragging a range handle or clicking
  a preset switches right back to range mode.

The **Locator** (`M`) shows an overview of the whole sheet with the current view marked:
- Click to centre the view there, drag the rectangle to pan, scroll on it to zoom, double-click to fit.
- Drag its header to any corner or edge (it snaps); drag its inner corner to resize. `M` or "–"
  collapses it to an icon; `M` or a click on the icon brings it back.
- "⋯" opens its options: size S/M/L, opacity, auto-fade, ghost floors (the levels in the current depth
  window or picked set), and the colour and weight of the view rectangle. Everything is remembered
  between sessions.

The plan is never rotated between floors. The reasoning behind these choices is in
`docs/design-note-spatial-comprehension.md`.

The sheet tabs above the plan choose which sheet sets are drawn: ACMV `_01` (AC), ACMV `_02` (MV),
Architectural.

## Sharpness and speed

- **Compositing is done on the GPU (WebGL).** Each tile of the pyramid is a texture; a frame draws the
  visible tiles of every visible level through one small shader that applies tint, halftone and
  opacity. Changing opacity, depth, tint or level, panning and zooming never re-render a sheet: they
  only change what the shader is told. Measured on an Intel UHD 620 laptop with all 9 levels visible
  at A1: opacity and depth sliders, level stepping and panning run at 60 fps with no frame over 50 ms
  (the previous 2D-canvas path stalled for up to 630 ms while panning). With all three sheet sets on
  as well (25 sheets drawn at once) it stays free of stalls but drops to 20–30 fps when zoomed in,
  which is the limit of that integrated GPU.
- **Zoomed in past the tiles' own resolution (200 dpi), the view is re-rendered from the PDF.** About a
  quarter of a second after the view stops moving, the visible part of each visible sheet is drawn
  again from the vector PDF at exactly the screen resolution (the level in focus first), and replaces
  the enlarged tiles. Until then the tiles stay on screen, so nothing blanks or waits. The patch
  covers a margin around the window, so small pans stay sharp without re-rendering, and the levels
  one wheel step away are prepared in the background. Zoom goes to 1600 %. The first time a sheet
  is sharpened its PDF has to be parsed (about 4 s for a dense ACMV sheet here); after that it takes
  0.3–0.8 s per view.
  The architectural sheets are scans, so they can only ever be as sharp as the scan.
- **HiDPI screens** are drawn at the screen's real pixel density (so the sharp pass starts earlier there).
- **Memory is capped.** Tile textures are evicted least-recently-used once there are clearly more than
  the current view needs (off-screen and off-level tiles go first); sharp patches are held to about
  220 MB; at most six parsed PDFs are kept.
- The PDFs are copied into `public/project/pdf/` by `build-tiles.bat` for this. Without WebGL the
  viewer falls back to the earlier 2D-canvas renderer (no sharp pass, lens or swipe).

## Risers

Register entries are drawn on their level as an outline shape coloured by service, with arrows for
direction (up, down, in from the left, out to the right). There is no text on the drawing: hover or
click a marker and its register row appears in the side panel.

- A dot in the centre means the entry has a stack ID.
- Click a marker to highlight its whole stack: members on other levels are ringed in their level's
  tint, and the side panel shows the stack as a pin through all levels.
- A **break** (a level inside the stack's range with no included entry) is red everywhere: a red dot
  on every marker of that stack, a red ✕ on the rail, a red dashed ring on the plan where the riser
  should be, and a chip in the *Register* panel that jumps to it.

### Editing (`E`)

- Click the plan: add a riser on the focus level.
- Click a faded marker from the level above or below: continue that riser on this level (same
  position, service and stack ID). This is the quick way to trace a stack upwards.
- Drag a marker to move it. Click it to edit ID, level, service, direction, stack ID, include, X/Y and
  any extra columns. `I` toggles include, `Del` deletes.
- A locked level (*Levels* panel) cannot be edited.

Edits are kept in this browser straight away. To save them for everyone, **Export CSV** and replace
`public/project/register.csv`. *Revert* throws local edits away and reloads that file.

## Alignment

Alignment is computed from the drawings, not by eye: `align.bat` (`npm run align`) writes
`public/project/alignment.json`, and `build-tiles.bat` runs it after rendering. Nothing is stretched or
rotated. A sheet's scale comes from its drawing scale (`"scale": 150` / `200` per sheet set in
`project.config.json`), so a 1:200 sheet is simply enlarged by 200/150 to sit on the 1:150 sheets; the
only thing solved for is where the building sits on each sheet.

- **Vector sheets (ACMV).** Every line of the grey architectural base plan (`align.baseColors`,
  default `#dcdcdc`) that appears on both a sheet and the reference sheet votes for the offset between
  them. The offset that hundreds of lines agree on is taken and refined to about 0.01 pt. The report
  lists, per sheet, the number of agreeing lines, the best competing offset and the spread of the
  agreeing lines in px (0.1–0.2 px here, which is the rounding of the PDF coordinates themselves).
- **Image sheets (Architectural).** These PDFs are scanned images with the tenancy outline drawn on
  top. The outline is matched to the same outline on the ACMV sheet of that level, then the image
  itself is slid over the ACMV base plan to the position where most base-plan lines land on ink. One
  common scale trim is applied to the whole set (×1.00034 here, about 1.5 px across the building:
  the scan is that much off true scale); position is per sheet.
- A sheet with no reliable match is reported as **NOT ALIGNED** and left for the manual tools below.

`node tools/check-align.mjs <sheetA> <sheetB> <outDir>` writes 100 % overlay crops of two sheets (red
and cyan; coinciding linework turns dark) for a visual check.

On this project the building sits in a different place on almost every sheet (L3 is 123 px above L4,
L7 139 px, the whole MV set 54 px), which is why unaligned sheets did not stack.

### Manual alignment (`A`)

Only needed for a sheet the tool could not align, or to override it.

1. Go to the reference sheet (default `ACMV04_01`; any sheet can be made the reference). Click 2–3
   grid intersections that exist on every level, far apart. Zoom in before clicking.
2. Go to each other level and click the same intersections in the same order. The reference sheet is
   shown tinted underneath; the sheet snaps into place after each click.
3. Read the residual. With 3 points it shows how well the clicks agree; aim for under 2 px.
4. Fine-tune if needed: arrow keys 1 px (Shift 10 px), `,` `.` rotate 0.01°, buttons for scale.
5. *Copy to level* gives the other sheets of the same level (MV, Architectural) the same transform.
   Turn those sets on and check them.
6. **Save alignment.json** and replace `public/project/alignment.json`.

The table at the bottom of the panel lists every sheet with its point count and worst error.

## Project folder

```
public/project/
  project.json      written by the tile builder: levels, sheet sets, sheets
  alignment.json    one similarity transform per sheet (written by align.bat)
  notes.json        bookmarks and comments (optional)
  pdf/              copies of the sheets' PDFs, for the sharp re-render at high zoom
  register.csv      the riser register
  tiles/<sheet>/    Deep Zoom (DZI) tile pyramid, 512 px lossless WebP
```

**Coordinates.** The shared building coordinate system is in pixels at the project dpi (200 dpi, so
1 px = 0.127 mm on the A1 sheet = 19 mm on site at 1:150). Register X/Y are in these units, origin at
the top-left of the reference sheet, Y down.

**register.csv / .xlsx.** Columns `ID, Level, X, Y, Service, Direction, Stack ID, Include`. Header
names are matched loosely (`Floor`, `System`, `Stack`, … also work). Level accepts `L3`, `3`, `03`,
`B1`. Direction is `up`, `down`, `up/down`, `in`, `out`. Include is `Y`/`N` (blank = Y). Any other
columns are kept and exported untouched, in the same order.

**alignment.json.** Per sheet: `building = scale · R(rotation°) · sheetPx + (tx, ty)`, plus the control
points that were clicked.

### Changing the sheets

Edit `project.config.json` (PDF path, page number, level and sheet set for each sheet; a binder works
by giving its path and page numbers), then run `build-tiles.bat`. Only changed sheets are re-rendered.
`npm run inspect -- <folder>` lists the pages, sizes and titles of PDFs.

`build-tiles.bat` re-runs the automatic alignment afterwards, so a replaced PDF is re-aligned.

## Hosting on GitHub Pages or any static server

No backend is needed—every feature (WebGL compositing, high-zoom vector PDF sharpening, register
import/export, alignment, bookmarks/comments, PNG and A3 PDF export) runs in the browser with
relative URLs (`./`), so it works at root (`https://example.com/`) or under a GitHub Pages repository
subpath (`https://<user>.github.io/<repo>/`).

### GitHub Pages (automatic on push)

1. Push the `floor-stack-viewer` folder as a GitHub repository (`main` or `master` branch).
   `public/project/` (tiles, PDFs, `alignment.json`, `register.csv`) is tracked so deployments finish
   in ~20 s without re-rendering PDFs in CI.
2. In GitHub, open **Settings → Pages → Build and deployment** and set **Source** to **GitHub Actions**.
3. `.github/workflows/deploy-pages.yml` runs `npm test` and `npm run build:pages` (`dist/` +
   `dist/project/` + `dist/.nojekyll`, verified for case-sensitive Linux paths) and publishes the
   live viewer.
4. Edits made in the browser (risers, comments, bookmarks, alignment, view settings) are stored in
   each viewer's own browser `localStorage`; to publish edits for everyone, export the file
   (**Export CSV**, **Export notes.json**, **Save alignment.json**), replace it in `public/project/`,
   and push.

### Any other static server

Run `npm run build:pages` and upload the resulting `dist/` directory. `?project=<url>` opens a
project folder hosted at another URL.

## Development

```
npm run dev        Vite dev server
npm run build      type-check and build into dist/
npm test           unit tests (CSV/XLSX round trip, alignment fit, tile geometry)
npm run tiles      render tiles
node tools/core-check.mjs http://127.0.0.1:5173/   headless check of the core features (needs the dev server and Chrome)
```

The interface shell is in `src/shell/` (ribbon, tabs, panes, status bar, `shell.css` with the design
tokens). `docs/core-inventory.md` lists the features the shell must never disturb, how to check each
by hand, and the rules the shell follows to protect them.

Plain TypeScript, no framework. `src/glsheets.ts` composites the sheets in WebGL and `src/sharp.ts`
re-renders from the PDF at high zoom; `src/renderer.ts` drives them and draws the overlays (risers,
pins, crosshair, lens outline) on a 2D canvas; `lens.ts`, `diff.ts`, `crosshair.ts`, `view3d.ts` and `aids.ts` are the comparison aids; `palette.ts`
holds the floor-tint and colour-vision maths; `depth.ts` and `rail.ts` handle the asymmetric depth
window and level rail; `orient.ts` and `minimap.ts` (`orientmath.ts`) run the floor badge, scale bar
and adjustable locator; `notes.ts` (`notesUi.ts`) handles bookmarks and comments; `pdf.ts` (`exportPdf.ts`)
is the PDF writer; `src/state.ts` holds the model; `src/actions.ts` is everything the UI can do;
`src/register.ts`, `csv.ts`, `xlsx.ts` handle the register; `src/affine.ts` the alignment maths.

## Bookmarks, comments, export

Pins are small speech bubbles (grey with a tick when resolved); pins of other levels show faintly
while that level is a visible ghost. There is no text on the drawing. Edits are kept in this browser
straight away. To share them, **Export notes.json** and put it in `public/project/notes.json`;
*Import…* loads a file (it replaces what is shown), *Revert* reloads the project file. The file is
optional.

The PDF export is what is on screen (ghosts, risers, pins) on landscape A3 at up to 3× screen
resolution, with a footer line: project, focus level, ghost levels, sheet sets, zoom, date.
