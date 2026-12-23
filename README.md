# TK Map — Three Kingdoms Atlas

**A data-driven 3D campaign map viewer for *Total War: THREE KINGDOMS*** — built on a clean split between a **map bundle** (data) and a **three.js renderer** (visualization). The renderer has zero game-specific code: it draws whatever the bundle's `manifest.json` tells it to draw.

[![License: MIT](https://img.shields.io/badge/license-MIT-3ddc97.svg)](LICENSE)
[![three.js](https://img.shields.io/badge/three.js-r188-f2c14e.svg)](https://threejs.org/)
[![Node](https://img.shields.io/badge/node-%E2%89%A522.18-5fa04e.svg)](https://nodejs.org/)

![TK Map — textured 3D campaign terrain](docs/screenshots/terrain.png)

Works on a real WebGL2 GPU at 60 fps with all 626,184 hexes pickable **and** the game's real 3D campaign
terrain (319 meshes · 3.85M vertices · 6.06M triangles) — textured with the game's own base-colour
terrain layers via `global_blend.dds`, normal/roughness/occlusion maps, seasonal snow masks and
112,319 season-aware trees.

## Features (v0.5)

**Three base maps from the same bundle**
- **Hex board** — 892 × 702 flat-top odd-q hex grid (626,184 instanced hex prisms), relief hint per hex, gaps, lighting, orbit/pan/zoom.
- **Terrain 3D** — the actual campaign terrain meshes (`land_mesh_*` + `sea_mesh_*` tiles + 24 `river_*` water surfaces) loaded lazily on first click (~1.5 s), shaded with baked normals. Real elevation is sampled from an 892 × 702 heightfield for elevation read-outs, draped overlays, pins/labels, fly-to targets and ray picking.
  - **Textured surface (v0.3)** — the game's 32 base-colour terrain textures (albedo texture array) selected per ¼-hex texel by the game's own `global_blend.dds` layer-index raster (4 texels per hex cell, 3568 × 2808), world-space projected in a custom shader: sand in the Gobi, steppe in the north, farms in the Yellow River plain, lush forest in the south, rocky mountains. Water keeps the physical ground-type palette; regions highlight with a warm spotlight when selected.
  - **Normal, roughness &amp; occlusion maps (new in v0.5)** — the game's 32 `normal_roughness_occlusion` maps repacked into a 512² RGBA texture array (normal XY, roughness, occlusion), aligned layer-for-layer with the albedo array. The land shader applies tangent-space normal mapping in a world-space TBN frame, multiplies roughness and modulates indirect light with occlusion; toggle **Normal &amp; roughness** in the Terrain surface panel.
  - **Seasonal snow &amp; seasonal trees (new in v0.5)** — six real snow-coverage masks (**default, spring, summer, autumn, harvest, winter**, 1784 × 1404 at 2 texels/cell) blended with the game's snow base-colour texture, plus season-aware vegetation atlases (spring blossom, autumn foliage, winter bare trees, summer firs). The **Season** selector changes both the snow line and the forest canopy: Luoyang flips from summer green to spring yellow-green, autumn orange and snow-covered winter.
  - **Macro detail overlay (new in v0.5)** — a 512² tile from the game's `medium_detail_map_colour.dds` repeated every 48 world units to break up tiling in close-ups; toggle **Detail overlay**.
  - **Layer colours surface** — one click switches the terrain back to per-vertex palette colouring from the active categorical layer (ground types / climates / attritions), exactly like the hex board.
  - **Trees, bamboo, rocks &amp; farm foliage (v0.4, seasonal v0.5)** — **112,319 instanced vegetation models** (105,178 trees · 6,917 rocks/shrubs · 224 foliage) parsed from the game's `trees.campaign_tree_list`: 51 real `.rigid_model_v2` tree/rock models (7,482 vertices at LOD 2, 14.69M triangles) with alpha-cutout leaf-card textures (7 base + 5 seasonal WebP atlases), placed on the terrain by their listed world positions, yaw-varied and toggled by the **Trees &amp; rocks** overlay. They fade in automatically when you zoom in (camera distance &lt; 1500) so overview views stay clean, and are hidden outside Terrain 3D.
- **Illustrated map** — the game's lookup-aligned paper-map raster (optional), with labels, picking and minimap intact.

**Layers & overlays, straight from the hex data**
- **Base styles** — Ground types (14 land + 6 sea), Climates, Attritions. Switching recolours the hex board *and* the 3D terrain *and* the minimap; legend follows.
- **Region borders, Roads, Rivers, Trade routes** — edge bitmask ribbons. On the hex board they sit on the relief; on terrain they are re-draped onto the heightfield with terrain-specific widths (subdivided ribbons follow the slopes).
- **Settlements & ports** — 3D pins + clickable labels from connected town-slot clusters (201 settlements + 32 ports).
- **Areas of interest** — 30 painted areas (markers, labels, descriptions; duplicate AOI names merged).
- **Minimap** — painted live from the hex data with the active palette; camera footprint polygon, target crosshair and selected-region dot; click or drag to jump (works in all three modes).

**Inspection & navigation**
- **Hover tooltip** — region, ground type, climate, col/row and elevation.
- **Click-to-inspect** — region card (province, capital/playable tags, key, colour, centroid, hex count) + hex card (ground, climate, attrition, networks, town slot, restrictions, flags, elevation, AOI description).
- **Search & fly-to** — regions, settlements, ports and AOIs, matching names *and* provinces (`anding` → 8 hits incl. the Anding province regions); `Enter` / click flies the camera there and selects it. `/` focuses search.
- **Top view / Reset view** with smooth camera tweens; collision-culled HTML labels (ports appear when zoomed in); analytic picking with height-aware refinement (no raycasting against 6M triangles).

## Screenshots

| Textured terrain — top view | Textured terrain + vegetation — Chengdu close-up (selected region highlighted) |
|---|---|
| ![Terrain top](docs/screenshots/terrain-top.png) | ![Terrain close](docs/screenshots/terrain-close.png) |
| **Forest close-up — 112k instanced trees from the game's tree list** | **Layer-colour surface + Climates on the 3D terrain** |
| ![Trees](docs/screenshots/trees.png) | ![Terrain layers](docs/screenshots/terrain-layers.png) |
| **Seasonal snow — winter coverage on the 3D terrain (top view)** | **Seasonal trees — Luoyang: summer → spring → autumn → winter** |
| ![Winter top](docs/screenshots/winter-top.png) | ![Seasons](docs/screenshots/seasons.png) |
| **Hex board overview** | |
| ![Hex overview](docs/screenshots/overview.png) | |
| **Hover tooltip (with elevation)** | **Click-to-inspect region + hex** |
| ![Hover](docs/screenshots/hover.png) | ![Selected](docs/screenshots/selected.png) |
| **Climates base style (hex board)** | **Search &amp; province match** |
| ![Climates](docs/screenshots/climates.png) | ![Search](docs/screenshots/search.png) |
| **Fly-to result (Anding → Canluan)** | |
| ![Fly-to](docs/screenshots/flyto.png) | |

*(The illustrated paper-map mode is intentionally not screenshotted — that raster is Creative Assembly's art; it stays on your machine with your bundle.)*

---

## Quick start

Requirements: **Node.js ≥ 22.18** (tested on Node 25, which runs the builder's TypeScript directly) and a WebGL2 browser.

### 1. Build a bundle from your game (one-time)

You need a 3K `map.hex`. The [CAIME / Campaign Map Toolkit](https://github.com/TW-Campaign-Map-Modding-Team/CampaignMapToolkit) team publishes a ready-made 3K template (892×702, all layers):

```bash
mkdir -p ~/.local/share/tk-master/maps/src/3k_dlc07_main_map
curl -L https://raw.githubusercontent.com/TW-Campaign-Map-Modding-Team/CampaignMapToolkit/main/Templates/3k_dlc07_main_map/map.hex \
  -o ~/.local/share/tk-master/maps/src/3k_dlc07_main_map/map.hex
```

Optional illustrated-map rasters (from your own install, via RPFM — `files.extract`):

| Raster | Where it lives in the game | Convert for the bundle |
|---|---|---|
| Overlay (paper map) | `data.pack` → `campaign_maps/3k_dlc07_main_map/3k_overlay_map.dds` | `magick 3k_overlay_map.dds -resize 1920x1512 -quality 82 overlay.webp` |
| Minimap | `fast.pack` → `campaign_maps/3k_main_map/3k_main_minimap.png` | `magick 3k_main_minimap.png -resize 768x -quality 82 minimap.webp` |

**Optional 3D terrain** (adds the Terrain 3D base map) — extract from `terrain.pack`:

```
terrain/campaigns/3k_dlc07_main_map/global_meshes/  → land_mesh_*.rigid_model_v2 + sea_mesh_*.rigid_model_v2  (295 files)
terrain/campaigns/3k_dlc07_main_map/models/         → river_*.wsmodel.rigid_model_v2                           (24 files)
terrain/campaigns/3k_dlc07_main_map/global_map/     → global_blend.dds + texture_arrays.xml                    (for textures)
terrain/textures/campaign/default/                  → the contents (arid/, cold/, … 331 DDS; 32 base colours used)
```

**Optional vegetation** (trees, rocks, farm foliage — shown on the textured terrain):

```
fast.pack    → campaign_maps/3k_main_map/display/trees/trees.campaign_tree_list
fast.pack    → rigidmodels/campaign/vegetation/**.rigid_model_v2  +  rigidmodels/campaign/rocks/**.rigid_model_v2
models.pack  → rigidmodels/campaign/vegetation/rocks_shrubs_scree/*.rigid_model_v2
models.pack  → rigidmodels/campaign/vegetation/textures/*.dds  +  rigidmodels/campaign/rocks/general/textures/*.dds
```

Extract the terrain files to e.g. `~/.local/share/tk-master/work/terrain/3k_dlc07_main_map/`
(`global_meshes/`, `models/`, `global_map/` and `textures/` = the contents of `campaign/default/`) and the
vegetation files (all packs merged, paths preserved) to `~/.local/share/tk-master/work/terrain/veg/`.
Only `*.rigid_model_v2`, `global_blend.dds`, `texture_arrays.xml`, the base-colour / normal-roughness-occlusion
`.dds` files listed there, `snow/*_snowmask.dds`, `snow/campaign_snow_base_colour.dds`,
`medium_detail_map_colour.dds` and `trees.campaign_tree_list` are read; `.compressed_map`, `.wsmodel`,
`height_patches/` and the blank `near_detail_map_colour.dds` are ignored. Extra season-suffixed
`*_<season>_base_colour.dds` textures next to the base colours become seasonal vegetation atlases.
Texture conversion needs **ImageMagick** (`magick`) on the build machine.

Names, colours, provinces and AOI titles come from the game database through **RPFM 5.3.4** (the Flatpak build works on CPUs without GFNI):

```bash
# in one terminal: keep the RPFM headless server running
flatpak run --command=rpfm_server io.github.frodo45127.rpfm
```

Then, from the repo:

```bash
npm install
npm run bundle:3k -- \
  --hex ~/.local/share/tk-master/maps/src/3k_dlc07_main_map/map.hex \
  --out ~/.local/share/tk-master/maps/3k_dlc07_main_map \
  --overlay ~/.local/share/tk-master/maps/src/3k_dlc07_main_map/overlay.webp \
  --minimap ~/.local/share/tk-master/maps/src/3k_dlc07_main_map/minimap.webp \
  --terrain ~/.local/share/tk-master/work/terrain/3k_dlc07_main_map/global_meshes \
  --terrain ~/.local/share/tk-master/work/terrain/3k_dlc07_main_map/models \
  --terrain-blend ~/.local/share/tk-master/work/terrain/3k_dlc07_main_map/global_map \
  --terrain-textures ~/.local/share/tk-master/work/terrain/3k_dlc07_main_map/textures \
  --trees ~/.local/share/tk-master/work/map_research/fast/campaign_maps/3k_main_map/display/trees/trees.campaign_tree_list \
  --vegetation ~/.local/share/tk-master/work/terrain/veg \
  --title "Total War: THREE KINGDOMS — China Campaign Map"
```

Output seen on our run:

```
Bundle written to ~/.local/share/tk-master/maps/3k_dlc07_main_map
  manifest.json       18.9 KB
  hexes.bin           9172.7 KB
  regions.json        81.3 KB  (279 regions)
  settlements.json    33.6 KB  (201 settlements, 32 ports)
  aois.json           7.0 KB   (30 AOIs)
  raster/overlay.webp
  raster/minimap.webp
  terrain/meshes.bin  80701.6 KB  (319 meshes, 3,854,736 verts, 6,060,175 tris)
  terrain/heights.bin 1223.0 KB  (892×702 elevation raster)
  terrain/textures/albedo.bin   32768.0 KB  (32 layers × 512px RGBA, 28 used)
  terrain/textures/blend.bin    9784.1 KB  (3568×2808 layer indices, 4 texels/cell)
  terrain/textures/material.bin 32768.0 KB  (32 layers × 512px normal XY + roughness + occlusion)
  terrain/textures/snow.bin     14932.2 KB  (6 seasonal 1784×1404 masks + 256px snow albedo)
  terrain/textures/detail.bin   256.0 KB  (512px R8 macro tile, repeat 48 world units)
  vegetation/models.bin     215.2 KB  (51 types, 7,482 verts)
  vegetation/instances.bin  1755.0 KB  (112,319 instances: 105,178 trees, 6,917 rocks/shrubs, 224 foliage)
  vegetation/tex/*.webp     12 textures (7 base + 5 seasonal atlases)
```

`--no-rpfm` builds offline with fallback names / generated region colours. `--rpfm ws://…` points at
another RPFM server. `--terrain <dir>` is repeatable and optional; `--terrain-height-scale <n>`
(vertical exaggeration, default `0.7` viewer units per world height unit) tunes the 3D relief.
`--terrain-blend <dir>` + `--terrain-textures <dir>` add the game terrain textures (optional) —
base colour, plus material maps, seasonal snow and the detail tile whenever the corresponding DDS
files are present. `--terrain-texture-size <n>` (default 512) and `--terrain-texture-repeat <n>`
(default 12 world units per texture repeat; detail repeats at 4×) tune them. `--trees <file>` +
`--vegetation <dir>` add the tree/rock scatter (`--tree-lod <n>` default 2, `--tree-scale <n>`
default 1.6, `--tree-texture-size <n>` default 512); they require `--terrain`. The whole bundle is
~180 MB locally (never committed).

### 2. Run the viewer

```bash
npm run dev
# → http://127.0.0.1:5173/  (serves /maps/* from ~/.local/share/tk-master/maps)
```

The bundle URL can be overridden: `/?bundle=/maps/3k_dlc07_main_map/`. Set `TK_MAP_BUNDLES_DIR` to serve bundles from another directory.

Production build & preview:

```bash
npm run build      # typecheck + vite build → packages/map-view/dist
npm run preview    # http://127.0.0.1:4173 (same /maps middleware)
```

---

## Architecture: data ⟷ visualization

```
CAIME map.hex ─┐
RPFM tables ───┼─►  packages/map-builder  ──►  MapBundle (static)  ──►  packages/map-view (three.js)
rasters ───────┤    (knows 3K formats)         manifest.json            (knows only the bundle)
terrain.pack ──┘    RMV2 terrain + rivers      hexes.bin, *.json          layer library by manifest,
                                               raster/*, terrain/*        no 3K logic anywhere
```

### `packages/map-builder` — the data side

- `src/maphex.ts` — binary decoder for CAIME's `map.hex` (minor 0x13 + documented variants): regions, AOIs, ground types, climates, attritions, flags, six-direction road/river/trade/border masks, town slots, restrictions, plus a derived `relief` hint.
- `src/rpfm.ts` — tiny Node WebSocket JSON-RPC client (global `WebSocket`, no deps) for `rpfm_server`: selects `three_kingdoms`, paginates `table.rows`.
- Pulls from the game DB: `db/regions_tables` (colours), `db/region_to_province_junctions_tables`, `db/campaign_map_regions_tables`, `db/campaign_map_areas_of_interest_tables`, and the Loc tables `text/db/regions__`, `provinces__`, `campaign_areas_of_interest__`.
- Computes settlements by connected-component clustering of town-slot hexes (`slot 0` = main settlement, `slot 1` = port): **201 settlements + 32 ports**.
- `src/rmv2.ts` — reader for `.rigid_model_v2` terrain geometry (v7/v8): `TerrainTileMaterial` (id 101, Position16 vertices) for `land_mesh_*` / `sea_mesh_*`, and `WeightedMaterial` (vertex format 13 = CustomTerrain2) with pivot for `river_*.wsmodel` surfaces.
- `src/terrain.ts` — terrain pipeline: loads 319 meshes, quantizes them into **`terrain/meshes.bin`** (u16 grid positions, i8 display-space normals, u16 indices; 78.8 MiB), computes **`terrain/heights.bin`** (per-hex visible surface height, river cut-outs interpolated from neighbours; 1.2 MB), detects sea level from the sea meshes (−1.03) and emits `manifest.terrain`.
- `src/vegetation.ts` — parses `trees.campaign_tree_list` (52 type blocks, 112k instances), matches block names to `.rigid_model_v2` tree/rock models (season/variant-insensitive token signatures), extracts the requested LOD (Static + Sway vertex layouts, pivot baked), resolves base-colour textures, discovers seasonal `*_<season>_base_colour.dds` atlases, and writes **`vegetation/models.bin`** (`TKVG` v1: 51 types, 7,482 verts, 215 KB), **`vegetation/instances.bin`** (`TKVI` v1: 112,319 records, 1.76 MB) and 12 alpha WebP textures (7 base + 5 seasonal overrides, ~0.6 MB).
- `src/terrain-textures.ts` — parses `texture_arrays.xml` + 16-bit `global_blend.dds` (low byte = texture layer 0..31, high byte = climate), majority-downsamples the blend map to **`terrain/textures/blend.bin`** (3568 × 2808 R8, 4 texels/cell) and decodes the 32 base-colour DDS textures via ImageMagick into **`terrain/textures/albedo.bin`** (32 × 512² RGBA8 sRGB texture array, 32 MiB). Also repacks the 32 `normal_roughness_occlusion` maps (DXT5nm G/A → XY, R → roughness, B → occlusion) into **`material.bin`** (`TKNM`: 32 MiB), resamples six seasonal snowmask DDS into **`snow.bin`** (`TKSN`: 1784 × 1404 R8 masks + 256² snow albedo, 14.6 MB) and centres `medium_detail_map_colour.dds` into **`detail.bin`** (`TKDT`: 512² R8, 256 KB). Runs in ≈ 5.6 s.
- Writes the bundle: `manifest.json` (grid + layer definitions + palettes), `hexes.bin` (9.2 MB SoA), JSON files, optional rasters & terrain. Terrain build takes ≈ 2.3 s for 295 + 24 meshes.
- Run directly with Node's native TypeScript: `node packages/map-builder/src/index.ts --help`. `tsc --noEmit` clean.

### `packages/map-view` — the visualization side

- `bundle.ts` — fetches manifest, typed arrays from `hexes.bin` (zero-copy views) and `elevation` from `terrain/heights.bin`.
- `hexmath.ts` — flat-top odd-q hex math, continuous rectangular grid mapping (`gridToWorldX/Z`, `worldToGridX/Z`), picking, edge-mask popcount.
- `hexboard.ts` — `InstancedMesh` of 626k hex prisms; per-instance height from relief, per-layer instance colours (linear LUT), selected-region warm highlight.
- `edges.ts` — builds ribbon geometry from edge bitmasks (borders along shared hex edges; roads/rivers/trade as centre → midpoint → centre networks); configurable width & subdivision; flat hex-board version and (lazily) wider terrain-drapable version.
- `vegetation.ts` — decodes `vegetation/models.bin` / `instances.bin` into 51 `InstancedMesh`es (alpha-cutout leaf materials, sampled textures with `flipY = false`, world → viewer placement, variant yaw + deterministic jitter); `setVegetationSeason` remaps each mesh to its seasonal atlas; visibility follows Terrain 3D mode, the `vegetation` layer toggle and the 1500-unit zoom threshold.
- `terrain.ts` — decodes `terrain/meshes.bin` into 319 `BufferGeometry` chunks (land / sea / river materials, frustum culling), loads `albedo.bin` as a WebGL2 `DataArrayTexture` and `blend.bin` as an R8 nearest `DataTexture`, plus optional `material.bin` (linear RGBA `DataArrayTexture`), `snow.bin` (six R8 mask `DataTexture`s + sRGB snow albedo) and `detail.bin` (R8 repeat tile). Injects the textured-terrain shader into a `MeshStandardMaterial` (`sampler2DArray` lookup per grid texel, planar world-space UVs, detail overlay, seasonal snow blend, world-space TBN normal perturbation, roughness/occlusion modulation); exposes `setTerrainSeason`, `setTerrainNormalMaps`, `setTerrainDetail`. Also handles the palette surface, selection highlight masks and water colours.
- `elevation.ts` — bilinear sampling of the heightfield, world height ↔ viewer Y.
- `points.ts` — instanced 3D pins (cones for settlements/ports, octahedra for AOIs), re-placed per mode (hex relief or terrain heightfield).
- `labels.ts` — HTML labels projected per camera change, priority-sorted and collision-culled; ports appear when zoomed in; duplicate AOI names removed.
- `minimap.ts` — paints the hex data to an offscreen `ImageData` with the active palette, draws camera footprint/target/selection, handles jump/drag.
- `viewer.ts` — scene/camera/OrbitControls/lights, manifest layer construction, lazy terrain loading, mode switching (hex / terrain / paper) with clear-colour water gaps, overlay draping, selection, camera tweens, height-aware hover picking, resize, render loop; season + normal-map + detail state forwarded to the terrain material and vegetation.
- `main.ts` — panels (base styles, overlays, base map switch, terrain surface switch, season selector, normal &amp; detail toggles, legend), search index + keyboard navigation, inspector &amp; tooltip rendering, URL `?bundle=` handling.

**Bundle contract:** [docs/bundle-format.md](docs/bundle-format.md) and [schema/map-bundle.schema.json](schema/map-bundle.schema.json).

---

## Verified on this machine

Manjaro Linux (kernel 6.18) · i9-9900KF · 32 GB · RTX 2080 Ti · Node 25.2 · Chromium via Playwright (ANGLE OpenGL, 60 fps) · bundle built from the CAIME 3K template + live 3K DB via RPFM 5.3.4 Flatpak + `terrain.pack` meshes.

- **Bundle**: 626,184 hexes; 279 regions (202 land / 77 sea); 30 AOIs; 201 settlements + 32 ports; 3D terrain **319 meshes** (170 land · 125 sea · 24 river) = **3,854,736 vertices / 6,060,175 triangles**; `terrain/meshes.bin` 78.8 MiB, `terrain/heights.bin` 1.2 MB (892 × 702, 19,339 river cut-out cells interpolated); terrain height range −4.13 … +11.21 world units (sea level −1.03); terrain textures **32 base-colour layers** (512² RGBA array, 28 used by the blend map) + **3568 × 2808** layer-index blend raster (4 texels/cell) + **32 material layers** (512² RGBA: normal XY, roughness, occlusion; 32 MiB) + **6 snow masks** (1784 × 1404 R8, 14.6 MB with 256² snow albedo) + **512² detail tile**; vegetation **112,319 instances** (105,178 trees · 6,917 rocks/shrubs · 224 foliage) over **51 model types** (7,482 vertices at LOD 2, **14.69M triangles**, 12 alpha WebP textures incl. 5 seasonal atlases); bundle **180 MB** on disk.
- **Calibration** (world → hex cells `gx = 1.5·x`, `gz = 1.5·z`): terrain vertex heights correlate with the game's own `camera_heightmap.png` at **r = 0.928**; land/sea classification agrees with the `map.hex` flags for **91 %** of vertices (residuals sit on the coastline). Terrain covers grid cells `0..892.65 × 0..703` — the full 892 × 702 map.
- **Viewer**: hex board loads in **0.8 s**; Terrain 3D + vegetation (meshes + elevation + 90 MB textures/material/snow/detail + scatter) loads lazily on first click in **1.2 s** in the production build (cached afterwards, ~0.1 s re-entry); **60 fps** on the hex overview, textured terrain overview, terrain top view, all six season switches, normal/detail toggles, textured terrain fly-to with trees, forest close-up (all 14.7M vegetation triangles in view), Luoyang autumn close-up and after switching back; **0 console errors**.
- **Interactions driven end-to-end in production build (`vite preview`)**: hover tooltip (`Linyuan · Hilly light forest · Subtropical climate · elev 4.0`), click-select with elevation, Climates layer on hex board and on the terrain's Layer-colours surface, Terrain surface switch Textures ↔ Layer colours, **Season** selector (`Default → Spring → Summer → Autumn → Harvest → Winter`: snow line moves from Tibetan peaks to northern China and trees shift summer green → spring blossom → autumn orange → winter bare), **Normal &amp; roughness** and **Detail overlay** toggles, search `anding` → 8 hits → fly to `Canluan` (Anding province), keyboard `chengdu` + Enter → `Chengdu` (Shu province) on textured terrain with trees, warm highlighted region and draped rivers/roads/borders, forest tooltip over the trees (`Chengdu · Grassland · Cold climate · col 177, row 379 · elev 3.6`), Trees &amp; rocks toggle, terrain top view, mode round-trip hex → terrain → hex → paper → terrain (cached), minimap footprint in all modes.
- **Production build**: 638 KB JS (163 KB gzip) + 11.4 KB CSS, zero runtime dependencies beyond three.js.

---

## Roadmap

- **v0.2 — real terrain**: terrain meshes (`TKTR`), elevation raster (`TKHG`), river surfaces, draped overlays, lazy loader.
- **v0.3 — terrain textures**: `global_blend.dds` + 32 base-colour layers (`TKTA`/`TKTB`), textured shader with per-texel layer selection, Terrain surface switch, water palette, selection highlight.
- **v0.4 — vegetation scatter**: `trees.campaign_tree_list` + 51 `rigid_model_v2` tree/rock models (`TKVG`/`TKVI`), alpha-cutout WebP leaf textures, 112,319 `InstancedMesh` instances with zoom-in visibility and overlay toggle.
- **v0.5 — material maps, seasonal snow &amp; seasonal trees**: 32 packed normal + roughness + occlusion maps (`TKNM`), six seasonal snow masks + snow albedo (`TKSN`), macro detail tile (`TKDT`), world-space TBN normal mapping, roughness/occlusion shading, **Season** selector with 5 seasonal vegetation atlases, normal/detail toggles.

Next:
- **More terrain detail** — `general_rock_scree` / boulder models from `rigidmodels/campaign/rocks`, river/lake props, settlement building models (`models.pack`).
- **More campaign maps** — 3K ships other chapter maps (`3k_dlc04`, `3k_dlc06`, `8p_main_map` in `terrain.pack` / `data.pack`); import via `map_data.esf`.
- **DB enrichment** — faction ownership, resources, buildings, characters from the game database; richer region cards.
- **Pathfinding queries** from `pathfinding.ppd`; live "Map" tab inside [TK Master](https://github.com/teefan/tk-master).

## Notes & credits

- **Game assets stay local.** The builder and viewer code are MIT-licensed; built bundles (hex data, rasters, terrain meshes) are derived from *Total War: THREE KINGDOMS* and must not be committed. `.gitignore` excludes `bundles/`, `packages/map-view/public/maps/` and `*.bin` under local data.
- `map.hex` decoding follows the open [CAIME / Campaign Map Toolkit](https://github.com/TW-Campaign-Map-Modding-Team/CampaignMapToolkit) layout (`MapHexFile.cs`); the 3K template is theirs.
- `.rigid_model_v2` parsing (terrain tile + weighted material layouts, pivot handling) was written from the Blender [RV2 add-on](https://github.com/robert-d-schultz/rmv2_anim_blender_import_export)'s documented parser (`rmv2_format.py`) — no Blender dependency.
- Tables are read through [RPFM](https://github.com/Frodo45127/rpfm) by Frodo45127.
- Prior art for 2D 3K interactive maps: TWDB.io, IMRZ's `twtk-interactive-map`.
- *Total War: THREE KINGDOMS* is © Creative Assembly / SEGA. This project is unofficial and not affiliated with them.

## License

[MIT](LICENSE)
