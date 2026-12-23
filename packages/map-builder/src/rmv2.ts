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
