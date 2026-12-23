import * as THREE from 'three';
import type { Bundle, PaletteEntry } from './types';
import { gridToWorldX, gridToWorldZ } from './hexmath';

/**
 * 3D terrain meshes from the bundle's `terrain/meshes.bin` ("TKTR" v1, see docs/bundle-format.md).
 * Each chunk is a quantized triangle mesh in grid space + baked display-space normals.
 *
 * Colouring has two surfaces:
 *  - 'colors'   per-vertex colours from the active categorical hex layer (ground / climate / attrition)
 *  - 'textured' game base-colour texture array selected per texel through the layer-index raster
 *               (`terrain/textures/blend.bin`), world-space projected in a custom shader; vertex
 *               colours become a selection highlight/dim mask. Water (sea + river) chunks always
 *               use the categorical palette colours.
 */

export const TERRAIN_MESHES_MAGIC = 'TKTR';
export const TERRAIN_VERSION = 1;
export const TERRAIN_HEADER_SIZE = 64;
export const TERRAIN_MESH_ENTRY_SIZE = 64;
export const MESH_KIND_LAND = 0;
export const MESH_KIND_SEA = 1;
export const MESH_KIND_WATER = 2;

export const TERRAIN_ALBEDO_MAGIC = 'TKTA';
export const TERRAIN_BLEND_MAGIC = 'TKTB';
export const TERRAIN_MATERIAL_MAGIC = 'TKNM';
export const TERRAIN_SNOW_MAGIC = 'TKSN';
export const TERRAIN_DETAIL_MAGIC = 'TKDT';
export const TERRAIN_ALBEDO_HEADER_SIZE = 32;
export const TERRAIN_BLEND_HEADER_SIZE = 16;
export const TERRAIN_MATERIAL_HEADER_SIZE = 32;
export const TERRAIN_SNOW_HEADER_SIZE = 32;
export const TERRAIN_DETAIL_HEADER_SIZE = 16;

export const TERRAIN_NORMAL_STRENGTH = 2.2;
export const TERRAIN_DETAIL_STRENGTH = 0.5;
export const TERRAIN_SNOW_STRENGTH = 1.0;

export type TerrainSurface = 'colors' | 'textured';

export interface TerrainChunk {
  mesh: THREE.Mesh;
  kind: number;
  /** Hex index (row * width + col) for every vertex, clamped to the grid. */
  hexOf: Int32Array;
  colorAttr: THREE.BufferAttribute;
}

export interface TerrainSnowBundle {
  masks: THREE.DataTexture[];
  seasons: Array<{ id: string; name: string; source: string }>;
  albedo: THREE.DataTexture | null;
  width: number;
  height: number;
}

export interface TerrainTextureBundle {
  albedo: THREE.DataArrayTexture;
  blend: THREE.DataTexture;
  layers: number;
  size: number;
  blendWidth: number;
  blendHeight: number;
  tileRepeat: number;
  /** Optional material texture array: RG = tangent normal XY, B = roughness, A = occlusion. */
  material: THREE.DataArrayTexture | null;
  /** Optional seasonal snow masks + snow base-colour texture. */
  snow: TerrainSnowBundle | null;
  /** Optional macro-detail tile (R8, neutral 0.5). */
  detail: THREE.DataTexture | null;
  detailRepeat: number;
  /** Uniform handles shared with the compiled textured-land shader. */
  uniforms: Record<string, THREE.IUniform>;
  season: string;
}

export interface TerrainLayer {
  group: THREE.Group;
  chunks: TerrainChunk[];
  vertexCount: number;
  triangleCount: number;
  seaLevel: number;
  heightMin: number;
  heightMax: number;
  heightScale: number;
  gridWidth: number;
  gridHeight: number;
  buckets: { land: number; sea: number; water: number };
  landPlainMaterial: THREE.MeshStandardMaterial;
  landTexturedMaterial: THREE.MeshStandardMaterial | null;
  seaMaterial: THREE.MeshStandardMaterial;
  waterMaterial: THREE.MeshStandardMaterial;
  textures: TerrainTextureBundle | null;
  /** Active season id (used for snow masks and seasonal vegetation textures). */
  season: string;
}

