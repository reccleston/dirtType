// Background map drawn on the phone from OpenFreeMap vector tiles (OpenStreetMap data, OpenMapTiles schema).
// Unlike the OpenStreetMap and OpenTopoMap pictures, OpenFreeMap allows saving tiles for offline use, so
// "Save for offline" keeps these for a saved area or route (zooms 10–14; closer zooms are drawn from zoom 14).
//
// Where tiles are kept (all deleted by "Clear saved places"):
//  - saved areas and routes: the 'dirttype-basemap' cache, never trimmed, refreshed when older than 30 days
//  - places you've looked at: the service worker's 'dirttype-vtiles' cache, trimmed to the newest few hundred
// Both use a key without OpenFreeMap's weekly build name, so a new build doesn't orphan saved tiles.
//
// Drawing is deliberately simple: land cover, water, buildings, roads and trails, peaks and place names.
// No road or trail names yet.

import { decodeLayers, tileTemplate } from './vectortiles.js';
import { fetchIn } from './net.js';

export const SAVED_CACHE = 'dirttype-basemap'; // also named in sw.js
export const MAX_AGE = 30 * 864e5; // also in sw.js
const MAXZ = 14; // OpenFreeMap's most detailed zoom
const SAVE_ZOOMS = [10, 11, 12, 13, 14];

/** The cache key for a tile, without the weekly build (same rule as sw.js). */
export const tileKey = (z, x, y) => `https://tiles.openfreemap.org/planet/_/${z}/${x}/${y}.pbf`;

async function tileUrl(z, x, y) {
  return (await tileTemplate()).replace('{z}', z).replace('{x}', x).replace('{y}', y);
}

// ---- Fetching and decoding (decoded tiles kept in memory: closer zooms reuse the zoom-14 tile) ----
const LAYERS = ['water', 'waterway', 'landcover', 'landuse', 'park', 'building', 'transportation', 'aeroway', 'mountain_peak', 'place'];
const decoded = new Map(); // "z/x/y" -> Promise<layers | null>  (null: no data there, such as open sea)
const MAX_DECODED = 48;

function getTile(z, x, y) {
  const k = `${z}/${x}/${y}`;
  if (decoded.has(k)) { const p = decoded.get(k); decoded.delete(k); decoded.set(k, p); return p; } // keep recent last
  const p = (async () => {
    const r = await fetchIn(20000, await tileUrl(z, x, y)); // the service worker answers from the caches first
    if (r.status === 204 || r.status === 404) return null;
    if (!r.ok) throw new Error('OpenFreeMap ' + r.status);
    return decodeLayers(await r.arrayBuffer(), LAYERS);
  })();
  p.catch(() => decoded.delete(k)); // try again next time (back online, or saved since)
  decoded.set(k, p);
  while (decoded.size > MAX_DECODED) decoded.delete(decoded.keys().next().value);
  return p;
}

/** The tile to draw z/x/y from: its own (or zoom 14's), or else a less detailed one already on the phone. */
async function sourceFor(z, x, y) {
  const top = Math.min(z, MAXZ);
  let err;
  for (let zs = top; zs >= Math.max(0, top - 4); zs--) {
    const d = z - zs;
    try { return { zs, x: x >> d, y: y >> d, layers: await getTile(zs, x >> d, y >> d) }; } catch (e) { err ??= e; }
  }
  throw err;
}

// ---- Style ----
const BG = '#f2efe9';
const FILL = {
  wood: '#add19e', forest: '#add19e', grass: '#cdebb0', meadow: '#cdebb0', farmland: '#eef0d5', wetland: '#d6e8d0',
  scrub: '#c8d7ab', sand: '#f5e9c6', rock: '#e4dfd8', ice: '#ffffff', glacier: '#ffffff', beach: '#fff1ba',
  residential: '#e8e3dd', suburb: '#e8e3dd', neighbourhood: '#e8e3dd', commercial: '#f2dad9', retail: '#f2dad9',
  industrial: '#ebdbe8', cemetery: '#aacbaf', school: '#f0e8d4', university: '#f0e8d4', college: '#f0e8d4',
  hospital: '#f0e8d4', pitch: '#aae0cb', stadium: '#dffce2', playground: '#dffce2', quarry: '#c5c3c3',
  military: '#f2dcd6', railway: '#e6dfe6', garages: '#dfddce', bus_station: '#e6dfe6', dam: '#c5c3c3',
};
const WATER = '#aad3df';
const PARK = 'rgba(120, 180, 100, .16)';
const PARK_EDGE = 'rgba(60, 140, 60, .5)';
// Roads: [fill, casing, width at zoom 14 in CSS px]
const ROAD = {
  motorway: ['#e892a2', '#c24e6b', 4], trunk: ['#f9b29c', '#c84e2f', 3.6], primary: ['#fcd6a4', '#a06b00', 3.4],
  secondary: ['#f7fabf', '#707d05', 3], tertiary: ['#ffffff', '#8f8f8f', 2.8], minor: ['#ffffff', '#a9a9a9', 2.2],
  service: ['#ffffff', '#b5b5b5', 1.3], raceway: ['#ffc0cb', '#c0a0a0', 1.6], busway: ['#ffffff', '#a9a9a9', 1.6],
};
const RANK = ['service', 'busway', 'raceway', 'minor', 'tertiary', 'secondary', 'primary', 'trunk', 'motorway'];

