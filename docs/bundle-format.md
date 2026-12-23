# MapBundle format — schema v1

A **MapBundle** is a static folder that fully describes one campaign map for the viewer.
The data side (`packages/map-builder`) knows Total War: THREE KINGDOMS; the render side
(`packages/map-view`) only knows this format.

```
<bundle>/
  manifest.json      map metadata, grid transform, layer definitions, palettes
  hexes.bin          packed per-hex data (little-endian)
  regions.json       regions (id = index used by hexes.bin)
  settlements.json   main settlements + ports (town-slot clusters)
  aois.json          painted areas of interest
  raster/            optional illustrated map + minimap (webp/png)
```

All JSON is UTF-8. Coordinates `(col, row)` are hex grid coordinates: `col` ∈ `[0, width)`,
`row` ∈ `[0, height)`, `row 0` at the **bottom** (south) of the map. Index = `row * width + col`.

---

## manifest.json

| Field | Meaning |
|---|---|
| `schemaVersion` | `1` |
| `mapId`, `title`, `game`, `builtAt` | identity / provenance |
| `source` | `{ hexFile, hexMinorVersion, template, rpfmDb }` — where the bundle came from |
| `grid` | `{ width, height, layout: "flat-top-odd-q", rowZero: "bottom", size, colSpacing, rowSpacing, oddColOffset }` |
| `counts` | quick stats for UI |
| `files` | names of the sibling data files |
| `baseStyles` | ids of the categorical layers eligible as the "base style" selector |
| `layers` | ordered layer definitions (see below) |
| `render` | `{ relief: { minHeight, maxHeight }, gap }` — how the renderer turns `relief` into height and shrinks hex tiles for gaps |
| `raster` | optional `{ overlay?, minimap? }` relative paths |

### Layer kinds

```jsonc
// 1) categorical hex choropleth (used as base style)
{ "id": "ground", "name": "Ground types", "kind": "hex-categorical", "field": "ground",
  "group": "base", "defaultVisible": true, "description": "…",
  "palette": [ { "value": 0, "key": "dense_forest", "label": "Dense Forest", "color": "#2e5a39", "group": "land" }, … ] }

// 2) edge / network ribbons
{ "id": "roads", "name": "Roads", "kind": "hex-edge", "edge": "road",
  "color": "#f4c552", "width": 0.085, "defaultVisible": true, "description": "…" }

// 3) points (pins + HTML labels)
{ "id": "settlements", "name": "Settlements & ports", "kind": "points", "source": "settlements",
  "defaultVisible": true,
  "types": [ { "key": "settlement", "label": "Settlement", "color": "#f2c14e" },
             { "key": "port", "label": "Port", "color": "#59b7ff" } ] }
```

`field` is one of `ground | climate | attrition`; `edge` is one of `road | river | trade | border`;
`source` is one of `settlements | aois`. Palette `value`s match the byte stored in `hexes.bin`;
`0xff` means "none" (rendered neutral).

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
```

Hex corners sit at angles `k * 60°` (`cos`, `-sin` in x/z). Edge `k` connects corners
`(1 - k) mod 6` and `(2 - k) mod 6`.

### Rectangular "paper map" mapping (rasters)

The game's lookup/minimap images (and CAIME's `LookupImageExporter`) treat the hex grid as a
simple rectangular grid, flipped vertically (nearest-neighbour upscale, row 0 at the bottom).
The viewer's paper plane therefore maps `col → x`, `row → z` linearly:

```
rectW = width  * colSpacing          rectH = height * rowSpacing
x(col) = (col + 0.5 - width  / 2) * colSpacing
z(row) = (height / 2 - row - 0.5) * rowSpacing
```

`raster/overlay` is drawn on a plane of `rectW × rectH` at the origin; picking in paper mode
maps a world point back with `col = floor(x / colSpacing + width / 2)`,
`row = floor(height / 2 - 0.5 - z / rowSpacing)`.

---

## JSON files

**regions.json** — array indexed by `id` (matches `hexes.region`):

```jsonc
{ "id": 1, "key": "3k_dlc06_hangu_pass", "name": "Hangu Pass",
  "province": "3k_dlc06_province_hangu_pass", "provinceName": "Hangu Pass",
  "isCapital": true, "colour": "#C89664", "isSea": false, "playable": true,
  "hexCount": 107, "centroid": { "col": 386, "row": 480 },
  "bounds": { "colMin": 380, "rowMin": 472, "colMax": 393, "rowMax": 489 } }
```

**settlements.json** — connected town-slot clusters:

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

---

## Validation notes

* Every region id in `hexes.region` is either `0xFFFF` or a valid `regions.json` index.
* `ground` values index the combined palette (`land` entries first, then `sea`).
* Builder output is deterministic apart from `manifest.builtAt` / timestamps in headers.
* The bundle is **derived from game data**: keep built bundles out of source control.
