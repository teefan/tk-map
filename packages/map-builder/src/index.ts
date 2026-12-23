#!/usr/bin/env node
import { copyFileSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parseMapHex, FLAG_CLIFF, FLAG_IMPASSABLE, NONE_U16, type ParsedMapHex } from './maphex.ts';
import { encodeHexesBin } from './hexes-bin.ts';
import { attritionPalette, climatePalette, fallbackRegionColor, groundPalette, type PaletteEntry } from './palette.ts';
import { RpfmClient } from './rpfm.ts';
import { buildTerrain, type TerrainManifestBlock } from './terrain.ts';
import { buildTerrainTextures } from './terrain-textures.ts';
import { buildVegetation, type VegetationManifestBlock } from './vegetation.ts';
import { extractStartpos, type StartposData } from './startpos.ts';
import {
  buildSettlements3d, fetchSettlementDisplayDb, type SettlementDisplayDb, type SettlementPlacement,
  type Settlements3dManifestBlock,
} from './settlements.ts';

// ------------------------------------------------------------------ CLI args

interface Args {
  hex: string;
  out: string;
  rpfm: string;
  noRpfm: boolean;
  overlay?: string;
  minimap?: string;
  title?: string;
  mapId?: string;
  terrain: string[];
  terrainHeightScale: number;
  terrainBlend?: string;
  terrainTextures?: string;
  terrainTextureSize: number;
  terrainTextureRepeat: number;
  trees?: string;
  vegetation?: string;
  treeLod: number;
  treeScale: number;
  treeTextureSize: number;
  startpos?: string;
  settlementModels?: string;
  settlementPrefabs?: string;
  settlementScale: number;
  settlementLod: number;
  settlementTextureSize: number;
}

function parseArgs(argv: string[]): Args {
  const args: Partial<Args> = { rpfm: 'ws://127.0.0.1:45127/ws', noRpfm: false, terrain: [], terrainHeightScale: 0.7, terrainTextureSize: 512, terrainTextureRepeat: 12, treeLod: 2, treeScale: 0.4, treeTextureSize: 512, settlementScale: 0.4, settlementLod: 0, settlementTextureSize: 512 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`Missing value for ${a}`);
      return v;
    };
    switch (a) {
      case '--hex': args.hex = next(); break;
      case '--out': args.out = next(); break;
      case '--rpfm': args.rpfm = next(); break;
      case '--no-rpfm': args.noRpfm = true; break;
      case '--overlay': args.overlay = next(); break;
      case '--minimap': args.minimap = next(); break;
      case '--title': args.title = next(); break;
      case '--map-id': args.mapId = next(); break;
      case '--terrain': (args.terrain ??= []).push(next()); break;
      case '--terrain-height-scale': {
        const v = Number(next());
        if (!Number.isFinite(v) || v <= 0) throw new Error('--terrain-height-scale needs a positive number');
        args.terrainHeightScale = v;
        break;
      }
      case '--terrain-blend': args.terrainBlend = next(); break;
      case '--terrain-textures': args.terrainTextures = next(); break;
      case '--terrain-texture-size': {
        const v = Number(next());
        if (!Number.isInteger(v) || v < 64 || v > 1024) throw new Error('--terrain-texture-size needs an integer between 64 and 1024');
        args.terrainTextureSize = v;
        break;
      }
      case '--terrain-texture-repeat': {
        const v = Number(next());
        if (!Number.isFinite(v) || v <= 0) throw new Error('--terrain-texture-repeat needs a positive number (world units per texture repeat)');
        args.terrainTextureRepeat = v;
        break;
      }
      case '--trees': args.trees = next(); break;
      case '--vegetation': args.vegetation = next(); break;
      case '--tree-lod': {
        const v = Number(next());
        if (!Number.isInteger(v) || v < 0 || v > 8) throw new Error('--tree-lod needs an integer 0..8');
        args.treeLod = v;
        break;
      }
      case '--tree-scale': {
        const v = Number(next());
        if (!Number.isFinite(v) || v <= 0) throw new Error('--tree-scale needs a positive number');
        args.treeScale = v;
        break;
      }
      case '--tree-texture-size': {
        const v = Number(next());
        if (!Number.isInteger(v) || v < 32 || v > 1024) throw new Error('--tree-texture-size needs an integer 32..1024');
        args.treeTextureSize = v;
        break;
      }
      case '--startpos': args.startpos = next(); break;
      case '--settlement-models': args.settlementModels = next(); break;
      case '--settlement-prefabs': args.settlementPrefabs = next(); break;
      case '--settlement-scale': {
        const v = Number(next());
        if (!Number.isFinite(v) || v <= 0) throw new Error('--settlement-scale needs a positive number');
        args.settlementScale = v;
        break;
      }
      case '--settlement-lod': {
        const v = Number(next());
        if (!Number.isInteger(v) || v < 0 || v > 8) throw new Error('--settlement-lod needs an integer 0..8');
        args.settlementLod = v;
        break;
      }
      case '--settlement-texture-size': {
        const v = Number(next());
        if (!Number.isInteger(v) || v < 32 || v > 1024) throw new Error('--settlement-texture-size needs an integer 32..1024');
        args.settlementTextureSize = v;
        break;
      }
      case '--help': case '-h':
        console.log(`Usage: node src/index.ts --hex <map.hex> --out <bundleDir> [options]
  --rpfm <ws-url>     RPFM server (default ws://127.0.0.1:45127/ws)
  --no-rpfm           skip RPFM tables (fallback names/colours, offline build)
  --overlay <webp>    illustrated map raster copied to raster/overlay.webp
  --minimap <webp>    minimap raster copied to raster/minimap.webp
  --title <title>     bundle title
  --map-id <id>       override map id (defaults to the name inside map.hex)
  --terrain <dir>     add a folder of terrain .rigid_model_v2 meshes (repeatable):
                      global_meshes/ (land_mesh_*, sea_mesh_*) and models/ (river_*)
  --terrain-height-scale <n>  viewer Y units per world height unit for 3D terrain (default 0.7)
  --terrain-blend <dir>       folder with global_blend.dds + texture_arrays.xml (terrain.pack
                              → terrain/campaigns/<map>/global_map) — enables terrain textures
  --terrain-textures <dir>    extracted terrain/textures/campaign/default folder (base-colour DDS;
                              converted via ImageMagick magick) — required with --terrain-blend
  --terrain-texture-size <n>  albedo texture-array layer size in px (default 512)
  --terrain-texture-repeat <n> world units per base-colour texture repeat (default 12)
  --trees <file>              trees.campaign_tree_list (fast.pack → campaign_maps/<map>/display/trees)
  --vegetation <dir>          folder scanned recursively for vegetation *.rigid_model_v2 + base-colour *.dds
                              (fast.pack + models.pack rigidmodels/campaign/vegetation & rocks); requires --terrain
  --tree-lod <n>              vegetation mesh LOD to export (0 = highest detail, default 2)
  --tree-scale <n>            viewer scale for vegetation instances in viewer units/world unit (default 0.4)
  --tree-texture-size <n>     max base-colour texture size in px for vegetation (default 512)
  --startpos <file>           campaign startpos .esf (data.pack → campaigns/<campaign>/startpos_romance.esf):
                              extracts starting faction ownership, region buildings/traits, settlement names and
                              historical characters; adds a Starting factions base style + Notable characters layer.
                              Startposes are LZMA-compressed and need xz on PATH. Requires RPFM for the DB names.
  --settlement-models <dir>   folder scanned recursively for settlement .rigid_model_v2 models + base-colour .dds
                              textures (fast.pack + models.pack rigidmodels/campaign/settlements); enables 3D settlements
  --settlement-prefabs <dir>  folder scanned recursively for campaign .bmd prefabs (fast.pack + data.pack
                              prefabs/campaign) — required with --settlement-models; also needs --terrain + --startpos
  --settlement-scale <n>      viewer units per prefab unit for 3D settlements (default 0.4)
  --settlement-lod <n>        settlement model LOD index to export (0 = highest detail, default 0)
  --settlement-texture-size <n> max base-colour texture size in px for settlements (default 512)`);
        process.exit(0);
      default:
        throw new Error(`Unknown argument: ${a}`);
    }
  }
  if (!args.hex || !args.out) throw new Error('--hex and --out are required (use --help).');
  return args as Args;
}

