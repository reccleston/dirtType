// The ride being recorded, and the copy of it kept on this phone so a locked screen, another app or a reload
// doesn't lose it. The copy is deleted when you save or discard the ride (saved rides: js/rides.js); nothing is uploaded.
//
// A trip: { t0, t1, seen, pts, dist, byLevel, ice, away, gapDist, vibe }
//   seen: when the last GPS fix came in (ms) · away: ms with nothing recorded (phone locked, another app open)
//   gapDist: straight-line metres between where recording stopped and where it picked up again
//   pts: { lat, lon, ele, t, best, ice, c, d, gap? }. d: metres along; gap: nothing was recorded just before this point
//   day: the weather that day (js/journal.js) · text: what you wrote about the ride · name, savedId: the route you rode
//   check, and pre / plan / vibe / f on points: the locked prediction and your answers (js/check.js)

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

// ---------- GPX ----------
// Any app reads the track, times and a terrain label per point. dirtType's own data goes in GPX <extensions>, which
// other apps skip: the ride's under <trk>, each point's under <trkpt>, both as JSON. So the file opens here as it was.
const NS = 'https://reccleston.github.io/dirtType/gpx/1';
const xml = (v) => String(v).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
const json = (v) => xml(JSON.stringify(v, (_, x) => (typeof x === 'number' ? +x.toFixed(6) : x)));

/** GPX with the terrain per point. A stretch that wasn't recorded starts a new segment instead of a straight line. */
export function tripGpx(trip, labelOf) {
  const { pts: _, ...head } = trip;
  const pts = trip.pts.map((p, i) => {
    const { lat, lon, ele, t, ...own } = p;
    return (p.gap && i ? '</trkseg><trkseg>\n' : '') +
      `<trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}">` +
      (ele != null ? `<ele>${ele.toFixed(1)}</ele>` : '') + `<time>${new Date(t).toISOString()}</time>` +
      `<desc>${xml(labelOf(p))}</desc><extensions><dt:pt>${json(own)}</dt:pt></extensions></trkpt>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="dirtType" xmlns="http://www.topografix.com/GPX/1/1" xmlns:dt="${NS}">\n` +
    `<trk><name>${xml(trip.name || 'dirtType trip')}</name><extensions><dt:ride>${json(head)}</dt:ride></extensions><trkseg>\n${pts}\n</trkseg></trk>\n</gpx>\n`;
}

/** The ride back from a GPX dirtType saved, or null for any other file (or one whose dirtType data was lost) */
export function rideFromGpx(text, parse = (t) => new DOMParser().parseFromString(t, 'application/xml')) {
  if (!text.includes(NS)) return null;
  try {
    const doc = parse(text), own = (el, name) => el.getElementsByTagNameNS(NS, name)[0]?.textContent;
    const head = JSON.parse(own(doc, 'ride')), nodes = [...doc.getElementsByTagNameNS('*', 'trkpt')];
    const child = (n, name) => n.getElementsByTagNameNS('*', name)[0]?.textContent;
    const pts = nodes.map((n) => {
      const raw = own(n, 'pt');
      const ele = child(n, 'ele');
      return raw && { ...JSON.parse(raw), lat: +n.getAttribute('lat'), lon: +n.getAttribute('lon'), ele: ele == null ? null : +ele, t: Date.parse(child(n, 'time')) };
    }).filter(Boolean);
    return cleanTrip({ ...head, pts }, nodes.length);
  } catch { return null; }
}

/** A trip read from a file, with everything the app relies on checked; null if it can't be shown as it was. */
export function cleanTrip(t, points = t.pts.length) {
  const num = (v) => typeof v === 'number' && isFinite(v);
  const dist = (d) => Array.isArray(d) && d.length === t.byLevel.length && d.every((v) => num(v) && v >= 0);
  const level = (v) => Number.isInteger(v) && v >= 0 && v < t.byLevel.length;
  const text = (v) => (typeof v === 'string' ? v.slice(0, 200) : null);
  if (![t.t0, t.t1, t.dist].every(num) || !Array.isArray(t.byLevel) || t.byLevel.length !== 6 || !t.byLevel.every(num)) return null;
  const said = (q) => (q && dist(q.d) && (q.at === undefined || num(q.at)) ? q : undefined);
  const pts = t.pts.filter((p) => num(p.lat) && Math.abs(p.lat) <= 90 && num(p.lon) && Math.abs(p.lon) <= 180 && num(p.t) && num(p.d) && level(p.best));
  if (pts.length < 2 || pts.length < points * 0.9) return null; // another app thinned or changed it: treat it as a plain route
  for (const p of pts) {
    if (!num(p.ele)) p.ele = null;
    if (!num(p.c)) delete p.c;
    if (!dist(p.dist)) delete p.dist;
    for (const k of ['risk', 'ground', 'rough']) if (p[k] !== null && !num(p[k])) delete p[k];
    for (const k of ['where', 'name', 'kind']) if (p[k] != null) p[k] = text(p[k]);
    for (const k of ['pre', 'plan']) { p[k] = said(p[k]); if (!p[k]) delete p[k]; }
  }
  const asks = (Array.isArray(t.check?.asks) ? t.check.asks : [])
    .filter((a) => [a?.d0, a?.d1, a?.lat, a?.lon, a?.t].every(num) && (a.answer === null || a.answer === 'unsure' || level(a.answer)))
    .map((a) => ({ ...a, name: text(a.name), pre: said(a.pre) ?? null, plan: said(a.plan) ?? null }));
  const marks = (Array.isArray(t.marks) ? t.marks : [])
    .filter((m) => [m?.d, m?.lat, m?.lon, m?.t].every(num) && (m.level === null || m.level === 'icy' || level(m.level)))
    .map((m) => ({ ...m, name: text(m.name), text: typeof m.text === 'string' ? m.text.slice(0, 1000) : null, pre: said(m.pre) ?? null, plan: said(m.plan) ?? null }));
  const { temp, code, cloud, rain24, rain72, snow } = t.day ?? {};
  const day = [temp, code, cloud, rain24, rain72, snow].every(num) ? { temp, code, cloud, rain24, rain72, snow, frozen: !!t.day.frozen } : null;
  return { ...t, name: text(t.name), text: typeof t.text === 'string' ? t.text.slice(0, 4000) : null, day, marks, seen: num(t.seen) ? t.seen : t.t1, away: num(t.away) ? t.away : 0, gapDist: num(t.gapDist) ? t.gapDist : 0, ice: num(t.ice) ? t.ice : 0,
    pts, check: { asks, done: true, ...(t.check?.seen === true && { seen: true }) } }; // questions are only for the day of the ride
}
