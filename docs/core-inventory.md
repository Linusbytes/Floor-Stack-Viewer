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
- `src/main.ts:99-120` loads `alignment.json`, or newer local edits made on top of the same file.
- Alignment mode (`A`): `src/actions.ts:397-635`, panel in `src/ui.ts:393` `renderAlign`.

Check
1. Zoom into a column grid intersection on L4. Step to L5 and L3 (wheel). The grid lines of the
   ghost floors sit exactly under the focus floor's: no double lines.
2. Pan and zoom, then change level. The view does not move.
3. Press `A`. The alignment panel opens, the stage gets a magenta frame, the sheet list shows
   "auto – N matching lines". Press `A` or Esc to leave. Nothing has shifted.

## 2. Wheel changes level

- `src/main.ts:334-363` wheel handler on the canvas: one mouse notch (|deltaY| ≥ 50) is exactly one
  level; trackpad travel is one level per 60 px; Ctrl / pinch zooms at the cursor instead.
- `src/rail.ts:149-153` the same on the level rail.
- `src/actions.ts:46-64` `setFocus`, `stepLevel`; 150 ms cross-fade `src/renderer.ts:42,248-258`.
- `S.settings.wheelInverted` reverses the direction (`src/ui.ts:198`).
- Keys: PgUp / PgDn, `]` / `[`, `1`–`9`, `N` (`src/main.ts:641-643`, `src/orient.ts:119`).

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
  "Floors above / Floors below" sliders and "Ghost levels on" (`src/ui.ts:137-203`);
  keys `U` `J` (Shift = fewer), `W`, `0`, `G`, `O` (`src/main.ts:644-649`).
- `src/ui.ts:154` `syncDepthRows` keeps the sliders in step with the rail and the keys.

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
  *Levels* table (`src/ui.ts:206` `renderLevels`: Show, Opacity, Lock).
- Ghost opacity (all ghosts) and its fall-off with distance: `src/state.ts:302-357` `ghostBase`,
  `levelOpacity`, `settledOpacity`; `GHOST_FALLOFF = 0.6`. Slider in `src/ui.ts:164`; `O` cycles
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
- Editing: `src/actions.ts:248-395`; pointer handling `src/main.ts:398-405,485-514`.
- Panels: *Services* `src/ui.ts:233`, *Riser* `src/ui.ts:322`, *Register* `src/ui.ts:348`.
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
- The rail and status text are rebuilt at most once per frame (`src/ui.ts:564-579`); markup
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
| Sheet sets (AC, MV, Architectural) shown together | `src/ui.ts:101-112`, `S.settings.activeSets` | Tick two sets: both draw. |
| Add drawings (Ctrl+O, drop) | `src/local/` | A dropped PDF is placed and auto-aligned. |
| Crosshair `X`, Compare `D`, Lens `L`, Swipe `Y`, 3D `V` | `src/aids.ts`, `crosshair.ts`, `diff.ts`, `lens.ts`, `view3d.ts` | Each toggles; its button shows on / off. |
| Markup tools, properties, undo / redo | `src/markup/tools.ts`, `ribbon.ts`, `store.ts` | Draw one of each; Ctrl+Z. |
| Markup import / export (PDF, XFDF, flattened, JSON) | `src/markup/io.ts`, `pdfio.ts`, `xfdf.ts` | `tests/markup-pdf.test.ts` passes. |
| Comment list, issue register, tag search | `src/markup/commentsUi.ts`, `src/issues/`, `src/search/` | Shift+C, Shift+I, Ctrl+F. |
| Snapshot `S`, `Shift+S`, `P` | `src/snapshot.ts` | Clipboard image has the stamp strip. |
| All keyboard shortcuts | `src/main.ts:543-665`, help table in `index.html` | Each key in the help table still works. |
| Settings persist | `store` in `src/state.ts:165` | Reload: level, view, depth, panes as left. |

---

## Check log

| Date | Phase | Commit | Tests | 1 Stack | 2 Wheel | 3 Depth | 4 Opacity / tint | 5 Minimap | 6 Risers | 7 Sharp | 8 Perf | Notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 10 Dec 2026 | Baseline | `9141402` | 64 / 64 | not run | not run | not run | not run | not run | not run | not run | not run | Code read only. Browser baseline (screenshots, frame times) is taken at the start of Phase 1, before the first change. |
