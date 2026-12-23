export interface PaletteEntry {
  value: number;
  key: string;
  label: string;
  color: string;
  group?: 'land' | 'sea';
}

export interface CategoricalLayer {
  id: string;
  name: string;
  kind: 'hex-categorical';
  field: 'ground' | 'climate' | 'attrition';
  group?: 'base';
  defaultVisible: boolean;
  description?: string;
  palette: PaletteEntry[];
}

export interface EdgeLayer {
  id: string;
  name: string;
  kind: 'hex-edge';
  edge: 'road' | 'river' | 'trade' | 'border';
  color: string;
  width: number;
  defaultVisible: boolean;
  description?: string;
}

export interface PointTypeDef {
  key: string;
  label: string;
  color: string;
}

export interface PointsLayer {
  id: string;
  name: string;
  kind: 'points';
  source: 'settlements' | 'aois';
  types: PointTypeDef[];
  defaultVisible: boolean;
  description?: string;
}

export type LayerDef = CategoricalLayer | EdgeLayer | PointsLayer;

export interface MapManifest {
  schemaVersion: number;
  mapId: string;
  title: string;
  game: string;
  builtAt: string;
  source: { hexFile: string; hexMinorVersion: string; template: string; rpfmDb: boolean };
  grid: {
    width: number;
    height: number;
    layout: string;
    rowZero: string;
    size: number;
    colSpacing: number;
    rowSpacing: number;
    oddColOffset: number;
  };
  counts: {
    hexes: number;
    regions: number;
    landRegions: number;
    seaRegions: number;
    areasOfInterest: number;
    settlements: number;
    ports: number;
  };
  files: { hexes: string; regions: string; settlements: string; aois: string };
  baseStyles: string[];
  layers: LayerDef[];
  render: { relief: { minHeight: number; maxHeight: number }; gap: number };
  raster?: { overlay?: string; minimap?: string };
}

export interface RegionInfo {
  id: number;
  key: string;
  name: string;
  province: string | null;
  provinceName: string | null;
  isCapital: boolean;
  colour: string;
  isSea: boolean;
  playable: boolean;
  hexCount: number;
  centroid: { col: number; row: number };
  bounds: { colMin: number; rowMin: number; colMax: number; rowMax: number } | null;
}

export interface SettlementInfo {
  id: string;
  type: 'settlement' | 'port';
  name: string;
  regionId: number;
  regionKey: string;
  col: number;
  row: number;
  hexCount: number;
}

export interface AoiInfo {
  index: number;
  key: string;
  name: string;
  description: string;
  hexCount: number;
  centroid: { col: number; row: number } | null;
}

export interface Bundle {
  baseUrl: string;
  manifest: MapManifest;
  width: number;
  height: number;
  count: number;
  region: Uint16Array;
  aoi: Uint16Array;
  ground: Uint8Array;
  climate: Uint8Array;
  attrition: Uint8Array;
  flags: Uint8Array;
  road: Uint8Array;
  river: Uint8Array;
  trade: Uint8Array;
  border: Uint8Array;
  slot: Int8Array;
  restriction: Uint8Array;
  relief: Uint8Array;
  regions: RegionInfo[];
  settlements: SettlementInfo[];
  aois: AoiInfo[];
  /** Precomputed top-surface height (viewer world y, bottom=0) per hex. */
  topY: Float32Array;
}

export type ViewMode = 'hex' | 'paper';

export const FLAG_SEA = 1 << 0;
export const FLAG_BEACH = 1 << 1;
export const FLAG_CLIFF = 1 << 2;
export const FLAG_IMPASSABLE = 1 << 3;
export const FLAG_BRIDGE = 1 << 4;
export const FLAG_SPRAWL = 1 << 5;

export const NONE_U8 = 0xff;
export const NONE_U16 = 0xffff;
