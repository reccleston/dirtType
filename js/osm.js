// OpenStreetMap trail network via Overpass, cached in ~2 km tiles.
// Builds a graph of nodes and ways for matching your position and looking ahead.

import { idbGet, idbSet } from './store.js';

const ENDPOINTS = [
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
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
          tiles.delete(key); // allow a retry later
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
  if (!data) {
    try {
      data = compact(await fetchWithRetry(`${y}:${x}`, prio, q));
      writeCache(cacheKey, data);
    } catch (e) {
      // Map servers busy: an older cached copy (without sidewalk tags) beats nothing. Refetched next time.
      data = await readCache(`osm2:${y}:${x}`);
      if (!data) throw e;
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
// 2 per client; a 3rd got instant 504s from maps.mail.ru on 2026-12-09.
const MAX_PARALLEL = 2;

/** All mirrors failing is often momentary (overload, rate limit): try a few more times before giving up. */
async function fetchWithRetry(key, prio, q) {
  const waits = [2000, 6000, 15000];
  for (let i = 0; ; i++) {
    try {
      return await schedule(key, prio, () => overpassNow(q));
    } catch (e) {
      if (i >= waits.length) throw e;
      await new Promise((r) => setTimeout(r, waits[i])); // wait outside the queue, so other tiles can go
    }
  }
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
function pump() {
  while (active < MAX_PARALLEL && pending.size) {
    let bestKey = null, best = null;
    for (const [k, j] of pending) if (!best || j.prio < best.prio) { best = j; bestKey = k; }
    pending.delete(bestKey);
    active++;
    best.run().then(best.resolve, best.reject).finally(() => { active--; pump(); });
  }
}

// Remember whichever mirror answered fastest last time (across visits).
let preferred = +(localStorage.getItem('dirttype:overpass') || 0) % ENDPOINTS.length;

/** One request to one mirror. Rejects on HTTP errors, non-JSON bodies, or abort. */
async function tryMirror(idx, q, signal) {
  const res = await fetch(ENDPOINTS[idx], { method: 'POST', body: new URLSearchParams({ data: q }), signal });
  if (!res.ok) throw new Error(`Overpass ${res.status}`);
  const json = await res.json(); // some mirrors send 200 with an HTML error page: this throws
  if (!Array.isArray(json.elements)) throw new Error('Overpass: bad reply');
  // A timed-out or failed query can come back as 200 with no data and an error "remark": don't cache that.
  if (!json.elements.length && /error|timeout|out of memory/i.test(json.remark || '')) throw new Error('Overpass: ' + json.remark);
  return json;
}

/**
 * Hedged request: ask the preferred mirror; if it hasn't answered in a few seconds (or fails),
 * also ask the next one, and so on. First good answer wins and the rest are cancelled.
 */
const HEDGE_MS = 4000;
async function overpassNow(q) {
  const order = ENDPOINTS.map((_, i) => (preferred + i) % ENDPOINTS.length);
  const ctl = new AbortController();
  const timeout = setTimeout(() => ctl.abort(), 45000);
  const errors = [];
  try {
    return await new Promise((resolve, reject) => {
      let started = 0, failed = 0, done = false, hedge = null;
      const launch = () => {
        if (done || started >= order.length) return;
        const idx = order[started++];
        clearTimeout(hedge);
        hedge = setTimeout(launch, HEDGE_MS);
        tryMirror(idx, q, ctl.signal).then(
          (json) => {
            if (done) return;
            done = true; clearTimeout(hedge);
            if (idx !== preferred) { preferred = idx; try { localStorage.setItem('dirttype:overpass', idx); } catch {} }
            resolve(json);
          },
          (err) => {
            errors.push(err);
            if (done) return;
            if (++failed >= order.length) { done = true; clearTimeout(hedge); reject(errors[0]); }
            else launch(); // failed fast: try the next mirror right away
          },
        );
      };
      launch();
    });
  } finally {
    clearTimeout(timeout);
    ctl.abort(); // cancel the slower mirrors
  }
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
async function readCache(key) {
  const v = await idbGet(key);
  return v && Date.now() - v.t < TTL ? v.d : null;
}
function writeCache(key, d) {
  idbSet(key, { t: Date.now(), d });
}

export const wayPoints = (way) => way.nodes.map((id) => graph.nodes.get(id));

const TRAIL_TYPES = new Set(['path', 'track', 'footway', 'bridleway', 'cycleway']);
export const isTrail = (tags) => TRAIL_TYPES.has(tags.highway);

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

export function surfaceInfo(tags = {}) {
  const s = (tags.surface || '').toLowerCase();
  const table = {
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
  };
  let label, susc, rough, known = true;
  // pavedProb: how likely this is pavement (becomes the "Road" type's probability)
  let pavedProb;
  const hw = tags.highway || '';
  if (table[s]) {
    [label, susc, rough] = table[s];
    pavedProb = susc <= 0.02 ? 0.97 : 0;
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
      label = 'Bike path (surface untagged)'; susc = 0.45; rough = 0.25; pavedProb = 0.75;
    } else if (hw === 'footway') {
      label = 'Footpath (surface untagged)'; susc = 0.6; rough = 0.35; pavedProb = 0.5;
    } else if (hw === 'path') {
      label = 'Trail (surface untagged)'; susc = 0.65; rough = 0.5; pavedProb = 0.12;
    } else if (hw === 'track') {
      label = 'Dirt/gravel track (untagged)'; susc = 0.6; rough = 0.5; pavedProb = 0.05;
    } else if (hw === 'bridleway') {
      label = 'Bridleway (surface untagged)'; susc = 0.7; rough = 0.5; pavedProb = 0.02;
    } else {
      label = 'Surface untagged'; susc = 0.05; rough = 0.15; pavedProb = hw === 'service' ? 0.8 : 0.88;
    }
    // Hints that an untagged way is paved
    if (pavedProb > 0.02 && pavedProb < 0.9) {
      if (tags.lit === 'yes') pavedProb = Math.max(pavedProb, 0.75);
      if (/^(excellent|good)$/.test(tags.smoothness || '')) pavedProb = Math.max(pavedProb, 0.8);
    }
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
