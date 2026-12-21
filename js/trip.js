// The ride being recorded, and the copy of it kept on this phone so a locked screen, another app or a reload
// doesn't lose it. The copy is deleted when you close the ride's summary; nothing is uploaded.
//
// A trip: { t0, t1, seen, pts, dist, byLevel, ice, away, gapDist, vibe }
//   seen: when the last GPS fix came in (ms) · away: ms with nothing recorded (phone locked, another app open)
//   gapDist: straight-line metres between where recording stopped and where it picked up again
//   pts: { lat, lon, ele, t, best, ice, c, d, gap? }. d: metres along; gap: nothing was recorded just before this point

import { idbGet, idbPutAll, idbDeletePrefix } from './store.js';

const KEY = 'trip'; // the trip without its points; the points are in 'trip:0', 'trip:1', …
const BLOCK = 200;  // points per record, so a save only rewrites the newest ones

export const newTrip = (levels, t0 = Date.now()) =>
  ({ t0, t1: null, seen: t0, pts: [], dist: 0, byLevel: Array(levels).fill(0), ice: 0, away: 0, gapDist: 0, vibe: false });

/** What to store: the trip, and its blocks of points from number `from` on */
export function tripRecords(trip, from = 0) {
  const { pts, ...head } = trip;
  const out = [[KEY, { ...head, n: pts.length }]];
  for (let b = Math.floor(from / BLOCK); b * BLOCK < pts.length; b++) out.push([`${KEY}:${b}`, pts.slice(b * BLOCK, (b + 1) * BLOCK)]);
  return out;
}

/** The trip back from its records. get(key) resolves to a record or null. */
export async function readTrip(get) {
  const head = await get(KEY);
  if (!head) return null;
  const { n, ...trip } = head;
  trip.pts = [];
  for (let b = 0; b * BLOCK < n; b++) {
    const block = await get(`${KEY}:${b}`);
    if (!block) break;
    trip.pts.push(...block);
  }
  return trip;
}

let saved = { t0: null, n: 0 }; // how much of which trip is already stored
export async function saveTrip(trip) {
  const n = trip.pts.length;
  const ok = await idbPutAll(tripRecords(trip, saved.t0 === trip.t0 ? saved.n : 0));
  if (ok) saved = { t0: trip.t0, n };
  return ok;
}
export const loadTrip = () => readTrip(idbGet);
export function clearTrip() {
  saved = { t0: null, n: 0 };
  return idbDeletePrefix(KEY);
}

/** GPX with the terrain per point. A stretch that wasn't recorded starts a new segment instead of a straight line. */
export function tripGpx(trip, labelOf) {
  const x = (v) => String(v).replace(/[<&]/g, (c) => (c === '<' ? '&lt;' : '&amp;'));
  const pts = trip.pts.map((p, i) => (p.gap && i ? '</trkseg><trkseg>\n' : '') +
    `<trkpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}">` +
    (p.ele != null ? `<ele>${p.ele.toFixed(1)}</ele>` : '') + `<time>${new Date(p.t).toISOString()}</time>` +
    `<desc>${x(labelOf(p))}</desc></trkpt>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="dirtType" xmlns="http://www.topografix.com/GPX/1/1">\n` +
    `<trk><name>dirtType trip</name><trkseg>\n${pts}\n</trkseg></trk>\n</gpx>\n`;
}
