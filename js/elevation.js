// Elevation from AWS Terrain Tiles ("terrarium" PNGs): free, no key, no rate limit, CORS open.
// In the US they come from USGS 3DEP (~10 m). Each pixel encodes height as (R*256 + G + B/256) − 32768 m.
// The service worker keeps the tiles, so elevation works offline for places you've been.
// If tiles can't be read (network or canvas trouble), it falls back to the Open-Meteo elevation API.

import { fetchIn, resting } from './net.js';

const TILE_URL = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
const SIZE = 256;
// Per tile only, never the whole service: with no signal the tiles already on the phone must still load
const rest = resting({ fails: Infinity });
const MAX_TILES = 48; // decoded tiles kept in memory (~256 KB each)
const tiles = new Map(); // "z/x/y" -> Promise<Float32Array|null>, most recently used last

function tileXY(p, z) {
  const n = 2 ** z;
  const x = ((p.lon + 180) / 360) * n;
  const lat = (p.lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * n;
  return { x, y }; // fractional tile coordinates
}

/** Zoom 14 (~7 m pixels here) normally; coarser for very spread-out point sets so long routes fetch fewer tiles. */
function zoomFor(points) {
  let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
  for (const p of points) {
    minLat = Math.min(minLat, p.lat); maxLat = Math.max(maxLat, p.lat);
    minLon = Math.min(minLon, p.lon); maxLon = Math.max(maxLon, p.lon);
  }
  const spanKm = Math.max(maxLat - minLat, (maxLon - minLon) * Math.cos((minLat * Math.PI) / 180)) * 111;
  return spanKm < 25 ? 14 : spanKm < 80 ? 13 : 12;
}

async function decode(z, x, y) {
  const res = await fetchIn(10000, TILE_URL(z, x, y)); // the service worker answers from the phone when it has it
  if (!res.ok) throw new Error(`terrain tile ${res.status}`);
  const bmp = await createImageBitmap(await res.blob());
  const canvas = typeof OffscreenCanvas !== 'undefined'
    ? new OffscreenCanvas(SIZE, SIZE)
    : Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE });
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  bmp.close?.();
  const px = ctx.getImageData(0, 0, SIZE, SIZE).data;
  const h = new Float32Array(SIZE * SIZE);
  for (let i = 0, j = 0; i < h.length; i++, j += 4) h[i] = px[j] * 256 + px[j + 1] + px[j + 2] / 256 - 32768;
  return h;
}

function getTile(z, x, y) {
  const key = `${z}/${x}/${y}`;
  let job = tiles.get(key);
  if (job) { tiles.delete(key); tiles.set(key, job); return job; } // mark as recently used
  if (rest.is(key)) return Promise.reject(new Error('this tile failed a moment ago'));
  job = decode(z, x, y).then((h) => { rest.ok(key); return h; }, (e) => { tiles.delete(key); rest.fail(key); throw e; });
  tiles.set(key, job);
  while (tiles.size > MAX_TILES) tiles.delete(tiles.keys().next().value);
  return job;
}

/** Bilinear height at fractional pixel (px, py) of tile data h. */
function sample(h, px, py) {
  const x0 = Math.max(0, Math.min(SIZE - 1, Math.floor(px))), y0 = Math.max(0, Math.min(SIZE - 1, Math.floor(py)));
  const x1 = Math.min(SIZE - 1, x0 + 1), y1 = Math.min(SIZE - 1, y0 + 1);
  const fx = Math.max(0, Math.min(1, px - x0)), fy = Math.max(0, Math.min(1, py - y0));
  const a = h[y0 * SIZE + x0], b = h[y0 * SIZE + x1], c = h[y1 * SIZE + x0], d = h[y1 * SIZE + x1];
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}

async function fromTiles(points) {
  const z = zoomFor(points);
  const out = new Array(points.length).fill(null);
  const byTile = new Map();
  points.forEach((p, i) => {
    const t = tileXY(p, z);
    const key = `${Math.floor(t.x)}/${Math.floor(t.y)}`;
    if (!byTile.has(key)) byTile.set(key, []);
    byTile.get(key).push([i, t]);
  });
  let failed = 0;
  await Promise.all([...byTile].map(async ([key, list]) => {
    const [tx, ty] = key.split('/').map(Number);
    try {
      const h = await getTile(z, tx, ty);
      // Pixel centers sit at +0.5, so shift by half a pixel before interpolating.
      for (const [i, t] of list) out[i] = sample(h, (t.x - tx) * SIZE - 0.5, (t.y - ty) * SIZE - 0.5);
    } catch (e) {
      failed++;
      console.warn('terrain tile failed', key, e);
    }
  }));
  return { out, failed };
}

// ---- Fallback: Open-Meteo elevation API (rate limited, so only for points the tiles couldn't give) ----
// Four decimals (about 10 m) is plenty for the height, and doesn't hand over your exact track.
const GRID = 0.0003;
const apiCache = new Map();
const apiRest = resting();
const keyOf = (p) => `${Math.round(p.lat / GRID)}:${Math.round(p.lon / GRID)}`;

async function fromApi(points) {
  const missing = [];
  const seen = new Set();
  for (const p of points) {
    const k = keyOf(p);
    if (!apiCache.has(k) && !seen.has(k)) { seen.add(k); missing.push(p); }
  }
  for (let i = 0; i < missing.length; i += 100) {
    const chunk = missing.slice(i, i + 100);
    if (apiRest.is('api')) break;
    try {
      const u = new URL('https://api.open-meteo.com/v1/elevation');
      u.searchParams.set('latitude', chunk.map((p) => p.lat.toFixed(4)).join(','));
      u.searchParams.set('longitude', chunk.map((p) => p.lon.toFixed(4)).join(','));
      const res = await fetchIn(10000, u);
      if (!res.ok) throw new Error(`elevation ${res.status}`);
      const { elevation } = await res.json();
      apiRest.ok('api');
      chunk.forEach((p, j) => apiCache.set(keyOf(p), elevation[j]));
    } catch (e) {
      apiRest.fail('api', e);
      console.warn('elevation lookup failed', e);
    }
  }
  return points.map((p) => apiCache.get(keyOf(p)) ?? null);
}

/** Terrain tiles (zoom 14) covering a box, as URLs. Fetching them fills the service worker's terrain cache. */
export function elevationTileUrls(s, w, n, e, z = 14) {
  const a = tileXY({ lat: n, lon: w }, z), b = tileXY({ lat: s, lon: e }, z);
  const out = [];
  for (let y = Math.floor(a.y); y <= Math.floor(b.y); y++) for (let x = Math.floor(a.x); x <= Math.floor(b.x); x++) out.push(TILE_URL(z, x, y));
  return out;
}

/** Returns elevations (m) for points, in order. Unknown values come back null. */
export async function getElevations(points) {
  if (!points.length) return [];
  const { out, failed } = await fromTiles(points);
  if (!failed) return out;
  const gaps = points.filter((_, i) => out[i] == null);
  const filled = await fromApi(gaps);
  let k = 0;
  return out.map((v) => (v == null ? filled[k++] : v));
}
