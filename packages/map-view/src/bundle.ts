import { NONE_U16 } from './types';
import type {
  AoiInfo, Bundle, CharacterInfo, FactionInfo, MapManifest, RegionInfo, SettlementInfo,
} from './types';

const HEXES_MAGIC = 'TKHX';
const HEXES_VERSION = 1;

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to load ${url} (HTTP ${res.status})`);
  return (await res.json()) as T;
}

/**
 * Loads a tk-map MapBundle from `baseUrl` (must end with '/').
 * Binary layout documented in docs/bundle-format.md.
 */
export async function loadBundle(baseUrl: string): Promise<Bundle> {
  const base = baseUrl.endsWith('/') ? baseUrl : baseUrl + '/';
  const manifest = await fetchJson<MapManifest>(base + 'manifest.json');
  if (manifest.schemaVersion !== 1) throw new Error(`Unsupported bundle schemaVersion ${manifest.schemaVersion}`);

  const [regions, settlements, aois, factions, characters, hexBuf] = await Promise.all([
    fetchJson<RegionInfo[]>(base + manifest.files.regions),
    fetchJson<SettlementInfo[]>(base + manifest.files.settlements),
    fetchJson<AoiInfo[]>(base + manifest.files.aois),
    manifest.files.factions ? fetchJson<FactionInfo[]>(base + manifest.files.factions) : Promise.resolve([] as FactionInfo[]),
    manifest.files.characters ? fetchJson<CharacterInfo[]>(base + manifest.files.characters) : Promise.resolve([] as CharacterInfo[]),
    fetch(base + manifest.files.hexes).then((r) => {
      if (!r.ok) throw new Error(`Failed to load hexes.bin (HTTP ${r.status})`);
      return r.arrayBuffer();
    }),
  ]);

  const view = new DataView(hexBuf);
  const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  if (magic !== HEXES_MAGIC) throw new Error(`hexes.bin has bad magic "${magic}"`);
  const version = view.getUint16(4, true);
  if (version !== HEXES_VERSION) throw new Error(`Unsupported hexes.bin version ${version}`);
  const width = view.getUint32(8, true);
  const height = view.getUint32(12, true);
  const count = view.getUint32(16, true);
  if (width !== manifest.grid.width || height !== manifest.grid.height)
    throw new Error('hexes.bin dimensions do not match manifest.grid');
  if (count !== width * height) throw new Error('hexes.bin count mismatch');

  const offsets: number[] = [];
  for (let i = 0; i < 13; i++) offsets.push(view.getUint32(20 + i * 4, true));
  const [offRegion, offAoi, offGround, offClimate, offAttrition, offFlags, offRoad, offRiver, offTrade, offBorder, offSlot, offRestriction, offRelief] = offsets;

  const region = new Uint16Array(hexBuf, offRegion, count);
  const aoi = new Uint16Array(hexBuf, offAoi, count);
  const ground = new Uint8Array(hexBuf, offGround, count);
  const climate = new Uint8Array(hexBuf, offClimate, count);
  const attrition = new Uint8Array(hexBuf, offAttrition, count);
  const flags = new Uint8Array(hexBuf, offFlags, count);
  const road = new Uint8Array(hexBuf, offRoad, count);
  const river = new Uint8Array(hexBuf, offRiver, count);
  const trade = new Uint8Array(hexBuf, offTrade, count);
  const border = new Uint8Array(hexBuf, offBorder, count);
  const slot = new Int8Array(hexBuf, offSlot, count);
  const restriction = new Uint8Array(hexBuf, offRestriction, count);
  const relief = new Uint8Array(hexBuf, offRelief, count);

  const { minHeight, maxHeight } = manifest.render.relief;
  const topY = new Float32Array(count);
  for (let i = 0; i < count; i++) topY[i] = minHeight + (relief[i] / 255) * (maxHeight - minHeight);

  // Per-hex starting faction derived from the region ownership (startpos enrichment).
  const faction = new Uint8Array(count).fill(0xff);
  if (factions.length) {
    for (let i = 0; i < count; i++) {
      const rid = region[i];
      if (rid === NONE_U16) continue;
      const fid = regions[rid]?.factionId;
      if (fid !== undefined && fid >= 0 && fid < 255) faction[i] = fid;
    }
  }

  // Optional elevation raster (terrain/heights.bin, format in docs/bundle-format.md).
  let elevation: Uint16Array | null = null;
  if (manifest.terrain?.heights) {
    const hres = await fetch(base + manifest.terrain.heights);
    if (!hres.ok) throw new Error(`Failed to load ${manifest.terrain.heights} (HTTP ${hres.status})`);
    const hbuf = await hres.arrayBuffer();
    const hv = new DataView(hbuf);
    const hmagic = String.fromCharCode(hv.getUint8(0), hv.getUint8(1), hv.getUint8(2), hv.getUint8(3));
    if (hmagic !== 'TKHG') throw new Error(`heights.bin has bad magic "${hmagic}"`);
    if (hv.getUint16(4, true) !== 1) throw new Error(`Unsupported heights.bin version ${hv.getUint16(4, true)}`);
    const hw = hv.getUint32(8, true), hh = hv.getUint32(12, true);
    if (hw !== width || hh !== height) throw new Error('heights.bin dimensions do not match hexes.bin');
    elevation = new Uint16Array(hbuf, hv.getUint16(6, true) || 16, count);
  }

  return {
    baseUrl: base, manifest, width, height, count,
    region, aoi, ground, climate, attrition, faction, flags, road, river, trade, border, slot, restriction, relief,
    topY, elevation, regions, settlements, aois, factions, characters,
  };
}
