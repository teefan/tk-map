import * as THREE from 'three';

export type LabelKind = 'settlement' | 'port' | 'aoi' | 'character';

export interface LabelPoint {
  key: string;
  kind: LabelKind;
  name: string;
  col: number;
  row: number;
  regionId: number;
  hexCount: number;
  description?: string;
  /** Optional sub-label shown in the tooltip (characters: faction · role). */
  subtitle?: string;
  /** Optional accent colour (characters: faction colour). */
  color?: string;
  /** Character id for character labels. */
  characterId?: number;
}

interface LabelItem {
  el: HTMLButtonElement;
  point: LabelPoint;
  kind: LabelKind;
  priority: number;
  width: number;
  height: number;
  visible: boolean;
}

export type LabelWorldPos = (p: LabelPoint) => { x: number; y: number; z: number } | null;

/**
 * HTML labels over the 3D canvas. Rendered every frame the camera changes:
 * projected to screen, sorted by importance, collision-culled against already placed boxes.
 */
export class LabelLayer {
  private container: HTMLElement;
  private items: LabelItem[] = [];
  private kindsVisible = { settlement: true, port: true, aoi: true, character: true };
  private selectedKey: string | null = null;
  private readonly v = new THREE.Vector3();

  constructor(
    container: HTMLElement,
    settlementPoints: LabelPoint[],
    aoiPoints: LabelPoint[],
    onPick: (p: LabelPoint) => void,
    characterPoints: LabelPoint[] = [],
  ) {
    this.container = container;
    // AOI names repeat a lot ("The Great Wall" x15) — label only the largest area per name.
    const seenAoi = new Set<string>();
    const aoiLabels = [...aoiPoints]
      .sort((a, b) => b.hexCount - a.hexCount)
      .filter((a) => {
        if (seenAoi.has(a.name)) return false;
        seenAoi.add(a.name);
        return true;
      });

    for (const p of [...settlementPoints, ...aoiLabels, ...characterPoints]) {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = `map-label${p.kind === 'aoi' ? ' aoi' : p.kind === 'port' ? ' port' : p.kind === 'character' ? ' character' : ''}`;
      el.textContent = p.name;
      el.title = p.kind === 'aoi' && p.description
        ? `${p.name} — ${p.description}`
        : p.kind === 'character' && p.subtitle ? `${p.name} — ${p.subtitle}` : p.name;
      if (p.kind === 'character' && p.color) el.style.setProperty('--char-color', p.color);
      el.style.display = 'none';
      el.style.transform = 'translate(-9999px,-9999px)';
      el.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        onPick(p);
      });
      container.appendChild(el);
      const priority = p.kind === 'settlement' ? 300 + Math.min(p.hexCount, 40)
        : p.kind === 'aoi' ? 200 + Math.min(p.hexCount, 40)
          : p.kind === 'character' ? 150 : 100 + Math.min(p.hexCount, 10);
      this.items.push({ el, point: p, kind: p.kind, priority, width: 0, height: 0, visible: false });
    }
  }

  setGroupVisible(source: 'settlements' | 'aois' | 'characters', visible: boolean): void {
    if (source === 'settlements') {
      this.kindsVisible.settlement = visible;
      this.kindsVisible.port = visible;
    } else if (source === 'characters') {
      this.kindsVisible.character = visible;
    } else {
      this.kindsVisible.aoi = visible;
    }
  }

  setSelected(key: string | null): void {
    if (key === this.selectedKey) return;
    for (const it of this.items) {
      it.el.classList.toggle('selected', it.point.key === key);
    }
    this.selectedKey = key;
  }

  private hide(it: LabelItem): void {
    // Always force display:none: a label being measured for the first time may have been
    // switched to display:block before it collided (it.visible is still false then).
    it.el.style.display = 'none';
    it.visible = false;
  }

  update(camera: THREE.Camera, viewW: number, viewH: number, worldPos: LabelWorldPos, showPorts: boolean): void {
    interface Cand { it: LabelItem; x: number; y: number; prio: number }
    const cands: Cand[] = [];
    const v = this.v;

    for (const it of this.items) {
      const kindOn = it.kind === 'port' ? showPorts && this.kindsVisible.port : this.kindsVisible[it.kind];
      if (!kindOn) { this.hide(it); continue; }
      const wp = worldPos(it.point);
      if (!wp) { this.hide(it); continue; }
      v.set(wp.x, wp.y, wp.z).project(camera);
      if (v.z < -1 || v.z > 1) { this.hide(it); continue; }
      const x = (v.x * 0.5 + 0.5) * viewW;
      const y = (-v.y * 0.5 + 0.5) * viewH;
      if (x < -30 || x > viewW + 30 || y < 0 || y > viewH + 20) { this.hide(it); continue; }
      const prio = it.priority + (it.point.key === this.selectedKey ? 1000 : 0);
      cands.push({ it, x, y, prio });
    }

    cands.sort((a, b) => b.prio - a.prio);
    const placed: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];

    for (const c of cands) {
      const it = c.it;
      if (!it.width || !it.height) {
        it.el.style.display = 'block';
        it.el.style.transform = 'translate(-9999px,-9999px)';
        it.width = (it.el.offsetWidth || 60) + 6;
        it.height = (it.el.offsetHeight || 18) + 3;
      }
      const lx = c.x;
      const ly = c.y - 12;
      const rect = { x1: lx - it.width / 2 + 3, y1: ly - it.height, x2: lx + it.width / 2 + 3, y2: ly };
      let collides = false;
      for (const p of placed) {
        if (!(rect.x2 < p.x1 || rect.x1 > p.x2 || rect.y2 < p.y1 || rect.y1 > p.y2)) { collides = true; break; }
      }
      if (collides) { this.hide(it); continue; }
      placed.push(rect);
      it.el.style.transform = `translate(${Math.round(rect.x1)}px, ${Math.round(rect.y1)}px)`;
      if (!it.visible) { it.el.style.display = 'block'; it.visible = true; }
    }
  }
}
