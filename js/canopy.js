// Tree canopy cover (0..1) from the NLCD 2021 Tree Canopy Cover layer (USFS / MRLC), 30 m pixels.
// Lower 48 US states only; elsewhere (and when the service is down) it's null and the model ignores it.
// Fetched as plain-text grids from MRLC's map server (free, no key, CORS open) in ~2 km cells, kept in memory
// and on this device (IndexedDB, cleared by "Clear saved places"). Canopy changes slowly, so cells never expire.
//
// Why it matters:
//  - Dirt under trees dries slowly (less sun and wind), though leaves catch some light rain.
//  - Roads under trees get less sun in the day (stay icy longer) but lose less heat to the sky at night (less frost).

import { idbGet, idbSet } from './store.js';
import { fetchIn, resting } from './net.js';

const LAYER = 'mrlc_display__nlcd_tcc_conus_2021_v2021-4';
const CELL = 0.02; // degrees
const cells = new Map(); // key -> Promise<grid|null>
const rest = resting();
let active = 0; const waiting = []; // at most 4 downloads at once, to be kind to the server
async function slot(fn) {
  if (active >= 4) await new Promise((r) => waiting.push(r));
  active++;
  try { return await fn(); } finally { active--; waiting.shift()?.(); }
}

function url(lon0, lat0) {
  const f = (v) => v.toFixed(4);
  return 'https://www.mrlc.gov/geoserver/mrlc_display/wcs?service=WCS&version=2.0.1&request=GetCoverage' +
    `&coverageId=${LAYER}&subset=Long(${f(lon0)},${f(lon0 + CELL)})&subset=Lat(${f(lat0)},${f(lat0 + CELL)})` +
    '&subsettingCrs=http://www.opengis.net/def/crs/EPSG/0/4326&outputCrs=http://www.opengis.net/def/crs/EPSG/0/4326&format=text/plain';
}

/** Parse GeoServer's text coverage: bounds, then rows of values (north row first). 255 = no data. */
export function parseGrid(txt) {
  const b = txt.match(/GeneralBounds\[\(([-\d.]+), ([-\d.]+)\), \(([-\d.]+), ([-\d.]+)\)\]/);
  const i = txt.indexOf('Band 0:');
  if (!b || i < 0) return null;
  const rows = txt.slice(i + 7).trim().split('\n').map((r) => r.trim().split(/\s+/).map(Number)).filter((r) => r.length > 1);
  if (!rows.length) return null;
  const [minLon, minLat, maxLon, maxLat] = b.slice(1).map(Number);
  return { minLon, minLat, maxLon, maxLat, rows, w: rows[0].length, h: rows.length };
}

function load(lon0, lat0) {
  const key = `${lon0.toFixed(2)},${lat0.toFixed(2)}`;
  if (!cells.has(key)) {
    cells.set(key, (async () => {
      const saved = await idbGet('canopy:' + key);
      if (saved !== null) return saved === 'none' ? null : parseGrid(saved);
      try {
        const txt = await slot(async () => {
          if (rest.is(key)) throw new Error('canopy service is resting');
          try {
            const r = await fetchIn(8000, url(lon0, lat0));
            if (!r.ok) throw new Error('canopy ' + r.status);
            const t = await r.text();
            rest.ok(key);
            return t;
          } catch (e) { rest.fail(key, e); throw e; }
        });
        const g = parseGrid(txt);
        const hasData = g && g.rows.some((row) => row.some((v) => v <= 100));
        idbSet('canopy:' + key, hasData ? txt : 'none'); // 'none': outside the US layer; don't ask again
        return hasData ? g : null;
      } catch {
        cells.delete(key); // network trouble: try again next time
        return null;
      }
    })());
  }
  return cells.get(key);
}

/**
 * Tree canopy cover around p, 0..1, averaged over ~70 m (3×3 pixels) so a trail's own gap in the trees
 * still reads as "in the woods". null when unknown.
 */
export async function getCanopy(p) {
  const lon0 = Math.floor(p.lon / CELL) * CELL, lat0 = Math.floor(p.lat / CELL) * CELL;
  const g = await load(lon0, lat0);
  if (!g) return null;
  const cx = Math.floor(((p.lon - g.minLon) / (g.maxLon - g.minLon)) * g.w);
  const cy = Math.floor(((g.maxLat - p.lat) / (g.maxLat - g.minLat)) * g.h);
  let s = 0, n = 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const v = g.rows[cy + dy]?.[cx + dx];
    if (v != null && v <= 100) { s += v; n++; }
  }
  return n ? s / n / 100 : null;
}

/** Canopy cells covering a box, as sample points (one per ~2 km cell). */
export function canopyCells(s, w, n, e) {
  const out = [];
  for (let y = Math.floor(s / CELL); y <= Math.floor(n / CELL); y++) for (let x = Math.floor(w / CELL); x <= Math.floor(e / CELL); x++) out.push({ lat: (y + 0.5) * CELL, lon: (x + 0.5) * CELL });
  return out;
}

/** Canopy, but never wait longer than ms (the model works without it). */
export function canopyWithin(p, ms = 2500) {
  return Promise.race([getCanopy(p).catch(() => null), new Promise((r) => setTimeout(() => r(null), ms))]);
}
