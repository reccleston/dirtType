// Looking back over a ride you just recorded, before saving or discarding it: the recorded points turned into
// what the Trail ahead strip and the map draw. It shows what was judged while riding; nothing is predicted again.

import { haversine } from './geo.js';
import { ALL } from './model.js';

const STRETCH = 25; // meters: recorded steps (~5 m) of the same ground are joined up to this length for the strip
export const JUMP = 300; // a longer step between two points is a gap in the recording, not ground you covered

/** The ground recorded at a point, in the same shape the model's summaries have. Older or bare points still work. */
export function summaryAt(p) {
  const dist = p.dist || ALL.map((_, i) => (i === p.best ? 1 : 0));
  return {
    best: p.best, level: ALL[p.best], dist, confidence: p.c ?? dist[p.best],
    hazard: { risk: p.risk ?? (p.ice ? 0.5 : 0), kind: p.kind ?? 'reported', why: [] },
  };
}

/**
 * Recorded points → { points, cum, length, chunks, history, runs, gaps }.
 *   cum:     meters along at each point; a gap adds nothing, so the length matches the distance recorded
 *   chunks:  stretches for the strip (ground, confidence, ice, elevation)
 *   history: the same points as the strip's "behind you" part
 *   runs:    lines for the map, one per change of ground and none across a gap
 *   gaps:    [before, after] pairs of points with nothing recorded in between
 */
export function reviewTrack(points) {
  const cum = [0], gaps = [true];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], straight = haversine(a, b);
    gaps[i] = !!b.gap || straight >= JUMP;
    cum[i] = cum[i - 1] + (gaps[i] ? 0 : Math.max(0, a.d != null && b.d != null ? b.d - a.d : straight));
  }
  // The map's ground height, as in the other strips; the GPS's own only when the ride had none at all
  const mapped = points.some((p) => p.ground != null);
  const eleOf = (p) => (mapped ? p.ground : p.ele) ?? null;
  const mean = (a, b) => (a != null && b != null ? (a + b) / 2 : a ?? b);

  const chunks = [], runs = [];
  let from = 0; // the point the current stretch starts at
  for (let i = 1; i < points.length; i++) {
    if (gaps[i]) { from = i; continue; }
    const p = points[i], next = points[i + 1];
    const same = next && !gaps[i + 1] && next.best === p.best && !!next.ice === !!p.ice;
    if (!same || cum[i] - cum[from] >= STRETCH) {
      if (cum[i] > cum[from]) {
        chunks.push({ d0: cum[from], d1: cum[i], ele: mean(eleOf(points[from]), eleOf(p)), summary: summaryAt(p), surface: { roughness: p.rough ?? 0.4 } });
      }
      from = i;
    }
    const run = runs[runs.length - 1];
    if (run && !gaps[i - 1] && run.best === p.best && run.ice === !!p.ice) run.points.push(p);
    else runs.push({ best: p.best, ice: !!p.ice, points: [points[i - 1], p] });
  }
  const history = points.map((p, i) => {
    const s = summaryAt(p);
    return { traveled: cum[i], color: s.level.color, confidence: s.confidence, hazard: s.hazard.risk };
  });
  return { points, cum, length: cum[cum.length - 1], chunks, history, runs, gaps: points.flatMap((p, i) => (i && gaps[i] ? [[points[i - 1], p]] : [])) };
}

/** Index of the recorded point whose ground covers distance d (each step takes the ground of the point it ends at) */
export function indexAt(cum, d) {
  let lo = 0, hi = cum.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] >= d) hi = m; else lo = m + 1; }
  return lo;
}
