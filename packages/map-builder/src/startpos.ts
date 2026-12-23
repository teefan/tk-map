import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/**
 * Minimal ESF (CAAB / CBAB) reader + campaign startpos extraction.
 *
 * Total War ESF files are a tree of typed nodes stored before a string table. Large startpos
 * files wrap the full tree in a COMPRESSED_DATA node (non-streamed LZMA1); the wrapper is
 * inflated with `xz --format=lzma -dc` and the inner ESF parsed again. Node flags/format follow
 * RPFM's rpfm_lib ESF reader (CAAB = u16 string sizes, CBAB = u32).
 *
 * Only what the bundle builder needs is extracted: region ownerships, region/settlement keys,
 * built building slots per region, and persistent characters with their map coordinates.
 */

export interface StartposSlot {
  index: number;
  type: string;          // "primary" | "secondary" | "port"
  slotKey: string;       // e.g. "3k_resource_wood_farms_grain" (building set)
  buildingLevelKey: string | null; // e.g. "3k_resource_wood_farms_grain_3"
  ownerKey: string | null;
}

export interface StartposRegion {
  key: string;
  settlementKey: string | null;
  settlementLocKey: string | null;
  slots: StartposSlot[];
}

export interface StartposCharacter {
  id: number;
  factionKey: string | null;
  template: string | null;
  role: string | null;       // "general"
  classKey: string | null;   // "3k_general_earth"
  isMale: boolean;
  artSet: string | null;
  historical: boolean;
  nameLocKeys: string[];
  x: number | null;          // world X from LOCOMOTABLE
  z: number | null;          // world Z from LOCOMOTABLE
}

export interface StartposData {
  campaignKey: string | null;
  mapId: string | null;
  season: string | null;
  ownerships: Record<string, string>;
  regions: StartposRegion[];
  characters: StartposCharacter[];
}

// ------------------------------------------------------------------ ESF reader

interface EsfNode {
  t: string;
  v?: unknown;
  name?: string;
  version?: number;
  nested?: boolean;
  groups?: EsfNode[][];
}

class Reader {
  buf: Buffer;
  pos = 0;
  constructor(buf: Buffer) { this.buf = buf; }
  u8(): number { return this.buf[this.pos++]; }
  i8(): number { return this.buf.readInt8(this.pos++); }
  u16(): number { const v = this.buf.readUInt16LE(this.pos); this.pos += 2; return v; }
  i16(): number { const v = this.buf.readInt16LE(this.pos); this.pos += 2; return v; }
  u32(): number { const v = this.buf.readUInt32LE(this.pos); this.pos += 4; return v; }
  i32(): number { const v = this.buf.readInt32LE(this.pos); this.pos += 4; return v; }
  u64(): number { const v = this.buf.readBigUInt64LE(this.pos); this.pos += 8; return Number(v); }
  i64(): number { const v = this.buf.readBigInt64LE(this.pos); this.pos += 8; return Number(v); }
  f32(): number { const v = this.buf.readFloatLE(this.pos); this.pos += 4; return v; }
  f64(): number { const v = this.buf.readDoubleLE(this.pos); this.pos += 8; return v; }
  u24be(): number { const v = (this.buf[this.pos] << 16) | (this.buf[this.pos + 1] << 8) | this.buf[this.pos + 2]; this.pos += 3; return v; }
  i24be(): number { let v = this.u24be(); if (v & 0x800000) v -= 0x1000000; return v; }
  bytes(n: number): Buffer { const v = this.buf.subarray(this.pos, this.pos + n); this.pos += n; return v; }
  cauleb(): number {
    let v = 0;
    let byte = this.u8();
    while (byte & 0x80) { v = ((v << 7) | (byte & 0x7f)) >>> 0; byte = this.u8(); }
    return (((v << 7) | (byte & 0x7f)) >>> 0);
  }
}

const ARRAY_KINDS: Record<number, string> = {
  0x41: 'bool', 0x42: 'i8', 0x43: 'i16', 0x44: 'i32', 0x45: 'i64', 0x46: 'u8', 0x47: 'u16', 0x48: 'u32',
  0x49: 'u64', 0x4a: 'f32', 0x4b: 'f64', 0x4c: 'coord2', 0x4d: 'coord3', 0x4e: 'utf16', 0x4f: 'ascii', 0x50: 'angle',
  0x56: 'u32b', 0x57: 'u32w', 0x58: 'u32t', 0x5a: 'i32b', 0x5b: 'i32w', 0x5c: 'i32t',
};