// ------------------------------------------------------------------ types

interface RegionRow { key: string; colour?: string; province?: string; isCapital?: boolean }
interface JunctionRow { province: string; region: string; is_capital?: boolean }

interface FactionBase {
  key: string;
  name: string;          // leader / starting name (e.g. "Cao Cao")
  dynastyName: string;   // kingdom name (e.g. "Wei")
  category: string;
  subculture: string;
  subcultureName: string;
  isRebel: boolean;
  colour: string;
  secondaryColour: string;
}

interface RegionTrait { key: string; name: string; description: string }

interface DbBundle {
  regionColours: Map<string, string>;
  regionToProvince: Map<string, JunctionRow>;
  regionLoc: Map<string, string>;
  provinceLoc: Map<string, string>;
  aoiTitle: Map<string, string>;
  aoiDesc: Map<string, string>;
  mapRegions?: Set<string>;
  mapAois?: Set<string>;
  factions: Map<string, FactionBase>;
  factionGroups: Map<string, Map<string, string>>; // campaign key -> faction key -> group key
  regionTraits: Map<string, RegionTrait[]>;
  buildingLevels: Map<string, { chain: string; level: number }>;
  buildingVariants: Array<{ building: string; culture: string; subculture: string; faction: string }>;
  buildingLoc: Map<string, string>;
  namesLoc: Map<string, string>;
  settlementLoc: Map<string, string>;
  settlementDisplay: SettlementDisplayDb;
}

export interface RegionBuildingOut {
  slot: number;
  type: string;          // primary | secondary | port
  key: string;           // building level key
  name: string;
  chain: string | null;
  level: number | null;
}

export interface RegionTraitOut { key: string; name: string; description: string }

export interface RegionOut {
  id: number; key: string; name: string;
  province: string | null; provinceName: string | null; isCapital: boolean;
  colour: string; isSea: boolean; playable: boolean; hexCount: number;
  centroid: { col: number; row: number };
  bounds: { colMin: number; rowMin: number; colMax: number; rowMax: number } | null;
  factionId?: number;
  buildings?: RegionBuildingOut[];
  traits?: RegionTraitOut[];
}

export interface SettlementOut {
  id: string; type: 'settlement' | 'port'; name: string;
  regionId: number; regionKey: string; col: number; row: number; hexCount: number;
}

export interface AoiOut {
  index: number; key: string; name: string; description: string;
  hexCount: number; centroid: { col: number; row: number } | null;
}

export interface FactionOut {
  id: number; key: string; name: string; dynastyName: string;
  colour: string; secondaryColour: string;
  category: string; subculture: string; subcultureName: string;
  group: string | null; groupName: string | null;
  isRebel: boolean; playable: boolean;
  regionCount: number; characterCount: number;
}

export interface CharacterOut {
  id: number; name: string; courtesy: string | null; family: string | null;
  factionId: number; factionKey: string; factionName: string; colour: string;
  role: string; element: string | null; classKey: string | null;
  template: string | null; historical: boolean;
  col: number; row: number; regionId: number;
  worldX: number; worldZ: number;
}

export interface WorldEnrichment {
  factions: FactionOut[];
  characters: CharacterOut[];
}

// ------------------------------------------------------------------ helpers

function prettyKey(key: string): string {
  return key
    .replace(/^3k_(main|dlc\d+)_/i, '')
    .replace(/^(province|reg|sea|aoi)_/i, '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function normalizeColour(raw: unknown, fallbackIndex: number): string {
  const s = String(raw ?? '').trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}/.test(s)) return `#${s.slice(0, 6).toUpperCase()}`;
  return fallbackRegionColor(fallbackIndex);
}

const DIRS_EVEN: ReadonlyArray<readonly [number, number]> = [[0, 1], [1, 0], [1, -1], [0, -1], [-1, -1], [-1, 0]];
const DIRS_ODD: ReadonlyArray<readonly [number, number]> = [[0, 1], [1, 1], [1, 0], [0, -1], [-1, 0], [-1, 1]];

function neighbourIndex(col: number, row: number, dir: number, w: number, h: number): number {
  const d = (col & 1) ? DIRS_ODD[dir] : DIRS_EVEN[dir];
  const nc = col + d[0];
  const nr = row + d[1];
  if (nc < 0 || nc >= w || nr < 0 || nr >= h) return -1;
  return nr * w + nc;
}

// ------------------------------------------------------------------ DB reading via RPFM

