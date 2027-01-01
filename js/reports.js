// Your own condition reports, stored on the device. Nearby, recent reports pull predictions toward what you saw.

import { haversine } from './geo.js';
import { ROAD_INDEX } from './model.js';
import { keep } from './store.js';

// level: 0..4 dirt ladder, 5 = road, or 'icy' (a hazard flag, not a ground type)

const KEY = 'dirttype:reports';

let held = { text: null, all: [] }; // the last read, so working through a route doesn't read them thousands of times
/** All reports. It's a shared list: change it only through the functions here. */
export function loadReports() {
  const text = localStorage.getItem(KEY) || '[]';
  if (held.text !== text) held = { text, all: readReports(text) };
  return held.all.slice();
}
function readReports(text) {
  let all;
  try { all = JSON.parse(text); } catch { return []; }
  // v1 saved "Frozen" as level 5. Level 5 is now Road, so convert old ones to the Icy flag.
  let changed = false;
  for (const r of all) if (!r.v) { if (r.level === 5) r.level = 'icy'; r.v = 2; changed = true; }
  if (changed) saveAll(all);
  return all;
}

export function addReport({ lat, lon, level, t = Date.now(), source = 'live', way = null, name = null, pm }) {
  const all = loadReports();
  const r = { lat, lon, level, t, source, v: 2 };
  if (way != null) r.way = way; // OSM way id of the trail you were on, for per-trail corrections
  if (name) r.name = name; // the trail's name, so other mapped pieces of the same trail count too
  if (pm !== undefined) r.pm = pm; // known already (a recorded ride): see noteModel
  all.push(r);
  saveAll(all);
  return all;
}

/**
 * Note what the model said when you made a report (its prior, before your reports and any per-trail correction).
 * pm: prior mean on the dirt ladder, or null when the comparison isn't meaningful (road, frozen, no weather).
 */
export function noteModel(t, pm) {
  const all = loadReports();
  const r = all.find((x) => x.t === t);
  if (!r) return;
  r.pm = pm == null ? null : Math.round(pm * 100) / 100;
  saveAll(all);
}

/** Take back the reports made at these times (each report's t is its id) */
export function removeReports(ts) {
  const all = loadReports(), left = all.filter((r) => !ts.includes(r.t));
  if (left.length < all.length) saveAll(left);
}

export function clearReports() {
  localStorage.removeItem(KEY);
  version++;
}

let version = 0; // bumped on every change, so trail corrections recompute
function saveAll(all) {
  if (!keep(KEY, JSON.stringify(all))) console.warn("Couldn't keep the report on this phone: its storage is full or off");
  version++;
}

export function exportReports() {
  return JSON.stringify(loadReports(), null, 2);
}

/**
 * Evidence from reports near p at time t.
 * Weight falls off with distance (~120 m) and age (about a day, longer in wet weather).
 * Rain since the report also weakens it, because conditions have changed.
 */
export function reportEvidence(p, t, { wetness = 0.3, rainSince = () => 0 } = {}) {
  const out = [];
  const ageTau = (wetness > 0.5 ? 48 : 24) * 3600e3;
  for (const r of loadReports()) {
    if (r.t > t + 60e3) continue; // ignore reports "from the future" when looking at a past date
    const d = haversine(p, r);
    if (d > 500) continue;
    // You saw it with your own eyes: a fresh report within ~30 m is near-decisive.
    let w = 0.97 * Math.exp(-Math.max(0, d - 30) / 120) * Math.exp(-Math.max(0, t - r.t) / ageTau);
    const rain = rainSince(r.t);
    if (rain > 3 && typeof r.level === 'number' && r.level < 3) w *= Math.exp(-rain / 8); // rain since a "dry" report
    if (r.level === 'icy') w *= Math.exp(-(t - r.t) / (8 * 3600e3)); // ice changes within hours
    if (w < 0.03) continue;
    out.push(
      r.level === 'icy' ? { icy: true, weight: w, label: 'report' }
        : r.level === ROAD_INDEX ? { road: true, weight: w, label: 'report' }
        : { position: r.level, sigma: 0.45, weight: w, label: 'report' },
    );
  }
  return out;
}

// ---------- Per-trail corrections ----------
// On a trail you ride often, your reports show whether it tends to be wetter or drier than the model predicts
// (a spring, a clay band, a sunny ridge the soil map misses). Each report saved with the model's prior gives one
// "miss": your level minus the prior. The misses on one trail, one per day, averaged and shrunk toward zero,
// become an offset on the dirt ladder for that trail.
// GUESSES, not yet checked against real rides: the numbers below.
export const TRAIL = {
  minDays: 3, // "ridden often": misses from at least this many different days before any correction
  shrink: 2, // pseudo-days of "no correction", so 3 days of +1 give +0.6, not +1
  halfLifeDays: 120, // older days count less (trails change: drainage work, a new reroute, the season)
  max: 1.5, // never move the prior more than 1.5 levels
  nameKm: 3, // other pieces of a trail with the same name count within this distance
};

let cache = { version: -1, map: new Map() };

/**
 * Correction for the trail at p (OSM way id and name; either may be null) at time t.
 * Returns { offset, days } or null when there isn't enough to go on.
 */
export function trailOffset(wayId, name, p, t = Date.now()) {
  if (wayId == null && !name) return null;
  if (cache.version !== version) cache = { version, map: new Map() };
  const key = `${wayId}|${name || ''}|${Math.round(p.lat * 50)}:${Math.round(p.lon * 50)}|${Math.floor(t / 864e5)}`;
  if (cache.map.has(key)) return cache.map.get(key);
  const out = computeOffset(loadReports(), wayId, name, p, t);
  cache.map.set(key, out);
  return out;
}

export function computeOffset(reports, wayId, name, p, t = Date.now(), cfg = TRAIL) {
  const days = new Map(); // day -> [misses]
  for (const r of reports) {
    if (typeof r.level !== 'number' || r.level > 4 || r.pm == null || r.t > t + 60e3) continue;
    const same = (wayId != null && r.way === wayId) || (name && r.name === name && haversine(p, r) < cfg.nameKm * 1000);
    if (!same) continue;
    const day = Math.floor(r.t / 864e5);
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(r.level - r.pm);
  }
  if (days.size < cfg.minDays) return null;
  let sw = 0, swr = 0;
  for (const [day, misses] of days) {
    const ageDays = Math.max(0, t / 864e5 - day);
    const w = Math.pow(0.5, ageDays / cfg.halfLifeDays);
    sw += w;
    swr += w * (misses.reduce((a, b) => a + b, 0) / misses.length);
  }
  const offset = Math.max(-cfg.max, Math.min(cfg.max, swr / (sw + cfg.shrink)));
  return Math.abs(offset) < 0.15 ? { offset: 0, days: days.size } : { offset, days: days.size };
}

/** How many trails have enough reports for a correction (for the reports line in Settings). */
export function trailsLearned(reports = loadReports()) {
  const days = new Map(); // trail key -> Set of days
  for (const r of reports) {
    if (typeof r.level !== 'number' || r.level > 4 || r.pm == null || (r.way == null && !r.name)) continue;
    const k = r.name || `way ${r.way}`;
    if (!days.has(k)) days.set(k, new Set());
    days.get(k).add(Math.floor(r.t / 864e5));
  }
  return [...days.values()].filter((d) => d.size >= TRAIL.minDays).length;
}