function readNode(r: Reader, isRoot: boolean, names: string[], s8: Map<number, string>, s16: Map<number, string>): EsfNode {
  const nb = r.u8();
  if ((nb & 0x80) !== 0) {
    const nested = (nb & 0x40) !== 0;
    const nonOpt = (nb & 0x20) !== 0 || isRoot;
    let nameIdx: number, version: number;
    if (nonOpt) { nameIdx = r.u16(); version = r.u8(); }
    else { version = (nb & 0x1e) >> 1; nameIdx = (((nb & 1) << 8) + r.u8()); }
    const name = names[nameIdx];
    if (name === undefined) throw new Error(`ESF: bad record name index ${nameIdx} at ${r.pos}`);
    const blockSize = r.cauleb();
    const groupCount = nested ? r.cauleb() : 1;
    const finalBlock = r.pos + blockSize;
    const groups: EsfNode[][] = [];
    for (let g = 0; g < groupCount; g++) {
      let finalEntry: number;
      if (nested) { const es = r.cauleb(); finalEntry = r.pos + es; } else finalEntry = finalBlock;
      const nodes: EsfNode[] = [];
      while (r.pos < finalEntry) nodes.push(readNode(r, false, names, s8, s16));
      if (r.pos !== finalEntry) throw new Error(`ESF: group size mismatch in ${name} (${r.pos} != ${finalEntry})`);
      groups.push(nodes);
    }
    if (r.pos !== finalBlock) throw new Error(`ESF: block size mismatch in ${name} (${r.pos} != ${finalBlock})`);
    return { t: 'record', name, version, nested, groups };
  }
  switch (nb) {
    case 0x01: return { t: 'bool', v: r.u8() !== 0 };
    case 0x02: return { t: 'i8', v: r.i8() };
    case 0x03: return { t: 'i16', v: r.i16() };
    case 0x04: return { t: 'i32', v: r.i32() };
    case 0x05: return { t: 'i64', v: r.i64() };
    case 0x06: return { t: 'u8', v: r.u8() };
    case 0x07: return { t: 'u16', v: r.u16() };
    case 0x08: return { t: 'u32', v: r.u32() };
    case 0x09: return { t: 'u64', v: r.u64() };
    case 0x0a: return { t: 'f32', v: r.f32() };
    case 0x0b: return { t: 'f64', v: r.f64() };
    case 0x0c: return { t: 'coord2', v: [r.f32(), r.f32()] };
    case 0x0d: return { t: 'coord3', v: [r.f32(), r.f32(), r.f32()] };
    case 0x0e: { const i = r.u32(); return { t: 'utf16', v: s16.get(i) ?? '' }; }
    case 0x0f: { const i = r.u32(); return { t: 'ascii', v: s8.get(i) ?? '' }; }
    case 0x10: return { t: 'angle', v: r.i16() };
    case 0x12: return { t: 'bool', v: true };
    case 0x13: return { t: 'bool', v: false };
    case 0x14: return { t: 'u32', v: 0 };
    case 0x15: return { t: 'u32', v: 1 };
    case 0x16: return { t: 'u32', v: r.u8() };
    case 0x17: return { t: 'u32', v: r.u16() };
    case 0x18: return { t: 'u32', v: r.u24be() };
    case 0x19: return { t: 'i32', v: 0 };
    case 0x1a: return { t: 'i32', v: r.i8() };
    case 0x1b: return { t: 'i32', v: r.i16() };
    case 0x1c: return { t: 'i32', v: r.i24be() };
    case 0x1d: return { t: 'f32', v: 0 };
    case 0x21: return { t: 'u32', v: r.u32() };
    case 0x23: return { t: 'u8', v: r.u8() };
    case 0x24: return { t: 'u16', v: r.u16() };
    case 0x25: return { t: 'u32', v: r.u32() };
    case 0x26: {
      const first = r.u8();
      if (first !== 0 && first % 8 === 0) r.bytes(first); else r.bytes(7);
      if (r.pos < r.buf.length && r.buf[r.pos] === 0x9c) r.pos++;
      return { t: 'unknown26', v: [first] };
    }
    default: break;
  }
  const kind = ARRAY_KINDS[nb];
  if (kind) {
    const size = r.cauleb();
    const end = r.pos + size;
    if (kind === 'u8' || kind === 'i8') return { t: kind === 'u8' ? 'u8arr' : 'i8arr', v: r.bytes(size) };
    const vals: unknown[] = [];
    const rd: Record<string, () => unknown> = {
      bool: () => r.u8() !== 0, i16: () => r.i16(), i32: () => r.i32(), i64: () => r.i64(), u16: () => r.u16(), u32: () => r.u32(), u64: () => r.u64(),
      f32: () => r.f32(), f64: () => r.f64(), coord2: () => [r.f32(), r.f32()], coord3: () => [r.f32(), r.f32(), r.f32()], angle: () => r.i16(),
      u32b: () => r.u8(), u32w: () => r.u16(), u32t: () => r.u24be(), i32b: () => r.i8(), i32w: () => r.i16(), i32t: () => r.i24be(),
    };
    if (kind === 'utf16' || kind === 'ascii') {
      const map = kind === 'utf16' ? s16 : s8;
      while (r.pos < end) vals.push(map.get(r.u32()) ?? '');
    } else {
      while (r.pos < end) vals.push(rd[kind]());
    }
    if (r.pos !== end) throw new Error(`ESF: array size mismatch for marker 0x${nb.toString(16)} at ${r.pos} (expected ${end})`);
    return { t: `${kind}arr`, v: vals };
  }
  throw new Error(`ESF: unsupported node marker 0x${nb.toString(16)} at ${r.pos - 1}`);
}

