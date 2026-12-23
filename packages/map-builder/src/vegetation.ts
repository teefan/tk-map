import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseRmv2Vegetation, type RmvVegetationModel } from './rmv2.ts';

/**
 * Campaign tree / rock scatter pipeline (THREE KINGDOMS).
 *
 * Inputs:
 *  - `trees.campaign_tree_list` (fast.pack → campaign_maps/3k_main_map/display/trees/):
 *    a sequence of type blocks `[u16 nameLen][name][u32 count][count × record]`.
 *    Records start with `f32 x, f32 y, f32 z, u8 1, u8 variant(0..5)` and have a fixed size per
 *    block: 38 bytes (trees), 22 bytes (rocks/shrubs), 34 bytes (farm foliage / flowers).
 *  - vegetation `.rigid_model_v2` models + base-colour `.dds` textures extracted from
 *    fast.pack (`rigidmodels/campaign/vegetation`, `rigidmodels/campaign/rocks`) and
 *    models.pack (`rigidmodels/campaign/vegetation/rocks_shrubs_scree`,
 *    `rigidmodels/campaign/vegetation/textures`, `rigidmodels/campaign/rocks/general/textures`).
 *    Model names in the list are matched to files (season words and variant digits ignored,
 *    e.g. `bamboo_1` → `bamboo_1_summer`).
 *
 * Outputs (docs/bundle-format.md):
 *  - vegetation/models.bin     "TKVG" v1 — per-type merged LOD meshes (pos f32, uv f32, normal i8, u16 indices)
 *  - vegetation/instances.bin  "TKVI" v1 — x,y,z (world units), type index, variant
 *  - vegetation/tex/<i>_<name>.webp — base-colour textures with alpha (via ImageMagick)
 */

export const VEG_MODELS_MAGIC = 'TKVG';
export const VEG_INSTANCES_MAGIC = 'TKVI';
export const VEG_VERSION = 1;
export const VEG_MODELS_HEADER_SIZE = 32;
export const VEG_TYPE_ENTRY_SIZE = 48;
export const VEG_INSTANCES_HEADER_SIZE = 16;
export const VEG_INSTANCE_SIZE = 16;
export const VEG_VERTEX_SIZE = 24; // pos f32×3, uv f32×2, normal i8×3 + pad

export const VEG_KIND_TREE = 0;
export const VEG_KIND_ROCK = 1;
export const VEG_KIND_FOLIAGE = 2;

export interface VegetationBuildOptions {
  /** Path to trees.campaign_tree_list */
  treeList: string;
  /** Folder scanned recursively for *.rigid_model_v2 and *.dds */
  modelsDir: string;
  /** Bundle output folder (writes vegetation/…) */
  outDir: string;
  /** LOD index to export (0 = highest detail; falls back to the last LOD). Default 2. */
  lod?: number;
  /** Viewer scale (viewer units per world unit) stored in the manifest. Default 0.4 (matches the 0.4 settlement scale so trees sit in proportion to walls and terrain). */
  scale?: number;
  /** Max base-colour texture size in px (only shrinks). Default 512. */
  textureSize?: number;
  magickCommand?: string;
  onLog?: (msg: string) => void;
}

export interface VegetationTextureRef {
  index: number;
  file: string;
  name: string;
}

export interface VegetationManifestBlock {
  models: string;
  instances: string;
  textures: VegetationTextureRef[];
  counts: {
    types: number; instances: number; trees: number; rocks: number; foliage: number;
    vertices: number; triangles: number;
  };
  render: { scale: number; lod: number; textureSize: number };
  /** Optional seasonal base-colour overrides: season id → { baseTextureIndex: alternateTextureIndex }. */
  seasonTextures?: Record<string, Record<string, number>>;
}

export interface VegetationBuildResult {
  manifest: VegetationManifestBlock;
  stats: { instances: number; types: number; triangles: number; instancesOutsideTerrain: number };
}

interface TreeBlock {
  name: string;
  count: number;
  kind: number;
  recordSize: number;
  dataStart: number;
}

interface InstanceRec {
  type: number;
  x: number; y: number; z: number;
  variant: number;
}

const SEASON_TOKENS = new Set(['summer', 'winter', 'spring', 'autumn', 'harvest']);

