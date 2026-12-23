import type { Bundle, PaletteEntry, ViewMode } from './types';
import { hexWorldX, hexWorldZ, rectSize, rectWorldX, rectWorldZ, type GridFrame } from './hexmath';

function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})/i.exec(hex.trim());
  if (!m) return [90, 100, 115];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export interface MiniCorner { x: number; z: number }

/** Overview minimap painted straight from the hex data (current base palette) + camera footprint & target. */
export class Minimap {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private bundle: Bundle;
  private frame: GridFrame;
  private base: HTMLCanvasElement;
  private baseCtx: CanvasRenderingContext2D;
  private palette: PaletteEntry[] = [];
  private field: 'ground' | 'climate' | 'attrition';

  constructor(canvas: HTMLCanvasElement, bundle: Bundle, frame: GridFrame) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.bundle = bundle;
    this.frame = frame;
    this.base = document.createElement('canvas');
    this.base.width = bundle.width;
    this.base.height = bundle.height;
    this.baseCtx = this.base.getContext('2d')!;
    const first = bundle.manifest.layers.find((l) => l.kind === 'hex-categorical');
    this.field = first && first.kind === 'hex-categorical' ? first.field : 'ground';
  }

  setBase(field: 'ground' | 'climate' | 'attrition', palette: PaletteEntry[]): void {
    this.field = field;
    this.palette = palette;
    this.rebuildBase();
  }

  private rebuildBase(): void {
    const W = this.bundle.width, H = this.bundle.height;
    const img = this.baseCtx.createImageData(W, H);
    const data = img.data;
    const lut: Array<[number, number, number]> = new Array(256);
    for (let i = 0; i < 256; i++) lut[i] = [36, 46, 60];
    for (const p of this.palette) if (p.value >= 0 && p.value < 256) lut[p.value] = hexToRgb(p.color);
    const values = this.bundle[this.field];
    for (let i = 0; i < this.bundle.count; i++) {
      const row = (i / W) | 0;
      const col = i - row * W;
      const y = H - 1 - row;
      const o = (y * W + col) * 4;
      const c = lut[values[i]];
      data[o] = c[0]; data[o + 1] = c[1]; data[o + 2] = c[2]; data[o + 3] = 255;
    }
    this.baseCtx.putImageData(img, 0, 0);
  }

  worldToMini(x: number, z: number, mode: ViewMode): [number, number] {
    const cw = this.canvas.width, ch = this.canvas.height;
    let u: number, v: number;
    if (mode === 'paper') {
      const { w, h } = rectSize(this.bundle.manifest.grid);
      u = x / w + 0.5;
      v = z / h + 0.5;
    } else {
      const g = this.bundle.manifest.grid;
      const colF = (x + this.frame.cx) / g.colSpacing;
      const rowF = (-z + this.frame.cy) / g.rowSpacing;
      u = colF / (g.width - 1);
      v = 1 - rowF / (g.height - 1);
    }
    return [u * cw, v * ch];
  }

  miniToWorld(px: number, py: number, mode: ViewMode): { x: number; z: number } {
    const cw = this.canvas.width, ch = this.canvas.height;
    const u = px / cw, v = py / ch;
    const g = this.bundle.manifest.grid;
    if (mode === 'paper') {
      const { w, h } = rectSize(g);
      return { x: (u - 0.5) * w, z: (v - 0.5) * h };
    }
    const colF = u * (g.width - 1);
    const rowF = (1 - v) * (g.height - 1);
    return { x: colF * g.colSpacing - this.frame.cx, z: -(rowF * g.rowSpacing - this.frame.cy) };
  }

  draw(
    mode: ViewMode,
    target: { x: number; z: number },
    corners: Array<MiniCorner | null>,
    selectedRegionCentroid: { col: number; row: number } | null,
  ): void {
    const ctx = this.ctx, cw = this.canvas.width, ch = this.canvas.height;
    ctx.clearRect(0, 0, cw, ch);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.base, 0, 0, cw, ch);

    if (selectedRegionCentroid) {
      const g = this.bundle.manifest.grid;
      const sx = mode === 'paper' ? rectWorldX(selectedRegionCentroid.col, g) : hexWorldX(selectedRegionCentroid.col, g, this.frame);
      const sz = mode === 'paper' ? rectWorldZ(selectedRegionCentroid.row, g) : hexWorldZ(selectedRegionCentroid.col, selectedRegionCentroid.row, g, this.frame);
      const [px, py] = this.worldToMini(sx, sz, mode);
      ctx.beginPath();
      ctx.arc(px, py, 3.4, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
    }

    if (corners.length === 4 && corners.every((c) => c !== null)) {
      ctx.beginPath();
      corners.forEach((c, i) => {
        const [x, y] = this.worldToMini(c!.x, c!.z, mode);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.closePath();
      ctx.fillStyle = 'rgba(255,255,255,0.07)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.66)';
      ctx.lineWidth = 1.7;
      ctx.stroke();
    }

    const [tx, ty] = this.worldToMini(target.x, target.z, mode);
    ctx.strokeStyle = '#f2c14e';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(tx, ty, 4.2, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(242,193,78,0.65)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(tx - 8, ty); ctx.lineTo(tx + 8, ty);
    ctx.moveTo(tx, ty - 8); ctx.lineTo(tx, ty + 8);
    ctx.stroke();
  }
}
