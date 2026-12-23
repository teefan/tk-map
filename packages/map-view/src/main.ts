import './style.css';
import { loadBundle } from './bundle';
import { MapViewer, type HoverInfo, type Selection } from './viewer';
import type { Bundle, CategoricalField, CategoricalLayer, PaletteEntry, ViewMode } from './types';
import type { TerrainSurface } from './terrain';
import {
  FLAG_BEACH, FLAG_BRIDGE, FLAG_CLIFF, FLAG_IMPASSABLE, FLAG_SEA, FLAG_SPRAWL, NONE_U16,
} from './types';
import { popcount6 } from './hexmath';
import { cellHeightWorld, hasElevation } from './elevation';

const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => document.querySelector(sel) as T;
const $$ = <T extends HTMLElement = HTMLElement>(sel: string): T[] => Array.from(document.querySelectorAll(sel)) as T[];
const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

function setLoading(text: string): void {
  const el = $('#loading-text');
  if (el) el.textContent = text;
}
function hideLoading(): void {
  const el = $('#loading');
  if (el) el.style.display = 'none';
}
function showError(msg: string): void {
  const el = $('#loading');
  if (!el) return;
  el.innerHTML = `<div style="max-width:560px;text-align:center;line-height:1.65">
    <strong style="color:#ffd0d0;font-size:15px">Could not load the map bundle</strong><br>
    <span style="color:#8ea3b8">${esc(msg)}</span><br><br>
    <span style="color:#5f7389;font-size:12px">Build one with <code>npm run bundle:3k -- --hex … --out ~/.local/share/tk-master/maps/&lt;map&gt;</code></span>
  </div>`;
}

interface SearchItem {
  kind: 'region' | 'settlement' | 'port' | 'aoi' | 'character';
  name: string;
  sub: string;
  col: number;
  row: number;
  regionId: number;
  color: string;
  labelKey?: string;
  characterId?: number;
}

