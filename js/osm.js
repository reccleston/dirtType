// OpenStreetMap trail network via Overpass, cached in ~2 km tiles.
// Builds a graph of nodes and ways for matching your position and looking ahead.

import { idbGet, idbSet } from './store.js';
import { vectorArea } from './vectortiles.js';

// Public Overpass servers, used one at a time. The app sticks with one until it fails, then rests that server
// (longer each time it keeps failing) and moves to the next. With every server resting, the trail map comes from
// OpenFreeMap's vector tiles instead (less detail, no rate limit). See PROJECT_LOG.md (v22) for why.
const SERVERS = [
  { id: 'coffee', name: 'private.coffee', url: 'https://overpass.private.coffee/api/interpreter' },
  { id: 'kumi', name: 'kumi.systems', url: 'https://overpass.kumi.systems/api/interpreter' },
];
const TILE = 0.04; // degrees (~4 km): few, larger requests are kinder to Overpass's rate limit

export const graph = {
  nodes: new Map(), // id -> {id, lat, lon, ways: Set<wayId>}
  ways: new Map(), // id -> {id, nodes: [ids], tags}
};

const tiles = new Map(); // key -> Promise
const listeners = new Set();
export const onGraphChange = (fn) => listeners.add(fn);

const tileKey = (lat, lon) => `${Math.floor(lat / TILE)}:${Math.floor(lon / TILE)}`;

const loaded = new Set(); // tile keys whose data is in the graph

/** True while the trail map under p hasn't arrived yet (so a "no trail here" answer isn't final). */
export function mapLoadingAt(p) {
  const key = tileKey(p.lat, p.lon);
  return !loaded.has(key);
}

/**
 * Make sure tiles covering radius (m) around p are loaded. Resolves when done.
 * Tiles nearest p download first; background requests (route preloads) wait behind anything urgent.
 */
export async function ensureArea(p, radius = 1500, { background = false } = {}) {
  const dLat = radius / 111000;
  const dLon = radius / (111000 * Math.cos((p.lat * Math.PI) / 180));
  const jobs = [];
  for (let y = Math.floor((p.lat - dLat) / TILE); y <= Math.floor((p.lat + dLat) / TILE); y++) {
    for (let x = Math.floor((p.lon - dLon) / TILE); x <= Math.floor((p.lon + dLon) / TILE); x++) {
      const key = `${y}:${x}`;
      // Priority: km from p to the tile's center (the tile you're in is ~0)
      const km = Math.hypot((y + 0.5) * TILE - p.lat, ((x + 0.5) * TILE - p.lon) * Math.cos((p.lat * Math.PI) / 180)) * 111;
      const prio = km + (background ? 1000 : 0);
      if (!tiles.has(key)) {
        const job = loadTile(y, x, prio).then(() => { loaded.add(key); }, (err) => {
          setTimeout(() => tiles.delete(key), 60e3); // try this area again in a minute, not on every GPS fix
          throw err;
        });
        tiles.set(key, job);
      } else {
        bump(key, prio);
      }
      jobs.push(tiles.get(key));
    }
  }
  const results = await Promise.allSettled(jobs);
  const failed = results.filter((r) => r.status === 'rejected');
  if (failed.length === results.length && failed.length) throw failed[0].reason;
}

async function loadTile(y, x, prio) {
  const s = y * TILE, w = x * TILE, n = s + TILE, e = w + TILE;
  const bbox = `${s.toFixed(5)},${w.toFixed(5)},${n.toFixed(5)},${e.toFixed(5)}`;
  const q = `[out:json][timeout:25];
way(${bbox})[highway][highway!~"^(motorway|motorway_link|trunk|trunk_link|construction|proposed|elevator|steps|platform|corridor)$"][access!~"^(private|no)$"];
out body;
>;
out skel qt;`;
  const cacheKey = `osm3:${y}:${x}`; // v3: also keeps footway, cycleway, lit
  let data = await readCache(cacheKey);
  // No signal: use whatever is saved, however old, without asking (or resting) the servers
  if (!data && typeof navigator !== 'undefined' && navigator.onLine === false) {
    data = (await readCache(cacheKey, Infinity)) || (await readCache(`osm2:${y}:${x}`, Infinity)) || (await readCache(`osmv:${y}:${x}`, Infinity));
    if (!data) throw new Error('offline, and this area was never saved');
  }
  if (!data) {
    const json = await fromServers(`${y}:${x}`, prio, q);
    if (json) {
      data = compact(json);
      writeCache(cacheKey, data);
    } else {
      // Every Overpass server is resting. An expired or older copy beats nothing; else the simplified map.
      // The simplified map is kept 3 days, so the full one is tried again soon after.
      data = (await readCache(cacheKey, Infinity)) || (await readCache(`osm2:${y}:${x}`, Infinity)) || (await readCache(`osmv:${y}:${x}`, 3 * 864e5));
      if (!data) {
        data = await vectorArea(s, w, n, e);
        writeCache(`osmv:${y}:${x}`, data);
      }
    }
  }
  ingest(data);
}