/** Line width in CSS px at zoom z, from the zoom-14 width (thinner further out, wider closer in). */
const widthAt = (w14, z) => Math.max(0.5, w14 * 1.45 ** (z - 14));

function pathOf(ctx, f, tf, closed) {
  ctx.beginPath();
  for (const ring of f.geom) {
    ring.forEach(([x, y], i) => { const [px, py] = tf(x, y); i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); });
    if (closed) ctx.closePath();
  }
}

/** Draw one 256 px tile at zoom z from source tile layers at zoom zs (zs ≤ z). */
function draw(ctx, layers, z, zs, ox, oy) {
  const k = 2 ** (z - zs);
  const ext = (name) => layers[name]?.extent || 4096;
  const tfFor = (name) => { const e = ext(name); return (x, y) => [(x / e) * 256 * k - ox * 256, (y / e) * 256 * k - oy * 256]; };
  const feats = (name) => layers[name]?.features || [];
  ctx.fillStyle = BG; ctx.fillRect(0, 0, 256, 256);
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';

  const fillLayer = (name, color) => {
    const tf = tfFor(name);
    for (const f of feats(name)) {
      if (f.type !== 3) continue;
      const c = typeof color === 'function' ? color(f.props) : color;
      if (!c) continue;
      ctx.fillStyle = c; pathOf(ctx, f, tf, true); ctx.fill();
    }
  };
  fillLayer('landuse', (p) => FILL[p.class]);
  fillLayer('landcover', (p) => FILL[p.subclass] || FILL[p.class]);
  fillLayer('park', PARK);
  if (z >= 11) { // park edges
    const tf = tfFor('park');
    ctx.strokeStyle = PARK_EDGE; ctx.lineWidth = 1; ctx.setLineDash([4, 3]);
    for (const f of feats('park')) if (f.type === 3) { pathOf(ctx, f, tf, true); ctx.stroke(); }
    ctx.setLineDash([]);
  }
  fillLayer('aeroway', (p) => (p.class === 'runway' || p.class === 'taxiway' ? null : '#e9e7e2'));
  fillLayer('water', (p) => (p.intermittent ? 'rgba(170, 211, 223, .5)' : WATER));
  { // rivers and streams
    const tf = tfFor('waterway');
    ctx.strokeStyle = WATER;
    for (const f of feats('waterway')) {
      if (f.type !== 2) continue;
      const big = f.props.class === 'river' || f.props.class === 'canal';
      if (!big && z < 12) continue;
      ctx.lineWidth = widthAt(big ? 3 : 1.4, z);
      ctx.setLineDash(f.props.intermittent ? [4, 3] : []);
      pathOf(ctx, f, tf, false); ctx.stroke();
    }
    ctx.setLineDash([]);
  }
  if (z >= 13) fillLayer('building', '#d9d0c9');

  // Roads and trails
  const tf = tfFor('transportation');
  const lines = feats('transportation').filter((f) => f.type === 2);
  const roads = lines.filter((f) => ROAD[f.props.class]).sort((a, b) => RANK.indexOf(a.props.class) - RANK.indexOf(b.props.class));
  // Tracks and paths: brown and dashed like the usual OSM map, dotted when unpaved paths
  for (const f of lines) {
    const c = f.props.class;
    if (c !== 'track' && c !== 'path') continue;
    if (z < 12) continue;
    const track = c === 'track';
    ctx.strokeStyle = track ? '#996600' : f.props.subclass === 'cycleway' ? '#0000ff' : f.props.subclass === 'bridleway' ? '#008000' : '#c0392b';
    ctx.lineWidth = widthAt(track ? 1.6 : 1.2, z) * (z >= 16 ? 0.7 : 1);
    ctx.setLineDash(track ? [6, 3] : [3, 2.5]);
    ctx.globalAlpha = f.props.brunnel === 'tunnel' ? 0.4 : 1;
    pathOf(ctx, f, tf, false); ctx.stroke();
  }
  ctx.setLineDash([]); ctx.globalAlpha = 1;
  for (const pass of ['casing', 'fill']) {
    for (const f of roads) {
      const [fill, casing, w14] = ROAD[f.props.class];
      if (f.props.class === 'service' && z < 13) continue;
      const w = widthAt(w14, z);
      ctx.globalAlpha = f.props.brunnel === 'tunnel' ? 0.5 : 1;
      if (pass === 'casing') { ctx.strokeStyle = casing; ctx.lineWidth = w + (f.props.brunnel === 'bridge' ? 2.4 : 1.2); }
      else { ctx.strokeStyle = f.props.surface === 'unpaved' && z >= 13 ? '#f3e6d0' : fill; ctx.lineWidth = w; }
      pathOf(ctx, f, tf, false); ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
  for (const f of lines) { // railways
    if (f.props.class !== 'rail' && f.props.class !== 'transit') continue;
    ctx.strokeStyle = '#8a8a8a'; ctx.lineWidth = widthAt(1.6, z);
    pathOf(ctx, f, tf, false); ctx.stroke();
  }

  // Peaks and places
  const label = (text, x, y, size, weight = 'normal', color = '#333') => {
    ctx.font = `${weight} ${size}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.strokeText(text, x, y);
    ctx.fillStyle = color; ctx.fillText(text, x, y);
  };
  if (z >= 12) {
    const tp = tfFor('mountain_peak');
    for (const f of feats('mountain_peak')) {
      const [x, y] = tp(...f.geom[0]?.[0] || [NaN, NaN]);
      if (!(x > -60 && x < 316 && y > -20 && y < 276)) continue;
      ctx.fillStyle = '#7a5c3a';
      ctx.beginPath(); ctx.moveTo(x, y - 4); ctx.lineTo(x + 4, y + 3); ctx.lineTo(x - 4, y + 3); ctx.closePath(); ctx.fill();
      const name = f.props.name ? f.props.name + (f.props.ele ? ` ${Math.round(f.props.ele * 3.28084)} ft` : '') : '';
      if (name) label(name, x, y + 12, 10, 'normal', '#5a4026');
    }
  }
  const SIZE = { city: 15, town: 13, village: 12, suburb: 11, hamlet: 10, neighbourhood: 10, quarter: 10, isolated_dwelling: 9, locality: 9 };
  const tp = tfFor('place');
  for (const f of feats('place')) {
    const size = SIZE[f.props.class];
    if (!size || !f.props.name) continue;
    if (size <= 10 && z < 13) continue;
    if (size <= 12 && z < 11) continue;
    const [x, y] = tp(...f.geom[0]?.[0] || [NaN, NaN]);
    if (!(x > -100 && x < 356 && y > -20 && y < 276)) continue;
    label(f.props.name, x, y, size, size >= 13 ? '600' : 'normal');
  }
}

/** The Leaflet layer. On its own it's the "Offline" background map; under another map it fills tiles that failed. */
export function vectorBaseLayer(L, opts = {}) {
  const Layer = L.GridLayer.extend({
    createTile(coords, done) {
      const c = document.createElement('canvas');
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      c.width = c.height = 256 * dpr;
      const ctx = c.getContext('2d');
      ctx.scale(dpr, dpr);
      sourceFor(coords.z, coords.x, coords.y).then(({ zs, x, y, layers }) => {
        const d = coords.z - zs;
        if (layers) draw(ctx, layers, coords.z, zs, coords.x - (x << d), coords.y - (y << d));
        else { ctx.fillStyle = WATER; ctx.fillRect(0, 0, 256, 256); } // no data: open water
        done(null, c);
      }, (e) => done(e, c));
      return c;
    },
  });
  return new Layer({
    maxZoom: 19,
    attribution: '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/" target="_blank">OpenMapTiles</a> Data from © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
    ...opts,
  });
}

// ---- Saving for offline ----

/** Tiles at zooms 10–14 covering a box [s, w, n, e], as [z, x, y]. */
export function basemapTiles(s, w, n, e) {
  const out = [];
  for (const z of SAVE_ZOOMS) {
    const N = 2 ** z;
    const tx = (lon) => Math.floor(((lon + 180) / 360) * N);
    const ty = (lat) => Math.floor(((1 - Math.log(Math.tan((lat * Math.PI) / 180) + 1 / Math.cos((lat * Math.PI) / 180)) / Math.PI) / 2) * N);
    for (let x = tx(w); x <= tx(e); x++) for (let y = ty(n); y <= ty(s); y++) out.push([z, x, y]);
  }
  return out;
}

/** Save one tile in the saved-places cache (skipped if a fresh copy is already there). Resolves true when saved. */
export async function saveBasemapTile(z, x, y) {
  const key = tileKey(z, x, y);
  const saved = await caches.open(SAVED_CACHE);
  const have = await saved.match(key);
  if (have && Date.now() - +(have.headers.get('x-saved') || 0) < MAX_AGE) return true;
  const r = await fetchIn(20000, await tileUrl(z, x, y));
  if (!r.ok && r.status !== 404) return false;
  const empty = r.status === 204 || r.status === 404;
  await saved.put(key, new Response(empty ? null : await r.blob(), {
    status: empty ? 204 : 200,
    headers: { 'Content-Type': 'application/x-protobuf', 'x-saved': r.headers.get('x-saved') || String(Date.now()) },
  }));
  caches.open('dirttype-vtiles').then((c) => c.delete(key)); // the service worker kept a copy on the way; one is enough
  return true;
}
