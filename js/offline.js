// Save an area (or a route's corridor) on this phone before a ride, so it works without signal and the first
// visit never waits on the trail map. What's saved, and where it's kept:
//  - trail map (Overpass, 4 km tiles; IndexedDB; used however old when offline)
//  - soil (USDA, ~400 m cells, only where there are unpaved ways; localStorage)
//  - tree canopy (MRLC, 2 km cells; IndexedDB)
//  - elevation (AWS terrain tiles; the service worker's cache)
//  - weather (Open-Meteo, 5 km cells, up to 20 per request; IndexedDB; usable offline while the forecast covers now)
//  - background map: OpenFreeMap vector tiles, zooms 10–14 (js/basemap.js; a cache). Offline, the map draws them
//    in place of the OpenStreetMap or OpenTopoMap pictures, whose tile policies don't allow bulk downloads.
// Everything here is cleared by "Clear saved places".

import { fetchIn } from './net.js';
import { ensureArea, tilesIn, graph, isTrail, surfaceInfo } from './osm.js';
import { getSoil } from './soil.js';
import { getCanopy, canopyCells } from './canopy.js';
import { elevationTileUrls } from './elevation.js';
import { weatherCells, prefetchWeather } from './weather.js';
import { cumulative, pointAt } from './geo.js';
import { basemapTiles, saveBasemapTile } from './basemap.js';

const MAX_SOIL = 300; // soil lookups per download, to go easy on the USDA service
const SOIL_GRID = 0.004;

/** Boxes [s, w, n, e] to save: one around a center, or one per ~500 m along a route (a ~1 km wide corridor). */
export function areaBoxes({ center, radiusKm, points }) {
  const box = (p, m) => {
    const dLat = m / 111000, dLon = m / (111000 * Math.cos((p.lat * Math.PI) / 180));
    return [p.lat - dLat, p.lon - dLon, p.lat + dLat, p.lon + dLon];
  };
  if (points) {
    const cum = cumulative(points), total = cum[cum.length - 1];
    const out = [];
    for (let d = 0; d <= total; d += 500) out.push(box(pointAt(points, cum, d), 600));
    out.push(box(points[points.length - 1], 600));
    return out;
  }
  return [box(center, radiusKm * 1000)];
}

const inBoxes = (p, boxes) => boxes.some(([s, w, n, e]) => p.lat >= s && p.lat <= n && p.lon >= w && p.lon <= e);

/** What a download would fetch (deduplicated over the boxes). */
export async function plan(boxes) {
  const trail = new Map(), canopy = new Map(), elev = new Set(), wx = new Map(), base = new Map();
  for (const [s, w, n, e] of boxes) {
    for (const t of await tilesIn(s, w, n, e)) trail.set(t.key, t);
    for (const c of canopyCells(s, w, n, e)) canopy.set(`${c.lat.toFixed(3)},${c.lon.toFixed(3)}`, c);
    for (const u of elevationTileUrls(s, w, n, e)) elev.add(u);
    for (const c of weatherCells(s, w, n, e)) wx.set(c.key, c);
    for (const t of basemapTiles(s, w, n, e)) base.set(t.join('/'), t);
  }
  return { trail: [...trail.values()], canopy: [...canopy.values()], elev: [...elev], wx: [...wx.values()], base: [...base.values()] };
}

/** Soil cells along the unpaved ways in the boxes (needs the trail map loaded). */
function soilCells(boxes) {
  const cells = new Map();
  for (const way of graph.ways.values()) {
    const t = way.tags;
    if (!(isTrail(t) || t.highway === 'track' || (surfaceInfo(t).pavedProb ?? 1) < 0.5)) continue;
    for (const id of way.nodes) {
      const p = graph.nodes.get(id);
      if (!p || !inBoxes(p, boxes)) continue;
      const key = `${Math.round(p.lat / SOIL_GRID)}:${Math.round(p.lon / SOIL_GRID)}`;
      if (!cells.has(key)) cells.set(key, { lat: Math.round(p.lat / SOIL_GRID) * SOIL_GRID, lon: Math.round(p.lon / SOIL_GRID) * SOIL_GRID });
    }
  }
  return [...cells.values()];
}

/**
 * Download everything for the boxes. onProgress({ step, done, total }) after each item.
 * Returns a summary: { trail, soil, soilCapped, canopy, elev, wx, base, failed: [step names] }.
 * signal: an AbortSignal-like { aborted } to stop between items.
 */
export async function download(boxes, onProgress = () => {}, signal = { aborted: false }) {
  const p = await plan(boxes);
  const out = { trail: 0, soil: 0, soilCapped: false, canopy: 0, elev: 0, wx: 0, base: 0, failed: [] };
  const tick = (step, done, total) => onProgress({ step, done, total });

  // 1. Trail map, one tile at a time (the loader also spaces requests and rests servers that fail)
  for (const [i, t] of p.trail.entries()) {
    if (signal.aborted) return out;
    try { await ensureArea(t.center, 1, { background: true }); out.trail++; } catch { /* counted below */ }
    tick('trail', i + 1, p.trail.length);
  }
  if (out.trail < p.trail.length) out.failed.push('trail');

  // 2. Soil, where there are unpaved ways (two lookups at a time)
  let soil = soilCells(boxes);
  if (soil.length > MAX_SOIL) { out.soilCapped = true; soil = soil.slice(0, MAX_SOIL); }
  for (let i = 0; i < soil.length; i += 2) {
    if (signal.aborted) return out;
    const part = soil.slice(i, i + 2);
    await Promise.all(part.map((c) => getSoil(c)));
    // Saved answers only (a failed lookup isn't kept; "no soil data here" is)
    out.soil += part.filter((c) => localStorage.getItem(`soil:${c.lat.toFixed(4)}:${c.lon.toFixed(4)}`) != null).length;
    tick('soil', Math.min(soil.length, i + 2), soil.length);
  }

  // 3. Tree canopy
  for (const [i, c] of p.canopy.entries()) {
    if (signal.aborted) return out;
    await getCanopy(c).catch(() => null);
    out.canopy++;
    tick('canopy', i + 1, p.canopy.length);
  }

  // 4. Elevation tiles (the service worker keeps them; a cached tile costs nothing)
  for (let i = 0; i < p.elev.length; i += 4) {
    if (signal.aborted) return out;
    const r = await Promise.all(p.elev.slice(i, i + 4).map((u) => fetchIn(20000, u).then((res) => res.ok && res.blob()).then(Boolean, () => false)));
    out.elev += r.filter(Boolean).length;
    tick('elev', Math.min(p.elev.length, i + 4), p.elev.length);
  }
  if (out.elev < p.elev.length) out.failed.push('elev');

  // 5. Weather, in as few requests as possible
  if (!signal.aborted) {
    try { out.wx = await prefetchWeather(p.wx); } catch { out.failed.push('wx'); }
    tick('wx', p.wx.length, p.wx.length);
  }

  // 6. Background map (OpenFreeMap allows offline use; 4 at a time from their CDN; a fresh saved tile costs nothing)
  if ('caches' in window) {
    for (let i = 0; i < p.base.length; i += 4) {
      if (signal.aborted) return out;
      const r = await Promise.all(p.base.slice(i, i + 4).map((t) => saveBasemapTile(...t).catch(() => false)));
      out.base += r.filter(Boolean).length;
      tick('base', Math.min(p.base.length, i + 4), p.base.length);
    }
    if (out.base < p.base.length) out.failed.push('base');
  }
  return out;
}
