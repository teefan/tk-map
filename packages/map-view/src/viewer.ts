import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Bundle, CategoricalField, CategoricalLayer, LayerDef, PointsLayer, RegionInfo, ViewMode } from './types';
import { NONE_U16 } from './types';
import {
  hexWorldX, hexWorldZ, makeFrame, rectSize, rectToHexIndex, rectWorldX, rectWorldZ,
  worldToGridX, worldToGridZ, worldToHexIndex, type GridFrame,
} from './hexmath';
import { HexBoard } from './hexboard';
import { buildEdgeGeometry, buildEdgeLayer } from './edges';
import { buildPoints, placePointGroup, type PointGroup } from './points';
import {
  applyTerrainSurfaceMaterials, loadTerrain, setTerrainColors, setTerrainSeason,
  setTerrainNormalMaps as applyTerrainNormalMaps, setTerrainDetail as applyTerrainDetail,
  type TerrainLayer, type TerrainSurface,
} from './terrain';
import { cellDisplayY, cellHeightWorld, gridDisplayY, hasElevation } from './elevation';
import { loadVegetation, setVegetationSeason, type VegetationLayer } from './vegetation';
import { loadSettlements3d, type Settlements3dLayer } from './settlements3d';

/** Vegetation scatter is only drawn when zoomed in closer than this camera distance (viewer units). */
const VEGETATION_MAX_DISTANCE = 1500;

/** 3D settlement models are drawn when the camera is closer than this distance (viewer units). */
const SETTLEMENTS3D_MAX_DISTANCE = 1800;
import { LabelLayer, type LabelPoint } from './labels';
import { Minimap, type MiniCorner } from './minimap';

const EDGE_DRAPE_LIFT = 0.055;

export interface HoverInfo {
  hexIndex: number;
  regionId: number;
  region?: RegionInfo;
  groundLabel: string;
  climateLabel: string;
  col: number;
  row: number;
  /** Terrain elevation at this hex in world height units (when the bundle has an elevation raster). */
  elevation?: number;
  /** Starting faction owning this hex's region (when the bundle has startpos enrichment). */
  factionName?: string;
  factionColour?: string;
  clientX: number;
  clientY: number;
}

export interface Selection {
  regionId: number;
  hexIndex: number;
  /** Selected historical character (startpos enrichment). */
  characterId?: number;
}

export interface ViewerCallbacks {
  onHover: (info: HoverInfo | null) => void;
  onSelect: (sel: Selection | null) => void;
  onModeChange?: (mode: ViewMode) => void;
  /** Busy overlay while lazily loading heavy data (e.g. 3D terrain); text=null hides it. */
  onBusy?: (text: string | null) => void;
}

export interface ViewerInit {
  canvas: HTMLCanvasElement;
  stage: HTMLElement;
  labelsEl: HTMLElement;
  minimapCanvas: HTMLCanvasElement;
  bundle: Bundle;
  callbacks: ViewerCallbacks;
}

/**
 * three.js map renderer. Everything it draws comes from the MapBundle + manifest:
 *  - instanced hex prisms coloured by the active categorical layer
 *  - ribbon edge/network layers (borders, roads, rivers, trade routes)
 *  - point pins (settlements/ports, AOIs) + collision-culled HTML labels
 *  - optional "paper map" raster plane
 *  - minimap, hover tooltip + analytic hex picking
 */
export class MapViewer {
  readonly bundle: Bundle;
  private readonly grid: Bundle['manifest']['grid'];
  private readonly frame: GridFrame;
  private readonly opts: ViewerInit;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;

  private readonly board: HexBoard;
  private readonly edgeMeshes = new Map<string, THREE.Mesh>();
  private readonly pointGroups = new Map<string, PointGroup>();
  private readonly layerDefs = new Map<string, LayerDef>();
  private readonly layerVisible = new Map<string, boolean>();
  private baseLayer: CategoricalLayer;
  private readonly labelMaps: Record<CategoricalField, Map<number, string>>;