// Keep only what the app uses, to keep the cache small.
const KEEP_TAGS = ['highway', 'footway', 'cycleway', 'lit', 'segregated', 'bridge', 'tunnel', 'covered', 'surface', 'tracktype', 'smoothness', 'name', 'ref', 'mtb:scale', 'mtb:scale:imba', 'sac_scale', 'access', 'bicycle', 'foot'];
function compact(data) {
  return {
    elements: data.elements.map((el) => el.type === 'node'
      ? { type: 'node', id: el.id, lat: el.lat, lon: el.lon }
      : { type: 'way', id: el.id, nodes: el.nodes, tags: Object.fromEntries(KEEP_TAGS.filter((k) => el.tags?.[k] != null).map((k) => [k, el.tags[k]])) }),
  };
}

// Up to 2 Overpass requests at once (each one is itself hedged across mirrors). Overpass servers allow about
// 2 per client; a 3rd got instant 504s from a mirror on 2026-12-09.
const MAX_PARALLEL = 2;

/** All mirrors failing is often momentary (overload, rate limit): try a few more times before giving up. */
// ---- Being a good guest on shared servers ----
// - One server at a time ("sticky"); switch only when it fails, never just to be faster.
// - No duplicate or hedged requests, and at most 2 at once (Overpass gives each address 2 slots).
// - Failures rest the server: a 429 for its Retry-After (or 1 min, doubling), errors 2 min (doubling, up to 1 h),
//   and a ban or 403 for a day. Rest times are remembered across visits.
// - A trail-map area that failed isn't asked for again for a minute (live GPS asks on every fix).
const health = (() => {
  try { const h = JSON.parse(localStorage.getItem('dirttype:overpass') || '{}'); return { current: h.current || SERVERS[0].id, rest: h.rest || {}, strikes: h.strikes || {} }; }
  catch { return { current: SERVERS[0].id, rest: {}, strikes: {} }; }
})();
const saveHealth = () => { try { localStorage.setItem('dirttype:overpass', JSON.stringify(health)); } catch {} };
const resting = (sv) => (health.rest[sv.id] || 0) > Date.now();

/** The server to ask now: the current one unless it's resting, else the next one in the list that isn't. */
function pickServer() {
  const start = Math.max(0, SERVERS.findIndex((sv) => sv.id === health.current));
  for (let k = 0; k < SERVERS.length; k++) {
    const sv = SERVERS[(start + k) % SERVERS.length];
    if (resting(sv)) continue;
    if (sv.id !== health.current) { health.current = sv.id; saveHealth(); }
    return sv;
  }
  return null;
}

function restServer(sv, err) {
  const n = (health.strikes[sv.id] || 0) + 1;
  health.strikes[sv.id] = n;
  let ms;
  if (err.banned || err.status === 403) ms = 24 * 3600e3;
  else if (err.status === 429) ms = err.retryAfter ? err.retryAfter * 1000 : Math.min(30 * 60e3, 60e3 * 2 ** (n - 1));
  else if (err.queryOnly) ms = 60e3; // this query timed out; the server itself is fine
  else ms = Math.min(3600e3, 2 * 60e3 * 2 ** (n - 1));
  health.rest[sv.id] = Date.now() + ms;
  saveHealth();
  console.warn(`trail map: resting ${sv.name} for ${Math.round(ms / 60e3)} min (${err.message})`);
}

function serverOk(sv) {
  if (health.strikes[sv.id]) { health.strikes[sv.id] = 0; saveHealth(); }
}

