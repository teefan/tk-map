import { readFileSync } from 'node:fs';

/**
 * Decoder for Creative Assembly / CAIME campaign `map.hex` files
 * (layout documented by the CAIME project: CAIME/Classes/MapHex/MapHexFile.cs).
 * Verified against CAIME's 3K template (minor version 0x13).
 */

export const NONE_U8 = 0xff;
export const NONE_U16 = 0xffff;

export const FLAG_SEA = 1 << 0;
export const FLAG_BEACH = 1 << 1;
export const FLAG_CLIFF = 1 << 2;
export const FLAG_IMPASSABLE = 1 << 3;
export const FLAG_BRIDGE = 1 << 4;
export const FLAG_SPRAWL = 1 << 5;

export interface HexArrays {
  region: Uint16Array;
  aoi: Uint16Array;
  ground: Uint8Array;
  climate: Uint8Array;
  attrition: Uint8Array;
  flags: Uint8Array;
  road: Uint8Array;
  river: Uint8Array;
  trade: Uint8Array;
  border: Uint8Array;
  slot: Int8Array;
  restriction: Uint8Array;
  relief: Uint8Array;
}

export interface ParsedMapHex {
  major: number;
  minor: number;
  timestamp: number;
  gameName: string;
  campaignMapName: string;
  landRegions: string[];
  seaRegions: string[];
  landGroundTypes: string[];
  seaGroundTypes: string[];
  climates: string[];
  attritions: string[];
  areasOfInterest: string[];
  landColourCount: number;
  seaColourCount: number;
  width: number;
  height: number;
  count: number;
  arrays: HexArrays;
}

/** Suffix runs from 0..255 used by the renderer as a height hint per ground type. */
function reliefFor(flags: number, groundKey: string | undefined): number {
  if (flags & FLAG_CLIFF) return 236;
  if (flags & FLAG_IMPASSABLE) return 204;
  if (flags & FLAG_SEA) return 16;
  if (flags & FLAG_BEACH) return 50;
  const key = groundKey ?? '';
  if (key === 'mountain') return 174;
  if (key.startsWith('hilly_')) return 112;
  if (key === 'dense_forest') return 86;
  if (key === 'light_forest') return 72;
  if (key.startsWith('river')) return 26;
  if (key === 'wetland') return 44;
  if (key === 'desert') return 52;
  if (key === 'tundra') return 58;
  return 56;
}

