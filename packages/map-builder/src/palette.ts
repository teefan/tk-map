export interface PaletteEntry {
  value: number;
  key: string;
  label: string;
  color: string;
  group?: 'land' | 'sea';
}

function titleize(key: string): string {
  return key
    .split('_')
    .map((w) => (w.length ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ');
}

/** Colour choices are cartographic (not the game's textures) — readable on the dark workbench. */
const GROUND_COLORS: Record<string, string> = {
  dense_forest: '#2e5a39',
  light_forest: '#4b7a45',
  hilly_dense_forest: '#3a6a40',
  hilly_light_forest: '#5b8750',
  hilly_grassland: '#9cb364',
  hilly_plains: '#bfae6f',
  grassland: '#8cab59',
  plains: '#c7b672',
  desert: '#d9a55c',
  tundra: '#a7b3a1',
  wetland: '#5c8d88',
  mountain: '#8a8274',
  river: '#4f9bd8',
  river_navigable_crossing: '#69addf',
  // sea ground types
  river_navigable: '#3f8fd6',
  river_navigable_shallows: '#5aa6e0',
  river_non_navigable: '#3a7fbf',
  sea_coast: '#2c6ca4',
  sea_lake: '#2f7fae',
  sea_ocean: '#143c68',
};

function groundColor(key: string): string {
  return GROUND_COLORS[key] ?? '#7d8a99';
}

const CLIMATE_COLORS: Record<string, string> = {
  arid: '#d8ae66',
  cold: '#9db9cc',
  default: '#90a5b6',
  subtropical: '#78b26d',
  temperate: '#c8be6c',
};

const ATTRITION_COLORS: Record<string, string> = {
  deep_sea: '#1d3f66',
  desert: '#d9a45e',
  mountain: '#8a8274',
  snow: '#dbe7f0',
  swamp: '#5c8d6b',
  wasteland: '#a08d7c',
};

const LABEL_OVERRIDES: Record<string, string> = {
  river_navigable: 'River (navigable)',
  river_navigable_shallows: 'River shallows',
  river_non_navigable: 'River (non-nav.)',
  river_navigable_crossing: 'River crossing',
  hilly_dense_forest: 'Hilly dense forest',
  hilly_light_forest: 'Hilly light forest',
};

export function groundPalette(keys: string[], seaStart: number): PaletteEntry[] {
  return keys.map((key, i) => ({
    value: i,
    key,
    label: LABEL_OVERRIDES[key] ?? titleize(key),
    color: groundColor(key),
    group: i >= seaStart ? 'sea' : 'land',
  }));
}

export function climatePalette(keys: string[]): PaletteEntry[] {
  return keys.map((key, i) => ({ value: i, key, label: titleize(key), color: CLIMATE_COLORS[key] ?? '#90a5b6' }));
}

export function attritionPalette(keys: string[]): PaletteEntry[] {
  return keys.map((key, i) => ({ value: i, key, label: titleize(key), color: ATTRITION_COLORS[key] ?? '#8a8274' }));
}

/** Fallback region colours (used only when the game DB does not provide one). */
export function fallbackRegionColor(index: number): string {
  const h = (index * 0.61803398875) % 1;
  const s = 0.42 + 0.18 * ((index * 5) % 3) / 2;
  const l = 0.42 + 0.14 * ((index * 7) % 4) / 3;
  const [r, g, b] = hslToRgb(h, s, l);
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h * 12) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, Math.min(9 - k, 1)))));
  };
  return [f(0), f(8), f(4)];
}