/** Where the trail map is coming from right now, for the settings panel. */
export function mapSourceStatus() {
  const sv = SERVERS.find((x) => x.id === health.current);
  const up = SERVERS.filter((x) => !resting(x));
  return {
    server: up.length ? (resting(sv) ? up[0] : sv).name : 'OpenFreeMap (simplified)',
    resting: SERVERS.filter(resting).map((x) => ({ name: x.name, until: health.rest[x.id] })),
  };
}

let active = 0;
const pending = new Map(); // key -> { prio, run, resolve, reject }
function schedule(key, prio, run) {
  return new Promise((resolve, reject) => {
    pending.set(key, { prio, run, resolve, reject });
    pump();
  });
}
function bump(key, prio) {
  const j = pending.get(key);
  if (j && prio < j.prio) j.prio = prio;
}
let lastStart = 0;
function pump() {
  while (active < MAX_PARALLEL && pending.size) {
    let bestKey = null, best = null;
    for (const [k, j] of pending) if (!best || j.prio < best.prio) { best = j; bestKey = k; }
    pending.delete(bestKey);
    active++;
    // At least 1 s between request starts
    const wait = Math.max(0, lastStart + 1000 - Date.now());
    lastStart = Date.now() + wait;
    new Promise((r) => setTimeout(r, wait)).then(best.run).then(best.resolve, best.reject).finally(() => { active--; pump(); });
  }
}

/** One request to one server. Throws an error carrying status / banned / retryAfter / queryOnly. */
async function askServer(sv, q) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 35000); // the query itself says timeout:25
  try {
    const res = await fetch(sv.url, { method: 'POST', body: new URLSearchParams({ data: q }), signal: ctl.signal });
    const text = await res.text();
    const fail = (msg, extra = {}) => Object.assign(new Error(`${sv.name}: ${msg}`), { status: res.status }, extra);
    if (/banned/i.test(text)) throw fail('banned', { banned: true });
    if (!res.ok) throw fail(`HTTP ${res.status}`, { retryAfter: +res.headers.get('retry-after') || null });
    let json;
    try { json = JSON.parse(text); } catch { throw fail('not a map reply'); } // some send 200 with an HTML error page
    if (!Array.isArray(json.elements)) throw fail('bad reply');
    // A timed-out query can come back as 200 with no data and an error "remark": don't cache that.
    if (!json.elements.length && /error|timeout|out of memory/i.test(json.remark || '')) throw fail(json.remark, { queryOnly: /timeout|out of memory/i.test(json.remark) });
    return json;
  } catch (e) {
    if (e.name === 'AbortError') throw Object.assign(new Error(`${sv.name}: no answer in 35 s`), { status: 0 });
    if (e.status === undefined) e.status = 0; // network error
    throw e;
  } finally { clearTimeout(timer); }
}

/** Trail map for one area: the current server, then the next healthy ones; null when every server is resting. */
async function fromServers(key, prio, q) {
  for (let tries = 0; tries < SERVERS.length; tries++) {
    let sv = null;
    try {
      return await schedule(key, prio, () => {
        sv = pickServer(); // chosen when the request actually goes, not when it was queued
        if (!sv) return null;
        return askServer(sv, q);
      }).then((json) => { if (json && sv) serverOk(sv); return json; });
    } catch (e) {
      if (sv) restServer(sv, e);
    }
  }
  return null;
}

function ingest(data) {
  for (const el of data.elements) {
    if (el.type === 'node' && !graph.nodes.has(el.id)) {
      graph.nodes.set(el.id, { id: el.id, lat: el.lat, lon: el.lon, ways: new Set() });
    }
  }
  for (const el of data.elements) {
    if (el.type !== 'way' || graph.ways.has(el.id)) continue;
    const way = { id: el.id, nodes: el.nodes.filter((id) => graph.nodes.has(id)), tags: el.tags || {} };
    if (way.nodes.length < 2) continue;
    graph.ways.set(el.id, way);
    for (const id of way.nodes) graph.nodes.get(id).ways.add(el.id);
  }
  listeners.forEach((fn) => fn());
}

