import * as THREE from 'three';
import type { Bundle, PaletteEntry } from './types';
import { gridToWorldX, gridToWorldZ } from './hexmath';

/**
 * 3D terrain meshes from the bundle's `terrain/meshes.bin` ("TKTR" v1, see docs/bundle-format.md).
 * Each chunk is a quantized triangle mesh in grid space + baked display-space normals; colours
 * are filled per vertex from the active categorical hex layer (hex lookup by the vertex's grid cell),
 * so the renderer only ever draws what the bundle data says.
 */

export const TERRAIN_MESHES_MAGIC = 'TKTR';
export const TERRAIN_VERSION = 1;
export const TERRAIN_HEADER_SIZE = 64;
export const TERRAIN_MESH_ENTRY_SIZE = 64;
export const MESH_KIND_LAND = 0;
export const MESH_KIND_SEA = 1;
export const MESH_KIND_WATER = 2;

export interface TerrainChunk {
  mesh: THREE.Mesh;
  kind: number;
  /** Hex index (row * width + col) for every vertex, clamped to the grid. */
  hexOf: Int32Array;
  colorAttr: THREE.BufferAttribute;
}

export interface TerrainLayer {
  group: THREE.Group;
  chunks: TerrainChunk[];
  vertexCount: number;
  triangleCount: number;
  seaLevel: number;
  heightMin: number;
  heightMax: number;
  heightScale: number;
  gridWidth: number;
  gridHeight: number;
  buckets: { land: number; sea: number; water: number };
}

export interface TerrainLoadOptions {
  onProgress?: (loadedBytes: number, totalBytes: number) => void;
}

