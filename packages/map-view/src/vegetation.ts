import * as THREE from 'three';
import type { Bundle } from './types';

/**
 * Campaign vegetation scatter (trees, bamboo, shrubs, rocks, farm foliage) from
 * `vegetation/instances.bin` + `vegetation/models.bin` ("TKVI"/"TKVG" v1).
 * One InstancedMesh per tree/rock model type (51), alpha-tested leaf-cutout materials,
 * placed on the terrain heightfield (listed world y → viewer Y).
 */

export const VEG_MODELS_MAGIC = 'TKVG';
export const VEG_INSTANCES_MAGIC = 'TKVI';
export const VEG_VERSION = 1;
export const VEG_MODELS_HEADER_SIZE = 32;
export const VEG_TYPE_ENTRY_SIZE = 48;
export const VEG_INSTANCES_HEADER_SIZE = 16;
export const VEG_INSTANCE_SIZE = 16;
export const VEG_VERTEX_SIZE = 24;

export const VEG_KIND_TREE = 0;
export const VEG_KIND_ROCK = 1;
export const VEG_KIND_FOLIAGE = 2;

export interface VegetationLayer {
  group: THREE.Group;
  meshes: THREE.InstancedMesh[];
  materials: THREE.MeshStandardMaterial[];
  /** Per-mesh base texture index, used to apply seasonal texture overrides. */
  meshTextures: Array<{ mesh: THREE.InstancedMesh; baseTex: number }>;
  seasonTextures: Record<string, Record<string, number>> | null;
  season: string;
  instances: number;
  triangles: number;
  /** Names of the model types (debug / stats). */
  typeNames: string[];
}

/** Switches every vegetation mesh to its seasonal base-colour texture (falls back to base). */
export function setVegetationSeason(veg: VegetationLayer, seasonId: string): void {
  const overrides = veg.seasonTextures?.[seasonId];
  for (const { mesh, baseTex } of veg.meshTextures) {
    const alt = overrides?.[String(baseTex)];
    mesh.material = veg.materials[alt ?? baseTex] ?? veg.materials[baseTex] ?? veg.materials[0];
  }
  veg.season = seasonId;
}