function kindForRecordSize(recordSize: number): number {
  return recordSize === 38 ? VEG_KIND_TREE : recordSize === 22 ? VEG_KIND_ROCK : VEG_KIND_FOLIAGE;
}

export function parseTreeList(buf: Buffer): TreeBlock[] {
  const cands: Array<{ off: number; name: string; count: number; dataStart: number }> = [];
  for (let off = 0; off + 6 < buf.length; off++) {
    const ln = buf.readUInt16LE(off);
    if (ln < 4 || ln > 80 || off + 2 + ln + 4 > buf.length) continue;
    const s = buf.toString('latin1', off + 2, off + 2 + ln);
    if (!/^[A-Za-z0-9_-]+$/.test(s) || !s.includes('_')) continue;
    const count = buf.readUInt32LE(off + 2 + ln);
    if (count === 0 || count > 200000) continue;
    cands.push({ off, name: s, count, dataStart: off + 2 + ln + 4 });
  }
  const blocks: TreeBlock[] = [];
  for (let i = 0; i < cands.length; i++) {
    const c = cands[i];
    const next = i + 1 < cands.length ? cands[i + 1].off : buf.length;
    const avail = next - c.dataStart;
    if (avail <= 0 || avail % c.count !== 0) continue;
    const recordSize = avail / c.count;
    // 38 = trees, 22 = rocks/shrubs, 34 = farm foliage / flowers; anything else is a false positive.
    if (recordSize !== 38 && recordSize !== 22 && recordSize !== 34) continue;
    blocks.push({ name: c.name, count: c.count, kind: kindForRecordSize(recordSize), recordSize, dataStart: c.dataStart });
    // skip candidates inside this block's data region
    while (i + 1 < cands.length && cands[i + 1].off < next) i++;
  }
  return blocks;
}

function listFilesRecursive(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) listFilesRecursive(p, out);
    else out.push(p);
  }
  return out;
}

function tokenSignature(name: string, dropDigits: boolean): string {
  return name.toLowerCase().split('_')
    .filter((t) => t && !SEASON_TOKENS.has(t) && (!dropDigits || !/^\d+$/.test(t)))
    .sort().join('_');
}

