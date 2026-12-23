# TK Map — Three Kingdoms Atlas

**A data-driven 3D campaign map viewer for *Total War: THREE KINGDOMS*** — built on a clean split between a **map bundle** (data) and a **three.js renderer** (visualization). The renderer has zero game-specific code: it draws whatever the bundle's `manifest.json` tells it to draw.

[![License: MIT](https://img.shields.io/badge/license-MIT-3ddc97.svg)](LICENSE)
[![three.js](https://img.shields.io/badge/three.js-r188-f2c14e.svg)](https://threejs.org/)
[![Node](https://img.shields.io/badge/node-%E2%89%A522.18-5fa04e.svg)](https://nodejs.org/)

![TK Map — overview](docs/screenshots/overview.png)

Works on a real WebGL2 GPU at 60 fps with all 626,184 hexes individually pickable.

## Features (v0.1)

- **Hex board** — 892 × 702 flat-top odd-q hex grid (626,184 instanced hex prisms). Subtle relief from a data-driven relief hint per hex, gaps, lighting, orbit/pan/zoom.
- **Base styles from data** — Ground types (14 land + 6 sea, our cartographic palette), Climates, Attritions. Switching recolours the board **and** the minimap; legend follows.
- **Overlays, straight from the hex bitmasks**
  - Region borders (shared hex edges where two regions meet)
  - Roads, Rivers, Trade routes (centre → shared edge midpoint → neighbour networks)
  - Settlements & ports (3D pins + clickable labels, from connected town-slot clusters)
  - Areas of interest (3D markers + labels; duplicate AOI names are merged to one label)
- **Analytic picking** — hover tooltip (region, ground type, climate, col/row) and click-to-inspect with no raycasting against 600k instances: pointer → ground plane → hex math, refined with the hex's real top height.
- **Region inspector** — region name, province, capital / playable tags, key, colour, centroid, hex count; selected hex details: ground, climate, attrition, edge masks (roads/rivers/trade), town slot, restrictions, flags (sea, beach, cliff, impassable, bridge, town sprawl) and AOI card with description.
- **Search & fly-to** — regions, settlements, ports and AOIs; matches names *and* provinces ("anding" finds the Anding province regions & settlements). `Enter` / click flies the camera there and selects it. `/` focuses search.
- **Illustrated map mode** — if the bundle carries the game's lookup-aligned map raster, toggle to the "paper map" plane; labels, picking and the minimap keep working (rectangular mapping, see [docs/bundle-format.md](docs/bundle-format.md)).
- **Minimap** — painted straight from the hex data with the active palette; live camera footprint polygon, target crosshair, selected-region dot; click or drag to jump.
- **Top view / Reset view** with smooth camera tweens; collision-culled HTML labels (219 placed at overview on this China map, ports appear when zoomed in).
- **~158 KB gzip** production bundle (three.js included), zero runtime dependencies beyond three.js.

| Selected region + hex | Hover tooltip |
|---|---|
| ![Selected](docs/screenshots/selected.png) | ![Hover](docs/screenshots/hover.png) |
| **Search &amp; province match** | **Fly-to result (Anding → Canluan)** |
| ![Search](docs/screenshots/search.png) | ![Fly-to](docs/screenshots/flyto.png) |

*(The paper-map mode is intentionally not screenshotted here — that raster is Creative Assembly's art; it stays on your machine with your bundle.)*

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
| Overlay (paper map) | `data.pack` → `campaign_maps/3k_main_map/3k_overlay_map.dds` | `magick 3k_overlay_map.dds -resize 1920x1512 -quality 82 overlay.webp` |
| Minimap | `fast.pack` → `campaign_maps/3k_main_map/3k_main_minimap.png` | `magick 3k_main_minimap.png -resize 768x -quality 82 minimap.webp` |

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
  --title "Total War: THREE KINGDOMS — China Campaign Map"
```

Output seen on our run:

```
Bundle written to ~/.local/share/tk-master/maps/3k_dlc07_main_map
  manifest.json     8.4 KB
  hexes.bin         9172.7 KB
  regions.json      81.3 KB  (279 regions)
  settlements.json  33.6 KB  (201 settlements, 32 ports)
  aois.json         7.0 KB   (30 AOIs)
  raster/overlay.webp
  raster/minimap.webp
```

`--no-rpfm` builds offline with fallback names / generated region colours. `--rpfm ws://…` points at another RPFM server.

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
rasters ───────┘    (knows 3K formats)         manifest.json            (knows only the bundle)
                                               hexes.bin                layer library by manifest,
                                               regions/settlements/aois  no 3K logic anywhere
                                               raster/*
```

### `packages/map-builder` — the data side

- `src/maphex.ts` — binary decoder for CAIME's `map.hex` (minor 0x13 + the documented variants): regions, AOIs, ground types, climates, attritions, flags, six-direction road/river/trade/border masks, town slots, restrictions, plus a derived `relief` hint.
- `src/rpfm.ts` — tiny Node WebSocket JSON-RPC client (global `WebSocket`, no deps) for `rpfm_server`: selects `three_kingdoms`, paginates `table.rows`.
- Pulls from the game DB: `db/regions_tables` (colours), `db/region_to_province_junctions_tables`, `db/campaign_map_regions_tables`, `db/campaign_map_areas_of_interest_tables`, and the Loc tables `text/db/regions__`, `provinces__`, `campaign_areas_of_interest__` for display names / descriptions.
- Computes settlements by connected-component clustering of town-slot hexes (`slot 0` = main settlement, `slot 1` = port): **201 settlements + 32 ports**.
- Writes the bundle: `manifest.json` (grid + layer definitions + palettes), `hexes.bin` (9.2 MB SoA), JSON files, optional rasters.
- Run directly with Node's native TypeScript: `node packages/map-builder/src/index.ts --help`. `tsc --noEmit` clean.

### `packages/map-view` — the visualization side

- `bundle.ts` — fetches manifest + typed arrays from `hexes.bin` (zero-copy typed views).
- `hexmath.ts` — flat-top odd-q hex math: centres, neighbours (CAIME direction order), world ↔ hex picking, rectangular paper-map mapping, edge-mask popcount.
- `hexboard.ts` — `InstancedMesh` of 626k hex prisms; per-instance height from relief, per-layer instance colours (linear LUT), selected-region warm highlight.
- `edges.ts` — builds flat ribbons from the edge bitmasks: borders along shared hex edges; roads / rivers / trade routes as centre → midpoint → centre networks (deduplicated, draped in Y over relief).
- `points.ts` — instanced 3D pins (cones for settlements/ports, octahedra for AOIs), colours from the manifest.
- `labels.ts` — HTML labels projected per camera change, priority-sorted and collision-culled; port labels appear when zoomed in; duplicates removed.
- `minimap.ts` — paints the hex data to an offscreen `ImageData` with the active palette, draws camera footprint/target/selection, handles jump/drag.
- `viewer.ts` — scene/camera/OrbitControls/lights, manifest layer construction, selection, camera tweens, hover picking, resize, render loop.
- `main.ts` — panels (base styles, overlay toggles, base map switch, legend), search index + keyboard navigation, inspector & tooltip rendering, URL `?bundle=` handling.

**Bundle contract:** [docs/bundle-format.md](docs/bundle-format.md) and [schema/map-bundle.schema.json](schema/map-bundle.schema.json).

---

## Verified on this machine

Manjaro Linux (kernel 6.18) · i9-9900KF · 32 GB · RTX 2080 Ti · Node 25.2 · Chromium via Playwright (ANGLE OpenGL, 60 fps) · bundle built from the CAIME 3K template + the live 3K DB via RPFM 5.3.4 Flatpak.

- Bundle: 626,184 hexes; 279 regions (202 land / 77 sea, 279 matched in `campaign_map_regions`); 30 AOIs with hexes; 201 settlements + 32 ports clustered from town slots; region colours/names for every region from DB+Locs.
- Viewer: loads and renders in **0.8 s**; 60.7 fps measured on the RTX 2080 Ti; 219 visible labels at overview (out of 251 label candidates after collision culling).
- Interactions driven end-to-end in headless Chrome with **zero console errors**: hover tooltip (`Sea Beyond · Sea Ocean · Subtropical`), click-select (`hex 747, 40`), base style switch (Climates), overlay toggle (Trade routes), Illustrated map mode (218 labels reprojected), search `anding` → 8 hits → pick `Canluan` (Anding province), keyboard `linxiang` + Enter → `Linxiang` (Changsha province · capital), Top view, Reset view.
- Production build: 609 KB JS (154 KB gzip) + 10 KB CSS; `vite preview` verified with the same middleware.

---

## Roadmap

Phase 2 — **real terrain** (data already located and sampled):

- 170 `land_mesh_*.rigid_model_v2` + 124 `sea_mesh_*.rigid_model_v2` chunks in `fast.pack/terrain/campaigns/3k_main_map/global_meshes/`; the [Blender RV2 add-on](https://github.com/robert-d-schultz/rmv2_anim_blender_import_export) imports them (RPFM's glTF exporter rejects their material type 101). Pipeline: RPFM extract → Blender headless → GLB → new `terrain-mesh` layer type.
- 331 campaign terrain textures + `global_blend.dds`; biome-colour the terrain from ground/climate layers first, optional textures later.
- `trees.campaign_tree_list` → instanced tree scatter.

Later:

- More campaign maps (`map_data.esf` import, DLC maps).
- Faction ownership / resources / buildings from DB; richer region cards.
- Pathfinding distance queries from `pathfinding.ppd`.
- Live "Map" tab inside [TK Master](https://github.com/teefan/tk-master).

## Notes & credits

- **Game assets stay local.** The builder and viewer code are MIT-licensed; built bundles (hex data, rasters) are derived from *Total War: THREE KINGDOMS* and must not be committed. `.gitignore` already excludes `bundles/` and `packages/map-view/public/maps/`.
- `map.hex` decoding follows the open [CAIME / Campaign Map Toolkit](https://github.com/TW-Campaign-Map-Modding-Team/CampaignMapToolkit) layout (`MapHexFile.cs`); the 3K template is theirs.
- Tables are read through [RPFM](https://github.com/Frodo45127/rpfm) by Frodo45127.
- Prior art for 2D 3K interactive maps: TWDB.io, IMRZ's `twtk-interactive-map`.
- *Total War: THREE KINGDOMS* is © Creative Assembly / SEGA. This project is unofficial and not affiliated with them.

## License

[MIT](LICENSE)
