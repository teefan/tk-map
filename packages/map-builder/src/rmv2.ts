/**
 * Reader for Creative Assembly's `.rigid_model_v2` geometry used by the campaign terrain:
 *  - `land_mesh_*` / `sea_mesh_*` terrain tiles (`TerrainTileMaterial`, id 101,
 *    vertex format 5 = Position16: one float32×4 position per vertex, w = optional scale)
 *  - `river_*.wsmodel` water surfaces (`WeightedMaterial`, id 68, vertex format 13 =
 *    CustomTerrain2: float32×4 position, float32×4 normal, half2 uv, 3×u8×4 colours;
 *    vertices are pivot-relative — world position = raw + material.pivot)
 *
 * Layout (little-endian, versions 7/8 — THREE KINGDOMS uses v8):
 *   file header    140 bytes  "RMV2", version, lod_count, skeleton name
 *   LOD header      28 bytes  mesh_count, total_vertex_size, total_index_size,
 *                             first_mesh_offset, camera_distance, lod_level, ...
 *   per mesh:
 *     common hdr    80 bytes  model_type(u16), render_flag(u16), section_size,
 *                             vertex_offset, vertex_count, index_offset, index_count,
 *                             bbox min/max (6×f32), shader names
 *     material      TerrainTileMaterial 88 bytes (64-byte name + 6×u32)
 *                   WeightedMaterial ≥ 860 bytes (u16 vertex_format, names, …, pivot at +548)
 *     vertices      vertex_count × stride
 *     indices       index_count × u16
 *
 * The reference for this layout is the Blender RV2 add-on's pure-Python parser
 * (rmv2_format.py, robert-d-schultz/rmv2_anim_blender_import_export).
 */

export interface RmvMesh {
  /** xyz world-space positions (3 floats per vertex; pivot already applied). */
  positions: Float32Array;
  /** Triangle indices (multiple of 3, u16 — terrain chunks stay below 65536 vertices). */
  indices: Uint16Array;
  vertexCount: number;
  triangleCount: number;
}

const FILE_HEADER_SIZE = 140;
const LOD_HEADER_V7_V8_SIZE = 28;
const COMMON_HEADER_SIZE = 80;
const MATERIAL_ID_TERRAIN_TILES = 101;
const MATERIAL_PIVOT_OFFSET = 548; // inside a v6–v8 WeightedMaterial
const VF_POSITION16 = 5;
const VF_CUSTOM_TERRAIN2 = 13;

