/**
 * Reader for campaign prefab `.bmd` files (FASTBIN0, serialise version 35).
 *
 * A prefab contains:
 *  - a condition-schema header (category tables of enum strings, e.g. building_state,
 *    settlement_level, time_of_day) and a season list,
 *  - a model path table (`.rigid_model_v2` / `.wsmodel` paths),
 *  - a list of instances: `(modelIndex, conditionMask, 3×3 matrix + translation, property)`,
 *  - a trailer (building-slot anchors, terrain materials, living-campaign hooks).
 *
 * Only what the 3D settlement builder needs is decoded: model paths and instance
 * transforms with their condition masks. Layout follows the FASTBIN0 files shipped by
 * THREE KINGDOMS (checked against 672 prefabs; the variable-length instance record is
 * `107 + propertyNameLen + 24` bytes with the length-prefixed property name at offset 105).
 */

export interface BmdInstance {
  model: number;
  /** Condition bitmask: bits 0-6 building_state, 7-11 building_level, 14-15 time_of_day,
   *  16-26 settlement_level, 27-29 siege damage priority (bits 12-13 campaign_map_object_type). */
  mask: number;
  /** Row-major 3×3 linear transform from the prefab record. */
  linear: [number, number, number, number, number, number, number, number, number];
  /** Local translation in prefab/world units (game axes: x east, y up, z south). */
  translation: [number, number, number];
  /** Property name attached to the instance (`BHM_PARENT`, `BHM_TERRAIN`, …). */
  property: string;
}

/**
 * Building-slot anchor from the prefab trailer (record kind 4, e.g. `campaign_metal_default`).
 * Slot anchors live in layout space; a settlement's secondary buildings are built on the anchor
 * matching their slot group, slot index and settlement level.
 */
export interface BmdSlotAnchor {
  /** Slot group key (anchor name), e.g. `campaign_metal_default`. */
  group: string;
  /** Slot ordinal within the group (0 = palace / water port, 1..N = district slots). */
  index: number;
  /** Settlement-level bitmask over `BMD_SETTLEMENT_LEVEL_VALUES` (bit i = value i). */
  levelMask: number;
  /** Siege damage priority bitmask (1 = high, 2 = low, 4 = medium). */
  priorityMask: number;
  /** Row-major 3×3 linear transform from the 4×4 anchor matrix. */
  linear: [number, number, number, number, number, number, number, number, number];
  /** Anchor translation in prefab/world units (last row of the anchor matrix). */
  translation: [number, number, number];
}

export interface BmdPrefab {
  models: string[];
  instances: BmdInstance[];
  /** Building-slot anchors decoded from the trailer (empty for prefabs without anchors). */
  slotAnchors: BmdSlotAnchor[];
  /** Byte offset of the model table (diagnostics). */
  modelTableOffset: number;
  trailerSize: number;
}

export const BMD_STATE_VALUES = [
  'building_construction', 'building_damaged', 'building_destroyed', 'building_normal',
  'building_siege_damaged', 'building_siege_destroyed', 'building_siege_intact',
] as const;
export const BMD_LEVEL_VALUES = [
  'building_level_1', 'building_level_2', 'building_level_3', 'building_level_4', 'building_level_5',
] as const;
export const BMD_TIME_VALUES = ['day', 'night'] as const;
export const BMD_SETTLEMENT_LEVEL_VALUES = [
  'settlement_level_0', 'settlement_level_1', 'settlement_level_10', 'settlement_level_2',
  'settlement_level_3', 'settlement_level_4', 'settlement_level_5', 'settlement_level_6',
  'settlement_level_7', 'settlement_level_8', 'settlement_level_9',
] as const;

interface RawHeader {
  /** Byte position directly after the season string list. */
  afterSeasons: number;
}

