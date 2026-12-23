import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Terrain texture pipeline for THREE KINGDOMS campaign maps.
 *
 * The game's campaign terrain is textured from `terrain/textures/campaign/default/`
 * (32 base-colour sets, 1024² BC3/DX10 DDS, listed in `texture_arrays.xml`), selected per
 * 8-texels-per-hex-cell by `global_map/global_blend.dds` (16-bit texels: low byte = texture
 * layer index 0..31 into `texture_arrays.xml`'s group_array/base_colour_array, high byte =
 * climate index). The terrain meshes carry no UVs — textures are world-space projected
 * (top-down XZ) in the viewer.
 *
 * Additional material data read from the same extracted folders:
 *  - `normal_roughness_occlusion_array` in texture_arrays.xml → 32 packed DXT5nm material maps
 *    (source channels: A = normal X, G = normal Y, R = roughness, B = occlusion)
 *  - `snow/3k_campaign_map_*_snowmask.dds` (6 seasonal 1784×1405 L8 masks) + `snow/campaign_snow_base_colour.dds`
 *  - `medium_detail_map_colour.dds` (2048² macro-detail tile)
 *
 * Output (see docs/bundle-format.md):
 *   terrain/textures/albedo.bin    "TKTA" v1 — layerCount × size×size RGBA8 (sRGB) texture array
 *   terrain/textures/blend.bin     "TKTB" v1 — grid-aligned R8 layer-index raster at 4 texels/cell
 *   terrain/textures/material.bin  "TKNM" v1 — RGBA8 material array: R/G = normal X/Y, B = roughness, A = occlusion
 *   terrain/textures/snow.bin      "TKSN" v1 — seasonal R8 snow masks + RGBA8 snow albedo
 *   terrain/textures/detail.bin    "TKDT" v1 — R8 macro-detail tile (neutral = 0.5)
 *
 * Requires ImageMagick (`magick`) to decode the DDS textures at build time.
 */

export const TERRAIN_ALBEDO_MAGIC = 'TKTA';
export const TERRAIN_BLEND_MAGIC = 'TKTB';
export const TERRAIN_MATERIAL_MAGIC = 'TKNM';
export const TERRAIN_SNOW_MAGIC = 'TKSN';
export const TERRAIN_DETAIL_MAGIC = 'TKDT';
export const TERRAIN_TEXTURES_VERSION = 1;
export const TERRAIN_ALBEDO_HEADER_SIZE = 32;
export const TERRAIN_BLEND_HEADER_SIZE = 16;
export const TERRAIN_MATERIAL_HEADER_SIZE = 32;
export const TERRAIN_SNOW_HEADER_SIZE = 32;
export const TERRAIN_DETAIL_HEADER_SIZE = 16;
export const TERRAIN_SNOW_TEXELS_PER_CELL = 2;
export const TERRAIN_SNOW_ALBEDO_SIZE = 256;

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

export interface TerrainMaterialManifest {
  file: string;
  counts: { layers: number; size: number };
  /** Channel layout of material.bin texels. */
  layout: 'normal.xy_roughness_occlusion';
}

export interface TerrainSnowSeason {
  id: string;
  name: string;
  /** Basename of the source snowmask DDS. */
  source: string;
}

export interface TerrainSnowManifest {
  file: string;
  counts: { seasons: number; width: number; height: number; texelsPerCell: number; albedoSize: number };
  defaultSeason: string;
  seasons: TerrainSnowSeason[];
}

export interface TerrainDetailManifest {
  file: string;
  size: number;
  /** World units covered by one repeat of the detail tile (viewer-side shader param). */
  tileRepeat: number;
}

export interface TerrainTexturesManifest {
  albedo: string;
  blend: string;
  counts: { layers: number; size: number; blendWidth: number; blendHeight: number; usedLayers: number };
  blendTexelsPerCell: number;
  tileRepeat: number;
  layers: TerrainTextureLayer[];
  material?: TerrainMaterialManifest;
  snow?: TerrainSnowManifest;
  detail?: TerrainDetailManifest;
}

export interface TerrainTexturesBuildResult {
  albedoBin: Uint8Array;
  blendBin: Uint8Array;
  materialBin?: Uint8Array;
  snowBin?: Uint8Array;
  detailBin?: Uint8Array;
  manifest: TerrainTexturesManifest;
  stats: {
    layers: number; size: number; blendWidth: number; blendHeight: number; usedLayers: number;
    albedoBytes: number; blendBytes: number;
    materialLayers: number; materialBytes: number;
    snowSeasons: number; snowWidth: number; snowHeight: number; snowBytes: number;
    detailSize: number; detailBytes: number;
  };
}

