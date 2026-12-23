import type { MapManifest } from './types';

export type GridSpec = MapManifest['grid'];

export interface GridFrame {
  /** Viewer-world position of hex (0,0) center offset (so the map is centered on the origin). */
  cx: number;
  cy: number;
  /** Half extents of the map (hex mode, viewer world units). */
  halfW: number;
  halfH: number;
}

export const DIRS_EVEN: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 0], [1, -1], [0, -1], [-1, -1], [-1, 0],
];
export const DIRS_ODD: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 1], [1, 0], [0, -1], [-1, 0], [-1, 1],
];

export function makeFrame(g: GridSpec): GridFrame {
  const cx = ((g.width - 1) * g.colSpacing) / 2;
  const cy = ((g.height - 1) * g.rowSpacing + g.oddColOffset) / 2;
  const halfW = (g.width * g.colSpacing) / 2 + g.size;
  const halfH = (g.height * g.rowSpacing) / 2 + g.size;
  return { cx, cy, halfW, halfH };
}

/** Neighbour index in direction `dir` (0..5, CAIME flat-top direction order), or -1. */
export function neighborIndex(col: number, row: number, dir: number, g: GridSpec): number {
  const d = (col & 1) ? DIRS_ODD[dir] : DIRS_EVEN[dir];
  const nc = col + d[0];
  const nr = row + d[1];
  if (nc < 0 || nc >= g.width || nr < 0 || nr >= g.height) return -1;
  return nr * g.width + nc;
}

/** Center of hex (col,row) in viewer world space (X east, Z south; north is -Z). */
export function hexWorldX(col: number, g: GridSpec, f: GridFrame): number {
  return col * g.colSpacing - f.cx;
}
export function hexWorldZ(col: number, row: number, g: GridSpec, f: GridFrame): number {
  const y = row * g.rowSpacing + ((col & 1) ? g.oddColOffset : 0) - f.cy;
  return -y;
}

/** Nearest hex index for a viewer-world point (x, z); -1 when outside the grid. */
export function worldToHexIndex(x: number, z: number, g: GridSpec, f: GridFrame): number {
  const y = -z + f.cy;
  const xg = x + f.cx;
  const approxCol = Math.round(xg / g.colSpacing);
  let best = -1;
  let bestD = Infinity;
  for (let dc = -1; dc <= 1; dc++) {
    const col = approxCol + dc;
    if (col < 0 || col >= g.width) continue;
    const base = (col & 1) ? g.oddColOffset : 0;
    const approxRow = Math.round((y - base) / g.rowSpacing);
    for (let dr = -1; dr <= 1; dr++) {
      const row = approxRow + dr;
      if (row < 0 || row >= g.height) continue;
      const gx = col * g.colSpacing;
      const gy = row * g.rowSpacing + base;
      const d = (gx - xg) * (gx - xg) + (gy - y) * (gy - y);
      if (d < bestD) { bestD = d; best = row * g.width + col; }
    }
  }
  return best;
}

// ------------------------------------------------------------------ continuous rectangular grid mapping
// `u` runs 0..width (west→east, cell col spans [col, col+1) with centre col+0.5) and `v` runs 0..height
// (south→north, cell row spans [row, row+1) with centre row+0.5). Terrain meshes and the illustrated
// overlay rasters live in this space; pixel/cell centres match `rectWorldX(col)` / `rectWorldZ(row)`.

export function gridToWorldX(u: number, g: GridSpec): number {
  return (u - g.width / 2) * g.colSpacing;
}
export function gridToWorldZ(v: number, g: GridSpec): number {
  return (g.height / 2 - v) * g.rowSpacing;
}
export function worldToGridX(x: number, g: GridSpec): number {
  return x / g.colSpacing + g.width / 2;
}
export function worldToGridZ(z: number, g: GridSpec): number {
  return g.height / 2 - z / g.rowSpacing;
}

// ------------------------------------------------------------------ rectangular "paper map" mapping
// The game's lookup/minimap images map the hex grid as a simple rectangular grid, flipped vertically
// (row 0 at the bottom) — see CAIME LookupImageExporter (FlipRawDataVert + nearest neighbour).

export function rectWorldX(col: number, g: GridSpec): number {
  return (col + 0.5 - g.width / 2) * g.colSpacing;
}
export function rectWorldZ(row: number, g: GridSpec): number {
  return (g.height / 2 - row - 0.5) * g.rowSpacing;
}

export function rectToHexIndex(x: number, z: number, g: GridSpec): number {
  const col = Math.floor(x / g.colSpacing + g.width / 2);
  const row = Math.floor(g.height / 2 - 0.5 - z / g.rowSpacing);
  if (col < 0 || col >= g.width || row < 0 || row >= g.height) return -1;
  return row * g.width + col;
}

/** Width/height (viewer units) of the rectangular paper plane. */
export function rectSize(g: GridSpec): { w: number; h: number } {
  return { w: g.width * g.colSpacing, h: g.height * g.rowSpacing };
}

export function popcount6(mask: number): number {
  let n = 0;
  let m = mask & 0x3f;
  while (m) { n += m & 1; m >>= 1; }
  return n;
}
