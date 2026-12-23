import * as THREE from 'three';
import type { Bundle, PointsLayer } from './types';
import { NONE_U16 } from './types';
import { hexWorldX, hexWorldZ, type GridFrame } from './hexmath';
import type { LabelPoint } from './labels';

export interface PointsBuildResult {
  groups: Map<string, THREE.Object3D>;
  settlementPoints: LabelPoint[];
  aoiPoints: LabelPoint[];
}

/** Builds 3D marker pins for every `points` layer in the manifest. */
export function buildPoints(bundle: Bundle, frame: GridFrame, layers: PointsLayer[]): PointsBuildResult {
  const groups = new Map<string, THREE.Object3D>();
  const g = bundle.manifest.grid;
  const W = bundle.width;
  const settlementPoints: LabelPoint[] = [];
  const aoiPoints: LabelPoint[] = [];
  const dummy = new THREE.Object3D();
  const tmpColor = new THREE.Color();

  for (const layer of layers) {
    if (layer.source === 'settlements') {
      const count = bundle.settlements.length;
      if (!count) continue;
      const colorOf = (key: string) => layer.types.find((t) => t.key === key)?.color ?? '#f2c14e';
      const settlementColor = colorOf('settlement');
      const portColor = colorOf('port');
      const geometry = new THREE.ConeGeometry(0.26, 0.68, 5);
      const material = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.1 });
      const mesh = new THREE.InstancedMesh(geometry, material, count);
      for (let i = 0; i < count; i++) {
        const s = bundle.settlements[i];
        const idx = Math.min(bundle.count - 1, Math.max(0, s.row * W + s.col));
        const x = hexWorldX(s.col, g, frame);
        const z = hexWorldZ(s.col, s.row, g, frame);
        const scale = s.type === 'port' ? 0.7 : 1;
        dummy.position.set(x, bundle.topY[idx] + 0.34 * scale + 0.06, z);
        dummy.scale.set(scale, scale, scale);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        tmpColor.set(s.type === 'port' ? portColor : settlementColor);
        mesh.setColorAt(i, tmpColor);
        const rid = s.regionId >= 0 ? s.regionId : -1;
        settlementPoints.push({
          key: `s:${s.id}`,
          kind: s.type === 'port' ? 'port' : 'settlement',
          name: s.name, col: s.col, row: s.row, regionId: rid, hexCount: s.hexCount,
        });
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.frustumCulled = false;
      mesh.visible = layer.defaultVisible;
      groups.set(layer.id, mesh);
    } else {
      // aois
      const validAois = bundle.aois.filter((a) => a.centroid);
      if (!validAois.length) continue;
      const color = layer.types[0]?.color ?? '#3ddc97';
      const geometry = new THREE.OctahedronGeometry(0.21, 0);
      const material = new THREE.MeshStandardMaterial({ roughness: 0.45, metalness: 0.15, emissive: new THREE.Color(color), emissiveIntensity: 0.25 });
      const mesh = new THREE.InstancedMesh(geometry, material, validAois.length);
      tmpColor.set(color);
      validAois.forEach((a, i) => {
        const col = a.centroid!.col;
        const row = a.centroid!.row;
        const idx = Math.min(bundle.count - 1, Math.max(0, row * W + col));
        const x = hexWorldX(col, g, frame);
        const z = hexWorldZ(col, row, g, frame);
        dummy.position.set(x, bundle.topY[idx] + 0.3, z);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        mesh.setColorAt(i, tmpColor);
        const rid = bundle.region[idx];
        aoiPoints.push({
          key: `a:${a.key}`,
          kind: 'aoi',
          name: a.name,
          col, row,
          regionId: rid === NONE_U16 ? -1 : rid,
          hexCount: a.hexCount,
          description: a.description,
        });
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.frustumCulled = false;
      mesh.visible = layer.defaultVisible;
      groups.set(layer.id, mesh);
    }
  }
  return { groups, settlementPoints, aoiPoints };
}