export async function loadTerrain(bundle: Bundle, opts: TerrainLoadOptions = {}): Promise<TerrainLayer> {
  const t = bundle.manifest.terrain;
  if (!t) throw new Error('This bundle has no terrain block in manifest.json');
  const url = new URL(t.data, new URL(bundle.baseUrl, window.location.href)).href;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to load ${t.data} (HTTP ${res.status})`);
  let ab: ArrayBuffer;
  if (res.body && opts.onProgress) {
    const total = Number(res.headers.get('Content-Length')) || 0;
    const reader = res.body.getReader();
    const parts: Uint8Array[] = [];
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      loaded += value.byteLength;
      opts.onProgress(loaded, total);
    }
    const out = new Uint8Array(loaded);
    let off = 0;
    for (const p of parts) { out.set(p, off); off += p.byteLength; }
    ab = out.buffer;
  } else {
    ab = await res.arrayBuffer();
  }
  const dv = new DataView(ab);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== TERRAIN_MESHES_MAGIC) throw new Error(`terrain/meshes.bin has bad magic "${magic}"`);
  const version = dv.getUint16(4, true);
  if (version !== TERRAIN_VERSION) throw new Error(`Unsupported terrain/meshes.bin version ${version}`);
  const headerSize = dv.getUint16(6, true);
  const meshCount = dv.getUint32(8, true);
  const totalVerts = dv.getUint32(12, true);
  const totalIndices = dv.getUint32(16, true);
  const landCount = dv.getUint32(20, true);
  const seaCount = dv.getUint32(24, true);
  const seaLevel = dv.getFloat32(28, true);
  const heightMin = dv.getFloat32(32, true);
  const heightMax = dv.getFloat32(36, true);
  const gridWidth = dv.getFloat32(40, true);
  const gridHeight = dv.getFloat32(44, true);
  const waterCount = dv.getUint32(56, true);

  const grid = bundle.manifest.grid;
  const W = bundle.width, H = bundle.height;

  const landMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0.0 });
  landMat.name = 'terrain-land';
  const seaMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.46, metalness: 0.08 });
  seaMat.name = 'terrain-sea';
  const waterMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.38, metalness: 0.06 });
  waterMat.name = 'terrain-water';
  const materials = [landMat, seaMat, waterMat];

  const group = new THREE.Group();
  group.name = 'terrain';
  const chunks: TerrainChunk[] = [];
  let chunkTris = 0, chunkVerts = 0;

  for (let mi = 0; mi < meshCount; mi++) {
    const e = headerSize + mi * TERRAIN_MESH_ENTRY_SIZE;
    const kind = dv.getUint8(e);
    const gxMin = dv.getFloat32(e + 4, true);
    const gxMax = dv.getFloat32(e + 8, true);
    const gzMin = dv.getFloat32(e + 12, true);
    const gzMax = dv.getFloat32(e + 16, true);
    const yMin = dv.getFloat32(e + 20, true);
    const yMax = dv.getFloat32(e + 24, true);
    const vc = dv.getUint32(e + 28, true);
    const ic = dv.getUint32(e + 32, true);
    const vOff = dv.getUint32(e + 36, true);
    const iOff = dv.getUint32(e + 40, true);
    if (vOff + vc * 12 > ab.byteLength || iOff + ic * 2 > ab.byteLength) {
      throw new Error(`terrain/meshes.bin chunk ${mi} is truncated`);
    }
    const rgx = gxMax - gxMin, rgz = gzMax - gzMin, ry = yMax - yMin;
    const pos = new Float32Array(vc * 3);
    const nrm = new Int8Array(vc * 3);
    const col = new Float32Array(vc * 3);
    const hexOf = new Int32Array(vc);
    for (let v = 0; v < vc; v++) {
      const o = vOff + v * 12;
      const qx = dv.getUint16(o, true);
      const qy = dv.getUint16(o + 2, true);
      const qz = dv.getUint16(o + 4, true);
      const gx = gxMin + (rgx > 0 ? (qx / 65535) * rgx : 0);
      const y = yMin + (ry > 0 ? (qy / 65535) * ry : 0);
      const gz = gzMin + (rgz > 0 ? (qz / 65535) * rgz : 0);
      pos[v * 3] = gridToWorldX(gx, grid);
      pos[v * 3 + 1] = (y - seaLevel) * t.render.heightScale;
      pos[v * 3 + 2] = gridToWorldZ(gz, grid);
      nrm[v * 3] = dv.getInt8(o + 6);
      nrm[v * 3 + 1] = dv.getInt8(o + 7);
      nrm[v * 3 + 2] = dv.getInt8(o + 8);
      const c = Math.max(0, Math.min(W - 1, Math.floor(gx)));
      const r = Math.max(0, Math.min(H - 1, Math.floor(gz)));
      hexOf[v] = r * W + c;
    }
    const indices = new Uint16Array(ab, iOff, ic);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(nrm, 3, true));
    const colorAttr = new THREE.BufferAttribute(col, 3);
    colorAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('color', colorAttr);
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeBoundingSphere();

    const mesh = new THREE.Mesh(geometry, materials[kind] ?? landMat);
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.name = `terrain:${kind}:${mi}`;
    group.add(mesh);
    chunks.push({ mesh, kind, hexOf, colorAttr });
    chunkTris += ic / 3;
    chunkVerts += vc;
  }
  if (chunkVerts !== totalVerts || chunkTris !== totalIndices / 3) {
    throw new Error('terrain/meshes.bin chunk table does not match header totals');
  }

  return {
    group, chunks, vertexCount: totalVerts, triangleCount: totalIndices / 3, seaLevel, heightMin, heightMax,
    heightScale: t.render.heightScale, gridWidth, gridHeight,
    buckets: { land: landCount, sea: seaCount, water: waterCount },
  };
}

/** Recolours every terrain vertex from the active categorical layer (+ selected-region highlight). */
export function setTerrainColors(
  layer: TerrainLayer,
  bundle: Bundle,
  field: 'ground' | 'climate' | 'attrition',
  palette: PaletteEntry[],
  selectedRegion: number,
): void {
  const lut = new Float32Array(256 * 3);
  const none = new THREE.Color('#2a3340');
  for (let i = 0; i < 256; i++) { lut[i * 3] = none.r; lut[i * 3 + 1] = none.g; lut[i * 3 + 2] = none.b; }
  const tmp = new THREE.Color();
  for (const entry of palette) {
    if (entry.value < 0 || entry.value > 255) continue;
    tmp.set(entry.color);
    lut[entry.value * 3] = tmp.r;
    lut[entry.value * 3 + 1] = tmp.g;
    lut[entry.value * 3 + 2] = tmp.b;
  }
  const values = bundle[field];
  const region = bundle.region;
  const sel = selectedRegion >= 0;
  for (const chunk of layer.chunks) {
    const hexOf = chunk.hexOf;
    const col = chunk.colorAttr.array as Float32Array;
    for (let v = 0; v < hexOf.length; v++) {
      const h = hexOf[v];
      const val = values[h];
      let r: number, g: number, b: number;
      if (val === 0xff) { r = none.r; g = none.g; b = none.b; }
      else { r = lut[val * 3]; g = lut[val * 3 + 1]; b = lut[val * 3 + 2]; }
      if (sel && region[h] === selectedRegion) {
        r = r + (1.0 - r) * 0.42;
        g = g + (0.96 - g) * 0.42;
        b = b + (0.82 - b) * 0.42;
      }
      col[v * 3] = r;
      col[v * 3 + 1] = g;
      col[v * 3 + 2] = b;
    }
    chunk.colorAttr.needsUpdate = true;
  }
}