export function parseRmv2(buf: Buffer, label = 'rigid_model_v2'): RmvMesh[] {
  if (buf.length < FILE_HEADER_SIZE) throw new Error(`${label}: file too small`);
  if (buf.toString('latin1', 0, 4) !== 'RMV2') throw new Error(`${label}: bad magic (not a rigid_model_v2 file)`);
  const version = buf.readUInt32LE(4);
  if (version !== 7 && version !== 8) {
    throw new Error(`${label}: unsupported rigid_model_v2 version ${version} (terrain meshes are v7/v8)`);
  }
  const need = (off: number, len: number, what: string) => {
    if (off < 0 || len < 0 || off + len > buf.length) {
      throw new Error(`${label}: truncated while reading ${what} (offset ${off}, ${len} bytes, file ${buf.length})`);
    }
  };
  const lodCount = buf.readUInt32LE(8);
  need(FILE_HEADER_SIZE, lodCount * LOD_HEADER_V7_V8_SIZE, 'LOD headers');
  if (lodCount < 1) return [];

  // Highest-detail LOD only (LOD 0).
  const lodOff = FILE_HEADER_SIZE;
  const meshCount = buf.readUInt32LE(lodOff);
  const firstMeshOffset = buf.readUInt32LE(lodOff + 12);
  const out: RmvMesh[] = [];
  let off = firstMeshOffset;

  for (let m = 0; m < meshCount; m++) {
    need(off, COMMON_HEADER_SIZE, 'common header');
    const modelType = buf.readUInt16LE(off);
    const sectionSize = buf.readUInt32LE(off + 4);
    const vertexOffset = buf.readUInt32LE(off + 8);
    const vertexCount = buf.readUInt32LE(off + 12);
    const indexOffset = buf.readUInt32LE(off + 16);
    const indexCount = buf.readUInt32LE(off + 20);

    let vertexFormat: number;
    let pivotX = 0, pivotY = 0, pivotZ = 0;
    if (modelType === MATERIAL_ID_TERRAIN_TILES) {
      vertexFormat = VF_POSITION16;
    } else {
      need(off + COMMON_HEADER_SIZE, MATERIAL_PIVOT_OFFSET + 12, 'WeightedMaterial');
      vertexFormat = buf.readUInt16LE(off + COMMON_HEADER_SIZE);
      pivotX = buf.readFloatLE(off + COMMON_HEADER_SIZE + MATERIAL_PIVOT_OFFSET);
      pivotY = buf.readFloatLE(off + COMMON_HEADER_SIZE + MATERIAL_PIVOT_OFFSET + 4);
      pivotZ = buf.readFloatLE(off + COMMON_HEADER_SIZE + MATERIAL_PIVOT_OFFSET + 8);
    }
    const minMaterial = modelType === MATERIAL_ID_TERRAIN_TILES ? COMMON_HEADER_SIZE + 88 : COMMON_HEADER_SIZE + 860;
    if (vertexOffset < minMaterial || indexOffset < vertexOffset) {
      throw new Error(`${label}: invalid mesh section offsets (v=${vertexOffset}, i=${indexOffset})`);
    }
    need(off + vertexOffset, vertexCount * 16, 'vertices');
    need(off + indexOffset, indexCount * 2, 'indices');
    if (vertexCount > 65535) throw new Error(`${label}: mesh has ${vertexCount} vertices (u16 indices only support 65535)`);
    const stride = vertexCount > 0 ? (indexOffset - vertexOffset) / vertexCount : 0;
    const expectedStride = vertexFormat === VF_POSITION16 ? 16 : vertexFormat === VF_CUSTOM_TERRAIN2 ? 48 : -1;
    if (vertexFormat !== VF_POSITION16 && vertexFormat !== VF_CUSTOM_TERRAIN2) {
      throw new Error(`${label}: unsupported vertex format ${vertexFormat} (material type ${modelType})`);
    }
    if (stride !== expectedStride) {
      throw new Error(`${label}: vertex stride ${stride} does not match format ${vertexFormat} (expected ${expectedStride})`);
    }

    // Both supported vertex layouts start with float32 x, y, z, w (w > 0 scales the position).
    const positions = new Float32Array(vertexCount * 3);
    for (let v = 0; v < vertexCount; v++) {
      const p = off + vertexOffset + v * stride;
      const w = buf.readFloatLE(p + 12);
      const s = w > 0 ? w : 1;
      positions[v * 3] = buf.readFloatLE(p) * s + pivotX;
      positions[v * 3 + 1] = buf.readFloatLE(p + 4) * s + pivotY;
      positions[v * 3 + 2] = buf.readFloatLE(p + 8) * s + pivotZ;
    }

    const usable = Math.floor(indexCount / 3) * 3;
    const indices = new Uint16Array(usable);
    for (let i = 0; i < usable; i++) {
      const idx = buf.readUInt16LE(off + indexOffset + i * 2);
      if (idx >= vertexCount) throw new Error(`${label}: index ${idx} out of range (${vertexCount} vertices)`);
      indices[i] = idx;
    }

    out.push({ positions, indices, vertexCount, triangleCount: usable / 3 });
    off += sectionSize;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Vegetation / tree models (campaign tree scatter): RMV2 v8 with WeightedMaterial
// parts in Static (vertex format 0) or Sway (format 108) layouts, multiple LODs.
// ---------------------------------------------------------------------------

export interface RmvVegetationLod {
  positions: Float32Array; // viewer-local: x east, y up, z south (game z negated), pivot baked in (world units)
  normals: Float32Array;   // viewer-local unit normals
  uvs: Float32Array;
  indices: Uint16Array;
  vertexCount: number;
  triangleCount: number;
}

export interface RmvVegetationModel {
  lods: RmvVegetationLod[];
  /** Texture paths referenced by the LOD 0 material(s), lower-case basenames in order. */
  textures: string[];
  vertexFormats: number[];
  materialIds: number[];
}

const VF_STATIC = 0;
const VF_SWAY = 108;
const WEIGHTED_MATERIAL_COUNTS_OFFSET = 712;
const WEIGHTED_MATERIAL_SIZE = 860;
const ATTACHMENT_SIZE = 84;
const TEXTURE_SIZE = 260;

function halfToFloat(h: number): number {
  const s = (h & 0x8000) >> 15;
  const e = (h & 0x7c00) >> 10;
  const f = h & 0x03ff;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 0x1f) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}

interface ParsedPart {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint16Array;
  vertexCount: number;
  triangleCount: number;
}

export function parseRmv2Vegetation(buf: Buffer, label = 'vegetation model'): RmvVegetationModel {
  if (buf.length < FILE_HEADER_SIZE || buf.toString('latin1', 0, 4) !== 'RMV2') throw new Error(`${label}: not a rigid_model_v2 file`);
  const version = buf.readUInt32LE(4);
  if (version !== 7 && version !== 8) throw new Error(`${label}: unsupported version ${version}`);
  const need = (off: number, len: number, what: string) => {
    if (off < 0 || len < 0 || off + len > buf.length) throw new Error(`${label}: truncated while reading ${what}`);
  };
  const lodCount = buf.readUInt32LE(8);
  need(FILE_HEADER_SIZE, lodCount * LOD_HEADER_V7_V8_SIZE, 'LOD headers');
  const lods: RmvVegetationLod[] = [];
  const textures: string[] = [];
  const vertexFormats: number[] = [];
  const materialIds: number[] = [];

  for (let li = 0; li < lodCount; li++) {
    const lodOff = FILE_HEADER_SIZE + li * LOD_HEADER_V7_V8_SIZE;
    const meshCount = buf.readUInt32LE(lodOff);
    const firstMeshOffset = buf.readUInt32LE(lodOff + 12);
    let off = firstMeshOffset;
    const parts: ParsedPart[] = [];
    for (let mi = 0; mi < meshCount; mi++) {
      need(off, COMMON_HEADER_SIZE, 'common header');
      const modelType = buf.readUInt16LE(off);
      const sectionSize = buf.readUInt32LE(off + 4);
      const vertexOffset = buf.readUInt32LE(off + 8);
      const vertexCount = buf.readUInt32LE(off + 12);
      const indexOffset = buf.readUInt32LE(off + 16);
      const indexCount = buf.readUInt32LE(off + 20);
      const matOff = off + COMMON_HEADER_SIZE;
      need(matOff, WEIGHTED_MATERIAL_SIZE, 'WeightedMaterial');
      const vf = buf.readUInt16LE(matOff);
      const pivotX = buf.readFloatLE(matOff + 548);
      const pivotY = buf.readFloatLE(matOff + 552);
      const pivotZ = buf.readFloatLE(matOff + 556);
      const attachCount = buf.readUInt32LE(matOff + WEIGHTED_MATERIAL_COUNTS_OFFSET);
      const texCount = buf.readUInt32LE(matOff + WEIGHTED_MATERIAL_COUNTS_OFFSET + 4);
      const texBase = matOff + WEIGHTED_MATERIAL_SIZE + attachCount * ATTACHMENT_SIZE;
      need(texBase, texCount * TEXTURE_SIZE, 'material textures');
      if (li === 0) {
        vertexFormats.push(vf);
        materialIds.push(modelType);
        for (let ti = 0; ti < texCount; ti++) {
          const raw = buf.toString('latin1', texBase + ti * TEXTURE_SIZE + 4, texBase + (ti + 1) * TEXTURE_SIZE);
          const nul = raw.indexOf('\0');
          const p = (nul >= 0 ? raw.slice(0, nul) : raw).replace(/\\/g, '/');
          const base = p.split('/').pop()!.toLowerCase();
          if (base && !base.startsWith('test_mask')) textures.push(base);
        }
      }
      need(off + vertexOffset, vertexCount * 16, 'vertices');
      need(off + indexOffset, indexCount * 2, 'indices');
      const stride = vertexCount > 0 ? (indexOffset - vertexOffset) / vertexCount : 0;
      let positions: Float32Array; let normals: Float32Array; let uvs: Float32Array;
      positions = new Float32Array(vertexCount * 3);
      normals = new Float32Array(vertexCount * 3);
      uvs = new Float32Array(vertexCount * 2);
      if (vf === VF_STATIC) {
        if (stride !== 32) throw new Error(`${label}: Static vertex stride ${stride} (expected 32)`);
        for (let v = 0; v < vertexCount; v++) {
          const p = off + vertexOffset + v * 32;
          const w = halfToFloat(buf.readUInt16LE(p + 6));
          const sc = w !== 0 ? w : 1;
          positions[v * 3] = (halfToFloat(buf.readUInt16LE(p)) * sc) + pivotX;
          positions[v * 3 + 1] = (halfToFloat(buf.readUInt16LE(p + 2)) * sc) + pivotY;
          positions[v * 3 + 2] = -((halfToFloat(buf.readUInt16LE(p + 4)) * sc) + pivotZ);
          uvs[v * 2] = halfToFloat(buf.readUInt16LE(p + 8));
          uvs[v * 2 + 1] = halfToFloat(buf.readUInt16LE(p + 10));
          // Static stores X/Z-swapped byte normals (see addon: normals[:, ::-1]); then flip z to viewer space.
          const bx = buf.readInt8(p + 16) / 127.5 - 1;
          const by = buf.readInt8(p + 17) / 127.5 - 1;
          const bz = buf.readInt8(p + 18) / 127.5 - 1;
          const nx = bz, ny = by, nz = -bx;
          const len = Math.hypot(nx, ny, nz) || 1;
          normals[v * 3] = nx / len; normals[v * 3 + 1] = ny / len; normals[v * 3 + 2] = nz / len;
        }
      } else if (vf === VF_SWAY || (vf === 12 && stride === 20)) {
        // Sway layout; some models declare format 12 (resolved by stride 20, see addon table).
        if (stride !== 20) throw new Error(`${label}: Sway vertex stride ${stride} (expected 20)`);
        for (let v = 0; v < vertexCount; v++) {
          const p = off + vertexOffset + v * 20;
          positions[v * 3] = halfToFloat(buf.readUInt16LE(p)) + pivotX;
          positions[v * 3 + 1] = halfToFloat(buf.readUInt16LE(p + 2)) + pivotY;
          positions[v * 3 + 2] = -(halfToFloat(buf.readUInt16LE(p + 4)) + pivotZ);
          uvs[v * 2] = halfToFloat(buf.readUInt16LE(p + 6));
          uvs[v * 2 + 1] = halfToFloat(buf.readUInt16LE(p + 14));
          const nx = halfToFloat(buf.readUInt16LE(p + 8));
          const ny = halfToFloat(buf.readUInt16LE(p + 10));
          const nz = -halfToFloat(buf.readUInt16LE(p + 12));
          const len = Math.hypot(nx, ny, nz) || 1;
          normals[v * 3] = nx / len; normals[v * 3 + 1] = ny / len; normals[v * 3 + 2] = nz / len;
        }
      } else {
        throw new Error(`${label}: unsupported vegetation vertex format ${vf} (material type ${modelType})`);
      }
      const usable = Math.floor(indexCount / 3) * 3;
      const indices = new Uint16Array(usable);
      for (let i = 0; i < usable; i++) indices[i] = buf.readUInt16LE(off + indexOffset + i * 2);
      parts.push({ positions, normals, uvs, indices, vertexCount, triangleCount: usable / 3 });
      off += sectionSize;
    }
    // Merge parts of this LOD.
    let totalV = 0, totalI = 0;
    for (const p of parts) { totalV += p.vertexCount; totalI += p.indices.length; }
    if (totalV > 65535) throw new Error(`${label}: LOD ${li} has ${totalV} vertices (u16 indices only)`);
    const pos = new Float32Array(totalV * 3), nrm = new Float32Array(totalV * 3), uv = new Float32Array(totalV * 2);
    const idx = new Uint16Array(totalI);
    let vo = 0, io = 0;
    for (const p of parts) {
      pos.set(p.positions, vo * 3); nrm.set(p.normals, vo * 3); uv.set(p.uvs, vo * 2);
      for (let i = 0; i < p.indices.length; i++) idx[io + i] = p.indices[i] + vo;
      vo += p.vertexCount; io += p.indices.length;
    }
    // Make winding agree with the stored normals (check once per LOD via area-weighted face normals).
    let dot = 0;
    for (let t = 0; t < totalI; t += 3) {
      const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
      const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
      const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
      const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
      dot += fx * (nrm[a] + nrm[b] + nrm[c]) + fy * (nrm[a + 1] + nrm[b + 1] + nrm[c + 1]) + fz * (nrm[a + 2] + nrm[b + 2] + nrm[c + 2]);
    }
    if (dot < 0) {
      for (let t = 0; t < totalI; t += 3) { const tmp = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = tmp; }
    }
    lods.push({ positions: pos, normals: nrm, uvs: uv, indices: idx, vertexCount: totalV, triangleCount: totalI / 3 });
  }
  return { lods, textures: [...new Set(textures)], vertexFormats, materialIds };
}

// ---------------------------------------------------------------------------
// General campaign rigid models (settlement / prop prefabs): RMV2 v8
// WeightedMaterial parts with the Static (0) or Sway (108 / 12) vertex layout,
// keeping each material part separate so every part can sample its own base-colour
// texture (material texture slot id 27). Used by the 3D settlement pipeline.
// ---------------------------------------------------------------------------

export interface RmvPart {
  /** Base-colour texture basename (lower-case, e.g. "settlement_wall_stone.dds"). */
  baseTexture: string;
  positions: Float32Array; // viewer-local: x east, y up, z south (game z negated), pivot baked in
  normals: Float32Array;   // viewer-local unit normals
  uvs: Float32Array;
  indices: Uint16Array;
  vertexCount: number;
  triangleCount: number;
}

export interface RmvModel {
  lodCount: number;
  lodIndex: number;
  parts: RmvPart[];
  vertexCount: number;
  triangleCount: number;
}

const TEXTURE_SLOT_BASE_COLOUR = 27;

export function parseRmv2Model(buf: Buffer, label = 'rigid_model_v2', lodIndex = 0): RmvModel {
  if (buf.length < FILE_HEADER_SIZE || buf.toString('latin1', 0, 4) !== 'RMV2') throw new Error(`${label}: not a rigid_model_v2 file`);
  const version = buf.readUInt32LE(4);
  if (version !== 7 && version !== 8) throw new Error(`${label}: unsupported version ${version}`);
  const need = (off: number, len: number, what: string) => {
    if (off < 0 || len < 0 || off + len > buf.length) throw new Error(`${label}: truncated while reading ${what}`);
  };
  const lodCount = buf.readUInt32LE(8);
  need(FILE_HEADER_SIZE, lodCount * LOD_HEADER_V7_V8_SIZE, 'LOD headers');
  if (lodCount < 1) return { lodCount: 0, lodIndex: 0, parts: [], vertexCount: 0, triangleCount: 0 };
  const li = Math.max(0, Math.min(lodCount - 1, lodIndex));
  const lodOff = FILE_HEADER_SIZE + li * LOD_HEADER_V7_V8_SIZE;
  const meshCount = buf.readUInt32LE(lodOff);
  const firstMeshOffset = buf.readUInt32LE(lodOff + 12);
  const parts: RmvPart[] = [];
  let off = firstMeshOffset;
  let totalVerts = 0, totalTris = 0;

  for (let mi = 0; mi < meshCount; mi++) {
    need(off, COMMON_HEADER_SIZE, 'common header');
    const modelType = buf.readUInt16LE(off);
    const sectionSize = buf.readUInt32LE(off + 4);
    const vertexOffset = buf.readUInt32LE(off + 8);
    const vertexCount = buf.readUInt32LE(off + 12);
    const indexOffset = buf.readUInt32LE(off + 16);
    const indexCount = buf.readUInt32LE(off + 20);
    const matOff = off + COMMON_HEADER_SIZE;
    need(matOff, WEIGHTED_MATERIAL_SIZE, 'WeightedMaterial');
    const vf = buf.readUInt16LE(matOff);
    const pivotX = buf.readFloatLE(matOff + 548);
    const pivotY = buf.readFloatLE(matOff + 552);
    const pivotZ = buf.readFloatLE(matOff + 556);
    const attachCount = buf.readUInt32LE(matOff + 712);
    const texCount = buf.readUInt32LE(matOff + 716);
    const texBase = matOff + WEIGHTED_MATERIAL_SIZE + attachCount * ATTACHMENT_SIZE;
    need(texBase, texCount * TEXTURE_SIZE, 'material textures');
    let baseTexture = '';
    for (let ti = 0; ti < texCount; ti++) {
      const id = buf.readUInt32LE(texBase + ti * TEXTURE_SIZE);
      if (id !== TEXTURE_SLOT_BASE_COLOUR) continue;
      const raw = buf.toString('latin1', texBase + ti * TEXTURE_SIZE + 4, texBase + (ti + 1) * TEXTURE_SIZE);
      const nul = raw.indexOf('\0');
      const p = (nul >= 0 ? raw.slice(0, nul) : raw).replace(/\\/g, '/');
      baseTexture = p.split('/').pop()!.toLowerCase();
      break;
    }
    if (!baseTexture && texCount > 0) {
      const raw = buf.toString('latin1', texBase + 4, texBase + TEXTURE_SIZE);
      const nul = raw.indexOf('\0');
      const p = (nul >= 0 ? raw.slice(0, nul) : raw).replace(/\\/g, '/');
      baseTexture = p.split('/').pop()!.toLowerCase();
    }
    need(off + vertexOffset, vertexCount * 16, 'vertices');
    need(off + indexOffset, indexCount * 2, 'indices');
    const stride = vertexCount > 0 ? (indexOffset - vertexOffset) / vertexCount : 0;
    if (vf !== VF_STATIC && vf !== VF_SWAY && !(vf === 12 && stride === 20)) {
      throw new Error(`${label}: unsupported vertex format ${vf} (material type ${modelType})`);
    }
    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    if (vf === VF_STATIC) {
      if (stride !== 32) throw new Error(`${label}: Static vertex stride ${stride} (expected 32)`);
      for (let v = 0; v < vertexCount; v++) {
        const p = off + vertexOffset + v * 32;
        const w = halfToFloat(buf.readUInt16LE(p + 6));
        const sc = w !== 0 ? w : 1;
        positions[v * 3] = (halfToFloat(buf.readUInt16LE(p)) * sc) + pivotX;
        positions[v * 3 + 1] = (halfToFloat(buf.readUInt16LE(p + 2)) * sc) + pivotY;
        positions[v * 3 + 2] = -((halfToFloat(buf.readUInt16LE(p + 4)) * sc) + pivotZ);
        uvs[v * 2] = halfToFloat(buf.readUInt16LE(p + 8));
        uvs[v * 2 + 1] = halfToFloat(buf.readUInt16LE(p + 10));
        const bx = buf.readInt8(p + 16) / 127.5 - 1;
        const by = buf.readInt8(p + 17) / 127.5 - 1;
        const bz = buf.readInt8(p + 18) / 127.5 - 1;
        const nx = bz, ny = by, nz = -bx;
        const len = Math.hypot(nx, ny, nz) || 1;
        normals[v * 3] = nx / len; normals[v * 3 + 1] = ny / len; normals[v * 3 + 2] = nz / len;
      }
    } else {
      if (stride !== 20) throw new Error(`${label}: Sway vertex stride ${stride} (expected 20)`);
      for (let v = 0; v < vertexCount; v++) {
        const p = off + vertexOffset + v * 20;
        positions[v * 3] = halfToFloat(buf.readUInt16LE(p)) + pivotX;
        positions[v * 3 + 1] = halfToFloat(buf.readUInt16LE(p + 2)) + pivotY;
        positions[v * 3 + 2] = -(halfToFloat(buf.readUInt16LE(p + 4)) + pivotZ);
        uvs[v * 2] = halfToFloat(buf.readUInt16LE(p + 6));
        uvs[v * 2 + 1] = halfToFloat(buf.readUInt16LE(p + 14));
        const nx = halfToFloat(buf.readUInt16LE(p + 8));
        const ny = halfToFloat(buf.readUInt16LE(p + 10));
        const nz = -halfToFloat(buf.readUInt16LE(p + 12));
        const len = Math.hypot(nx, ny, nz) || 1;
        normals[v * 3] = nx / len; normals[v * 3 + 1] = ny / len; normals[v * 3 + 2] = nz / len;
      }
    }
    const usable = Math.floor(indexCount / 3) * 3;
    const indices = new Uint16Array(usable);
    for (let i = 0; i < usable; i++) indices[i] = buf.readUInt16LE(off + indexOffset + i * 2);
    // Flip winding if it disagrees with the stored normals.
    let dot = 0;
    for (let t = 0; t < usable; t += 3) {
      const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
      const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
      const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
      const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
      dot += fx * (normals[a] + normals[b] + normals[c]) + fy * (normals[a + 1] + normals[b + 1] + normals[c + 1]) + fz * (normals[a + 2] + normals[b + 2] + normals[c + 2]);
    }
    if (dot < 0) {
      for (let t = 0; t < usable; t += 3) { const tmp = indices[t + 1]; indices[t + 1] = indices[t + 2]; indices[t + 2] = tmp; }
    }
    parts.push({ baseTexture, positions, normals, uvs, indices, vertexCount, triangleCount: usable / 3 });
    totalVerts += vertexCount; totalTris += usable / 3;
    if (!sectionSize) break;
    off += sectionSize;
  }
  return { lodCount, lodIndex: li, parts, vertexCount: totalVerts, triangleCount: totalTris };
}