function parseEsf(buf: Buffer): EsfNode {
  const r = new Reader(buf);
  const sig = buf.subarray(0, 4).toString('hex');
  if (sig !== 'caab0000' && sig !== 'cbab0000') throw new Error(`Not an ESF file (signature ${sig})`);
  const isCbab = sig === 'cbab0000';
  r.pos = 4;
  r.u32(); // unknown
  r.u32(); // creation date
  const namesOff = r.u32();
  const nodesOff = r.pos;
  r.pos = namesOff;
  const nameCount = r.u16();
  const names: string[] = [];
  for (let i = 0; i < nameCount; i++) { const n = r.u16(); names.push(r.bytes(n).toString('utf8')); }
  const s16 = new Map<number, string>();
  const c16 = r.u32();
  for (let i = 0; i < c16; i++) {
    const chars = r.u16();
    const s = r.bytes(chars * 2).toString('utf16le');
    s16.set(r.u32(), s);
  }
  const s8 = new Map<number, string>();
  const c8 = r.u32();
  for (let i = 0; i < c8; i++) {
    if (isCbab) { const n = r.u32(); const s = r.bytes(n).toString('utf8'); s8.set(r.u32(), s); }
    else { const n = r.u16(); const s = r.bytes(n).toString('utf8'); s8.set(r.u32(), s); }
  }
  r.pos = nodesOff;
  const root = readNode(r, true, names, s8, s16);
  if (r.pos !== namesOff) throw new Error(`ESF: node tree ended at ${r.pos}, string table starts at ${namesOff}`);
  return root;
}