function readHeader(buf: Buffer): RawHeader {
  if (buf.length < 0x30 || buf.toString('latin1', 0, 8) !== 'FASTBIN0') throw new Error('not a FASTBIN0 file');
  const version = buf.readUInt16LE(8);
  if (version !== 35) throw new Error(`unsupported FASTBIN0 prefab version ${version}`);
  let p = 16; // version u16, unknown u16, f32
  const ncat = buf.readUInt32LE(p); p += 4;
  if (ncat > 64) throw new Error('implausible condition category count');
  for (let c = 0; c < ncat; c++) {
    if (p + 4 > buf.length) throw new Error('truncated category table');
    const nameLen = buf.readUInt16LE(p + 2); p += 4;
    if (nameLen > 80 || p + nameLen + 4 > buf.length) throw new Error('truncated category name');
    p += nameLen;
    const nval = buf.readUInt32LE(p); p += 4;
    if (nval > 256) throw new Error('implausible category value count');
    for (let i = 0; i < nval; i++) {
      if (p + 2 > buf.length) throw new Error('truncated category value');
      const l = buf.readUInt16LE(p); p += 2;
      if (l > 120 || p + l > buf.length) throw new Error('truncated category string');
      p += l;
    }
  }
  // season code list
  if (p + 6 > buf.length) throw new Error('truncated seasons');
  p += 2; // tag
  const nseasons = buf.readUInt32LE(p); p += 4;
  if (nseasons > 16) throw new Error('implausible season count');
  for (let i = 0; i < nseasons; i++) {
    if (p + 2 > buf.length) throw new Error('truncated season');
    const l = buf.readUInt16LE(p); p += 2;
    if (l > 16 || p + l > buf.length) throw new Error('truncated season string');
    p += l;
  }
  return { afterSeasons: p };
}

function isPrintablePath(s: string): boolean {
  if (s.length < 4) return false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c > 0x7e) return false;
  }
  return s.includes('.');
}

function tryParseTables(buf: Buffer, start: number): BmdPrefab | null {
  try {
    let p = start;
    if (p + 4 > buf.length) return null;
    const modelCount = buf.readUInt32LE(p); p += 4;
    if (modelCount < 1 || modelCount > 4096) return null;
    const models: string[] = [];
    for (let i = 0; i < modelCount; i++) {
      if (p + 2 > buf.length) return null;
      const l = buf.readUInt16LE(p); p += 2;
      if (l < 4 || l > 260 || p + l > buf.length) return null;
      const s = buf.toString('latin1', p, p + l);
      if (!isPrintablePath(s)) return null;
      models.push(s);
      p += l;
    }
    if (p + 4 > buf.length) return null;
    const instCount = buf.readUInt32LE(p); p += 4;
    if (instCount > 250000) return null;
    const instances: BmdInstance[] = [];
    for (let i = 0; i < instCount; i++) {
      if (p + 131 > buf.length) return null;
      const model = buf.readUInt16LE(p + 2);
      if (model >= modelCount) return null;
      const mask = buf.readUInt32LE(p + 8);
      const linear: BmdInstance['linear'] = [
        buf.readFloatLE(p + 24), buf.readFloatLE(p + 28), buf.readFloatLE(p + 32),
        buf.readFloatLE(p + 36), buf.readFloatLE(p + 40), buf.readFloatLE(p + 44),
        buf.readFloatLE(p + 48), buf.readFloatLE(p + 52), buf.readFloatLE(p + 56),
      ];
      const translation: BmdInstance['translation'] = [
        buf.readFloatLE(p + 60), buf.readFloatLE(p + 64), buf.readFloatLE(p + 68),
      ];
      for (const v of linear) if (!Number.isFinite(v) || Math.abs(v) > 1e5) return null;
      for (const v of translation) if (!Number.isFinite(v) || Math.abs(v) > 1e5) return null;
      const propLen = buf.readUInt16LE(p + 105);
      if (propLen > 64 || p + 131 + propLen > buf.length) return null;
      const prop = buf.toString('latin1', p + 107, p + 107 + propLen);
      if (prop && !/^[A-Za-z0-9_]+$/.test(prop)) return null;
      instances.push({ model, mask, linear, translation, property: prop });
      p += 131 + propLen;
    }
    const trailerSize = buf.length - p;
    if (trailerSize < 100) return null;
    return { models, instances, slotAnchors: parseSlotAnchors(buf.subarray(p)), modelTableOffset: start, trailerSize };
  } catch {
    return null;
  }
}

