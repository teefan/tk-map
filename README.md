# TK Map — Three Kingdoms Atlas

**A data-driven 3D campaign map viewer for *Total War: THREE KINGDOMS*** — built on a clean split between a **map bundle** (data) and a **three.js renderer** (visualization). The renderer has zero game-specific code: it draws whatever the bundle's `manifest.json` tells it to draw.

[![License: MIT](https://img.shields.io/badge/license-MIT-3ddc97.svg)](LICENSE)
[![three.js](https://img.shields.io/badge/three.js-r188-f2c14e.svg)](https://threejs.org/)
[![Node](https://img.shields.io/badge/node-%E2%89%A522.18-5fa04e.svg)](https://nodejs.org/)

![TK Map — real 3D campaign terrain](docs/screenshots/terrain.png)

Works on a real WebGL2 GPU at 60 fps with all 626,184 hexes pickable **and** the game's real 3D terrain
(319 meshes · 3.85M vertices · 6.06M triangles) coloured live from the hex data layers.

## Features (v0.2)

**Three base maps from the same bundle**
- **Hex board** — 892 × 702 flat-top odd-q hex grid (626,184 instanced hex prisms), relief hint per hex, gaps, lighting, orbit/pan/zoom.
- **Terrain 3D** — the actual campaign terrain meshes (`land_mesh_*` + `sea_mesh_*` tiles + 24 `river_*` water surfaces) loaded lazily on first click (~0.6 s), shaded with baked normals. Every vertex is coloured from the active categorical hex layer (ground types / climates / attritions) by its hex cell, and region selection highlights the terrain. Real elevation is sampled from an 892 × 702 heightfield for elevation read-outs, draped overlays, pins/labels, fly-to targets and ray picking.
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

| Terrain — top view | Terrain — Chengdu close-up (draped rivers/roads/borders) |
|---|---|
| ![Terrain top](docs/screenshots/terrain-top.png) | ![Terrain close](docs/screenshots/terrain-close.png) |
| **Climates layer on the 3D terrain** | **Hex board overview** |
| ![Terrain climates](docs/screenshots/terrain-climate.png) | ![Hex overview](docs/screenshots/overview.png) |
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
```

Extract those files (RPFM GUI or `files.extract`) to e.g. `~/.local/share/tk-master/work/terrain/3k_dlc07_main_map/global_meshes/`
and `…/models/` (only `*.rigid_model_v2` is read; `.compressed_map`, `.wsmodel` and `height_patches/` are ignored).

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
  --title "Total War: THREE KINGDOMS — China Campaign Map"
```

Output seen on our run:

```
Bundle written to ~/.local/share/tk-master/maps/3k_dlc07_main_map
  manifest.json       8.9 KB
  hexes.bin           9172.7 KB
  regions.json        81.3 KB  (279 regions)
  settlements.json    33.6 KB  (201 settlements, 32 ports)
  aois.json           7.0 KB   (30 AOIs)
  raster/overlay.webp
  raster/minimap.webp
  terrain/meshes.bin  80701.6 KB  (319 meshes, 3,854,736 verts, 6,060,175 tris)
  terrain/heights.bin 1223.0 KB  (892×702 elevation raster)
```

`--no-rpfm` builds offline with fallback names / generated region colours. `--rpfm ws://…` points at
another RPFM server. `--terrain <dir>` is repeatable and optional; `--terrain-height-scale <n>`
(vertical exaggeration, default `0.7` viewer units per world height unit) tunes the 3D relief.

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
- Writes the bundle: `manifest.json` (grid + layer definitions + palettes), `hexes.bin` (9.2 MB SoA), JSON files, optional rasters & terrain. Terrain build takes ≈ 2.3 s for 295 + 24 meshes.
- Run directly with Node's native TypeScript: `node packages/map-builder/src/index.ts --help`. `tsc --noEmit` clean.

### `packages/map-view` — the visualization side

- `bundle.ts` — fetches manifest, typed arrays from `hexes.bin` (zero-copy views) and `elevation` from `terrain/heights.bin`.
- `hexmath.ts` — flat-top odd-q hex math, continuous rectangular grid mapping (`gridToWorldX/Z`, `worldToGridX/Z`), picking, edge-mask popcount.
- `hexboard.ts` — `InstancedMesh` of 626k hex prisms; per-instance height from relief, per-layer instance colours (linear LUT), selected-region warm highlight.
- `edges.ts` — builds ribbon geometry from edge bitmasks (borders along shared hex edges; roads/rivers/trade as centre → midpoint → centre networks); configurable width & subdivision; flat hex-board version and (lazily) wider terrain-drapable version.
- `terrain.ts` — decodes `terrain/meshes.bin` into 319 `BufferGeometry` chunks (land / sea / river materials, frustum culling, per-vertex colours) and recolours vertices from the active hex layer + selected region.
- `elevation.ts` — bilinear sampling of the heightfield, world height ↔ viewer Y.
- `points.ts` — instanced 3D pins (cones for settlements/ports, octahedra for AOIs), re-placed per mode (hex relief or terrain heightfield).
- `labels.ts` — HTML labels projected per camera change, priority-sorted and collision-culled; ports appear when zoomed in; duplicate AOI names removed.
- `minimap.ts` — paints the hex data to an offscreen `ImageData` with the active palette, draws camera footprint/target/selection, handles jump/drag.
- `viewer.ts` — scene/camera/OrbitControls/lights, manifest layer construction, lazy terrain loading, mode switching (hex / terrain / paper) with clear-colour water gaps, overlay draping, selection, camera tweens, height-aware hover picking, resize, render loop.
- `main.ts` — panels (base styles, overlays, base map switch, legend), search index + keyboard navigation, inspector & tooltip rendering, URL `?bundle=` handling.

**Bundle contract:** [docs/bundle-format.md](docs/bundle-format.md) and [schema/map-bundle.schema.json](schema/map-bundle.schema.json).

---

## Verified on this machine

Manjaro Linux (kernel 6.18) · i9-9900KF · 32 GB · RTX 2080 Ti · Node 25.2 · Chromium via Playwright (ANGLE OpenGL, 60 fps) · bundle built from the CAIME 3K template + live 3K DB via RPFM 5.3.4 Flatpak + `terrain.pack` meshes.

- **Bundle**: 626,184 hexes; 279 regions (202 land / 77 sea); 30 AOIs; 201 settlements + 32 ports; 3D terrain **319 meshes** (170 land · 125 sea · 24 river) = **3,854,736 vertices / 6,060,175 triangles**; `terrain/meshes.bin` 78.8 MiB, `terrain/heights.bin` 1.2 MB (892 × 702, 19,339 river cut-out cells interpolated); terrain height range −4.13 … +11.21 world units (sea level −1.03).
- **Calibration** (world → hex cells `gx = 1.5·x`, `gz = 1.5·z`): terrain vertex heights correlate with the game's own `camera_heightmap.png` at **r = 0.928**; land/sea classification agrees with the `map.hex` flags for **91 %** of vertices (residuals sit on the coastline). Terrain covers grid cells `0..892.65 × 0..703` — the full 892 × 702 map.
- **Viewer**: hex board loads in **0.8 s**; Terrain 3D loads lazily on first click in **0.64 s** (cached afterwards); **60 fps** on the hex overview, terrain overview, terrain top view, terrain fly-to and after switching back; **0 console errors**.
- **Interactions driven end-to-end in production build (`vite preview`)**: hover tooltip (`Linyuan · Hilly light forest · Subtropical climate · elev 4.0`), click-select (`hex 367, 329` + region card + elevation), Climates layer on hex board and terrain, search `anding` → 8 hits → fly to `Canluan` (Anding province), keyboard `chengdu` + Enter → `Chengdu` (Shu province) on terrain with draped roads/rivers/borders and region highlight, terrain top view, mode round-trip hex → terrain → hex → paper → terrain (cached), minimap footprint in all modes.
- **Production build**: 620 KB JS (158 KB gzip) + 10.3 KB CSS, zero runtime dependencies beyond three.js.

---

## Roadmap

Phase 2 — real terrain — shipped in **v0.2** (terrain meshes, elevation raster, draped overlays, lazy loader, schema + docs).

Next:
- **Terrain textures** — `terrain.pack` ships 331 campaign terrain textures + `global_blend.dds` + `tile_list.bin` / `texture_arrays.xml`; blend them over the palette colouring for photoreal terrain.
- **Tree scatter** — `fast.pack` → `campaign_maps/3k_main_map/display/trees/trees.campaign_tree_list`.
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
