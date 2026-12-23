import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Terrain texture pipeline for THREE KINGDOMS campaign maps.
 *
 * The game's campaign terrain is textured from `terrain/textures/campaign/default/`
 * (32 base-colour sets, 1024² BC7/DX10 DDS, listed in `texture_arrays.xml`), selected per
 * 8-texels-per-hex-cell by `global_map/global_blend.dds` (16-bit texels: low byte = texture
 * layer index 0..31 into `texture_arrays.xml`'s group_array/base_colour_array, high byte =
 * climate index, unused here). The terrain meshes carry no UVs — textures are world-space
 * projected (top-down XZ) in the viewer.
 *
 * Output:
 *   terrain/textures/albedo.bin  "TKTA" v1 — layerCount × size×size RGBA8 (sRGB) texture array
 *   terrain/textures/blend.bin   "TKTB" v1 — grid-aligned R8 layer-index raster at 4 texels/cell
 *
 * Requires ImageMagick (`magick`) to decode the DDS base-colour textures at build time.
 */

export const TERRAIN_ALBEDO_MAGIC = 'TKTA';
export const TERRAIN_BLEND_MAGIC = 'TKTB';
export const TERRAIN_TEXTURES_VERSION = 1;
export const TERRAIN_ALBEDO_HEADER_SIZE = 32;
export const TERRAIN_BLEND_HEADER_SIZE = 16;

export interface TerrainTexturesOptions {
  /** Folder with global_blend.dds + texture_arrays.xml (RPFM: .../3k_dlc07_main_map/global_map). */
  blendDir: string;
  /** Extracted .../terrain/textures/campaign/default folder. */
  texturesDir: string;
  gridWidth: number;
  gridHeight: number;
  texelsPerCell?: number;
  textureSize?: number;
  /** World units covered by one repeat of a base-colour texture (viewer-side shader param). */
  tileRepeat?: number;
  magickCommand?: string;
  onLog?: (msg: string) => void;
}

export interface TerrainTextureLayer {
  index: number;
  group: string;
  label: string;
  /** Basename of the source base-colour DDS. */
  source: string;
}

export interface TerrainTexturesManifest {
  albedo: string;
  blend: string;
  counts: { layers: number; size: number; blendWidth: number; blendHeight: number; usedLayers: number };
  blendTexelsPerCell: number;
  tileRepeat: number;
  layers: TerrainTextureLayer[];
}

export interface TerrainTexturesBuildResult {
  albedoBin: Uint8Array;
  blendBin: Uint8Array;
  manifest: TerrainTexturesManifest;
  stats: { layers: number; size: number; blendWidth: number; blendHeight: number; usedLayers: number; albedoBytes: number; blendBytes: number };
}

