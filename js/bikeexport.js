// Bike computer export: the route analysis (the same model as the web app) turned into
//  1. a short text code for the Garmin Connect IQ data field (bike/garmin/), and
//  2. a FIT course file with a named cue at every terrain change (Wahoo ELEMNT, and Garmin Edge "Up Ahead").
// Both are built from the route panel's results, so any change to the model reaches the bike computers
// with the next export; the device code only reads the format below (see bike/FORMAT.md).

import { hasHazard } from './model.js';
import { pointAt } from './geo.js';
import { encodeCourse, POINT } from '../bike/wahoo/fitcourse.js';

export const CODE_VERSION = 'DT1';
const UNIT = 50; // meters per length unit in the code
const FIELD_MAX = 780; // Garmin Connect's settings fields take about 800 characters

/** Consecutive stretches with the same headline and ice flag: [{ d0, d1, best, ice }] */
export function terrainRuns(chunks) {
  const runs = [];
  for (const c of chunks) {
    const s = c.trip?.summary ?? c.summary;
    const best = s.best, ice = hasHazard(s.hazard);
    const last = runs[runs.length - 1];
    if (last && last.best === best && last.ice === ice && Math.abs(last.d1 - c.d0) < 1) last.d1 = c.d1;
    else runs.push({ d0: c.d0, d1: c.d1, best, ice });
  }
  return runs;
}

/** Fold stretches shorter than minLen into their neighbor (ice wins: better a warning too many than one too few). */
export function smoothRuns(runs, minLen) {
  let out = runs.map((r) => ({ ...r }));
  for (let pass = 0; pass < 6; pass++) {
    let changed = false;
    const next = [];
    for (let i = 0; i < out.length; i++) {
      const r = out[i];
      if (r.d1 - r.d0 >= minLen || out.length === 1) { next.push(r); continue; }
      const prev = next[next.length - 1], after = out[i + 1];
      const into = !prev ? after : !after ? prev : (prev.d1 - prev.d0 >= after.d1 - after.d0 ? prev : after);
      if (into === prev) { prev.d1 = r.d1; prev.ice = prev.ice || r.ice; } else { after.d0 = r.d0; after.ice = after.ice || r.ice; }
      changed = true;
    }
    // join neighbors that now match
    out = [];
    for (const r of next) {
      const last = out[out.length - 1];
      if (last && last.best === r.best && last.ice === r.ice) last.d1 = r.d1; else out.push(r);
    }
    if (!changed) break;
  }
  return out;
}

const b36 = (n, w) => Math.max(0, Math.round(n)).toString(36).toUpperCase().padStart(w, '0').slice(-w);

/**
 * The Garmin code: "DT1" + route length (4 base-36 digits, 10 m units) + one 3-character group per stretch:
 * state (0–5 = Firm, Tacky, Soft, Muddy, Sloppy, Road; G–L = the same with ice) and length (2 base-36 digits, 50 m units).
 * Returns { code, parts: [field1, field2], runs } — parts split the code for Garmin Connect's two setting fields.
 */
export function garminCode(chunks, length) {
  let runs = terrainRuns(chunks);
  for (let min = 0; ; min += 100) {
    const r = min ? smoothRuns(runs, min) : runs;
    let body = '', prevEnd = 0;
    for (let i = 0; i < r.length; i++) {
      const end = i === r.length - 1 ? Math.round(length / UNIT) : Math.round(r[i].d1 / UNIT);
      let units = end - prevEnd;
      if (units <= 0) continue; // shorter than 25 m: its neighbor takes it
      const state = (r[i].ice ? 'GHIJKL' : '012345')[r[i].best];
      while (units > 0) { const u = Math.min(1295, units); body += state + b36(u, 2); units -= u; }
      prevEnd = end;
    }
    const code = CODE_VERSION + b36(length / 10, 4) + body;
    if (code.length <= 2 * FIELD_MAX || min > 5000) {
      return { code, parts: [code.slice(0, FIELD_MAX), code.slice(FIELD_MAX)], runs: r, smoothedTo: min };
    }
  }
}

/** Decode a code (the same logic as bike/garmin/source/Profile.mc), for checking. */
export function decodeCode(code) {
  code = code.replace(/\s+/g, '').toUpperCase();
  if (!code.startsWith(CODE_VERSION)) return null;
  const total = parseInt(code.slice(3, 7), 36) * 10;
  const runs = [];
  let d = 0;
  for (let i = 7; i + 3 <= code.length; i += 3) {
    const ch = code[i], len = parseInt(code.slice(i + 1, i + 3), 36) * UNIT;
    let k = '012345'.indexOf(ch), ice = false;
    if (k < 0) { k = 'GHIJKL'.indexOf(ch); ice = true; }
    if (k < 0 || !(len > 0)) return null;
    runs.push({ d0: d, d1: d + len, best: k, ice });
    d += len;
  }
  return { total, runs };
}

const CUE_NAMES = ['Firm', 'Tacky', 'Soft', 'Muddy', 'Sloppy', 'Road'];
function fmtShort(m) { return m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 0 : 1)}km` : `${Math.round(m / 10) * 10}m`; }

/**
 * FIT course with a cue where the terrain changes: "Muddy 400m", "Road+ice 1.2km".
 * route: { points, cum, length, etaAt? } as in the route panel. Short stretches (< 150 m, or < 50 m if icy)
 * are folded in so the cue list stays readable.
 */
export function fitCourse(route, chunks, name, departMs = Date.now()) {
  const runs = smoothRuns(terrainRuns(chunks), 150);
  const at = (d) => departMs + (route.etaAt ? route.etaAt(d) : d / 5) * 1000;
  const points = route.points.map((p, i) => ({ lat: p.lat, lon: p.lon, ele: p.ele ?? null, dist: route.cum[i], time: at(route.cum[i]) }));
  const coursePoints = runs.map((r) => {
    const p = pointAt(route.points, route.cum, Math.min(r.d0 + 1, route.length));
    const label = CUE_NAMES[r.best] + (r.ice ? '+ice' : '');
    return { lat: p.lat, lon: p.lon, dist: r.d0, time: at(r.d0), name: `${label} ${fmtShort(r.d1 - r.d0)}`, type: r.ice ? POINT.danger : POINT.generic };
  });
  return encodeCourse({ name: name || 'dirtType', points, coursePoints });
}

