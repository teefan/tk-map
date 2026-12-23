import * as THREE from 'three';
import type { Bundle, EdgeLayer } from './types';
import { hexWorldX, hexWorldZ, neighborIndex, type GridFrame } from './hexmath';

const DEG = Math.PI / 180;
const EDGE_LIFT = 0.03;

interface Pt { x: number; y: number; z: number }

/** Appends a ribbon quad from p1 to p2, split into `segs` segments so it can follow terrain later. */
function pushRibbon(verts: number[], p1: Pt, p2: Pt, width: number, segs: number): void {
  const dx = p2.x - p1.x;
  const dz = p2.z - p1.z;
  const len = Math.hypot(dx, dz);
  if (len < 1e-5) return;
  const hw = width / 2;
  const px = (-dz / len) * hw;
  const pz = (dx / len) * hw;
  let ax = p1.x, ay = p1.y, az = p1.z;
  for (let s = 1; s <= segs; s++) {
    const t = s / segs;
    const bx = p1.x + dx * t, by = p1.y + (p2.y - p1.y) * t, bz = p1.z + dz * t;
    // a-side (a + p), b-side (a - p), d-side (b - p), c-side (b + p)
    const x1 = ax + px, z1 = az + pz, x2 = ax - px, z2 = az - pz;
    const x3 = bx - px, z3 = bz - pz, x4 = bx + px, z4 = bz + pz;
    verts.push(
      x1, ay, z1, x2, ay, z2, x3, by, z3,
      x1, ay, z1, x3, by, z3, x4, by, z4,
    );
    ax = bx; ay = by; az = bz;
  }
}

/**
 * Builds the XZ geometry for one edge/network layer:
 * - border: segments along the shared hex edges (undirected, deduplicated)
 * - road / river / trade: center → shared-edge midpoint → neighbor center (undirected)
 * `hexHeights = true` bakes the layered relief height (for the hex board); false leaves
 * Y at 0 so the viewer can drape the geometry onto 3D terrain.
 */
export function buildEdgeGeometry(
  bundle: Bundle,
  frame: GridFrame,
  layer: EdgeLayer,
  opts: { width: number; hexHeights: boolean; segs: number },
): THREE.BufferGeometry | null {
  const g = bundle.manifest.grid;
  const W = bundle.width;
  const count = bundle.count;
  const field = bundle[layer.edge];
  const topY = bundle.topY;
  const verts: number[] = [];
  const seen = new Set<number>();
  const cornerX = (k: number) => Math.cos(k * 60 * DEG);
  const cornerZ = (k: number) => -Math.sin(k * 60 * DEG);
  const width = opts.width;
  const segs = Math.max(1, opts.segs);
  const hx = opts.hexHeights;
  const lift = hx ? EDGE_LIFT : 0;

  if (layer.edge === 'border') {
    for (let idx = 0; idx < count; idx++) {
      let mask = field[idx];
      if (!mask) continue;
      const row = (idx / W) | 0;
      const col = idx - row * W;
      const cx0 = hexWorldX(col, g, frame);
      const cz0 = hexWorldZ(col, row, g, frame);
      while (mask) {
        const bit = mask & -mask;
        const dir = 31 - Math.clz32(bit);
        mask ^= bit;
        const nb = neighborIndex(col, row, dir, g);
        let key: number;
        if (nb >= 0) {
          const a = Math.min(idx, nb);
          const b = Math.max(idx, nb);
          key = a * count + b;
        } else {
          key = -(idx * 8 + dir + 1);
        }
        if (seen.has(key)) continue;
        seen.add(key);
        const c1 = (1 - dir + 6) % 6;
        const c2 = (2 - dir + 6) % 6;
        const y = hx ? (nb >= 0 ? Math.max(topY[idx], topY[nb]) : topY[idx]) + lift : 0;
        pushRibbon(verts,
          { x: cx0 + cornerX(c1), y, z: cz0 + cornerZ(c1) },
          { x: cx0 + cornerX(c2), y, z: cz0 + cornerZ(c2) },
          width, segs);
      }
    }
  } else {
    for (let idx = 0; idx < count; idx++) {
      let mask = field[idx];
      if (!mask) continue;
      const row = (idx / W) | 0;
      const col = idx - row * W;
      while (mask) {
        const bit = mask & -mask;
        const dir = 31 - Math.clz32(bit);
        mask ^= bit;
        const nb = neighborIndex(col, row, dir, g);
        if (nb < 0) continue;
        const a = Math.min(idx, nb);
        const b = Math.max(idx, nb);
        const key = a * count + b;
        if (seen.has(key)) continue;
        seen.add(key);

        const ny = (nb / W) | 0;
        const nx = nb - ny * W;
        const ax = hexWorldX(col, g, frame), az = hexWorldZ(col, row, g, frame);
        const bx = hexWorldX(nx, g, frame), bz = hexWorldZ(nx, ny, g, frame);
        const ya = hx ? topY[idx] + EDGE_LIFT + 0.012 : 0;
        const yb = hx ? topY[nb] + EDGE_LIFT + 0.012 : 0;
        const ym = hx ? Math.max(topY[idx], topY[nb]) + EDGE_LIFT + 0.012 : 0;
        const mid: Pt = { x: (ax + bx) / 2, y: ym, z: (az + bz) / 2 };
        pushRibbon(verts, { x: ax, y: ya, z: az }, mid, width, segs);
        pushRibbon(verts, mid, { x: bx, y: yb, z: bz }, width, segs);
      }
    }
  }

  if (!verts.length) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  return geometry;
}

/**
 * Builds one edge/network layer for the hex board as flat cartographic ribbons.
 * The geometry also keeps its per-vertex flat Y values (used to restore heights after terrain draping).
 */
export function buildEdgeLayer(bundle: Bundle, frame: GridFrame, layer: EdgeLayer): THREE.Mesh | null {
  const geometry = buildEdgeGeometry(bundle, frame, layer, { width: layer.width, hexHeights: true, segs: 1 });
  if (!geometry) return null;
  const material = new THREE.MeshBasicMaterial({
    color: new THREE.Color(layer.color),
    side: THREE.DoubleSide,
    toneMapped: false,
    depthWrite: true,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = `edge:${layer.id}`;
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  mesh.userData.flatGeometry = geometry;
  return mesh;
}
