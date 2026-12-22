// Routes you save to ride later: kept on this phone only, until you delete them (or "Clear saved places").
// The ground is worked out fresh each time one is loaded. What was predicted when you saved it is kept only to compare
// with, so the app can say when the terrain has changed.
//
// List entry 'routes:<id>': { id, name, kind, profile, created, updated, length, ascent, shape, ride?, edited? }
//   kind: 'ab' (planned), 'gpx' (from a file), 'changed' (trails added or cut in Explore) or 'ride' (made from an Activity)
//   shape: the line, small, for the list · ride: the start time of the Activity it came from · edited: its line isn't quite the ride's
// Route 'route:<id>': { v, points: [{ lat, lon, ele? }], segs, straight, ground }
//   segs: the ways an A→B route takes, as the router said ({ end, tags }) · straight: a straight line over open ground
//   ground: the prediction when it was saved, { made, leave, runs: [{ d1, best, ice }] }, or null; best is null where there was no weather

import { idbGet, idbList, idbPutAll, idbDelete } from './store.js';
import { cumulative } from './geo.js';
import { hasHazard } from './model.js';

const head = (id) => `routes:${id}`, body = (id) => `route:${id}`;

/** The two records to store for a route */
export function routeRecords({ id, name, kind, profile, created, updated, points, segs = null, straight = false, ascent = null, ground = null, ride = null, edited = false }) {
  const pts = points.map((p) => (p.ele != null ? { lat: p.lat, lon: p.lon, ele: p.ele } : { lat: p.lat, lon: p.lon }));
  const cum = cumulative(pts);
  return [
    [head(id), { id, name, kind, profile, created, updated, length: cum[cum.length - 1], ascent, shape: shapeOf(pts), ...(ride != null && { ride, edited }) }],
    [body(id), { v: 1, points: pts, segs, straight, ground }],
  ];
}

/** A recorded ride's track as a route's points: where it stood still once only, with the map's own heights when it has them throughout */
export function ridePoints(pts) {
  const level = pts.every((p) => p.ground != null);
  return pts.filter((p, i) => !i || p.lat !== pts[i - 1].lat || p.lon !== pts[i - 1].lon)
    .map((p) => ({ lat: p.lat, lon: p.lon, ...(level && { ele: p.ground }) }));
}

/** The line as up to 60 [x, y] points in a 0–100 box, north up, for the little picture in the list */
export function shapeOf(points, max = 60) {
  const k = Math.cos((points[0].lat * Math.PI) / 180);
  const step = Math.max(1, (points.length - 1) / (max - 1)), some = [];
  for (let i = 0; i < points.length - 1; i += step) some.push(points[Math.round(i)]);
  some.push(points[points.length - 1]);
  const xs = some.map((p) => p.lon * k), ys = some.map((p) => -p.lat);
  const x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0, h = Math.max(...ys) - y0;
  const s = 100 / (Math.max(w, h) || 1);
  return some.map((_, i) => [Math.round((xs[i] - x0 - w / 2) * s + 50), Math.round((ys[i] - y0 - h / 2) * s + 50)]);
}

/** Save a route: a new one, or over an old one when `id` is given. Returns its list entry, or null if it couldn't be stored. */
export async function saveRoute(route) {
  const t = Date.now();
  const old = route.id ? await idbGet(head(route.id)) : null;
  const id = route.id || t.toString(36) + Math.random().toString(36).slice(2, 7);
  const records = routeRecords({ ...route, id, created: old?.created ?? t, updated: t });
  if (!(await idbPutAll(records))) return null;
  navigator.storage?.persist?.().catch(() => {}); // ask the browser not to clear it when space runs low
  return records[0][1];
}

/** All list entries, newest first; null when the phone's storage can't be read */
export async function listRoutes() {
  const all = await idbList('routes:');
  return all && all.sort((a, b) => b.updated - a.updated);
}
export const loadSavedRoute = (id) => idbGet(body(id));
/** Add the ground to a route saved before its prediction was ready */
export async function setGround(id, ground) {
  const saved = await loadSavedRoute(id);
  return !!saved && idbPutAll([[body(id), { ...saved, ground }]]);
}
export const deleteRoute = (id) => idbDelete([head(id), body(id)]);
export async function renameRoute(entry, name) {
  return idbPutAll([[head(entry.id), { ...entry, name }]]);
}

/** The ways along part of a route (d0–d1), measured from the part's start */
export const cutSegs = (segs, d0, d1) =>
  segs && segs.filter((s, i) => s.end > d0 && (i ? segs[i - 1].end : 0) < d1).map((s) => ({ ...s, end: Math.min(s.end, d1) - d0 }));

/** The prediction along a route, small enough to keep: one run per change of ground. chunks: with .trip worked out. */
export function groundOf(chunks, leave, made = Date.now()) {
  const runs = [];
  for (const c of chunks) {
    const best = c.wxSeries ? c.trip.summary.best : null, ice = best != null && hasHazard(c.trip.summary.hazard);
    const last = runs[runs.length - 1];
    if (last && last.best === best && last.ice === ice) last.d1 = c.d1;
    else runs.push({ d1: c.d1, best, ice });
  }
  return { made, leave, runs };
}

export const SAME = 50; // meters: less than this different is the same ground
/**
 * What's different along the route between two predictions: { known, changed, moves: [{ from, to, m }], iceNew, iceGone },
 * in meters. known: how much of it both had weather for. Moves are ground types, the longest first.
 */
export function compareGround(then, now) {
  const moves = new Map();
  let known = 0, changed = 0, iceNew = 0, iceGone = 0, d = 0, i = 0, j = 0;
  while (i < then.runs.length && j < now.runs.length) {
    const a = then.runs[i], b = now.runs[j], end = Math.min(a.d1, b.d1), m = Math.max(0, end - d);
    if (a.best != null && b.best != null) {
      known += m;
      if (a.best !== b.best) { const k = `${a.best}:${b.best}`; moves.set(k, (moves.get(k) || 0) + m); }
      if (b.ice && !a.ice) iceNew += m;
      if (a.ice && !b.ice) iceGone += m;
      if (a.best !== b.best || a.ice !== b.ice) changed += m;
    }
    d = Math.max(d, end);
    if (a.d1 <= end) i++;
    if (b.d1 <= end) j++;
  }
  return { known, changed, iceNew, iceGone, moves: [...moves].map(([k, m]) => { const [from, to] = k.split(':').map(Number); return { from, to, m }; }).sort((x, y) => y.m - x.m) };
}