async function loadDb(rpfmUrl: string, mapName: string): Promise<DbBundle> {
  const client = await RpfmClient.connect(rpfmUrl);
  try {
    await client.selectThreeKingdoms();

    const [
      regionRows, r2p, cmr, cmAoi, locRegions, locProvinces, locAoi,
      factionRows, factionGroupRows, subcultureRows, buildingLevelRows, buildingVariantRows, regionEffectRows,
      locFactions, locNames, locSettlement, locBuilding, locEffects, locSubcultures,
    ] = await Promise.all([
      client.fetchTable('db/regions_tables/data__'),
      client.fetchTable('db/region_to_province_junctions_tables/data__'),
      client.fetchTable('db/campaign_map_regions_tables/data__'),
      client.fetchTable('db/campaign_map_areas_of_interest_tables/data__'),
      client.fetchTable('text/db/regions__.loc'),
      client.fetchTable('text/db/provinces__.loc'),
      client.fetchTable('text/db/campaign_areas_of_interest__.loc'),
      client.fetchTable('db/factions_tables/data__'),
      client.fetchTable('db/faction_to_faction_groups_junctions_tables/data__'),
      client.fetchTable('db/cultures_subcultures_tables/data__'),
      client.fetchTable('db/building_levels_tables/data__'),
      client.fetchTable('db/building_culture_variants_tables/data__'),
      client.fetchTable('db/region_effect_bundles_tables/data__'),
      client.fetchTable('text/db/factions__.loc'),
      client.fetchTable('text/db/names__.loc'),
      client.fetchTable('text/db/start_pos_settlements__.loc'),
      client.fetchTable('text/db/building_culture_variants__.loc'),
      client.fetchTable('text/db/effect_bundles__.loc'),
      client.fetchTable('text/db/cultures_subcultures__.loc'),
    ]);

    const settlementDisplay = await fetchSettlementDisplayDb(client);

    const regionColours = new Map<string, string>();
    for (const r of regionRows.rows) {
      const key = String(r.key ?? '');
      const colour = r[regionRows.columns[1]] ?? r.colour ?? r['unnamed colour group_1'];
      if (key) regionColours.set(key, normalizeColour(colour, regionColours.size));
    }

    const regionToProvince = new Map<string, JunctionRow>();
    for (const r of r2p.rows) {
      const region = String(r.region ?? '');
      if (!region) continue;
      regionToProvince.set(region, {
        province: String(r.province ?? ''),
        region,
        is_capital: Boolean(r.is_capital),
      });
    }

    const regionLoc = new Map<string, string>();
    for (const r of locRegions.rows) {
      const key = String(r.key ?? '');
      if (key.startsWith('regions_onscreen_')) regionLoc.set(key.slice('regions_onscreen_'.length), String(r.text ?? ''));
    }
    const provinceLoc = new Map<string, string>();
    for (const r of locProvinces.rows) {
      const key = String(r.key ?? '');
      if (key.startsWith('provinces_onscreen_')) provinceLoc.set(key.slice('provinces_onscreen_'.length), String(r.text ?? ''));
    }
    const aoiTitle = new Map<string, string>();
    const aoiDesc = new Map<string, string>();
    for (const r of locAoi.rows) {
      const key = String(r.key ?? '');
      const text = String(r.text ?? '');
      if (key.startsWith('campaign_areas_of_interest_title_')) aoiTitle.set(key.slice('campaign_areas_of_interest_title_'.length), text);
      else if (key.startsWith('campaign_areas_of_interest_description_')) aoiDesc.set(key.slice('campaign_areas_of_interest_description_'.length), text);
    }

    const mapRegions = new Set<string>();
    for (const r of cmr.rows) if (String(r.campaign_map) === mapName) mapRegions.add(String(r.region));
    const mapAois = new Set<string>();
    for (const r of cmAoi.rows) if (String(r.campaign_map) === mapName) mapAois.add(String(r.key));

    // ---------------------------------------------------------- factions / subcultures / loc
    const factionNameLoc = new Map<string, string>();
    const factionAdjLoc = new Map<string, string>();
    for (const r of locFactions.rows) {
      const key = String(r.key ?? '');
      const text = String(r.text ?? '');
      if (!text) continue;
      if (key.startsWith('factions_screen_name_') && !key.startsWith('factions_screen_name_when_rebels_')) factionNameLoc.set(key.slice('factions_screen_name_'.length), text);
      else if (key.startsWith('factions_screen_adjective_')) factionAdjLoc.set(key.slice('factions_screen_adjective_'.length), text);
    }
    const subcultureLoc = new Map<string, string>();
    for (const r of locSubcultures.rows) {
      const key = String(r.key ?? '');
      if (key.startsWith('cultures_subcultures_name_')) subcultureLoc.set(key.slice('cultures_subcultures_name_'.length), String(r.text ?? ''));
    }
    const subcultureRowsByKey = new Map<string, { culture: string }>();
    for (const r of subcultureRows.rows) subcultureRowsByKey.set(String(r.subculture ?? ''), { culture: String(r.culture ?? '') });

    const factions = new Map<string, FactionBase>();
    let factionIndex = 0;
    for (const r of factionRows.rows) {
      const key = String(r.key ?? '');
      if (!key) continue;
      const subculture = String(r.subculture ?? '');
      const category = String(r.category ?? 'unplayable');
      const rawName = String(r.screen_name ?? '');
      const rawAdj = String(r.screen_adjective ?? '');
      const dynastyName = factionNameLoc.get(key) ?? rawName ?? prettyKey(key);
      const name = factionAdjLoc.get(key) ?? rawAdj ?? dynastyName;
      factions.set(key, {
        key, name, dynastyName, category, subculture,
        subcultureName: subcultureLoc.get(subculture) ?? prettyKey(subculture || 'unknown'),
        isRebel: Boolean(r.is_rebel) || category === 'rebel',
        colour: normalizeColour(r.primary_colour_hex, factionIndex),
        secondaryColour: normalizeColour(r.secondary_colour_hex, factionIndex + 17),
      });
      factionIndex++;
    }

    const factionGroups = new Map<string, Map<string, string>>();
    for (const r of factionGroupRows.rows) {
      const campaign = String(r.optional_campaign_key ?? '');
      const faction = String(r.faction_key ?? '');
      const group = String(r.faction_group_key ?? '');
      if (!faction || !group) continue;
      const m = factionGroups.get(campaign) ?? new Map<string, string>();
      m.set(faction, group);
      factionGroups.set(campaign, m);
    }

    // ---------------------------------------------------------- region traits (effect bundles)
    const effectTitle = new Map<string, string>();
    const effectDesc = new Map<string, string>();
    for (const r of locEffects.rows) {
      const key = String(r.key ?? '');
      const text = String(r.text ?? '');
      if (!text) continue;
      if (key.startsWith('effect_bundles_localised_title_')) effectTitle.set(key.slice('effect_bundles_localised_title_'.length), text);
      else if (key.startsWith('effect_bundles_localised_description_')) effectDesc.set(key.slice('effect_bundles_localised_description_'.length), text);
    }
    const regionTraits = new Map<string, RegionTrait[]>();
    const traitSeen = new Map<string, Set<string>>();
    const PROVINCE_BUNDLE_GROUP = '3k_dlc05_bandit_network_region_effect_bundle_empty';
    for (const r of regionEffectRows.rows) {
      const group = String(r.group ?? '');
      if (group === PROVINCE_BUNDLE_GROUP) continue; // province name bundle — no extra trait
      const region = String(r.region ?? '');
      const bundle = String(r.effect_bundle ?? '');
      const name = effectTitle.get(bundle);
      if (!region || !bundle || !name) continue;
      const seen = traitSeen.get(region) ?? new Set<string>();
      if (seen.has(bundle)) continue;
      seen.add(bundle);
      traitSeen.set(region, seen);
      const arr = regionTraits.get(region) ?? [];
      arr.push({ key: bundle, name, description: effectDesc.get(bundle) ?? '' });
      regionTraits.set(region, arr);
    }

    // ---------------------------------------------------------- buildings + loc maps
    const buildingLevels = new Map<string, { chain: string; level: number }>();
    for (const r of buildingLevelRows.rows) {
      const key = String(r.level_name ?? '');
      if (key) buildingLevels.set(key, { chain: String(r.chain ?? ''), level: Number(r.level ?? 0) });
    }
    const buildingVariants: DbBundle['buildingVariants'] = [];
    for (const r of buildingVariantRows.rows) {
      buildingVariants.push({
        building: String(r.building ?? ''),
        culture: String(r.culture ?? ''),
        subculture: String(r.subculture ?? ''),
        faction: String(r.faction ?? ''),
      });
    }
    const buildingLoc = new Map<string, string>();
    for (const r of locBuilding.rows) {
      const key = String(r.key ?? '');
      if (key.startsWith('building_culture_variants_name_')) buildingLoc.set(key, String(r.text ?? ''));
    }
    const namesLoc = new Map<string, string>();
    for (const r of locNames.rows) {
      const key = String(r.key ?? '');
      if (key.startsWith('names_name_')) namesLoc.set(key, String(r.text ?? ''));
    }
    const settlementLoc = new Map<string, string>();
    for (const r of locSettlement.rows) {
      const key = String(r.key ?? '');
      if (key.startsWith('start_pos_settlements_')) settlementLoc.set(key, String(r.text ?? ''));
    }

    return {
      regionColours, regionToProvince, regionLoc, provinceLoc, aoiTitle, aoiDesc, mapRegions, mapAois,
      factions, factionGroups, regionTraits, buildingLevels, buildingVariants, buildingLoc, namesLoc, settlementLoc,
      settlementDisplay,
    };
  } finally {
    client.close();
  }
}

