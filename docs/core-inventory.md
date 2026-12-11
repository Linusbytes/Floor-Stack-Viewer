# Core inventory

The features the ribbon reskin must not change, where each lives, and how to check it by hand.
Re-run every check after each phase and record the result in the log at the bottom.

**Baseline (before any ribbon work):** commit `9141402` on `main`, 10 Dec 2026.
`npm test` 64 / 64 pass, `npx tsc` clean.

**Rule for the reskin.** The files marked *do not edit* hold the behaviour. The ribbon may call
their exported functions and may move or restyle the DOM they render into, but must not change
their logic. Anything that needs a change there is raised first.

| Area | Files (do not edit the logic) |
|---|---|
| Rendering | `src/renderer.ts`, `src/glsheets.ts`, `src/sharp.ts`, `src/tiles.ts`, `src/pdfdocs.ts` |
| Stack maths | `src/state.ts` (opacity, ghosts, alignment), `src/depth.ts`, `src/affine.ts`, `src/palette.ts` |
| Actions | `src/actions.ts` (the only place the UI changes state) |
| Rail, locator | `src/rail.ts`, `src/minimap.ts`, `src/orientmath.ts`, `src/orient.ts` |
| Risers | `src/register.ts`, `src/csv.ts`, `src/xlsx.ts` |
| Input | `src/main.ts` `bindInput()` (wheel, pointer, keys) |

Start the app with `start.bat` (or `npm run dev`). Checks assume the Blk 5 project, level L4 in focus.

---

## 1. Aligned level stack

Every sheet is drawn into one shared building coordinate space through its own transform from
`alignment.json`. Pan and zoom are shared by all levels.

- `src/state.ts:377-383` `getAlign`, `alignMat`: one similarity transform per sheet.
- `src/renderer.ts:290` `viewMat`; `src/renderer.ts:371` `put()` multiplies view × sheet alignment.
- `src/actions.ts:68-107` `zoomAt`, `panBy`, `fitView`, `setZoom100`: one `S.view` for all levels.
- `src/main.ts` `boot()` loads `alignment.json`, or newer local edits made on top of the same file.
- Alignment mode (`A`): `src/actions.ts:397-635`, floating window (`#align-win`) in
  `src/ui.ts` `renderAlign`.

Check
1. Zoom into a column grid intersection on L4. Step to L5 and L3 (wheel). The grid lines of the
   ghost floors sit exactly under the focus floor's: no double lines.
2. Pan and zoom, then change level. The view does not move.
3. Press `A`. The alignment window opens over the plan (drag it by its title; the plan stays
   clickable), the stage gets a magenta frame, the sheet list shows
   "auto – N matching lines". Press `A` or Esc to leave. Nothing has shifted.

## 2. Wheel changes level

- `src/main.ts` `bindInput()` wheel handler on the canvas: one mouse notch (|deltaY| ≥ 50) is exactly one
  level; trackpad travel is one level per 60 px; Ctrl / pinch zooms at the cursor instead.
- `src/rail.ts:149-153` the same on the level rail.
- `src/actions.ts:46-64` `setFocus`, `stepLevel`; 150 ms cross-fade `src/renderer.ts:42,248-258`.
- `S.settings.wheelInverted` reverses the direction (File › Settings › "Wheel up moves up the building", `src/shell/shell.ts` `fileMenu`).
- Keys: PgUp / PgDn, `]` / `[`, `1`–`9`, `N` (`src/main.ts` keydown handler, `src/orient.ts`).

Check
1. One wheel notch over the plan = one level, with a short cross-fade. The badge flashes.
2. The wheel over the level rail does the same.
3. Ctrl + wheel zooms about the cursor and does not change level.
4. **The wheel over the ribbon, tabs, panes and status bar does nothing to the level.**
5. PgUp, PgDn, `]`, `[`, `1`–`9` and `N` still work with the focus anywhere except a text box.
6. "Wheel up moves up the building" still reverses the direction.

## 3. Depth window (floors above and below set separately)

