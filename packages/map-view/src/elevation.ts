import type { Bundle } from './types';

/**
 * Sampling helpers for the bundle's elevation raster (`terrain/heights.bin`).
 * `bundle.elevation[row * width + col]` is the visible terrain surface height at the centre of
 * hex (col,row) — continuous rect-grid coordinates (col+0.5, row+0.5) — quantized u16 between
 * `manifest.terrain.grid.heightMin` and `heightMax` (world height units).
 */

export function hasElevation(bundle: Bundle): boolean {
  return bundle.elevation !== null && Boolean(bundle.manifest.terrain);
}

/** World-space terrain height at the centre of hex (col,row). */
export function cellHeightWorld(bundle: Bundle, col: number, row: number): number {
  const el = bundle.elevation;
  const t = bundle.manifest.terrain;
  if (!el || !t) return 0;
  const c = Math.max(0, Math.min(bundle.width - 1, Math.round(col)));
  const r = Math.max(0, Math.min(bundle.height - 1, Math.round(row)));
  const q = el[r * bundle.width + c];
  return t.grid.heightMin + (q / 65535) * (t.grid.heightMax - t.grid.heightMin);
}

/** Bilinear terrain height at continuous grid coordinates (u,v). */
export function gridHeightWorld(bundle: Bundle, u: number, v: number): number {
  const el = bundle.elevation;
  const t = bundle.manifest.terrain;
  if (!el || !t) return 0;
  const W = bundle.width, H = bundle.height;
  const gx = Math.max(0, Math.min(W - 1, u - 0.5));
  const gz = Math.max(0, Math.min(H - 1, v - 0.5));
  const c0 = Math.floor(gx), r0 = Math.floor(gz);
  const c1 = Math.min(W - 1, c0 + 1), r1 = Math.min(H - 1, r0 + 1);
  const fx = gx - c0, fz = gz - r0;
  const q00 = el[r0 * W + c0], q10 = el[r0 * W + c1];
  const q01 = el[r1 * W + c0], q11 = el[r1 * W + c1];
  const q = (q00 * (1 - fx) + q10 * fx) * (1 - fz) + (q01 * (1 - fx) + q11 * fx) * fz;
  return t.grid.heightMin + (q / 65535) * (t.grid.heightMax - t.grid.heightMin);
}

/** Viewer Y for a world-space height in the active terrain rendering (sea level maps to 0). */
export function displayY(bundle: Bundle, heightWorld: number): number {
  const t = bundle.manifest.terrain;
  if (!t) return 0;
  return (heightWorld - t.grid.seaLevel) * t.render.heightScale;
}

export function cellDisplayY(bundle: Bundle, col: number, row: number): number {
  return displayY(bundle, cellHeightWorld(bundle, col, row));
}

export function gridDisplayY(bundle: Bundle, u: number, v: number): number {
  return displayY(bundle, gridHeightWorld(bundle, u, v));
}
