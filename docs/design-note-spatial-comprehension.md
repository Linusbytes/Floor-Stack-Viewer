# Design note: knowing where you are in the stack

The viewer is used on any discipline's drawings, so nothing here recognises equipment. The features
below answer four general questions: which floor am I on, which floor does this line belong to, how
do things line up through the floors, and where on the plan am I. Each one is borrowed from a tool
whose users already do this kind of work.

## What was adopted, and from where

| Question | Feature | Precedent |
| --- | --- | --- |
| Which floor am I on? | Floor badge (top left): large level name, "floor 5 of 9", the ghost floors above and below it, a flash and "▲ up / ▼ down" on every change. Level rail. | DICOM slice number; breadcrumbs |
| Which floor is this line from? | Focus floor at full strength; ghost floors retain their original CAD layout colours untouched, fading in opacity with distance. Compare (`D`), Lens (`L`) and Swipe (`S`) isolate or diff levels when needed. | CAD multi-sheet overlay; DICOM stack |
| What differs between two floors? | Compare any two levels in red / blue, matches read dark (`D`). Lens and swipe (`L`, `S`). Flip back to the previous level (`N`). | Bluebeam overlay; GIS swipe / spyglass; blink comparison |
| How do things line up through floors? | Wheel steps one floor at a time with pan and zoom untouched. Pinned crosshair (`X`). Stack pin in the side panel. 3D exploded view (`V`). | DICOM stack scroll and linked crosshair |
| Where on the plan am I? | Locator (`M`): whole sheet with the viewport rectangle, click/drag/wheel/double-click to navigate, draggable to any corner or edge, resizable, collapsible, optional ghost floors. Scale bar. Plan never rotates. | Map overview; you-are-here maps |

### Onion skinning (animation)

Animation tools show neighbouring frames as tinted, fading ghosts, with one colour for the frames
before and another for the frames after. Krita has separate previous and next colour swatches and
an opacity slider per frame offset [1]; Clip Studio Paint has previous and next colours and a "step
opacity" that reduces each further frame [2].

Ghost sheets keep their **original CAD drawing colours** untouched (so discipline service colours such
as cyan supply ducts, yellow exhaust ducts, magenta dampers and tenancy lines remain immediately
legible across floors), while distance from the focus floor is carried by opacity falloff. On the
level rail and floor badge, warm vermilion (`#D55E00`) indicates active ghost floors above the focus
and cool blue (`#0072B2`) indicates active ghost floors below, fading in fill strength with distance.

### Revit underlay and halftone (BIM)

Revit draws another level under the current plan as an underlay [3][4][5]. Here both the focus floor
and ghost floors retain their native CAD colours without halftone or monochrome overrides, so
colour-coded services stay recognisable on every layer. Changed from Revit's single
underlay: the depth window has independent **above** and **below** offsets (default ±1, adjustable
from 0 to all floors on either side), plus **exact non-adjacent floor picking** (Ctrl+clicking or
toggling individual floor cells on the rail, e.g. L1 + L6 only) for comparing floors separated by
intermediate levels.

### Bluebeam overlay (document comparison)

Overlay Pages gives each document a colour, and "where the colors are stacked directly over each
other, they blend to create a darker color" [6]. Adopted for the compare view between any two
levels: one red, one blue, identical linework dark. Changed: Bluebeam's default pair is red and
green, and Bluebeam's own guidance is to change it for colour-vision-deficient users [7]; red and
blue-cyan stay apart for them.

### Swipe and spyglass (GIS)

ArcGIS has a swipe that "reveals content hidden beneath" a layer, a flicker tool that turns a layer
on and off repeatedly, and a swipe widget with vertical bar, horizontal bar and spyglass styles
[8][10]; QGIS has the MapSwipe plugin [11]. Adopted: a circular lens at the cursor and a vertical
swipe divider, each showing one other level alone and opaque. These answer "what exactly is here on
the other floor" without the loss of contrast that transparency brings. `N` is the manual version
of flicker: it flips between the last two floors in place, and because the two images are
registered and nothing blank comes between them, differences appear as motion. (A blank between two
images is exactly what hides changes [12].) Rejected: a horizontal swipe bar and an automatic
flicker timer, as more modes for little gain.

### Slice viewers (medical imaging)