// Tiles are cached in IndexedDB for 14 days, so revisited trails work on weak signal.
const TTL = 14 * 24 * 3600 * 1000;
/** Trail-map tiles in a box, as [{ key, center }]; with fresh = whether a full (not simplified) copy under 14 days old is saved. */
export async function tilesIn(s, w, n, e) {
  const out = [];
  for (let y = Math.floor(s / TILE); y <= Math.floor(n / TILE); y++) {
    for (let x = Math.floor(w / TILE); x <= Math.floor(e / TILE); x++) {
      out.push({ key: `${y}:${x}`, center: { lat: (y + 0.5) * TILE, lon: (x + 0.5) * TILE }, fresh: !!(await readCache(`osm3:${y}:${x}`)) });
    }
  }
  return out;
}

async function readCache(key, ttl = TTL) {
  const v = await idbGet(key);
  return v && Date.now() - v.t < ttl ? v.d : null;
}
function writeCache(key, d) {
  idbSet(key, { t: Date.now(), d });
}

export const wayPoints = (way) => way.nodes.map((id) => graph.nodes.get(id));

const TRAIL_TYPES = new Set(['path', 'track', 'footway', 'bridleway', 'cycleway']);
export const isTrail = (tags) => TRAIL_TYPES.has(tags.highway);

/** May you ride (or walk) here, as far as the map says? Only a plain "no" counts; most trails don't say. */
export const allowed = (tags = {}, mode = 'bike') => (mode === 'hike' ? tags.foot !== 'no' : !/^(no|dismount)$/.test(tags.bicycle || ''));

/**
 * Turn OSM tags into what the condition model needs.
 * susceptibility: 0 (never muddy) .. 1 (turns to mud easily)
 * roughness: 0 (smooth) .. 1 (very rough). Used for the expected vibration.
 */
// ---- Am I actually on this way? ----
// Half the usual width (m) of each kind of way, from its centerline (which is what OSM maps) to its edge.
const HALF_WIDTH = {
  motorway: 9, trunk: 8, primary: 7, secondary: 6, tertiary: 5.5, unclassified: 4.5, residential: 4.5,
  living_street: 4, road: 4, pedestrian: 4, service: 3, track: 2.5,
};
export const halfWidth = (tags = {}) => HALF_WIDTH[(tags.highway || '').replace(/_link$/, '')] ?? 1.5;

/**
 * Probability you're on a way, given your distance (m) from its centerline and the position's
 * uncertainty (m): GPS accuracy for live fixes, or a few meters for a drawn route.
 * Inside the way's width → ~1. Beyond its edge it falls off over about one uncertainty.
 */
export function onWayProb(dist, tags, accuracy = 6) {
  const excess = Math.max(0, dist - halfWidth(tags));
  // Phones report accuracy generously (≈ a 68–95% radius), so trust about 70% of it.
  const s = Math.max(4, Math.min(25, (accuracy || 6) * 0.7));
  return Math.exp(-(excess * excess) / (2 * s * s));
}

/**
 * Blend a way's surface with "open ground" by how likely you are to be on the way.
 * Far from a road you're not on the road, even if it's the nearest thing on the map:
 * e.g. an unmapped dirt lot beside a street.
 */
export function blendOffWay(surface, onWay, dist, nearTags = null) {
  if (onWay == null || onWay >= 0.97) return surface;
  const OFF_SUSC = 0.7, OFF_ROUGH = 0.65; // same as highway=none (open ground)
  const b = {
    ...surface,
    pavedProb: (surface.pavedProb ?? 0) * onWay,
    susceptibility: onWay * surface.susceptibility + (1 - onWay) * OFF_SUSC,
    roughness: onWay * surface.roughness + (1 - onWay) * OFF_ROUGH,
    onWay,
  };
  b.paved = b.pavedProb >= 0.5;
  // Name the way the distance was measured to (the nearest mapped way), not necessarily the chosen surface
  const what = nearTags ? nearTags.name || 'the nearest mapped ' + (/^(path|footway|track|bridleway|cycleway)$/.test(nearTags.highway) ? 'path' : 'road') : surface.name || surface.label.toLowerCase();
  if (onWay < 0.5) {
    b.label = 'Off the mapped way (open ground)';
    b.name = null; b.known = false; b.difficulty = null;
    b.offWhy = `You're ~${Math.round(dist)} m from ${what}, so probably not on it (${Math.round(onWay * 100)}% chance)`;
  } else {
    b.offWhy = `~${Math.round(dist)} m from the middle of ${what}: ${Math.round(onWay * 100)}% chance you're on it`;
  }
  return b;
}