export function parseMapHex(filePath: string): ParsedMapHex {
  const buf = readFileSync(filePath);
  let pos = 0;
  const need = (n: number) => {
    if (pos + n > buf.length) throw new Error(`map.hex truncated at byte ${pos} (need ${n})`);
  };
  const u32 = () => {
    need(4);
    const v = buf.readUInt32LE(pos);
    pos += 4;
    return v;
  };
  const u64 = () => {
    need(8);
    const v = Number(buf.readBigUInt64LE(pos));
    pos += 8;
    return v;
  };
  const str = () => {
    const n = u32();
    need(n);
    const v = buf.toString('utf8', pos, pos + n);
    pos += n;
    return v;
  };
  const sarr = () => {
    const n = u32();
    const a: string[] = [];
    for (let i = 0; i < n; i++) a.push(str());
    return a;
  };

  const major = u32();
  const minor = u32();
  const timestamp = minor >= 0x12 ? u64() : 0;
  const gameName = str();
  const campaignMapName = str();

  const landRegions = sarr();
  const seaRegions = sarr();
  const landGroundTypes = sarr();
  const seaGroundTypes = sarr();
  const climates = sarr();
  const attritions = sarr();
  const areasOfInterest = minor === 0x13 || minor === 0x14 ? sarr() : [];

  const pool = () => {
    const n = u32();
    need(n * 4);
    pos += n * 4;
    return n;
  };
  const landColourCount = pool();
  const seaColourCount = pool();

  if (minor === 0x12 || minor === 0x14) {
    // Campaign mask names + bitmaps (not used by 3K maps today, but skip correctly).
    const maskCount = u32();
    for (let i = 0; i < maskCount; i++) {
      str();
      u32();
    }
    const bmpCount = u32();
    for (let i = 0; i < bmpCount; i++) {
      const size = u32();
      need(size);
      pos += size;
    }
  }
  if (minor === 0x0d) throw new Error('map.hex with minor 0x0D (8-byte hex entries) is not supported.');

  const width = u32();
  const height = u32();
  const count = width * height;
  need(count * 16);

  const groundNames = [...landGroundTypes, ...seaGroundTypes];
  const region = new Uint16Array(count);
  const aoi = new Uint16Array(count);
  const ground = new Uint8Array(count);
  const climate = new Uint8Array(count);
  const attrition = new Uint8Array(count);
  const flags = new Uint8Array(count);
  const road = new Uint8Array(count);
  const river = new Uint8Array(count);
  const trade = new Uint8Array(count);
  const border = new Uint8Array(count);
  const slot = new Int8Array(count);
  const restriction = new Uint8Array(count);
  const relief = new Uint8Array(count);

  // 0x13: AOI lives in bits 3..8 of the u16 at offsets 8..9 (9 bits, shifted by 3).
  const aoiShift = minor === 0x13 ? 3 : 4;
  const aoiBits = 9 - aoiShift;
  const aoiMask = (1 << aoiBits) - 1;

  for (let i = 0; i < count; i++) {
    const o = pos + i * 16;
    const v1 = buf[o];
    const v2 = buf[o + 1];
    const v3 = buf[o + 2];
    const v4 = buf[o + 3];
    const v5 = buf[o + 4];
    const v6 = buf[o + 5];
    const v7 = buf[o + 6];
    const v8 = buf[o + 7];
    const v9 = buf[o + 8];
    const v10 = buf[o + 9];
    const v16 = buf[o + 15];

    const kind = v1 & 0x03;
    const regionIdx = ((v2 << 5) | (v1 >> 3)) - 1;
    const passable = (v3 & 0x08) === 0;
    const slotIdx = (v3 >> 4) - 1;
    const sprawl = (v4 & 0x01) === 1;
    const bridge = (v4 & 0x80) !== 0;
    const roadMask = (v4 & 0x7e) >> 1;
    const riverMask = v5 & 0x3f;
    const tradeMask = ((v6 & 0x0f) << 2) | ((v5 & 0xc0) >> 6);
    const groundIdx = (((v7 & 0x07) << 4) | (v6 >> 4)) - 1;
    const attritionIdx = (v7 >> 3) - 1;
    const climateIdx = (v8 >> 1) - 1;
    const aoiIdx = (((((v10 << 8) | v9) >> aoiShift) & aoiMask)) - 1;
    const restrict = v9 & 0x07;
    const borderMask = v16 >> 2;

    region[i] = regionIdx >= 0 && regionIdx < landRegions.length + seaRegions.length ? regionIdx : NONE_U16;
    aoi[i] = aoiIdx >= 0 && aoiIdx < areasOfInterest.length ? aoiIdx : NONE_U16;
    ground[i] = groundIdx >= 0 && groundIdx < groundNames.length ? groundIdx : NONE_U8;
    climate[i] = climateIdx >= 0 && climateIdx < climates.length ? climateIdx : NONE_U8;
    attrition[i] = attritionIdx >= 0 && attritionIdx < attritions.length ? attritionIdx : NONE_U8;

    let f = 0;
    if (kind === 1) f |= FLAG_SEA;
    else if (kind === 2) f |= FLAG_BEACH;
    else if (kind === 3) f |= FLAG_CLIFF;
    if (!passable) f |= FLAG_IMPASSABLE;
    if (bridge) f |= FLAG_BRIDGE;
    if (sprawl) f |= FLAG_SPRAWL;
    flags[i] = f;

    road[i] = roadMask;
    river[i] = riverMask;
    trade[i] = tradeMask;
    border[i] = borderMask;
    slot[i] = slotIdx;
    restriction[i] = restrict;
    relief[i] = reliefFor(f, groundNames[ground[i]]);
  }

  return {
    major,
    minor,
    timestamp,
    gameName,
    campaignMapName,
    landRegions,
    seaRegions,
    landGroundTypes,
    seaGroundTypes,
    climates,
    attritions,
    areasOfInterest,
    landColourCount,
    seaColourCount,
    width,
    height,
    count,
    arrays: { region, aoi, ground, climate, attrition, flags, road, river, trade, border, slot, restriction, relief },
  };
}
