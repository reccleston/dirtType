// Checking the app's own predictions against the rider. While riding, each recorded point keeps what the app expected
// there: from the plan (made before the ride) and from the map and weather alone (before Vibe or a report changed it).
// Neither is worked out again afterwards. When the ride ends, the rider is asked about two or three stretches BEFORE
// seeing either, so the answers are evidence the app didn't produce. Anything else the rider reports or notes, on the way or looking
// back, is kept with the ride too, marked as said after seeing the prediction. Every answer and report also joins the
// reports (js/reports.js), which correct later predictions nearby and, over several days, on that trail.
//
// On a point:  pre:  { d, ice }            map and weather only, as you got there
//              plan: { d, ice, at, rep? }  the route's analysis, made at `at`; rep: your reports nearby were already in it
//              vibe: { rms, v, llr?, r?, off? }  the raw feel (m/s² at v m/s) and what it said; off: it changed the answer
//              f:    the conditions behind the prediction (every ~25 m), to learn from later by kind of ground
//   d is the chance of each type (firm … sloppy, road).
// On a trip:   check: { asks: [...], done }   what the app asked, answered without seeing the prediction
//              marks: [{ d, lat, lon, t, level, text, conf?, after?, … }]   what you reported, confirmed or noted yourself

import { ROAD_INDEX, priorDist, summarize, hasHazard } from './model.js';
import { haversine } from './geo.js';
import { RouteFollower } from './lookahead.js';
import { evaluate } from './assess.js';

const round = (v, n = 2) => (v == null || !isFinite(v) ? null : +v.toFixed(n));
const dist2 = (d) => d.map((v) => round(v));

// ---------- Locking the prediction ----------
const OFF_PLAN = 40; // meters: further than this from the planned route, the plan says nothing about where you are

/** The analyzed route's predictions, fixed now, each for when you'd get there. planned: routeUI.planned() */
export class LockedPlan {
  constructor(planned, fix = null, t = Date.now()) {
    this.source = planned.chunks;
    this.at = planned.at;
    this.follower = new RouteFollower(planned.points);
    const along = (fix && this.follower.locate(fix)?.along) || 0; // loaded partway through a ride: timed from here
    const eta = (d) => planned.etaAt?.(d) ?? 0;
    this.chunks = planned.chunks.map((c) => {
      if (!c.wxSeries || c.mapLoading) return { d0: c.d0, d1: c.d1, plan: null }; // no real prediction to check
      const e = evaluate(c, t + Math.max(0, eta((c.d0 + c.d1) / 2) - eta(along)) * 1000);
      return { d0: c.d0, d1: c.d1, plan: {
        d: dist2(e.summary.dist), ice: hasHazard(e.summary.hazard), at: planned.at, ...(e.reports.length && { rep: true }),
      } };
    });
  }
  /** What the plan said about where you are, or null */
  under(fix) {
    const m = this.follower.locate(fix);
    if (!m || m.dist > OFF_PLAN) return null;
    return this.chunks.find((c) => c.d1 >= m.along)?.plan ?? null;
  }
}

/** The map and weather's own prediction for the spot you're on, or null when it had nothing to go on */
export function mapPrediction(base) {
  if (base.mapLoading || !base.wxSeries) return null;
  return { d: dist2(priorDist(base.prior)), ice: hasHazard(base.prior.hazard) };
}

/** What the prediction rested on */
export function conditionsOf(base) {
  const { prior: pr, soil, ctx = {}, surface } = base, { factors: f } = pr;
  return {
    mean: round(pr.mean), raw: round(pr.rawMean), sigma: round(pr.sigma), road: round(pr.roadProb),
    surface: surface.label, known: !!surface.known, dirt: surface.susceptibility >= 0.55, susc: round(f.susceptibility), way: base.wayId ?? null,
    wet: round(f.wetness), soilRange: round(f.soilRange), rain24: round(f.wx?.rain24, 1), rain72: round(f.wx?.rain72, 1), frozen: !!f.wx?.frozen,
    clay: soil?.clay ?? null, drains: soil?.hydgrp ?? null, slope: round(base.slopePct, 1), canopy: round(ctx.canopy), shade: round(ctx.shade),
    ...(f.trail && { trail: round(f.trail) }),
  };
}

/** The prediction to check at a recorded point: the plan's if there was one, else the map and weather's */
export function lockedAt(p) {
  const from = p.plan ? 'plan' : p.pre ? 'map' : null;
  return from && { from, ...(p.plan || p.pre), summary: summarize((p.plan || p.pre).d) };
}

// ---------- What to ask about ----------
const MIN = 60, MAX = 300;     // meters: long enough to remember, short enough to be one kind of ground
const APART = 150;             // meters between two stretches asked about
const PER_ASK = 500;           // one more question for each this many meters that could be asked about
const NEAR_REPORT = 60;        // meters: you already said what the ground is like there
const SURE_ROAD = 0.9;         // mapped pavement tells us nothing, unless Vibe disagreed