async function boot(): Promise<void> {
  const params = new URLSearchParams(location.search);
  const bundleUrl = params.get('bundle') || '/maps/3k_dlc07_main_map/';
  setLoading('Loading map bundle…');

  let bundle: Bundle;
  try {
    bundle = await loadBundle(bundleUrl);
  } catch (e) {
    showError((e as Error).message);
    return;
  }
  await new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  setLoading('Building 3D map…');

  const stage = $('#stage');
  const labelsEl = $('#labels');
  const paletteByField = new Map<string, Map<number, PaletteEntry>>();
  for (const layer of bundle.manifest.layers) {
    if (layer.kind === 'hex-categorical') {
      const m = new Map<number, PaletteEntry>();
      for (const p of layer.palette) m.set(p.value, p);
      paletteByField.set(layer.field, m);
    }
  }
  const label = (field: CategoricalField, value: number): string => {
    if (value === 0xff) return '—';
    return paletteByField.get(field)?.get(value)?.label ?? '—';
  };

  // ---- inspector rendering (needs bundle + label helper)
  let viewer: MapViewer;
  const ensureLayer = (id: string): void => {
    const cb = document.querySelector<HTMLInputElement>(`#layer-options input[data-layer="${id}"]`);
    if (cb && !cb.checked) { cb.checked = true; viewer.setLayerVisible(id, true); }
  };
  const renderInspector = (sel: Selection | null): void => {
    const host = $('#inspector');
    if (!sel || (sel.regionId < 0 && sel.hexIndex < 0 && sel.characterId === undefined)) { host.innerHTML = emptyInspectorHtml(bundle); return; }
    const region = sel.regionId >= 0 ? bundle.regions[sel.regionId] : undefined;
    let html = '';
    if (sel.characterId !== undefined) html += characterCardHtml(bundle, sel.characterId);
    if (region) {
      const fac = region.factionId !== undefined ? bundle.factions[region.factionId] : undefined;
      const settlement = bundle.settlements.find((s) => s.regionId === region.id && s.type === 'settlement');
      const buildings = region.buildings ?? [];
      const primary = buildings.find((b) => b.type === 'primary');
      const extra = buildings.filter((b) => b !== primary && b.type !== 'port');
      const notables = bundle.characters.filter((c) => c.regionId === region.id);
      const chips: string[] = [];
      chips.push(region.isSea ? '<span class="tag tag-info">Sea region</span>' : '<span class="tag tag-jade">Land region</span>');
      if (region.isCapital) chips.push('<span class="tag tag-gold">Provincial capital</span>');
      chips.push(region.playable ? '<span class="tag tag-jade">Playable</span>' : '<span class="tag tag-muted">Non-playable</span>');
      let kv = '';
      if (fac) {
        kv += `<dt>Start owner</dt><dd><span class="dot-colour" style="background:${esc(fac.colour)}"></span>${esc(fac.name)}${fac.playable ? ' <span class="muted">· playable</span>' : ''}${fac.groupName ? ` <span class="muted">· ${esc(fac.groupName)}</span>` : ''}</dd>`;
      }
      if (settlement) kv += `<dt>Main settlement</dt><dd>${esc(settlement.name)}</dd>`;
      if (primary) kv += `<dt>${(primary.chain ?? '').startsWith('3k_city') ? 'Settlement tier' : 'Specialty'}</dt><dd>${esc(primary.name)}</dd>`;
      if (extra.length) kv += `<dt>Buildings</dt><dd class="tag-row">${extra.map((b) => `<span class="tag tag-muted" title="${esc(b.key)}">${esc(b.name)}</span>`).join('')}</dd>`;
      if (region.traits?.length) kv += `<dt>Region traits</dt><dd class="tag-row">${region.traits.map((t) => `<span class="tag tag-info" title="${esc(t.description)}">${esc(t.name)}</span>`).join('')}</dd>`;
      if (notables.length) kv += `<dt>Notables</dt><dd class="tag-row">${notables.map((c) => `<button type="button" class="char-link" data-char-id="${c.id}" style="--char-color:${esc(c.colour)}">${esc(c.name)}</button>`).join('')}</dd>`;
      kv += `<dt>Region key</dt><dd class="mono">${esc(region.key)}</dd>
          <dt>Colour</dt><dd class="mono">${esc(region.colour)}</dd>
          <dt>Centroid</dt><dd>col ${region.centroid.col}, row ${region.centroid.row}</dd>`;
      html += `<div class="insp-title"><span class="dot-colour" style="background:${esc(region.colour)}"></span>${esc(region.name)}</div>
        <div class="insp-sub">${esc(region.provinceName ? `${region.provinceName} province` : 'No province')} · ${region.hexCount.toLocaleString()} hexes</div>
        <div class="chips">${chips.join('')}</div>
        <dl class="kv">${kv}</dl>`;
    } else if (sel.characterId === undefined) {
      html += `<div class="insp-title">Unassigned area</div><div class="insp-sub">This hex belongs to no region.</div>`;
    }
    if (sel.hexIndex >= 0) html += hexSectionHtml(bundle, sel.hexIndex, label);
    html += `<div class="insp-actions">
      ${region ? '<button class="btn btn-sm" id="insp-focus" type="button">Focus region</button>' : ''}
      <button class="btn btn-sm" id="insp-clear" type="button">Clear</button>
    </div>`;
    host.innerHTML = html;
    $('#insp-focus')?.addEventListener('click', () => { if (region) viewer.focusRegion(region.id); });
    $('#insp-clear')?.addEventListener('click', () => viewer.selectRegion(null));
    host.querySelectorAll<HTMLButtonElement>('[data-char-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.dataset.charId);
        if (!Number.isFinite(id)) return;
        ensureLayer('characters');
        viewer.focusCharacter(id);
      });
    });
  };

  // ---- hover tooltip rendering
  const renderHover = (info: HoverInfo | null): void => {
    const tip = $('#tooltip');
    if (!info) { tip.hidden = true; return; }
    const reg = info.region;
    const elev = info.elevation !== undefined ? ` · elev ${info.elevation.toFixed(1)}` : '';
    const fac = info.factionName
      ? `<span style="color:${esc(info.factionColour ?? '#f2c14e')};font-weight:700">${esc(info.factionName)}</span> · `
      : '';
    tip.innerHTML = `<div class="t-name"><span class="t-dot" style="background:${esc(reg?.colour ?? '#555')}"></span>${esc(reg?.name ?? 'Unassigned area')}</div>
      <div class="t-row">${fac}${esc(info.groundLabel)}${info.climateLabel !== '—' ? ` · ${esc(info.climateLabel)} climate` : ''}</div>
      <div class="t-row">col ${info.col}, row ${info.row}${elev} — click to inspect</div>`;
    tip.hidden = false;
    const rect = stage.getBoundingClientRect();
    let x = info.clientX - rect.left + 16;
    let y = info.clientY - rect.top + 16;
    const tw = tip.offsetWidth || 210;
    const th = tip.offsetHeight || 66;
    if (x + tw > rect.width - 8) x = info.clientX - rect.left - tw - 12;
    if (y + th > rect.height - 8) y = info.clientY - rect.top - th - 12;
    tip.style.left = `${Math.max(6, x)}px`;
    tip.style.top = `${Math.max(6, y)}px`;
  };

  try {
    viewer = new MapViewer({
      canvas: $('#canvas') as HTMLCanvasElement,
      stage,
      labelsEl,
      minimapCanvas: $('#minimap') as HTMLCanvasElement,
      bundle,
      callbacks: {
        onHover: renderHover,
        onSelect: renderInspector,
        onModeChange: (mode) => syncModeButtons(mode),
        onBusy: (text) => {
          const el = $('#loading');
          if (!el) return;
          if (text) {
            const t = $('#loading-text');
            if (t) t.textContent = text;
            el.style.display = 'flex';
          } else {
            el.style.display = 'none';
          }
        },
      },
    });
  } catch (e) {
    showError(`The 3D renderer failed to start: ${(e as Error).message}`);
    return;
  }
  await viewer.initRaster();
  hideLoading();

  // ---- header / footer chrome
  const m = bundle.manifest;
  document.title = `${m.title} · TK Map`;
  $('#map-title').textContent = m.title;
  $('#map-sub').textContent = `${m.grid.width}×${m.grid.height} · ${m.counts.hexes.toLocaleString()} hexes`;
  $('#left-stats').textContent = `${m.counts.regions} regions · ${m.counts.settlements} settlements · ${m.counts.ports} ports · ${m.counts.areasOfInterest} AOIs`;
  $('#bundle-info').innerHTML = `${esc(m.mapId)} · ${esc(m.game)} · schema v${m.schemaVersion}<br>${m.source.rpfmDb ? 'names & colours: game DB via RPFM' : 'offline build (fallback names)'} · built ${esc(new Date(m.builtAt).toLocaleDateString())}`;

  // ---- left panel: base styles / overlays / modes / legend
  const catLayers = m.layers.filter((l): l is CategoricalLayer => l.kind === 'hex-categorical');
  const initialBase = catLayers.find((l) => l.defaultVisible) ?? catLayers[0];

  const baseEl = $('#base-options');
  baseEl.innerHTML = catLayers.map((l) =>
    `<label class="option" title="${esc(l.description ?? '')}"><input type="radio" name="base" value="${esc(l.id)}" ${l.id === initialBase.id ? 'checked' : ''}><span class="opt-name">${esc(l.name)}</span></label>`).join('');
  baseEl.addEventListener('change', (e) => {
    const input = e.target as HTMLInputElement;
    if (input.name !== 'base' || !input.checked) return;
    viewer.setBaseStyle(input.value);
    const layer = catLayers.find((l) => l.id === input.value);
    if (layer) updateLegend(layer);
  });

  const updateLegend = (layer: CategoricalLayer): void => {
    const el = $('#legend');
    const groups: Array<[string, PaletteEntry[]]> = layer.field === 'ground'
      ? [['Land', layer.palette.filter((p) => p.group !== 'sea')], ['Sea', layer.palette.filter((p) => p.group === 'sea')]]
      : [['', layer.palette]];
    let html = '';
    for (const [title, entries] of groups) {
      if (!entries.length) continue;
      if (title) html += `<div class="leg-head">${esc(title)}</div>`;
      html += entries.map((p) => `<div class="leg-item"><span class="swatch" style="background:${esc(p.color)}"></span><span title="${esc(p.label)}">${esc(p.label)}</span></div>`).join('');
    }
    el.innerHTML = html;
  };
  updateLegend(initialBase);

  const overlayEl = $('#layer-options');
  overlayEl.innerHTML = m.layers.filter((l) => l.kind !== 'hex-categorical').map((l) => {
    const swatch = l.kind === 'hex-edge' || l.kind === 'vegetation' || l.kind === 'settlements3d' ? l.color : (l.types[0]?.color ?? '#888888');
    return `<label class="option" title="${esc(l.description ?? '')}">
      <input type="checkbox" data-layer="${esc(l.id)}" ${l.defaultVisible ? 'checked' : ''}>
      <span class="swatch" style="background:${esc(swatch)}"></span>
      <span class="opt-name">${esc(l.name)}</span>
    </label>`;
  }).join('');
  overlayEl.addEventListener('change', (e) => {
    const input = e.target as HTMLInputElement;
    const id = input.dataset.layer;
    if (id) viewer.setLayerVisible(id, input.checked);
  });

  const hasPaper = Boolean(m.raster?.overlay);
  const hasTerrain = Boolean(m.terrain);
  const hasTex = Boolean(m.terrain?.textures);
  const modeEl = $('#mode-options');
  modeEl.innerHTML = `
    <button type="button" data-mode="hex" class="active" title="Abstract hex board (fastest, clearest data layers)">Hex board</button>
    <button type="button" data-mode="terrain" ${hasTerrain ? 'title="Real 3D campaign terrain meshes from the game, coloured by the active layer"' : 'disabled title="This bundle has no 3D terrain"'}>Terrain 3D</button>
    <button type="button" data-mode="paper" ${hasPaper ? 'title="Illustrated paper map raster"' : 'disabled title="No raster overlay in this bundle"'}>Illustrated</button>`;
  modeEl.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest('button[data-mode]') as HTMLButtonElement | null;
    if (!btn || btn.disabled) return;
    viewer.setMode(btn.dataset.mode as ViewMode);
  });

  // ---- terrain surface switch (terrain bundles with base-colour textures)
  const surfaceGroup = $('#surface-group');
  const surfaceEl = $('#surface-options');
  if (surfaceGroup && surfaceEl) {
    if (hasTex) {
      surfaceGroup.hidden = false;
      const tx = m.terrain?.textures;
      if (tx) {
        const bits = [`${tx.counts.layers} game textures`, `${tx.counts.size}px`, `blended per ${tx.blendTexelsPerCell}/cell`];
        if (tx.material) bits.push('normal + roughness');
        if (tx.snow) bits.push(`${tx.snow.counts.seasons} snow seasons`);
        if (tx.detail) bits.push('detail tile');
        $('#surface-meta').textContent = bits.join(' · ');
      }
      surfaceEl.addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest('button[data-surface]') as HTMLButtonElement | null;
        if (!btn) return;
        viewer.setTerrainSurface(btn.dataset.surface as TerrainSurface);
        $$('#surface-options button').forEach((b) => b.classList.toggle('active', b === btn));
      });

      // Season selector (snow masks + seasonal tree textures) and material toggles.
      const seasonRow = $('#season-row');
      const seasonSelect = $('#season-select') as HTMLSelectElement | null;
      const normalRow = $('#opt-normal-row');
      const normalInput = $('#opt-normal') as HTMLInputElement | null;
      const detailRow = $('#opt-detail-row');
      const detailInput = $('#opt-detail') as HTMLInputElement | null;
      let anyControl = false;
      const seasons: Array<{ id: string; name: string }> = tx?.snow?.seasons?.length
        ? tx.snow.seasons.map((s) => ({ id: s.id, name: s.name }))
        : (m.vegetation?.seasonTextures
          ? [{ id: 'default', name: 'Default' }, ...Object.keys(m.vegetation.seasonTextures).map((id) => ({ id, name: id.charAt(0).toUpperCase() + id.slice(1) }))]
          : []);
      if (seasonRow && seasonSelect && seasons.length > 1) {
        seasonSelect.innerHTML = seasons.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
        seasonSelect.value = tx?.snow?.defaultSeason ?? 'default';
        seasonSelect.addEventListener('change', () => viewer.setSeason(seasonSelect.value));
        seasonRow.hidden = false;
        anyControl = true;
      }
      if (normalRow && normalInput && tx?.material) {
        normalInput.addEventListener('change', () => viewer.setNormalMaps(normalInput.checked));
        normalRow.hidden = false;
        anyControl = true;
      }
      if (detailRow && detailInput && tx?.detail) {
        detailInput.addEventListener('change', () => viewer.setDetail(detailInput.checked));
        detailRow.hidden = false;
        anyControl = true;
      }
      const matBox = $('#terrain-material');
      if (matBox) matBox.hidden = !anyControl;
    } else {
      surfaceGroup.hidden = true;
    }
  }

  // ---- stage buttons
  $('#btn-top').addEventListener('click', () => viewer.topView());
  $('#btn-reset').addEventListener('click', () => viewer.resetView());

  // ---- search
  const searchItems = buildSearchIndex(bundle);
  const searchInput = $('#search') as HTMLInputElement;
  const resultsEl = $('#search-results');
  let activeIndex = -1;
  let currentHits: SearchItem[] = [];

  const closeResults = (): void => { resultsEl.hidden = true; activeIndex = -1; };
  const choose = (item: SearchItem): void => {
    closeResults();
    searchInput.value = item.name;
    searchInput.blur();
    const idx = item.row * bundle.width + item.col;
    if (item.kind === 'region') {
      viewer.flyToCell(item.col, item.row, 620);
      viewer.selectRegion(item.regionId);
    } else if (item.kind === 'character' && item.characterId !== undefined) {
      ensureLayer('characters');
      viewer.flyToCell(item.col, item.row, 360);
      viewer.selectCharacter(item.characterId, item.labelKey ?? null);
    } else {
      viewer.flyToCell(item.col, item.row, 320);
      viewer.selectHex(idx, item.labelKey ?? null);
    }
  };
  const renderResults = (): void => {
    if (!currentHits.length) {
      resultsEl.innerHTML = `<div class="search-empty">No match. Try a region, settlement, character or area of interest name.</div>`;
      resultsEl.hidden = false;
      return;
    }
    resultsEl.innerHTML = currentHits.map((it, i) => `<div class="search-hit ${i === activeIndex ? 'active' : ''}" data-idx="${i}">
      <span class="h-dot" style="background:${esc(it.color)}"></span>
      <span class="h-main"><div class="h-name">${esc(it.name)}</div><div class="h-sub">${esc(it.sub)}</div></span>
      <span class="h-kind">${esc(it.kind === 'aoi' ? 'AOI' : it.kind === 'character' ? 'hero' : it.kind)}</span>
    </div>`).join('');
    resultsEl.hidden = false;
  };
  searchInput.addEventListener('input', () => {
    const q = searchInput.value.trim().toLowerCase();
    activeIndex = -1;
    if (!q) { closeResults(); return; }
    const starts: SearchItem[] = [];
    const includes: SearchItem[] = [];
    for (const it of searchItems) {
      const n = it.name.toLowerCase();
      if (n.startsWith(q)) starts.push(it);
      else if (n.includes(q) || it.sub.toLowerCase().includes(q)) includes.push(it);
      if (starts.length + includes.length > 120) break;
    }
    const rank: Record<string, number> = { region: 0, character: 1, settlement: 2, aoi: 3, port: 4 };
    const sorted = (a: SearchItem, b: SearchItem): number => (rank[a.kind] - rank[b.kind]) || a.name.localeCompare(b.name);
    currentHits = [...starts.sort(sorted), ...includes.sort(sorted)].slice(0, 24);
    renderResults();
  });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && currentHits.length) {
      e.preventDefault();
      activeIndex = (activeIndex + 1) % currentHits.length;
      renderResults();
    } else if (e.key === 'ArrowUp' && currentHits.length) {
      e.preventDefault();
      activeIndex = (activeIndex - 1 + currentHits.length) % currentHits.length;
      renderResults();
    } else if (e.key === 'Enter') {
      const pick = currentHits[activeIndex >= 0 ? activeIndex : 0];
      if (pick) { e.preventDefault(); choose(pick); }
    } else if (e.key === 'Escape') {
      closeResults();
      searchInput.blur();
    }
  });
  resultsEl.addEventListener('mousedown', (e) => {
    e.preventDefault(); // keep focus so blur doesn't close before click
    const hit = (e.target as HTMLElement).closest('.search-hit') as HTMLElement | null;
    if (hit) {
      const item = currentHits[Number(hit.dataset.idx)];
      if (item) choose(item);
    }
  });
  searchInput.addEventListener('blur', () => setTimeout(closeResults, 120));
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && document.activeElement !== searchInput) {
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
    }
  });

  renderInspector(null);
}

