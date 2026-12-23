import * as THREE from 'three';
import type { Bundle, PaletteEntry } from './types';
import { hexWorldX, hexWorldZ, type GridFrame } from './hexmath';

const DEG = Math.PI / 180;

/** Flat-top hex prism: bottom at y=0, top at y=1, circumradius 1 in XZ. */
function createHexPrismGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const corner = (k: number): [number, number] => [Math.cos(k * 60 * DEG), -Math.sin(k * 60 * DEG)];

  // Top face (normal +Y), triangle fan.
  for (let k = 0; k < 6; k++) {
    const a = corner(k);
    const b = corner(k + 1);
    pos.push(0, 1, 0, a[0], 1, a[1], b[0], 1, b[1]);
    nor.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
  }
  // Sides (two triangles per edge), flat normals pointing outward.
  for (let k = 0; k < 6; k++) {
    const a = corner(k);
    const b = corner(k + 1);
    const mid = (k + 0.5) * 60 * DEG;
    const nx = Math.cos(mid);
    const nz = -Math.sin(mid);
    pos.push(a[0], 1, a[1], a[0], 0, a[1], b[0], 0, b[1]);
    nor.push(nx, 0, nz, nx, 0, nz, nx, 0, nz);
    pos.push(a[0], 1, a[1], b[0], 0, b[1], b[0], 1, b[1]);
    nor.push(nx, 0, nz, nx, 0, nz, nx, 0, nz);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  return g;
}

/** 626k instanced hex prisms whose top face height comes from the bundle's relief hint. */
export class HexBoard {
  readonly mesh: THREE.InstancedMesh;
  private readonly bundle: Bundle;
  private readonly lut = new Float32Array(256 * 3);
  private readonly none: [number, number, number];

  constructor(bundle: Bundle, frame: GridFrame) {
    this.bundle = bundle;
    const g = bundle.manifest.grid;
    const count = bundle.count;
    const geometry = createHexPrismGeometry();
    const material = new THREE.MeshStandardMaterial({ roughness: 0.88, metalness: 0.0 });
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);

    const gap = bundle.manifest.render.gap;
    const dummy = new THREE.Object3D();
    for (let i = 0; i < count; i++) {
      const row = (i / bundle.width) | 0;
      const col = i - row * bundle.width;
      dummy.position.set(hexWorldX(col, g, frame), 0, hexWorldZ(col, row, g, frame));
      dummy.scale.set(gap, bundle.topY[i], gap);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3);
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    this.mesh = mesh;

    const noneColour = new THREE.Color('#2a3340');
    this.none = [noneColour.r, noneColour.g, noneColour.b];
  }

  /** Recolours all instances for a categorical layer + optional selected-region highlight. */
  updateColors(field: 'ground' | 'climate' | 'attrition', palette: PaletteEntry[], selectedRegion: number): void {
    const lut = this.lut;
    const tmp = new THREE.Color();
    for (const entry of palette) {
      if (entry.value < 0 || entry.value > 255) continue;
      tmp.set(entry.color);
      lut[entry.value * 3] = tmp.r;
      lut[entry.value * 3 + 1] = tmp.g;
      lut[entry.value * 3 + 2] = tmp.b;
    }
    const values = this.bundle[field];
    const region = this.bundle.region;
    const colors = (this.mesh.instanceColor!).array as Float32Array;
    const [nr, ng, nb] = this.none;
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      let r: number, g: number, b: number;
      if (v === 0xff) { r = nr; g = ng; b = nb; }
      else { r = lut[v * 3]; g = lut[v * 3 + 1]; b = lut[v * 3 + 2]; }
      if (selectedRegion >= 0 && region[i] === selectedRegion) {
        // Highlight: lighten towards warm white.
        r = r + (1.0 - r) * 0.42;
        g = g + (0.96 - g) * 0.42;
        b = b + (0.82 - b) * 0.42;
      }
      colors[i * 3] = r;
      colors[i * 3 + 1] = g;
      colors[i * 3 + 2] = b;
    }
    this.mesh.instanceColor!.needsUpdate = true;
  }
}