function hash01(n: number): number {
  let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

export async function loadVegetation(bundle: Bundle, anisotropy = 1): Promise<VegetationLayer | null> {
  const v = bundle.manifest.vegetation;
  const t = bundle.manifest.terrain;
  if (!v || !t) return null;
  const base = new URL(bundle.baseUrl, window.location.href);
  const [modelsAb, instAb] = await Promise.all([
    fetch(new URL(v.models, base).href).then((r) => { if (!r.ok) throw new Error(`Failed to load ${v.models} (HTTP ${r.status})`); return r.arrayBuffer(); }),
    fetch(new URL(v.instances, base).href).then((r) => { if (!r.ok) throw new Error(`Failed to load ${v.instances} (HTTP ${r.status})`); return r.arrayBuffer(); }),
  ]);

  // ----- models.bin
  const mv = new DataView(modelsAb);
  const mmagic = String.fromCharCode(mv.getUint8(0), mv.getUint8(1), mv.getUint8(2), mv.getUint8(3));
  if (mmagic !== VEG_MODELS_MAGIC) throw new Error(`${v.models} has bad magic "${mmagic}"`);
  if (mv.getUint16(4, true) !== VEG_VERSION) throw new Error(`Unsupported ${v.models} version`);
  const mhdr = mv.getUint16(6, true);
  const typeCount = mv.getUint32(8, true);
  const blobOff = mv.getUint32(20, true);
  const blobLen = mv.getUint32(24, true);
  const blob = new Uint8Array(modelsAb, blobOff, blobLen);

  interface TypeDef { name: string; kind: number; tex: number; vOff: number; vc: number; iOff: number; ic: number; }
  const types: TypeDef[] = [];
  for (let i = 0; i < typeCount; i++) {
    const e = mhdr + i * VEG_TYPE_ENTRY_SIZE;
    const kind = mv.getUint8(e);
    const tex = mv.getUint8(e + 1);
    const vOff = mv.getUint32(e + 4, true);
    const vc = mv.getUint32(e + 8, true);
    const iOff = mv.getUint32(e + 12, true);
    const ic = mv.getUint32(e + 16, true);
    const nameOff = mv.getUint32(e + 24, true) - blobOff;
    const nameLen = mv.getUint16(e + 28, true);
    const name = new TextDecoder().decode(blob.subarray(nameOff, nameOff + nameLen));
    types.push({ name, kind, tex, vOff, vc, iOff, ic });
  }

  // ----- textures
  const loader = new THREE.TextureLoader();
  const materials: THREE.MeshStandardMaterial[] = await Promise.all(v.textures.map(async (tref) => {
    const tex = await loader.loadAsync(new URL(tref.file, base).href);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = false; // game UVs are top-left origin (DirectX convention)
    tex.anisotropy = anisotropy;
    tex.needsUpdate = true;
    const mat = new THREE.MeshStandardMaterial({
      map: tex, alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.93, metalness: 0.0,
    });
    mat.name = `vegetation:${tref.name}`;
    return mat;
  }));

  // ----- instances.bin (sorted by type in the builder → contiguous ranges)
  const iv = new DataView(instAb);
  const imagic = String.fromCharCode(iv.getUint8(0), iv.getUint8(1), iv.getUint8(2), iv.getUint8(3));
  if (imagic !== VEG_INSTANCES_MAGIC) throw new Error(`${v.instances} has bad magic "${imagic}"`);
  if (iv.getUint16(4, true) !== VEG_VERSION) throw new Error(`Unsupported ${v.instances} version`);
  const ihdr = iv.getUint16(6, true);
  const instCount = iv.getUint32(8, true);
  const typeAt = (i: number): number => iv.getUint16(ihdr + i * VEG_INSTANCE_SIZE + 12, true);
  const ranges: Array<[number, number]> = new Array(typeCount).fill(null).map(() => [0, 0]);
  // find contiguous ranges per type (instances are sorted by type)
  {
    let i = 0;
    while (i < instCount) {
      const ty = typeAt(i);
      let j = i + 1;
      while (j < instCount && typeAt(j) === ty) j++;
      ranges[ty] = [i, j];
      i = j;
    }
  }

  const g = bundle.manifest.grid;
  const W = bundle.width, H = bundle.height;
  const hs = t.render.heightScale;
  const sea = t.grid.seaLevel;
  const worldScale = v.render.scale;
  const colPerUnit = 1.5, rowPerUnit = 1.5;
  const kx = colPerUnit * g.colSpacing;   // viewer units per world x unit
  const kz = rowPerUnit * g.rowSpacing;   // viewer units per world z unit
  const cx = (W / 2) * g.colSpacing;
  const cz = (H / 2) * g.rowSpacing;

  const group = new THREE.Group();
  group.name = 'vegetation';
  const meshes: THREE.InstancedMesh[] = [];
  const meshTextures: Array<{ mesh: THREE.InstancedMesh; baseTex: number }> = [];
  const typeNames: string[] = [];
  const dummy = new THREE.Object3D();
  let renderedInstances = 0, renderedTris = 0;

  for (let ti = 0; ti < typeCount; ti++) {
    const def = types[ti];
    const [start, end] = ranges[ti];
    const count = end - start;
    if (count <= 0) continue;
    // geometry from models.bin
    const pos = new Float32Array(def.vc * 3);
    const uv = new Float32Array(def.vc * 2);
    const nrm = new Int8Array(def.vc * 3);
    for (let k = 0; k < def.vc; k++) {
      const o = def.vOff + k * VEG_VERTEX_SIZE;
      pos[k * 3] = mv.getFloat32(o, true);
      pos[k * 3 + 1] = mv.getFloat32(o + 4, true);
      pos[k * 3 + 2] = mv.getFloat32(o + 8, true);
      uv[k * 2] = mv.getFloat32(o + 12, true);
      uv[k * 2 + 1] = mv.getFloat32(o + 16, true);
      nrm[k * 3] = mv.getInt8(o + 20);
      nrm[k * 3 + 1] = mv.getInt8(o + 21);
      nrm[k * 3 + 2] = mv.getInt8(o + 22);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3, true));
    geo.setIndex(new THREE.BufferAttribute(new Uint16Array(modelsAb, def.iOff, def.ic), 1));
    const mat = materials[def.tex] ?? materials[0];
    const mesh = new THREE.InstancedMesh(geo, mat, count);
    mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    for (let k = 0; k < count; k++) {
      const o = ihdr + (start + k) * VEG_INSTANCE_SIZE;
      const wx = iv.getFloat32(o, true);
      const wy = iv.getFloat32(o + 4, true);
      const wz = iv.getFloat32(o + 8, true);
      const variant = iv.getUint8(o + 14);
      dummy.position.set(kx * wx - cx, (wy - sea) * hs, cz - kz * wz);
      // variant 0..5 → 60° steps plus a little deterministic jitter
      dummy.rotation.set(0, variant * (Math.PI / 3) + (hash01(start + k) - 0.5) * 0.5, 0);
      dummy.scale.setScalar(worldScale);
      dummy.updateMatrix();
      mesh.setMatrixAt(k, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.name = `vegetation:${def.name}`;
    group.add(mesh);
    meshes.push(mesh);
    meshTextures.push({ mesh, baseTex: def.tex });
    typeNames.push(def.name);
    renderedInstances += count;
    renderedTris += count * (def.ic / 3);
  }

  const layer: VegetationLayer = {
    group, meshes, materials, meshTextures,
    seasonTextures: v.seasonTextures ?? null,
    season: 'default',
    instances: renderedInstances, triangles: renderedTris, typeNames,
  };
  return layer;
}
