export interface PaletteEntry {
  value: number;
  key: string;
  label: string;
  color: string;
  group?: 'land' | 'sea';
}

export type CategoricalField = 'ground' | 'climate' | 'attrition' | 'faction';

export interface CategoricalLayer {
  id: string;
  name: string;
  kind: 'hex-categorical';
  field: CategoricalField;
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
  /** Ribbon width used when draped on the 3D terrain (defaults to width × 3). */
  widthTerrain?: number;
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
  source: 'settlements' | 'aois' | 'characters';
  types: PointTypeDef[];
  defaultVisible: boolean;
  description?: string;
}

export interface VegetationLayerDef {
  id: string;
  name: string;
  kind: 'vegetation';
  color: string;
  defaultVisible: boolean;
  description?: string;
}

export interface Settlements3dLayerDef {
  id: string;
  name: string;
  kind: 'settlements3d';
  color: string;
  defaultVisible: boolean;
  description?: string;
}

export type LayerDef = CategoricalLayer | EdgeLayer | PointsLayer | VegetationLayerDef | Settlements3dLayerDef;

export interface VegetationManifest {
  models: string;
  instances: string;
  textures: Array<{ index: number; file: string; name: string }>;
  counts: {
    types: number; instances: number; trees: number; rocks: number; foliage: number;
    vertices: number; triangles: number;
  };
  render: { scale: number; lod: number; textureSize: number };
  /** Optional seasonal overrides: season id → { base texture index: alternate texture index }. */
  seasonTextures?: Record<string, Record<string, number>>;
}

export interface Settlements3dManifest {
  models: string;
  instances: string;
  textures: Array<{ index: number; file: string; name: string }>;
  counts: {
    models: number; parts: number; instances: number; triangles: number;
    settlements: number; skippedInstances: number;
    slotBuildings?: number; slotInstances?: number; slotTriangles?: number; slotBuildingsSkipped?: number;
    fillerSlots?: number; fillerInstances?: number; fillerTriangles?: number; fillerSlotsSkipped?: number;
  };
  render: { scale: number; lod: number; textureSize: number };
}

export interface TerrainTextureLayer {
  index: number;
  group: string;
  label: string;
  source: string;
}

export interface TerrainMaterialManifest {
  file: string;
  counts: { layers: number; size: number };
  layout: string;
}

export interface TerrainSnowSeason {
  id: string;
  name: string;
  source: string;
}

export interface TerrainSnowManifest {
  file: string;
  counts: { seasons: number; width: number; height: number; texelsPerCell: number; albedoSize: number };
  defaultSeason: string;
  seasons: TerrainSnowSeason[];
}

export interface TerrainDetailManifest {
  file: string;
  size: number;
  tileRepeat: number;
}

export interface TerrainTexturesManifest {
  albedo: string;
  blend: string;
  counts: { layers: number; size: number; blendWidth: number; blendHeight: number; usedLayers: number };
  blendTexelsPerCell: number;
  tileRepeat: number;
  layers: TerrainTextureLayer[];
  material?: TerrainMaterialManifest;
  snow?: TerrainSnowManifest;
  detail?: TerrainDetailManifest;
}

export interface TerrainManifest {
  data: string;
  heights: string;
  counts: {
    meshes: number;
    landMeshes: number;
    seaMeshes: number;
    waterMeshes: number;
    vertices: number;
    triangles: number;
  };
  grid: {
    /** Terrain extent in hex-cell units (width ≈ hex cols, height ≈ hex rows). */
    width: number;
    height: number;
    seaLevel: number;
    heightMin: number;
    heightMax: number;
  };
  render: {
    heightScale: number;
    /** Canvas clear colour while the terrain is shown (visible through river cut-outs). */
    gapColour?: string;
  };
  /** Optional textured terrain: base-colour texture array + per-texel layer index raster. */
  textures?: TerrainTexturesManifest;
}

export interface MapManifest {
  schemaVersion: number;
  mapId: string;
  title: string;
  game: string;
  builtAt: string;
  source: {
    hexFile: string; hexMinorVersion: string; template: string; rpfmDb: boolean;
    startpos?: { file: string; campaign: string | null; season: string | null };
  };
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
    terrainVertices?: number;
    terrainTriangles?: number;
    vegetationInstances?: number;
    vegetationTypes?: number;
    settlementModels?: number;
    settlementInstances?: number;
    settlementTriangles?: number;
    factions?: number;
    characters?: number;
  };
  files: {
    hexes: string; regions: string; settlements: string; aois: string;
    factions?: string; characters?: string;
  };
  baseStyles: string[];
  layers: LayerDef[];
  render: { relief: { minHeight: number; maxHeight: number }; gap: number };
  raster?: { overlay?: string; minimap?: string };
  /** Optional 3D terrain meshes (kind "terrain-mesh" data, see docs/bundle-format.md). */
  terrain?: TerrainManifest;
  /** Optional campaign vegetation scatter (trees, rocks, foliage); drawn in Terrain 3D mode. */
  vegetation?: VegetationManifest;
  /** Optional 3D settlement models (BMD prefab layouts); drawn in Terrain 3D mode. */
  settlements3d?: Settlements3dManifest;
}

export interface RegionBuildingInfo {
  slot: number;
  type: string;
  key: string;
  name: string;
  chain: string | null;
  level: number | null;
}

export interface RegionTraitInfo {
  key: string;
  name: string;
  description: string;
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
  /** Optional startpos enrichment. */
  factionId?: number;
  buildings?: RegionBuildingInfo[];
  traits?: RegionTraitInfo[];
}

export interface FactionInfo {
  id: number;
  key: string;
  name: string;
  dynastyName: string;
  colour: string;
  secondaryColour: string;
  category: string;
  subculture: string;
  subcultureName: string;
  group: string | null;
  groupName: string | null;
  isRebel: boolean;
  playable: boolean;
  regionCount: number;
  characterCount: number;
}

export interface CharacterInfo {
  id: number;
  name: string;
  courtesy: string | null;
  family: string | null;
  factionId: number;
  factionKey: string;
  factionName: string;
  colour: string;
  role: string;
  element: string | null;
  classKey: string | null;
  template: string | null;
  historical: boolean;
  col: number;
  row: number;
  regionId: number;
  worldX: number;
  worldZ: number;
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
  /** Starting faction ownership per hex (index into `factions`; 0xff = none/unowned). */
  faction: Uint8Array;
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
  /** Optional startpos enrichment (empty arrays when the bundle has none). */
  factions: FactionInfo[];
  characters: CharacterInfo[];
  /** Precomputed top-surface height (viewer world y, bottom=0) per hex. */
  topY: Float32Array;
  /** Optional per-hex elevation raster (u16, quantized sea-level-relative world height). */
  elevation: Uint16Array | null;
}

export type ViewMode = 'hex' | 'paper' | 'terrain';

export const FLAG_SEA = 1 << 0;
export const FLAG_BEACH = 1 << 1;
export const FLAG_CLIFF = 1 << 2;
export const FLAG_IMPASSABLE = 1 << 3;
export const FLAG_BRIDGE = 1 << 4;
export const FLAG_SPRAWL = 1 << 5;

export const NONE_U8 = 0xff;
export const NONE_U16 = 0xffff;