/**
 * Scans the prefab trailer for building-slot anchor records (record kind 4).
 *
 * Each anchor record is:
 *   u16 kind (= 4) · u32 slot index · u16 name length · name (slot group key)
 *   · 4×4 affine matrix (16 × f32, last row = translation)
 *   · u16 property length · property (`BHM_TERRAIN`)
 *   · u32 condition count (= 1) · u32 mask · u32 0 · u32 universe (= 0x3fff)
 *   · 15 bytes 0xff
 *
 * The mask is the high 16 bits of the standard BMD condition mask: bits 0-10 select
 * `settlement_level` values (bit i = `BMD_SETTLEMENT_LEVEL_VALUES[i]`) and bits 11-13
 * select the siege damage priority (1 = high, 2 = low, 4 = medium). Layout prefabs carry
 * one anchor per (group, slot, level range); e.g. `campaign_metal_default` index 2 has one
 * entry for settlement levels 1-3 and one for levels 4-10.
 */
function parseSlotAnchors(trailer: Buffer): BmdSlotAnchor[] {
  const out: BmdSlotAnchor[] = [];
  let o = 0;
  while (o + 40 <= trailer.length) {
    if (trailer.readUInt16LE(o) !== 4) { o++; continue; }
    const index = trailer.readUInt32LE(o + 2);
    const nameLen = trailer.readUInt16LE(o + 6);
    if (index > 64 || nameLen < 4 || nameLen > 64) { o++; continue; }
    const nameStart = o + 8;
    const matrixStart = nameStart + nameLen;
    const recMin = matrixStart + 64 + 2 + 4 + 31;
    if (recMin > trailer.length) break;
    let name = '';
    let printable = true;
    for (let i = 0; i < nameLen; i++) {
      const c = trailer[nameStart + i];
      if (c < 0x20 || c > 0x7e) { printable = false; break; }
      name += String.fromCharCode(c);
    }
    if (!printable || !name.startsWith('campaign_')) { o++; continue; }
    const linear: BmdSlotAnchor['linear'] = [
      trailer.readFloatLE(matrixStart), trailer.readFloatLE(matrixStart + 4), trailer.readFloatLE(matrixStart + 8),
      trailer.readFloatLE(matrixStart + 16), trailer.readFloatLE(matrixStart + 20), trailer.readFloatLE(matrixStart + 24),
      trailer.readFloatLE(matrixStart + 32), trailer.readFloatLE(matrixStart + 36), trailer.readFloatLE(matrixStart + 40),
    ];
    const translation: BmdSlotAnchor['translation'] = [
      trailer.readFloatLE(matrixStart + 48), trailer.readFloatLE(matrixStart + 52), trailer.readFloatLE(matrixStart + 56),
    ];
    let ok = index >= 0;
    for (const v of linear) if (!Number.isFinite(v) || Math.abs(v) > 1e4) ok = false;
    for (const v of translation) if (!Number.isFinite(v) || Math.abs(v) > 1e4) ok = false;
    const propLen = trailer.readUInt16LE(matrixStart + 64);
    const propStart = matrixStart + 66;
    if (ok && propLen >= 4 && propLen <= 32 && propStart + propLen + 31 <= trailer.length) {
      let prop = '';
      for (let i = 0; i < propLen; i++) {
        const c = trailer[propStart + i];
        if (c < 0x20 || c > 0x7e) { prop = ''; break; }
        prop += String.fromCharCode(c);
      }
      const t = propStart + propLen;
      if (prop.startsWith('BHM_') && trailer.readUInt32LE(t) === 1 && trailer.readUInt32LE(t + 12) === 0x3fff) {
        const mask = trailer.readUInt32LE(t + 4);
        if ((mask & ~0x3fff) === 0) {
          out.push({
            group: name, index,
            levelMask: mask & 0x7ff,
            priorityMask: (mask >> 11) & 7,
            linear, translation,
          });
          o = t + 31;
          continue;
        }
      }
    }
    o++;
  }
  return out;
}