/** Stretches of the ride that could be asked about: one predicted ground, one name, no gap, 60 to 300 m */
export function stretches(track, reports = []) {
  const { points: pts, cum } = track, out = [];
  const breaks = new Set(track.gaps.map(([, b]) => b));
  const key = (p) => { const l = lockedAt(p); return l && `${l.from}|${l.summary.best}|${p.name || ''}`; };
  const add = (i0, i1) => {
    const len = cum[i1] - cum[i0];
    if (len < MIN) return;
    const n = Math.ceil(len / MAX);
    for (let k = 0, a = i0; k < n; k++) {
      let b = a;
      while (b < i1 && cum[b] < cum[i0] + (len * (k + 1)) / n) b++;
      if (cum[b] - cum[a] >= MIN) one(a, b);
      a = b;
    }
  };
  const one = (a, b) => {
    const inside = pts.slice(a, b + 1), mid = a + ((b - a) >> 1), p = pts[mid];
    if (reports.some((r) => r.t >= pts[0].t - 60e3 && inside.some((q) => haversine(q, r) < NEAR_REPORT))) return;
    const felt = inside.filter((q) => q.vibe), off = felt.length ? felt.filter((q) => q.vibe.off).length / inside.length : 0;
    const locked = lockedAt(p);
    if (locked.d[ROAD_INDEX] >= SURE_ROAD && off < 0.5) return;
    out.push({ i0: a, i1: b, mid, len: cum[b] - cum[a], off, unsure: 1 - locked.summary.confidence });
  };
  for (let i = 1, from = 0; i <= pts.length; i++) {
    // Each point's ground covers the step that ends there, so a stretch runs from the point before its first
    if (i < pts.length && !breaks.has(pts[i]) && key(pts[i]) === key(pts[from + 1] ?? pts[i])) continue;
    if (from + 1 < pts.length && key(pts[from + 1]) && i - 1 > from) add(from, i - 1);
    from = i < pts.length && breaks.has(pts[i]) ? i : i - 1;
  }
  return out;
}

/**
 * Two or three stretches to ask about, in the order they were ridden: one at random (so the score can't only come from
 * weak spots), one where Vibe disagreed with the prediction, and the rest where the prediction was least sure.
 */
export function pickAsks(track, { reports = [], max = 3, rand = Math.random } = {}) {
  const all = stretches(track, reports), { points: pts, cum } = track, chosen = [];
  const total = all.reduce((s, x) => s + x.len, 0);
  const n = Math.min(max, 1 + Math.floor(total / PER_ASK));
  const free = () => all.filter((x) => chosen.every((c) => cum[x.i0] - cum[c.i1] >= APART || cum[c.i0] - cum[x.i1] >= APART));
  const take = (x, why) => { if (x && chosen.length < n) chosen.push({ ...x, why }); };
  if (all.length) {
    let r = rand() * total; // every meter has the same chance
    take(all.find((x) => (r -= x.len) < 0) ?? all.at(-1), 'random');
    take(free().filter((x) => x.off >= 0.5).sort((a, b) => b.off * b.len - a.off * a.len)[0], 'vibe');
    while (chosen.length < n) {
      const x = free().sort((a, b) => b.unsure - a.unsure || b.len - a.len)[0];
      if (!x) break;
      take(x, 'unsure');
    }
  }
  return chosen.sort((a, b) => a.i0 - b.i0).map((x) => {
    const p = pts[x.mid], inside = pts.slice(x.i0, x.i1 + 1), felt = inside.filter((q) => q.vibe?.rms != null);
    const f = conditionsAt(pts, x.mid);
    return {
      d0: round(cum[x.i0], 1), d1: round(cum[x.i1], 1), lat: p.lat, lon: p.lon, t: p.t, name: p.name || null, why: x.why,
      pre: p.pre ?? null, plan: p.plan ?? null, live: p.best, // live: what the screen said, Vibe and reports included
      vibe: felt.length ? { rms: median(felt.map((q) => q.vibe.rms)), v: median(felt.map((q) => q.vibe.v)), off: round(x.off) } : null,
      f, answer: null, icy: null, answered: null, // answer: 0…5, or 'unsure'
    };
  });
}
const median = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];

// ---------- What the rider said ----------
/** The model's mean to hold a report against for the trail's correction, or null where that means nothing (road, frozen, no weather) */
export const learnable = (f) => (f && f.wet != null && f.road < 0.5 && f.dirt && !f.frozen ? f.raw : null);

/** The conditions recorded at or just before point i */
export const conditionsAt = (pts, i) => { for (; i >= 0; i--) if (pts[i].f) return pts[i].f; return null; };

/** Everything said on a ride, in ride order: { of (the ask or mark itself), d0, d1, name, level, icy, text, blind } */
export function saidOn(trip) {
  const asks = (trip.check?.asks ?? []).filter((a) => typeof a.answer === 'number')
    .map((a) => ({ of: a, d0: a.d0, d1: a.d1, name: a.name, level: a.answer, icy: !!a.icy, text: null, blind: true }));
  const marks = (trip.marks ?? []).map((m) => ({ of: m, d0: m.d, d1: m.d, name: m.name, level: m.level === 'icy' ? null : m.level, icy: m.level === 'icy', text: m.text, blind: false }));
  return [...asks, ...marks].sort((a, b) => a.d0 - b.d0);
}
/** What was said about the spot at d: your own marks within 25 m first, then an answer about that stretch */
export function saidAt(trip, d) {
  const all = saidOn(trip).filter((s) => d >= s.d0 - (s.blind ? 0 : 25) && d <= s.d1 + (s.blind ? 0 : 25));
  return all.sort((a, b) => a.blind - b.blind || Math.abs(a.d0 - d) - Math.abs(b.d0 - d))[0] ?? null;
}
