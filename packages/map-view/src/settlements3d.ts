import * as THREE from 'three';
import type { Bundle } from './types';
import { gridToWorldX, gridToWorldZ } from './hexmath';
import { cellDisplayY } from './elevation';

/**
 * 3D campaign settlement models from `settlements/models.bin` ("TKSM" v1) and
 * `settlements/instances.bin` ("TKSI" v1), placed on the terrain heightfield.
 * One InstancedMesh per model material part; instance matrices are stored in the
 * bundle relative to each settlement anchor (settlement.json index).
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

export interface Settlements3dLayer {
  group: THREE.Group;
  meshes: THREE.InstancedMesh[];
  materials: THREE.MeshStandardMaterial[];
  instances: number;
  triangles: number;
  models: number;
  parts: number;
  settlements: number;
}

export async function loadSettlements3d(bundle: Bundle, anisotropy = 1): Promise<Settlements3dLayer | null> {
  const s = bundle.manifest.settlements3d;
  if (!s) return null;
  const base = new URL(bundle.baseUrl, window.location.href);
  const [modelsAb, instAb] = await Promise.all([
    fetch(new URL(s.models, base).href).then((r) => { if (!r.ok) throw new Error(`Failed to load ${s.models} (HTTP ${r.status})`); return r.arrayBuffer(); }),
    fetch(new URL(s.instances, base).href).then((r) => { if (!r.ok) throw new Error(`Failed to load ${s.instances} (HTTP ${r.status})`); return r.arrayBuffer(); }),
  ]);

  // ----- models.bin
  const mv = new DataView(modelsAb);
  const mmagic = String.fromCharCode(mv.getUint8(0), mv.getUint8(1), mv.getUint8(2), mv.getUint8(3));
  if (mmagic !== SETTLE_MODELS_MAGIC) throw new Error(`${s.models} has bad magic "${mmagic}"`);
  if (mv.getUint16(4, true) !== SETTLE_VERSION) throw new Error(`Unsupported ${s.models} version`);
  const mhdr = mv.getUint16(6, true);
  const modelCount = mv.getUint32(8, true);
  const partCount = mv.getUint32(12, true);

  // ----- instances.bin
  const iv = new DataView(instAb);
  const imagic = String.fromCharCode(iv.getUint8(0), iv.getUint8(1), iv.getUint8(2), iv.getUint8(3));
  if (imagic !== SETTLE_INSTANCES_MAGIC) throw new Error(`${s.instances} has bad magic "${imagic}"`);
  if (iv.getUint16(4, true) !== SETTLE_VERSION) throw new Error(`Unsupported ${s.instances} version`);
  const ihdr = iv.getUint16(6, true);
  const instCount = iv.getUint32(8, true);

  // Group instance indices per model (records are sorted by model in the builder, but don't assume it).
  const instPerModel: number[][] = Array.from({ length: modelCount }, () => []);
  for (let i = 0; i < instCount; i++) {
    const o = ihdr + i * SETTLE_INSTANCE_SIZE;
    const model = iv.getUint16(o + 2, true);
    if (model < modelCount) instPerModel[model].push(i);
  }

  // ----- textures
  const loader = new THREE.TextureLoader();
  const materials: THREE.MeshStandardMaterial[] = await Promise.all(s.textures.map(async (tref) => {
    const tex = await loader.loadAsync(new URL(tref.file, base).href);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = false; // game UVs are top-left origin (DirectX convention)
    tex.anisotropy = anisotropy;
    tex.needsUpdate = true;
    const mat = new THREE.MeshStandardMaterial({
      map: tex, roughness: 0.84, metalness: 0.0, side: THREE.DoubleSide,
    });
    // The game's plaster/stone/roof textures are very dark; lift them a little so the models
    // read clearly under the viewer's day light (the terrain shader uses brightness 1.4 too).
    mat.color.setRGB(1.38, 1.33, 1.24);
    mat.name = `settlements3d:${tref.name}`;
    return mat;
  }));
  if (!materials.length) throw new Error('settlements3d: no textures in manifest');

  // ----- settlement anchors (viewer world x/y/z)
  const g = bundle.manifest.grid;
  const anchorCache = new Map<number, THREE.Vector3>();
  const anchorOf = (si: number): THREE.Vector3 => {
    let a = anchorCache.get(si);
    if (a) return a;
    const st = bundle.settlements[si];
    if (!st) { a = new THREE.Vector3(); anchorCache.set(si, a); return a; }
    a = new THREE.Vector3(
      gridToWorldX(st.col + 0.5, g),
      cellDisplayY(bundle, st.col, st.row),
      gridToWorldZ(st.row + 0.5, g),
    );
    anchorCache.set(si, a);
    return a;
  };

  const group = new THREE.Group();
  group.name = 'settlements3d';
  const meshes: THREE.InstancedMesh[] = [];
  const matrix = new THREE.Matrix4();
  const interesting = new Set<number>();
  let renderedInstances = 0, renderedTris = 0;

  for (let mi = 0; mi < modelCount; mi++) {
    const list = instPerModel[mi];
    if (!list.length) continue;
    const me = mhdr + mi * SETTLE_MODEL_ENTRY_SIZE;
    const partStart = mv.getUint16(me + 6, true);
    const partCountM = mv.getUint16(me + 8, true);
    for (let pi = 0; pi < partCountM; pi++) {
      const pe = mhdr + modelCount * SETTLE_MODEL_ENTRY_SIZE + (partStart + pi) * SETTLE_PART_ENTRY_SIZE;
      const texIndex = mv.getUint16(pe, true);
      const vOff = mv.getUint32(pe + 4, true);
      const vc = mv.getUint32(pe + 8, true);
      const iOff = mv.getUint32(pe + 12, true);
      const ic = mv.getUint32(pe + 16, true);
      if (!vc || !ic) continue;
      const pos = new Float32Array(vc * 3);
      const uv = new Float32Array(vc * 2);
      const nrm = new Int8Array(vc * 3);
      for (let k = 0; k < vc; k++) {
        const o = vOff + k * SETTLE_VERTEX_SIZE;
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
      geo.setIndex(new THREE.BufferAttribute(new Uint16Array(modelsAb, iOff, ic), 1));
      const mat = materials[texIndex] ?? materials[0];
      const mesh = new THREE.InstancedMesh(geo, mat, list.length);
      mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
      for (let k = 0; k < list.length; k++) {
        const o = ihdr + list[k] * SETTLE_INSTANCE_SIZE;
        const si = iv.getUint16(o, true);
        const anchor = anchorOf(si);
        matrix.set(
          iv.getFloat32(o + 8, true), iv.getFloat32(o + 12, true), iv.getFloat32(o + 16, true), anchor.x + iv.getFloat32(o + 44, true),
          iv.getFloat32(o + 20, true), iv.getFloat32(o + 24, true), iv.getFloat32(o + 28, true), anchor.y + iv.getFloat32(o + 48, true),
          iv.getFloat32(o + 32, true), iv.getFloat32(o + 36, true), iv.getFloat32(o + 40, true), anchor.z + iv.getFloat32(o + 52, true),
          0, 0, 0, 1,
        );
        mesh.setMatrixAt(k, matrix);
        interesting.add(si);
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      mesh.name = `settlements3d:${mi}:${pi}`;
      group.add(mesh);
      meshes.push(mesh);
      renderedTris += list.length * (ic / 3);
    }
    renderedInstances += list.length;
  }

  return {
    group, meshes, materials,
    instances: renderedInstances,
    triangles: Math.round(renderedTris),
    models: modelCount,
    parts: partCount,
    settlements: interesting.size,
  };
}
