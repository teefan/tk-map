# MapBundle format — schema v1 (+ optional terrain)

A **MapBundle** is a static folder that fully describes one campaign map for the viewer.
The data side (`packages/map-builder`) knows Total War: THREE KINGDOMS; the render side
(`packages/map-view`) only knows this format.

```
<bundle>/
  manifest.json      map metadata, grid transform, layer definitions, palettes, terrain config
  hexes.bin          packed per-hex data (little-endian)
  regions.json       regions (id = index used by hexes.bin)
  settlements.json   main settlements + ports (town-slot clusters; startpos names when enriched)
  aois.json          painted areas of interest
  factions.json      optional starting factions (startpos enrichment; 34 on the 3k_dlc07 map)
  characters.json    optional historical characters on map at start (startpos enrichment)
  raster/            optional illustrated map + minimap (webp/png)
  terrain/           optional 3D terrain (schema v1 add-on)
    meshes.bin       chunked terrain meshes ("TKTR" v1)
    heights.bin      per-hex elevation raster ("TKHG" v1)
    textures/        optional textured terrain
      albedo.bin     base-colour texture array ("TKTA" v1)
      blend.bin      per-texel layer-index raster ("TKTB" v1)
      material.bin   packed normal + roughness + occlusion array ("TKNM" v1)
      snow.bin       seasonal snow masks + snow albedo ("TKSN" v1)
      detail.bin     macro-detail tile ("TKDT" v1)
  vegetation/        optional tree / rock / foliage scatter ("TKVG" / "TKVI" v1)
    models.bin       per-type merged LOD meshes
    instances.bin    world placement list (x, y, z, type, variant)
    tex/*.webp       base-colour leaf/bark/rock textures with alpha (+ seasonal atlases)
```

All JSON is UTF-8. Coordinates `(col, row)` are hex grid coordinates: `col` ∈ `[0, width)`,
`row` ∈ `[0, height)`, `row 0` at the **bottom** (south) of the map. Index = `row * width + col`.

---

## manifest.json