In DICOM viewers the wheel scrolls through the slice stack by default [13], a crosshair is
synchronised across views [13][14], and reference lines mark where one image plane cuts another
[15]. The viewer already matched this: wheel = one floor, pan and zoom shared by all floors, and a
pinned crosshair that stays on one building coordinate while the floors change under it. Added from
the same family: the slice-number readout (the badge), and the locator, which shows the pinned
crosshair and the selected riser on the whole sheet. Rejected: window / level (brightness and
contrast drag). Drawings are line art, not continuous-tone images; ghost opacity, halftone and
"linework only" cover the need.

### Navisworks sectioning (model review)

Section planes and a section box cut a 3D model so that a limited part can be reviewed [16]. Not
adopted as a tool: the data is a stack of 2D sheets, and the asymmetric depth window (+above / −below
floors) is already the sectioning control. The rail now shows it directly as a two-handled range
beside the floor cells (with track clicks and presets), and fills ghost cells with their floor
colour in proportion to the opacity they are drawn at, so the rail is both the building section and
the legend of the depth window.

### Map overview and breadcrumbs

Overview maps mark the main view as a rectangle on a small map of the whole (the "aiming
rectangle" in Leaflet-MiniMap) and can be collapsed [17][18]. Adopted as the locator: the focus
level's sheet preview (and optionally the ghost floors in the current depth window), the customisable
viewport rectangle, click/drag/wheel/double-click navigation, draggable to any of the eight corner
or edge anchors, resizable from its inner corner, adjustable opacity with optional auto-fade, and `M`
or "–" to collapse to an icon (all remembered). Its frame covers every sheet of the active sets on
every level, so it does not shift between floors. Breadcrumbs show the current location in a
hierarchy, not the history [19]: the badge and rail do that job for building → floor. Rejected: a
visited-floors history trail.

## Perception principles applied

- **Colour is read at a glance only when there are few colours.** The usual guidance is about six
  to eight distinguishable hues for categories (textbook figure; no source was re-read for this
  note). Above / below needs two. **Floor identity** mode gives each level a fixed colour from Paul
  Tol's palettes [20]: eight colours, cycling, so level 9 repeats level 1 and no colour appears
  twice within ±3 floors. That is the honest limit, and it is why it is not the default.
- **Colour-blind safety, checked numerically** (`src/palette.ts`, `tests/palette.test.ts`, with
  protanopia and deuteranopia simulated and differences in CIE76 ΔE). Above / below: ΔE 115 for
  normal vision, 92 or more under either deficiency, 102 under tritanopia; the `#009E73` accent
  stays ΔE ≥ 50 from every ghost step in normal vision and ΔE ≥ 30 from the ±1 neighbours under
  protanopia/deuteranopia, while meeting WCAG contrast on white paper and dark panels. Floor identity:
  every pair ≥ 38 for normal vision, but only ≥ 10.7 under red-green deficiency (≥ 14.8 for floors up
  to three apart): visible side by side, not at a glance. Eight dark colours cannot do better.
- **Tints must be dark.** A tint replaces black linework on white paper, so every tint is at least
  3:1 against white, the WCAG minimum for graphical objects [21] (orange 3.9, blue 5.2, identity
  3.0–12.2). This excludes most of the Okabe–Ito set (yellow, sky blue, orange), which is why the
  identity colours come from Tol's darker schemes.
- **Transparency costs contrast.** Hence halftone and opacity fall-off for ghosts, full strength
  for the focus, and lens / swipe / compare for the cases where a ghost is not legible enough.
- **Mental rotation is slow.** Time to match rotated shapes grows linearly with the angle [22], and
  misaligned you-are-here maps cancel the benefit of landmarks [23]. In the flat view the only view
  transform is pan and zoom, shared by all floors; sheets are placed by alignment transforms that
  register them to one grid. So the plan is never rotated between floors, and the locator has the
  same orientation. The 3D exploded view shows how floors stack, but it is a rotated, foreshortened
  view that has to be mentally undone, so it stays a secondary view that one click leaves.
- **A change of floor must be noticed.** The badge flashes and names the direction; with
  `prefers-reduced-motion` the flash becomes a static highlight.

## Considered and not built

- North arrow: the project data has no north direction, and guessing it would be worse than none.
- Equipment or symbol recognition: out of scope by design.
- A distinct colour for all nine floors, or hatch patterns per floor: beyond what can be told apart.
- Colour by distance from the focus (a ramp): opacity already carries distance.
- Fisheye or other distortion: straight services must stay straight.
- Grid-reference readout (e.g. "C/4"): needs the structural grid, which is not in the data.

## Sources

Read for this note:

1. Krita manual, Onion Skin docker: https://docs.krita.org/en/reference_manual/dockers/onion_skin.html
2. Clip Studio Paint manual, Onion skin: https://help.clip-studio.com/en-us/manual_en/600_animation/Onion_skin.htm
3. Autodesk Revit help, underlay in plan views: https://help.autodesk.com/cloudhelp/2023/ENU/Revit-DocumentPresent/files/GUID-F03617DC-541D-49CF-B40C-B2537175F561.htm
4. Autodesk Revit help, underlay: https://help.autodesk.com/cloudhelp/2023/ENU/Revit-DocumentPresent/files/GUID-77184183-E245-4F3B-8486-617E9A9FB296.htm
5. Autodesk Revit help, Halftone/Underlay: https://help.autodesk.com/cloudhelp/2024/ENU/Revit-Customize/files/GUID-3B363D33-70F7-491C-9ED0-9D27977E635F.htm
6. Bluebeam Revu manual, Overlay Pages: https://support.bluebeam.com/user-manual/menus/document/overlay-pages.html
7. Bluebeam, collaborating with people who have colour vision deficiency: https://support.bluebeam.com/revu/how-to/tips-and-tricks/collaborate-with-people-who-have-color-vision-deficiency.html
8. ArcGIS Pro help, Swipe and Flicker: https://doc.esri.com/en/arcgis-pro/3.7/help/mapping/layer-properties/change-the-appearance-of-a-feature-layer.html
9. Okabe–Ito palette values as listed at https://siegal.bio.nyu.edu/color-palette/ (original: https://jfly.uni-koeln.de/color/)
10. ArcGIS Web AppBuilder, Swipe widget: https://doc.arcgis.com/en/web-appbuilder/latest/create-apps/widget-swipe.htm
11. QGIS MapSwipe plugin: https://github.com/lmotta/mapswipetool_plugin
12. Rensink, O'Regan & Clark (1997), abstract: https://www.cs.ubc.ca/~rensink/flicker/abs.97.3a.html
13. Weasis, shortcuts and MPR: https://weasis.org/en/basics/shortcuts and https://weasis.org/en/tutorials/mpr/index.html
14. 3D Slicer user interface: https://slicer.readthedocs.io/en/latest/user_guide/user_interface.html
15. RadiAnt, cross-reference lines: https://www.radiantviewer.com/dicom-viewer-manual/cross-reference_lines.html
16. Autodesk Navisworks help, sectioning: https://help.autodesk.com/cloudhelp/2025/ENU/Navisworks/files/GUID-FEEA00D6-CEFA-47B5-8E6D-CFDF4E33428B.htm
17. Leaflet-MiniMap: https://github.com/Norkart/Leaflet-MiniMap
18. OpenLayers OverviewMap: https://openlayers.org/en/latest/apidoc/module-ol_control_OverviewMap-OverviewMap.html
19. Nielsen Norman Group, Breadcrumbs: https://www.nngroup.com/articles/breadcrumbs/
20. Paul Tol's colour schemes, values as reproduced in https://docs.bokeh.org/en/3.0.1/_modules/bokeh/palettes.html (Tol's own site could not be reached)
21. WCAG 2.1, Non-text Contrast and the luminance formula: https://www.w3.org/WAI/WCAG21/Understanding/non-text-contrast.html and https://www.w3.org/WAI/WCAG21/Understanding/contrast-minimum.html
22. Mental rotation (Shepard & Metzler 1971), summary: https://en.wikipedia.org/wiki/Mental_rotation
23. Landmarks and map alignment in you-are-here maps, abstract: https://pure.psu.edu/en/publications/the-interaction-of-landmarks-and-map-alignment-in-you-are-here-ma/

Looked for but could not be opened, so not relied on: Adobe Animate and Blender onion-skin
documentation, Healey's "Perception in Visualization", Cockburn et al. (2008) on overview+detail,
Levine (1982) on you-are-here maps, Bartram & Stone (2011) on transparency of grids. The colour
vision simulation uses the Machado, Oliveira & Fernandes (2009) matrices, entered from memory and
checked only by the sanity tests in `tests/palette.test.ts`.