function syncModeButtons(mode: ViewMode): void {
  $$('#mode-options button').forEach((b) => b.classList.toggle('active', (b as HTMLButtonElement).dataset.mode === mode));
}

function emptyInspectorHtml(bundle: Bundle): string {
  const m = bundle.manifest;
  return `<div class="insp-empty">
    <strong>Explore the map.</strong><br>
    Click any hex to inspect its region, terrain, climate, roads, rivers, trade routes, town slots and areas of interest.
    Hover for a quick readout, drag to orbit, right-drag to pan, wheel to zoom. Search above (or press <code>/</code>) to fly to a place.
  </div>
  <div class="section-label">This bundle</div>
  <dl class="kv">
    <dt>Hex grid</dt><dd>${m.grid.width} × ${m.grid.height} = ${m.counts.hexes.toLocaleString()} hexes</dd>
    <dt>Regions</dt><dd>${m.counts.landRegions} land · ${m.counts.seaRegions} sea</dd>
    <dt>Settlements</dt><dd>${m.counts.settlements} settlements · ${m.counts.ports} ports</dd>
    <dt>AOIs</dt><dd>${m.counts.areasOfInterest} painted areas</dd>
    ${m.terrain ? `<dt>3D terrain</dt><dd>${m.terrain.counts.meshes} meshes (${m.terrain.counts.landMeshes} land · ${m.terrain.counts.seaMeshes} sea · ${m.terrain.counts.waterMeshes} rivers) · ${m.terrain.counts.vertices.toLocaleString()} verts · ${m.terrain.counts.triangles.toLocaleString()} tris</dd>` : ''}
    ${m.terrain?.textures ? `<dt>Terrain textures</dt><dd>${m.terrain.textures.counts.layers} game base-colour layers (${m.terrain.textures.counts.size}px, ${m.terrain.textures.counts.usedLayers} used) · blend ${m.terrain.textures.counts.blendWidth}×${m.terrain.textures.counts.blendHeight} · repeat ${m.terrain.textures.tileRepeat} world units</dd>` : ''}
    ${m.terrain?.textures?.material ? `<dt>Material maps</dt><dd>${m.terrain.textures.material.counts.layers} packed normal + roughness + occlusion layers (${m.terrain.textures.material.counts.size}px)</dd>` : ''}
    ${m.terrain?.textures?.snow ? `<dt>Snow seasons</dt><dd>${m.terrain.textures.snow.counts.seasons} masks (${m.terrain.textures.snow.counts.width}×${m.terrain.textures.snow.counts.height}, ${m.terrain.textures.snow.counts.texelsPerCell}/cell) + ${m.terrain.textures.snow.counts.albedoSize}px albedo</dd>` : ''}
    ${m.terrain?.textures?.detail ? `<dt>Detail tile</dt><dd>${m.terrain.textures.detail.size}px macro overlay · repeat ${m.terrain.textures.detail.tileRepeat} world units</dd>` : ''}
    ${m.vegetation ? `<dt>Vegetation</dt><dd>${m.vegetation.counts.instances.toLocaleString()} instances (${m.vegetation.counts.trees.toLocaleString()} trees · ${m.vegetation.counts.rocks.toLocaleString()} rocks/shrubs · ${m.vegetation.counts.foliage} foliage) · ${m.vegetation.counts.types} model types · ${m.vegetation.counts.triangles.toLocaleString()} tris (LOD ${m.vegetation.render.lod})${m.vegetation.seasonTextures ? ` · seasonal atlases: ${esc(Object.keys(m.vegetation.seasonTextures).join(', '))}` : ''}</dd>` : ''}
    ${m.settlements3d ? `<dt>Settlement models</dt><dd>${m.settlements3d.counts.instances.toLocaleString()} instances across ${m.settlements3d.counts.settlements} settlements · ${m.settlements3d.counts.models} models / ${m.settlements3d.counts.parts} parts · ${m.settlements3d.counts.triangles.toLocaleString()} tris · ${m.settlements3d.textures.length} textures</dd>` : ''}
    ${m.settlements3d?.counts.slotBuildings ? `<dt>District buildings</dt><dd>${m.settlements3d.counts.slotBuildings.toLocaleString()} placed at slot anchors (${(m.settlements3d.counts.slotInstances ?? 0).toLocaleString()} instances · ${(m.settlements3d.counts.slotTriangles ?? 0).toLocaleString()} tris)</dd>` : ''}
    ${m.settlements3d?.counts.fillerSlots ? `<dt>Empty-slot filler props</dt><dd>${m.settlements3d.counts.fillerSlots.toLocaleString()} filled anchors (${(m.settlements3d.counts.fillerInstances ?? 0).toLocaleString()} instances · ${(m.settlements3d.counts.fillerTriangles ?? 0).toLocaleString()} tris${m.settlements3d.counts.fillerSlotsSkipped ? ` · ${m.settlements3d.counts.fillerSlotsSkipped} skipped` : ''})</dd>` : ''}
    ${m.counts.factions ? `<dt>Starting factions</dt><dd>${m.counts.factions} factions owning ${bundle.regions.filter((r) => r.factionId !== undefined).length} regions · ${(m.counts.characters ?? 0).toLocaleString()} historical characters on map · ${bundle.regions.reduce((n, r) => n + (r.buildings?.length ?? 0), 0)} buildings</dd>` : ''}
    <dt>Template</dt><dd>${esc(m.source.hexFile)} (minor ${esc(m.source.hexMinorVersion)})</dd>
  </dl>`;
}

