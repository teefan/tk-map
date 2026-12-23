# TK Map — Three Kingdoms Atlas

**A data-driven 3D campaign map viewer for *Total War: THREE KINGDOMS*** — built on a clean split between a **map bundle** (data) and a **three.js renderer** (visualization). The renderer has zero game-specific code: it draws whatever the bundle's `manifest.json` tells it to draw.

[![License: MIT](https://img.shields.io/badge/license-MIT-3ddc97.svg)](LICENSE)
[![three.js](https://img.shields.io/badge/three.js-r188-f2c14e.svg)](https://threejs.org/)
[![Node](https://img.shields.io/badge/node-%E2%89%A522.18-5fa04e.svg)](https://nodejs.org/)

![TK Map — 3D campaign settlements, terrain and vegetation](docs/screenshots/settlements.png)

Works on a real WebGL2 GPU with all 626,184 hexes pickable **and** the game's real 3D campaign
terrain (319 meshes · 3.85M vertices · 6.06M triangles) — textured with the game's own base-colour
terrain layers via `global_blend.dds`, normal/roughness/occlusion maps, seasonal snow masks,
112,319 season-aware trees, **3D walled cities, ports & resource settlements assembled from the
game's BMD prefab layouts — including palaces, markets, workshops & harbours placed on the
layouts' slot anchors, generic empty-slot filler props on unoccupied anchors and gate-pass
gatehouses** — 34 starting factions and 86 historical characters read straight from the game's
campaign startpos.

## Features (v0.9.0)

**Three base maps from the same bundle**
- **Hex board** — 892 × 702 flat-top odd-q hex grid (626,184 instanced hex prisms), relief hint per hex, gaps, lighting, orbit/pan/zoom.
- **Terrain 3D** — the actual campaign terrain meshes (`land_mesh_*` + `sea_mesh_*` tiles + 24 `river_*` water surfaces) loaded lazily on first click (~1.1 s), shaded with baked normals. Real elevation is sampled from an 892 × 702 heightfield for elevation read-outs, draped overlays, pins/labels, fly-to targets and ray picking.
  - **Textured surface (v0.3)** — the game's 32 base-colour terrain textures (albedo texture array) selected per ¼-hex texel by the game's own `global_blend.dds` layer-index raster (4 texels per hex cell, 3568 × 2808), world-space projected in a custom shader: sand in the Gobi, steppe in the north, farms in the Yellow River plain, lush forest in the south, rocky mountains. Water keeps the physical ground-type palette; regions highlight with a warm spotlight when selected.
  - **Normal, roughness &amp; occlusion maps (new in v0.5)** — the game's 32 `normal_roughness_occlusion` maps repacked into a 512² RGBA texture array (normal XY, roughness, occlusion), aligned layer-for-layer with the albedo array. The land shader applies tangent-space normal mapping in a world-space TBN frame, multiplies roughness and modulates indirect light with occlusion; toggle **Normal &amp; roughness** in the Terrain surface panel.
  - **Seasonal snow &amp; seasonal trees (new in v0.5)** — six real snow-coverage masks (**default, spring, summer, autumn, harvest, winter**, 1784 × 1404 at 2 texels/cell) blended with the game's snow base-colour texture, plus season-aware vegetation atlases (spring blossom, autumn foliage, winter bare trees, summer firs). The **Season** selector changes both the snow line and the forest canopy: Luoyang flips from summer green to spring yellow-green, autumn orange and snow-covered winter.
  - **Macro detail overlay (new in v0.5)** — a 512² tile from the game's `medium_detail_map_colour.dds` repeated every 48 world units to break up tiling in close-ups; toggle **Detail overlay**.
  - **Layer colours surface** — one click switches the terrain back to per-vertex palette colouring from the active categorical layer (ground types / climates / attritions / starting factions), exactly like the hex board.
  - **Trees, bamboo, rocks &amp; farm foliage (v0.4, seasonal v0.5)** — **112,319 instanced vegetation models** (105,178 trees · 6,917 rocks/shrubs · 224 foliage) parsed from the game's `trees.campaign_tree_list`: 51 real `.rigid_model_v2` tree/rock models (7,482 vertices at LOD 2, 14.69M triangles) with alpha-cutout leaf-card textures (7 base + 5 seasonal WebP atlases), placed on the terrain by their listed world positions, yaw-varied and toggled by the **Trees &amp; rocks** overlay. Instances are rendered at **0.4×** world scale to match the 0.4× settlement models (tree tops stay below the city walls instead of hiding them); they fade in automatically when you zoom in (camera distance &lt; 1500) so overview views stay clean, and are hidden outside Terrain 3D.
  - **3D settlements (v0.7, extended v0.8, fixed v0.8.1, extended v0.9)** — **real campaign settlement models** assembled from the game's FASTBIN0 `.bmd` prefab layouts: 201 resolved prefabs → **200 settlements** placed on the terrain (walled cities with walls, corner towers, gatehouses, stairs, platforms, banners, lanterns, scaffolds &amp; cranes; coastal port layouts; resource farms, mines, lumber yards, salt pans, horse pastures, fishing ports and trading posts; Nanman huts/halls supplement; gate-pass gatehouses). **62,893 instances · 228 models / 366 material parts · 3.07M triangles · 19 textures** (stone, plaster, roof tiles, wood, props, rocks, trees) selected per settlement level/building tier from the DB display tables (`settlement_level_5;building_level_3` etc.) and rotated by the game's settlement rotation table (layout, corner and slot-anchor matrices converted from the BMD row-vector convention to viewer column-vector space, so every rotated city corner attaches correctly). Lazy-loaded with the terrain, placed at each settlement's terrain elevation, toggled by the **Settlement models** overlay and shown within 1800 camera units.
  - **District & port buildings on slot anchors (new in v0.8)** — every built district / port building in the startpos is placed on its layout's **BMD trailer slot anchor**: **176 buildings** (palaces &amp; magistrate offices, artisan workshops, labour housing, markets, inns, schools, temples, military security &amp; conscription offices, blacksmiths, residential housing, rural administration, Nanman huts &amp; halls, harbour buildings + 7 default Nanman palaces) across 67 settlements, adding **13,958 instances · 627,736 triangles**. Building levels are mapped to campaign slot groups (`building_levels_campaign_building_slot_groups`: `campaign_metal_default`, `campaign_water_default`, `campaign_earth_palace`, `campaign_water_port` …), slot ordinals follow startpos slot order, and settlement-level bitmasks in the anchors pick the small-town placement (levels 1-3) or the walled/terrace placement (levels 4-10; ports 1-10). Prefabs come from the display-building tables with their export-stage `bmd_export_types` (faction variants such as Zhao/Yuan/Gongsun palaces and Nanman buildings, abandoned jetties, harbours), composed with the anchor transform and the settlement yaw. Building prefabs are drawn in the same instanced pass (models.bin 856 KB, instances.bin 3.44 MB).
  - **Empty-slot filler props (new in v0.9)** — unoccupied active layout anchors in the five element default slot groups (`campaign_earth/metal/water/wood/fire_default`) are filled with the game's generic `empty_slot_<v>.bmd` prefabs, looked up from `campaign_settlement_display_buildings` variants (`3k_main_building_model_generic_slots_empty_city_<level>_v1..10` for main cities, `…dlc06…_nanman` for Nanman): **884 anchors filled · 9,229 instances · 591,887 triangles** across the city layouts. A deterministic hash picks a variant per anchor with cyclic fallback when a variant has no normal-state instances at that level; the display row's `settlement_level_<N>` export type is paired with the tier mask (`building_level_1` for levels 1–3, `3` for 4–6, `5` for 7–10) and the placement respects startpos-occupied anchors. Seasonal duplicate tree instances at the same transform collapse to one model, and the extra props/rocks/trees (bandit torch, rock screes, Katsura tree) also resolve **191 previously skipped instances** inside walls and district prefabs.
  - **Gate-pass gatehouses (new in v0.9)** — the 9 campaign gate passes (`settlement_gate_layout_a`) point at `land_layout_empty.bmd`, which the game does not ship; the builder falls back to the shipped **`prefabs/campaign/gate_battle_wall_01.bmd`** (3 models, 6 instances, 1,122 triangles) → 9 gatehouses on Hulao, Hangu, Gu and the other passes.
- **Illustrated map** — the game's lookup-aligned paper-map raster (optional), with labels, picking and minimap intact.

**Layers & overlays, straight from the hex data + startpos**
- **Base styles** — Ground types (14 land + 6 sea), Climates, Attritions and **Starting factions (new in v0.6)**: 34 factions with the game's real primary colours (Cao Cao 29 regions, Rebels 18, Liu Biao 17, Sun Ce 13, Liu Yan 11, Meng Huo 8, Yuan Shao 8 …), playable-flagged in the card, with 34-entry legend, minimap and Layer-colours terrain support. Switching recolours the hex board, the minimap and the terrain's Layer-colours surface; owning factions also show in every hover tooltip.
- **Notable characters (new in v0.6)** — **86 historical characters** active on the map at start (Cao Cao, Liu Bei, Sun Ce, Yuan Shao, Meng Huo, Xiahou Dun, Guan Yu, Zhang Fei, Zhou Yu, …) parsed from the game's `startpos_romance.esf`: faction-coloured octahedron pins + clickable HTML labels (auto-enabled when you pick a character from search or a region card), searchable (`cao cao` → 9 hits incl. Cao Cao, Cao Ren, Xiahou Dun …), with character cards (courtesy name, role + five-element class, faction/group, dynasty name, start region) and **85/86 verified inside their own faction's territory**. Toggle **Notable characters** in the overlay list.
- **Region borders, Roads, Rivers, Trade routes** — edge bitmask ribbons. On the hex board they sit on the relief; on terrain they are re-draped onto the heightfield with terrain-specific widths (subdivided ribbons follow the slopes).
- **Settlements & ports** — 3D pins + clickable labels from connected town-slot clusters (201 settlements + 32 ports), now using the startpos settlement names (e.g. `Suiyang`, `Dongpingling`, `Pengcheng`); in Terrain 3D the settlements are rendered with their real 3D prefab models (see above).
- **Areas of interest** — 30 painted areas (markers, labels, descriptions; duplicate AOI names merged).
- **Minimap** — painted live from the hex data with the active palette; camera footprint polygon, target crosshair and selected-region dot; click or drag to jump (works in all three modes).

**Inspection & navigation**
- **Hover tooltip** — owning faction (coloured), region, ground type, climate, col/row and elevation.
- **Richer region cards (new in v0.6)** — starting owner (faction colour, playable/group), main settlement, settlement tier or resource specialty, built buildings (e.g. Confucian Shrine, Government Workshops, Rural Administration Office), region traits (Ancient Capital, Imperial Highway, Dense Jungle, Nanman Lands …) and clickable notable characters in the region.
- **Click-to-inspect** — character card + region card + hex card (ground, climate, attrition, networks, town slot, restrictions, flags, elevation, AOI description). Clicking a character label or a notable in a region card flies to the character and opens their card.
- **Search & fly-to** — regions, settlements, ports, AOIs **and historical characters**, matching names, provinces and courtesy names (`anding` → 8 hits incl. the Anding province regions; `cao cao` → 9 hero hits); `Enter` / click flies the camera there and selects it. `/` focuses search.
- **Top view / Reset view** with smooth camera tweens; collision-culled HTML labels (ports appear when zoomed in); analytic picking with height-aware refinement (no raycasting against 6M triangles).

## Screenshots

| Starting factions — startpos ownership on the hex board (34 factions) | Historical character — Cao Cao at Pengcheng + notables overlay |
|---|---|
| ![Factions](docs/screenshots/factions.png) | ![Character](docs/screenshots/character.png) |
| **Starting factions on the 3D terrain (Layer colours, top view)** | **Hex board overview** |
| ![Factions terrain](docs/screenshots/factions-terrain.png) | ![Hex overview](docs/screenshots/overview.png) |
| **Textured terrain — top view** | **Textured terrain + vegetation — Chengdu close-up** |
| ![Terrain top](docs/screenshots/terrain-top.png) | ![Terrain close](docs/screenshots/terrain-close.png) |
| **Forest close-up — 112k instanced trees from the game's tree list** | **Layer-colour surface + Climates on the 3D terrain** |
| ![Trees](docs/screenshots/trees.png) | ![Terrain layers](docs/screenshots/terrain-layers.png) |
| **Seasonal snow — winter coverage on the 3D terrain (top view)** | **Seasonal trees — Luoyang: summer → spring → autumn → winter** |
| ![Winter top](docs/screenshots/winter-top.png) | ![Seasons](docs/screenshots/seasons.png) |
| **Hover tooltip (owner faction + elevation)** | **Click-to-inspect region + hex (owner, buildings, traits)** |
| ![Hover](docs/screenshots/hover.png) | ![Selected](docs/screenshots/selected.png) |
| **3D settlement — Chang'an with palace, workshops, district buildings &amp; empty-slot filler props (v0.9)** | **3D port city — Jianye: walls, palace, districts, harbour &amp; filler props on the river (v0.9)** |
| ![Settlements](docs/screenshots/settlements.png) | ![Settlement close](docs/screenshots/settlement-close.png) |
| **Empty-slot filler props — Chang'an close-up: slot-anchored districts + `empty_slot_*` props on unoccupied anchors (Trees &amp; rocks off)** | **Nanman settlement — Longdong: huts, default palace &amp; filler props/rocks on the earth-palace anchor (v0.9)** |
| ![Districts](docs/screenshots/districts.png) | ![Nanman](docs/screenshots/nanman.png) |
| **Climates base style (hex board)** | **Search — historical characters (`cao cao`) + regions/settlements** |
| ![Climates](docs/screenshots/climates.png) | ![Search](docs/screenshots/search.png) |
| **Fly-to result (Anding → Canluan, with owner/specialty)** | |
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

**Optional 3D settlements** (wall/port/resource settlement models from the game's BMD prefabs) — extract:

```
fast.pack    → prefabs/campaign/**.bmd          (land_layout_a..h, port_layout1/2, resource_*.bmd, building_group_* …)
data.pack    → prefabs/campaign/**.bmd          (dlc06 Nanman layouts, slot_default_nanman_palace.bmd, gate_battle_wall_01.bmd …)
fast.pack    → rigidmodels/campaign/settlements/**.rigid_model_v2
models.pack  → rigidmodels/campaign/settlements/**  (extra .rigid_model_v2 + textures/*.dds)
# props / rocks / trees used by the empty-slot filler prefabs:
             → rigidmodels/campaign/props/194/194_bandit_torch_01.rigid_model_v2 + textures/194_bandit_skins_base_colour.dds
             → rigidmodels/campaign/rocks/general/general_rock_scree_{1,2}.rigid_model_v2 + textures/general_rocks_base_colour.dds
             → rigidmodels/campaign/vegetation/temperate/temperate_tree_katsura_small_1.rigid_model_v2 + textures/temperate_trees_base_colour.dds
```

Merge the extracted files under e.g. `~/.local/share/tk-master/work/map_research/settlements_src/`
(models + textures, paths preserved — the filler extras may sit in an `extras/` subfolder) and
`~/.local/share/tk-master/work/map_research/bmd_all/` (prefabs — includes the district building
prefabs `me_labour.bmd`, `ea_palace*.bmd`, `wa_market.bmd`, `fi_blacksmith.bmd`,
`3k_dlc06_nanman_*.bmd`, `gate_battle_wall_01.bmd` and `empty_slot_*.bmd`/`empty_slot_nanman_*.bmd`),
then pass `--settlement-models <dir>` and `--settlement-prefabs <dir>`. WSMODEL wrappers are
resolved to the same-basename `.rigid_model_v2` geometry; every BMD model whose basename resolves
in the models folder is exported (including props/rocks/trees), while unresolvable outside models
(bandit tents, lakes, decals) are skipped and counted in `skippedInstances`. Bandit camps have no
static placement (spawned dynamically) and sprawl hamlets (`sprawl_generic_*`) have no decoded
placement rule, so both stay out for now. Settlement base-colour DDS maps are converted to WebP
by ImageMagick. Requires `--terrain`, `--startpos` and RPFM (display tables +
`building_levels_campaign_building_slot_groups`).

**Optional startpos enrichment** (starting factions, ownership, buildings, region traits, settlement
names, historical characters) — extract one file from `data.pack`:

```
data.pack → campaigns/3k_dlc07_start_pos/startpos_romance.esf
```

Save it as `~/.local/share/tk-master/work/map_research/startpos/campaigns/3k_dlc07_start_pos/startpos_romance.esf`
and pass `--startpos <path>`. The file is an ESF tree whose full 13 MB body is wrapped in a
`COMPRESSED_DATA` LZMA1 block; the builder inflates it with **`xz`** (`xz-utils` must be on `PATH`)
and reads it without an Assembly Kit. Requires the RPFM database for faction/building/character names.

Names, colours, provinces, AOI titles, factions, buildings and character names come from the game database through **RPFM 5.3.4** (the Flatpak build works on CPUs without GFNI):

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
  --startpos ~/.local/share/tk-master/work/map_research/startpos/campaigns/3k_dlc07_start_pos/startpos_romance.esf \
  --settlement-models ~/.local/share/tk-master/work/map_research/settlements_src \
  --settlement-prefabs ~/.local/share/tk-master/work/map_research/bmd_all \
  --title "Total War: THREE KINGDOMS — China Campaign Map"
```

Output seen on our run:

```
Bundle written to ~/.local/share/tk-master/maps/3k_dlc07_main_map
  manifest.json       29.0 KB
  hexes.bin           9172.7 KB
  regions.json        161.7 KB (279 regions; owner, 371 buildings, 128 region traits)
  settlements.json    33.6 KB  (201 settlements, 32 ports)
  aois.json           7.0 KB   (30 AOIs)
  factions.json       10.8 KB  (34 starting factions)
  characters.json     33.0 KB  (86 historical characters on map)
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
  settlements/models.bin    855.7 KB  (228 models, 366 material parts)
  settlements/instances.bin 3439.5 KB  (62,893 instances across 200 settlements, 3,072,149 tris)
  settlements/tex/*.webp    19 base-colour textures (stone, plaster, roof tiles, wood, props, rocks, trees)
```

`--no-rpfm` builds offline with fallback names / generated region colours. `--rpfm ws://…` points at
another RPFM server. `--terrain <dir>` is repeatable and optional; `--terrain-height-scale <n>`
(vertical exaggeration, default `0.7` viewer units per world height unit) tunes the 3D relief.
`--terrain-blend <dir>` + `--terrain-textures <dir>` add the game terrain textures (optional) —
base colour, plus material maps, seasonal snow and the detail tile whenever the corresponding DDS
files are present. `--terrain-texture-size <n>` (default 512) and `--terrain-texture-repeat <n>`
(default 12 world units per texture repeat; detail repeats at 4×) tune them. `--trees <file>` +
`--vegetation <dir>` add the tree/rock scatter (`--tree-lod <n>` default 2, `--tree-scale <n>`
default 0.4, `--tree-texture-size <n>` default 512); they require `--terrain`. `--settlement-models <dir>`
+ `--settlement-prefabs <dir>` add the 3D settlement models (`--settlement-scale <n>` viewer units per
prefab unit, default 0.4; `--settlement-lod <n>` default 0; `--settlement-texture-size <n>` default
512); they require `--terrain`, `--startpos` and RPFM. District buildings are placed automatically
from the startpos slots through the layout's slot anchors. The whole bundle is ~186 MB locally
(never committed).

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
- Pulls from the game DB: `db/regions_tables` (colours), `db/region_to_province_junctions_tables`, `db/campaign_map_regions_tables`, `db/campaign_map_areas_of_interest_tables` + region/province/AOI Loc; for startpos enrichment also `db/factions_tables`, `db/faction_to_faction_groups_junctions_tables`, `db/cultures_subcultures_tables`, `db/building_levels_tables`, `db/building_culture_variants_tables`, `db/region_effect_bundles_tables` and the `factions__`, `names__`, `start_pos_settlements__`, `building_culture_variants__`, `effect_bundles__`, `cultures_subcultures__` Loc tables; for 3D settlements `campaign_settlement_display_settlement_layouts`, `..._layout_buildings`, `..._buildings`, `..._building_ids`, `..._settlement_rotations` and `building_levels_campaign_building_slot_groups` tables (plus the generic `generic_slots_empty_city_*` display rows for filler props).
- `src/startpos.ts` — CAAB/CBAB ESF tree reader + LZMA1 wrapper inflation (`xz --format=lzma -dc`) + campaign startpos extraction: `REGION_OWNERSHIPS` (201 pairs), regions/settlement keys/slots/`BUILDING_BASE`, and `PERSISTENT_CHARACTER` records (name loc keys, faction, template, class, `LOCOMOTABLE` world x/z). Extracting the 13 MB startpos takes ≈ 0.8 s.
- Startpos enrichment: resolves 34 starting factions (leader name + dynasty name, real colours, category, subculture, group), 201 region owners, 371 built buildings, 128 region traits, 201 settlement display names, and 86 historical characters on map. World → grid for characters uses `col = floor(x·W/595.1)`, `row = floor(z·H/541.7862)` (85/86 land in their own faction's territory).
- Computes settlements by connected-component clustering of town-slot hexes (`slot 0` = main settlement, `slot 1` = port): **201 settlements + 32 ports**.
- `src/rmv2.ts` — reader for `.rigid_model_v2` geometry (v7/v8): `TerrainTileMaterial` (id 101, Position16 vertices) for `land_mesh_*` / `sea_mesh_*`, `WeightedMaterial` (vertex format 13 = CustomTerrain2) with pivot for `river_*.wsmodel` surfaces, plus `parseRmv2Model` for settlement / prop models (Static + Sway vertex layouts, per-part base-colour texture slot id 27).
- `src/bmd.ts` — FASTBIN0 v35 campaign prefab reader: condition-schema header, season list, model path table, variable-length instance records (row-major 3×3 transform + translation, condition bitmask, property name) and trailer **slot anchors** (kind-4 records: slot group, ordinal, 4×4 affine transform, settlement-level bitmask + siege priority), plus `selectBmdInstances` (building state / level / time of day / settlement level bit groups from `bmd_export_types`) and `selectSlotAnchor` (level-matched anchor lookup).
- `src/settlements.ts` — 3D settlement pipeline: maps each startpos settlement through the `campaign_settlement_display_*` tables to its BMD layout (`land_layout_a..h`, port layouts, `resource_*.bmd`, Nanman layouts + `slot_default_nanman_palace` at the earth-palace anchor, `gate_battle_wall_01.bmd` fallback for gate passes whose `land_layout_empty.bmd` is unshipped), selects instances for the settlement's export types, places every built district / port building from the startpos slots on its slot anchor (slot group from `building_levels_campaign_building_slot_groups`, prefab from the display building row, `M = M_building · M_anchor`), fills unoccupied active element anchors with the generic `empty_slot_*.bmd` filler variants (deterministic hash + cyclic variant fallback, season-deduplicated trees, inferred tier mask), converts prefab transforms into viewer-local space (game Z → −Z, settlement yaw, scale 0.4), extracts base-colour textures and writes **`settlements/models.bin`** (`TKSM` v1: 228 models / 366 parts, 856 KB), **`settlements/instances.bin`** (`TKSI` v1: 62,893 instances across 200 settlements, 3.44 MB, incl. 176 slot buildings / 13,958 instances and 884 filler anchors / 9,229 instances) and 19 WebP textures.
- `src/terrain.ts` — terrain pipeline: loads 319 meshes, quantizes them into **`terrain/meshes.bin`** (u16 grid positions, i8 display-space normals, u16 indices; 78.8 MiB), computes **`terrain/heights.bin`** (per-hex visible surface height, river cut-outs interpolated from neighbours; 1.2 MB), detects sea level from the sea meshes (−1.03) and emits `manifest.terrain`.
- `src/vegetation.ts` — parses `trees.campaign_tree_list` (52 type blocks, 112k instances), matches block names to `.rigid_model_v2` tree/rock models (season/variant-insensitive token signatures), extracts the requested LOD (Static + Sway vertex layouts, pivot baked), resolves base-colour textures, discovers seasonal `*_<season>_base_colour.dds` atlases, and writes **`vegetation/models.bin`** (`TKVG` v1: 51 types, 7,482 verts, 215 KB), **`vegetation/instances.bin`** (`TKVI` v1: 112,319 records, 1.76 MB) and 12 alpha WebP textures (7 base + 5 seasonal overrides, ~0.6 MB).
- `src/terrain-textures.ts` — parses `texture_arrays.xml` + 16-bit `global_blend.dds` (low byte = texture layer 0..31, high byte = climate), majority-downsamples the blend map to **`terrain/textures/blend.bin`** (3568 × 2808 R8, 4 texels/cell) and decodes the 32 base-colour DDS textures via ImageMagick into **`terrain/textures/albedo.bin`** (32 × 512² RGBA8 sRGB texture array, 32 MiB). Also repacks the 32 `normal_roughness_occlusion` maps (DXT5nm G/A → XY, R → roughness, B → occlusion) into **`material.bin`** (`TKNM`: 32 MiB), resamples six seasonal snowmask DDS into **`snow.bin`** (`TKSN`: 1784 × 1404 R8 masks + 256² snow albedo, 14.6 MB) and centres `medium_detail_map_colour.dds` into **`detail.bin`** (`TKDT`: 512² R8, 256 KB). Runs in ≈ 5.6 s.
- Writes the bundle: `manifest.json` (grid + layer definitions + palettes incl. the `factions` layer), `hexes.bin` (9.2 MB SoA), JSON files (`factions.json`, `characters.json` when enriched), optional rasters & terrain. Terrain build takes ≈ 2.3 s for 295 + 24 meshes.
- Run directly with Node's native TypeScript: `node packages/map-builder/src/index.ts --help`. `tsc --noEmit` clean.

### `packages/map-view` — the visualization side

- `bundle.ts` — fetches manifest, optional `factions.json` / `characters.json`, typed arrays from `hexes.bin` (zero-copy views) and `elevation` from `terrain/heights.bin`; composes the per-hex `faction` palette array from `regions[].factionId`.
- `hexmath.ts` — flat-top odd-q hex math, continuous rectangular grid mapping (`gridToWorldX/Z`, `worldToGridX/Z`), picking, edge-mask popcount.
- `hexboard.ts` — `InstancedMesh` of 626k hex prisms; per-instance height from relief, per-layer instance colours (linear LUT) for ground / climate / attrition / faction, selected-region warm highlight.
- `edges.ts` — builds ribbon geometry from edge bitmasks (borders along shared hex edges; roads/rivers/trade as centre → midpoint → centre networks); configurable width & subdivision; flat hex-board version and (lazily) wider terrain-drapable version.
- `vegetation.ts` — decodes `vegetation/models.bin` / `instances.bin` into 51 `InstancedMesh`es (alpha-cutout leaf materials, sampled textures with `flipY = false`, world → viewer placement, variant yaw + deterministic jitter); `setVegetationSeason` remaps each mesh to its seasonal atlas; visibility follows Terrain 3D mode, the `vegetation` layer toggle and the 1500-unit zoom threshold.
- `settlements3d.ts` — decodes `settlements/models.bin` / `instances.bin` into one `InstancedMesh` per model material part (~300–450 meshes, 16 base-colour materials lifted for daylight; layout pieces and anchored district buildings share the same pass), anchors each instance at its settlement's terrain height (`gridToWorldX/Z`, `cellDisplayY`), toggled by the `settlements3d` layer and shown in Terrain 3D within 1800 units.
- `terrain.ts` — decodes `terrain/meshes.bin` into 319 `BufferGeometry` chunks (land / sea / river materials, frustum culling), loads `albedo.bin` as a WebGL2 `DataArrayTexture` and `blend.bin` as an R8 nearest `DataTexture`, plus optional `material.bin` (linear RGBA `DataArrayTexture`), `snow.bin` (six R8 mask `DataTexture`s + sRGB snow albedo) and `detail.bin` (R8 repeat tile). Injects the textured-terrain shader into a `MeshStandardMaterial` (`sampler2DArray` lookup per grid texel, planar world-space UVs, detail overlay, seasonal snow blend, world-space TBN normal perturbation, roughness/occlusion modulation); exposes `setTerrainSeason`, `setTerrainNormalMaps`, `setTerrainDetail`. Also handles the palette surface, selection highlight masks and water colours.
- `elevation.ts` — bilinear sampling of the heightfield, world height ↔ viewer Y.
- `points.ts` — instanced 3D pins (cones for settlements/ports, octahedra for AOIs and faction-coloured octahedra for historical characters), re-placed per mode (hex relief or terrain heightfield); character label points carry faction colour + subtitle.
- `labels.ts` — HTML labels (settlements, ports, AOIs and faction-accented character chips) projected per camera change, priority-sorted and collision-culled; ports appear when zoomed in; duplicate AOI names removed.
- `minimap.ts` — paints the hex data to an offscreen `ImageData` with the active palette, draws camera footprint/target/selection, handles jump/drag.
- `viewer.ts` — scene/camera/OrbitControls/lights, manifest layer construction, lazy terrain loading (terrain + vegetation + settlement models in parallel), mode switching (hex / terrain / paper) with clear-colour water gaps, overlay draping, selection, character selection/focus (`selectCharacter`, `focusCharacter`), camera tweens, height-aware hover picking with owner faction, resize, render loop; season + normal-map + detail state forwarded to the terrain material and vegetation; settlement visibility follows the `settlements3d` toggle and 1800-unit threshold.
- `main.ts` — panels (base styles incl. Starting factions, overlays incl. Notable characters, base map switch, terrain surface switch, season selector, normal &amp; detail toggles, legend), search index incl. characters + keyboard navigation, enriched inspector (character card, region owner/buildings/traits/notables, hex card) &amp; tooltip rendering, auto-enabling the character layer when a hero is chosen, URL `?bundle=` handling.

**Bundle contract:** [docs/bundle-format.md](docs/bundle-format.md) and [schema/map-bundle.schema.json](schema/map-bundle.schema.json).

---

## Verified on this machine

Manjaro Linux (kernel 6.18) · i9-9900KF · 32 GB · RTX 2080 Ti · Node 25.2 · Chromium via Playwright (ANGLE OpenGL) · bundle built from the CAIME 3K template + live 3K DB via RPFM 5.3.4 Flatpak + `terrain.pack` meshes + `data.pack` `startpos_romance.esf`.

- **Bundle**: 626,184 hexes; 279 regions (202 land / 77 sea); 30 AOIs; **201 settlements + 32 ports**; **34 starting factions** owning 201 regions; **371 built buildings** (124 unique building levels), **128 region traits**; **86 historical characters** on map; 3D terrain **319 meshes** (170 land · 125 sea · 24 river) = **3,854,736 vertices / 6,060,175 triangles**; `terrain/meshes.bin` 78.8 MiB, `terrain/heights.bin` 1.2 MB (892 × 702, 19,339 river cut-out cells interpolated); terrain height range −4.13 … +11.21 world units (sea level −1.03); terrain textures **32 base-colour layers** (512² RGBA array, 28 used by the blend map) + **3568 × 2808** layer-index blend raster (4 texels/cell) + **32 material layers** (512² RGBA: normal XY, roughness, occlusion; 32 MiB) + **6 snow masks** (1784 × 1404 R8, 14.6 MB with 256² snow albedo) + **512² detail tile**; vegetation **112,319 instances** (105,178 trees · 6,917 rocks/shrubs · 224 foliage) over **51 model types** (7,482 vertices at LOD 2, **14.69M triangles**, 12 alpha WebP textures incl. 5 seasonal atlases); 3D settlements **201 resolved prefabs → 200 settlements** with geometry: **62,893 instances · 228 models / 366 material parts · 3,072,149 triangles · 19 textures** (856 KB models + 3.44 MB instances) including **176 district/port buildings** placed on layout slot anchors (169 startpos district/harbour buildings across 67 settlements + 7 default Nanman palaces; **13,958 instances · 627,736 triangles**), **884 empty-slot filler anchors** (`empty_slot_*.bmd` on unoccupied element anchors; **9,229 instances · 591,887 triangles**) and **9 gate-pass gatehouses** through the `gate_battle_wall_01.bmd` fallback (**54 instances · 10,098 triangles**); resolving the extra props/rocks/trees also recovers 191 previously skipped prop instances inside layouts/districts, leaving 2,270 non-settlement/outside prop instances skipped; 1 startpos district building outside the layouts skipped; bundle **186 MB** on disk.
- **Calibration** (terrain world → hex cells `gx = 1.5·x`, `gz = 1.5·z`): terrain vertex heights correlate with the game's own `camera_heightmap.png` at **r = 0.928**; land/sea classification agrees with the `map.hex` flags for **91 %** of vertices (residuals sit on the coastline). Terrain covers grid cells `0..892.65 × 0..703` — the full 892 × 702 map. Startpos world → grid (characters): `col = floor(x·W/595.1)`, `row = floor(z·H/541.7862)` — **85/86** historical characters start inside a region owned by their own faction (the one outlier is Xiahou Dun, on campaign outside Cao Cao's territory).
- **Viewer**: hex board loads in under 1 s; Terrain 3D + material/snow/detail + vegetation + settlement models lazy-load in ~1 s in the production build (cached afterwards); frame rate steady **60.1 fps** in headless Chrome on the Chang'an settlement view with all 62,893 settlement instances loaded; **0 console errors** and **0 failed requests**.
- **Interactions driven end-to-end in production build (`vite preview`)**: hover tooltip with owning faction, Starting factions base style (34 legend entries, factions on hex board + minimap + terrain Layer colours), search `cao cao` / `anding` / `chang'an` flows, enriched region & character cards, terrain 3D textured, six seasons, normal/detail toggles, Settlement models overlay; verified on **Chang'an** (walled capital with palace, workshops, district buildings and visible empty-slot props), **Jianye** (port city: walls, palace, districts, harbour and fillers), **Luoyang**, **Xiangyang**, **Chengdu**, **Longdong** (Nanman huts, default palace and filler rocks/trees) and the **Hulao / Hangu / Gu** gate passes (gatehouse fallback visible at the pass); **Settlement models** checkbox off/on changes the frame; the bundle panel lists **Settlement models** (62,893 instances · 228 models / 366 parts · 3,072,149 tris · 19 textures), **District buildings** (176 placed · 13,958 instances · 627,736 tris) and **Empty-slot filler props** (884 filled anchors · 9,229 instances · 591,887 tris); mode round-trip and cached re-entry.
- **Production build**: 648.8 KB JS (165.6 KB gzip) + 13.1 KB CSS, zero runtime dependencies beyond three.js.

---

## Roadmap

- **v0.2 — real terrain**: terrain meshes (`TKTR`), elevation raster (`TKHG`), river surfaces, draped overlays, lazy loader.
- **v0.3 — terrain textures**: `global_blend.dds` + 32 base-colour layers (`TKTA`/`TKTB`), textured shader with per-texel layer selection, Terrain surface switch, water palette, selection highlight.
- **v0.4 — vegetation scatter**: `trees.campaign_tree_list` + 51 `rigid_model_v2` tree/rock models (`TKVG`/`TKVI`), alpha-cutout WebP leaf textures, 112,319 `InstancedMesh` instances with zoom-in visibility and overlay toggle.
- **v0.5 — material maps, seasonal snow &amp; seasonal trees**: 32 packed normal + roughness + occlusion maps (`TKNM`), six seasonal snow masks + snow albedo (`TKSN`), macro detail tile (`TKDT`), world-space TBN normal mapping, roughness/occlusion shading, **Season** selector with 5 seasonal vegetation atlases, normal/detail toggles.
- **v0.6 — DB &amp; startpos enrichment**: ESF startpos reader (`xz` LZMA1 wrapper), **Starting factions** base style (34 factions, real colours), region owners, 371 buildings, 128 region traits, settlement names, **86 historical characters** with faction-coloured pins/labels, character cards, enriched region cards, hover owner and character search.
- **v0.7 — 3D settlements**: FASTBIN0 `.bmd` prefab reader (v35 condition masks, variable-length instance records), `campaign_settlement_display_*` DB resolution, BMD layout/resource/Nanman prefab assembly, `.rigid_model_v2` per-material part parser, 16 WebP textures; **187 settlements · 39,612 instances · 190 models · 1.82M triangles** placed on the terrain with per-settlement rotation, elevation anchoring and a **Settlement models** overlay.
- **v0.8 — district buildings on slot anchors**: BMD trailer slot-anchor decoder (settlement-level bitmask + siege priority + 4×4 affine matrix, `campaign_*` slot groups), `building_levels_campaign_building_slot_groups` mapping, startpos slot → anchor placement with `M_building · M_anchor` composition, display-prefab export-stage selection; **176 buildings (169 district/harbour + 7 default Nanman palaces) · 13,958 instances · 627,736 triangles** added across 67 settlements → **191 settlements · 53,419 instances · 221 models / 355 parts · 2.42M triangles**.
- **v0.8.1 — visual fixes**: transposed the game's row-vector BMD prefab transforms (`M`) into column-vector viewer matrices (`S · Mᵀ · S` before settlement yaw/scale), fixing rotated wall corners, gatehouses, district buildings and Nanman palaces at 60°/120°/240°/300° settlement rotations; lowered the default vegetation scale from 1.6 to **0.4** (`--tree-scale`, manifest `vegetation.render.scale`) so trees and bamboo sit in proportion to walls and terrain and no longer hide settlements.
- **v0.9 — generic empty-slot props & gate-pass gatehouses**: parses the generic filler display rows (`generic_slots_empty_city_<level>_v1..10`, main + Nanman) into per-style/level variant lists, enumerates active layout anchors from the BMD trailer for the five element default slot groups, skips startpos-occupied anchors, selects a variant by deterministic hash with cyclic fallback and inferred `building_level_1|3|5` masks, collapses seasonal duplicate trees, and adds the props/rocks/trees needed by the prefabs; adds the `gate_battle_wall_01.bmd` fallback for 9 gate passes whose `land_layout_empty.bmd` is unshipped. Adds **884 filler slots · 9,229 instances · 591,887 triangles** + 9 gate passes → **200 settlements · 62,893 instances · 228 models / 366 parts · 3.07M triangles · 19 textures**. Bandit camps are skipped (spawned dynamically, no static placement rows) and sprawl hamlets are deferred (no decoded engine placement rule).

Next:
- **Sprawl hamlets & bandit camps** — `sprawl_generic_*` hamlets use sprawl-density values rather than static slot rows; bandit camps spawn dynamically in campaign scripts (no static placement table); decode density fields/campaign Lua if wanted.
- **More campaign maps** — 3K ships other chapter maps (`3k_dlc04`, `3k_dlc06`, `8p_main_map` in `terrain.pack` / `data.pack`); import via `map_data.esf` or derived map templates.
- **Pathfinding queries** from `pathfinding.ppd`; extra startpos data (armies, court offices, treasury, region resources).
- **Faction diplomacy / startpos comparison** and live "Map" tab inside [TK Master](https://github.com/teefan/tk-master).

## Notes & credits

- **Game assets stay local.** The builder and viewer code are MIT-licensed; built bundles (hex data, rasters, terrain meshes) are derived from *Total War: THREE KINGDOMS* and must not be committed. `.gitignore` excludes `bundles/`, `packages/map-view/public/maps/` and `*.bin` under local data.
- `map.hex` decoding follows the open [CAIME / Campaign Map Toolkit](https://github.com/TW-Campaign-Map-Modding-Team/CampaignMapToolkit) layout (`MapHexFile.cs`); the 3K template is theirs.
- `.rigid_model_v2` parsing (terrain tile + weighted material layouts, pivot handling, per-part texture slots) was written from the Blender [RV2 add-on](https://github.com/robert-d-schultz/rmv2_anim_blender_import_export)'s documented parser (`rmv2_format.py`) — no Blender dependency.
- Campaign `.bmd` prefabs are FASTBIN0 version-35 files decoded in `src/bmd.ts` (header enum schema, model table, variable-length records with 3×3 transforms and condition masks); RPFM's `rpfm_lib` documents the related FASTBIN0 BMD format.
- Tables and format references come from [RPFM](https://github.com/Frodo45127/rpfm) by Frodo45127; the ESF reader in `src/startpos.ts` is a TypeScript port of RPFM's `rpfm_lib` CAAB/CBAB node layout and LZMA1 wrapper handling.
- Prior art for 2D 3K interactive maps: TWDB.io, IMRZ's `twtk-interactive-map`.
- *Total War: THREE KINGDOMS* is © Creative Assembly / SEGA. This project is unofficial and not affiliated with them.

## License

[MIT](LICENSE)