- `src/depth.ts` pure window maths (`clampWindow`, `presetWindow`, `matchPreset`, `shownRange`,
  `dragHandle`, `clickTrack`, `togglePickedLevel`); tests in `tests/depth.test.ts`.
- `S.settings.depthAbove`, `depthBelow`, `pickedLevels`, `ghostsOn` (`src/state.ts:16-25`).
- `src/actions.ts:109-190` `toggleGhosts`, `setDepth`, `togglePickLevel`, `clearPickedLevels`,
  `nudgeDepth`, `depthPreset`, `cycleDepthPreset`, `cycleOpacity`.
- Controls today: the two handles, track and presets on the rail (`src/rail.ts:74-146`); the
  "Floors above / Floors below" sliders and "Ghost levels on" (ribbon: Stack › Depth Window, `src/shell/tabs.ts`);
  keys `U` `J` (Shift = fewer), `W`, `0`, `G`, `O` (`src/main.ts` keydown handler).
- The ribbon sliders are `live()` controls (`src/shell/kit.ts`) refreshed by `schedule()` in `src/shell/shell.ts`, at most once per frame, so they stay in step with the rail and the keys.

Check
1. Drag the top rail handle up two floors: two floors above show, below unchanged. Same for the
   bottom handle. Double-click a handle: that side goes to 0.
2. `U`, `Shift+U`, `J`, `Shift+J` move one side only. Every other depth control follows at once.
3. `W` cycles ±1, above, below, all, focus. `0` = this floor only. The matching rail preset lights.
4. `G` hides and shows the ghosts; the rail handles dim.
5. Ctrl+click two non-adjacent floors on the rail (L1, L6): only those show with the focus floor.
   Drag a handle: back to range mode.
6. The window travels with the focus: with 2 above / 1 below, step up a level and it is still 2 / 1.

## 4. Per-layer opacity and tint

- Per level: `LevelSettings { visible, opacity, tint, locked }` (`src/state.ts:9-14`), edited in the
  *Levels* table (`src/ui.ts` `renderLevels`: Show, Opacity, Lock).
- Ghost opacity (all ghosts) and its fall-off with distance: `src/state.ts:302-357` `ghostBase`,
  `levelOpacity`, `settledOpacity`; `GHOST_FALLOFF = 0.6`. Slider on Stack › Depth Window (`src/shell/tabs.ts`, `data-ghost-opacity`); `O` cycles
  15 / 35 / 60 / 100 %.
- Tint. On the plan every floor keeps its original CAD colours (`tint: null`,
  `src/renderer.ts:405`). The floor's colour (warm above, cool below, `src/palette.ts:23-24,72`)
  is an *indicator*: rail cells (`src/rail.ts:176`), floor badge chips (`src/orient.ts:47`),
  comment pins and stack rings (`levelTint`, `src/state.ts:268`). The shader tint
  (`src/glsheets.ts:121`) is used by Compare (`D`) and alignment mode only.
  `LevelSettings.tint` is stored but nothing draws with it and no control edits it.

Check
1. *Levels* table: drag L5's opacity to 30 % while L5 is a ghost: only L5 fades. Untick Show: L5
   disappears and its rail cell is struck through. Lock: a padlock on the rail cell.
2. Ghost opacity slider: all ghosts fade together, further floors fainter. The rail cells fill in
   proportion. Dragging is smooth (no stutter, the slider does not lose the pointer).
3. `O` cycles 15 / 35 / 60 / 100 %.
4. Rail: floors above are orange, below blue, focus white. The badge chips use the same colours.
5. `D` (Compare): focus level red, other blue, identical linework dark.

## 5. Minimap (locator)

- `src/minimap.ts` (own canvas, never touches the sheet renderer); maths in `src/orientmath.ts`,
  tests in `tests/locator.test.ts`. Settings in `S.settings.locator` and `S.settings.minimap`.
- It is absolutely positioned inside `#stage`; anchors, the offsets that keep it clear of the
  badge, scale bar and status line, and its chrome size are in `src/style.css:229-291`.
  `CHROME_W` / `CHROME_H` (`src/minimap.ts:21-22`) must match that CSS.