/** Season masks available in `textures/campaign/default/snow/` (order = UI order). */
const SNOW_SEASONS: ReadonlyArray<{ id: string; name: string; file: string }> = [
  { id: 'default', name: 'Default', file: '3k_campaign_map_snowmask.dds' },
  { id: 'spring', name: 'Spring', file: '3k_campaign_map_spring_snowmask.dds' },
  { id: 'summer', name: 'Summer', file: '3k_campaign_map_summer_snowmask.dds' },
  { id: 'autumn', name: 'Autumn', file: '3k_campaign_map_autumn_snowmask.dds' },
  { id: 'harvest', name: 'Harvest', file: '3k_campaign_map_harvest_snowmask.dds' },
  { id: 'winter', name: 'Winter', file: '3k_campaign_map_winter_snowmask.dds' },
];

function titleize(key: string): string {
  return key.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function normalizeRelPath(raw: string): string {
  const p = raw.replace(/\\/g, '/');
  const marker = 'campaign/default/';
  const at = p.indexOf(marker);
  return at >= 0 ? p.slice(at + marker.length) : p.split('/').pop()!;
}

/** Parses the parallel arrays we need from texture_arrays.xml. */
export function parseTextureArrays(xml: string): { groups: string[]; baseColours: string[]; normalMaps: string[] } {
  const groupBlock = /<group_array>([\s\S]*?)<\/group_array>/.exec(xml)?.[1] ?? '';
  const groups = [...groupBlock.matchAll(/<group>([^<]+)<\/group>/g)].map((m) => m[1].trim());
  const baseBlock = /<base_colour_array>([\s\S]*?)<\/base_colour_array>/.exec(xml)?.[1] ?? '';
  const baseColours = [...baseBlock.matchAll(/<texture>([^<]+)<\/texture>/g)].map((m) => m[1].trim());
  const normalBlock = /<normal_roughness_occlusion_array>([\s\S]*?)<\/normal_roughness_occlusion_array>/.exec(xml)?.[1] ?? '';
  const normalMaps = [...normalBlock.matchAll(/<normal_roughness_occlusion>([^<]+)<\/normal_roughness_occlusion>/g)].map((m) => m[1].trim());
  if (!groups.length || groups.length !== baseColours.length) {
    throw new Error(`texture_arrays.xml: group_array (${groups.length}) and base_colour_array (${baseColours.length}) do not match`);
  }
  if (normalMaps.length && normalMaps.length !== baseColours.length) {
    throw new Error(`texture_arrays.xml: normal_roughness_occlusion_array (${normalMaps.length}) does not match base_colour_array (${baseColours.length})`);
  }
  return { groups, baseColours, normalMaps };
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

/** Reads an uncompressed 8-bit luminance DDS (raw L8, no compression). */
export function readL8Dds(path: string): { width: number; height: number; data: Buffer } {
  const buf = readFileSync(path);
  if (buf.length < 128 || buf.toString('latin1', 0, 4) !== 'DDS ') throw new Error(`${path}: not a DDS file`);
  const headerSize = buf.readUInt32LE(4);
  const height = buf.readUInt32LE(12);
  const width = buf.readUInt32LE(16);
  const bitCount = buf.readUInt32LE(88);
  const rMask = buf.readUInt32LE(92);
  if (headerSize !== 124 || bitCount !== 8 || rMask !== 0xff || !width || !height) {
    throw new Error(`${path}: unsupported L8 DDS layout (expected uncompressed 8-bit R=0xFF, got bpp=${bitCount} mask=${rMask.toString(16)})`);
  }
  const expected = 128 + width * height;
  if (buf.length < expected) throw new Error(`${path}: truncated DDS (${buf.length} < ${expected} bytes)`);
  return { width, height, data: buf.subarray(128, expected) };
}

/** Decodes a DDS texture to size×size RGBA8 via ImageMagick. */
function decodeRgba(magick: string, path: string, size: number): Buffer {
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

  const { groups, baseColours, normalMaps } = parseTextureArrays(readFileSync(xmlPath, 'utf8'));
  const layers: TerrainTextureLayer[] = groups.map((group, index) => {
    return { index, group, label: titleize(group), source: normalizeRelPath(baseColours[index]) };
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
    const rgba = decodeRgba(magick, file, size);
    rgba.copy(albedo, TERRAIN_ALBEDO_HEADER_SIZE + i * size * size * 4);
  }

  // ---------------------------------------------------------------- material texture array
  // Source DXT5nm-style packed maps: A = normal X, G = normal Y, R = roughness, B = occlusion.
  // Repacked to RGBA8 = (normal.x, normal.y, roughness, occlusion) so the shader can use .rg for
  // the tangent-space normal, .b as roughness and .a as ambient occlusion.
  let materialBin: Buffer | undefined;
  let material: TerrainMaterialManifest | undefined;
  if (normalMaps.length === layerCount) {
    materialBin = Buffer.alloc(TERRAIN_MATERIAL_HEADER_SIZE + layerCount * size * size * 4);
    materialBin.write('TKNM', 0, 'latin1');
    materialBin.writeUInt16LE(TERRAIN_TEXTURES_VERSION, 4);
    materialBin.writeUInt16LE(TERRAIN_MATERIAL_HEADER_SIZE, 6);
    materialBin.writeUInt32LE(layerCount, 8);
    materialBin.writeUInt32LE(size, 12);
    materialBin.writeUInt8(4, 16); // channels (RGBA8, linear)
    materialBin.writeUInt8(1, 17); // layout id: normal.xy + roughness + occlusion
    let converted = 0;
    for (let i = 0; i < layerCount; i++) {
      const rel = normalizeRelPath(normalMaps[i]);
      const file = join(opts.texturesDir, rel);
      if (!existsSync(file)) throw new Error(`Material map missing: ${file}`);
      const rgba = decodeRgba(magick, file, size);
      const base = TERRAIN_MATERIAL_HEADER_SIZE + i * size * size * 4;
      for (let p = 0; p < size * size * 4; p += 4) {
        materialBin[base + p] = rgba[p + 3];     // normal X (source alpha)
        materialBin[base + p + 1] = rgba[p + 1]; // normal Y (source green)
        materialBin[base + p + 2] = rgba[p];     // roughness (source red)
        materialBin[base + p + 3] = rgba[p + 2]; // occlusion (source blue)
      }
      converted++;
    }
    material = {
      file: 'terrain/textures/material.bin',
      counts: { layers: converted, size },
      layout: 'normal.xy_roughness_occlusion',
    };
    log(`  terrain material: ${converted} layers (${size}px RGBA: normal XY, roughness, occlusion), ${(materialBin.length / 1048576).toFixed(1)} MB`);
  }

  // ---------------------------------------------------------------- grid-aligned blend raster
  const dds = readBlendDds(blendPath);
  // The game's blend map is 8 texels per hex cell horizontally; vertically it spans hex rows
  // 0..H plus half a cell of padding at the top: gx = ix / 8, gz = (srcH/8 - 0.5) - iy / 8.
  const sx = dds.width / opts.gridWidth;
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

  // ---------------------------------------------------------------- seasonal snow masks + snow albedo
  let snowBin: Buffer | undefined;
  let snow: TerrainSnowManifest | undefined;
  const snowDir = join(opts.texturesDir, 'snow');
  const seasonDefs = SNOW_SEASONS.filter((s) => existsSync(join(snowDir, s.file)));
  const snowAlbedoFile = join(snowDir, 'campaign_snow_base_colour.dds');
  if (seasonDefs.length && existsSync(snowAlbedoFile)) {
    const stpc = TERRAIN_SNOW_TEXELS_PER_CELL;
    const sw = opts.gridWidth * stpc;
    const sh = opts.gridHeight * stpc;
    const albedoSize = TERRAIN_SNOW_ALBEDO_SIZE;
    const maskOffset = TERRAIN_SNOW_HEADER_SIZE;
    const albedoOffset = maskOffset + seasonDefs.length * sw * sh;
    snowBin = Buffer.alloc(albedoOffset + albedoSize * albedoSize * 4);
    snowBin.write('TKSN', 0, 'latin1');
    snowBin.writeUInt16LE(TERRAIN_TEXTURES_VERSION, 4);
    snowBin.writeUInt16LE(TERRAIN_SNOW_HEADER_SIZE, 6);
    snowBin.writeUInt32LE(sw, 8);
    snowBin.writeUInt32LE(sh, 12);
    snowBin.writeUInt32LE(seasonDefs.length, 16);
    snowBin.writeUInt32LE(stpc, 20);
    snowBin.writeUInt32LE(albedoSize, 24);
    snowBin.writeUInt32LE(0, 28);

    const seasons: TerrainSnowSeason[] = [];
    for (let si = 0; si < seasonDefs.length; si++) {
      const def = seasonDefs[si];
      const src = readL8Dds(join(snowDir, def.file));
      const msx = src.width / opts.gridWidth;
      const msy = src.height / opts.gridHeight;
      const dst = snowBin.subarray(maskOffset + si * sw * sh, maskOffset + (si + 1) * sw * sh);
      // Row 0 of the source DDS is north; row 0 of the bundle raster is the grid's gz = 0 row
      // (viewer v = 0, south), matching the blend raster / shader gridUv convention.
      for (let oy = 0; oy < sh; oy++) {
        const gz = (oy + 0.5) / stpc;
        const sy = Math.min(src.height - 1, Math.max(0, Math.floor(src.height - gz * msy)));
        const srcRow = sy * src.width;
        const dstRow = oy * sw;
        for (let ox = 0; ox < sw; ox++) {
          const gx = (ox + 0.5) / stpc;
          const sx2 = Math.min(src.width - 1, Math.max(0, Math.floor(gx * msx)));
          dst[dstRow + ox] = src.data[srcRow + sx2];
        }
      }
      seasons.push({ id: def.id, name: def.name, source: def.file });
      log(`    snow mask ${def.id}: ${src.width}×${src.height} → ${sw}×${sh} (${stpc}/cell)`);
    }
    const snowAlbedo = decodeRgba(magick, snowAlbedoFile, albedoSize);
    snowAlbedo.copy(snowBin, albedoOffset);
    const defaultSeason = seasons.find((s) => s.id === 'default')?.id ?? seasons[0].id;
    snow = {
      file: 'terrain/textures/snow.bin',
      counts: { seasons: seasons.length, width: sw, height: sh, texelsPerCell: stpc, albedoSize },
      defaultSeason,
      seasons,
    };
    log(`  terrain snow: ${seasons.length} seasonal masks (${sw}×${sh} R8) + ${albedoSize}px snow albedo, ${(snowBin.length / 1048576).toFixed(1)} MB`);
  }

  // ---------------------------------------------------------------- macro detail tile
  let detailBin: Buffer | undefined;
  let detail: TerrainDetailManifest | undefined;
  const detailSrc = join(opts.texturesDir, 'medium_detail_map_colour.dds');
  if (existsSync(detailSrc)) {
    const detailSize = 512;
    const rgba = decodeRgba(magick, detailSrc, detailSize);
    detailBin = Buffer.alloc(TERRAIN_DETAIL_HEADER_SIZE + detailSize * detailSize);
    detailBin.write('TKDT', 0, 'latin1');
    detailBin.writeUInt16LE(TERRAIN_TEXTURES_VERSION, 4);
    detailBin.writeUInt16LE(TERRAIN_DETAIL_HEADER_SIZE, 6);
    detailBin.writeUInt32LE(detailSize, 8);
    detailBin.writeUInt32LE(1, 12); // 1 = R8 normalized (0.5 = neutral)
    let sum = 0;
    for (let p = 0; p < detailSize * detailSize; p++) sum += rgba[p * 4];
    const mean = sum / (detailSize * detailSize * 255);
    // Centre around 0.5 and boost contrast so the viewer can multiply by detail × 2.
    for (let p = 0; p < detailSize * detailSize; p++) {
      const v = 0.5 + (rgba[p * 4] / 255 - mean) * 1.6;
      detailBin[TERRAIN_DETAIL_HEADER_SIZE + p] = Math.max(0, Math.min(255, Math.round(v * 255)));
    }
    detail = { file: 'terrain/textures/detail.bin', size: detailSize, tileRepeat: tileRepeat * 4 };
    log(`  terrain detail: ${detailSize}px R8 macro tile, mean ${mean.toFixed(3)}, repeat ${detail.tileRepeat} world units`);
  }

  const manifest: TerrainTexturesManifest = {
    albedo: 'terrain/textures/albedo.bin',
    blend: 'terrain/textures/blend.bin',
    counts: { layers: layerCount, size, blendWidth: bw, blendHeight: bh, usedLayers },
    blendTexelsPerCell: tpc,
    tileRepeat,
    layers,
    ...(material ? { material } : {}),
    ...(snow ? { snow } : {}),
    ...(detail ? { detail } : {}),
  };

  return {
    albedoBin: albedo,
    blendBin: blend,
    ...(materialBin ? { materialBin } : {}),
    ...(snowBin ? { snowBin } : {}),
    ...(detailBin ? { detailBin } : {}),
    manifest,
    stats: {
      layers: layerCount, size, blendWidth: bw, blendHeight: bh, usedLayers,
      albedoBytes: albedo.length, blendBytes: blend.length,
      materialLayers: material?.counts.layers ?? 0, materialBytes: materialBin?.length ?? 0,
      snowSeasons: snow?.counts.seasons ?? 0, snowWidth: snow?.counts.width ?? 0, snowHeight: snow?.counts.height ?? 0, snowBytes: snowBin?.length ?? 0,
      detailSize: detail?.size ?? 0, detailBytes: detailBin?.length ?? 0,
    },
  };
}
