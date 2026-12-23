import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseBmdPrefab, selectBmdInstances, selectSlotAnchor, settlementLevelBit, type BmdInstance, type BmdPrefab } from './bmd.ts';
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

export interface SettlementSlotGroup {
  /** Campaign slot group / BMD slot-anchor name, e.g. `campaign_metal_default`. */
  group: string;
  /** Base prefab name, e.g. `me_labour` (fallback when the display model is missing). */
  prefabName: string;
  /** Building-level export tag from the DB, e.g. `building_level_2`. */
  levelExportType: string;
}

export interface SettlementFillerEntry {
  /** Generic empty-slot prefab BMD path (e.g. `prefabs/campaign/empty_slot_1.bmd`). */
  bmd: string;
  /** Display export types from the DB (e.g. `settlement_level_5`; the building tier is inferred). */
  exportTypes: string;
}

export interface SettlementDisplayDb {
  /** settlement key (`settlement:…`) → layout id. */
  layouts: Map<string, string>;
  /** `${layout}|${buildingLevel}` → building model id. */
  layoutBuildings: Map<string, string>;
  /** building model id → prefab BMD path + export types. */
  displayBuildings: Map<string, { bmd: string; exportTypes: string }>;
  /** building level key → building model id (resource / district settlements & slot buildings). */
  buildingIds: Map<string, string>;
  /** building level key → campaign slot group (secondary buildings placed at layout anchors). */
  slotGroups: Map<string, SettlementSlotGroup>;
  /**
   * `${style}:${cityLevel}` (`main` | `nanman`) → generic empty-slot prefab variants
   * (`generic_slots_empty_city_<level>_v1..10`, ordered by variant) shown on empty
   * active layout anchors (`building_state = normal`).
   */
  fillerSlots: Map<string, SettlementFillerEntry[]>;
  /** settlement key → yaw rotation in radians. */
  rotations: Map<string, number>;
}