- A `ResizeObserver` on the canvas and stage (`src/minimap.ts:549`) keeps its size.
- Floor badge and scale bar: `src/orient.ts`.

Check
1. The locator shows the whole sheet with the view rectangle. Click = centre there, drag the
   rectangle = pan, wheel on it = zoom, double-click = fit.
2. Drag its header to each corner and edge: it snaps and stays clear of the badge, scale bar and
   status bar. Drag the inner corner: it resizes.
3. `M` collapses it to an icon and restores it. "⋯" opens the options; they persist after reload.
4. Open and close the right pane, resize the window: the locator stays inside the stage and the
   view rectangle stays correct.
5. `H` toggles the badge legend. The scale bar shows a round length and follows the zoom.

## 6. Riser pins and the register

- Model: `src/register.ts` (CSV / XLSX rows, extra columns kept), `src/state.ts:531-615`
  `rebuildRisers`, stacks and breaks; tests in `tests/core.test.ts`.
- Drawing and hit-testing: `src/renderer.ts:649` `drawRisers`, `src/renderer.ts:171` `hit`.
- Editing: `src/actions.ts:248-395`; pointer handling `src/main.ts` `bindInput()` pointer handlers.
- Panels: *Services* `renderServices`, *Riser* `renderRiser`, *Register* `renderRegister` in `src/ui.ts`.
- Rail marks for the highlighted stack: `src/rail.ts:188-199`.
- Comment pins (the older `C` notes) and bookmarks: `src/notes.ts`, `src/notesUi.ts`.

Check
1. Hover a riser marker: its register row shows in the *Riser* panel. Click: its stack is ringed
   on every level, the panel shows the stack column, the rail shows ● on its levels.
2. A stack with a missing level shows red: dot on markers, ✕ on the rail, dashed ring on the plan,
   chip in *Register* that jumps to it.
3. `E`: orange frame. Click the plan = new riser. Click a faded marker = continue it here. Drag =
   move. `I` include, `Del` delete. Ctrl+Z / Ctrl+Y undo and redo register edits.
4. A locked level cannot be edited.
5. Import a CSV / XLSX (button, or drop on the plan). Export CSV and XLSX: extra columns intact.
   Revert reloads `register.csv`.
6. *Services*: untick a service, its markers go. "Show risers of ghost levels" still works.
7. `C` then click drops a comment pin; `B` bookmarks the view; both lists still work.

## 7. Render sharpness

- `src/renderer.ts:133-145` `ResizeObserver` with `device-pixel-content-box`, and
  `src/renderer.ts:277` `resize()`: the canvas backing store matches the exact device pixels.
  **The canvas must stay `position:absolute; inset:0` in a container with whole-pixel bounds**
  (`src/style.css:88-89`); a fractional or CSS-scaled canvas goes soft at 125 % / 150 %.
- `src/renderer.ts:290` `viewMat` rounds the pan to whole device pixels.
- `src/sharp.ts` re-renders the visible sheets from the PDF about 0.25 s after the view stops
  (`src/renderer.ts:261-272,424`), from zoom `SHARP_FROM` = 1.02 up to 1600 %.
- Line weights off (Ctrl+5): `src/lineWeights.ts`, hairlines at every zoom.

Check (do it at Windows 125 % scaling, the target)
1. At fit zoom, text and thin lines are crisp, not blurred. Compare with a screenshot of baseline.
2. Zoom to 400 %: within about a second the linework snaps sharp (vector, no pixel blocks).
3. Pan a little at 400 %: stays sharp. Change level: sharpens again.
4. Ctrl+5: hairlines, no bold flash while panning. Ctrl+5 again restores line weights.
5. In devtools: `document.getElementById('view').width` = `clientWidth × devicePixelRatio`
   to within 1 px, and the same for height.
6. Snapshot (`S`, `P`) still gives a crisp image that matches the screen.

## 8. Performance