function titleize(key: string): string {
  return key.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Parses the two parallel arrays we need from texture_arrays.xml. */
export function parseTextureArrays(xml: string): { groups: string[]; baseColours: string[] } {
  const groupBlock = /<group_array>([\s\S]*?)<\/group_array>/.exec(xml)?.[1] ?? '';
  const groups = [...groupBlock.matchAll(/<group>([^<]+)<\/group>/g)].map((m) => m[1].trim());
  const baseBlock = /<base_colour_array>([\s\S]*?)<\/base_colour_array>/.exec(xml)?.[1] ?? '';
  const baseColours = [...baseBlock.matchAll(/<texture>([^<]+)<\/texture>/g)].map((m) => m[1].trim());
  if (!groups.length || groups.length !== baseColours.length) {
    throw new Error(`texture_arrays.xml: group_array (${groups.length}) and base_colour_array (${baseColours.length}) do not match`);
  }
  return { groups, baseColours };
}

interface BlendDds {
  width: number;
  height: number;
  data: Uint16Array; // little-endian u16 texel: low byte = layer, high byte = climate
}

/** Reads the 16-bit uncompressed global_blend.dds (header + raw u16 texels). */
export function readBlendDds(path: string): BlendDds {
  const buf = readFileSync(path);
  if (buf.length < 128 || buf.toString('latin1', 0, 4) !== 'DDS ') throw new Error(`${path}: not a DDS file`);
  const headerSize = buf.readUInt32LE(4);
  const height = buf.readUInt32LE(12);
  const width = buf.readUInt32LE(16);
  const pfFlags = buf.readUInt32LE(80);
  const bitCount = buf.readUInt32LE(88);
  const rMask = buf.readUInt32LE(92);
  const gMask = buf.readUInt32LE(96);
  if (headerSize !== 124 || !(pfFlags & 0x40) || bitCount !== 16 || rMask !== 0xff || gMask !== 0xff00) {
    throw new Error(`${path}: unsupported global blend DDS layout (expected 16-bit R=0xFF G=0xFF00, got bpp=${bitCount} masks=${rMask.toString(16)}/${gMask.toString(16)})`);
  }
  const expected = 128 + width * height * 2;
  if (buf.length < expected) throw new Error(`${path}: truncated DDS (${buf.length} < ${expected} bytes)`);
  const data = new Uint16Array(width * height);
  for (let i = 0; i < data.length; i++) data[i] = buf.readUInt16LE(128 + i * 2);
  return { width, height, data };
}

/** Decodes a DDS base-colour texture to size×size RGBA8 via ImageMagick. */
function decodeAlbedo(magick: string, path: string, size: number): Buffer {
  let out: Buffer;
  try {
    out = execFileSync(magick, [path, '-resize', `${size}x${size}!`, '-depth', '8', 'rgba:-'], {
      maxBuffer: size * size * 4 + 1024, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    const err = e as { stderr?: Buffer; message?: string };
    throw new Error(`ImageMagick failed to convert ${path}: ${err.stderr?.toString().slice(0, 200) ?? err.message}`);
  }
  if (out.length !== size * size * 4) {
    throw new Error(`ImageMagick returned ${out.length} bytes for ${path} (expected ${size * size * 4})`);
  }
  return out;
}

export function buildTerrainTextures(opts: TerrainTexturesOptions): TerrainTexturesBuildResult {
  const log = opts.onLog ?? (() => {});
  const tpc = opts.texelsPerCell ?? 4;
  const size = opts.textureSize ?? 512;
  const tileRepeat = opts.tileRepeat ?? 12;
  const magick = opts.magickCommand ?? 'magick';

  const xmlPath = join(opts.blendDir, 'texture_arrays.xml');
  const blendPath = join(opts.blendDir, 'global_blend.dds');
  if (!existsSync(xmlPath)) throw new Error(`texture_arrays.xml not found in ${opts.blendDir}`);
  if (!existsSync(blendPath)) throw new Error(`global_blend.dds not found in ${opts.blendDir}`);

  const { groups, baseColours } = parseTextureArrays(readFileSync(xmlPath, 'utf8'));
  const layers: TerrainTextureLayer[] = groups.map((group, index) => {
    const src = baseColours[index].replace(/\\/g, '/');
    const marker = 'campaign/default/';
    const at = src.indexOf(marker);
    const rel = at >= 0 ? src.slice(at + marker.length) : src.split('/').pop()!;
    return { index, group, label: titleize(group), source: rel };
  });

  // ---------------------------------------------------------------- albedo texture array
  const layerCount = layers.length;
  const albedo = Buffer.alloc(TERRAIN_ALBEDO_HEADER_SIZE + layerCount * size * size * 4);
  albedo.write('TKTA', 0, 'latin1');
  albedo.writeUInt16LE(TERRAIN_TEXTURES_VERSION, 4);
  albedo.writeUInt16LE(TERRAIN_ALBEDO_HEADER_SIZE, 6);
  albedo.writeUInt32LE(layerCount, 8);
  albedo.writeUInt32LE(size, 12);
  albedo.writeUInt8(4, 16); // channels (RGBA8)
  for (let i = 0; i < layerCount; i++) {
    const file = join(opts.texturesDir, layers[i].source);
    if (!existsSync(file)) throw new Error(`Base-colour texture missing: ${file}`);
    const rgba = decodeAlbedo(magick, file, size);
    rgba.copy(albedo, TERRAIN_ALBEDO_HEADER_SIZE + i * size * size * 4);
  }

  // ---------------------------------------------------------------- grid-aligned blend raster
  const dds = readBlendDds(blendPath);
  // The game's blend map is 8 texels per hex cell horizontally; vertically it spans hex rows
  // 0..H plus half a cell of padding at the top: gx = ix / 8, gz = (srcH/8 - 0.5) - iy / 8.
  const sx = dds.width / opts.gridWidth;
  const sy = dds.height / opts.gridHeight; // ≈ 8.0057
  const bw = opts.gridWidth * tpc;
  const bh = opts.gridHeight * tpc;
  const blend = Buffer.alloc(TERRAIN_BLEND_HEADER_SIZE + bw * bh);
  blend.write('TKTB', 0, 'latin1');
  blend.writeUInt16LE(TERRAIN_TEXTURES_VERSION, 4);
  blend.writeUInt16LE(TERRAIN_BLEND_HEADER_SIZE, 6);
  blend.writeUInt32LE(bw, 8);
  blend.writeUInt32LE(bh, 12);

  const srcW = dds.width, srcH = dds.height;
  const count = new Array<number>(32).fill(0);
  const sample = (ix: number, iy: number): number => dds.data[iy * srcW + ix] & 0xff;
  // 2×2 source block majority vote per output texel (source is 8 texels/cell, output 4).
  const block = Math.max(1, Math.round(sx / tpc)); // 2
  for (let oy = 0; oy < bh; oy++) {
    const gz = (oy + 0.5) / tpc;
    const cy = Math.round(srcH - gz * sx); // vertical texel centre of this cell row
    for (let ox = 0; ox < bw; ox++) {
      const gx = (ox + 0.5) / tpc;
      const cx = Math.round(gx * sx);
      let li: number;
      if (block <= 1) {
        li = sample(Math.min(srcW - 1, Math.max(0, Math.floor(cx))), Math.min(srcH - 1, Math.max(0, Math.floor(cy))));
      } else {
        const x0 = Math.floor(cx - block / 2), y0 = Math.floor(cy - block / 2);
        let best = -1, bestN = -1;
        const vals = [0, 0, 0, 0];
        for (let k = 0; k < 4; k++) {
          const ix = Math.min(srcW - 1, Math.max(0, x0 + (k & 1)));
          const iy = Math.min(srcH - 1, Math.max(0, y0 + (k >> 1)));
          vals[k] = sample(ix, iy);
        }
        for (let k = 0; k < 4; k++) {
          let n = 0;
          for (let j = 0; j < 4; j++) if (vals[j] === vals[k]) n++;
          if (n > bestN) { bestN = n; best = vals[k]; }
        }
        li = best;
      }
      blend[TERRAIN_BLEND_HEADER_SIZE + oy * bw + ox] = li & 0x1f;
      count[li & 0x1f]++;
    }
  }
  const usedLayers = count.filter((c) => c > 0).length;
  log(`  terrain textures: ${layerCount} layers (${size}px RGBA), blend ${bw}×${bh} (${tpc} texels/cell), ${usedLayers} layers used, repeat ${tileRepeat} world units`);

  const manifest: TerrainTexturesManifest = {
    albedo: 'terrain/textures/albedo.bin',
    blend: 'terrain/textures/blend.bin',
    counts: { layers: layerCount, size, blendWidth: bw, blendHeight: bh, usedLayers },
    blendTexelsPerCell: tpc,
    tileRepeat,
    layers,
  };

  return {
    albedoBin: albedo,
    blendBin: blend,
    manifest,
    stats: { layers: layerCount, size, blendWidth: bw, blendHeight: bh, usedLayers, albedoBytes: albedo.length, blendBytes: blend.length },
  };
}
