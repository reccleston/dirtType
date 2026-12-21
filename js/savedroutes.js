// Routes you save to ride later: kept on this phone only, until you delete them (or "Clear saved places").
// What's kept is the line itself, never the prediction: the ground is worked out fresh each time one is loaded.
//
// List entry 'routes:<id>': { id, name, kind, profile, created, updated, length, ascent, shape }
//   kind: 'ab' (planned), 'gpx' (from a file) or 'changed' (trails added or cut in Explore) · shape: the line, small, for the list
// Route 'route:<id>': { v, points: [{ lat, lon, ele? }], segs, straight }
//   segs: the ways an A→B route takes, as the router said ({ end, tags }) · straight: a straight line over open ground

import { idbGet, idbList, idbPutAll, idbDelete } from './store.js';
import { cumulative } from './geo.js';

const head = (id) => `routes:${id}`, body = (id) => `route:${id}`;

/** The two records to store for a route */
export function routeRecords({ id, name, kind, profile, created, updated, points, segs = null, straight = false, ascent = null }) {
  const pts = points.map((p) => (p.ele != null ? { lat: p.lat, lon: p.lon, ele: p.ele } : { lat: p.lat, lon: p.lon }));
  const cum = cumulative(pts);
  return [
    [head(id), { id, name, kind, profile, created, updated, length: cum[cum.length - 1], ascent, shape: shapeOf(pts) }],
    [body(id), { v: 1, points: pts, segs, straight }],
  ];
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
export const deleteRoute = (id) => idbDelete([head(id), body(id)]);
export async function renameRoute(entry, name) {
  return idbPutAll([[head(entry.id), { ...entry, name }]]);
}

/** The ways along part of a route (d0–d1), measured from the part's start */
export const cutSegs = (segs, d0, d1) =>
  segs && segs.filter((s, i) => s.end > d0 && (i ? segs[i - 1].end : 0) < d1).map((s) => ({ ...s, end: Math.min(s.end, d1) - d0 }));