- GPU compositing: `src/glsheets.ts` (one shader; opacity, depth, level, pan and zoom never
  re-render a sheet). Texture memory is capped (LRU), `MEM_FLOOR` `src/glsheets.ts:70`.
- One frame per `requestAnimationFrame` (`src/renderer.ts:148`).
- The rail and status text are rebuilt at most once per frame (`src/ui.ts` `initUI`); the ribbon, sheet tabs and status bar likewise (`schedule()` in `src/shell/shell.ts`); markup
  panels likewise (`src/markup/store.ts:88-102`).
- A change of canvas size reallocates the backing store, so **the stage must not resize** when a
  ribbon tab changes, a contextual tab appears or a menu opens.

Check
1. Drag the ghost opacity slider and a depth handle with all 9 levels shown: smooth, no stall.
2. Hold PgUp through all levels: every step cross-fades, none is dropped.
3. Pan at fit zoom and at 400 %: no blanking.
4. Switch ribbon tabs and select / deselect a markup while watching the plan: it does not flicker,
   shift or go soft (the canvas size did not change).
5. Console: `fsv.renderer.frames` rises only while something moves (no idle redraw loop).

---

## Other behaviour that must survive (not in the core list, but already shipped)

| Feature | Where | Quick check |
|---|---|---|
| Sheet sets (AC, MV, Architectural) shown together | sheet tabs above the plan: `src/shell/shell.ts` `buildDocTabs`, `toggleSet`; `S.settings.activeSets` | Tick two sets: both draw. |
| Add drawings (Ctrl+O, drop) | `src/local/` | A dropped PDF is placed and auto-aligned. |
| Crosshair `X`, Compare `D`, Lens `L`, Swipe `Y`, 3D `V` | `src/aids.ts`, `crosshair.ts`, `diff.ts`, `lens.ts`, `view3d.ts` | Each toggles; its button shows on / off. |
| Markup tools, properties, undo / redo | `src/markup/tools.ts`, `store.ts`, `arrange.ts`; ribbon in `src/shell/markupTabs.ts`, pane in `src/shell/propsPane.ts` | Draw one of each; Ctrl+Z. |
| Markup import / export (PDF, XFDF, flattened, JSON) | `src/markup/io.ts`, `pdfio.ts`, `xfdf.ts` | `tests/markup-pdf.test.ts` passes. |
| Comment list, issue register, tag search | `src/markup/commentsUi.ts`, `src/issues/`, `src/search/` | Shift+C, Shift+I, Ctrl+F (and the tabs in the pane header). |
| Snapshot `S`, `Shift+S`, `P` | `src/snapshot.ts` | Clipboard image has the stamp strip. |
| All keyboard shortcuts | `src/main.ts` keydown handler, help table in `index.html` | Each key in the help table still works. |
| Settings persist | `store` in `src/state.ts` | Reload: level, view, depth, panes as left. |

---

## Shell rules that protect the core (added with the ribbon)

- **The plan never resizes for the ribbon.** The ribbon body is one fixed height (93 px) on every
  tab; contextual tabs (Format, Arrange) only add labels to the tab strip; a collapsed ribbon
  "peeks" over the plan, directly under the tab strip, instead of pushing it; the Pin button at
  its right end (or the pin in the tab strip) keeps it open. Checked by `tabSwitchResizes: 0`.
- **Every band above and beside the plan is a multiple of 4 CSS px** (title 30 + tabs 25 +
  ribbon 93 = 148, sheet tabs 28, status bar 24, rail 80), so at 125 % scaling the canvas starts on
  a whole device pixel. Checked by `sharp.origin`.
- **The wheel belongs to the plan.** No ribbon, tab strip, sheet tab or status bar element handles
  the wheel; over them it does nothing. Checked by `wheel.chrome`.
- **The ribbon does no work while nothing changes.** Controls are built once; `schedule()` refreshes
  the visible tab at most once per frame after an app event. Checked by `idleFrames`.
- Files of the shell: `src/shell/` (`shell.ts`, `tabs.ts`, `markupTabs.ts`, `propsPane.ts`,
  `paneHead.ts`, `kit.ts`, `icons.ts`, `shell.css`). None of them is imported by the rendering,
  stack maths, rail, minimap or riser files listed at the top.