function characterCardHtml(bundle: Bundle, characterId: number): string {
  const c = bundle.characters.find((x) => x.id === characterId);
  if (!c) return '';
  const fac = bundle.factions[c.factionId];
  const meta = [c.role, c.element].filter(Boolean).join(' · ');
  const reg = c.regionId >= 0 ? bundle.regions[c.regionId] : undefined;
  return `<div class="char-card" style="--char-color:${esc(c.colour)}">
    <div class="char-head">
      <span class="char-glyph">将</span>
      <div class="char-headtext">
        <div class="char-name">${esc(c.name)}</div>
        <div class="char-role">${esc(meta)}${c.courtesy ? ` · courtesy ${esc(c.courtesy)}` : ''}</div>
      </div>
    </div>
    <div class="chips">
      <span class="tag tag-faction"><span class="faction-dot" style="background:${esc(c.colour)}"></span>${esc(c.factionName)}</span>
      <span class="tag tag-gold">Historical</span>
      ${fac?.playable ? '<span class="tag tag-jade">Playable faction</span>' : ''}
    </div>
    <dl class="kv">
      <dt>Start position</dt><dd>col ${c.col}, row ${c.row}${reg ? ` · ${esc(reg.name)}` : ''}</dd>
      ${c.courtesy ? `<dt>Courtesy name</dt><dd>${esc(c.courtesy)}</dd>` : ''}
      ${fac?.groupName ? `<dt>Faction group</dt><dd>${esc(fac.groupName)}</dd>` : ''}
      ${fac && fac.dynastyName !== fac.name ? `<dt>Dynasty name</dt><dd>${esc(fac.dynastyName)}</dd>` : ''}
    </dl>
  </div>`;
}

