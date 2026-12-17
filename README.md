# Linus - Floor Stack Viewer (Ver 2.0)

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
  again, so the plan never moves; its Pin button keeps it open. Every button's tooltip names its key.
- **Sheet tabs** above the plan choose which sheet sets are drawn (ACMV `_01` (AC), ACMV `_02`
  (MV), Architectural); several can be on together; "+" adds drawings.
- **Level rail** on the left, **plan** in the middle with the floor badge and the locator.
- **Layers** (top of the Layers pane): one sheet set is one layer, ideally one system. The list is
  the stack of layers of the floor in focus, top first. Drag a row or use the arrows to say which
  layer lies on top, tick to show it, slide for its opacity (double-click: 100 %). The order is
  common to all floors unless *Own order for this floor* is ticked. A layer covers the layers
  under it where it has linework; the bottom layer is drawn as before.
- **Right pane**: Layers (levels, services, risers, bookmarks), Comments, Issues, Find and
  Properties, chosen by the tabs at its top. Drag its left edge to resize (each view keeps its
  own width, double-click for the default), "×" closes it.
- **Status bar**: sheet size (mm), or the size and position of the selected markups; cursor X / Y on the sheet (mm from its top left), level picker, sheet scale, zoom. Hints show only while a tool needs them.
- **Format tab**: shape styles (a row of presets, more under its arrow), Fill and Stroke colour
  (40 standard colours, recent, custom, and *More Colors…* with HSV, RGB, Gray, HSL and Lab
  sliders, hex and a screen picker; the markup shows the colour while you choose, and the window
  turns see-through when the pointer leaves it), Width (0 to 12 pt), Border (solid, six dash
  patterns, two cloud sizes; all written to the PDF), opacity, blend, *Style Tools* (copy style,
  apply copied style / appearance / text style, make and apply default properties), Presets and
  Format Painter.
- **Measuring read-out**: while Distance, Perimeter or Area is armed, a see-through panel at the
  bottom right shows distance, perimeter, area, angle, ΔX, ΔY and the scale. Clicks pass through it.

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
| ◐ in the Layers list | Compare layers with the lens / swipe: with two or more layers shown, mark the layers to leave out. Outside the circle / left of the divider shows every layer; inside / right shows the plan without the marked ones. Shift+L / Shift+S swaps the two groups; Clear goes back to comparing levels |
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
  220 MB; 8 to 16 parsed PDFs are kept, depending on how many sheets are in view.
- **Many markups.** Markups that are not being edited are drawn once into a picture that each frame
  lays over the plan, so panning and zooming cost the same with 50 shades or 5000. They are saved
  to the browser one at a time (IndexedDB), and the comment list builds only the rows in view.
  `tools/bench-markups.mjs` measures this (see its first lines).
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

### Drawings added in the browser, scans included

*Add drawings* (title bar, "+" on the sheet tabs, or drop files on the plan) takes PDFs and
pictures at any time, onto a stack that is already open. The dialog asks how each batch is placed
(the choice is remembered):

- **Place automatically**: against the best match, the sheet of the drawing's own level, or a
  sheet you name.
- **Place like another sheet**: takes that sheet's alignment as it is.
- **Place by two points**: opens alignment mode on the new sheet.
- **Leave as it is**.

**Discarding added drawings.** One at a time with the ✕ of its row under *Drawings* in the side pane;
several by ticking their rows and *Discard ticked*; all with *Discard all* there or under *File*.
From the stack tabs: right-click a tab to discard the drawings of that stack, of the stacks picked
with Ctrl+click, or all of them. Each asks once. Only drawings added in the browser can be discarded
(the sheets that come with the viewer can be hidden); with none left the viewer returns to its start
screen. The files on the computer are never touched.

**Comments inside an added PDF.** Shapes, text and measurements saved in the PDF by PDF-XChange
Editor, Acrobat or this viewer are not left in the picture of the drawing: the drawing is drawn from
a copy of the file without them, and they become markups on that sheet, which can be selected,
changed, deleted and exported again. The dialog says how many were found; untick the line to leave
them in the picture instead. AutoCAD SHX text, links, form fields and text highlights stay in the
drawing. Markups on an added drawing move with it when it is aligned. (Exporting never flattens
unless *Flatten* is chosen.)

The Add, Import and Export windows can be resized at their bottom right corner (the width is
remembered) and show each file name in full, wrapped if needed; hovering shows it too.

Automatic placing tries the linework first (vector PDFs), in a background worker
(`src/align/pipeline.ts`):

1. The exact line match (`src/align/match.ts`) at the stated drawing scale, quarter turns and round
   scale ratios. It is checked on the line ends; when they show it is a little off (a scale not quite
   round, a turn of a fraction of a degree), the refined placement is used instead.