## Automatic check

`node tools/core-check.mjs http://127.0.0.1:5173/ [outDir]` drives headless Chrome at 125 %
scaling through items 1 to 8 and prints PASS / FAIL with the evidence (also written to
`core-check.json`, with a screenshot). Options (environment): `FSV_WIN=1534,900` window size,
`FSV_SCENARIO=file.mjs` a script driven with real mouse and key input, `FSV_LOG=1` page console,
`FSV_CHROME_LOG=file` Chrome's own log. It does not replace the checks by hand above: it cannot
judge how the plan looks.

## Sharp-pass GPU fault (found while checking, fixed)

At some plan sizes the sharp pass made Chrome's GPU process run out of memory while pdf.js drew
the patch (about 300 MB to over 2 GB in a second); the WebGL context was lost and the app fell
back to tiles. Seen on Intel UHD 620 at plan heights of 694, 706 to 708 and 712 device px; the
build before the ribbon (`98058ec`) failed at the same sizes. Fixed in `SharpPass.render` by
drawing the patch on a CPU canvas (`getContext('2d', { alpha: false, willReadFrequently: true })`).
Compared before and after on the same view: mean difference 1.0 of 255, ink within 0.5 %.
The automatic check reports any recurrence as `perf.contextLost`.

## Latency rules (added with the low-latency round)

- **Line weights (Ctrl+5) switch without waiting.** Both kinds of sharp patch are kept
  (`GLSheets` shelf, half of the patch budget). Once Ctrl+5 has been used (remembered), the other
  kind is drawn in idle time for the sheets on screen, so the switch only swaps textures. The first
  switch ever, and a switch before the idle drawing has finished, still draws (tiles show meanwhile).
- **Nothing on the pointer path measures the page.** The canvas box and CSS size are cached
  (`src/canvasBox.ts`, `Renderer.readCssSize`) and refreshed on resize, scroll and pointer down.
- **Tiles are decoded off the main thread** (`fetch` to blob to `createImageBitmap`), and the GPU
  is asked whether an upload worked only after a fence says it has finished (`GLSheets.upload`);
  a tile is drawn a frame or two after it arrives and no frame waits for the GPU.
- **Background drawing gives way.** PDF warm-up pauses while the mouse moves; when levels are
  stepped quickly the sharp pass waits 340 ms instead of 60 and drops patches of levels left behind.
- **Text is written only when it changes.** Status bar cells have fixed widths and
  `contain: layout paint`; the side panel is not rebuilt while it is closed or on another tab.
- **Status bar**: sheet size in mm, cursor X / Y in paper mm from the sheet's top left, level,
  sheet scale, zoom (fixed list). Hints appear only while a tool needs them.
- **Prepared ahead (Rev 2).** Linework for snapping is read when a snapping tool is armed and on
  each level change while it stays armed (and in a quiet moment if snapping was used before);
  unopened ribbon tabs are built in idle time; the PDF export library starts loading when the
  export or import dialog opens; entering alignment mode reads the sheet's frame at once. The undo
  snapshot of a drag is taken at the first movement, not on the click.

## Scale rules (added with the enhancement round, 11 Dec 2026)

Core files were edited for these, with the owner's permission: `renderer.ts`, `sharp.ts`,
`glsheets.ts`, `pdfdocs.ts`, `actions.ts`, `orient.ts`, `main.ts` (not `bindInput()`), plus
`index.html`. What each must keep doing:

- **The floor above and the floor below are made sharp ahead** (`renderer.ts` `sharpen`, `sharp.ts`
  `later`). They wait until every sheet on screen is sharp and the PDFs are quiet, and are drawn one
  at a time. `Sharpener.busy` counts only what the view waits for; `aheadBusy` counts the rest.
- **Parsed PDFs kept: 8 to 16**, set by the renderer from what is in view plus one floor either
  side (`pdfdocs.ts` `pdfKeep`). It was a fixed 8, which made each level step re-parse a document
  when two sheet sets were on.
