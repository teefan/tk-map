import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseBmdPrefab, selectBmdInstances, type BmdPrefab } from './bmd.ts';
import { parseRmv2Model, type RmvModel } from './rmv2.ts';
import type { RpfmClient } from './rpfm.ts';

/**
 * 3D campaign settlement builder (THREE KINGDOMS).
 *
 * Settlements on the campaign map are assembled by the game from FASTBIN0 `.bmd` prefab
 * layouts (`prefabs/campaign/settlement_layouts/...` for walled cities & ports and
 * `prefabs/campaign/resource_*.bmd` for resource settlements) whose instances reference
 * `.rigid_model_v2` / `.wsmodel` meshes under `rigidmodels/campaign/settlements`.
 *
 * The builder resolves every startpos settlement's display prefab through the DB tables
 * (`campaign_settlement_display_*`), selects the instances visible for the current export
 * types / building state / time of day, converts the prefab transforms into viewer-local
 * space (game Z → viewer −Z, settlement yaw, uniform scale) and writes:
 *
 *  - settlements/models.bin     "TKSM" v1 — unique models → material parts (base texture + mesh)
 *  - settlements/instances.bin  "TKSI" v1 — one record per placed instance (settlement, model, 3×3 + translation)
 *  - settlements/tex/<i>_<name>.webp — base-colour textures (via ImageMagick)
 */

export const SETTLE_MODELS_MAGIC = 'TKSM';
export const SETTLE_INSTANCES_MAGIC = 'TKSI';
export const SETTLE_VERSION = 1;
export const SETTLE_MODELS_HEADER_SIZE = 32;
export const SETTLE_MODEL_ENTRY_SIZE = 24;
export const SETTLE_PART_ENTRY_SIZE = 24;
export const SETTLE_INSTANCES_HEADER_SIZE = 32;
export const SETTLE_INSTANCE_SIZE = 56;
export const SETTLE_VERTEX_SIZE = 24;

export interface SettlementDisplayDb {
  /** settlement key (`settlement:…`) → layout id. */
  layouts: Map<string, string>;
  /** `${layout}|${buildingLevel}` → building model id. */
  layoutBuildings: Map<string, string>;
  /** building model id → prefab BMD path + export types. */
  displayBuildings: Map<string, { bmd: string; exportTypes: string }>;
  /** building level key → building model id (resource / district settlements). */
  buildingIds: Map<string, string>;
  /** settlement key → yaw rotation in radians. */
  rotations: Map<string, number>;
}

/** Fetches the settlement display tables from the game DB through RPFM. */
export async function fetchSettlementDisplayDb(client: RpfmClient): Promise<SettlementDisplayDb> {
  const [layoutsT, lbT, dispT, idsT, rotT] = await Promise.all([
    client.fetchTable('db/campaign_settlement_display_settlement_layouts_tables/data__'),
    client.fetchTable('db/campaign_settlement_display_settlement_layout_buildings_tables/data__'),
    client.fetchTable('db/campaign_settlement_display_buildings_tables/data__'),
    client.fetchTable('db/campaign_settlement_display_building_ids_tables/data__'),
    client.fetchTable('db/campaign_settlement_display_settlement_rotations_tables/data__'),
  ]);
  const layouts = new Map<string, string>();
  for (const r of layoutsT.rows) {
    const layout = String(r.layout ?? ''); const settlement = String(r.settlement ?? '');
    if (layout && settlement) layouts.set(settlement, layout);
  }
  const layoutBuildings = new Map<string, string>();
  for (const r of lbT.rows) {
    const layout = String(r.layout ?? ''); const level = String(r.building_level ?? ''); const bm = String(r.building_model ?? '');
    if (layout && level && bm) layoutBuildings.set(`${layout}|${level}`, bm);
  }
  const displayBuildings = new Map<string, { bmd: string; exportTypes: string }>();
  for (const r of dispT.rows) {
    const id = String(r.model_id ?? ''); const bmd = String(r.building_bmd ?? '').replace(/\\/g, '/');
    if (id && bmd) displayBuildings.set(id, { bmd, exportTypes: String(r.bmd_export_types ?? '') });
  }
  const buildingIds = new Map<string, string>();
  for (const r of idsT.rows) {
    const level = String(r.building_level_key ?? ''); const key = String(r.key ?? ''); const bm = String(r.building_model_id ?? '');
    if (level && bm) buildingIds.set(level, bm);
    if (key && bm) buildingIds.set(key, bm);
  }
  const rotations = new Map<string, number>();
  for (const r of rotT.rows) {
    const settlement = String(r.settlement ?? ''); const rot = Number(r.rotation ?? 0);
    if (settlement && Number.isFinite(rot)) rotations.set(settlement, rot);
  }
  return { layouts, layoutBuildings, displayBuildings, buildingIds, rotations };
}