export function buildVegetation(opts: VegetationBuildOptions): VegetationBuildResult {
  const log = opts.onLog ?? (() => {});
  const lodWanted = opts.lod ?? 2;
  const scale = opts.scale ?? 0.4;
  const textureSize = opts.textureSize ?? 512;
  const magick = opts.magickCommand ?? 'magick';

  // ---------------------------------------------------------------- parse scatter list
  const listBuf = readFileSync(opts.treeList);
  const blocks = parseTreeList(listBuf);
  if (!blocks.length) throw new Error(`No tree blocks found in ${opts.treeList}`);

  // ---------------------------------------------------------------- index model + texture files
  const files = listFilesRecursive(opts.modelsDir);
  const modelFiles = new Map<string, string>();
  const ddsFiles = new Map<string, string>();
  for (const f of files) {
    const base = f.split('/').pop()!.toLowerCase();
    if (base.endsWith('.rigid_model_v2')) modelFiles.set(base.slice(0, -'.rigid_model_v2'.length), f);
    else if (base.endsWith('.dds')) ddsFiles.set(base, f);
  }
  if (!modelFiles.size) throw new Error(`No .rigid_model_v2 files found under ${opts.modelsDir}`);

  const sigExact = new Map<string, string[]>(); // signature -> model names
  const sigNoDigits = new Map<string, string[]>();
  for (const name of modelFiles.keys()) {
    for (const [map, drop] of [[sigExact, false], [sigNoDigits, true]] as const) {
      const k = tokenSignature(name, drop);
      const arr = map.get(k) ?? [];
      arr.push(name);
      map.set(k, arr);
    }
  }
  const resolveModel = (blockName: string): string | null => {
    const lower = blockName.toLowerCase();
    if (modelFiles.has(lower)) return lower;
    const a = sigExact.get(tokenSignature(lower, false)) ?? [];
    if (a.length === 1) return a[0];
    if (a.length > 1) return a.find((x) => x.endsWith('_summer')) ?? a[0];
    const b = sigNoDigits.get(tokenSignature(lower, true)) ?? [];
    if (b.length === 1) return b[0];
    if (b.length > 1) return b.find((x) => x.endsWith('_summer')) ?? b[0];
    return null;
  };

  // ---------------------------------------------------------------- resolve types
  interface TypeWork {
    name: string; kind: number; model: RmvVegetationModel;
    textureName: string; lodIndex: number;
    positions: Float32Array; normals: Float32Array; uvs: Float32Array; indices: Uint16Array;
    height: number; triangleCount: number;
  }
  const typeByName = new Map<string, TypeWork>();
  const blockTypes: Array<{ block: TreeBlock; type: TypeWork }> = [];
  const textureNames: string[] = [];
  const skippedBlocks: string[] = [];

  for (const block of blocks) {
    const name = resolveModel(block.name);
    if (!name) { skippedBlocks.push(block.name); continue; }
    let tw = typeByName.get(name);
    if (!tw) {
      const model = parseRmv2Vegetation(readFileSync(modelFiles.get(name)!), name);
      const lodIndex = Math.max(0, Math.min(model.lods.length - 1, lodWanted));
      const lod = model.lods[lodIndex];
      const texName = model.textures.find((t) => t.includes('base_colour')) ?? model.textures[0] ?? '';
      if (texName && !textureNames.includes(texName)) textureNames.push(texName);
      let minY = Infinity, maxY = -Infinity;
      for (let i = 1; i < lod.positions.length; i += 3) { const y = lod.positions[i]; if (y < minY) minY = y; if (y > maxY) maxY = y; }
      tw = {
        name, kind: block.kind, model, textureName: texName, lodIndex,
        positions: lod.positions, normals: lod.normals, uvs: lod.uvs, indices: lod.indices,
        height: Number.isFinite(maxY - minY) ? maxY - minY : 0, triangleCount: lod.triangleCount,
      };
      typeByName.set(name, tw);
    }
    blockTypes.push({ block, type: tw });
  }
  if (skippedBlocks.length) log(`  vegetation: WARN no model for ${skippedBlocks.length} block(s): ${skippedBlocks.slice(0, 6).join(', ')}${skippedBlocks.length > 6 ? ', …' : ''}`);
  const types = [...typeByName.values()].sort((a, b) => a.name.localeCompare(b.name));
  const typeIndex = new Map(types.map((t, i) => [t.name, i]));
  textureNames.sort();
  const baseTextureCount = textureNames.length;

  // ---------------------------------------------------------------- seasonal base-colour variants
  // The game ships alternate base-colour atlases (spring / summer / autumn / harvest / winter)
  // next to the default set, e.g. `temperate_trees_winter_base_colour.dds`. Group all DDS files
  // by their season-stripped canonical name and add the variants that differ from the base
  // texture picked by the models. `default` (no season) always uses the base texture.
  const SEASONS = ['spring', 'summer', 'autumn', 'harvest', 'winter'] as const;
  const SEASON_IDS = new Set<string>(SEASONS);
  const seasonalKey = (file: string): { key: string; season: string | null } | null => {
    const suffix = '_base_colour.dds';
    if (!file.endsWith(suffix)) return null;
    const parts = file.slice(0, -suffix.length).split('_');
    let season: string | null = null;
    const rest: string[] = [];
    for (const part of parts) {
      if (!season && SEASON_IDS.has(part)) season = part;
      else rest.push(part);
    }
    return { key: rest.join('_'), season };
  };
  const variantsByKey = new Map<string, Map<string, string>>();
  for (const file of ddsFiles.keys()) {
    const parsed = seasonalKey(file);
    if (!parsed) continue;
    const group = variantsByKey.get(parsed.key) ?? new Map<string, string>();
    group.set(parsed.season ?? 'base', file);
    variantsByKey.set(parsed.key, group);
  }
  const seasonOverrides: Record<string, Record<string, number>> = {};
  for (let bi = 0; bi < baseTextureCount; bi++) {
    const baseFile = textureNames[bi];
    const parsed = seasonalKey(baseFile);
    if (!parsed) continue;
    const group = variantsByKey.get(parsed.key);
    if (!group || group.size <= 1) continue;
    for (const season of SEASONS) {
      // Harvest has no dedicated tree atlas; the game reuses the autumn foliage.
      const candidate = group.get(season) ?? (season === 'harvest' ? group.get('autumn') : undefined);
      if (!candidate || candidate === baseFile) continue;
      let altIndex = textureNames.indexOf(candidate);
      if (altIndex < 0) { altIndex = textureNames.length; textureNames.push(candidate); }
      (seasonOverrides[season] ??= {})[String(bi)] = altIndex;
    }
  }
  const seasonTextures = Object.keys(seasonOverrides).length
    ? Object.fromEntries(Object.keys(seasonOverrides).sort().map((s) => [s, seasonOverrides[s]]))
    : undefined;
  if (seasonTextures) {
    const altCount = textureNames.length - baseTextureCount;
    log(`  vegetation seasons: ${Object.keys(seasonTextures).join(', ')} → ${altCount} alternate base-colour atlas${altCount === 1 ? '' : 'es'}`);
  }
  const texIndex = new Map(textureNames.map((t, i) => [t, i]));

  // ---------------------------------------------------------------- convert textures (WebP, alpha kept)
  const outVeg = join(opts.outDir, 'vegetation');
  const outTex = join(outVeg, 'tex');
  mkdirSync(outTex, { recursive: true });
  const textureRefs: VegetationTextureRef[] = [];
  for (let i = 0; i < textureNames.length; i++) {
    const src = ddsFiles.get(textureNames[i]);
    if (!src) throw new Error(`Base-colour texture missing under ${opts.modelsDir}: ${textureNames[i]}`);
    const name = textureNames[i].replace(/\.dds$/i, '');
    const rel = `vegetation/tex/${i}_${name}.webp`;
    try {
      execFileSync(magick, [src, '-resize', `${textureSize}x${textureSize}>`, '-quality', '88', '-define', 'webp:alpha-quality=95', join(opts.outDir, rel)], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      const err = e as { stderr?: Buffer; message?: string };
      throw new Error(`ImageMagick failed to convert ${src}: ${err.stderr?.toString().slice(0, 200) ?? err.message}`);
    }
    textureRefs.push({ index: i, file: rel, name });
  }

  // ---------------------------------------------------------------- models.bin
  let totalVerts = 0, totalIndices = 0;
  for (const t of types) { totalVerts += t.positions.length / 3; totalIndices += t.indices.length; }
  const namesBlob = Buffer.from(types.map((t) => t.name).join('\0'), 'utf8');
  const nameOffsets: number[] = [];
  { let o = 0; for (const t of types) { nameOffsets.push(o); o += Buffer.byteLength(t.name, 'utf8') + 1; } }

  let cursor = VEG_MODELS_HEADER_SIZE + types.length * VEG_TYPE_ENTRY_SIZE;
  const layout = types.map((t) => {
    const vc = t.positions.length / 3;
    const vOff = (cursor + 3) & ~3;
    cursor = vOff + vc * VEG_VERTEX_SIZE;
    const iOff = (cursor + 3) & ~3;
    cursor = iOff + t.indices.length * 2;
    return { vOff, iOff, vc };
  });
  const stringBlobOffset = (cursor + 3) & ~3;
  const modelsBuf = Buffer.alloc(stringBlobOffset + namesBlob.length);
  const mv = new DataView(modelsBuf.buffer, modelsBuf.byteOffset, modelsBuf.byteLength);
  modelsBuf.write('TKVG', 0, 'latin1');
  mv.setUint16(4, VEG_VERSION, true);
  mv.setUint16(6, VEG_MODELS_HEADER_SIZE, true);
  mv.setUint32(8, types.length, true);
  mv.setUint32(12, totalVerts, true);
  mv.setUint32(16, totalIndices, true);
  mv.setUint32(20, stringBlobOffset, true);
  mv.setUint32(24, namesBlob.length, true);

  types.forEach((t, ti) => {
    const e = VEG_MODELS_HEADER_SIZE + ti * VEG_TYPE_ENTRY_SIZE;
    const { vOff, iOff, vc } = layout[ti];
    modelsBuf[e] = t.kind;
    modelsBuf[e + 1] = texIndex.get(t.textureName) ?? 255;
    modelsBuf[e + 2] = t.lodIndex;
    mv.setUint32(e + 4, vOff, true);
    mv.setUint32(e + 8, vc, true);
    mv.setUint32(e + 12, iOff, true);
    mv.setUint32(e + 16, t.indices.length, true);
    mv.setFloat32(e + 20, t.height, true);
    mv.setUint32(e + 24, stringBlobOffset + nameOffsets[ti], true);
    mv.setUint16(e + 28, Buffer.byteLength(t.name, 'utf8'), true);
    for (let v = 0; v < vc; v++) {
      const o = vOff + v * VEG_VERTEX_SIZE;
      mv.setFloat32(o, t.positions[v * 3], true);
      mv.setFloat32(o + 4, t.positions[v * 3 + 1], true);
      mv.setFloat32(o + 8, t.positions[v * 3 + 2], true);
      mv.setFloat32(o + 12, t.uvs[v * 2], true);
      mv.setFloat32(o + 16, t.uvs[v * 2 + 1], true);
      mv.setInt8(o + 20, Math.max(-127, Math.min(127, Math.round(t.normals[v * 3] * 127))));
      mv.setInt8(o + 21, Math.max(-127, Math.min(127, Math.round(t.normals[v * 3 + 1] * 127))));
      mv.setInt8(o + 22, Math.max(-127, Math.min(127, Math.round(t.normals[v * 3 + 2] * 127))));
      mv.setInt8(o + 23, 0);
    }
    for (let i = 0; i < t.indices.length; i++) mv.setUint16(iOff + i * 2, t.indices[i], true);
  });
  namesBlob.copy(modelsBuf, stringBlobOffset);

  // ---------------------------------------------------------------- instances.bin
  const instances: InstanceRec[] = [];
  const kindCounts = [0, 0, 0];
  for (const { block, type } of blockTypes) {
    const ti = typeIndex.get(type.name)!;
    const b = listBuf;
    for (let i = 0; i < block.count; i++) {
      const r = block.dataStart + i * block.recordSize;
      instances.push({
        type: ti,
        x: b.readFloatLE(r), y: b.readFloatLE(r + 4), z: b.readFloatLE(r + 8),
        variant: b[r + 13] & 0xff,
      });
    }
    kindCounts[type.kind] += block.count;
  }
  // stable spatial ordering helps GPU instance coherence (sort by type then z then x)
  instances.sort((a, b) => (a.type - b.type) || (a.z - b.z) || (a.x - b.x));

  const instBuf = Buffer.alloc(VEG_INSTANCES_HEADER_SIZE + instances.length * VEG_INSTANCE_SIZE);
  instBuf.write('TKVI', 0, 'latin1');
  const iv = new DataView(instBuf.buffer, instBuf.byteOffset, instBuf.byteLength);
  iv.setUint16(4, VEG_VERSION, true);
  iv.setUint16(6, VEG_INSTANCES_HEADER_SIZE, true);
  iv.setUint32(8, instances.length, true);
  instances.forEach((inst, i) => {
    const o = VEG_INSTANCES_HEADER_SIZE + i * VEG_INSTANCE_SIZE;
    iv.setFloat32(o, inst.x, true);
    iv.setFloat32(o + 4, inst.y, true);
    iv.setFloat32(o + 8, inst.z, true);
    iv.setUint16(o + 12, inst.type, true);
    instBuf[o + 14] = inst.variant;
    instBuf[o + 15] = 0;
  });

  writeFileSync(join(outVeg, 'models.bin'), modelsBuf);
  writeFileSync(join(outVeg, 'instances.bin'), instBuf);

  let triangles = 0;
  for (const inst of instances) triangles += types[inst.type].triangleCount;
  const manifest: VegetationManifestBlock = {
    models: 'vegetation/models.bin',
    instances: 'vegetation/instances.bin',
    textures: textureRefs,
    counts: {
      types: types.length, instances: instances.length,
      trees: kindCounts[0], rocks: kindCounts[1], foliage: kindCounts[2],
      vertices: totalVerts, triangles,
    },
    render: { scale, lod: lodWanted, textureSize },
    ...(seasonTextures ? { seasonTextures } : {}),
  };
  const stats = { instances: instances.length, types: types.length, triangles, instancesOutsideTerrain: 0 };
  log(`  vegetation: ${types.length} types, ${instances.length} instances (${kindCounts[0]} trees, ${kindCounts[1]} rocks/shrubs, ${kindCounts[2]} foliage/flowers), LOD ${lodWanted}, ${triangles.toLocaleString()} triangles, ${textureRefs.length} textures${seasonTextures ? ` (${Object.keys(seasonTextures).join('/')} variants)` : ''}`);
  return { manifest, stats };
}