/** "Trail: surface unknown, likely dirt". The map doesn't say, so say what's likely instead of picking one. */
export function unknownLabel(kind, pavedProb) {
  const likely = pavedProb >= 0.5 ? 'paved' : 'dirt or gravel';
  return (kind ? kind + ': s' : 'S') + 'urface unknown, likely ' + likely;
}

// surface -> label, susceptibility, roughness. Every value used often in the US, and the common misspellings.
const SURFACES = {
  asphalt: ['Paved', 0.0, 0.15], paved: ['Paved', 0.0, 0.15], concrete: ['Concrete', 0.0, 0.15],
  'concrete:plates': ['Concrete', 0.0, 0.2], paving_stones: ['Pavers', 0.0, 0.25], sett: ['Cobbles', 0.02, 0.5],
  metal: ['Metal deck', 0.0, 0.2], wood: ['Boardwalk', 0.0, 0.3],
  compacted: ['Packed gravel', 0.22, 0.35], fine_gravel: ['Fine gravel', 0.25, 0.35],
  gravel: ['Gravel', 0.3, 0.55], pebblestone: ['Loose stone', 0.25, 0.6],
  rock: ['Rock', 0.08, 0.9], stone: ['Rock', 0.08, 0.85],
  dirt: ['Dirt', 0.75, 0.5], earth: ['Dirt', 0.75, 0.5], ground: ['Natural ground', 0.7, 0.5], soil: ['Dirt', 0.75, 0.5],
  mud: ['Mud', 1.0, 0.45], clay: ['Clay', 0.95, 0.45],
  grass: ['Grass', 0.6, 0.4], grass_paver: ['Grass pavers', 0.25, 0.4],
  sand: ['Sand', 0.2, 0.3], woodchips: ['Wood chips', 0.3, 0.3],
  unpaved: ['Unpaved', 0.6, 0.5],
  chipseal: ['Paved', 0.0, 0.25], 'concrete:lanes': ['Concrete strips', 0.02, 0.35], bricks: ['Brick', 0.0, 0.3], brick: ['Brick', 0.0, 0.3],
  cobblestone: ['Cobbles', 0.02, 0.55], unhewn_cobblestone: ['Cobbles', 0.02, 0.7], metal_grid: ['Metal deck', 0.0, 0.3],
  rubber: ['Rubber', 0.0, 0.15], tartan: ['Rubber', 0.0, 0.15], acrylic: ['Paved', 0.0, 0.15], artificial_turf: ['Turf', 0.02, 0.2],
  mulch: ['Wood chips', 0.3, 0.3], bark: ['Wood chips', 0.3, 0.3], wood_chips: ['Wood chips', 0.3, 0.3],
  shells: ['Crushed shell', 0.22, 0.35], limestone: ['Packed gravel', 0.22, 0.35], crushed_limestone: ['Packed gravel', 0.22, 0.35],
  rocks: ['Rock', 0.08, 0.9], rocky: ['Rock', 0.08, 0.9], bare_rock: ['Rock', 0.08, 0.85], stepping_stones: ['Stepping stones', 0.1, 0.8],
  natural: ['Natural ground', 0.7, 0.5], natural_ground: ['Natural ground', 0.7, 0.5],
};

/** [label, susceptibility, roughness, pavedProb] for a surface value, or null. A mix ("dirt;gravel") is averaged. */
function surfaceRow(s) {
  const one = (k) => { const r = Object.hasOwn(SURFACES, k) ? SURFACES[k] : null; return r && [...r, r[1] <= 0.02 ? 0.97 : 0]; };
  if (one(s)) return one(s);
  const parts = s.split(/[;,/|]/).map((k) => one(k.trim())).filter(Boolean);
  if (!parts.length) return null;
  const mean = (i) => parts.reduce((a, r) => a + r[i], 0) / parts.length;
  const names = [...new Set(parts.map((r) => r[0]))];
  return [names.length > 1 ? names[0] + ' and ' + names[1].toLowerCase() : names[0], mean(1), Math.max(...parts.map((r) => r[2])), mean(3)];
}

