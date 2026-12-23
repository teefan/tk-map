import type { HexArrays } from './maphex.ts';

export const HEXES_MAGIC = 'TKHX';
export const HEXES_VERSION = 1;
export const HEXES_HEADER_SIZE = 72;

/**
 * Binary layout (little-endian):
 *   0  char[4]  "TKHX"
 *   4  u16      version (1)
 *   6  u16      headerSize (72)
 *   8  u32      width
 *  12  u32      height
 *  16  u32      count (width * height)
 *  20  u32[13]  byte offsets, in order:
 *               region, aoi, ground, climate, attrition, flags,
 *               road, river, trade, border, slot, restriction, relief
 *  72  ...      typed arrays (u16 arrays 2-byte aligned first, then u8/i8 arrays)
 */
export function encodeHexesBin(
  width: number,
  height: number,
  arrays: HexArrays,
): Uint8Array {
  const count = width * height;
  const fields: Array<{ name: keyof HexArrays; kind: 'u16' | 'u8' }> = [
    { name: 'region', kind: 'u16' },
    { name: 'aoi', kind: 'u16' },
    { name: 'ground', kind: 'u8' },
    { name: 'climate', kind: 'u8' },
    { name: 'attrition', kind: 'u8' },
    { name: 'flags', kind: 'u8' },
    { name: 'road', kind: 'u8' },
    { name: 'river', kind: 'u8' },
    { name: 'trade', kind: 'u8' },
    { name: 'border', kind: 'u8' },
    { name: 'slot', kind: 'u8' },
    { name: 'restriction', kind: 'u8' },
    { name: 'relief', kind: 'u8' },
  ];

  const offsets: number[] = [];
  let cursor = HEXES_HEADER_SIZE;
  for (const f of fields) {
    cursor = (cursor + 1) & ~1; // 2-byte align everything (u16 needs it)
    offsets.push(cursor);
    cursor += count * (f.kind === 'u16' ? 2 : 1);
  }

  const out = new Uint8Array(cursor);
  const view = new DataView(out.buffer);
  out[0] = 0x54; out[1] = 0x4b; out[2] = 0x48; out[3] = 0x58; // TKHX
  view.setUint16(4, HEXES_VERSION, true);
  view.setUint16(6, HEXES_HEADER_SIZE, true);
  view.setUint32(8, width, true);
  view.setUint32(12, height, true);
  view.setUint32(16, count, true);
  offsets.forEach((off, i) => view.setUint32(20 + i * 4, off, true));

  fields.forEach((f, i) => {
    const arr = arrays[f.name] as Uint16Array | Uint8Array | Int8Array;
    if (arr.length !== count) throw new Error(`Array ${f.name} has wrong length ${arr.length} (expected ${count})`);
    const off = offsets[i];
    if (f.kind === 'u16') {
      const u16 = new Uint16Array(out.buffer, off, count);
      u16.set(arr as Uint16Array);
    } else {
      out.set(new Uint8Array(arr.buffer, arr.byteOffset, count), off);
    }
  });
  return out;
}