2. When that finds nothing it trusts: the **similarity search** (`src/align/similar.ts`), for sheets
   plotted at any scale (fit to page, 0.3x to 6x and beyond), turned by any angle and moved anywhere.
   Candidates come from the text labels the two sheets share (pairs of labels, so a few moved or
   mistyped ones do not matter) and, for sheets with few or no labels, from the linework alone (the
   turn from the line directions, the scale from the line lengths, the offset from where the lines
   lie). Each is refined on the ends of the lines of the same colour that fall on each other.
   A placement is trusted only when many line ends agree to a fraction of a pixel, far more than at
   the same placement nudged by a few pixels or at any other placement tried. The status then reads
   *auto, scale and turn fitted, N line ends agree*; when the fit is plausible but not clear enough
   it is placed and marked *auto, by linework: look it over*.

`node tools/bench-align.mjs` measures this against ground truth on the sheets of a project
(as given, randomly scaled, turned and moved copies with and without their labels, and the
fit-to-page originals of re-plotted layouts).

A scan, a photo or a PDF whose linework does not match is placed **by picture** (`src/align/raster.ts`): the ink is separated from the
paper (shading, grey paper and white-on-black are handled), the skew is measured to about 0.01°,
scale and quarter turns are searched, and the result is refined from many small areas of the plan
that must agree with each other. The alignment window then says one of:

- *auto, by picture, N areas agree, ± x px*: placed.
- *auto, by picture: look it over*: a placement was found but a second one fits almost as well
  (typically the paper frame and title block rather than the building). The alignment window opens
  on that sheet.
- not aligned: nothing reliable was found; use two points.

It fits position, rotation and one scale. A photo taken at an angle (perspective) is not
corrected. It takes about 2 to 12 s per sheet. *Snap* in the alignment window refines a scan the
same way from where it lies; on a vector sheet it refines scale, turn and offset on the line ends from
where the sheet lies, at any angle.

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

**A layout plotted "fit to page"** (a small page at no drawing scale, such as the *after removal*
layouts of the third stack) is given `"from"` (the PDF as issued) and `"fitTo"` (the project sheet of
the same level) in `project.config.json`. `node tools/place-layouts.mjs` then fits it to that sheet
from the labels and line ends the two share, and writes a 1:150 copy to the sheet's `"pdf"` path:
same vectors, pen widths as plotted, building in the same place as on the `fitTo` sheet. Run it
before `build-tiles.bat` whenever one of those PDFs is replaced. The aligner gives such a sheet the
transform of its `fitTo` sheet and reports its own vote as a check.

### Before and after: one stack against another

For two drawings of the same floor (for example a floor as built and the same floor after the
removals), three things work on stacks instead of floors (`src/stacks.ts`):

- **Stack | Stack** (Stack tab, or *Compare two stacks* under Layers): the two stacks picked are
  set against each other. *Swipe* (Y) shows the first alone left of the divider and the second
  alone right of it; *Lens* (L) shows the second inside the circle; *Compare* (D) draws the first
  red, the second blue and what both have dark. Shift+Y or Shift+L swaps the sides. Changing floor
  keeps the pair. Under Layers each stack has a **Left** and a **Right** tick, so a side can hold
  several stacks (AC + MV against the layout after the removals) and a stack can be on both sides
  (it then reads dark in Compare).
- **Wheel: Stacks** (Stack tab, or the `` ` `` key): the wheel flips between the stacks that were
  shown, one at a time, in the order of their tabs, instead of changing floor (PgUp / PgDn and the
  wheel over the level rail still change floor). A tab click goes to that stack, or adds / removes
  it. The other stacks of the floor are fetched ahead, so a flip is drawn in the next frame.
  `` ` `` again shows them together as before.
- **Tab order**: drag a stack tab along the row; the others slide out of its way and it slides
  into place. The order is remembered and is the order the wheel goes through.

**Preset stacks.** Where the viewer starts empty, the start screen has *Open the preset stacks*,
which opens the shipped project as it is (`?project=./sample/`, which can be bookmarked).

**A private project next to the published one.** Only `public/project/` (from `project.config.json`)
is published: on GitHub Pages it is the tutorial's sample. A second project can stay on this computer:
give its config an `"out"` folder, for example `mine.config.json` with `"out": "public/mine"`, and
build it with `--config` (`node tools/place-layouts.mjs --config mine.config.json`, then
`build-tiles.mjs`, `build-text.mjs` and `auto-align.mjs` with the same `--config`). `public/mine/` and
`mine.config.json` are listed in `.gitignore`, so they are never committed or deployed.
`npm run mine` opens it at `http://localhost:5173/?project=./mine/`. Run locally (`npm run dev` or `tools/serve.mjs`), the viewer
opens that project by default when it exists, with the stacks in its `defaultSets`; the hosted viewer never looks for it.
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

## Tutorial, and the viewer without a built-in project

The cap icon at the top right opens the **tutorial**: the same viewer on a sample building, with a
small card that walks through ten steps (floors, ghost floors, zoom, sheet sets, layers, compare,
markups, find, adding drawings). It notices when a step has been done.

- *Skip the tutorial* goes to the last step with the before and after comparison on the plan (the first
  stack against the last, in Swipe). *Use these drawings* on that step then opens the sample building
  for real work, under its own project name and on the same comparison (`?project=./sample/&compare=1`).
- It is a mode, not a copy: the address gets `?tutorial=1`, and leaving it is a normal navigation.
- The sample is opened under its own project name. Everything the viewer stores is keyed by
  project name, so nothing done in the tutorial touches the user's settings, markups or drawings.
- Its code (`src/tutorial/tutorial.ts`, `tutorial.css`, about 10 KB) is a separate file that is
  downloaded only in tutorial mode. Normal use carries `src/tutorial/entry.ts` only (a few lines).
- It has no timer and no frame loop, and its card and ring are overlays: the plan keeps its size
  and nothing is drawn while idle. `node perf/tutorial-check.mjs <url> [<url of an empty app>]`
  checks all of this and compares the timings with normal use.

**Shipping the viewer for anyone's drawings.** With no project folder the viewer starts on a drop
target ("Drop PDF drawings here"), with a link to the tutorial when the sample is on the server.
The sample is looked for at `./sample/`, then at `./project/`.

- Static host: `npm run build:pages:app` publishes `public/project/` as `dist/sample/` (the default
  `npm run build:pages` publishes it as `dist/project/`, which opens at start, as before).
- Locally: `node tools/serve.mjs --no-project`.

The GitHub Pages workflow still runs `build:pages`; change it to `build:pages:app` when the hosted
viewer should start empty.

### The built-in server (`tools/serve.mjs`, what `start.bat` runs)

- It listens on this machine only. To let colleagues on the same network open the viewer, run
  `node tools/serve.mjs --host 0.0.0.0` and give them `http://<this machine's address>:4173/`.
- Browsers never show a stale file: the app's hashed files are kept for a year (a new build has new
  names), tiles for a day, and everything else (page, project files, sheet PDFs, text index) is
  asked for each time and answered with "not modified" when it has not changed. Text files are
  sent compressed. `tests/serve.test.ts` checks this.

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

