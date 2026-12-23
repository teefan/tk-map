import * as THREE from 'three';
import type { Bundle, PointsLayer } from './types';
import { NONE_U16 } from './types';
import { hexWorldX, hexWorldZ, gridToWorldX, gridToWorldZ, type GridFrame } from './hexmath';
import { cellDisplayY } from './elevation';
import type { LabelPoint } from './labels';

export interface PointItem {
  col: number;
  row: number;
  scale: number;
  lift: number;
}

export interface PointGroup {
  mesh: THREE.InstancedMesh;
  items: PointItem[];
}

export interface PointsBuildResult {
  groups: Map<string, PointGroup>;
  settlementPoints: LabelPoint[];
  aoiPoints: LabelPoint[];
  characterPoints: LabelPoint[];
}

/** Places every instance of a points layer for the active map mode ('hex' board or 'terrain'). */
export function placePointGroup(
  group: PointGroup,
  bundle: Bundle,
  frame: GridFrame,
  mode: 'hex' | 'terrain',
): void {
  const g = bundle.manifest.grid;
  const W = bundle.width;
  const dummy = new THREE.Object3D();
  const { mesh, items } = group;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    let y: number;
    if (mode === 'terrain') {
      dummy.position.set(gridToWorldX(it.col + 0.5, g), 0, gridToWorldZ(it.row + 0.5, g));
      y = cellDisplayY(bundle, it.col, it.row) + it.lift;
    } else {
      const idx = Math.min(bundle.count - 1, Math.max(0, it.row * W + it.col));
      dummy.position.set(hexWorldX(it.col, g, frame), 0, hexWorldZ(it.col, it.row, g, frame));
      y = bundle.topY[idx] + it.lift;
    }
    dummy.position.y = y;
    dummy.scale.setScalar(it.scale);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  }
  mesh.instanceMatrix.needsUpdate = true;
}

/** Builds 3D marker pins for every `points` layer in the manifest. */
export function buildPoints(bundle: Bundle, frame: GridFrame, layers: PointsLayer[]): PointsBuildResult {
  const groups = new Map<string, PointGroup>();
  const settlementPoints: LabelPoint[] = [];
  const aoiPoints: LabelPoint[] = [];
  const characterPoints: LabelPoint[] = [];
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
      const items: PointItem[] = [];
      for (let i = 0; i < count; i++) {
        const s = bundle.settlements[i];
        const rid = s.regionId >= 0 ? s.regionId : -1;
        const scale = s.type === 'port' ? 0.7 : 1;
        items.push({ col: s.col, row: s.row, scale, lift: 0.34 * scale + 0.06 });
        tmpColor.set(s.type === 'port' ? portColor : settlementColor);
        mesh.setColorAt(i, tmpColor);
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
      const group: PointGroup = { mesh, items };
      placePointGroup(group, bundle, frame, 'hex');
      groups.set(layer.id, group);
    } else if (layer.source === 'characters') {
      const chars = bundle.characters ?? [];
      if (!chars.length) continue;
      const geometry = new THREE.OctahedronGeometry(0.2, 0);
      const material = new THREE.MeshStandardMaterial({ roughness: 0.4, metalness: 0.15 });
      const mesh = new THREE.InstancedMesh(geometry, material, chars.length);
      const items: PointItem[] = [];
      for (let i = 0; i < chars.length; i++) {
        const c = chars[i];
        items.push({ col: c.col, row: c.row, scale: 1, lift: 0.36 });
        tmpColor.set(c.colour || '#f2c14e');
        mesh.setColorAt(i, tmpColor);
        characterPoints.push({
          key: `c:${c.id}`,
          kind: 'character',
          name: c.name,
          subtitle: `${c.factionName} · ${c.role}${c.element ? ` · ${c.element}` : ''}`,
          color: c.colour,
          characterId: c.id,
          col: c.col, row: c.row,
          regionId: c.regionId,
          hexCount: 1,
        });
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.frustumCulled = false;
      mesh.visible = layer.defaultVisible;
      const group: PointGroup = { mesh, items };
      placePointGroup(group, bundle, frame, 'hex');
      groups.set(layer.id, group);
    } else {
      // aois
      const validAois = bundle.aois.filter((a) => a.centroid);
      if (!validAois.length) continue;
      const color = layer.types[0]?.color ?? '#3ddc97';
      const geometry = new THREE.OctahedronGeometry(0.21, 0);
      const material = new THREE.MeshStandardMaterial({ roughness: 0.45, metalness: 0.15, emissive: new THREE.Color(color), emissiveIntensity: 0.25 });
      const mesh = new THREE.InstancedMesh(geometry, material, validAois.length);
      const items: PointItem[] = [];
      tmpColor.set(color);
      validAois.forEach((a, i) => {
        const col = a.centroid!.col;
        const row = a.centroid!.row;
        const idx = Math.min(bundle.count - 1, Math.max(0, row * bundle.width + col));
        items.push({ col, row, scale: 1, lift: 0.3 });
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
      const group: PointGroup = { mesh, items };
      placePointGroup(group, bundle, frame, 'hex');
      groups.set(layer.id, group);
    }
  }
  return { groups, settlementPoints, aoiPoints, characterPoints };
}