export interface TerrainLoadOptions {
  /** Max anisotropy for the texture array (from the renderer). */
  anisotropy?: number;
}

async function fetchBuffer(url: string, label: string): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to load ${label} (HTTP ${res.status})`);
  return res.arrayBuffer();
}

function checkMagic(dv: DataView, expected: string, label: string): void {
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== expected) throw new Error(`${label} has bad magic "${magic}" (expected ${expected})`);
}

function loadMaterialArray(buf: ArrayBuffer, file: string, layerCount: number, size: number, anisotropy: number): THREE.DataArrayTexture {
  const dv = new DataView(buf);
  checkMagic(dv, TERRAIN_MATERIAL_MAGIC, file);
  if (dv.getUint16(4, true) !== 1) throw new Error(`Unsupported ${file} version ${dv.getUint16(4, true)}`);
  const hdr = dv.getUint16(6, true);
  const layers = dv.getUint32(8, true);
  const px = dv.getUint32(12, true);
  const channels = dv.getUint8(16);
  if (hdr !== TERRAIN_MATERIAL_HEADER_SIZE || channels !== 4) throw new Error(`${file}: unexpected header`);
  if (layers !== layerCount || px !== size) throw new Error(`${file}: layer/size mismatch (${layers}×${px}px vs albedo ${layerCount}×${size}px)`);
  if (buf.byteLength < hdr + layers * px * px * 4) throw new Error(`${file}: truncated`);
  const tex = new THREE.DataArrayTexture(new Uint8Array(buf, hdr, layers * px * px * 4), px, px, layers);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.colorSpace = THREE.NoColorSpace; // linear normal/roughness/occlusion data
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function loadSnowBundle(buf: ArrayBuffer, file: string, anisotropy: number): TerrainSnowBundle {
  const dv = new DataView(buf);
  checkMagic(dv, TERRAIN_SNOW_MAGIC, file);
  if (dv.getUint16(4, true) !== 1) throw new Error(`Unsupported ${file} version ${dv.getUint16(4, true)}`);
  const hdr = dv.getUint16(6, true);
  const width = dv.getUint32(8, true);
  const height = dv.getUint32(12, true);
  const seasons = dv.getUint32(16, true);
  const albedoSize = dv.getUint32(24, true);
  const maskOffset = hdr;
  const albedoOffset = maskOffset + seasons * width * height;
  if (hdr !== TERRAIN_SNOW_HEADER_SIZE || buf.byteLength < albedoOffset + albedoSize * albedoSize * 4) {
    throw new Error(`${file}: unexpected header or truncated`);
  }
  const masks: THREE.DataTexture[] = [];
  for (let i = 0; i < seasons; i++) {
    const data = new Uint8Array(buf, maskOffset + i * width * height, width * height);
    const tex = new THREE.DataTexture(data, width, height, THREE.RedFormat, THREE.UnsignedByteType);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.unpackAlignment = 1;
    tex.flipY = false;
    tex.colorSpace = THREE.NoColorSpace;
    tex.needsUpdate = true;
    masks.push(tex);
  }
  const albedoData = new Uint8Array(buf, albedoOffset, albedoSize * albedoSize * 4);
  const albedo = new THREE.DataTexture(albedoData, albedoSize, albedoSize, THREE.RGBAFormat, THREE.UnsignedByteType);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = THREE.RepeatWrapping;
  albedo.wrapT = THREE.RepeatWrapping;
  albedo.magFilter = THREE.LinearFilter;
  albedo.minFilter = THREE.LinearMipmapLinearFilter;
  albedo.generateMipmaps = true;
  albedo.anisotropy = anisotropy;
  albedo.flipY = false;
  albedo.needsUpdate = true;
  return { masks, seasons: [], albedo, width, height };
}

function loadDetailTexture(buf: ArrayBuffer, file: string, anisotropy: number): THREE.DataTexture {
  const dv = new DataView(buf);
  checkMagic(dv, TERRAIN_DETAIL_MAGIC, file);
  if (dv.getUint16(4, true) !== 1) throw new Error(`Unsupported ${file} version ${dv.getUint16(4, true)}`);
  const hdr = dv.getUint16(6, true);
  const size = dv.getUint32(8, true);
  if (hdr !== TERRAIN_DETAIL_HEADER_SIZE || buf.byteLength < hdr + size * size) throw new Error(`${file}: unexpected header or truncated`);
  const tex = new THREE.DataTexture(new Uint8Array(buf, hdr, size * size), size, size, THREE.RedFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.unpackAlignment = 1;
  tex.flipY = false;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

async function loadTerrainTextures(bundle: Bundle, anisotropy: number): Promise<TerrainTextureBundle> {
  const t = bundle.manifest.terrain!;
  const tx = t.textures!;
  const base = new URL(bundle.baseUrl, window.location.href);
  const get = (rel: string) => fetchBuffer(new URL(rel, base).href, rel);
  const [albedoBuf, blendBuf, materialBuf, snowBuf, detailBuf] = await Promise.all([
    get(tx.albedo),
    get(tx.blend),
    tx.material ? get(tx.material.file) : Promise.resolve(null),
    tx.snow ? get(tx.snow.file) : Promise.resolve(null),
    tx.detail ? get(tx.detail.file) : Promise.resolve(null),
  ]);

  // ----- albedo texture array ("TKTA")
  const av = new DataView(albedoBuf);
  checkMagic(av, TERRAIN_ALBEDO_MAGIC, tx.albedo);
  if (av.getUint16(4, true) !== 1) throw new Error(`Unsupported ${tx.albedo} version ${av.getUint16(4, true)}`);
  const ahdr = av.getUint16(6, true);
  const layerCount = av.getUint32(8, true);
  const size = av.getUint32(12, true);
  const channels = av.getUint8(16);
  if (ahdr !== TERRAIN_ALBEDO_HEADER_SIZE || channels !== 4) throw new Error(`${tx.albedo}: unexpected header`);
  if (albedoBuf.byteLength < ahdr + layerCount * size * size * 4) throw new Error(`${tx.albedo}: truncated`);
  const layerData = new Uint8Array(albedoBuf, ahdr, layerCount * size * size * 4);
  const albedo = new THREE.DataArrayTexture(layerData, size, size, layerCount);
  albedo.format = THREE.RGBAFormat;
  albedo.type = THREE.UnsignedByteType;
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = THREE.RepeatWrapping;
  albedo.wrapT = THREE.RepeatWrapping;
  albedo.magFilter = THREE.LinearFilter;
  albedo.minFilter = THREE.LinearMipmapLinearFilter;
  albedo.generateMipmaps = true;
  albedo.anisotropy = anisotropy;
  albedo.needsUpdate = true;

  // ----- per-texel layer-index raster ("TKTB")
  const bv = new DataView(blendBuf);
  checkMagic(bv, TERRAIN_BLEND_MAGIC, tx.blend);
  if (bv.getUint16(4, true) !== 1) throw new Error(`Unsupported ${tx.blend} version ${bv.getUint16(4, true)}`);
  const bhdr = bv.getUint16(6, true);
  const bw = bv.getUint32(8, true);
  const bh = bv.getUint32(12, true);
  if (bhdr !== TERRAIN_BLEND_HEADER_SIZE || blendBuf.byteLength < bhdr + bw * bh) throw new Error(`${tx.blend}: unexpected header or truncated`);
  const blendData = new Uint8Array(blendBuf, bhdr, bw * bh);
  const blend = new THREE.DataTexture(blendData, bw, bh, THREE.RedFormat, THREE.UnsignedByteType);
  blend.minFilter = THREE.NearestFilter;
  blend.magFilter = THREE.NearestFilter;
  blend.generateMipmaps = false;
  blend.wrapS = THREE.ClampToEdgeWrapping;
  blend.wrapT = THREE.ClampToEdgeWrapping;
  blend.unpackAlignment = 1;
  blend.flipY = false;
  blend.colorSpace = THREE.NoColorSpace;
  blend.needsUpdate = true;

  const material = materialBuf && tx.material
    ? loadMaterialArray(materialBuf, tx.material.file, layerCount, size, anisotropy)
    : null;

  let snow: TerrainSnowBundle | null = null;
  if (snowBuf && tx.snow) {
    snow = loadSnowBundle(snowBuf, tx.snow.file, anisotropy);
    snow.seasons = tx.snow.seasons;
  }

  const detail = detailBuf && tx.detail ? loadDetailTexture(detailBuf, tx.detail.file, anisotropy) : null;

  return {
    albedo, blend, layers: layerCount, size, blendWidth: bw, blendHeight: bh, tileRepeat: tx.tileRepeat,
    material, snow, detail, detailRepeat: tx.detail?.tileRepeat ?? tx.tileRepeat * 4,
    uniforms: {}, season: tx.snow?.defaultSeason ?? 'default',
  };
}

function makePixelTexture(data: number[], format: THREE.PixelFormat, colorSpace: THREE.ColorSpace): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array(data), 1, 1, format, THREE.UnsignedByteType);
  tex.colorSpace = colorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  return tex;
}

function makeTexturedLandMaterial(bundle: Bundle, textures: TerrainTextureBundle): THREE.MeshStandardMaterial {
  const g = bundle.manifest.grid;
  const defaultSeason = textures.snow?.seasons.find((s) => s.id === textures.season) ?? textures.snow?.seasons[0];
  const defaultValue = defaultSeason ? textures.snow!.seasons.indexOf(defaultSeason) : 0;

  // Valid 1×1 placeholders keep every sampler bound when a bundle lacks material/snow/detail data.
  const fallbackMaterial = new THREE.DataArrayTexture(new Uint8Array([128, 128, 255, 255]), 1, 1, 1);
  fallbackMaterial.format = THREE.RGBAFormat;
  fallbackMaterial.type = THREE.UnsignedByteType;
  fallbackMaterial.colorSpace = THREE.NoColorSpace;
  fallbackMaterial.needsUpdate = true;
  const fallbackSnowMask = makePixelTexture([0], THREE.RedFormat, THREE.NoColorSpace);
  const fallbackSnowAlbedo = makePixelTexture([228, 232, 240, 255], THREE.RGBAFormat, THREE.SRGBColorSpace);
  const fallbackDetail = makePixelTexture([128], THREE.RedFormat, THREE.NoColorSpace);

  const uniforms: Record<string, THREE.IUniform> = {
    uTerrainAlbedo: { value: textures.albedo },
    uTerrainBlend: { value: textures.blend },
    uTerrainMaterial: { value: textures.material ?? fallbackMaterial },
    uTerrainSnowMask: { value: textures.snow?.masks[defaultValue] ?? fallbackSnowMask },
    uTerrainSnowAlbedo: { value: textures.snow?.albedo ?? fallbackSnowAlbedo },
    uTerrainDetail: { value: textures.detail ?? fallbackDetail },
    uTerrainGrid: { value: new THREE.Vector4(bundle.width, bundle.height, g.colSpacing, g.rowSpacing) },
    uTerrainTileFreq: { value: 1 / textures.tileRepeat },
    uTerrainDetailFreq: { value: 1 / textures.detailRepeat },
    uTerrainBrightness: { value: 1.4 },
    uTerrainNormalStrength: { value: textures.material ? TERRAIN_NORMAL_STRENGTH : 0 },
    uTerrainMaterialStrength: { value: textures.material ? 1 : 0 },
    uTerrainSnowStrength: { value: textures.snow ? TERRAIN_SNOW_STRENGTH : 0 },
    uTerrainDetailStrength: { value: textures.detail ? TERRAIN_DETAIL_STRENGTH : 0 },
  };
  textures.uniforms = uniforms;

  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, metalness: 0.0, vertexColors: true });
  mat.name = 'terrain-land-textured';
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTerrainWorldPos;\nvarying vec3 vTerrainWorldNormal;')
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nvTerrainWorldNormal = normalize(mat3(modelMatrix) * objectNormal);')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTerrainWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vTerrainWorldPos;
        varying vec3 vTerrainWorldNormal;
        uniform sampler2DArray uTerrainAlbedo;
        uniform sampler2DArray uTerrainMaterial;
        uniform sampler2D uTerrainBlend;
        uniform sampler2D uTerrainSnowMask;
        uniform sampler2D uTerrainSnowAlbedo;
        uniform sampler2D uTerrainDetail;
        uniform vec4 uTerrainGrid; // width, height, colSpacing, rowSpacing
        uniform float uTerrainTileFreq;
        uniform float uTerrainDetailFreq;
        uniform float uTerrainBrightness;
        uniform float uTerrainNormalStrength;
        uniform float uTerrainMaterialStrength;
        uniform float uTerrainSnowStrength;
        uniform float uTerrainDetailStrength;
        float gTerrainSnow = 0.0;
        vec4 gTerrainMat = vec4(0.5, 0.5, 0.75, 1.0);`)
      .replace('#include <color_fragment>', `{
          vec2 gridUv = vec2(
            (vTerrainWorldPos.x / uTerrainGrid.z + uTerrainGrid.x * 0.5) / uTerrainGrid.x,
            (uTerrainGrid.y * 0.5 - vTerrainWorldPos.z / uTerrainGrid.w) / uTerrainGrid.y
          );
          float layerIdx = floor(texture2D(uTerrainBlend, gridUv).r * 255.0 + 0.5);
          vec2 tileUv = vec2(vTerrainWorldPos.x, -vTerrainWorldPos.z) * uTerrainTileFreq;
          vec3 albedo = texture(uTerrainAlbedo, vec3(tileUv, layerIdx)).rgb;
          gTerrainMat = texture(uTerrainMaterial, vec3(tileUv, layerIdx));
          float detail = texture2D(uTerrainDetail, vec2(vTerrainWorldPos.x, -vTerrainWorldPos.z) * uTerrainDetailFreq).r;
          albedo *= mix(1.0, detail * 2.0, uTerrainDetailStrength);
          albedo *= uTerrainBrightness;
          float snowMask = texture2D(uTerrainSnowMask, gridUv).r;
          float snow = smoothstep(0.18, 0.78, snowMask) * uTerrainSnowStrength;
          gTerrainSnow = snow;
          vec3 snowCol = texture2D(uTerrainSnowAlbedo, tileUv).rgb * 1.22;
          albedo = mix(albedo, snowCol, snow);
          diffuseColor.rgb *= albedo;
        }
        #include <color_fragment>`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        {
          float matRough = clamp(gTerrainMat.b * 1.18, 0.22, 1.0);
          float r = mix(roughnessFactor, roughnessFactor * matRough, uTerrainMaterialStrength);
          roughnessFactor = mix(r, 0.8, gTerrainSnow * 0.85);
        }`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        {
          vec2 nxy = gTerrainMat.rg * 2.0 - 1.0;
          float nz = sqrt(max(0.04, 1.0 - dot(nxy, nxy)));
          vec3 wn = normalize(vTerrainWorldNormal);
          vec3 refAxis = abs(wn.x) < 0.95 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 0.0, 1.0);
          vec3 T = normalize(refAxis - wn * dot(wn, refAxis));
          vec3 B = cross(wn, T);
          float ns = uTerrainNormalStrength * (1.0 - 0.35 * gTerrainSnow);
          vec3 nWorld = normalize(wn * nz + (T * nxy.x + B * nxy.y) * ns);
          normal = normalize((viewMatrix * vec4(nWorld, 0.0)).xyz);
        }`)
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
        {
          float terrainAo = mix(1.0, gTerrainMat.a, uTerrainMaterialStrength);
          reflectedLight.indirectDiffuse *= terrainAo;
          reflectedLight.indirectSpecular *= terrainAo;
        }`);
  };
  mat.customProgramCacheKey = () => 'tk-terrain-textured-v2';
  return mat;
}

export async function loadTerrain(bundle: Bundle, opts: TerrainLoadOptions = {}): Promise<TerrainLayer> {
  const t = bundle.manifest.terrain;
  if (!t) throw new Error('This bundle has no terrain block in manifest.json');
  const url = new URL(t.data, new URL(bundle.baseUrl, window.location.href)).href;
  const ab = await fetchBuffer(url, t.data);
  const dv = new DataView(ab);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== TERRAIN_MESHES_MAGIC) throw new Error(`terrain/meshes.bin has bad magic "${magic}"`);
  const version = dv.getUint16(4, true);
  if (version !== TERRAIN_VERSION) throw new Error(`Unsupported terrain/meshes.bin version ${version}`);
  const headerSize = dv.getUint16(6, true);
  const meshCount = dv.getUint32(8, true);
  const totalVerts = dv.getUint32(12, true);
  const totalIndices = dv.getUint32(16, true);
  const landCount = dv.getUint32(20, true);
  const seaCount = dv.getUint32(24, true);
  const seaLevel = dv.getFloat32(28, true);
  const heightMin = dv.getFloat32(32, true);
  const heightMax = dv.getFloat32(36, true);
  const gridWidth = dv.getFloat32(40, true);
  const gridHeight = dv.getFloat32(44, true);
  const waterCount = dv.getUint32(56, true);

  const grid = bundle.manifest.grid;
  const W = bundle.width, H = bundle.height;

  const landPlainMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0.0 });
  landPlainMaterial.name = 'terrain-land';
  const seaMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.46, metalness: 0.08 });
  seaMaterial.name = 'terrain-sea';
  const waterMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.38, metalness: 0.06 });
  waterMaterial.name = 'terrain-water';

  let textures: TerrainTextureBundle | null = null;
  let landTexturedMaterial: THREE.MeshStandardMaterial | null = null;
  if (t.textures) {
    textures = await loadTerrainTextures(bundle, opts.anisotropy ?? 1);
    landTexturedMaterial = makeTexturedLandMaterial(bundle, textures);
  }
  const materials = [landPlainMaterial, seaMaterial, waterMaterial];

  const group = new THREE.Group();
  group.name = 'terrain';
  const chunks: TerrainChunk[] = [];
  let chunkTris = 0, chunkVerts = 0;

  for (let mi = 0; mi < meshCount; mi++) {
    const e = headerSize + mi * TERRAIN_MESH_ENTRY_SIZE;
    const kind = dv.getUint8(e);
    const gxMin = dv.getFloat32(e + 4, true);
    const gxMax = dv.getFloat32(e + 8, true);
    const gzMin = dv.getFloat32(e + 12, true);
    const gzMax = dv.getFloat32(e + 16, true);
    const yMin = dv.getFloat32(e + 20, true);
    const yMax = dv.getFloat32(e + 24, true);
    const vc = dv.getUint32(e + 28, true);
    const ic = dv.getUint32(e + 32, true);
    const vOff = dv.getUint32(e + 36, true);
    const iOff = dv.getUint32(e + 40, true);
    if (vOff + vc * 12 > ab.byteLength || iOff + ic * 2 > ab.byteLength) {
      throw new Error(`terrain/meshes.bin chunk ${mi} is truncated`);
    }
    const rgx = gxMax - gxMin, rgz = gzMax - gzMin, ry = yMax - yMin;
    const pos = new Float32Array(vc * 3);
    const nrm = new Int8Array(vc * 3);
    const col = new Float32Array(vc * 3);
    const hexOf = new Int32Array(vc);
    for (let v = 0; v < vc; v++) {
      const o = vOff + v * 12;
      const qx = dv.getUint16(o, true);
      const qy = dv.getUint16(o + 2, true);
      const qz = dv.getUint16(o + 4, true);
      const gx = gxMin + (rgx > 0 ? (qx / 65535) * rgx : 0);
      const y = yMin + (ry > 0 ? (qy / 65535) * ry : 0);
      const gz = gzMin + (rgz > 0 ? (qz / 65535) * rgz : 0);
      pos[v * 3] = gridToWorldX(gx, grid);
      pos[v * 3 + 1] = (y - seaLevel) * t.render.heightScale;
      pos[v * 3 + 2] = gridToWorldZ(gz, grid);
      nrm[v * 3] = dv.getInt8(o + 6);
      nrm[v * 3 + 1] = dv.getInt8(o + 7);
      nrm[v * 3 + 2] = dv.getInt8(o + 8);
      const c = Math.max(0, Math.min(W - 1, Math.floor(gx)));
      const r = Math.max(0, Math.min(H - 1, Math.floor(gz)));
      hexOf[v] = r * W + c;
    }
    const indices = new Uint16Array(ab, iOff, ic);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(nrm, 3, true));
    const colorAttr = new THREE.BufferAttribute(col, 3);
    colorAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('color', colorAttr);
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeBoundingSphere();

    const mesh = new THREE.Mesh(geometry, materials[kind] ?? landPlainMaterial);
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.name = `terrain:${kind}:${mi}`;
    group.add(mesh);
    chunks.push({ mesh, kind, hexOf, colorAttr });
    chunkTris += ic / 3;
    chunkVerts += vc;
  }
  if (chunkVerts !== totalVerts || chunkTris !== totalIndices / 3) {
    throw new Error('terrain/meshes.bin chunk table does not match header totals');
  }

  return {
    group, chunks, vertexCount: totalVerts, triangleCount: totalIndices / 3, seaLevel, heightMin, heightMax,
    heightScale: t.render.heightScale, gridWidth, gridHeight,
    buckets: { land: landCount, sea: seaCount, water: waterCount },
    landPlainMaterial, landTexturedMaterial, seaMaterial, waterMaterial, textures,
    season: textures?.season ?? t.textures?.snow?.defaultSeason ?? 'default',
  };
}

/** Switches land chunks between the textured material and plain vertex colours. */
export function applyTerrainSurfaceMaterials(layer: TerrainLayer, surface: TerrainSurface): void {
  const useTex = surface === 'textured' && layer.landTexturedMaterial !== null;
  for (const chunk of layer.chunks) {
    if (chunk.kind === MESH_KIND_LAND) chunk.mesh.material = useTex ? layer.landTexturedMaterial! : layer.landPlainMaterial;
  }
}

/**
 * Selects the active season for a terrain layer: swaps the seasonal snow mask (when the bundle
 * has snow data). Returns the applied season id (falls back to the bundle default / 'default').
 */
export function setTerrainSeason(layer: TerrainLayer, seasonId: string): string {
  const tx = layer.textures;
  const snow = tx?.snow;
  if (tx && snow) {
    const idx = snow.seasons.findIndex((s) => s.id === seasonId);
    const useIdx = idx >= 0 ? idx : Math.max(0, snow.seasons.findIndex((s) => s.id === 'default'));
    if (snow.seasons.length && useIdx >= 0) {
      tx.uniforms.uTerrainSnowMask.value = snow.masks[Math.min(useIdx, snow.masks.length - 1)];
      tx.season = snow.seasons[useIdx].id;
      layer.season = tx.season;
      return tx.season;
    }
  }
  layer.season = seasonId;
  return seasonId;
}

/** Enables/disables the packed normal + roughness + occlusion material maps. */
export function setTerrainNormalMaps(layer: TerrainLayer, enabled: boolean): void {
  const tx = layer.textures;
  if (!tx) return;
  const on = enabled && tx.material !== null;
  tx.uniforms.uTerrainNormalStrength.value = on ? TERRAIN_NORMAL_STRENGTH : 0;
  tx.uniforms.uTerrainMaterialStrength.value = on ? 1 : 0;
}

/** Enables/disables the macro detail overlay. */
export function setTerrainDetail(layer: TerrainLayer, enabled: boolean): void {
  const tx = layer.textures;
  if (!tx) return;
  tx.uniforms.uTerrainDetailStrength.value = enabled && tx.detail !== null ? TERRAIN_DETAIL_STRENGTH : 0;
}

/**
 * Recolours every terrain vertex.
 *  - surface 'colors': palette colour of the active categorical layer (+ selected-region highlight)
 *  - surface 'textured': land vertices become a highlight mask (white = neutral, dimmed = not selected,
 *    warm bright = selected region); water chunks keep the palette colours.
 */
export function setTerrainColors(
  layer: TerrainLayer,
  bundle: Bundle,
  field: 'ground' | 'climate' | 'attrition',
  palette: PaletteEntry[],
  selectedRegion: number,
  surface: TerrainSurface = 'colors',
): void {
  const lut = new Float32Array(256 * 3);
  const none = new THREE.Color('#2a3340');
  for (let i = 0; i < 256; i++) { lut[i * 3] = none.r; lut[i * 3 + 1] = none.g; lut[i * 3 + 2] = none.b; }
  const fillLut = (target: Float32Array, entries: PaletteEntry[]) => {
    const tmp = new THREE.Color();
    for (const entry of entries) {
      if (entry.value < 0 || entry.value > 255) continue;
      tmp.set(entry.color);
      target[entry.value * 3] = tmp.r;
      target[entry.value * 3 + 1] = tmp.g;
      target[entry.value * 3 + 2] = tmp.b;
    }
  };
  fillLut(lut, palette);
  const textured = surface === 'textured' && layer.landTexturedMaterial !== null;
  // In textured mode the land uses the game albedo, so water keeps its physical ground-type colours.
  let values = bundle[field];
  let waterLut = lut;
  if (textured) {
    const gl = bundle.manifest.layers.find((l) => l.kind === 'hex-categorical' && l.field === 'ground');
    if (gl && gl.kind === 'hex-categorical') {
      values = bundle.ground;
      waterLut = new Float32Array(256 * 3);
      for (let i = 0; i < 256; i++) { waterLut[i * 3] = none.r; waterLut[i * 3 + 1] = none.g; waterLut[i * 3 + 2] = none.b; }
      fillLut(waterLut, gl.palette);
    }
  }
  const region = bundle.region;
  const sel = selectedRegion >= 0;
  for (const chunk of layer.chunks) {
    const hexOf = chunk.hexOf;
    const col = chunk.colorAttr.array as Float32Array;
    if (textured && chunk.kind === MESH_KIND_LAND) {
      // Highlight mask multiplied with the albedo texture in the shader.
      if (!sel) {
        for (let v = 0; v < hexOf.length * 3; v++) col[v] = 1;
      } else {
        for (let v = 0; v < hexOf.length; v++) {
          const on = region[hexOf[v]] === selectedRegion;
          const o = v * 3;
          if (on) { col[o] = 1.22; col[o + 1] = 1.12; col[o + 2] = 0.9; }
          else { col[o] = 0.42; col[o + 1] = 0.47; col[o + 2] = 0.56; }
        }
      }
      chunk.colorAttr.needsUpdate = true;
      continue;
    }
    for (let v = 0; v < hexOf.length; v++) {
      const h = hexOf[v];
      const val = values[h];
      let r: number, g: number, b: number;
      if (val === 0xff) { r = none.r; g = none.g; b = none.b; }
      else { r = waterLut[val * 3]; g = waterLut[val * 3 + 1]; b = waterLut[val * 3 + 2]; }
      if (sel && region[h] === selectedRegion) {
        r = r + (1.0 - r) * 0.42;
        g = g + (0.96 - g) * 0.42;
        b = b + (0.82 - b) * 0.42;
      }
      col[v * 3] = r;
      col[v * 3 + 1] = g;
      col[v * 3 + 2] = b;
    }
    chunk.colorAttr.needsUpdate = true;
  }
}
