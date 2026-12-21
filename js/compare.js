// The same route on different days: rides you've saved that went the same way, lined up spot by spot.
// It only reads what each ride recorded; nothing is predicted. The direction ridden and extra laps don't matter.

import { haversine } from './geo.js';
import { reviewTrack, indexAt } from './review.js';
import { ROAD_INDEX } from './model.js';
import { saidOn } from './check.js';

export const STEP = 25; // meters: length of one spot along the ride that's open
const NEAR = 30; // meters: two GPS tracks of one trail stay about this close
const SAME = 0.8, SAME_SAVED = 0.5; // share of each ride along the other; less is enough from the same saved route
const LATEST = 12; // rides shown

/** The recorded ground every `step` meters: [{ d, lat, lon, best, ice, name }]. Gaps in the recording take no distance. */
export function spots(trip, step = STEP) {
  const { points, cum, length } = reviewTrack(trip.pts), out = [];
  for (let d = Math.min(step, length) / 2; d < length; d += step) {
    const i = Math.max(1, indexAt(cum, d)), a = points[i - 1], b = points[i];
    const k = cum[i] > cum[i - 1] ? (d - cum[i - 1]) / (cum[i] - cum[i - 1]) : 1;
    out.push({ d, lat: a.lat + k * (b.lat - a.lat), lon: a.lon + k * (b.lon - a.lon), best: b.best, ice: !!b.ice, name: b.name ?? null });
  }
  return out;
}

/** For each spot of `from`, the nearest spot of `to` within NEAR meters, or null */
export function match(from, to) {
  if (!from.length) return [];
  const kLat = 111195 / NEAR, kLon = kLat * Math.cos((from[0].lat * Math.PI) / 180), cells = new Map();
  const cell = (p) => [Math.floor(p.lat * kLat), Math.floor(p.lon * kLon)];
  for (const p of to) {
    const key = cell(p).join();
    if (cells.has(key)) cells.get(key).push(p); else cells.set(key, [p]);
  }
  return from.map((p) => {
    const [y, x] = cell(p);
    let best = null, dist = NEAR;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      for (const q of cells.get(`${y + dy},${x + dx}`) ?? []) {
        const m = haversine(p, q);
        if (m <= dist) { dist = m; best = q; }
      }
    }
    return best;
  });
}

const share = (found) => found.filter(Boolean).length / (found.length || 1);
const overlap = (a, b) => !a || !b || (a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3]);

/** One ride lined up along `ref` (the open ride's spots): what it recorded at each, and what you said */
function lineUp(trip, ref, found) {
  const said = saidOn(trip).filter((s) => s.level != null || s.icy).flatMap((s) => {
    const at = found.flatMap((q, i) => (q && q.d >= s.d0 - STEP && q.d <= s.d1 + STEP ? [i] : []));
    return at.length ? [{ level: s.level, icy: s.icy, at, mid: at[at.length >> 1] }] : [];
  });
  return { id: trip.t0, t0: trip.t0, day: trip.day ?? null, spots: found, said };
}

/**
 * Saved rides of the same route as `trip`, newest first, with `trip` itself among them.
 *   lines: the rides' lines in Activities; load(id): a whole ride
 * → { ref, length, rides: [{ id, t0, day, spots, said }], more } or null when there's no other. more: older ones left out.
 */
export async function sameRoute(trip, lines, load) {
  const ref = spots(trip), fine = spots(trip, STEP / 2), rides = [lineUp(trip, ref, ref)];
  if (!ref.length) return null;
  const box = trip.pts.reduce((b, p) => [Math.min(b[0], p.lat), Math.min(b[1], p.lon), Math.max(b[2], p.lat), Math.max(b[3], p.lon)], [90, 180, -90, -180]);
  let more = false;
  for (const line of lines) {
    if (line.id === trip.t0 || !overlap(line.box, box)) continue;
    const other = await load(line.id);
    if (!other?.pts?.length) continue;
    const need = trip.savedId != null && other.savedId === trip.savedId ? SAME_SAVED : SAME;
    const theirs = spots(other, STEP / 2), found = match(ref, theirs);
    if (share(found) < need || share(match(theirs, fine)) < need) continue;
    if (rides.length === LATEST) { more = true; break; }
    rides.push(lineUp(other, ref, found));
  }
  return rides.length > 1 ? { ref, length: ref.length * STEP, rides: rides.sort((a, b) => b.t0 - a.t0), more } : null;
}

const most = (list) => {
  const n = new Map();
  for (const v of list) n.set(v, (n.get(v) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
};

/**
 * The stretch whose ground differed most between the rides (the longest, when several did):
 * { i0, i1, name, dry: { t0, best }, wet: { t0, best } }, or null when it was much the same each time. Pavement is left out.
 */
export function changedMost({ ref, rides }) {
  const spread = ref.map((_, i) => {
    const seen = rides.map((r) => r.spots[i]?.best).filter((v) => v != null && v !== ROAD_INDEX);
    return seen.length > 1 ? Math.max(...seen) - Math.min(...seen) : 0;
  });
  for (let need = Math.max(...spread); need >= 1; need--) {
    const runs = [];
    spread.forEach((v, i) => {
      if (v < need) return;
      const run = runs[runs.length - 1];
      if (run?.i1 === i - 1 && ref[i].name === ref[i - 1].name) run.i1 = i; else runs.push({ i0: i, i1: i });
    });
    for (const { i0, i1 } of runs.sort((a, b) => b.i1 - b.i0 - (a.i1 - a.i0))) {
      if (i1 - i0 < 3 && i1 - i0 + 1 < ref.length) break; // under 100 m is more likely noise than a change
      const ground = rides.map((r) => ({ t0: r.t0, best: most(r.spots.slice(i0, i1 + 1).map((q) => q?.best).filter((v) => v != null && v !== ROAD_INDEX)) }))
        .filter((g) => g.best != null).sort((a, b) => a.best - b.best || b.t0 - a.t0);
      const dry = ground[0], wet = ground.filter((g) => g.best === ground[ground.length - 1].best)[0];
      if (wet && wet.best > dry.best) return { i0, i1, name: ref[i0].name, dry, wet };
    }
  }
  return null;
}