| Field | Meaning |
|---|---|
| `schemaVersion` | `1` (additive fields: `terrain`, `widthTerrain`, `gapColour`) |
| `mapId`, `title`, `game`, `builtAt` | identity / provenance |
| `source` | `{ hexFile, hexMinorVersion, template, rpfmDb, startpos? }` — where the bundle came from; `startpos: { file, campaign, season }` when built with `--startpos` |
| `grid` | `{ width, height, layout: "flat-top-odd-q", rowZero: "bottom", size, colSpacing, rowSpacing, oddColOffset }` |
| `counts` | quick stats for UI (incl. optional `terrainVertices`, `terrainTriangles`, `factions`, `characters`) |
| `files` | names of the sibling data files (incl. optional `factions`, `characters`) |
| `baseStyles` | ids of the categorical layers eligible as the "base style" selector |
| `layers` | ordered layer definitions (see below) |
| `render` | `{ relief: { minHeight, maxHeight }, gap }` — how the renderer turns `relief` into height and shrinks hex tiles for gaps |
| `raster` | optional `{ overlay?, minimap? }` relative paths |
| `terrain` | optional 3D terrain block (see [Vegetation](#vegetation-optional) and [Terrain](#terrain-optional)) |
| `vegetation` | optional scatter block (trees, rocks, farm foliage; drawn in Terrain 3D) |

### Layer kinds

```jsonc
// 1) categorical hex choropleth (used as base style)
{ "id": "ground", "name": "Ground types", "kind": "hex-categorical", "field": "ground",
  "group": "base", "defaultVisible": true, "description": "…",
  "palette": [ { "value": 0, "key": "dense_forest", "label": "Dense Forest", "color": "#2e5a39", "group": "land" }, … ] }

// 2) edge / network ribbons
{ "id": "roads", "name": "Roads", "kind": "hex-edge", "edge": "road",
  "color": "#f4c552", "width": 0.085, "widthTerrain": 0.28, "defaultVisible": true, "description": "…" }

// 3) vegetation scatter layer (instanced models from manifest.vegetation; shown in Terrain 3D)
{ "id": "vegetation", "name": "Trees & rocks", "kind": "vegetation", "color": "#8fce5a",
  "defaultVisible": true, "description": "…" }

// 4) points (pins + HTML labels)
{ "id": "settlements", "name": "Settlements & ports", "kind": "points", "source": "settlements",
  "defaultVisible": true,
  "types": [ { "key": "settlement", "label": "Settlement", "color": "#f2c14e" },
             { "key": "port", "label": "Port", "color": "#59b7ff" } ] }

// 5) optional starting-factions base style (startpos enrichment): palette values = faction ids
{ "id": "factions", "name": "Starting factions", "kind": "hex-categorical", "field": "faction",
  "group": "base", "defaultVisible": false, "description": "…",
  "palette": [ { "value": 0, "key": "3k_main_faction_cao_cao", "label": "Cao Cao", "color": "#303B75" }, … ] }

// 6) optional historical characters scatter (startpos enrichment)
{ "id": "characters", "name": "Notable characters", "kind": "points", "source": "characters",
  "defaultVisible": false, "description": "…",
  "types": [ { "key": "character", "label": "Historical character", "color": "#f2c14e" } ] }
```

`field` is one of `ground | climate | attrition | faction`; `edge` is one of `road | river | trade | border`;
`source` is one of `settlements | aois | characters`. Palette `value`s for `ground` / `climate` /
`attrition` match the byte stored in `hexes.bin`; for `faction` they are `id`s from `factions.json`
and the viewer composes the per-hex palette byte from `regions[].factionId`. `0xff` means "none"
(rendered neutral). `widthTerrain` is the ribbon width used when the layer is
draped onto the 3D terrain (widths are wider there because they are drawn at map scale; fallback
`width × 3`).

---

## hexes.bin

Header (little-endian, 72 bytes):

| Offset | Type | Field |
|---:|---|---|
| 0 | char[4] | magic `TKHX` |
| 4 | u16 | version = 1 |
| 6 | u16 | headerSize = 72 |
| 8 | u32 | width |
| 12 | u32 | height |
| 16 | u32 | count (= width × height) |
| 20 | u32[13] | byte offsets of the arrays, in this order: `region, aoi, ground, climate, attrition, flags, road, river, trade, border, slot, restriction, relief` |
| 72 | — | array data (u16 arrays first; every array is 2-byte aligned) |

Array semantics (indexed by `row * width + col`):

| Array | Type | Values |
|---|---|---|
| `region` | u16 | index into `regions.json` (`id`); `0xFFFF` none |
| `aoi` | u16 | index of the area of interest (`AoiInfo.index`); `0xFFFF` none |
| `ground` | u8 | index into the combined palette array (`layer.field == "ground"`); `0xFF` none |
| `climate` | u8 | palette value of the climate layer; `0xFF` none |
| `attrition` | u8 | palette value of the attrition layer; `0xFF` none |
| `flags` | u8 | bit 0 sea, 1 beach, 2 cliff, 3 impassable, 4 bridge, 5 town sprawl |
| `road` | u8 | 6-bit edge mask (direction → neighbour, bit = direction index) |
| `river` | u8 | 6-bit edge mask |
| `trade` | u8 | 6-bit edge mask |
| `border` | u8 | 6-bit edge mask: hex edges that border another region |
| `slot` | i8 | town-slot index: `0` main settlement, `1` port, `>1` minor, `-1` none |
| `restriction` | u8 | painted restriction level (`0` none) |
| `relief` | u8 | 0..255 height hint (0 = lowest / sea, 255 = highest) |

Renderer height for a hex: `top = minHeight + (relief / 255) * (maxHeight - minHeight)`.

### Edge masks & directions

Bit `k` (0..5) points to a neighbour using the flat-top, odd-q offset grid:

| k | even col | odd col | name |
|---|---|---|---|
| 0 | (0, +1) | (0, +1) | up |
| 1 | (+1, 0) | (+1, +1) | up-right |
| 2 | (+1, -1) | (+1, 0) | down-right |
| 3 | (0, -1) | (0, -1) | down |
| 4 | (-1, -1) | (-1, 0) | down-left |
| 5 | (-1, 0) | (-1, +1) | up-left |

---

## Geometry

Hexes are **flat-top** with circumradius `size` (currently `1`):

```
x(col)       = 1.5 * size * col                        (spacing: colSpacing = 1.5 * size)
y(row, col)  = sqrt(3) * size * row  +  (col odd ? sqrt(3)/2 * size : 0)
world x      = x - (width  - 1) * colSpacing / 2        (centred on the origin)
world z      = -(y - ((height - 1) * rowSpacing + oddColOffset) / 2)   (north = -z)
world y      = height above the board (up)
```

Hex corners sit at angles `k * 60°` (`cos`, `-sin` in x/z). Edge `k` connects corners
`(1 - k) mod 6` and `(2 - k) mod 6`.

### Rectangular "paper map" / terrain mapping

The game's lookup/minimap images (and CAIME's `LookupImageExporter`) treat the hex grid as a
simple rectangular grid, flipped vertically (nearest-neighbour upscale, row 0 at the bottom).
Terrain meshes use the **same rectangular grid space** (continuous coordinates `u`, `v` in cells):

```
u(col centre) = col + 0.5      v(row centre) = row + 0.5
world x(u)    = (u - width  / 2) * colSpacing
world z(v)    = (height / 2 - v) * rowSpacing
world y(h)    = (h - seaLevel) * heightScale        (terrain only; sea level maps to y = 0)
```

The illustrated overlay (`raster/overlay`) is drawn on a plane of `rectW × rectH` at the origin
using the same mapping; picking in paper/terrain modes maps a world point back with
`u = x / colSpacing + width / 2`, `v = height / 2 - z / rowSpacing`, `col = floor(u)`, `row = floor(v)`.

---

## JSON files

**regions.json** — array indexed by `id` (matches `hexes.region`):

```jsonc
{ "id": 1, "key": "3k_dlc06_hangu_pass", "name": "Hangu Pass",
  "province": "3k_dlc06_province_hangu_pass", "provinceName": "Hangu Pass",
  "isCapital": true, "colour": "#C89664", "isSea": false, "playable": true,
  "hexCount": 107, "centroid": { "col": 386, "row": 480 },
  "bounds": { "colMin": 380, "rowMin": 472, "colMax": 393, "rowMax": 489 },
  // optional startpos enrichment:
  "factionId": 0,
  "buildings": [ { "slot": 1, "type": "primary", "key": "3k_city_3", "name": "Large Town", "chain": "3k_city", "level": 3 },
                 { "slot": 2, "type": "secondary", "key": "3k_district_market_inn_3", "name": "Clerk Travel Lodge", "chain": "3k_district_market_inn", "level": 3 } ],
  "traits": [ { "key": "3k_main_campaign_roads_03", "name": "Imperial Highway", "description": "…" } ] }
```

* `factionId` — index into `factions.json` (absent for sea / unowned regions).
* `buildings` — built building slots extracted from the startpos (`type`: `primary | secondary | port`,
  names resolved from `building_culture_variants__.loc`, placeholder port levels omitted).
* `traits` — meaningful region effect bundles from `region_effect_bundles_tables` (province-name
  placeholder bundles omitted; e.g. Dense Jungle, Nanman Lands, Imperial Highway, Ancient Capital).

**settlements.json** — connected town-slot clusters (main settlement names come from
`start_pos_settlements__.loc` when enriched):

```jsonc
{ "id": "settlement-0", "type": "settlement" | "port", "name": "Rinan",
  "regionId": 8, "regionKey": "3k_dlc06_jiuzhen_resource_1",
  "col": 232, "row": 90, "hexCount": 7 }
```

**aois.json** — painted areas of interest that contain hexes:

```jsonc
{ "index": 0, "key": "3k_dlc07_main_aoi_dujiangyan", "name": "Dujiangyan Canal",
  "description": "…", "hexCount": 59, "centroid": { "col": 167, "row": 384 } }
```

**factions.json** — optional startpos enrichment, array indexed by `id` (also the palette value of
the `factions` layer):

```jsonc
{ "id": 0, "key": "3k_main_faction_cao_cao", "name": "Cao Cao", "dynastyName": "Wei",
  "colour": "#303B75", "secondaryColour": "#CDBDBD",
  "category": "playable", "subculture": "3k_main_chinese", "subcultureName": "Han Chinese",
  "group": "3k_warlords", "groupName": "Warlords",
  "isRebel": false, "playable": true, "regionCount": 29, "characterCount": 9 }
```

* `name` — starting faction/leader name (`factions_screen_adjective_<key>`, e.g. Cao Cao, Yuan Shao,
  Sun Ce); `dynastyName` — kingdom name (`factions_screen_name_<key>`, e.g. Wei, Song, Wu).
* `colour` / `secondaryColour` — `#RRGGBB` from `factions_tables` (`primary_colour_hex` /
  `secondary_colour_hex`), used for the map fill, pin colours, label accents and legend dots.
* `category` — `playable | major | minor | unplayable | …` from `factions_tables`; `playable` is true
  only for `category == "playable"`.
* `group` / `groupName` — faction group for the startpos campaign from
  `faction_to_faction_groups_junctions_tables` (`3k_warlords`, `3k_nanman`, …), display name derived
  from the key.
* `regionCount` — regions owned at start (only regions present in this bundle); `characterCount` —
  historical characters on the map belonging to the faction.

**characters.json** — optional startpos enrichment: historical characters active on the map at start
(86 on the current bundle):

```jsonc
{ "id": 2, "name": "Cao Cao", "courtesy": "Mengde", "family": "Cao",
  "factionId": 0, "factionKey": "3k_main_faction_cao_cao", "factionName": "Cao Cao", "colour": "#303B75",
  "role": "General", "element": "Earth", "classKey": "3k_general_earth",
  "template": "3k_main_template_historical_cao_cao_hero_earth", "historical": true,
  "col": 528, "row": 452, "regionId": 130, "worldX": 352.65185546875, "worldZ": 349.3653259277344 }
```

* Parsed from `PERSISTENT_CHARACTER` records under `WORLD/CHARACTER_GENERATOR/PERSISTENT_CHARACTER_STORAGE`
  whose template contains `_historical_` (placeholders omitted) and that have an `ACTIVE_CHARACTER/LOCOMOTABLE`
  position.
* `name` is composed from `CHARACTER_NAME` localisation keys `[given, courtesy, family]` as
  `"family given"` (or the family / courtesy text when one is empty); `courtesy` and `family` are kept
  separately. `role` is the agent type (`General`), `element` is the five-element class when present
  (`Earth | Fire | Water | Wood | Metal`, null for Nanman generals), `colour` is the faction colour.
* World → grid: `col = floor(x · W / 595.1)`, `row = floor(z · H / 541.7862)` — the startpos uses map
  extents 595.1 × 541.786 world units (the vertical factor is ≈1.2957, not the terrain meshes' 1.5).
  Verified: 85 of 86 characters land inside a region owned by their own faction at start.
* The viewer shows characters as coloured octahedron pins + faction-accented labels when the
  **Notable characters** points layer is on (default off), lists them in search (`cao cao` → hero hit),
  shows a character card + region card on click, and links region notables to their cards.

### Startpos extraction — `--startpos <file>`

The builder reads the campaign startpos directly (no Assembly Kit):

1. **ESF reader** (`startpos.ts`) supports CAAB (3K startpos, u16 string sizes) and CBAB (u32).
   The outer tree wraps the full 13 MB startpos in a `COMPRESSED_DATA` node (non-streamed LZMA1:
   u32 uncompressed size + LZMA props/dictionary + payload); the builder converts it to an LZMA-alone
   header and inflates it with `xz --format=lzma -dc`, then parses the inner ESF.
2. **Extraction**: `REGION_OWNERSHIPS` (201 region → faction pairs), `REGION_MANAGER/REGIONS_ARRAY`
   (settlement key, `CAMPAIGN_LOCALISATION` name key, `REGION_SLOT_MANAGER/REGION_SLOT_ARRAY` slots and
   `REGION_BUILDING_MANAGER/BUILDING_BASE` building levels/owners), and `PERSISTENT_CHARACTER` records
   (faction, template, name keys, class, `LOCOMOTABLE` coordinates).
3. **DB resolution** (RPFM required): `factions_tables` + `text/db/factions__.loc`,
   `faction_to_faction_groups_junctions`, `building_levels` + `building_culture_variants` +
   `text/db/building_culture_variants__.loc`, `region_effect_bundles` + `text/db/effect_bundles__.loc`,
   `text/db/start_pos_settlements__.loc`, `text/db/names__.loc`.

Extract the file from `data.pack` → `campaigns/3k_dlc07_start_pos/startpos_romance.esf` (RPFM
Extract & Inspect, or the TK Master Extract tab) and pass it with `--startpos`.

---

---

## Terrain (optional)

3D terrain is an optional, self-contained extension: a bundle without a `terrain` block is still a
valid v1 bundle (viewer shows Hex board + Illustrated map only).

### manifest.terrain

```jsonc
"terrain": {
  "data": "terrain/meshes.bin",
  "heights": "terrain/heights.bin",
  "counts": { "meshes": 319, "landMeshes": 170, "seaMeshes": 125, "waterMeshes": 24,
              "vertices": 3854736, "triangles": 6060175 },
  "grid": { "width": 892.65, "height": 729.75, "seaLevel": -1.03, "heightMin": -4.127, "heightMax": 11.206 },
  "render": { "heightScale": 0.7, "gapColour": "#143a57" },
  "textures": {                                   // optional (v0.3+)
    "albedo": "terrain/textures/albedo.bin",
    "blend": "terrain/textures/blend.bin",
    "counts": { "layers": 32, "size": 512, "blendWidth": 3568, "blendHeight": 2808, "usedLayers": 28 },
    "blendTexelsPerCell": 4,
    "tileRepeat": 12,
    "layers": [ { "index": 0, "group": "arid_1", "label": "Arid 1", "source": "arid/arid_1_summer_base_colour.dds" }, … ],
    "material": {                                 // optional (v0.5)
      "file": "terrain/textures/material.bin",
      "counts": { "layers": 32, "size": 512 },
      "layout": "normal.xy_roughness_occlusion"
    },
    "snow": {                                     // optional (v0.5)
      "file": "terrain/textures/snow.bin",
      "counts": { "seasons": 6, "width": 1784, "height": 1404, "texelsPerCell": 2, "albedoSize": 256 },
      "defaultSeason": "default",
      "seasons": [ { "id": "default", "name": "Default", "source": "3k_campaign_map_snowmask.dds" },
                   { "id": "spring", "name": "Spring", "source": "3k_campaign_map_spring_snowmask.dds" }, … ]
    },
    "detail": {                                   // optional (v0.5)
      "file": "terrain/textures/detail.bin",
      "size": 512,
      "tileRepeat": 48
    }
  }
}
```

* `grid.width/height` — terrain extent in hex cells (≈ the hex grid; a few river models spill past the
  northern edge). `grid.seaLevel` is the water-surface height, `heightMin/Max` bound the elevation
  raster quantization.
* `render.heightScale` — viewer Y units per world height unit (`y = (h - seaLevel) * heightScale`);
  baked normals assume this value.
* `render.gapColour` — water colour used as the clear colour while terrain is shown; the terrain
  meshes leave narrow river cut-outs, so the clear colour reads through them as rivers (together with
  the `waterMeshes` river surfaces and the hex river edge layer).
* `textures` — game base-colour terrain textures. `tileRepeat` is the world-space size (in world
  units) covered by one repeat of a base-colour texture; `blendTexelsPerCell` is the resolution of
  the layer-index raster relative to the hex grid. `layers[]` documents the 32 texture groups from
  the game's `texture_arrays.xml` (index = value stored in `blend.bin`). `material`, `snow` and
  `detail` are optional add-ons built when the source folders contain the corresponding DDS files.
* `textures.material` — packed normal/roughness/occlusion texture array aligned layer-for-layer with
  the albedo array (32 layers, same `size`). `layout` names the channel packing of `material.bin`.
* `textures.snow` — seasonal snow coverage masks (`seasons[]` in file order) plus a tiling snow
  base-colour texture. `defaultSeason` is selected initially; `texelsPerCell` = mask resolution
  relative to the hex grid.
* `textures.detail` — neutral-centred macro-detail tile (`R8`, 0.5 = neutral) tiled every
  `tileRepeat` world units to break up base-colour tiling.

### terrain/meshes.bin — "TKTR" v1

Little-endian. Header (64 bytes):

| Offset | Type | Field |
|---:|---|---|
| 0 | char[4] | magic `TKTR` |
| 4 | u16 | version = 1 |
| 6 | u16 | headerSize = 64 |
| 8 | u32 | meshCount |
| 12 | u32 | vertexCount (total) |
| 16 | u32 | indexCount (total index entries) |
| 20 | u32 | landCount |
| 24 | u32 | seaCount |
| 28 | f32 | seaLevel (world height) |
| 32 | f32 | heightMin |
| 36 | f32 | heightMax |
| 40 | f32 | gridExtentWidth (max gx, hex cells) |
| 44 | f32 | gridExtentHeight (max gz, hex cells) |
| 48 | f32 | colPerUnit (world → gx, 1.5) |
| 52 | f32 | rowPerUnit (world → gz, 1.5) |
| 56 | u32 | waterCount (river surfaces) |
| 60 | u32 | reserved |

Then `meshCount` mesh entries of 64 bytes each:

| Offset | Type | Field |
|---:|---|---|
| 0 | u8 | kind: `0` land, `1` sea surface, `2` water (river surfaces) |
| 4 | f32 | gxMin, 8: gxMax, 12: gzMin, 16: gzMax |
| 20 | f32 | yMin, 24: yMax (world height, for vertex dequantization) |
| 28 | u32 | vertexCount |
| 32 | u32 | indexCount (multiple of 3, u16 indices) |
| 36 | u32 | vertexOffset (bytes from file start) |
| 40 | u32 | indexOffset (bytes from file start, 4-byte aligned) |
| 44..63 | — | reserved |

Each vertex is 12 bytes (interleaved): `u16 qx, u16 qy, u16 qz, i8 nx, i8 ny, i8 nz, 3 pad bytes`.
* Grid position: `gx = gxMin + qx/65535 * (gxMax - gxMin)` (same for `y` / `gz`); the cell of a
  vertex is `col = clamp(floor(gx), 0, width-1)`, `row = clamp(floor(gz), 0, height-1)`.
* Normals are signed bytes (`/127`), already in display space (grid X × colSpacing, height ×
  heightScale, grid Z × −rowSpacing) with triangle winding fixed to match.
* Index blocks are plain `u16` triangle lists (each mesh has < 65536 vertices).

The viewer places a vertex at `x = gridToWorldX(gx)`, `y = (y - seaLevel) * heightScale`,
`z = gridToWorldZ(gz)` and colours it from the active categorical layer by looking up its hex cell.
Sea/river chunks use glossier materials than land.

### terrain/heights.bin — "TKHG" v1

Little-endian. Header (16 bytes): `char[4] "TKHG"`, `u16 version = 1`, `u16 headerSize = 16`,
`u32 width`, `u32 height`; followed by `width * height` **u16** heights, row-major (`row 0` bottom,
same index order as `hexes.bin`):

```
h(row, col) = heightMin + (value / 65535) * (heightMax - heightMin)      (world height)
```

The raster holds the visible terrain surface (max of land / sea / river surfaces) at each hex cell
centre `(col + 0.5, row + 0.5)`; cells in river cut-outs are interpolated from neighbours. The
viewer bilinearly samples it for elevation read-outs, draped overlays, pins/labels, fly-to targets
and terrain ray picking.

### terrain/textures/albedo.bin — "TKTA" v1

Little-endian. Header (32 bytes):

| Offset | Type | Field |
|---:|---|---|
| 0 | char[4] | magic `TKTA` |
| 4 | u16 | version = 1 |
| 6 | u16 | headerSize = 32 |
| 8 | u32 | layerCount (32) |
| 12 | u32 | size (px, square: 512) |
| 16 | u8 | channels = 4 (RGBA8, sRGB) |
| 17..31 | — | reserved |

Followed by `layerCount` layers, each `size × size × 4` bytes RGBA8 (row 0 = top of the source
image; raw data is uploaded as a WebGL2 `TEXTURE_2D_ARRAY`, sampled with `sampler2DArray`, mipmaps
generated by the renderer). The layers are the game's campaign base-colour textures
(`terrain/textures/campaign/default/**`, 1024² BC7/DDS decoded and downscaled to `size` with
ImageMagick at build time), in the order of `texture_arrays.xml`'s `group_array` /
`base_colour_array` (index 0 `arid_1` … 31 `wetlands`).

### terrain/textures/blend.bin — "TKTB" v1

Little-endian. Header (16 bytes): `char[4] "TKTB"`, `u16 version = 1`, `u16 headerSize = 16`,
`u32 width`, `u32 height`; followed by `width × height` **u8** texture-layer indices (`0..31`,
row-major, **row 0 = south**, same continuous grid space as the terrain meshes: texel centre
`(gx, gz) = ((ox + 0.5) / texelsPerCell, (oy + 0.5) / texelsPerCell)`).

Provenance: derived from the game's `terrain/campaigns/<map>/global_map/global_blend.dds`
(7136 × 5620, 16-bit texels). Each texel is `(low byte = layer index 0..31 into
texture_arrays.xml, high byte = climate index 0..3)`; the DDS is mapped in grid space as
`gx = ix / 8` and `gz = 702.5 − iy / 8` (8 texels per hex cell; the extra 0.5 cell sits at the top).
The builder downsamples 8 → `blendTexelsPerCell` (4) texels per cell with a 2 × 2 majority vote so
layer boundaries stay crisp. `shroud_*` (texture groups 15..18, fog-of-war overlays) are never painted on the base map;
28 of 32 layers are used.

### terrain/textures/material.bin — "TKNM" v1

Little-endian. Header (32 bytes) identical to `TKTA`: `char[4] "TKNM"`, `u16 version = 1`,
`u16 headerSize = 32`, `u32 layerCount`, `u32 size`, `u8 channels = 4` (RGBA8, **linear**),
`u8 layout = 1` (`normal.xy_roughness_occlusion`), 14 reserved bytes. Followed by `layerCount`
layers of `size × size × 4` bytes:

| Channel | Meaning | Source DDS channel |
|---|---|---|
| R | tangent-space normal X, `(v · 2 − 1)` | alpha |
| G | tangent-space normal Y, `(v · 2 − 1)` | green |
| B | roughness (`0..1`) | red |
| A | ambient occlusion (`0..1`) | blue |

Provenance: the game's `normal_roughness_occlusion_array` entries in `texture_arrays.xml`
(32 packed BC3/DXT5nm maps, `*_normal_roughness_occlusion_map.dds` in `campaign/default/**`,
1024² downscaled to `size` via ImageMagick). The viewer reconstructs `normal.z = sqrt(1 − x² − y²)`,
applies the normal in a world-space tangent frame (`T = +X` projected onto the surface, `B = N × T`),
multiplies roughness into the land material, and modulates indirect light by occlusion. Toggled by
*Normal & roughness* in the Terrain surface panel.

### terrain/textures/snow.bin — "TKSN" v1

Little-endian. Header (32 bytes):

| Offset | Type | Field |
|---:|---|---|
| 0 | char[4] | magic `TKSN` |
| 4 | u16 | version = 1 |
| 6 | u16 | headerSize = 32 |
| 8 | u32 | maskWidth |
| 12 | u32 | maskHeight |
| 16 | u32 | seasonCount |
| 20 | u32 | texelsPerCell (2) |
| 24 | u32 | albedoSize (256) |
| 28 | u32 | reserved |

Followed by `seasonCount` R8 masks (`maskWidth × maskHeight` bytes each, **row 0 = south**, texel
centre `(gx, gz) = ((ox + 0.5) / texelsPerCell, (oy + 0.5) / texelsPerCell)`, mask layer order =
`manifest.terrain.textures.snow.seasons[]`), then `albedoSize × albedoSize × 4` bytes RGBA8 (sRGB)
of the tiling snow base colour. Provenance: `campaign/default/snow/3k_campaign_map_*_snowmask.dds`
(1784 × 1405 raw L8; the source's extra row and north-first orientation are resampled to grid space)
and `snow/campaign_snow_base_colour.dds`. Missing seasons fall back to `default`.

### terrain/textures/detail.bin — "TKDT" v1

Little-endian. Header (16 bytes): `char[4] "TKDT"`, `u16 version = 1`, `u16 headerSize = 16`,
`u32 size` (512), `u32 format = 1` (R8 normalized, 0.5 = neutral). Followed by `size × size` R8
bytes. Provenance: `campaign/default/medium_detail_map_colour.dds`, centred on its mean with 1.6×
contrast so the shader can multiply by `detail × 2`.

### Viewer sampling (textured terrain surface)

Land vertices are shaded by a custom `MeshStandardMaterial` (`onBeforeCompile`):

```glsl
gridUv = vec2((x / colSpacing + W/2) / W, (H/2 - z / rowSpacing) / H);   // world → grid
layer  = floor(texture2D(blend, gridUv).r * 255.0 + 0.5);                // NEAREST R8 lookup
tileUv = vec2(x, -z) / tileRepeat;                                       // world-space planar projection
albedo = texture(albedoArray, vec3(tileUv, layer)).rgb;
albedo *= mix(1.0, detail(tileUv * tileRepeat / detailRepeat) * 2.0, detailStrength);
snow   = smoothstep(0.18, 0.78, texture2D(snowMask, gridUv).r);          // seasonal mask
color  = mix(albedo * 1.4, snowAlbedo(tileUv) * 1.22, snow);
mat    = texture(materialArray, vec3(tileUv, layer));                    // normal.xy, rough, ao
```

The packed normal perturbs the geometric normal (strength 2.2, reduced under snow), roughness is
multiplied by `mat.b × 1.18` (snow → ≈ 0.8), and occlusion scales indirect light (`mat.a`). The
season selector swaps the snow mask and the seasonal vegetation textures; *Normal & roughness* and
*Detail overlay* toggle the material and detail contributions.

Vertex colours act as a highlight mask in this surface: neutral white, or dim/warm-bright when a
region is selected. Sea and river chunks always use categorical palette colours (the ground-type
palette in textured mode, the active base-style palette in layer-colour mode). The UI switch
*Terrain surface → Textures / Layer colours* toggles between the game textures and per-vertex
palette colouring.

### Calibration (THREE KINGDOMS `3k_main_map` family)

The terrain meshes in `terrain.pack` → `terrain/campaigns/3k_dlc07_main_map/` use world coordinates
`0..595.1 × 0..468` (16 × 13 tiles of 37.19375 units). The world → hex-cell transform is:

```
gx = 1.5 * worldX        gz = 1.5 * worldZ        (1 hex cell = 2/3 world units on both axes)
```

Verified against the game's `camera_heightmap.png` (Pearson r = 0.928 on vertex heights) and the
`map.hex` land/sea flags (≈ 91 % per-vertex agreement; residuals sit on the coastline). The terrain
covers grid cells `0..892.65 × 0..703` — the full 892 × 702 hex map (+ a sliver of the 13th tile row,
some river models reach gz 729.75). River cut-outs cover ≈ 19 300 of 626 184 hex centres (3.1 %).

---

## Vegetation (optional)

Campaign scatter (trees, bamboo, shrubs, rocks, farm foliage) parsed from the game's
`trees.campaign_tree_list` and its `.rigid_model_v2` tree models.

### manifest.vegetation

```jsonc
"vegetation": {
  "models": "vegetation/models.bin",
  "instances": "vegetation/instances.bin",
  "textures": [ { "index": 0, "file": "vegetation/tex/0_arid_trees_base_colour.webp", "name": "arid_trees_base_colour" }, … ],
  "counts": { "types": 51, "instances": 112319, "trees": 105178, "rocks": 6917, "foliage": 224,
              "vertices": 7482, "triangles": 14694951 },
  "render": { "scale": 1.6, "lod": 2, "textureSize": 512 },
  "seasonTextures": {                             // optional seasonal base-colour overrides
    "autumn": { "5": 10 }, "harvest": { "5": 10 }, "spring": { "5": 9 },
    "summer": { "1": 8 }, "winter": { "0": 7, "5": 11 }
  }
}
```

* `counts.instances/trees/rocks/foliage` — scatter instances (trees = 38-byte list records, rocks/shrubs = 22-byte,
  farm foliage/flowers = 34-byte). `counts.vertices` is the model geometry total; `counts.triangles` is the
  rendered total (instances × per-type triangle count at the exported LOD).
* `render.scale` — viewer units per world unit applied to every instance (uniform scale, default 1.6).
* `render.lod` — LOD index exported from each model's LOD chain (0 = highest detail; default 2).
* `render.textureSize` — max size of the converted WebP base-colour textures.
* `seasonTextures` — optional map `season id → { base texture index → alternate texture index }`.
  When a season is active, each vegetation mesh using base texture `i` switches to the mapped
  seasonal atlas (e.g. temperate trees: base = summer, `spring` → spring blossom atlas,
  `autumn`/`harvest` → autumn foliage, `winter` → bare/winter atlas; cold-climate firs: base =
  winter, spring/summer/autumn/harvest → summer atlas; arid poplars: winter → winter atlas).
  Alternates are discovered from season-suffixed `*_<season>_base_colour.dds` files next to the
  base textures and converted to WebP as extra entries in `textures[]`. Unmapped seasons use the
  base texture; the `default` season always uses the base textures.
* The viewer only draws vegetation in Terrain 3D mode, when the `vegetation` layer is enabled and the camera
  distance is below **1500 viewer units** (so far-overview views stay clean and cheap; zoom in to see trees).

### vegetation/models.bin — "TKVG" v1

Little-endian. Header (32 bytes):

| Offset | Type | Field |
|---:|---|---|
| 0 | char[4] | magic `TKVG` |
| 4 | u16 | version = 1 |
| 6 | u16 | headerSize = 32 |
| 8 | u32 | typeCount |
| 12 | u32 | totalVertexCount |
| 16 | u32 | totalIndexCount |
| 20 | u32 | stringBlobOffset |
| 24 | u32 | stringBlobSize |
| 28 | u32 | reserved |

`typeCount` entries of 48 bytes:

| Offset | Type | Field |
|---:|---|---|
| 0 | u8 | kind: `0` tree, `1` rock/shrub, `2` farm foliage / flowers |
| 1 | u8 | texture index (into `manifest.vegetation.textures`; `255` none) |
| 2 | u8 | LOD index exported |
| 4 | u32 | vertexOffset |
| 8 | u32 | vertexCount |
| 12 | u32 | indexOffset |
| 16 | u32 | indexCount (u16 triangle list) |
| 20 | f32 | model height (maxY − minY, viewer-local units) |
| 24 | u32 | nameOffset (absolute file offset into the string blob) |
| 28 | u16 | nameLength |
| 30..47 | — | reserved |

Each vertex is 24 bytes: `f32 x, f32 y, f32 z` (model-local **viewer** space: x east, y up, z south —
i.e. game x, y, −z with the material pivot baked in; world units), `f32 u, f32 v` (top-left origin, matched
by textures loaded with `flipY = false`), `i8 nx, i8 ny, i8 nz` (normalized, `/127`), 1 pad byte.
Triangle winding agrees with the stored normals.

### vegetation/instances.bin — "TKVI" v1

Header (16 bytes): `char[4] "TKVI"`, `u16 version = 1`, `u16 headerSize = 16`, `u32 count`, `u32 reserved`.
Followed by `count` records of 16 bytes: `f32 x, f32 y, f32 z` (game world coordinates in world units),
`u16 typeIndex`, `u8 variant (0..5)`, `u8 pad`. Records are sorted by `typeIndex`.

Placement: viewer position `x = 1.5·colSpacing·x − W·colSpacing/2`, `z = H·rowSpacing/2 − 1.5·rowSpacing·z`,
`y = (y − seaLevel)·heightScale`; yaw = `variant · 60°` + deterministic jitter; uniform scale `render.scale`.

### Source data & build

`trees.campaign_tree_list` (fast.pack → `campaign_maps/3k_main_map/display/trees/`) is a sequence of type blocks
`[u16 nameLen][name][u32 count][count × record]`; record sizes 38 (trees), 22 (rocks/shrubs) and 34 (farm
foliage/flowers) bytes; every record begins `f32 x, f32 y, f32 z, u8 1, u8 variant`. Block names map to model
files by name, ignoring season words and variant digits (`bamboo_1` → `bamboo_1_summer`). Models are RMV2 v8
`WeightedMaterial` parts (Static vertex format 0 or Sway 12/108) with multiple LODs; the builder bakes each
pivot into the vertices, drops vertex colours, and exports the selected LOD merged per type. Base-colour DDS
textures (leaf/bark/rock atlases with alpha) are converted to WebP via ImageMagick; seasonal atlases are added
by grouping `*_base_colour.dds` files by their season-stripped name (spring / summer / autumn / harvest / winter).

---

## Validation notes

* Every region id in `hexes.region` is either `0xFFFF` or a valid `regions.json` index.
* `ground` values index the combined palette (`land` entries first, then `sea`).
* `terrain/meshes.bin` chunk kinds are `0 | 1 | 2`; u16 indices must be `< vertexCount`; chunk
  tables must sum to the header totals.
* `terrain/heights.bin` dimensions must equal `grid.width × grid.height`.
* `vegetation/models.bin` type kinds are `0 | 1 | 2`; texture indices are `< textures.length` or `255`; u16 indices are `< vertexCount`.
* `vegetation/instances.bin` `typeIndex` values are `< typeCount`.
* `terrain/textures/albedo.bin` layer count must match `textures.layers.length`; `blend.bin`
  dimensions must equal `grid.width × blendTexelsPerCell` and `grid.height × blendTexelsPerCell`;
  every blend index must be `< layerCount`.
* `material.bin`, when present, must have the same `layerCount` and `size` as `albedo.bin`; `snow.bin`
  season count must match `textures.snow.seasons.length` and `defaultSeason` must name one of them;
  `detail.bin` size must match `textures.detail.size`.
* `vegetation.seasonTextures` keys must be season ids; mapped base and alternate indices must be
  `< textures.length`.
* `files.factions` / `files.characters` are either both present (startpos enrichment) or both absent.
  Every `regions[].factionId` is a valid index into `factions.json`; a `factions` layer palette value
  is a faction `id`; `characters[].factionId` is valid, `col`/`row` are inside the grid and
  `characters[].regionId` is `-1` or a valid region id.
* Builder output is deterministic apart from `manifest.builtAt` / timestamps in headers.
* The bundle is **derived from game data**: keep built bundles out of source control.
