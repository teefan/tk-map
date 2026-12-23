import * as THREE from 'three';
import type { Bundle, EdgeLayer } from './types';
import { hexWorldX, hexWorldZ, neighborIndex, type GridFrame } from './hexmath';

const DEG = Math.PI / 180;
const EDGE_LIFT = 0.03;

interface Pt { x: number; y: number; z: number }

function pushQuad(verts: number[], p1: Pt, p2: Pt, width: number): void {
  const dx = p2.x - p1.x;
  const dz = p2.z - p1.z;
  const len = Math.hypot(dx, dz);
  if (len < 1e-5) return;
  const hw = width / 2;
  const px = (-dz / len) * hw;
  const pz = (dx / len) * hw;
  // a, b at p1; d, c at p2
  const ax = p1.x + px, az = p1.z + pz;
  const bx = p1.x - px, bz = p1.z - pz;
  const cx = p2.x - px, cz = p2.z - pz;
  const dx2 = p2.x + px, dz2 = p2.z + pz;
  verts.push(
    ax, p1.y, az, bx, p1.y, bz, cx, p2.y, cz,
    ax, p1.y, az, cx, p2.y, cz, dx2, p2.y, dz2,
  );
}

/**
 * Builds one edge/network layer as flat cartographic ribbons:
 * - border: segments along the shared hex edges (undirected, deduplicated)
 * - road / river / trade: center → shared-edge midpoint → neighbor center (undirected)
 */
export function buildEdgeLayer(bundle: Bundle, frame: GridFrame, layer: EdgeLayer): THREE.Mesh | null {
  const g = bundle.manifest.grid;
  const W = bundle.width;
  const H = bundle.height;
  const count = bundle.count;
  const field = bundle[layer.edge];
  const topY = bundle.topY;
  const verts: number[] = [];
  const seen = new Set<number>();
  const cornerX = (k: number) => Math.cos(k * 60 * DEG);
  const cornerZ = (k: number) => -Math.sin(k * 60 * DEG);
  const width = layer.width;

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
        const y = (nb >= 0 ? Math.max(topY[idx], topY[nb]) : topY[idx]) + EDGE_LIFT;
        pushQuad(verts,
          { x: cx0 + cornerX(c1), y, z: cz0 + cornerZ(c1) },
          { x: cx0 + cornerX(c2), y, z: cz0 + cornerZ(c2) },
          width);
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
        const ya = topY[idx] + EDGE_LIFT + 0.012;
        const yb = topY[nb] + EDGE_LIFT + 0.012;
        const ym = Math.max(topY[idx], topY[nb]) + EDGE_LIFT + 0.012;
        const mid: Pt = { x: (ax + bx) / 2, y: ym, z: (az + bz) / 2 };
        pushQuad(verts, { x: ax, y: ya, z: az }, mid, width);
        pushQuad(verts, mid, { x: bx, y: yb, z: bz }, width);
      }
    }
  }

  if (!verts.length) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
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
  return mesh;
}