// ------------------------------------------------------------------ bundle building

function buildRegions(hex: ParsedMapHex, db: DbBundle | null): RegionOut[] {
  const all = [...hex.landRegions, ...hex.seaRegions];
  const landCount = hex.landRegions.length;
  const { width: w, height: h, count, arrays } = hex;
  const hexCount = new Uint32Array(all.length);
  const sumCol = new Float64Array(all.length);
  const sumRow = new Float64Array(all.length);
  const cMin = new Int32Array(all.length).fill(0x7fffffff);
  const cMax = new Int32Array(all.length).fill(-1);
  const rMin = new Int32Array(all.length).fill(0x7fffffff);
  const rMax = new Int32Array(all.length).fill(-1);

  for (let i = 0; i < count; i++) {
    const r = arrays.region[i];
    if (r === NONE_U16) continue;
    const row = (i / w) | 0;
    const col = i - row * w;
    hexCount[r]++;
    sumCol[r] += col;
    sumRow[r] += row;
    if (col < cMin[r]) cMin[r] = col;
    if (col > cMax[r]) cMax[r] = col;
    if (row < rMin[r]) rMin[r] = row;
    if (row > rMax[r]) rMax[r] = row;
  }

  return all.map((key, id) => {
    const n = hexCount[id];
    const isSea = id >= landCount;
    const junction = db?.regionToProvince.get(key);
    const province = junction?.province ?? null;
    const colour = db?.regionColours.get(key) ?? fallbackRegionColor(id);
    const name = db?.regionLoc.get(key) ?? prettyKey(key);
    const provinceName = province ? (db?.provinceLoc.get(province) ?? prettyKey(province)) : null;
    const playable = db?.mapRegions?.size ? db.mapRegions.has(key) : !key.includes('non_playable');
    return {
      id, key, name, province, provinceName,
      isCapital: Boolean(junction?.is_capital),
      colour, isSea, playable,
      hexCount: n,
      centroid: n > 0 ? { col: Math.round(sumCol[id] / n), row: Math.round(sumRow[id] / n) } : { col: 0, row: 0 },
      bounds: n > 0 ? { colMin: cMin[id], rowMin: rMin[id], colMax: cMax[id], rowMax: rMax[id] } : null,
    };
  });
}

function buildAois(hex: ParsedMapHex, db: DbBundle | null): AoiOut[] {
  const { width: w, count, arrays } = hex;
  const n = hex.areasOfInterest.length;
  const counts = new Uint32Array(n);
  const sumCol = new Float64Array(n);
  const sumRow = new Float64Array(n);
  for (let i = 0; i < count; i++) {
    const a = arrays.aoi[i];
    if (a === NONE_U16) continue;
    const row = (i / w) | 0;
    const col = i - row * w;
    counts[a]++;
    sumCol[a] += col;
    sumRow[a] += row;
  }
  const out: AoiOut[] = [];
  hex.areasOfInterest.forEach((key, index) => {
    if (db?.mapAois?.size && !db.mapAois.has(key)) return;
    const c = counts[index];
    if (c === 0) return;
    out.push({
      index, key,
      name: db?.aoiTitle.get(key) ?? prettyKey(key),
      description: db?.aoiDesc.get(key) ?? '',
      hexCount: c,
      centroid: { col: Math.round(sumCol[index] / c), row: Math.round(sumRow[index] / c) },
    });
  });
  return out;
}

function buildSettlements(hex: ParsedMapHex, regions: RegionOut[]): SettlementOut[] {
  const { width: w, height: h, count, arrays } = hex;
  const seen = new Uint8Array(count);
  const out: SettlementOut[] = [];
  const slot = arrays.slot;
  const stack: number[] = [];

  for (let start = 0; start < count; start++) {
    const s = slot[start];
    if (seen[start] || (s !== 0 && s !== 1)) continue;
    // Connected component of hexes sharing the same town-slot index (0 main, 1 port).
    let hexes = 0, sumCol = 0, sumRow = 0;
    const regionId = arrays.region[start];
    seen[start] = 1;
    stack.push(start);
    while (stack.length) {
      const idx = stack.pop()!;
      const row = (idx / w) | 0;
      const col = idx - row * w;
      hexes++; sumCol += col; sumRow += row;
      for (let d = 0; d < 6; d++) {
        const nb = neighbourIndex(col, row, d, w, h);
        if (nb < 0 || seen[nb] || slot[nb] !== s) continue;
        seen[nb] = 1;
        stack.push(nb);
      }
    }
    const col = Math.round(sumCol / hexes);
    const row = Math.round(sumRow / hexes);
    const reg = regionId !== NONE_U16 ? regions[regionId] : undefined;
    const type = s === 0 ? 'settlement' : 'port';
    out.push({
      id: `${type}-${out.length}`,
      type,
      name: type === 'settlement' ? (reg?.name ?? 'Unknown') : `${reg?.name ?? 'Unknown'} Port`,
      regionId: regionId === NONE_U16 ? -1 : regionId,
      regionKey: reg?.key ?? '',
      col, row, hexCount: hexes,
    });
  }
  return out;
}

// ------------------------------------------------------------------ startpos enrichment