function hexSectionHtml(bundle: Bundle, idx: number, label: (field: CategoricalField, value: number) => string): string {
  const W = bundle.width;
  const col = idx % W;
  const row = (idx / W) | 0;
  const g = bundle.ground[idx];
  const cl = bundle.climate[idx];
  const at = bundle.attrition[idx];
  const f = bundle.flags[idx];
  const slot = bundle.slot[idx];
  const restr = bundle.restriction[idx];
  const road = popcount6(bundle.road[idx]);
  const river = popcount6(bundle.river[idx]);
  const trade = popcount6(bundle.trade[idx]);

  const flagChips: string[] = [];
  if (f & FLAG_IMPASSABLE) flagChips.push('<span class="tag tag-warn">Impassable</span>');
  if (f & FLAG_SEA) flagChips.push('<span class="tag tag-info">Sea hex</span>');
  if (f & FLAG_BEACH) flagChips.push('<span class="tag tag-gold">Beach</span>');
  if (f & FLAG_CLIFF) flagChips.push('<span class="tag tag-warn">Cliff</span>');
  if (f & FLAG_BRIDGE) flagChips.push('<span class="tag tag-gold">Bridge</span>');
  if (f & FLAG_SPRAWL) flagChips.push('<span class="tag tag-muted">Town sprawl</span>');

  const gEntry = bundle.manifest.layers.find((l) => l.kind === 'hex-categorical' && l.field === 'ground');
  const gColor = gEntry && gEntry.kind === 'hex-categorical' ? gEntry.palette.find((p) => p.value === g)?.color : undefined;

  const slotName = slot === 0 ? 'main settlement' : slot === 1 ? 'port' : slot > 1 ? `minor slot` : '';
  const aoiIdx = bundle.aoi[idx];
  const aoi = aoiIdx !== NONE_U16 ? bundle.aois.find((a) => a.index === aoiIdx) : undefined;

  const edges = [
    road ? `Roads (${road})` : null,
    river ? `Rivers (${river})` : null,
    trade ? `Trade route (${trade})` : null,
  ].filter(Boolean).join(' · ') || '—';

  const elevHtml = hasElevation(bundle)
    ? `<dt>Elevation</dt><dd>${cellHeightWorld(bundle, col, row).toFixed(2)} <span class="muted">terrain units</span></dd>`
    : '';
  return `<div class="section-label">Hex ${col}, ${row}</div>
    <dl class="kv">
      <dt>Ground type</dt><dd>${gColor ? `<span class="dot-colour" style="display:inline-block;vertical-align:-1px;margin-right:5px;background:${esc(gColor)}"></span>` : ''}${esc(label('ground', g))}</dd>
      <dt>Climate</dt><dd>${esc(label('climate', cl))}</dd>
      ${elevHtml}
      ${at !== 0xff ? `<dt>Attrition</dt><dd>${esc(label('attrition', at))}</dd>` : ''}
      <dt>Networks</dt><dd>${esc(edges)}</dd>
      <dt>Town slot</dt><dd>${slot >= 0 ? `#${slot}${slotName ? ` (${slotName})` : ''}` : '—'}</dd>
      <dt>Restriction</dt><dd>${restr > 0 ? String(restr) : '—'}</dd>
    </dl>
    ${flagChips.length ? `<div class="chips">${flagChips.join('')}</div>` : ''}
    ${aoi ? `<div class="aoi-card"><b>${esc(aoi.name)}</b>${esc(aoi.description)}<div class="muted" style="margin-top:4px;font-size:11px">${aoi.hexCount} hexes in this area of interest</div></div>` : ''}`;
}

function buildSearchIndex(bundle: Bundle): SearchItem[] {
  const items: SearchItem[] = [];
  for (const r of bundle.regions) {
    if (!r.playable) continue;
    items.push({
      kind: 'region', name: r.name,
      sub: `${r.provinceName ? `${r.provinceName} province` : r.isSea ? 'Sea region' : 'Region'}${r.isSea ? ' · sea' : ''}`,
      col: r.centroid.col, row: r.centroid.row, regionId: r.id, color: r.colour,
    });
  }
  for (const s of bundle.settlements) {
    const reg = s.regionId >= 0 ? bundle.regions[s.regionId] : undefined;
    items.push({
      kind: s.type, name: s.name,
      sub: `${reg?.provinceName ? `${reg.provinceName} · ` : ''}${reg?.name ?? 'Settlement'}`,
      col: s.col, row: s.row, regionId: s.regionId,
      color: s.type === 'port' ? '#59b7ff' : '#f2c14e', labelKey: `s:${s.id}`,
    });
  }
  for (const a of bundle.aois) {
    if (!a.centroid) continue;
    const idx = Math.min(bundle.count - 1, a.centroid.row * bundle.width + a.centroid.col);
    const rid = bundle.region[idx];
    items.push({
      kind: 'aoi', name: a.name, sub: `Area of interest · ${a.hexCount} hexes`,
      col: a.centroid.col, row: a.centroid.row,
      regionId: rid === NONE_U16 ? -1 : rid, color: '#3ddc97', labelKey: `a:${a.key}`,
    });
  }
  for (const c of bundle.characters) {
    const role = [c.role, c.element].filter(Boolean).join(' · ');
    items.push({
      kind: 'character', name: c.name,
      sub: `${c.factionName} · ${role}${c.courtesy ? ` · ${c.courtesy}` : ''}`,
      col: c.col, row: c.row, regionId: c.regionId, color: c.colour,
      labelKey: `c:${c.id}`, characterId: c.id,
    });
  }
  return items;
}

boot().catch((e) => {
  console.error(e);
  showError((e as Error)?.message ?? String(e));
});
