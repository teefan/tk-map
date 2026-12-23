import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseRmv2 } from './rmv2.ts';
import type { TerrainTexturesManifest } from './terrain-textures.ts';

/**
 * Terrain pipeline for THREE KINGDOMS campaign maps.
 *
 * The game ships the campaign terrain in `terrain.pack` → `terrain/campaigns/<map>/`:
 *   global_meshes/  land_mesh_N.rigid_model_v2 (ground, incl. sea bed) + sea_mesh_N.rigid_model_v2
 *                   (water surface: sea + lakes) — 170 + 125 tiles of 37.19375 world units
 *   models/         river_N.wsmodel.rigid_model_v2 — 24 river water surfaces (pivot-relative)
 *
 * Calibration (world → hex grid, in hex-cell units):
 *   gx = 1.5 * worldX,   gz = 1.5 * worldZ
 * 1 hex cell = 2/3 world units on both axes. Verified against the game's own
 * `camera_heightmap.png` (Pearson r = 0.928 for vertex heights) and the `map.hex`
 * land/sea flags (91 % per-vertex agreement; residuals lie on the coastline). The terrain
 * covers grid cells 0..892.65 × 0..703, i.e. the 892 × 702 hex map. Vertices are stored in
 * grid space (gx, height, gz) and rendered with the rectangular grid mapping (the same
 * coordinate system as the illustrated overlay / camera heightmap).
 *
 * The terrain meshes leave narrow cut-outs for rivers and lakes (≈ 1 % of land area);
 * river water surfaces & the sea mesh fill the major ones. `heights.bin` (visible surface
 * height per hex centre, river cut-outs interpolated from neighbours) is used for draping
 * overlays, pins and labels.
 *
 * Output files (see docs/bundle-format.md):
 *   terrain/meshes.bin  "TKTR" v1 — chunked meshes: u16 quantized grid positions, i8 normals, u16 indices
 *   terrain/heights.bin "TKHG" v1 — per-hex visible surface height (u16)
 */

export const TERRAIN_MESHES_MAGIC = 'TKTR';
export const TERRAIN_HEIGHTS_MAGIC = 'TKHG';
export const TERRAIN_VERSION = 1;
export const TERRAIN_MESHES_HEADER_SIZE = 64;
export const TERRAIN_MESH_ENTRY_SIZE = 64;
export const TERRAIN_HEIGHTS_HEADER_SIZE = 16;

export const MESH_KIND_LAND = 0;
export const MESH_KIND_SEA = 1;
export const MESH_KIND_WATER = 2; // rivers
/** Water colour shown through the river cut-outs in the terrain meshes (terrain mode clear colour). */
export const TERRAIN_GAP_COLOUR = '#143a57';

export interface TerrainBuildOptions {
  /** Directories with land_mesh_* / sea_mesh_* tiles and river_* models (.rigid_model_v2). */
  dirs: string[];
  /** Hex grid columns (892) — sizes the elevation raster. */
  gridWidth: number;
  /** Hex grid rows (702). */
  gridHeight: number;
  /** Viewer units per hex column (1.5) / row (sqrt 3). Used to bake normals. */
  colSpacing: number;
  rowSpacing: number;
  /** Viewer units per world height unit (render + normals). */
  heightScale: number;
  /** Hex cells per world unit (default 1.5 on both axes). */
  colPerUnit?: number;
  rowPerUnit?: number;
  onLog?: (msg: string) => void;
}

export interface TerrainManifestBlock {
  data: string;
  heights: string;
  counts: { meshes: number; landMeshes: number; seaMeshes: number; waterMeshes: number; vertices: number; triangles: number };
  grid: { width: number; height: number; seaLevel: number; heightMin: number; heightMax: number };
  render: { heightScale: number; gapColour: string };
  /** Optional textured-terrain data (albedo texture array + layer blend raster). */
  textures?: TerrainTexturesManifest;
}