function prettySlug(key: string): string {
  return key
    .replace(/^3k_(main|dlc\d+)_/i, '')
    .replace(/^3k_/i, '')
    .replace(/^(faction|subculture|province|region|general)_/i, '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function resolveBuildingName(db: DbBundle, levelKey: string, faction: FactionBase | null): string {
  const variants = db.buildingVariants.filter((v) => v.building === levelKey && (v.faction || v.subculture || v.culture));
  const candidates: string[] = [];
  for (const v of variants) {
    const suffix = v.faction || v.subculture || v.culture;
    if (v.faction && faction && v.faction === faction.key) candidates.push(levelKey + suffix);
    else if (v.subculture && faction && v.subculture === faction.subculture) candidates.push(levelKey + suffix);
  }
  candidates.push(levelKey);
  for (const c of candidates) {
    const name = db.buildingLoc.get(`building_culture_variants_name_${c}`);
    if (name) return name;
  }
  // Variants not specific to our faction/subculture can still provide a generic name.
  for (const v of variants) {
    const name = db.buildingLoc.get(`building_culture_variants_name_${levelKey}${v.faction || v.subculture || v.culture}`);
    if (name) return name;
  }
  const info = db.buildingLevels.get(levelKey);
  return prettySlug(info?.chain ?? levelKey.replace(/_\d+$/, ''));
}

/** Resolves startpos ownership / buildings / characters against the game DB tables. */
function buildWorldEnrichment(
  startpos: StartposData,
  db: DbBundle,
  hex: ParsedMapHex,
  regions: RegionOut[],
  settlements: SettlementOut[],
): WorldEnrichment {
  const campaignKey = startpos.campaignKey ?? '';
  const W = hex.width, H = hex.height;
  const normalizeFaction = (key: string | null | undefined): string | null => {
    if (!key) return null;
    if (key === 'rebels' && db.factions.has('3k_main_faction_rebels') && !db.factions.has('rebels')) return '3k_main_faction_rebels';
    return key;
  };
  const spRegionByKey = new Map(startpos.regions.map((r) => [r.key, r]));
  const activeHistorical = startpos.characters.filter(
    (c) => c.historical && !(c.template ?? '').includes('placeholder')
      && c.x !== null && c.z !== null && Number.isFinite(c.x) && Number.isFinite(c.z) && c.factionKey,
  );

  // ----- collect every faction that owns land or has a historical character on the map
  const usedKeys = new Set<string>();
  for (const region of regions) {
    if (region.isSea) continue;
    const fk = normalizeFaction(startpos.ownerships[region.key]);
    if (fk) usedKeys.add(fk);
  }
  for (const c of activeHistorical) {
    const fk = normalizeFaction(c.factionKey);
    if (fk) usedKeys.add(fk);
  }

  const regionCounts = new Map<string, number>();
  for (const region of regions) {
    if (region.isSea) continue;
    const fk = normalizeFaction(startpos.ownerships[region.key]);
    if (fk) regionCounts.set(fk, (regionCounts.get(fk) ?? 0) + 1);
  }
  const charCounts = new Map<string, number>();
  for (const c of activeHistorical) {
    const fk = normalizeFaction(c.factionKey);
    if (fk) charCounts.set(fk, (charCounts.get(fk) ?? 0) + 1);
  }

  const groupMap = db.factionGroups.get(campaignKey) ?? new Map<string, string>();
  const factions: FactionOut[] = [...usedKeys].map((key, i) => {
    const base = db.factions.get(key) ?? {
      key, name: prettySlug(key), dynastyName: prettySlug(key), category: 'unplayable',
      subculture: '', subcultureName: 'Unknown', isRebel: key === '3k_main_faction_rebels',
      colour: fallbackRegionColor(i), secondaryColour: fallbackRegionColor(i + 11),
    };
    const group = groupMap.get(key) ?? null;
    return {
      id: 0, key, name: base.name, dynastyName: base.dynastyName,
      colour: base.colour, secondaryColour: base.secondaryColour,
      category: base.category, subculture: base.subculture, subcultureName: base.subcultureName,
      group, groupName: group ? prettySlug(group) : null,
      isRebel: base.isRebel, playable: base.category === 'playable',
      regionCount: regionCounts.get(key) ?? 0,
      characterCount: charCounts.get(key) ?? 0,
    };
  });
  factions.sort((a, b) => (b.regionCount - a.regionCount) || a.name.localeCompare(b.name));
  factions.forEach((f, i) => { f.id = i; });
  const factionIdByKey = new Map(factions.map((f) => [f.key, f.id]));

  // ----- enrich regions + settlements
  const TYPE_RANK: Record<string, number> = { primary: 0, secondary: 1, port: 2 };
  for (const region of regions) {
    const ownerKey = normalizeFaction(startpos.ownerships[region.key]);
    if (ownerKey) {
      const fid = factionIdByKey.get(ownerKey);
      if (fid !== undefined) region.factionId = fid;
    }
    const sp = spRegionByKey.get(region.key);
    if (!sp) continue;
    const ownerBase = ownerKey ? db.factions.get(ownerKey) ?? null : null;
    const buildings: RegionBuildingOut[] = [];
    for (const slot of sp.slots) {
      const key = slot.buildingLevelKey;
      if (!key || key.includes('placeholder')) continue;
      const info = db.buildingLevels.get(key);
      buildings.push({
        slot: slot.index, type: slot.type, key,
        name: resolveBuildingName(db, key, ownerBase),
        chain: info?.chain ?? null, level: info?.level ?? null,
      });
    }
    buildings.sort((a, b) => (TYPE_RANK[a.type] ?? 9) - (TYPE_RANK[b.type] ?? 9) || a.slot - b.slot);
    if (buildings.length) region.buildings = buildings;
    const traits = db.regionTraits.get(region.key);
    if (traits?.length) region.traits = traits;
    if (sp.settlementLocKey) {
      const sname = db.settlementLoc.get(sp.settlementLocKey);
      if (sname) {
        const s = settlements.find((x) => x.regionId === region.id && x.type === 'settlement');
        if (s) s.name = sname;
      }
    }
  }

  // ----- historical characters on the map
  const characters: CharacterOut[] = [];
  for (const c of activeHistorical) {
    const key = normalizeFaction(c.factionKey);
    if (!key) continue;
    const fid = factionIdByKey.get(key);
    if (fid === undefined) continue;
    const fac = factions[fid];
    const texts = c.nameLocKeys.slice(0, 3).map((k) => db.namesLoc.get(k) ?? '');
    const given = texts[0] ?? '', courtesy = texts[1] ?? '', family = texts[2] ?? '';
    let name = family && given ? `${family} ${given}` : (family || given || courtesy);
    if (!name && c.template) name = c.template.replace(/^3k_(main|dlc\d+)_template_/, '').replace(/^historical_/, '').replace(/_/g, ' ');
    if (!name) continue;
    // Startpos LOCOMOTABLE coords use the campaign map's world extents (595.1 × 541.786);
    // unlike terrain meshes (gz = 1.5·z), the vertical grid factor is H / 541.786 ≈ 1.2957.
    const col = Math.max(0, Math.min(W - 1, Math.floor(c.x! * W / 595.1)));
    const row = Math.max(0, Math.min(H - 1, Math.floor(c.z! * H / 541.7862)));
    const rid = hex.arrays.region[row * W + col];
    const elementPart = c.classKey ? (c.classKey.split('_').pop() ?? '').toLowerCase() : '';
    const ELEMENTS: Record<string, string> = { earth: 'Earth', fire: 'Fire', water: 'Water', wood: 'Wood', metal: 'Metal' };
    characters.push({
      id: 0, name, courtesy: courtesy || null, family: family || null,
      factionId: fid, factionKey: key, factionName: fac.name, colour: fac.colour,
      role: prettySlug(c.role ?? 'character'), element: ELEMENTS[elementPart] ?? null,
      classKey: c.classKey, template: c.template, historical: true,
      col, row, regionId: rid === NONE_U16 ? -1 : rid,
      worldX: c.x!, worldZ: c.z!,
    });
  }
  characters.sort((a, b) => a.name.localeCompare(b.name));
  characters.forEach((c, i) => { c.id = i; });

  return { factions, characters };
}

// ------------------------------------------------------------------ main

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const hexPath = resolve(args.hex);
  const outDir = resolve(args.out);
  console.log(`Reading ${hexPath} ...`);
  const hex = parseMapHex(hexPath);
  console.log(`  ${hex.campaignMapName}: ${hex.width} x ${hex.height} = ${hex.count.toLocaleString()} hexes (minor 0x${hex.minor.toString(16)})`);

  let db: DbBundle | null = null;
  if (!args.noRpfm) {
    try {
      console.log(`Connecting to RPFM at ${args.rpfm} ...`);
      db = await loadDb(args.rpfm, hex.campaignMapName);
      console.log(`  DB loaded: ${db.regionColours.size} region colours, ${db.regionLoc.size} region names, ${db.provinceLoc.size} province names, ${db.aoiTitle.size} AOI titles, ${db.factions.size} factions, ${db.mapRegions?.size ?? 0} map regions, ${db.mapAois?.size ?? 0} map AOIs, ${db.settlementDisplay.displayBuildings.size} settlement display prefabs`);
    } catch (e) {
      console.warn(`  WARN: RPFM unavailable (${(e as Error).message}). Building without DB names/colours.`);
    }
  } else {
    console.log('  --no-rpfm: skipping DB names/colours.');
  }

  const regions = buildRegions(hex, db);
  const aois = buildAois(hex, db);
  const settlements = buildSettlements(hex, regions);

  // Campaign startpos enrichment (optional): ownership, buildings, traits, settlement names, characters.
  let startpos: StartposData | null = null;
  let factions: FactionOut[] = [];
  let characters: CharacterOut[] = [];
  let settlementPlacements: SettlementPlacement[] = [];
  if (args.startpos) {
    if (!db) throw new Error('--startpos requires the RPFM game database (remove --no-rpfm and make sure RPFM is running).');
    console.log(`Reading startpos ${resolve(args.startpos)} ...`);
    const t0 = Date.now();
    startpos = extractStartpos(resolve(args.startpos));
    const world = buildWorldEnrichment(startpos, db, hex, regions, settlements);
    factions = world.factions;
    characters = world.characters;
    const spRegionByKey = new Map(startpos.regions.map((r) => [r.key, r]));
    settlementPlacements = settlements.flatMap((s, idx) => {
      if (s.type !== 'settlement') return [];
      const reg = regions[s.regionId];
      const sp = reg ? spRegionByKey.get(reg.key) : undefined;
      const primary = sp?.slots.find((sl) => sl.type === 'primary' && sl.buildingLevelKey)?.buildingLevelKey ?? null;
      const buildings = (sp?.slots ?? [])
        .filter((sl) => sl.type !== 'primary' && sl.buildingLevelKey && !sl.buildingLevelKey.includes('placeholder'))
        .map((sl) => ({ key: sl.buildingLevelKey as string, type: sl.type }));
      return [{
        settlementIndex: idx,
        settlementKey: sp?.settlementKey ?? null,
        regionKey: reg?.key ?? s.regionKey,
        primaryBuilding: primary,
        buildings,
        col: s.col, row: s.row,
      }];
    });
    const buildingCount = regions.reduce((n, r) => n + (r.buildings?.length ?? 0), 0);
    const traitCount = regions.reduce((n, r) => n + (r.traits?.length ?? 0), 0);
    console.log(`  startpos ${startpos.campaignKey ?? '?'}${startpos.season ? ` (${startpos.season})` : ''}: ${factions.length} factions, ${Object.keys(startpos.ownerships).length} owned regions, ${buildingCount} buildings, ${traitCount} region traits, ${characters.length} historical characters on map  [${Date.now() - t0} ms]`);
  }

  mkdirSync(outDir, { recursive: true });
  mkdirSync(join(outDir, 'raster'), { recursive: true });

  // hexes.bin
  const hexBin = encodeHexesBin(hex.width, hex.height, hex.arrays);
  writeFileSync(join(outDir, 'hexes.bin'), hexBin);

  // JSON files
  writeFileSync(join(outDir, 'regions.json'), JSON.stringify(regions));
  writeFileSync(join(outDir, 'settlements.json'), JSON.stringify(settlements));
  writeFileSync(join(outDir, 'aois.json'), JSON.stringify(aois));
  if (factions.length) {
    writeFileSync(join(outDir, 'factions.json'), JSON.stringify(factions));
    writeFileSync(join(outDir, 'characters.json'), JSON.stringify(characters));
  }

  // rasters
  let overlay: string | undefined;
  let minimap: string | undefined;
  if (args.overlay) {
    copyFileSync(resolve(args.overlay), join(outDir, 'raster', 'overlay.webp'));
    overlay = 'raster/overlay.webp';
  }
  if (args.minimap) {
    copyFileSync(resolve(args.minimap), join(outDir, 'raster', 'minimap.webp'));
    minimap = 'raster/minimap.webp';
  }

  const groundKeys = [...hex.landGroundTypes, ...hex.seaGroundTypes];
  const groundLayer = {
    id: 'ground', name: 'Ground types', kind: 'hex-categorical' as const, field: 'ground' as const,
    group: 'base', defaultVisible: true,
    description: 'Terrain type of each hex (14 land + 6 sea ground types).',
    palette: groundPalette(groundKeys, hex.landGroundTypes.length),
  };
  const climateLayer = {
    id: 'climate', name: 'Climates', kind: 'hex-categorical' as const, field: 'climate' as const,
    group: 'base', defaultVisible: false,
    description: 'Climate zone of each hex.',
    palette: climatePalette(hex.climates),
  };
  const attritionLayer = {
    id: 'attrition', name: 'Attritions', kind: 'hex-categorical' as const, field: 'attrition' as const,
    group: 'base', defaultVisible: false,
    description: 'Attrition zones painted in the map template.',
    palette: attritionPalette(hex.attritions),
  };
  const factionLayer = factions.length ? {
    id: 'factions', name: 'Starting factions', kind: 'hex-categorical' as const, field: 'faction' as const,
    group: 'base', defaultVisible: false,
    description: 'Starting ownership of every land region by faction, extracted from the campaign startpos.',
    palette: factions.map((f) => ({ value: f.id, key: f.key, label: f.name, color: f.colour })),
  } : undefined;
  const characterLayer = characters.length ? {
    id: 'characters', name: 'Notable characters', kind: 'points', source: 'characters' as const, defaultVisible: false,
    description: 'Historical characters on the campaign map at start (position and faction from the startpos).',
    types: [ { key: 'character', label: 'Historical character', color: '#f2c14e' } ],
  } : undefined;

  // 3D terrain (optional)
  let terrainBlock: TerrainManifestBlock | undefined;
  if (args.terrain.length) {
    console.log('Building 3D terrain meshes ...');
    const terrain = buildTerrain({
      dirs: args.terrain.map((d) => resolve(d)),
      gridWidth: hex.width,
      gridHeight: hex.height,
      colSpacing: 1.5,
      rowSpacing: Math.sqrt(3),
      heightScale: args.terrainHeightScale,
      onLog: (msg) => console.log(msg),
    });
    mkdirSync(join(outDir, 'terrain'), { recursive: true });
    writeFileSync(join(outDir, 'terrain', 'meshes.bin'), terrain.meshesBin);
    writeFileSync(join(outDir, 'terrain', 'heights.bin'), terrain.heightsBin);
    terrainBlock = terrain.manifest;
    if (args.terrainBlend !== undefined || args.terrainTextures !== undefined) {
      if (args.terrainBlend === undefined || args.terrainTextures === undefined) {
        throw new Error('--terrain-blend and --terrain-textures must be given together');
      }
      console.log('Building terrain texture array + blend raster ...');
      const t0 = Date.now();
      const textures = buildTerrainTextures({
        blendDir: resolve(args.terrainBlend),
        texturesDir: resolve(args.terrainTextures),
        gridWidth: hex.width,
        gridHeight: hex.height,
        textureSize: args.terrainTextureSize,
        tileRepeat: args.terrainTextureRepeat,
        onLog: (msg) => console.log(msg),
      });
      mkdirSync(join(outDir, 'terrain', 'textures'), { recursive: true });
      writeFileSync(join(outDir, 'terrain', 'textures', 'albedo.bin'), textures.albedoBin);
      writeFileSync(join(outDir, 'terrain', 'textures', 'blend.bin'), textures.blendBin);
      if (textures.materialBin) writeFileSync(join(outDir, 'terrain', 'textures', 'material.bin'), textures.materialBin);
      if (textures.snowBin) writeFileSync(join(outDir, 'terrain', 'textures', 'snow.bin'), textures.snowBin);
      if (textures.detailBin) writeFileSync(join(outDir, 'terrain', 'textures', 'detail.bin'), textures.detailBin);
      terrainBlock.textures = textures.manifest;
      console.log(`  textures built in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    }
  } else if (args.terrainBlend !== undefined || args.terrainTextures !== undefined) {
    throw new Error('--terrain-blend / --terrain-textures require --terrain');
  }

  // Vegetation / tree scatter (optional, requires terrain)
  let vegetationBlock: VegetationManifestBlock | undefined;
  if (args.trees !== undefined || args.vegetation !== undefined) {
    if (args.trees === undefined || args.vegetation === undefined) throw new Error('--trees and --vegetation must be given together');
    if (!terrainBlock) throw new Error('--trees/--vegetation require --terrain');
    console.log('Building vegetation scatter (trees, rocks, foliage) ...');
    const veg = buildVegetation({
      treeList: resolve(args.trees),
      modelsDir: resolve(args.vegetation),
      outDir,
      lod: args.treeLod,
      scale: args.treeScale,
      textureSize: args.treeTextureSize,
      onLog: (msg) => console.log(msg),
    });
    vegetationBlock = veg.manifest;
  }

  // 3D settlement models (optional, requires terrain + startpos + RPFM display tables)
  let settlements3dBlock: Settlements3dManifestBlock | undefined;
  if (args.settlementModels !== undefined || args.settlementPrefabs !== undefined) {
    if (args.settlementModels === undefined || args.settlementPrefabs === undefined) {
      throw new Error('--settlement-models and --settlement-prefabs must be given together');
    }
    if (!terrainBlock) throw new Error('--settlement-models/--settlement-prefabs require --terrain');
    if (!startpos || !db) throw new Error('--settlement-models/--settlement-prefabs require --startpos and the RPFM game database');
    console.log('Building 3D settlement models ...');
    const s3d = buildSettlements3d({
      outDir,
      modelsDir: resolve(args.settlementModels),
      prefabsDir: resolve(args.settlementPrefabs),
      placements: settlementPlacements,
      displayDb: db.settlementDisplay,
      scale: args.settlementScale,
      lod: args.settlementLod,
      textureSize: args.settlementTextureSize,
      onLog: (msg) => console.log(msg),
    });
    settlements3dBlock = s3d.manifest;
  }

  const mapId = args.mapId ?? hex.campaignMapName;
  const manifest = {
    schemaVersion: 1,
    mapId,
    title: args.title ?? `Total War: THREE KINGDOMS — ${mapId}`,
    game: hex.gameName || 'three_kingdoms',
    builtAt: new Date().toISOString(),
    source: {
      hexFile: basename(hexPath),
      hexMinorVersion: `0x${hex.minor.toString(16)}`,
      template: 'CAIME / Campaign Map Toolkit template',
      rpfmDb: db !== null,
      ...(startpos ? {
        startpos: {
          file: basename(resolve(args.startpos!)),
          campaign: startpos.campaignKey,
          season: startpos.season,
        },
      } : {}),
    },
    grid: {
      width: hex.width, height: hex.height,
      layout: 'flat-top-odd-q',
      rowZero: 'bottom',
      size: 1,
      colSpacing: 1.5,
      rowSpacing: Math.sqrt(3),
      oddColOffset: Math.sqrt(3) / 2,
    },
    counts: {
      hexes: hex.count,
      regions: regions.length,
      landRegions: hex.landRegions.length,
      seaRegions: hex.seaRegions.length,
      areasOfInterest: aois.length,
      settlements: settlements.filter((s) => s.type === 'settlement').length,
      ports: settlements.filter((s) => s.type === 'port').length,
      ...(terrainBlock ? {
        terrainVertices: terrainBlock.counts.vertices,
        terrainTriangles: terrainBlock.counts.triangles,
      } : {}),
      ...(vegetationBlock ? {
        vegetationInstances: vegetationBlock.counts.instances,
        vegetationTypes: vegetationBlock.counts.types,
      } : {}),
      ...(settlements3dBlock ? {
        settlementModels: settlements3dBlock.counts.models,
        settlementInstances: settlements3dBlock.counts.instances,
        settlementTriangles: settlements3dBlock.counts.triangles,
        settlementSlotBuildings: settlements3dBlock.counts.slotBuildings,
        settlementSlotInstances: settlements3dBlock.counts.slotInstances,
        settlementSlotTriangles: settlements3dBlock.counts.slotTriangles,
        settlementFillerSlots: settlements3dBlock.counts.fillerSlots,
        settlementFillerInstances: settlements3dBlock.counts.fillerInstances,
        settlementFillerTriangles: settlements3dBlock.counts.fillerTriangles,
      } : {}),
      ...(factions.length ? { factions: factions.length, characters: characters.length } : {}),
    },
    files: {
      hexes: 'hexes.bin', regions: 'regions.json', settlements: 'settlements.json', aois: 'aois.json',
      ...(factions.length ? { factions: 'factions.json', characters: 'characters.json' } : {}),
    },
    baseStyles: [...(factions.length ? ['ground', 'climate', 'attrition', 'factions'] : ['ground', 'climate', 'attrition'])],
    layers: [
      groundLayer,
      climateLayer,
      attritionLayer,
      ...(factionLayer ? [factionLayer] : []),
      { id: 'borders', name: 'Region borders', kind: 'hex-edge', edge: 'border', color: '#05090d', width: 0.06, widthTerrain: 0.2, defaultVisible: true, description: 'Edges where neighbouring hexes belong to different regions.' },
      { id: 'roads', name: 'Roads', kind: 'hex-edge', edge: 'road', color: '#f4c552', width: 0.085, widthTerrain: 0.28, defaultVisible: true, description: 'Road network (edge masks).' },
      { id: 'rivers', name: 'Rivers', kind: 'hex-edge', edge: 'river', color: '#4fb0ff', width: 0.105, widthTerrain: 0.3, defaultVisible: true, description: 'Flow network of rivers (edge masks).' },
      { id: 'trade', name: 'Trade routes', kind: 'hex-edge', edge: 'trade', color: '#ff7ad9', width: 0.07, widthTerrain: 0.24, defaultVisible: false, description: 'Sea and land trade route network.' },
      { id: 'settlements', name: 'Settlements & ports', kind: 'points', source: 'settlements', defaultVisible: true, description: 'Town-slot clusters (main settlements and ports).',
        types: [ { key: 'settlement', label: 'Settlement', color: '#f2c14e' }, { key: 'port', label: 'Port', color: '#59b7ff' } ] },
      { id: 'aois', name: 'Areas of interest', kind: 'points', source: 'aois', defaultVisible: true, description: 'Special marked hex areas (mountains, great wall, rivers, forests...).',
        types: [ { key: 'aoi', label: 'Area of interest', color: '#3ddc97' } ] },
      ...(characterLayer ? [characterLayer] : []),
      ...(vegetationBlock ? [
        { id: 'vegetation', name: 'Trees & rocks', kind: 'vegetation', color: '#8fce5a', defaultVisible: true, description: 'Campaign tree, bamboo, shrub, rock and farm-foliage scatter from trees.campaign_tree_list (shown in Terrain 3D).' },
      ] : []),
      ...(settlements3dBlock ? [
        { id: 'settlements3d', name: 'Settlement models', kind: 'settlements3d', color: '#e8c98a', defaultVisible: true, description: '3D settlement models: walls, gates, towers, gate-pass gatehouses and platforms from BMD layout prefabs, district and port buildings on slot anchors, and generic empty-slot filler props on unoccupied anchors (shown in Terrain 3D).' },
      ] : []),
    ],
    render: { relief: { minHeight: 0.07, maxHeight: 0.52 }, gap: 0.965 },
    raster: overlay || minimap ? { ...(overlay ? { overlay } : {}), ...(minimap ? { minimap } : {}) } : undefined,
    ...(terrainBlock ? { terrain: terrainBlock } : {}),
    ...(vegetationBlock ? { vegetation: vegetationBlock } : {}),
    ...(settlements3dBlock ? { settlements3d: settlements3dBlock } : {}),
  };
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

  const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;
  console.log('\nBundle written to ' + outDir);
  console.log(`  manifest.json     ${kb(statSync(join(outDir, 'manifest.json')).size)}`);
  console.log(`  hexes.bin         ${kb(hexBin.length)}`);
  console.log(`  regions.json      ${kb(statSync(join(outDir, 'regions.json')).size)}  (${regions.length} regions)`);
  console.log(`  settlements.json  ${kb(statSync(join(outDir, 'settlements.json')).size)}  (${manifest.counts.settlements} settlements, ${manifest.counts.ports} ports)`);
  console.log(`  aois.json         ${kb(statSync(join(outDir, 'aois.json')).size)}  (${aois.length} AOIs)`);
  if (factions.length) {
    console.log(`  factions.json     ${kb(statSync(join(outDir, 'factions.json')).size)}  (${factions.length} factions)`);
    console.log(`  characters.json   ${kb(statSync(join(outDir, 'characters.json')).size)}  (${characters.length} historical characters on map)`);
  }
  if (overlay) console.log(`  raster/overlay.webp`);
  if (minimap) console.log(`  raster/minimap.webp`);
  if (settlements3dBlock) {
    const s3 = settlements3dBlock;
    console.log(`  settlements/models.bin    ${kb(statSync(join(outDir, 'settlements', 'models.bin')).size)}  (${s3.counts.models} models, ${s3.counts.parts} parts)`);
    console.log(`  settlements/instances.bin ${kb(statSync(join(outDir, 'settlements', 'instances.bin')).size)}  (${s3.counts.instances.toLocaleString()} instances across ${s3.counts.settlements} settlements, ${s3.counts.triangles.toLocaleString()} tris)`);
    console.log(`  settlements/tex/          ${s3.textures.length} base-colour textures`);
  }
  if (terrainBlock) {
    console.log(`  terrain/meshes.bin  ${kb(statSync(join(outDir, 'terrain', 'meshes.bin')).size)}  (${terrainBlock.counts.meshes} meshes, ${terrainBlock.counts.vertices.toLocaleString()} verts, ${terrainBlock.counts.triangles.toLocaleString()} tris)`);
    console.log(`  terrain/heights.bin ${kb(statSync(join(outDir, 'terrain', 'heights.bin')).size)}  (${hex.width}×${hex.height} elevation raster)`);
    if (terrainBlock.textures) {
      const t = terrainBlock.textures;
      console.log(`  terrain/textures/albedo.bin ${kb(statSync(join(outDir, 'terrain', 'textures', 'albedo.bin')).size)}  (${t.counts.layers} layers × ${t.counts.size}px RGBA, ${t.counts.usedLayers} used)`);
      console.log(`  terrain/textures/blend.bin  ${kb(statSync(join(outDir, 'terrain', 'textures', 'blend.bin')).size)}  (${t.counts.blendWidth}×${t.counts.blendHeight} layer indices, ${t.blendTexelsPerCell} texels/cell)`);
      if (t.material) console.log(`  terrain/textures/material.bin ${kb(statSync(join(outDir, 'terrain', 'textures', 'material.bin')).size)}  (${t.material.counts.layers} layers × ${t.material.counts.size}px normal XY + roughness + occlusion)`);
      if (t.snow) console.log(`  terrain/textures/snow.bin     ${kb(statSync(join(outDir, 'terrain', 'textures', 'snow.bin')).size)}  (${t.snow.counts.seasons} seasonal ${t.snow.counts.width}×${t.snow.counts.height} masks + ${t.snow.counts.albedoSize}px snow albedo)`);
      if (t.detail) console.log(`  terrain/textures/detail.bin   ${kb(statSync(join(outDir, 'terrain', 'textures', 'detail.bin')).size)}  (${t.detail.size}px R8 macro tile, repeat ${t.detail.tileRepeat} world units)`);
    }
  }
  if (vegetationBlock) {
    console.log(`  vegetation/models.bin     ${kb(statSync(join(outDir, 'vegetation', 'models.bin')).size)}  (${vegetationBlock.counts.types} types, ${vegetationBlock.counts.vertices.toLocaleString()} verts)`);
    console.log(`  vegetation/instances.bin  ${kb(statSync(join(outDir, 'vegetation', 'instances.bin')).size)}  (${vegetationBlock.counts.instances.toLocaleString()} instances: ${vegetationBlock.counts.trees} trees, ${vegetationBlock.counts.rocks} rocks/shrubs, ${vegetationBlock.counts.foliage} foliage)`);
    console.log(`  vegetation/tex/*.webp     ${vegetationBlock.textures.length} textures`);
  }
}

main().catch((e) => {
  console.error('ERROR:', e.message ?? e);
  process.exit(1);
});
