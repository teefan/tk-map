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
export const TERRAIN_ALBEDO_HEADER_SIZE = 32;
export const TERRAIN_BLEND_HEADER_SIZE = 16;

export type TerrainSurface = 'colors' | 'textured';

export interface TerrainChunk {
  mesh: THREE.Mesh;
  kind: number;
  /** Hex index (row * width + col) for every vertex, clamped to the grid. */
  hexOf: Int32Array;
  colorAttr: THREE.BufferAttribute;
}

export interface TerrainTextureBundle {
  albedo: THREE.DataArrayTexture;
  blend: THREE.DataTexture;
  layers: number;
  size: number;
  blendWidth: number;
  blendHeight: number;
  tileRepeat: number;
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

async function loadTerrainTextures(bundle: Bundle, anisotropy: number): Promise<TerrainTextureBundle> {
  const t = bundle.manifest.terrain!;
  const tx = t.textures!;
  const base = new URL(bundle.baseUrl, window.location.href);
  const [albedoBuf, blendBuf] = await Promise.all([
    fetchBuffer(new URL(tx.albedo, base).href, tx.albedo),
    fetchBuffer(new URL(tx.blend, base).href, tx.blend),
  ]);

  // ----- albedo texture array ("TKTA")
  const av = new DataView(albedoBuf);
  const amagic = String.fromCharCode(av.getUint8(0), av.getUint8(1), av.getUint8(2), av.getUint8(3));
  if (amagic !== TERRAIN_ALBEDO_MAGIC) throw new Error(`${tx.albedo} has bad magic "${amagic}"`);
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

  // ----- per-texel layer-index raster ("TKTB", R8, row 0 = south)
  const bv = new DataView(blendBuf);
  const bmagic = String.fromCharCode(bv.getUint8(0), bv.getUint8(1), bv.getUint8(2), bv.getUint8(3));
  if (bmagic !== TERRAIN_BLEND_MAGIC) throw new Error(`${tx.blend} has bad magic "${bmagic}"`);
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

  return { albedo, blend, layers: layerCount, size, blendWidth: bw, blendHeight: bh, tileRepeat: tx.tileRepeat };
}

function makeTexturedLandMaterial(bundle: Bundle, textures: TerrainTextureBundle): THREE.MeshStandardMaterial {
  const g = bundle.manifest.grid;
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.93, metalness: 0.0, vertexColors: true });
  mat.name = 'terrain-land-textured';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTerrainAlbedo = { value: textures.albedo };
    shader.uniforms.uTerrainBlend = { value: textures.blend };
    shader.uniforms.uTerrainGrid = { value: new THREE.Vector4(bundle.width, bundle.height, g.colSpacing, g.rowSpacing) };
    shader.uniforms.uTerrainTileFreq = { value: 1 / textures.tileRepeat };
    shader.uniforms.uTerrainBrightness = { value: 1.4 };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTerrainWorldPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTerrainWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vTerrainWorldPos;
        uniform sampler2DArray uTerrainAlbedo;
        uniform sampler2D uTerrainBlend;
        uniform vec4 uTerrainGrid; // width, height, colSpacing, rowSpacing
        uniform float uTerrainTileFreq;
        uniform float uTerrainBrightness;`)
      .replace('#include <color_fragment>', `{
          vec2 gridUv = vec2(
            (vTerrainWorldPos.x / uTerrainGrid.z + uTerrainGrid.x * 0.5) / uTerrainGrid.x,
            (uTerrainGrid.y * 0.5 - vTerrainWorldPos.z / uTerrainGrid.w) / uTerrainGrid.y
          );
          float layerIdx = floor(texture2D(uTerrainBlend, gridUv).r * 255.0 + 0.5);
          vec2 tileUv = vec2(vTerrainWorldPos.x, -vTerrainWorldPos.z) * uTerrainTileFreq;
          vec3 albedo = texture(uTerrainAlbedo, vec3(tileUv, layerIdx)).rgb;
          diffuseColor.rgb *= albedo * uTerrainBrightness;
        }
        #include <color_fragment>`);
  };
  mat.customProgramCacheKey = () => 'tk-terrain-textured';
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