/** Fetches the settlement display tables from the game DB through RPFM. */
export async function fetchSettlementDisplayDb(client: RpfmClient): Promise<SettlementDisplayDb> {
  const [layoutsT, lbT, dispT, idsT, rotT, slotGroupsT] = await Promise.all([
    client.fetchTable('db/campaign_settlement_display_settlement_layouts_tables/data__'),
    client.fetchTable('db/campaign_settlement_display_settlement_layout_buildings_tables/data__'),
    client.fetchTable('db/campaign_settlement_display_buildings_tables/data__'),
    client.fetchTable('db/campaign_settlement_display_building_ids_tables/data__'),
    client.fetchTable('db/campaign_settlement_display_settlement_rotations_tables/data__'),
    client.fetchTable('db/building_levels_campaign_building_slot_groups_tables/data__'),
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
  const fillerBuckets = new Map<string, Array<{ variant: number; bmd: string; exportTypes: string }>>();
  for (const r of dispT.rows) {
    const id = String(r.model_id ?? ''); const bmd = String(r.building_bmd ?? '').replace(/\\/g, '/');
    if (id && bmd) displayBuildings.set(id, { bmd, exportTypes: String(r.bmd_export_types ?? '') });
    // Generic empty-slot filler prefabs (campaign_groups …generic_slots_empty_city_<level>):
    // main `3k_main_building_model_generic_slots_empty_city_<level>[_v<v>]`,
    // Nanman `3k_dlc06_building_model_generic_slots_empty_city_<level>[_v<v>]_nanman`.
    const fm = /^3k_(main|dlc06)_building_model_generic_slots_empty_city_(\d+)(?:_v(\d+))?(_nanman)?$/.exec(id);
    if (!fm || !bmd) continue;
    const style = fm[1] === 'dlc06' ? 'nanman' : 'main';
    if ((style === 'nanman') !== Boolean(fm[4])) continue;
    const level = Number(fm[2]);
    const variant = fm[3] ? Number(fm[3]) : 1;
    const key = `${style}:${level}`;
    let bucket = fillerBuckets.get(key);
    if (!bucket) { bucket = []; fillerBuckets.set(key, bucket); }
    bucket.push({ variant, bmd, exportTypes: String(r.bmd_export_types ?? '') });
  }
  const fillerSlots = new Map<string, SettlementFillerEntry[]>();
  for (const [key, bucket] of fillerBuckets) {
    bucket.sort((a, b) => a.variant - b.variant);
    fillerSlots.set(key, bucket.map(({ bmd, exportTypes }) => ({ bmd, exportTypes })));
  }
  const buildingIds = new Map<string, string>();
  for (const r of idsT.rows) {
    const level = String(r.building_level_key ?? ''); const bm = String(r.building_model_id ?? '');
    if (level && bm) buildingIds.set(level, bm);
  }
  const slotGroups = new Map<string, SettlementSlotGroup>();
  for (const r of slotGroupsT.rows) {
    const level = String(r.building_level ?? ''); const group = String(r.group_key ?? '');
    if (!level || !group.startsWith('campaign_')) continue;
    slotGroups.set(level, {
      group,
      prefabName: String(r.prefab_name ?? ''),
      levelExportType: String(r.level_bmd_export_type ?? ''),
    });
  }
  const rotations = new Map<string, number>();
  for (const r of rotT.rows) {
    const settlement = String(r.settlement ?? ''); const rot = Number(r.rotation ?? 0);
    if (settlement && Number.isFinite(rot)) rotations.set(settlement, rot);
  }
  return { layouts, layoutBuildings, displayBuildings, buildingIds, slotGroups, fillerSlots, rotations };
}

export interface SettlementPlacement {
  /** Index in the bundle's settlements.json array (anchor position / id). */
  settlementIndex: number;
  settlementKey: string | null;
  regionKey: string;
  /** Primary slot building level key (e.g. `3k_city_3`, `3k_resource_…_2`). */
  primaryBuilding: string | null;
  /** Secondary / port buildings in startpos slot order (key = building level key). */
  buildings?: Array<{ key: string; type: string }>;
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
    /** District / port buildings placed at layout slot anchors (incl. default Nanman palaces). */
    slotBuildings: number;
    /** Building instances (prefab part placements) placed through slot anchors. */
    slotInstances: number;
    slotTriangles: number;
    /** Startpos buildings that could not be placed (missing anchor / prefab / mesh). */
    slotBuildingsSkipped: number;
    /** Empty active layout anchors populated with generic filler prefabs (`empty_slot_*.bmd`). */
    fillerSlots: number;
    /** Model instances placed by the generic filler prefabs. */
    fillerInstances: number;
    /** Triangles placed by the generic filler prefabs. */
    fillerTriangles: number;
    /** Empty active layout anchors that could not be populated (missing prefab / mesh). */
    fillerSlotsSkipped: number;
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
    slotBuildings: number;
    slotInstances: number;
    slotTriangles: number;
    slotBuildingsSkipped: number;
    fillerSlots: number;
    fillerInstances: number;
    fillerTriangles: number;
    fillerSlotsSkipped: number;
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

/** Slot groups whose empty anchors get generic `empty_slot_*.bmd` filler props. */
const FILLER_SLOT_GROUPS = new Set([
  'campaign_earth_default', 'campaign_metal_default', 'campaign_water_default',
  'campaign_wood_default', 'campaign_fire_default',
]);

/** Building-tier export type for a settlement level (matches BMD `building_level` masks). */
function fillerBuildingTier(level: number): 1 | 3 | 5 {
  return level <= 3 ? 1 : level <= 6 ? 3 : 5;
}

/** FNV-1a 32-bit hash for deterministic prefab-variant selection per slot. */
function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

/** Recognises a city building level key (`3k_city_5`, `3k_dlc06_city_2`). */
function cityStyleOf(primary: string | null): { style: 'main' | 'nanman'; level: number } | null {
  const m = primary ? /^3k_(dlc06_)?city_(\d+)$/i.exec(primary) : null;
  return m ? { style: m[1] ? 'nanman' : 'main', level: Number(m[2]) } : null;
}

const SEASON_IN_MODEL = /(^|_)(spring|summer|autumn|harvest|winter)(?=_|\.|$)/i;

/**
 * Selects filler-prefab instances, collapsing seasonal alternates (`*_winter_small_1`,
 * `*_autumn_small_1` … stored at the same transform) to one model.
 */
function selectFillerInstances(prefab: BmdPrefab, exportTypes: string): BmdInstance[] {
  const out: BmdInstance[] = [];
  const seen = new Set<string>();
  for (const inst of selectBmdInstances(prefab, exportTypes)) {
    const modelPath = prefab.models[inst.model] ?? '';
    const base = modelPath.replace(/\\/g, '/').split('/').pop()!.toLowerCase();
    const family = base.replace(SEASON_IN_MODEL, '$1').replace(/__+/g, '_');
    const key = `${family}|${inst.linear.join(',')}|${inst.translation.join(',')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(inst);
  }
  return out;
}

interface InstanceDraft {
  settlementIndex: number;
  modelKey: string;
  linear: number[];       // 9 row-major floats of column-vector viewer matrix (already yawed + scaled)
  translation: [number, number, number];
  /** Placed through a layout slot anchor (district / port building or default palace). */
  slot?: boolean;
  /** Placed by a generic empty-slot filler prefab on an unoccupied layout anchor. */
  filler?: boolean;
}

/**
 * Composes two row-vector affine transforms (game axes): `p' = (p · Rb + tb) · Ra + ta`.
 * Building prefab instances (Rb, tb) are parented to the slot anchor (Ra, ta).
 */
function composeGameAffine(
  bLin: ArrayLike<number>, bTr: ArrayLike<number>,
  aLin: ArrayLike<number>, aTr: ArrayLike<number>,
): { linear: number[]; translation: [number, number, number] } {
  const b0 = bLin[0], b1 = bLin[1], b2 = bLin[2];
  const b3 = bLin[3], b4 = bLin[4], b5 = bLin[5];
  const b6 = bLin[6], b7 = bLin[7], b8 = bLin[8];
  const a0 = aLin[0], a1 = aLin[1], a2 = aLin[2];
  const a3 = aLin[3], a4 = aLin[4], a5 = aLin[5];
  const a6 = aLin[6], a7 = aLin[7], a8 = aLin[8];
  return {
    linear: [
      b0 * a0 + b1 * a3 + b2 * a6, b0 * a1 + b1 * a4 + b2 * a7, b0 * a2 + b1 * a5 + b2 * a8,
      b3 * a0 + b4 * a3 + b5 * a6, b3 * a1 + b4 * a4 + b5 * a7, b3 * a2 + b4 * a5 + b5 * a8,
      b6 * a0 + b7 * a3 + b8 * a6, b6 * a1 + b7 * a4 + b8 * a7, b6 * a2 + b7 * a5 + b8 * a8,
    ],
    translation: [
      bTr[0] * a0 + bTr[1] * a3 + bTr[2] * a6 + aTr[0],
      bTr[0] * a1 + bTr[1] * a4 + bTr[2] * a7 + aTr[1],
      bTr[0] * a2 + bTr[1] * a5 + bTr[2] * a8 + aTr[2],
    ],
  };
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
    settlementLevel: number;
    city: { style: 'main' | 'nanman'; level: number } | null;
    buildings: Array<{ key: string; type: string }>;
  }
  const prefabCache = new Map<string, BmdPrefab | null>();
  const works: PlacementWork[] = [];
  const unresolved: string[] = [];
  let gatePassFallbacks = 0;
  const settlementLevelOf = (primary: string | null): number => {
    const m = primary ? /city_(\d+)$/i.exec(primary) : null;
    return m ? Number(m[1]) : 0;
  };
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
    let prefab: BmdPrefab | null = entry ? loadPrefab(prefabsByPath, entry.bmd, prefabCache) : null;
    if (!prefab && layout === 'settlement_gate_layout_a') {
      // The display row points at `land_layout_empty.bmd`, which is not shipped in any pack.
      // Gate passes still have a walled gatehouse prefab shipped (all-wildcard 6 instances).
      const gatePrefab = loadPrefab(prefabsByPath, 'prefabs/campaign/gate_battle_wall_01.bmd', prefabCache);
      if (gatePrefab) {
        prefab = gatePrefab;
        entry = {
          bmd: 'prefabs/campaign/gate_battle_wall_01.bmd',
          exportTypes: entry?.exportTypes || 'settlement_level_1',
        };
        gatePassFallbacks++;
      }
    }
    if (!entry || !prefab) {
      unresolved.push(`${pl.regionKey} (${entry ? `${entry.bmd} not found/parsed` : (lvl ?? 'no primary')})`);
      continue;
    }
    works.push({
      settlementIndex: pl.settlementIndex,
      settlementKey: sk,
      rotation: opts.displayDb.rotations.get(sk) ?? 0,
      exportTypes: entry.exportTypes,
      prefab,
      prefabPath: entry.bmd,
      settlementLevel: settlementLevelOf(lvl),
      city: cityStyleOf(lvl),
      buildings: pl.buildings ?? [],
    });
  }
  if (gatePassFallbacks > 0) log(`  settlements3d: using gate_battle_wall_01.bmd fallback for ${gatePassFallbacks} gate pass(es)`);
  if (unresolved.length) log(`  settlements3d: skipped ${unresolved.length} settlement(s) without prefab/mesh: ${unresolved.slice(0, 6).join(', ')}${unresolved.length > 6 ? ', …' : ''}`);

  // ---------------------------------------------------------------- collect instances + lazily parse models
  const modelCache = new Map<string, RmvModel | null>();
  const modelTextureNames = new Map<string, string>(); // model key → default texture fallback
  const instances: InstanceDraft[] = [];
  const modelUsage = new Map<string, { name: string; rv2Path: string }>();
  let skippedInstances = 0;
  let skippedNonSettlement = 0;

  /** Transforms the selected instances of `prefab` (optionally parented to a slot anchor) into settlement-local viewer space. */
  const addPrefabInstances = (
    w: PlacementWork,
    prefab: BmdPrefab,
    exportTypes: string,
    anchor: { linear: ArrayLike<number>; translation: ArrayLike<number> } | null,
    slot: boolean,
    filler = false,
  ): number => {
    const yaw = -w.rotation;
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    // viewer-space yaw rotation matrix (row-major): R_y(yaw)
    const r00 = cy, r01 = 0, r02 = sy;
    const r10 = 0, r11 = 1, r12 = 0;
    const r20 = -sy, r21 = 0, r22 = cy;
    const selected = filler ? selectFillerInstances(prefab, exportTypes) : selectBmdInstances(prefab, exportTypes);
    let added = 0;
    for (const inst of selected) {
      const modelPath = prefab.models[inst.model];
      if (!modelPath) { if (!filler) skippedInstances++; continue; }
      const geo = resolveGeometry(modelFiles, modelPath);
      if (!geo) { if (!filler) { skippedInstances++; skippedNonSettlement++; } continue; }
      if (!modelCache.has(geo.key)) {
        let parsed: RmvModel | null = null;
        try { parsed = parseRmv2Model(readFileSync(geo.file), geo.key, lod); } catch { parsed = null; }
        modelCache.set(geo.key, parsed);
      }
      const model = modelCache.get(geo.key);
      if (!model || !model.parts.length) { if (!filler) skippedInstances++; continue; }
      if (!modelUsage.has(geo.key)) {
        modelUsage.set(geo.key, { name: geo.key, rv2Path: geo.file });
        const fallback = model.parts.find((p) => p.baseTexture)?.baseTexture ?? '';
        modelTextureNames.set(geo.key, fallback);
      }
      const placed = anchor
        ? composeGameAffine(inst.linear, inst.translation, anchor.linear, anchor.translation)
        : { linear: inst.linear, translation: inst.translation };
      // Game affines are row-vector (p' = p·M + t), so a column-vector matrix is Mᵀ.
      // Game → viewer local axes: S · Mᵀ · S with S = diag(1, 1, -1); t → S t.
      const m = placed.linear, t = placed.translation;
      const mv00 = m[0], mv01 = m[3], mv02 = -m[6];
      const mv10 = m[1], mv11 = m[4], mv12 = -m[7];
      const mv20 = -m[2], mv21 = -m[5], mv22 = m[8];
      const tv0 = t[0], tv1 = t[1], tv2 = -t[2];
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
        ...(slot ? { slot: true } : {}),
        ...(filler ? { filler: true } : {}),
      });
      added++;
    }
    return added;
  };

  let slotBuildings = 0;
  let slotBuildingsSkipped = 0;
  let nanmanPalaces = 0;
  let fillerSlots = 0;
  let fillerSlotsSkipped = 0;
  const slotSkippedReasons: string[] = [];
  const fillerSkippedReasons: string[] = [];
  const palaceOffsetFallback = { linear: [1, 0, 0, 0, 1, 0, 0, 0, 1], translation: [-2.9, 0, 0] };

  for (const w of works) {
    // 1. Layout instances (walls, gates, towers, platforms, decals …).
    addPrefabInstances(w, w.prefab, w.exportTypes, null, false);

    // 2. Nanman layouts only hold fences/terrain pieces; the huts & halls live in the default
    //    Nanman palace prefab, which the engine places on the earth-palace slot anchor.
    if (/dlc06_(land|port)_layout/.test(w.prefabPath.toLowerCase())) {
      const m = /settlement_level_(\d+)/.exec(w.exportTypes);
      const np = m ? loadPrefab(prefabsByPath, 'prefabs/campaign/slot_default_nanman_palace.bmd', prefabCache) : null;
      if (m && np) {
        const lvlNum = Number(m[1]);
        const anchor = selectSlotAnchor(w.prefab, 'campaign_earth_palace', 0, lvlNum);
        const added = addPrefabInstances(
          w, np, `settlement_level_${lvlNum}`,
          anchor ? { linear: anchor.linear, translation: anchor.translation } : palaceOffsetFallback,
          true,
        );
        if (added) { slotBuildings++; nanmanPalaces++; }
      }
    }

    // 3. Startpos district & port buildings placed on their slot-group anchors.
    const groupOrdinals = new Map<string, number>();
    const occupiedSlots = new Map<string, Set<number>>();
    const markOccupied = (group: string, index: number): void => {
      let set = occupiedSlots.get(group);
      if (!set) { set = new Set(); occupiedSlots.set(group, set); }
      set.add(index);
    };
    for (const b of w.buildings) {
      if (b.type === 'primary') continue;
      const sg = opts.displayDb.slotGroups.get(b.key);
      if (!sg) { slotBuildingsSkipped++; if (slotSkippedReasons.length < 8) slotSkippedReasons.push(`${b.key} (no slot group)`); continue; }
      let index: number;
      if (sg.group.endsWith('_palace') || sg.group === 'campaign_water_port') {
        index = 0;
      } else {
        index = (groupOrdinals.get(sg.group) ?? 0) + 1;
        groupOrdinals.set(sg.group, index);
      }
      markOccupied(sg.group, index);
      const anchor = selectSlotAnchor(w.prefab, sg.group, index, w.settlementLevel);
      if (!anchor) {
        slotBuildingsSkipped++;
        if (slotSkippedReasons.length < 8) slotSkippedReasons.push(`${b.key} (anchor ${sg.group}#${index} missing)`);
        continue;
      }
      const modelId = opts.displayDb.buildingIds.get(b.key);
      const dentry = modelId ? opts.displayDb.displayBuildings.get(modelId) : undefined;
      let bPrefab: BmdPrefab | null = dentry ? loadPrefab(prefabsByPath, dentry.bmd, prefabCache) : null;
      if (!bPrefab && sg.prefabName) bPrefab = loadPrefab(prefabsByPath, `prefabs/campaign/${sg.prefabName}.bmd`, prefabCache);
      if (!bPrefab) {
        slotBuildingsSkipped++;
        if (slotSkippedReasons.length < 8) slotSkippedReasons.push(`${b.key} (prefab ${dentry?.bmd ?? sg.prefabName} missing)`);
        continue;
      }
      const exportTypes = dentry ? dentry.exportTypes : sg.levelExportType;
      const added = addPrefabInstances(w, bPrefab, exportTypes, anchor, true);
      if (added > 0) {
        slotBuildings++;
      } else {
        slotBuildingsSkipped++;
        if (slotSkippedReasons.length < 8) slotSkippedReasons.push(`${b.key} (no usable mesh)`);
      }
    }

    // 4. Generic filler props on empty active layout anchors. The game's
    //    `campaign_groups` …generic_slots_empty_city_<level> groups pair `is_empty = true`
    //    slot-group criteria (earth/metal/water/wood/fire default) with the ten
    //    `empty_slot_<v>.bmd` prefabs. Their display rows only carry `settlement_level_N`;
    //    the tier masks also need `building_level_1|3|5` derived from the city level.
    if (w.city) {
      const variants = opts.displayDb.fillerSlots.get(`${w.city.style}:${w.city.level}`);
      if (variants?.length) {
        const anchorLevel = w.city.level === 0 ? 1 : w.city.level;
        const levelBit = settlementLevelBit(anchorLevel);
        const seenSlots = new Set<string>();
        for (const meta of w.prefab.slotAnchors) {
          if (!(meta.levelMask & levelBit)) continue;
          if (!FILLER_SLOT_GROUPS.has(meta.group)) continue;
          const slotKey = `${meta.group}|${meta.index}`;
          if (seenSlots.has(slotKey)) continue;
          seenSlots.add(slotKey);
          if (occupiedSlots.get(meta.group)?.has(meta.index)) continue;
          const anchor = selectSlotAnchor(w.prefab, meta.group, meta.index, w.city.level);
          if (!anchor) continue;
          const start = hashString(`${w.settlementKey}|${meta.group}|${meta.index}`) % variants.length;
          let added = 0;
          for (let attempt = 0; attempt < variants.length && added === 0; attempt++) {
            const variant = variants[(start + attempt) % variants.length];
            const fillerPrefab = loadPrefab(prefabsByPath, variant.bmd, prefabCache);
            if (!fillerPrefab) continue;
            const exportTypes = /building_level_/.test(variant.exportTypes)
              ? variant.exportTypes
              : `${variant.exportTypes};building_level_${fillerBuildingTier(w.city.level)}`;
            added = addPrefabInstances(w, fillerPrefab, exportTypes, anchor, false, true);
          }
          if (added > 0) fillerSlots++;
          else {
            fillerSlotsSkipped++;
            if (fillerSkippedReasons.length < 8) fillerSkippedReasons.push(`${w.settlementKey ?? w.settlementIndex}:${meta.group}#${meta.index}`);
          }
        }
      }
    }
  }
  if (fillerSlotsSkipped > 0) {
    log(`  settlements3d: skipped ${fillerSlotsSkipped} filler slot(s): ${fillerSkippedReasons.join(', ')}${fillerSlotsSkipped > fillerSkippedReasons.length ? ', …' : ''}`);
  }
  if (slotBuildingsSkipped > 0) {
    log(`  settlements3d: skipped ${slotBuildingsSkipped} slot building(s): ${slotSkippedReasons.join(', ')}${slotBuildingsSkipped > slotSkippedReasons.length ? ', …' : ''}`);
  }
  if (nanmanPalaces > 0) log(`  settlements3d: placed ${nanmanPalaces} default Nanman palace(s)`);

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

  const modelTriangles = models.map((m) => m.triangleCount);
  let triangles = 0, slotInstances = 0, slotTriangles = 0, fillerInstances = 0, fillerTriangles = 0;
  for (const inst of placed) {
    const t = modelTriangles[inst.model] ?? 0;
    triangles += t;
    if (inst.slot) { slotInstances++; slotTriangles += t; }
    if (inst.filler) { fillerInstances++; fillerTriangles += t; }
  }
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
      slotBuildings,
      slotInstances,
      slotTriangles,
      slotBuildingsSkipped,
      fillerSlots,
      fillerInstances,
      fillerTriangles,
      fillerSlotsSkipped,
    },
    render: { scale, lod, textureSize },
  };
  log(`  settlements3d: ${renderedSettlements} settlements (${works.length} prefabs), ${placed.length} instances, ${models.length} models / ${parts.length} parts, ${triangles.toLocaleString()} triangles, ${textureRefs.length} textures, ${slotBuildings} slot buildings (${slotInstances} instances, ${slotTriangles.toLocaleString()} triangles), ${fillerSlots} filler slots (${fillerInstances} instances, ${fillerTriangles.toLocaleString()} triangles), skipped ${skippedInstances} (${skippedNonSettlement} non-settlement/outside props)`);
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
      slotBuildings,
      slotInstances,
      slotTriangles,
      slotBuildingsSkipped,
      fillerSlots,
      fillerInstances,
      fillerTriangles,
      fillerSlotsSkipped,
    },
  };
}