/** Bit of a settlement level number in the BMD `settlement_level` condition mask. */
export function settlementLevelBit(level: number): number {
  const idx = (BMD_SETTLEMENT_LEVEL_VALUES as readonly string[]).indexOf(`settlement_level_${level}`);
  return idx >= 0 ? 1 << idx : 0;
}

/**
 * Picks the anchor for a slot (group + ordinal) active at the given settlement level.
 * Levels without a dedicated anchor (e.g. 0) fall back to the lowest level range (1).
 */
export function selectSlotAnchor(prefab: BmdPrefab, group: string, index: number, level: number): BmdSlotAnchor | null {
  const candidates = prefab.slotAnchors.filter((a) => a.group === group && a.index === index);
  if (!candidates.length) return null;
  const bit = settlementLevelBit(level);
  if (bit) {
    const exact = candidates.find((a) => (a.levelMask & bit) !== 0);
    if (exact) return exact;
  }
  // Levels without a dedicated anchor (e.g. 0) fall back to the lowest range (level 1), then any.
  const lowBit = settlementLevelBit(1);
  return candidates.find((a) => (a.levelMask & lowBit) !== 0) ?? candidates[0];
}

const HEADER_FIXED_BLOCK = 83; // bytes between the season list and the model table in settlement prefabs

/** Parses a campaign `.bmd` prefab (FASTBIN0 v35). Returns null for non-prefab BMD files. */
export function parseBmdPrefab(buf: Buffer): BmdPrefab | null {
  let after: number;
  try {
    after = readHeader(buf).afterSeasons;
  } catch {
    return null;
  }
  // Standard settlement/resource prefabs have the same 83-byte block after the seasons.
  const direct = tryParseTables(buf, after + HEADER_FIXED_BLOCK);
  if (direct) return direct;
  for (let delta = 0; delta <= 256; delta++) {
    if (delta === HEADER_FIXED_BLOCK) continue;
    const r = tryParseTables(buf, after + delta);
    if (r) return r;
  }
  return null;
}

export interface BmdSelectOptions {
  state?: (typeof BMD_STATE_VALUES)[number];
  time?: (typeof BMD_TIME_VALUES)[number];
}

/**
 * Selects the instances visible for a display model's `bmd_export_types`
 * (e.g. `settlement_level_5;building_level_3`) in the given building state / time of day.
 * A zero condition group is a wildcard; siege damage priority and object type are
 * informational and do not hide instances in the intact city view.
 */
export function selectBmdInstances(prefab: BmdPrefab, exportTypes: string, opts: BmdSelectOptions = {}): BmdInstance[] {
  const stateIdx = BMD_STATE_VALUES.indexOf(opts.state ?? 'building_normal');
  const timeIdx = BMD_TIME_VALUES.indexOf(opts.time ?? 'day');
  let levelMask = 0, slvlMask = 0;
  for (const raw of exportTypes.split(/[;,]/)) {
    const t = raw.trim();
    const li = BMD_LEVEL_VALUES.indexOf(t as (typeof BMD_LEVEL_VALUES)[number]);
    if (li >= 0) levelMask |= 1 << li;
    const si = BMD_SETTLEMENT_LEVEL_VALUES.indexOf(t as (typeof BMD_SETTLEMENT_LEVEL_VALUES)[number]);
    if (si >= 0) slvlMask |= 1 << si;
  }
  const stateMask = 1 << stateIdx;
  const timeMask = 1 << timeIdx;
  const out: BmdInstance[] = [];
  for (const inst of prefab.instances) {
    const m = inst.mask >>> 0;
    const state = m & 0x7f;
    if (state && !(state & stateMask)) continue;
    const level = (m >> 7) & 0x1f;
    if (level && !(level & levelMask)) continue;
    const time = (m >> 14) & 0x3;
    if (time && !(time & timeMask)) continue;
    const slvl = (m >> 16) & 0x7ff;
    if (slvl && !(slvl & slvlMask)) continue;
    out.push(inst);
  }
  return out;
}