export interface TerrainBuildResult {
  meshesBin: Uint8Array;
  heightsBin: Uint8Array;
  manifest: TerrainManifestBlock;
  stats: {
    heightMin: number; heightMax: number; meanHeight: number;
    seaLevel: number; meshes: number; landMeshes: number; seaMeshes: number; waterMeshes: number;
    vertices: number; triangles: number; missingHeights: number; filledHeights: number;
  };
}

interface WorkMesh {
  kind: number; // 0 land, 1 sea, 2 water
  name: string;
  positions: Float32Array; // world xyz
  indices: Uint16Array;
  vertexCount: number;
  triCount: number;
  gxMin: number; gxMax: number; gzMin: number; gzMax: number;
  yMin: number; yMax: number;
  normals?: Int8Array;
  flipped?: boolean;
}

function align4(n: number): number {
  return (n + 3) & ~3;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function classify(name: string): number | null {
  if (/^land_mesh_\d+\.rigid_model_v2$/.test(name)) return MESH_KIND_LAND;
  if (/^sea_mesh_\d+\.rigid_model_v2$/.test(name)) return MESH_KIND_SEA;
  if (/^river_.*\.rigid_model_v2$/.test(name)) return MESH_KIND_WATER;
  return null;
}

export function buildTerrain(opts: TerrainBuildOptions): TerrainBuildResult {
  const log = opts.onLog ?? (() => {});
  const colPerUnit = opts.colPerUnit ?? 1.5;
  const rowPerUnit = opts.rowPerUnit ?? 1.5;
  const W = opts.gridWidth;
  const H = opts.gridHeight;

  // ---------------------------------------------------------------- load meshes
  const entries: Array<{ dir: string; name: string; kind: number }> = [];
  for (const dir of opts.dirs) {
    for (const name of readdirSync(dir)) {
      const kind = classify(name);
      if (kind !== null) entries.push({ dir, name, kind });
    }
  }
  if (!entries.length) {
    throw new Error(`No terrain meshes found in: ${opts.dirs.join(', ')} (expected land_mesh_*/sea_mesh_*/river_* .rigid_model_v2)`);
  }
  const rank = (e: { kind: number; name: string }) => {
    const n = e.name.startsWith('river_') ? -1 : parseInt(e.name.match(/\d+/)?.[0] ?? '0', 10);
    return e.kind * 100000 + n;
  };
  entries.sort((a, b) => rank(a) - rank(b));

  let seaLevel = 0;
  let yGlobalMin = Infinity, yGlobalMax = -Infinity;
  const ySamplesForSea: number[] = [];
  const raw: WorkMesh[] = [];

  for (const e of entries) {
    const buf = readFileSync(join(e.dir, e.name));
    const parsed = parseRmv2(buf, e.name);
    for (let pi = 0; pi < parsed.length; pi++) {
      const m = parsed[pi];
      if (m.vertexCount === 0 || m.triangleCount === 0) continue;
      const pos = m.positions;
      let gxMin = Infinity, gxMax = -Infinity, gzMin = Infinity, gzMax = -Infinity;
      let yMin = Infinity, yMax = -Infinity;
      for (let i = 0; i < m.vertexCount; i++) {
        const gx = pos[i * 3] * colPerUnit;
        const gz = pos[i * 3 + 2] * rowPerUnit;
        const y = pos[i * 3 + 1];
        if (gx < gxMin) gxMin = gx;
        if (gx > gxMax) gxMax = gx;
        if (gz < gzMin) gzMin = gz;
        if (gz > gzMax) gzMax = gz;
        if (y < yMin) yMin = y;
        if (y > yMax) yMax = y;
        if (e.kind === MESH_KIND_SEA && (i & 7) === 0) ySamplesForSea.push(y);
      }
      if (yMin < yGlobalMin) yGlobalMin = yMin;
      if (yMax > yGlobalMax) yGlobalMax = yMax;
      raw.push({
        kind: e.kind, name: parsed.length > 1 ? `${e.name}#${pi}` : e.name,
        positions: pos, indices: m.indices, vertexCount: m.vertexCount, triCount: m.triangleCount,
        gxMin, gxMax, gzMin, gzMax, yMin, yMax,
      });
    }
  }
  if (!raw.length) throw new Error(`No terrain geometry found in: ${opts.dirs.join(', ')}`);

  // Sea level: modal height of the sea-surface meshes (≈ -1.03 in 3K).
  if (ySamplesForSea.length) {
    const hist = new Map<number, number>();
    for (const y of ySamplesForSea) {
      const k = Math.round(y * 100) / 100;
      hist.set(k, (hist.get(k) ?? 0) + 1);
    }
    let best = 0, bestN = -1;
    for (const [k, n] of hist) if (n > bestN) { bestN = n; best = k; }
    seaLevel = best;
  }
  yGlobalMin = Math.min(yGlobalMin, seaLevel);
  yGlobalMax = Math.max(yGlobalMax, seaLevel);
  const heightRange = Math.max(1e-6, yGlobalMax - yGlobalMin);
  const landN = raw.filter((m) => m.kind === MESH_KIND_LAND).length;
  const seaN = raw.filter((m) => m.kind === MESH_KIND_SEA).length;
  const waterN = raw.filter((m) => m.kind === MESH_KIND_WATER).length;
  const maxGx = Math.max(...raw.map((m) => m.gxMax));
  const maxGz = Math.max(...raw.map((m) => m.gzMax));
  log(`  terrain: ${raw.length} meshes (${landN} land, ${seaN} sea, ${waterN} river), extent ${maxGx.toFixed(2)} × ${maxGz.toFixed(2)} cells`);
  log(`  terrain heights: ${yGlobalMin.toFixed(3)} .. ${yGlobalMax.toFixed(3)} (sea level ${seaLevel.toFixed(2)})`);

  // ---------------------------------------------------------------- elevation raster (hex centres)
  const heights = new Float32Array(W * H).fill(-Infinity);
  const covered = new Uint8Array(W * H);
  const B = 16; // buckets per axis per mesh
  for (const m of raw) {
    const pos = m.positions, idx = m.indices;
    const bw = m.gxMax - m.gxMin, bh = m.gzMax - m.gzMin;
    if (bw <= 0 || bh <= 0) continue;
    const buckets: number[][] = Array.from({ length: B * B }, () => []);
    for (let t = 0; t < m.triCount; t++) {
      const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
      const ax = pos[a * 3] * colPerUnit, az = pos[a * 3 + 2] * rowPerUnit;
      const bx = pos[b * 3] * colPerUnit, bz = pos[b * 3 + 2] * rowPerUnit;
      const cx = pos[c * 3] * colPerUnit, cz = pos[c * 3 + 2] * rowPerUnit;
      const tMinX = Math.min(ax, bx, cx), tMaxX = Math.max(ax, bx, cx);
      const tMinZ = Math.min(az, bz, cz), tMaxZ = Math.max(az, bz, cz);
      const x0 = Math.max(0, Math.min(B - 1, Math.floor(((tMinX - m.gxMin) / bw) * B)));
      const x1 = Math.max(0, Math.min(B - 1, Math.floor(((tMaxX - m.gxMin) / bw) * B)));
      const z0 = Math.max(0, Math.min(B - 1, Math.floor(((tMinZ - m.gzMin) / bh) * B)));
      const z1 = Math.max(0, Math.min(B - 1, Math.floor(((tMaxZ - m.gzMin) / bh) * B)));
      for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) buckets[z * B + x].push(t);
    }
    const colStart = Math.max(0, Math.ceil(m.gxMin - 0.5));
    const colEnd = Math.min(W - 1, Math.floor(m.gxMax - 0.5));
    const rowStart = Math.max(0, Math.ceil(m.gzMin - 0.5));
    const rowEnd = Math.min(H - 1, Math.floor(m.gzMax - 0.5));
    for (let row = rowStart; row <= rowEnd; row++) {
      const v = row + 0.5;
      for (let col = colStart; col <= colEnd; col++) {
        const u = col + 0.5;
        const bx = Math.max(0, Math.min(B - 1, Math.floor(((u - m.gxMin) / bw) * B)));
        const bz = Math.max(0, Math.min(B - 1, Math.floor(((v - m.gzMin) / bh) * B)));
        const list = buckets[bz * B + bx];
        for (let k = 0; k < list.length; k++) {
          const t = list[k];
          const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
          const ax = pos[a * 3] * colPerUnit, az = pos[a * 3 + 2] * rowPerUnit;
          const bx2 = pos[b * 3] * colPerUnit, bz2 = pos[b * 3 + 2] * rowPerUnit;
          const cx = pos[c * 3] * colPerUnit, cz = pos[c * 3 + 2] * rowPerUnit;
          const den = (bz2 - cz) * (ax - cx) + (cx - bx2) * (az - cz);
          if (Math.abs(den) < 1e-12) continue;
          const l1 = ((bz2 - cz) * (u - cx) + (cx - bx2) * (v - cz)) / den;
          const l2 = ((cz - az) * (u - cx) + (ax - cx) * (v - cz)) / den;
          const l3 = 1 - l1 - l2;
          if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) continue;
          const y = l1 * pos[a * 3 + 1] + l2 * pos[b * 3 + 1] + l3 * pos[c * 3 + 1];
          const hIdx = row * W + col;
          if (y > heights[hIdx]) heights[hIdx] = y;
          covered[hIdx] = 1;
        }
      }
    }
  }
  let missingHeights = 0;
  for (let i = 0; i < W * H; i++) if (!covered[i]) missingHeights++;
  // River / lake cut-outs are narrow: fill uncovered hex centres from their covered neighbours.
  let filledHeights = 0;
  for (let pass = 0; pass < 64; pass++) {
    const updates: number[] = [];
    for (let row = 0; row < H; row++) {
      for (let col = 0; col < W; col++) {
        const i = row * W + col;
        if (covered[i]) continue;
        let sum = 0, n = 0;
        for (let dr = -1; dr <= 1; dr++) {
          const rr = row + dr;
          if (rr < 0 || rr >= H) continue;
          for (let dc = -1; dc <= 1; dc++) {
            const cc = col + dc;
            if (cc < 0 || cc >= W || (dr === 0 && dc === 0)) continue;
            const j = rr * W + cc;
            if (covered[j]) { sum += heights[j]; n++; }
          }
        }
        if (n > 0) updates.push(i, sum / n);
      }
    }
    if (!updates.length) break;
    for (let k = 0; k < updates.length; k += 2) {
      heights[updates[k]] = updates[k + 1];
      covered[updates[k]] = 1;
      filledHeights++;
    }
  }
  for (let i = 0; i < W * H; i++) if (!covered[i]) heights[i] = seaLevel;
  let sumH = 0;
  for (let i = 0; i < heights.length; i++) sumH += heights[i];
  log(`  terrain elevation raster: ${W}×${H} hex centres, ${missingHeights} cut-out cells (${filledHeights} interpolated from neighbours)`);

  // ---------------------------------------------------------------- normals (display space) + winding
  const hs = opts.heightScale;
  const cs = opts.colSpacing, rs = opts.rowSpacing;
  for (const m of raw) {
    const pos = m.positions, idx = m.indices;
    const acc = new Float32Array(m.vertexCount * 3);
    let sumFaceY = 0;
    for (let t = 0; t < m.triCount; t++) {
      const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
      const ax = pos[a * 3] * colPerUnit * cs, ay = (pos[a * 3 + 1] - seaLevel) * hs, az = -pos[a * 3 + 2] * rowPerUnit * rs;
      const bx = pos[b * 3] * colPerUnit * cs, by = (pos[b * 3 + 1] - seaLevel) * hs, bz = -pos[b * 3 + 2] * rowPerUnit * rs;
      const cx = pos[c * 3] * colPerUnit * cs, cy = (pos[c * 3 + 1] - seaLevel) * hs, cz = -pos[c * 3 + 2] * rowPerUnit * rs;
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      sumFaceY += ny;
      acc[a * 3] += nx; acc[a * 3 + 1] += ny; acc[a * 3 + 2] += nz;
      acc[b * 3] += nx; acc[b * 3 + 1] += ny; acc[b * 3 + 2] += nz;
      acc[c * 3] += nx; acc[c * 3 + 1] += ny; acc[c * 3 + 2] += nz;
    }
    const flipped = sumFaceY < 0;
    const vc = m.vertexCount;
    const normals = new Int8Array(vc * 3);
    for (let v = 0; v < vc; v++) {
      let nx = acc[v * 3], ny = acc[v * 3 + 1], nz = acc[v * 3 + 2];
      if (flipped) { nx = -nx; ny = -ny; nz = -nz; }
      // Lift near-vertical normals slightly: baked normals are tuned for a specific
      // heightScale; the clamp keeps flat river/sea sheets facing up.
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-12) { normals[v * 3] = 0; normals[v * 3 + 1] = 127; normals[v * 3 + 2] = 0; continue; }
      nx /= len; ny /= len; nz /= len;
      normals[v * 3] = Math.max(-127, Math.min(127, Math.round(nx * 127)));
      normals[v * 3 + 1] = Math.max(-127, Math.min(127, Math.round(ny * 127)));
      normals[v * 3 + 2] = Math.max(-127, Math.min(127, Math.round(nz * 127)));
    }
    m.normals = normals;
    m.flipped = flipped;
  }

  // ---------------------------------------------------------------- meshes.bin
  const meshCount = raw.length;
  let totalVerts = 0, totalIdx = 0;
  for (const m of raw) { totalVerts += m.vertexCount; totalIdx += m.indices.length; }
  let cursor = TERRAIN_MESHES_HEADER_SIZE + meshCount * TERRAIN_MESH_ENTRY_SIZE;
  const layout = raw.map((m) => {
    const vc = m.vertexCount;
    const vOff = align4(cursor);
    cursor = vOff + vc * 12;
    const iOff = align4(cursor);
    cursor = iOff + m.indices.length * 2;
    return { vOff, iOff, vc };
  });
  const totalSize = align4(cursor);
  const bin = Buffer.alloc(totalSize);
  const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);

  // header (64 bytes)
  bin.write('TKTR', 0, 'latin1');
  view.setUint16(4, TERRAIN_VERSION, true);
  view.setUint16(6, TERRAIN_MESHES_HEADER_SIZE, true);
  view.setUint32(8, meshCount, true);
  view.setUint32(12, totalVerts, true);
  view.setUint32(16, totalIdx, true);
  view.setUint32(20, landN, true);
  view.setUint32(24, seaN, true);
  view.setFloat32(28, seaLevel, true);
  view.setFloat32(32, yGlobalMin, true);
  view.setFloat32(36, yGlobalMax, true);
  view.setFloat32(40, maxGx, true);
  view.setFloat32(44, maxGz, true);
  view.setFloat32(48, colPerUnit, true);
  view.setFloat32(52, rowPerUnit, true);
  view.setUint32(56, waterN, true);

  raw.forEach((m, mi) => {
    const e = TERRAIN_MESHES_HEADER_SIZE + mi * TERRAIN_MESH_ENTRY_SIZE;
    const { vOff, iOff, vc } = layout[mi];
    const pos = m.positions, idx = m.indices;
    bin[e] = m.kind;
    view.setFloat32(e + 4, m.gxMin, true);
    view.setFloat32(e + 8, m.gxMax, true);
    view.setFloat32(e + 12, m.gzMin, true);
    view.setFloat32(e + 16, m.gzMax, true);
    view.setFloat32(e + 20, m.yMin, true);
    view.setFloat32(e + 24, m.yMax, true);
    view.setUint32(e + 28, vc, true);
    view.setUint32(e + 32, idx.length, true);
    view.setUint32(e + 36, vOff, true);
    view.setUint32(e + 40, iOff, true);

    const rgx = Math.max(1e-9, m.gxMax - m.gxMin);
    const rgz = Math.max(1e-9, m.gzMax - m.gzMin);
    const ry = Math.max(1e-9, m.yMax - m.yMin);
    const normals = m.normals!;
    const qxScale = 65535 / rgx, qyScale = 65535 / ry, qzScale = 65535 / rgz;
    for (let v = 0; v < vc; v++) {
      const o = vOff + v * 12;
      const gx = pos[v * 3] * colPerUnit;
      const gz = pos[v * 3 + 2] * rowPerUnit;
      const y = pos[v * 3 + 1];
      view.setUint16(o, Math.max(0, Math.min(65535, Math.round((gx - m.gxMin) * qxScale))), true);
      view.setUint16(o + 2, Math.max(0, Math.min(65535, Math.round((y - m.yMin) * qyScale))), true);
      view.setUint16(o + 4, Math.max(0, Math.min(65535, Math.round((gz - m.gzMin) * qzScale))), true);
      view.setInt8(o + 6, normals[v * 3]);
      view.setInt8(o + 7, normals[v * 3 + 1]);
      view.setInt8(o + 8, normals[v * 3 + 2]);
    }
    const flip = m.flipped ? 1 : 0;
    for (let t = 0; t < m.triCount; t++) {
      const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
      view.setUint16(iOff + t * 6, a, true);
      view.setUint16(iOff + t * 6 + 2, flip ? c : b, true);
      view.setUint16(iOff + t * 6 + 4, flip ? b : c, true);
    }
  });

  // ---------------------------------------------------------------- heights.bin
  const hbin = Buffer.alloc(TERRAIN_HEIGHTS_HEADER_SIZE + W * H * 2);
  hbin.write('TKHG', 0, 'latin1');
  const hv = new DataView(hbin.buffer, hbin.byteOffset, hbin.byteLength);
  hv.setUint16(4, TERRAIN_VERSION, true);
  hv.setUint16(6, TERRAIN_HEIGHTS_HEADER_SIZE, true);
  hv.setUint32(8, W, true);
  hv.setUint32(12, H, true);
  const hq = new Uint16Array(hbin.buffer, hbin.byteOffset + TERRAIN_HEIGHTS_HEADER_SIZE, W * H);
  for (let i = 0; i < W * H; i++) {
    const q = Math.round(((heights[i] - yGlobalMin) / heightRange) * 65535);
    hq[i] = Math.max(0, Math.min(65535, q));
  }

  const manifest: TerrainManifestBlock = {
    data: 'terrain/meshes.bin',
    heights: 'terrain/heights.bin',
    counts: { meshes: meshCount, landMeshes: landN, seaMeshes: seaN, waterMeshes: waterN, vertices: totalVerts, triangles: totalIdx / 3 },
    grid: { width: round4(maxGx), height: round4(maxGz), seaLevel: round4(seaLevel), heightMin: round4(yGlobalMin), heightMax: round4(yGlobalMax) },
    render: { heightScale: hs, gapColour: TERRAIN_GAP_COLOUR },
  };

  return {
    meshesBin: bin,
    heightsBin: hbin,
    manifest,
    stats: {
      heightMin: yGlobalMin, heightMax: yGlobalMax, meanHeight: sumH / (W * H),
      seaLevel, meshes: meshCount, landMeshes: landN, seaMeshes: seaN, waterMeshes: waterN,
      vertices: totalVerts, triangles: totalIdx / 3, missingHeights, filledHeights,
    },
  };
}