export interface SettlementPlacement {
  /** Index in the bundle's settlements.json array (anchor position / id). */
  settlementIndex: number;
  settlementKey: string | null;
  regionKey: string;
  /** Primary slot building level key (e.g. `3k_city_3`, `3k_resource_…_2`). */
  primaryBuilding: string | null;
  col: number;
  row: number;
}

export interface Settlements3dTextureRef { index: number; file: string; name: string; }

export interface Settlements3dManifestBlock {
  models: string;
  instances: string;
  textures: Settlements3dTextureRef[];
  counts: {
    models: number;
    parts: number;
    instances: number;
    triangles: number;
    settlements: number;
    skippedInstances: number;
  };
  render: { scale: number; lod: number; textureSize: number };
}

export interface Settlements3dBuildOptions {
  outDir: string;
  /** Folder scanned recursively for settlement `.rigid_model_v2` models and `.dds` textures. */
  modelsDir: string;
  /** Folder scanned recursively for campaign `.bmd` prefabs. */
  prefabsDir: string;
  placements: SettlementPlacement[];
  displayDb: SettlementDisplayDb;
  /** Viewer units per prefab unit (default 0.4). */
  scale?: number;
  /** LOD index to export (default 0 = highest detail). */
  lod?: number;
  /** Max base-colour texture size in px (default 512). */
  textureSize?: number;
  magickCommand?: string;
  onLog?: (msg: string) => void;
}

export interface Settlements3dBuildResult {
  manifest: Settlements3dManifestBlock;
  stats: {
    settlements: number;
    settlementsSkipped: number;
    instances: number;
    skippedInstances: number;
    models: number;
    parts: number;
    triangles: number;
    textures: number;
  };
}

function listFilesRecursive(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) listFilesRecursive(p, out);
    else out.push(p);
  }
  return out;
}

const BASENAME_MODEL = /^(.*)\.rigid_model_v2$/i;

function modelBaseName(p: string): string {
  const base = p.replace(/\\/g, '/').split('/').pop()!.toLowerCase();
  const m = BASENAME_MODEL.exec(base);
  return m ? m[1] : base.replace(/\.wsmodel$/i, '');
}

/** Resolves a BMD model path to a `.rigid_model_v2` file in the models folder. */
function resolveGeometry(modelFiles: Map<string, string>, bmdPath: string): { key: string; file: string } | null {
  const base = modelBaseName(bmdPath);
  const file = modelFiles.get(base);
  return file ? { key: base, file } : null;
}

interface InstanceDraft {
  settlementIndex: number;
  modelKey: string;
  linear: number[];       // 9 row-major floats, viewer-local (already yawed + scaled)
  translation: [number, number, number];
}

interface ModelEntry {
  key: string;
  name: string;
  parts: RmvModel['parts'];
  triangleCount: number;
  vertexCount: number;
  partStart: number;
}