/** Inflates the startpos COMPRESSED_DATA wrapper (non-streamed LZMA1) with xz. */
function inflateWrapper(wrapper: EsfNode, xzCommand: string): Buffer {
  const cd = directKids(wrapper).find((n) => n.t === 'record' && n.name === 'COMPRESSED_DATA');
  if (!cd) throw new Error('ESF: compressed startpos wrapper has no COMPRESSED_DATA');
  const cdKids = directKids(cd);
  const dataNode = cdKids.find((n) => n.t === 'u8arr');
  const info = cdKids.find((n) => n.t === 'record' && n.name === 'COMPRESSED_DATA_INFO');
  if (!dataNode || dataNode.t !== 'u8arr' || !info) throw new Error('ESF: malformed COMPRESSED_DATA block');
  const ik = directKids(info);
  const sizeNode = ik.find((n) => n.t === 'u32');
  const magicNode = ik.find((n) => n.t === 'u8arr');
  if (!sizeNode || sizeNode.t !== 'u32' || !magicNode || magicNode.t !== 'u8arr') throw new Error('ESF: malformed COMPRESSED_DATA_INFO');
  const length = sizeNode.v as number;
  const magic = magicNode.v as Buffer;
  const payload = dataNode.v as Buffer;
  const attempt = (size: bigint): Buffer => {
    const fixed = Buffer.alloc(magic.length + 8 + payload.length);
    magic.copy(fixed, 0);
    fixed.writeBigUInt64LE(size, magic.length);
    payload.copy(fixed, magic.length + 8);
    try {
      return execFileSync(xzCommand, ['--format=lzma', '-dc'], { input: fixed, maxBuffer: Math.max(64 * 1024 * 1024, length + 1024), stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      const err = e as { stderr?: Buffer; message?: string };
      throw new Error(`xz failed to inflate startpos (${err.stderr?.toString().slice(0, 160) ?? err.message}). Is xz installed?`);
    }
  };
  try { return attempt(BigInt(length)); } catch { return attempt(0xffffffffffffffffn); }
}

// ------------------------------------------------------------------ tree helpers

const directKids = (r: EsfNode): EsfNode[] => r.groups ? r.groups.flat() : [];
const textOf = (n: EsfNode | undefined): string | null => (n && (n.t === 'ascii' || n.t === 'utf16') ? String(n.v ?? '') : null);
const numOf = (n: EsfNode | undefined): number | null => (n && typeof n.v === 'number' ? n.v : null);

function findFirst(n: EsfNode, name: string): EsfNode | null {
  if (n.name === name) return n;
  for (const g of n.groups ?? []) for (const c of g) { const r = findFirst(c, name); if (r) return r; }
  return null;
}
function findAll(n: EsfNode, name: string, out: EsfNode[] = []): EsfNode[] {
  if (n.name === name) out.push(n);
  for (const g of n.groups ?? []) for (const c of g) findAll(c, name, out);
  return out;
}
function findTextValue(n: EsfNode, pred: (s: string) => boolean): string | null {
  if (n.t === 'ascii' && typeof n.v === 'string' && pred(n.v)) return n.v;
  for (const g of n.groups ?? []) for (const c of g) { const r = findTextValue(c, pred); if (r) return r; }
  return null;
}

// ------------------------------------------------------------------ extraction

export function extractStartpos(path: string, options: { xzCommand?: string } = {}): StartposData {
  const xz = options.xzCommand ?? 'xz';
  let buf: Buffer = readFileSync(path);
  let root = parseEsf(buf);
  for (let pass = 0; pass < 3; pass++) {
    const topKids = directKids(root);
    if (topKids.some((n) => n.t === 'record' && n.name === 'COMPRESSED_DATA')) {
      buf = inflateWrapper(root, xz);
      root = parseEsf(buf);
    } else break;
  }

  // Header metadata: SAVE_GAME_HEADER_TIMESTAMP has campaign key, season, map id.
  let campaignKey: string | null = null, mapId: string | null = null, season: string | null = null;
  for (const stamp of findAll(root, 'SAVE_GAME_HEADER_TIMESTAMP')) {
    const texts = directKids(stamp).map(textOf).filter((x): x is string => x !== null && x !== '');
    for (const t of texts) {
      if (!season && t.startsWith('season_')) season = t.slice('season_'.length);
      else if (!mapId && (t.includes('main_map') || t.includes('_map'))) mapId = t;
      else if (!campaignKey && (t.endsWith('_start_pos') || t.includes('campaign'))) campaignKey = t;
    }
  }
  const preopen = findFirst(root, 'CAMPAIGN_PREOPEN_MAP_INFO');
  if (!season) {
    const st = findTextValue(root, (t) => t.startsWith('season_'));
    if (st) season = st.slice('season_'.length);
  }
  if (preopen) {
    const texts = directKids(preopen).map(textOf).filter((x): x is string => x !== null && x !== '');
    const mapTxt = texts.find((t) => t.includes('main_map'));
    if (mapTxt) mapId = mapTxt;
    if (!campaignKey) { const c = texts.find((t) => t.endsWith('start_pos')); if (c) campaignKey = c; }
  }

  // Ownership pairs: REGION_OWNERSHIPS = alternating region key, faction key.
  const ownerships: Record<string, string> = {};
  const ownNode = findFirst(root, 'REGION_OWNERSHIPS');
  if (ownNode) {
    const ownKids = directKids(ownNode);
    for (let i = 0; i + 1 < ownKids.length; i += 2) {
      const region = textOf(ownKids[i]); const faction = textOf(ownKids[i + 1]);
      if (region && faction) ownerships[region] = faction;
    }
  }

  // Regions + slots.
  const world = findFirst(root, 'WORLD');
  const regionsArray = world ? findFirst(world, 'REGION_MANAGER') : null;
  const regionsNode = regionsArray ? findFirst(regionsArray, 'REGIONS_ARRAY') : null;
  const regions: StartposRegion[] = [];
  if (regionsNode) {
    for (const reg of directKids(regionsNode)) {
      if (reg.t !== 'record' || reg.name !== 'REGION') continue;
      const rk = directKids(reg);
      const key = textOf(rk[1]);
      if (!key) continue;
      const settlement = findFirst(reg, 'SETTLEMENT');
      let settlementKey: string | null = null, settlementLocKey: string | null = null;
      if (settlement) {
        const sk = directKids(settlement);
        settlementKey = sk.map(textOf).find((t): t is string => t !== null && t.startsWith('settlement:')) ?? null;
        const loc = sk.find((n) => n.t === 'record' && n.name === 'CAMPAIGN_LOCALISATION');
        if (loc) settlementLocKey = textOf(directKids(loc)[0]);
      }
      const slots: StartposSlot[] = [];
      for (const s of findAll(reg, 'REGION_SLOT')) {
        const sk = directKids(s);
        const asciis = sk.map(textOf).filter((x): x is string => x !== null);
        const bm = sk.find((n) => n.t === 'record' && n.name === 'REGION_BUILDING_MANAGER');
        let buildingLevelKey: string | null = null, ownerKey: string | null = null;
        if (bm) {
          const base = directKids(bm).find((n) => n.t === 'record' && n.name === 'BUILDING_BASE');
          if (base) {
            const bk = directKids(base);
            const lvl = textOf(bk[1]);
            if (lvl) { buildingLevelKey = lvl; ownerKey = textOf(bk[4]); }
          }
        }
        slots.push({
          index: numOf(sk[0]) ?? 0,
          type: asciis[2] ?? 'secondary',
          slotKey: asciis[1] ?? '',
          buildingLevelKey,
          ownerKey,
        });
      }
      regions.push({ key, settlementKey, settlementLocKey, slots });
    }
  }

  // Persistent characters (historical / unique templates with active map position).
  const characters: StartposCharacter[] = [];
  for (const pc of findAll(root, 'PERSISTENT_CHARACTER')) {
    const k = directKids(pc);
    const id = numOf(k[0]) ?? 0;
    const asciis = k.map(textOf).filter((x): x is string => x !== null);
    const template = asciis.find((a) => a.includes('template')) ?? (asciis.length >= 3 ? asciis[2] : null);
    const art = findFirst(pc, 'CHARACTER_ART_SET_INFO');
    let factionKey: string | null = null, role: string | null = null, classKey: string | null = null, artSet: string | null = null;
    let isMale = true;
    if (art) {
      const ak = directKids(art);
      factionKey = textOf(ak[0]);
      role = textOf(ak[3]);
      classKey = textOf(ak[4]);
      isMale = ak[5]?.t === 'bool' ? Boolean(ak[5].v) : true;
      artSet = textOf(ak[6]);
    }
    const nameNode = findFirst(pc, 'CHARACTER_NAME');
    const nameLocKeys: string[] = [];
    if (nameNode) {
      for (const loc of directKids(nameNode)) {
        if (loc.t === 'record' && loc.name === 'CAMPAIGN_LOCALISATION') nameLocKeys.push(textOf(directKids(loc)[0]) ?? '');
      }
    }
    const active = findFirst(pc, 'ACTIVE_CHARACTER');
    const loco = active ? findFirst(active, 'LOCOMOTABLE') : null;
    let x: number | null = null, z: number | null = null;
    if (loco) {
      const c2 = directKids(loco).find((n) => n.t === 'coord2');
      if (c2 && Array.isArray(c2.v)) { x = c2.v[0] as number; z = c2.v[1] as number; }
    }
    characters.push({
      id, factionKey, template, role, classKey, isMale, artSet,
      historical: Boolean(template && template.includes('_historical_')),
      nameLocKeys, x, z,
    });
  }

  return { campaignKey, mapId, season, ownerships, regions, characters };
}