- **Tiles of the next floors are fetched ahead** (`glsheets.ts` `preload`), without drawing them.
- **The project's text files are asked for by `index.html`** before the script loads; `actions.ts`
  `prefetchText` uses those answers.
- **Markups that are not being edited are drawn once into a picture** (`markup/draw.ts`); a frame
  lays the picture over the plan. Markups being edited (`MK.hot`) are drawn afresh on top. A
  snapshot draws everything in full (`renderer.ts` `exact`). With 48 markups or fewer in view they are drawn directly, as before.
- **Markups are saved one at a time to IndexedDB** (`markup/store.ts`, `local/db.ts`); what an older
  version left in `localStorage` is read once and moved. Undo keeps the markups an edit touched,
  not a copy of the whole list. The comment list builds only the rows in view.
- **The level badge no longer forces a layout on each step** (`orient.ts`: one line removed that
  only restarted an animation).
- **The measuring read-out** (`markup/measurePanel.ts`) listens to the renderer's `render` event and
  writes only while a measuring tool is armed, so the idle check still reads 0 frames.

## Layers of a floor (round 3, 11 Dec 2026)

Core files edited for this, with the owner's request: `state.ts`, `glsheets.ts`, `renderer.ts`.

- **`sheetsAt(level)` returns the sheets in drawing order**: bottom layer first, top layer last
  (`state.ts` `layerOrder`: the floor's own order, else the common one, else the newest set on top).
  Everything that draws a floor goes through it.
- **The lowest shown layer of a floor is multiplied onto the picture, as every sheet was before.**
  Each layer above it is drawn with `SheetStyle.over`: its ink covers what is under it, paper stays
  see-through (`glsheets.ts` shader, `uOver`). With one sheet set shown nothing is different from
  before. Alignment mode, the difference view and the lens do not use it. The 2D fallback renderer
  still multiplies every layer (order has no effect there; opacity does).
- **Each sheet set has an opacity** (`settings.setOpacity`), multiplied with the level's own.

## Tutorial (11 Dec 2026)

Core files edited, at the owner's request: `main.ts` (`boot()` and `startScreen()`, not `bindInput()`),
`sharp.ts` (one constant), `minimap.ts` (which picture an added drawing's locator loads). What must hold:

- **Normal use never loads the tutorial.** Only `src/tutorial/entry.ts` is in the main bundle;
  `tutorial.ts` and `tutorial.css` are fetched when the address has `?tutorial`.
- **The tutorial opens the sample under its own project name** (`TUTORIAL_NAME`), so its settings,
  markups, alignment and added drawings are stored apart from every real project.
- **It has no timer and no frame loop**, measures the page only after `rail` / `panels` events, a key
  or a click (never on `render`), and its card and ring are `position: fixed`: the plan keeps its
  size and the idle check still reads 0 frames with the card open.
- **The search index of a project on the server is fetched when Find is first opened**, not at start;
  drawings added in the browser are still indexed in idle time.
- Check: `node perf/tutorial-check.mjs <url> [<url of a server started with --no-project>]`.

---
## Check log

| Date | Phase | Commit | Tests | 1 Stack | 2 Wheel | 3 Depth | 4 Opacity / tint | 5 Minimap | 6 Risers | 7 Sharp | 8 Perf | Notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 10 Dec 2026 | Baseline | `9141402` | 64 / 64 | not run | not run | not run | not run | not run | not run | not run | not run | Code read only. Browser baseline (screenshots, frame times) is taken at the start of Phase 1, before the first change. |
| 10 Dec 2026 | Baseline in the browser | `98058ec` | 64 / 64 | pass | pass | pass | pass | pass | pass | pass (1399 × 862 px for 1120 × 690 CSS) | pass (idle 0 to 1 frames; level step median 43 to 117 ms) | `tools/core-check.mjs`, window 1534 × 860 at 125 %. |
| 10 Dec 2026 | Phase 1: shell and tokens | `3ea9395` | 64 / 64 | pass | pass (wheel over title bar, tabs, ribbon, sheet tabs, status bar does nothing) | pass | pass | pass | pass | pass (origin 100, 265 device px: whole) | pass (idle 0; tab switches resize the canvas 0 times; level step median 130 to 197 ms) | Light theme; old top bar removed; controls moved to Home, Stack, View. |
| 10 Dec 2026 | Phase 2: markup tabs | `e442fbb`, `3f57251` | 72 / 72 | pass | pass | pass | pass | pass | pass | pass (1397 × 707 px for 1118 × 566 CSS; origin 100, 220) | pass at 1534 × 900; at 1534 × 860 the known sharp-pass issue above shows (`contextLost` 1), as it does in the baseline build at the same plan size | Scenario with real mouse input: draw, select, Format preset, align, rotate, z-order, typed X, move to L5, Properties, undo back to empty; canvas size unchanged throughout. |
| 10 Dec 2026 | Phase 3: panes and polish | `0f9f64b` | 72 / 72 | pass | pass | pass | pass | pass | pass | pass | pass at 1534 × 900 (idle 1, level step median 54 ms, 7 tabs, 0 resizes) | Pane header: tabs, per-view width by drag, close, Shift+P. The plan resizes only when the pane's width changes, as before. |
| 10 Dec 2026 | Low-latency round | `b38068b` to `e7088a2` | 72 / 72 | pass | pass | pass | pass | pass | pass | pass (1397 × 707 and 1880 × 932 px; origin 100, 220) | pass (idle 0; level step median 44 to 57 ms; `contextLost` none at 1534 × 860 and 1920 × 1040, dev and production build) | Ctrl+5 after first use: 0 ms to sharp (was 3 to 7 s at fit, 0.7 to 1.4 s at 4×). Script time for 20 zoom steps 3580 to 1066 ms, 16 level steps 4478 to 1656 ms. Not checked with more than 16 sheets. |
| 11 Dec 2026 | Rev 2 interface fixes | not committed | 72 / 72 | pass | pass | pass | pass | pass | pass | pass (1397 × 757 px for 1118 × 606 CSS; origin 100, 220) | pass at 1534 × 900 (idle 0, level step median 64 ms, 7 tabs, 0 resizes, `contextLost` none) | Scenario with real mouse input: highlight by two clicks and by drag, move and resize (corner, edge) while the tool is armed, polygon, colour window (32 swatches, RGB, hex), saved preset, peeked ribbon 0 px under the tab strip, Pin, alignment window. Dev build only; production build compiles. Dark theme and other window sizes not checked. |
| 11 Dec 2026 | Enhancement round (look-ahead, many markups, scans by picture, Format tab) | not committed | 77 / 77 | pass | pass | pass | pass | pass | pass | pass (1397 × 757 px for 1118 × 606 CSS; origin 100, 220) | pass at 1534 × 900 (idle 0, level step median 49 ms, 7 tabs, 0 resizes, `contextLost` none) | Core files edited: see "Scale rules". Markup benchmark, 2000 markups (1315 on the focus level), headless Chrome with software graphics: frame time while panning 190 ms before, 23 ms after; while zooming 215 to 59 ms; while dragging one shade 128 to 25 ms. Scans: 12 generated cases on the project sheets, placed to 0.3 to 3.6 px or correctly refused; none wrongly accepted. Real scans, dark theme and other window sizes not checked. |
| 11 Dec 2026 | Round 3 (layer order and opacity, PDF comments as markups, resizable dialogs) | not committed | 78 / 78 | pass | pass | pass | pass | pass | pass | pass | pass at 1534 × 900 (idle 0, level step median 29 ms, `contextLost` none) | Core files edited: `state.ts`, `glsheets.ts`, `renderer.ts` (see "Layers of a floor"). Scenario: a commented PDF with a 133-character name added to L7; its 4 comments arrive as markups at 0 px error, no trace left in the picture after deleting them; layer order and opacity set from the Layers pane. Dark theme and the 2D fallback not checked. |