export function surfaceInfo(tags = {}) {
  const row = surfaceRow((tags.surface || '').toLowerCase());
  let label, susc, rough, known = true, kind = null;
  // pavedProb: how likely this is pavement (becomes the "Road" type's probability)
  let pavedProb;
  const hw = tags.highway || '';
  if (row) {
    [label, susc, rough, pavedProb] = row;
  } else {
    known = false;
    const grade = { grade1: 0.2, grade2: 0.4, grade3: 0.6, grade4: 0.7, grade5: 0.8 }[tags.tracktype];
    if (grade != null) {
      label = 'Track (' + tags.tracktype.replace('grade', 'grade ') + ')';
      susc = grade; rough = 0.3 + grade * 0.3; known = true;
      pavedProb = tags.tracktype === 'grade1' ? 0.4 : 0;
    } else if (hw === 'none') {
      label = 'Open ground (off-trail)'; susc = 0.7; rough = 0.65; pavedProb = 0;
    } else if (hw === 'footway' && /^(sidewalk|crossing|traffic_island)$/.test(tags.footway || '')) {
      // Sidewalks and crossings are almost always concrete or asphalt, even untagged
      label = tags.footway === 'crossing' ? 'Crossing' : 'Sidewalk'; susc = 0.4; rough = 0.2; pavedProb = 0.92;
    } else if (hw === 'cycleway') {
      kind = 'Bike path'; susc = 0.45; rough = 0.25; pavedProb = 0.75;
    } else if (hw === 'footway') {
      kind = 'Footpath'; susc = 0.6; rough = 0.35; pavedProb = 0.5;
    } else if (hw === 'path') {
      kind = 'Trail'; susc = 0.65; rough = 0.5; pavedProb = 0.12;
    } else if (hw === 'track') {
      kind = 'Track'; susc = 0.6; rough = 0.5; pavedProb = 0.05;
    } else if (hw === 'bridleway') {
      kind = 'Bridleway'; susc = 0.7; rough = 0.5; pavedProb = 0.02;
    } else {
      kind = ''; susc = 0.05; rough = 0.15; pavedProb = hw === 'service' ? 0.8 : 0.88;
    }
    // Hints that an untagged way is paved
    if (pavedProb > 0.02 && pavedProb < 0.9) {
      if (tags.lit === 'yes') pavedProb = Math.max(pavedProb, 0.75);
      if (/^(excellent|good)$/.test(tags.smoothness || '')) pavedProb = Math.max(pavedProb, 0.8);
    }
    if (kind != null) label = unknownLabel(kind, pavedProb);
  }
  // Dirt fire roads often carry "Road" in their name (e.g. "Ram's Head Road") but aren't pavement.
  if (pavedProb < 0.5 && /^(path|track|bridleway)$/.test(hw) && /\b(road|rd)\b/i.test(tags.name || '') && susc >= 0.3) {
    label = susc >= 0.55 ? 'Dirt fire road' : 'Gravel fire road';
  }
  const smooth = { excellent: -0.2, good: -0.1, intermediate: 0, bad: 0.1, very_bad: 0.2, horrible: 0.3, very_horrible: 0.4, impassable: 0.5 }[tags.smoothness];
  if (smooth != null) rough += smooth;
  const mtb = parseFloat(tags['mtb:scale']);
  if (!isNaN(mtb)) rough += mtb * 0.08;
  return {
    label,
    kind,
    known,
    pavedProb,
    paved: pavedProb >= 0.5,
    bridge: !!tags.bridge && tags.bridge !== 'no',
    tunnel: (!!tags.tunnel && tags.tunnel !== 'no') || tags.covered === 'yes',
    susceptibility: clamp(susc, 0, 1),
    roughness: clamp(rough, 0, 1),
    name: tags.name || tags.ref || '',
    difficulty: tags['mtb:scale'] ?? tags['mtb:scale:imba'] ?? tags.sac_scale ?? null,
  };
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ---- Untagged ways: read the surface from the neighbours ----
// When planning there's no sensor, so an untagged way's surface comes from what it connects to.
// An untagged link between two paved pieces of a bike path is almost surely paved; an untagged path
// whose neighbours are dirt trails is probably dirt. Roads it meets count a little (a trail can start at a street).
const contextCache = new Map(); // way id -> { pavedProb, why } | null
onGraphChange(() => contextCache.clear());

/** surfaceInfo for a mapped way, with an untagged surface guessed from the ways around it. */
export function surfaceInContext(way) {
  const base = surfaceInfo(way.tags);
  if (base.known || base.kind == null || base.pavedProb <= 0.02 || base.pavedProb >= 0.9) return base;
  if (!contextCache.has(way.id)) contextCache.set(way.id, neighbourVotes(way, base));
  const c = contextCache.get(way.id);
  if (!c) return base;
  return { ...base, pavedProb: c.pavedProb, paved: c.pavedProb >= 0.5, label: unknownLabel(base.kind, c.pavedProb), ctxWhy: c.why };
}

const TRAILISH = /^(path|track|footway|bridleway|cycleway)$/;

function neighbourVotes(way, base) {
  // Walk out from the way's nodes, through other untagged trail pieces of the same kind (up to ~400 m),
  // and collect votes from tagged ways. Each end is scored on its own so "paved at both ends" can count extra.
  const ends = [way.nodes[0], way.nodes[way.nodes.length - 1]];
  const sides = [];
  for (const start of [...ends, ...way.nodes.slice(1, -1)]) {
    const v = { paved: 0, dirt: 0, pavedTrail: 0, dirtTrail: 0 };
    const seen = new Set([way.id]);
    let frontier = [{ node: start, len: 0 }];
    for (let depth = 0; depth < 3 && frontier.length; depth++) {
      const next = [];
      for (const { node, len } of frontier) {
        for (const wid of graph.nodes.get(node)?.ways || []) {
          if (seen.has(wid)) continue;
          seen.add(wid);
          const w = graph.ways.get(wid);
          const si = surfaceInfo(w.tags);
          const trail = TRAILISH.test(w.tags.highway || '');
          if (trail && !si.known) {
            // Another untagged piece: look past it (same kind of way only), but it casts no vote itself
            const wl = wayLength(w);
            if (w.tags.highway === way.tags.highway && len + wl < 400) {
              const far = w.nodes[0] === node ? w.nodes[w.nodes.length - 1] : w.nodes[0];
              next.push({ node: far, len: len + wl });
            }
            continue;
          }
          let wt = trail ? 1 : 0.25;
          if (trail && w.tags.name && w.tags.name === way.tags.name) wt *= 2; // the same named path
          if (!trail && !si.known && si.pavedProb < 0.5) continue;
          v.paved += wt * si.pavedProb; v.dirt += wt * (1 - si.pavedProb);
          if (trail) { if (si.pavedProb >= 0.5) v.pavedTrail += wt; else v.dirtTrail += wt; }
        }
      }
      frontier = next;
    }
    sides.push(v);
  }
  const sum = (k) => sides.reduce((a, v) => a + v[k], 0);
  let paved = sum('paved'), dirt = sum('dirt');
  if (paved + dirt < 0.2) return null;
  // Paved trail at both ends: the way is a link in a paved path. Same for dirt.
  const [a, b] = sides;
  const bothPaved = a.pavedTrail > 0 && b.pavedTrail > 0 && !a.dirtTrail && !b.dirtTrail;
  const bothDirt = a.dirtTrail > 0 && b.dirtTrail > 0 && !a.pavedTrail && !b.pavedTrail;
  if (bothPaved) paved *= 2;
  if (bothDirt) dirt *= 2;
  const K = 1; // how much the kind of way counts, in votes
  const p = Math.max(0.03, Math.min(0.92, (base.pavedProb * K + paved) / (K + paved + dirt)));
  const why = bothPaved ? 'Joins paved paths at both ends'
    : bothDirt ? 'Joins dirt or gravel trails at both ends'
    : p > base.pavedProb + 0.1 ? 'Ways around it are mostly paved'
    : p < base.pavedProb - 0.1 ? 'Ways around it are mostly dirt or gravel' : null;
  return { pavedProb: p, why };
}

function wayLength(w) {
  let d = 0;
  for (let i = 1; i < w.nodes.length; i++) {
    const p = graph.nodes.get(w.nodes[i - 1]), q = graph.nodes.get(w.nodes[i]);
    const dy = (q.lat - p.lat) * 111000, dx = (q.lon - p.lon) * 111000 * Math.cos((p.lat * Math.PI) / 180);
    d += Math.hypot(dx, dy);
  }
  return d;
}