function loadPrefab(prefabsByPath: Map<string, string>, bmdPath: string, cache: Map<string, BmdPrefab | null>): BmdPrefab | null {
  const norm = bmdPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const lower = norm.toLowerCase();
  let file = prefabsByPath.get(lower);
  if (!file) {
    // try suffix match (e.g. case differences or folder remapping)
    const base = lower.split('/').pop()!;
    for (const [k, v] of prefabsByPath) {
      if (k.endsWith('/' + base) || k === base) { file = v; break; }
    }
  }
  if (!file) return null;
  if (cache.has(file)) return cache.get(file)!;
  let parsed: BmdPrefab | null = null;
  try { parsed = parseBmdPrefab(readFileSync(file)); } catch { parsed = null; }
  cache.set(file, parsed);
  return parsed;
}

export function buildSettlements3d(opts: Settlements3dBuildOptions): Settlements3dBuildResult {
  const log = opts.onLog ?? (() => {});
  const scale = opts.scale ?? 0.4;
  const lod = opts.lod ?? 0;
  const textureSize = opts.textureSize ?? 512;
  const magick = opts.magickCommand ?? 'magick';

  // ---------------------------------------------------------------- scan model + texture files
  const files = listFilesRecursive(opts.modelsDir);
  const modelFiles = new Map<string, string>();
  const ddsFiles = new Map<string, string>();
  for (const f of files) {
    const base = f.replace(/\\/g, '/').split('/').pop()!.toLowerCase();
    if (base.endsWith('.rigid_model_v2')) modelFiles.set(base.slice(0, -'.rigid_model_v2'.length), f);
    else if (base.endsWith('.dds')) ddsFiles.set(base, f);
  }
  if (!modelFiles.size) throw new Error(`No .rigid_model_v2 files found under ${opts.modelsDir}`);

  // ---------------------------------------------------------------- scan prefabs
  const prefabsByPath = new Map<string, string>();
  if (statSync(opts.prefabsDir).isDirectory()) {
    for (const f of listFilesRecursive(opts.prefabsDir)) {
      if (!f.toLowerCase().endsWith('.bmd')) continue;
      const norm = f.replace(/\\/g, '/').toLowerCase();
      const idx = norm.indexOf('prefabs/campaign/');
      const rel = idx >= 0 ? norm.slice(idx) : norm.split('/').slice(-2).join('/');
      prefabsByPath.set(rel, f);
      // also register the bare basename as a fallback
      const base = norm.split('/').pop()!;
      if (!prefabsByPath.has(base)) prefabsByPath.set(base, f);
    }
  } else {
    const norm = opts.prefabsDir.replace(/\\/g, '/').toLowerCase();
    prefabsByPath.set(norm.split('/').pop()!, opts.prefabsDir);
  }
  if (!prefabsByPath.size) throw new Error(`No .bmd prefabs found under ${opts.prefabsDir}`);

  // ---------------------------------------------------------------- resolve placements → prefab + export types
  interface PlacementWork {
    settlementIndex: number;
    settlementKey: string | null;
    rotation: number;
    exportTypes: string;
    prefab: BmdPrefab;
    prefabPath: string;
  }
  const prefabCache = new Map<string, BmdPrefab | null>();
  const works: PlacementWork[] = [];
  const unresolved: string[] = [];
  for (const pl of opts.placements) {
    const sk = pl.settlementKey ?? `settlement:${pl.regionKey}`;
    const layout = opts.displayDb.layouts.get(sk);
    const lvl = pl.primaryBuilding;
    let entry: { bmd: string; exportTypes: string } | undefined;
    if (layout && lvl) {
      const bm = opts.displayDb.layoutBuildings.get(`${layout}|${lvl}`);
      if (bm) entry = opts.displayDb.displayBuildings.get(bm);
    }
    if (!entry && lvl) {
      const bm = opts.displayDb.buildingIds.get(lvl);
      if (bm) entry = opts.displayDb.displayBuildings.get(bm);
    }
    if (!entry) { unresolved.push(`${pl.regionKey} (${lvl ?? 'no primary'})`); continue; }
    const prefab = loadPrefab(prefabsByPath, entry.bmd, prefabCache);
    if (!prefab) { unresolved.push(`${pl.regionKey} (${entry.bmd} not found/parsed)`); continue; }
    works.push({
      settlementIndex: pl.settlementIndex,
      settlementKey: sk,
      rotation: opts.displayDb.rotations.get(sk) ?? 0,
      exportTypes: entry.exportTypes,
      prefab,
      prefabPath: entry.bmd,
    });
  }
  if (unresolved.length) log(`  settlements3d: skipped ${unresolved.length} settlement(s) without prefab/mesh: ${unresolved.slice(0, 6).join(', ')}${unresolved.length > 6 ? ', …' : ''}`);

  // ---------------------------------------------------------------- collect instances + lazily parse models
  const modelCache = new Map<string, RmvModel | null>();
  const modelTextureNames = new Map<string, string>(); // model key → default texture fallback
  const instances: InstanceDraft[] = [];
  const modelUsage = new Map<string, { name: string; rv2Path: string }>();
  let skippedInstances = 0;
  let skippedNonSettlement = 0;

  for (const w of works) {
    // Nanman layouts only hold fences/terrain pieces; the huts & halls live in the default
    // Nanman palace slot prefab, which we centre on the settlement anchor.
    const layerSets: Array<{ prefab: BmdPrefab; exportTypes: string; offset: [number, number, number] }> = [
      { prefab: w.prefab, exportTypes: w.exportTypes, offset: [0, 0, 0] },
    ];
    if (/dlc06_(land|port)_layout/.test(w.prefabPath.toLowerCase())) {
      const m = /settlement_level_(\d+)/.exec(w.exportTypes);
      const np = m ? loadPrefab(prefabsByPath, 'prefabs/campaign/slot_default_nanman_palace.bmd', prefabCache) : null;
      if (m && np) layerSets.push({ prefab: np, exportTypes: `settlement_level_${m[1]}`, offset: [-2.9, 0, 0] });
    }
    const yaw = -w.rotation;
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    // viewer-space yaw rotation matrix (row-major): R_y(yaw)
    const r00 = cy, r01 = 0, r02 = sy;
    const r10 = 0, r11 = 1, r12 = 0;
    const r20 = -sy, r21 = 0, r22 = cy;
    for (const set of layerSets) {
      const selected = selectBmdInstances(set.prefab, set.exportTypes);
      for (const inst of selected) {
      const modelPath = set.prefab.models[inst.model];
      if (!modelPath) { skippedInstances++; continue; }
      const geo = resolveGeometry(modelFiles, modelPath);
      if (!geo) { skippedInstances++; skippedNonSettlement++; continue; }
      if (!modelCache.has(geo.key)) {
        let parsed: RmvModel | null = null;
        try { parsed = parseRmv2Model(readFileSync(geo.file), geo.key, lod); } catch { parsed = null; }
        modelCache.set(geo.key, parsed);
      }
      const model = modelCache.get(geo.key);
      if (!model || !model.parts.length) { skippedInstances++; continue; }
      if (!modelUsage.has(geo.key)) {
        modelUsage.set(geo.key, { name: geo.key, rv2Path: geo.file });
        const fallback = model.parts.find((p) => p.baseTexture)?.baseTexture ?? '';
        modelTextureNames.set(geo.key, fallback);
      }
      // Game → viewer local axes: S * M * S with S = diag(1, 1, -1); t → S t.
      const m = inst.linear, t = inst.translation;
      const mv00 = m[0], mv01 = m[1], mv02 = -m[2];
      const mv10 = m[3], mv11 = m[4], mv12 = -m[5];
      const mv20 = -m[6], mv21 = -m[7], mv22 = m[8];
      const tv0 = t[0] + set.offset[0], tv1 = t[1] + set.offset[1], tv2 = -(t[2] + set.offset[2]);
      // Apply settlement yaw (viewer R_y) then uniform scale.
      const l00 = (r00 * mv00 + r01 * mv10 + r02 * mv20) * scale;
      const l01 = (r00 * mv01 + r01 * mv11 + r02 * mv21) * scale;
      const l02 = (r00 * mv02 + r01 * mv12 + r02 * mv22) * scale;
      const l10 = (r10 * mv00 + r11 * mv10 + r12 * mv20) * scale;
      const l11 = (r10 * mv01 + r11 * mv11 + r12 * mv21) * scale;
      const l12 = (r10 * mv02 + r11 * mv12 + r12 * mv22) * scale;
      const l20 = (r20 * mv00 + r21 * mv10 + r22 * mv20) * scale;
      const l21 = (r20 * mv01 + r21 * mv11 + r22 * mv21) * scale;
      const l22 = (r20 * mv02 + r21 * mv12 + r22 * mv22) * scale;
      const tx = (r00 * tv0 + r01 * tv1 + r02 * tv2) * scale;
      const ty = (r10 * tv0 + r11 * tv1 + r12 * tv2) * scale;
      const tz = (r20 * tv0 + r21 * tv1 + r22 * tv2) * scale;
      instances.push({
        settlementIndex: w.settlementIndex,
        modelKey: geo.key,
        linear: [l00, l01, l02, l10, l11, l12, l20, l21, l22],
        translation: [tx, ty, tz],
      });
      }
    }
  }

  // ---------------------------------------------------------------- build model + part + texture tables
  const modelKeys = [...modelUsage.keys()].sort((a, b) => a.localeCompare(b));
  const modelIndex = new Map(modelKeys.map((k, i) => [k, i]));
  const models: ModelEntry[] = [];
  const parts: Array<{ model: number; part: RmvModel['parts'][number]; texture: number }> = [];
  const textureNameSet = new Set<string>();
  const missingTextures = new Set<string>();
  const fallbackTexture = ddsFiles.has('settlement_base_colour.dds') ? 'settlement_base_colour.dds' : '';
  let totalVerts = 0, totalIndices = 0, totalTriangles = 0;

  for (const key of modelKeys) {
    const model = modelCache.get(key)!;
    const entry: ModelEntry = {
      key, name: key, parts: model.parts, triangleCount: model.triangleCount,
      vertexCount: model.vertexCount, partStart: parts.length,
    };
    for (const part of model.parts) {
      let tex = part.baseTexture;
      if (!tex || !ddsFiles.has(tex)) {
        if (tex) missingTextures.add(tex);
        tex = fallbackTexture;
      }
      if (!tex) { skippedInstances++; continue; }
      textureNameSet.add(tex);
      parts.push({ model: models.length, part, texture: 0 });
      totalVerts += part.vertexCount;
      totalIndices += part.indices.length;
    }
    totalTriangles += model.triangleCount;
    models.push(entry);
  }
  if (missingTextures.size) log(`  settlements3d: WARN missing base textures (using ${fallbackTexture || 'none'}): ${[...missingTextures].join(', ')}`);
  if (!models.length) throw new Error('settlements3d: no settlement models resolved');

  // textures sorted
  const textureNames = [...textureNameSet].sort();
  const textureIndex = new Map(textureNames.map((t, i) => [t, i]));
  for (const p of parts) p.texture = textureIndex.get(ddsFiles.has(p.part.baseTexture) ? p.part.baseTexture : fallbackTexture) ?? 0;

  // ---------------------------------------------------------------- convert textures to WebP
  const outSet = join(opts.outDir, 'settlements');
  const outTex = join(outSet, 'tex');
  mkdirSync(outTex, { recursive: true });
  const textureRefs: Settlements3dTextureRef[] = [];
  for (let i = 0; i < textureNames.length; i++) {
    const src = ddsFiles.get(textureNames[i]);
    if (!src) continue;
    const name = textureNames[i].replace(/\.dds$/i, '');
    const rel = `settlements/tex/${i}_${name}.webp`;
    try {
      execFileSync(magick, [src, '-resize', `${textureSize}x${textureSize}>`, '-quality', '88', join(opts.outDir, rel)], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      const err = e as { stderr?: Buffer; message?: string };
      throw new Error(`ImageMagick failed to convert ${src}: ${err.stderr?.toString().slice(0, 200) ?? err.message}`);
    }
    textureRefs.push({ index: i, file: rel, name });
  }

  // ---------------------------------------------------------------- write settlements/models.bin
  const namesBlobParts: Buffer[] = [];
  const nameOffsets: number[] = [];
  let namesLen = 0;
  for (const m of models) {
    const b = Buffer.from(m.name, 'utf8');
    nameOffsets.push(namesLen);
    namesBlobParts.push(b, Buffer.from([0]));
    namesLen += b.length + 1;
  }
  const namesBlob = Buffer.concat(namesBlobParts);
  const tableEnd = SETTLE_MODELS_HEADER_SIZE + models.length * SETTLE_MODEL_ENTRY_SIZE + parts.length * SETTLE_PART_ENTRY_SIZE;
  let cursor = (tableEnd + 3) & ~3;
  const partLayout: Array<{ vOff: number; iOff: number }> = [];
  for (const p of parts) {
    const vOff = (cursor + 3) & ~3;
    cursor = vOff + p.part.vertexCount * SETTLE_VERTEX_SIZE;
    const iOff = (cursor + 3) & ~3;
    cursor = iOff + p.part.indices.length * 2;
    partLayout.push({ vOff, iOff });
  }
  const stringBlobOffset = (cursor + 3) & ~3;
  const modelsBuf = Buffer.alloc(stringBlobOffset + namesBlob.length);
  const mv = new DataView(modelsBuf.buffer, modelsBuf.byteOffset, modelsBuf.byteLength);
  modelsBuf.write(SETTLE_MODELS_MAGIC, 0, 'latin1');
  mv.setUint16(4, SETTLE_VERSION, true);
  mv.setUint16(6, SETTLE_MODELS_HEADER_SIZE, true);
  mv.setUint32(8, models.length, true);
  mv.setUint32(12, parts.length, true);
  mv.setUint32(16, totalVerts, true);
  mv.setUint32(20, totalIndices, true);
  mv.setUint32(24, stringBlobOffset, true);
  mv.setUint32(28, namesBlob.length, true);

  models.forEach((m, mi) => {
    const e = SETTLE_MODELS_HEADER_SIZE + mi * SETTLE_MODEL_ENTRY_SIZE;
    mv.setUint32(e, stringBlobOffset + nameOffsets[mi], true);
    mv.setUint16(e + 4, Buffer.byteLength(m.name, 'utf8'), true);
    mv.setUint16(e + 6, m.partStart, true);
    mv.setUint16(e + 8, m.parts.length, true);
    mv.setUint16(e + 10, 0, true);
    mv.setUint32(e + 12, m.triangleCount, true);
    mv.setUint32(e + 16, m.vertexCount, true);
    mv.setUint32(e + 20, 0, true);
  });
  const partTableOff = SETTLE_MODELS_HEADER_SIZE + models.length * SETTLE_MODEL_ENTRY_SIZE;
  parts.forEach((p, pi) => {
    const e = partTableOff + pi * SETTLE_PART_ENTRY_SIZE;
    const { vOff, iOff } = partLayout[pi];
    mv.setUint16(e, p.texture, true);
    mv.setUint16(e + 2, 0, true);
    mv.setUint32(e + 4, vOff, true);
    mv.setUint32(e + 8, p.part.vertexCount, true);
    mv.setUint32(e + 12, iOff, true);
    mv.setUint32(e + 16, p.part.indices.length, true);
    mv.setUint32(e + 20, 0, true);
    const { positions, uvs, normals, indices, vertexCount } = p.part;
    for (let v = 0; v < vertexCount; v++) {
      const o = vOff + v * SETTLE_VERTEX_SIZE;
      mv.setFloat32(o, positions[v * 3], true);
      mv.setFloat32(o + 4, positions[v * 3 + 1], true);
      mv.setFloat32(o + 8, positions[v * 3 + 2], true);
      mv.setFloat32(o + 12, uvs[v * 2], true);
      mv.setFloat32(o + 16, uvs[v * 2 + 1], true);
      mv.setInt8(o + 20, Math.max(-127, Math.min(127, Math.round(normals[v * 3] * 127))));
      mv.setInt8(o + 21, Math.max(-127, Math.min(127, Math.round(normals[v * 3 + 1] * 127))));
      mv.setInt8(o + 22, Math.max(-127, Math.min(127, Math.round(normals[v * 3 + 2] * 127))));
      mv.setInt8(o + 23, 0);
    }
    for (let i = 0; i < indices.length; i++) mv.setUint16(iOff + i * 2, indices[i], true);
  });
  namesBlob.copy(modelsBuf, stringBlobOffset);
  writeFileSync(join(outSet, 'models.bin'), modelsBuf);

  // ---------------------------------------------------------------- write settlements/instances.bin
  const placed = instances
    .map((inst) => ({ ...inst, model: modelIndex.get(inst.modelKey) ?? 0xffff }))
    .filter((i) => i.model !== 0xffff);
  placed.sort((a, b) => (a.model - b.model) || (a.settlementIndex - b.settlementIndex));
  const instBuf = Buffer.alloc(SETTLE_INSTANCES_HEADER_SIZE + placed.length * SETTLE_INSTANCE_SIZE);
  const iv = new DataView(instBuf.buffer, instBuf.byteOffset, instBuf.byteLength);
  instBuf.write(SETTLE_INSTANCES_MAGIC, 0, 'latin1');
  iv.setUint16(4, SETTLE_VERSION, true);
  iv.setUint16(6, SETTLE_INSTANCES_HEADER_SIZE, true);
  iv.setUint32(8, placed.length, true);
  iv.setUint32(12, works.length, true);
  iv.setUint32(16, models.length, true);
  placed.forEach((inst, i) => {
    const o = SETTLE_INSTANCES_HEADER_SIZE + i * SETTLE_INSTANCE_SIZE;
    iv.setUint16(o, inst.settlementIndex, true);
    iv.setUint16(o + 2, inst.model, true);
    iv.setUint32(o + 4, 0, true);
    for (let k = 0; k < 9; k++) iv.setFloat32(o + 8 + k * 4, inst.linear[k], true);
    iv.setFloat32(o + 44, inst.translation[0], true);
    iv.setFloat32(o + 48, inst.translation[1], true);
    iv.setFloat32(o + 52, inst.translation[2], true);
  });
  writeFileSync(join(outSet, 'instances.bin'), instBuf);

  const triangles = placed.reduce((n, inst) => n + models.find((m) => m.key === inst.modelKey)!.triangleCount, 0);
  const renderedSettlements = new Set(placed.map((inst) => inst.settlementIndex)).size;
  const manifest: Settlements3dManifestBlock = {
    models: 'settlements/models.bin',
    instances: 'settlements/instances.bin',
    textures: textureRefs,
    counts: {
      models: models.length,
      parts: parts.length,
      instances: placed.length,
      triangles,
      settlements: renderedSettlements,
      skippedInstances,
    },
    render: { scale, lod, textureSize },
  };
  log(`  settlements3d: ${renderedSettlements} settlements (${works.length} prefabs), ${placed.length} instances, ${models.length} models / ${parts.length} parts, ${triangles.toLocaleString()} triangles, ${textureRefs.length} textures, skipped ${skippedInstances} (${skippedNonSettlement} non-settlement/outside props)`);
  return {
    manifest,
    stats: {
      settlements: renderedSettlements,
      settlementsSkipped: unresolved.length,
      instances: placed.length,
      skippedInstances,
      models: models.length,
      parts: parts.length,
      triangles,
      textures: textureRefs.length,
    },
  };
}