  private paperMesh: THREE.Mesh | null = null;
  private terrain: TerrainLayer | null = null;
  private terrainPromise: Promise<void> | null = null;
  private terrainSurface: TerrainSurface = 'colors';
  private season: string;
  private normalMapsEnabled = true;
  private detailEnabled = true;
  private vegetation: VegetationLayer | null = null;
  private settlements3d: Settlements3dLayer | null = null;
  private readonly hasTerrain: boolean;
  private readonly hasElevation: boolean;
  private readonly gapColour: THREE.Color;
  private mode: ViewMode = 'hex';
  private selectedRegion = -1;
  private selectedHex = -1;
  private selectedCharacterId = -1;

  private readonly labels: LabelLayer;
  private readonly minimap: Minimap;
  private readonly settlementPoints: LabelPoint[];
  private readonly aoiPoints: LabelPoint[];
  private readonly characterPoints: LabelPoint[];

  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private pointer: { x: number; y: number } | null = null;
  private pointerDirty = false;
  private downInfo: { x: number; y: number; t: number } | null = null;
  private hoverIndex = -1;

  private tween: {
    t0: number; dur: number;
    fromPos: THREE.Vector3; toPos: THREE.Vector3;
    fromTarget: THREE.Vector3; toTarget: THREE.Vector3;
  } | null = null;

  private needsOverlay = true;
  private viewW = 1;
  private viewH = 1;