### Saved stacks

Every stack is saved in the browser as you work. **File > Saved stacks** lists them, latest first: click
one to continue on the same floor, zoom and sheet sets, with its markups. A viewer without a project of
its own starts with the stack used last.

**Save to File Explorer** saves a small file for a stack. Double-click it to open the stack. It holds the
address, not the drawings, so it works on the computer and in the browser where the stack was made; that
has to be the default browser. If the viewer runs on your own computer, it must be started (start.bat):
the file waits for it. Clearing the browser's site data removes the stacks, so keep the original drawings
and save the markups (File > Save markups.json).

### Where an added drawing is on your computer

**File > File locations** lists every file added in this browser with its full path. On your own
computer **Open folder** opens File Explorer with the file selected, and so does the folder button on
a row of the Drawings list. **Copy file path** gives the path for the File Explorer address bar.

- Viewer running on your own computer: the paths are found after adding, by name, size and date, in
  Downloads, Desktop, Documents, Pictures and OneDrive. For other places set `FSV_FILE_ROOTS`, for
  example `Z:\Projects;D:\Drawings`. With several identical copies you choose the one you use.
- Viewer on a website: a browser does not tell a page where a file is, nor let it open a folder, so
  there the buttons copy the file or folder path. In File Explorer select the
  files, press Ctrl+Shift+C and paste in the window once.

The paths stay in this browser and are not part of any export.
### Export pages from a PDF binder

1. Open **File → Export annotated PDF** to keep review items editable, or **Export flattened PDF**
   to draw visible review items onto the page. Both use the original PDF page sizes and artwork.
2. Pick a source binder, or use **All PDF sources** to combine drawings from different files.
   Tick individual pages, use **With edits**, **Unedited**, **This floor** or **All**, or enter
   original page numbers such as `1, 3, 5, 7, 9` or `2, 6–8` for a single binder. Only pages added
   to this stack are available. **With edits** counts current exportable markups and pins,
   including imported comments. It does not track the history of deleted items.
3. For **Selected pages**, choose **One combined PDF** or **Separate PDFs**. For **Remaining pages**,
   leave them out, combine them in a second PDF, or save one PDF per page. Check the filenames
   and page count before exporting. Each source keeps its original page order. With several
   sources, **Order by floor** puts the drawings of one floor together. A combined PDF gets a
   bookmark for each page with its level, sheet set and drawing name.

For example, select five odd pages in a ten-page binder, keep **One combined PDF**, and set
**Remaining pages** to **Separate PDFs**. You get one five-page review and five single-page PDFs.
Choose a fresh folder for multiple files. Browsers without a folder picker offer one ZIP.
Save copies under new names to keep your original files.

Use **File → Import comments** in the original stack to bring back a reviewed PDF. Each exported
page carries its original filename, sheet ID and page number. Where available, a SHA-256 digest
checks that the source drawing is the same revision. Automatic routing requires those page records
to survive the external editor. Selecting a subset of authors leaves other authors' work intact.

Exports create new documents. The source's own bookmarks, metadata and links to omitted pages are
excluded. Flattening applies to viewer markups and pins. Other source annotations may remain
interactive. Use static, unsigned, unencrypted copies for PDFs with signatures, forms, attachments
or unsupported interactive actions. XFDF export still references original page numbers.

The separate A3 export captures the current view with ghosts, risers and pins at up to 3× screen
resolution. Its footer lists the project, focus level, ghost levels, sheet sets, zoom and date.