  constructor(init: ViewerInit) {
    this.opts = init;
    this.bundle = init.bundle;
    this.grid = init.bundle.manifest.grid;
    this.frame = makeFrame(this.grid);
    const m = init.bundle.manifest;
    this.hasTerrain = Boolean(m.terrain);
    this.terrainSurface = m.terrain?.textures ? 'textured' : 'colors';
    this.season = m.terrain?.textures?.snow?.defaultSeason ?? 'default';
    this.hasElevation = hasElevation(init.bundle);
    this.gapColour = new THREE.Color(m.terrain?.render.gapColour ?? '#143a57');

    // ----- renderer / scene / camera
    this.renderer = new THREE.WebGLRenderer({ canvas: init.canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(40, 1, 2, 16000);

    const hemi = new THREE.HemisphereLight(0xcfe4ff, 0x18222e, 1.15);
    const sun = new THREE.DirectionalLight(0xfff1d6, 2.15);
    sun.position.set(-420, 820, 380);
    this.scene.add(hemi, sun, sun.target);

    this.controls = new OrbitControls(this.camera, init.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.085;
    this.controls.screenSpacePanning = false;
    this.controls.minDistance = 25;
    this.controls.maxDistance = 3400;
    this.controls.minPolarAngle = 0.0001;
    this.controls.maxPolarAngle = 1.48;
    this.controls.rotateSpeed = 0.55;
    this.controls.zoomSpeed = 0.85;
    this.controls.panSpeed = 0.9;
    this.controls.addEventListener('change', () => { this.needsOverlay = true; });

    // ----- layers from the manifest
    this.board = new HexBoard(init.bundle, this.frame);
    this.scene.add(this.board.mesh);

    for (const def of m.layers) {
      this.layerDefs.set(def.id, def);
      this.layerVisible.set(def.id, def.defaultVisible);
      if (def.kind === 'hex-edge') {
        const mesh = buildEdgeLayer(init.bundle, this.frame, def);
        if (mesh) {
          mesh.visible = def.defaultVisible;
          this.edgeMeshes.set(def.id, mesh);
          this.scene.add(mesh);
        }
      }
    }
    const pointLayers = m.layers.filter((l): l is PointsLayer => l.kind === 'points');
    const pts = buildPoints(init.bundle, this.frame, pointLayers);
    for (const [id, g] of pts.groups) {
      this.pointGroups.set(id, g);
      this.scene.add(g.mesh);
    }
    this.settlementPoints = pts.settlementPoints;
    this.aoiPoints = pts.aoiPoints;
    this.characterPoints = pts.characterPoints;

    const categorical = m.layers.filter((l): l is CategoricalLayer => l.kind === 'hex-categorical');
    this.baseLayer = categorical.find((l) => l.defaultVisible) ?? categorical[0];
    this.labelMaps = { ground: new Map(), climate: new Map(), attrition: new Map(), faction: new Map() };
    for (const layer of categorical) {
      const map = new Map<number, string>();
      for (const p of layer.palette) map.set(p.value, p.label);
      this.labelMaps[layer.field] = map;
    }
    this.board.updateColors(this.baseLayer.field, this.baseLayer.palette, -1);

    // ----- labels + minimap
    this.labels = new LabelLayer(init.labelsEl, this.settlementPoints, this.aoiPoints, (p) => this.onLabelPick(p), this.characterPoints);
    for (const def of pointLayers) {
      if (!def.defaultVisible) this.labels.setGroupVisible(def.source, false);
    }
    this.minimap = new Minimap(init.minimapCanvas, init.bundle, this.frame);
    this.minimap.setBase(this.baseLayer.field, this.baseLayer.palette);

    // ----- events, sizing, camera
    this.bindEvents(init.canvas, init.minimapCanvas);
    new ResizeObserver(() => this.resize()).observe(init.stage);
    this.resize();
    this.resetView(false);
    this.renderer.setAnimationLoop((now) => this.frameTick(now));
  }

  // ------------------------------------------------------------------ setup helpers

  private bindEvents(canvas: HTMLCanvasElement, mini: HTMLCanvasElement): void {
    canvas.addEventListener('pointermove', (e) => {
      this.pointer = { x: e.clientX, y: e.clientY };
      this.pointerDirty = true;
    });
    canvas.addEventListener('pointerleave', () => {
      this.pointer = null;
      this.pointerDirty = false;
      this.hoverIndex = -1;
      this.opts.callbacks.onHover(null);
    });
    canvas.addEventListener('pointerdown', (e) => {
      this.cancelTween();
      if (e.button === 0) this.downInfo = { x: e.clientX, y: e.clientY, t: performance.now() };
      this.opts.callbacks.onHover(null);
    });
    canvas.addEventListener('pointerup', (e) => {
      const d = this.downInfo;
      this.downInfo = null;
      if (e.button !== 0 || !d) return;
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5 && performance.now() - d.t < 600) {
        const idx = this.groundHexAt(e.clientX, e.clientY);
        if (idx >= 0) this.selectHex(idx);
      }
      this.pointerDirty = true;
    });

    // minimap drag-to-jump
    let dragging = false;
    const jump = (e: PointerEvent) => {
      const r = mini.getBoundingClientRect();
      const px = ((e.clientX - r.left) / r.width) * mini.width;
      const py = ((e.clientY - r.top) / r.height) * mini.height;
      const w = this.minimap.miniToWorld(px, py, this.mode);
      this.moveTarget(w.x, w.z);
    };
    mini.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      dragging = true;
      this.cancelTween();
      try { mini.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      jump(e);
    });
    mini.addEventListener('pointermove', (e) => { if (dragging) jump(e); });
    const endDrag = (e: PointerEvent) => {
      dragging = false;
      try { mini.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    };
    mini.addEventListener('pointerup', endDrag);
    mini.addEventListener('pointercancel', endDrag);
  }

  private resize(): void {
    const stage = this.opts.stage;
    const w = stage.clientWidth, h = stage.clientHeight;
    if (!w || !h) return;
    this.viewW = w;
    this.viewH = h;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.needsOverlay = true;
  }

  /** Loads the optional illustrated "paper map" raster into a plane at the map's world rect. */
  async initRaster(): Promise<void> {
    const rel = this.bundle.manifest.raster?.overlay;
    if (!rel) return;
    try {
      const base = new URL(this.bundle.baseUrl, window.location.href);
      const tex = await new THREE.TextureLoader().loadAsync(new URL(rel, base).href);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
      const { w, h } = rectSize(this.grid);
      const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h),
        new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }),
      );
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.y = -0.02;
      mesh.visible = this.mode === 'paper';
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.scene.add(mesh);
      this.paperMesh = mesh;
      this.needsOverlay = true;
    } catch (e) {
      console.warn('Could not load the paper-map raster:', e);
    }
  }

  // ------------------------------------------------------------------ public API

  setBaseStyle(id: string): void {
    const def = this.layerDefs.get(id);
    if (!def || def.kind !== 'hex-categorical') return;
    this.baseLayer = def;
    this.board.updateColors(def.field, def.palette, this.selectedRegion);
    this.minimap.setBase(def.field, def.palette);
    if (this.terrain) setTerrainColors(this.terrain, this.bundle, def.field, def.palette, this.selectedRegion, this.terrainSurface);
    this.needsOverlay = true;
  }

  /** Switches the Terrain 3D land surface between game textures and layer colours. */
  setTerrainSurface(surface: TerrainSurface): void {
    if (surface === 'textured' && !this.bundle.manifest.terrain?.textures) return;
    this.terrainSurface = surface;
    if (this.terrain) {
      applyTerrainSurfaceMaterials(this.terrain, surface);
      this.updateTerrainColors();
    }
    this.needsOverlay = true;
  }

  private updateTerrainColors(): void {
    if (this.terrain) setTerrainColors(this.terrain, this.bundle, this.baseLayer.field, this.baseLayer.palette, this.selectedRegion, this.terrainSurface);
  }

  /** Seasonal snow masks + seasonal vegetation textures. */
  setSeason(seasonId: string): void {
    this.season = seasonId;
    if (this.terrain) this.season = setTerrainSeason(this.terrain, seasonId);
    if (this.vegetation) setVegetationSeason(this.vegetation, this.season);
    this.needsOverlay = true;
  }

  /** Packed normal + roughness + occlusion material maps on the textured land. */
  setNormalMaps(enabled: boolean): void {
    this.normalMapsEnabled = enabled;
    if (this.terrain) applyTerrainNormalMaps(this.terrain, enabled);
    this.needsOverlay = true;
  }

  /** Macro-detail overlay on the textured land. */
  setDetail(enabled: boolean): void {
    this.detailEnabled = enabled;
    if (this.terrain) applyTerrainDetail(this.terrain, enabled);
    this.needsOverlay = true;
  }

  setLayerVisible(id: string, visible: boolean): void {
    const def = this.layerDefs.get(id);
    if (!def) return;
    this.layerVisible.set(id, visible);
    const on3d = this.mode === 'hex' || this.mode === 'terrain';
    const edge = this.edgeMeshes.get(id);
    if (edge) edge.visible = visible && on3d;
    const pins = this.pointGroups.get(id);
    if (pins) pins.mesh.visible = visible && on3d;
    if (def.kind === 'points') this.labels.setGroupVisible(def.source, visible);
    if (def.kind === 'vegetation') this.updateVegetationVisibility();
    if (def.kind === 'settlements3d') this.updateSettlements3dVisibility();
    this.needsOverlay = true;
  }

  private updateVegetationVisibility(): void {
    if (!this.vegetation) return;
    this.vegetation.group.visible =
      this.mode === 'terrain' &&
      (this.layerVisible.get('vegetation') ?? true) &&
      this.controls.getDistance() < VEGETATION_MAX_DISTANCE;
  }

  private updateSettlements3dVisibility(): void {
    if (!this.settlements3d) return;
    this.settlements3d.group.visible =
      this.mode === 'terrain' &&
      (this.layerVisible.get('settlements3d') ?? true) &&
      this.controls.getDistance() < SETTLEMENTS3D_MAX_DISTANCE;
  }

  setMode(mode: ViewMode): void {
    if (mode === this.mode) return;
    if (mode === 'paper' && !this.paperMesh) return;
    if (mode === 'terrain') {
      if (!this.hasTerrain) return;
      if (this.terrain) { this.switchMode('terrain'); return; }
      if (this.terrainPromise) return;
      this.terrainPromise = (async () => {
        try {
          this.opts.callbacks.onBusy?.('Loading 3D terrain…');
          await new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)));
          const anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
          const [layer, veg, settles] = await Promise.all([
            loadTerrain(this.bundle, { anisotropy }),
            this.bundle.manifest.vegetation ? loadVegetation(this.bundle, anisotropy) : Promise.resolve(null),
            this.bundle.manifest.settlements3d ? loadSettlements3d(this.bundle, anisotropy) : Promise.resolve(null),
          ]);
          applyTerrainSurfaceMaterials(layer, this.terrainSurface);
          setTerrainColors(layer, this.bundle, this.baseLayer.field, this.baseLayer.palette, this.selectedRegion, this.terrainSurface);
          applyTerrainNormalMaps(layer, this.normalMapsEnabled);
          applyTerrainDetail(layer, this.detailEnabled);
          this.season = setTerrainSeason(layer, this.season);
          layer.group.visible = false;
          this.scene.add(layer.group);
          this.terrain = layer;
          if (veg) {
            setVegetationSeason(veg, this.season);
            veg.group.visible = false;
            this.scene.add(veg.group);
            this.vegetation = veg;
          }
          if (settles) {
            settles.group.visible = false;
            this.scene.add(settles.group);
            this.settlements3d = settles;
          }
          this.buildTerrainEdges();
          this.terrainPromise = null;
          this.switchMode('terrain');
        } catch (e) {
          console.error(e);
          this.terrainPromise = null;
          const msg = (e as Error).message ?? String(e);
          this.opts.callbacks.onBusy?.(`Could not load 3D terrain: ${msg}`);
        }
      })();
      return;
    }
    this.switchMode(mode);
  }

  private switchMode(mode: ViewMode): void {
    this.mode = mode;
    this.applyModeVisibility();
    this.opts.callbacks.onModeChange?.(mode);
    this.opts.callbacks.onBusy?.(null);
    this.needsOverlay = true;
  }

  /** Builds the wider, subdivided ribbon geometries draped onto the 3D terrain (lazy, on first terrain load). */
  private buildTerrainEdges(): void {
    for (const [id, mesh] of this.edgeMeshes) {
      if (mesh.userData.terrainGeometry) continue;
      const def = this.layerDefs.get(id);
      if (!def || def.kind !== 'hex-edge') continue;
      const geo = buildEdgeGeometry(this.bundle, this.frame, def, {
        width: def.widthTerrain ?? def.width * 3,
        hexHeights: false,
        segs: 2,
      });
      if (geo) mesh.userData.terrainGeometry = geo;
    }
  }

  private applyModeVisibility(): void {
    const hex = this.mode === 'hex';
    const terrain = this.mode === 'terrain';
    const on3d = hex || terrain;
    this.board.mesh.visible = hex;
    for (const [id, mesh] of this.edgeMeshes) {
      mesh.visible = on3d && (this.layerVisible.get(id) ?? true);
      if (terrain && mesh.userData.terrainGeometry) mesh.geometry = mesh.userData.terrainGeometry;
      else if (mesh.userData.flatGeometry) mesh.geometry = mesh.userData.flatGeometry;
    }
    for (const [id, g] of this.pointGroups) g.mesh.visible = on3d && (this.layerVisible.get(id) ?? true);
    if (this.terrain) this.terrain.group.visible = terrain;
    this.updateVegetationVisibility();
    this.updateSettlements3dVisibility();
    if (this.paperMesh) this.paperMesh.visible = this.mode === 'paper';
    if (terrain) this.renderer.setClearColor(this.gapColour, 1);
    else this.renderer.setClearColor(0x000000, 0);
    if (terrain) {
      this.drapeEdges();
      for (const g of this.pointGroups.values()) placePointGroup(g, this.bundle, this.frame, 'terrain');
    } else if (hex) {
      for (const g of this.pointGroups.values()) placePointGroup(g, this.bundle, this.frame, 'hex');
    }
  }

  /** Drapes edge/network ribbons onto the terrain heightfield. */
  private drapeEdges(): void {
    if (!this.hasElevation) return;
    for (const mesh of this.edgeMeshes.values()) {
      const geo = mesh.userData.terrainGeometry as THREE.BufferGeometry | undefined;
      const attr = geo?.getAttribute('position') as THREE.BufferAttribute | undefined;
      if (!attr) continue;
      const arr = attr.array as Float32Array;
      for (let i = 0; i < arr.length; i += 3) {
        const u = worldToGridX(arr[i], this.grid);
        const v = worldToGridZ(arr[i + 2], this.grid);
        arr[i + 1] = gridDisplayY(this.bundle, u, v) + EDGE_DRAPE_LIFT;
      }
      attr.needsUpdate = true;
    }
  }

  selectHex(hexIndex: number, labelKey: string | null = null): void {
    if (hexIndex < 0 || hexIndex >= this.bundle.count) return;
    const rid = this.bundle.region[hexIndex];
    this.selectedHex = hexIndex;
    this.selectedRegion = rid === NONE_U16 ? -1 : rid;
    this.selectedCharacterId = -1;
    this.board.updateColors(this.baseLayer.field, this.baseLayer.palette, this.selectedRegion);
    this.updateTerrainColors();
    this.labels.setSelected(labelKey);
    this.needsOverlay = true;
    this.opts.callbacks.onSelect({ regionId: this.selectedRegion, hexIndex });
  }

  selectRegion(regionId: number | null, labelKey: string | null = null): void {
    if (regionId == null || regionId < 0 || regionId >= this.bundle.regions.length) {
      this.selectedRegion = -1;
      this.selectedHex = -1;
      this.selectedCharacterId = -1;
      this.labels.setSelected(null);
      this.board.updateColors(this.baseLayer.field, this.baseLayer.palette, -1);
      this.updateTerrainColors();
      this.needsOverlay = true;
      this.opts.callbacks.onSelect(null);
      return;
    }
    this.selectedRegion = regionId;
    this.selectedHex = -1;
    this.selectedCharacterId = -1;
    this.labels.setSelected(labelKey);
    this.board.updateColors(this.baseLayer.field, this.baseLayer.palette, regionId);
    this.updateTerrainColors();
    this.needsOverlay = true;
    this.opts.callbacks.onSelect({ regionId, hexIndex: -1 });
  }

  /** Selects a historical character (startpos enrichment); highlights their region and reports the selection. */
  selectCharacter(characterId: number, labelKey: string | null = null): void {
    const c = this.bundle.characters.find((x) => x.id === characterId);
    if (!c) return;
    this.selectedCharacterId = c.id;
    this.selectedHex = -1;
    this.selectedRegion = c.regionId >= 0 && c.regionId < this.bundle.regions.length ? c.regionId : -1;
    this.labels.setSelected(labelKey ?? `c:${c.id}`);
    this.board.updateColors(this.baseLayer.field, this.baseLayer.palette, this.selectedRegion);
    this.updateTerrainColors();
    this.needsOverlay = true;
    this.opts.callbacks.onSelect({ regionId: this.selectedRegion, hexIndex: -1, characterId: c.id });
  }

  /** Flies the camera to a historical character and selects them. */
  focusCharacter(characterId: number, labelKey: string | null = null): void {
    const c = this.bundle.characters.find((x) => x.id === characterId);
    if (!c) return;
    this.flyToCell(c.col, c.row, 320);
    this.selectCharacter(c.id, labelKey);
  }

  focusRegion(regionId: number): void {
    const r = this.bundle.regions[regionId];
    if (!r) return;
    this.selectRegion(regionId);
    this.flyToCell(r.centroid.col, r.centroid.row, 560);
  }

  flyToCell(col: number, row: number, dist?: number): void {
    let x: number, z: number, ty = 0;
    if (this.mode === 'paper') {
      x = rectWorldX(col, this.grid);
      z = rectWorldZ(row, this.grid);
    } else if (this.mode === 'terrain') {
      x = rectWorldX(col, this.grid);
      z = rectWorldZ(row, this.grid);
      if (this.hasElevation) ty = cellDisplayY(this.bundle, col, row);
    } else {
      x = hexWorldX(col, this.grid, this.frame);
      z = hexWorldZ(col, row, this.grid, this.frame);
    }
    const target = new THREE.Vector3(x, ty, z);
    const cur = this.controls.getDistance();
    const d = dist ?? Math.min(560, Math.max(200, cur));
    const dir = this.camera.position.clone().sub(this.controls.target);
    if (dir.lengthSq() < 1e-6) dir.set(0, 1, 0.9);
    dir.normalize();
    if (dir.y < 0.34) { dir.y = 0.34; dir.normalize(); }
    const pos = target.clone().addScaledVector(dir, d);
    this.flyTo(target, pos, 720);
  }

  topView(): void {
    const target = this.controls.target.clone();
    const dist = Math.max(this.controls.getDistance(), this.frame.halfH * 2.75);
    this.flyTo(target, new THREE.Vector3(target.x, target.y + dist, target.z + 0.01), 650);
  }

  resetView(animate = true): void {
    const target = new THREE.Vector3(0, 0, 0);
    const pos = new THREE.Vector3(0, this.frame.halfH * 2.72, this.frame.halfH * 2.02);
    if (animate) this.flyTo(target, pos, 650);
    else {
      this.controls.target.copy(target);
      this.camera.position.copy(pos);
      this.camera.lookAt(target);
      this.controls.update();
      this.needsOverlay = true;
    }
  }

  // ------------------------------------------------------------------ camera tween

  private flyTo(target: THREE.Vector3, pos: THREE.Vector3, dur: number): void {
    this.tween = {
      t0: performance.now(), dur,
      fromPos: this.camera.position.clone(), toPos: pos.clone(),
      fromTarget: this.controls.target.clone(), toTarget: target.clone(),
    };
    this.controls.enabled = false;
  }

  private cancelTween(): void {
    if (!this.tween) return;
    this.tween = null;
    this.controls.enabled = true;
    this.controls.update();
  }

  private moveTarget(x: number, z: number): void {
    const dx = x - this.controls.target.x;
    const dz = z - this.controls.target.z;
    this.controls.target.x = x;
    this.controls.target.z = z;
    this.camera.position.x += dx;
    this.camera.position.z += dz;
    this.controls.update();
    this.needsOverlay = true;
  }

  // ------------------------------------------------------------------ labels + minimap + hover

  private onLabelPick(p: LabelPoint): void {
    if (p.kind === 'character' && p.characterId !== undefined) {
      this.focusCharacter(p.characterId, p.key);
      return;
    }
    const idx = Math.max(0, Math.min(this.bundle.count - 1, p.row * this.bundle.width + p.col));
    this.flyToCell(p.col, p.row, 300);
    const ridAt = this.bundle.region[idx];
    const rid = p.regionId >= 0 ? p.regionId : ridAt === NONE_U16 ? -1 : ridAt;
    if (rid >= 0) {
      this.selectedRegion = rid;
      this.selectedHex = idx;
      this.board.updateColors(this.baseLayer.field, this.baseLayer.palette, rid);
      this.updateTerrainColors();
      this.labels.setSelected(p.key);
      this.needsOverlay = true;
      this.opts.callbacks.onSelect({ regionId: rid, hexIndex: idx });
    } else {
      this.selectHex(idx, p.key);
    }
  }

  private pointWorld(p: LabelPoint): { x: number; y: number; z: number } {
    if (this.mode === 'paper') {
      return { x: rectWorldX(p.col, this.grid), y: 0.05, z: rectWorldZ(p.row, this.grid) };
    }
    if (this.mode === 'terrain') {
      return {
        x: rectWorldX(p.col, this.grid),
        y: cellDisplayY(this.bundle, p.col, p.row) + 0.86,
        z: rectWorldZ(p.row, this.grid),
      };
    }
    const idx = Math.max(0, Math.min(this.bundle.count - 1, p.row * this.bundle.width + p.col));
    return {
      x: hexWorldX(p.col, this.grid, this.frame),
      y: this.bundle.topY[idx] + 0.86,
      z: hexWorldZ(p.col, p.row, this.grid, this.frame),
    };
  }

  private updateLabels(): void {
    const dist = this.controls.getDistance();
    this.labels.update(this.camera, this.viewW, this.viewH, (p) => this.pointWorld(p), dist < 430);
  }

  private updateMinimap(): void {
    const corners: Array<MiniCorner | null> = [];
    for (const [nx, ny] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      const p = this.rayGroundNdc(nx, ny, 0.2);
      corners.push(p ? { x: p.x, z: p.z } : null);
    }
    const centroid = this.selectedRegion >= 0 ? this.bundle.regions[this.selectedRegion]?.centroid ?? null : null;
    const miniMode = this.mode === 'hex' ? 'hex' : 'paper'; // terrain shares the rectangular overlay mapping
    this.minimap.draw(miniMode, { x: this.controls.target.x, z: this.controls.target.z }, corners, centroid);
  }

  private rayGroundNdc(nx: number, ny: number, y: number): THREE.Vector3 | null {
    this.ndc.set(nx, ny);
    this.raycaster.setFromCamera(this.ndc, this.camera);
    const ray = this.raycaster.ray;
    if (Math.abs(ray.direction.y) < 1e-7) return null;
    const t = (y - ray.origin.y) / ray.direction.y;
    if (t <= 0) return null;
    return ray.origin.clone().addScaledVector(ray.direction, t);
  }

  private rayGroundClient(clientX: number, clientY: number, y: number): THREE.Vector3 | null {
    const canvas = this.opts.canvas;
    const rect = canvas.getBoundingClientRect();
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -((clientY - rect.top) / rect.height) * 2 + 1;
    return this.rayGroundNdc(nx, ny, y);
  }

  private groundHexAt(clientX: number, clientY: number): number {
    if (this.mode === 'terrain' && this.hasElevation) {
      // Iteratively intersect the view ray with the heightfield (start at sea level).
      let idx = -1;
      let planeY = 0.3;
      for (let pass = 0; pass < 6; pass++) {
        const p = this.rayGroundClient(clientX, clientY, planeY);
        if (!p) return -1;
        const ni = rectToHexIndex(p.x, p.z, this.grid);
        if (ni < 0) return -1;
        if (ni === idx) break;
        idx = ni;
        const col = ni % this.bundle.width, row = (ni / this.bundle.width) | 0;
        planeY = cellDisplayY(this.bundle, col, row) + 0.04;
      }
      return idx;
    }
    const p0 = this.rayGroundClient(clientX, clientY, 0.2);
    if (!p0) return -1;
    let idx = this.mode === 'paper'
      ? rectToHexIndex(p0.x, p0.z, this.grid)
      : worldToHexIndex(p0.x, p0.z, this.grid, this.frame);
    if (idx < 0 || this.mode === 'paper') return idx;
    // Refine using the actual top height of the candidate hex (2 passes handle raised terrain).
    for (let pass = 0; pass < 2; pass++) {
      const p = this.rayGroundClient(clientX, clientY, this.bundle.topY[idx]);
      if (!p) break;
      const ni = worldToHexIndex(p.x, p.z, this.grid, this.frame);
      if (ni < 0 || ni === idx) break;
      idx = ni;
    }
    return idx;
  }

  private processHover(): void {
    if (!this.pointer || this.downInfo) return;
    const idx = this.groundHexAt(this.pointer.x, this.pointer.y);
    if (idx < 0) {
      if (this.hoverIndex !== -1) {
        this.hoverIndex = -1;
        this.opts.callbacks.onHover(null);
      }
      return;
    }
    this.hoverIndex = idx;
    const W = this.bundle.width;
    const col = idx % W;
    const row = (idx / W) | 0;
    const rid = this.bundle.region[idx];
    const gVal = this.bundle.ground[idx];
    const cVal = this.bundle.climate[idx];
    const elevation = this.hasElevation ? cellHeightWorld(this.bundle, col, row) : undefined;
    const region = rid === NONE_U16 ? undefined : this.bundle.regions[rid];
    const fac = region?.factionId !== undefined ? this.bundle.factions[region.factionId] : undefined;
    this.opts.callbacks.onHover({
      hexIndex: idx,
      regionId: rid === NONE_U16 ? -1 : rid,
      region,
      groundLabel: gVal === 0xff ? '—' : this.labelMaps.ground.get(gVal) ?? '—',
      climateLabel: cVal === 0xff ? '—' : this.labelMaps.climate.get(cVal) ?? '—',
      col, row, elevation,
      factionName: fac?.name,
      factionColour: fac?.colour,
      clientX: this.pointer.x, clientY: this.pointer.y,
    });
  }

  // ------------------------------------------------------------------ loop

  private frameTick(now: number): void {
    if (this.tween) {
      const tw = this.tween;
      const k = Math.min(1, (now - tw.t0) / tw.dur);
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      this.camera.position.lerpVectors(tw.fromPos, tw.toPos, e);
      this.controls.target.lerpVectors(tw.fromTarget, tw.toTarget, e);
      this.camera.lookAt(this.controls.target);
      this.needsOverlay = true;
      if (k >= 1) {
        this.tween = null;
        this.controls.enabled = true;
        this.controls.update();
      }
    } else {
      this.controls.update();
    }
    this.updateVegetationVisibility();
    this.updateSettlements3dVisibility();
    this.renderer.render(this.scene, this.camera);
    if (this.needsOverlay) {
      this.needsOverlay = false;
      this.updateLabels();
      this.updateMinimap();
    }
    if (this.pointerDirty) {
      this.pointerDirty = false;
      this.processHover();
    }
  }
}
