// Runs the model over stretches of trail: the path ahead, a tapped point, a route, or every trail in view.

import { graph, surfaceInfo, surfaceInContext, unknownLabel, wayPoints, mapLoadingAt, blendOffWay } from './osm.js';
import { getSoil } from './soil.js';
import { getWeather } from './weather.js';
import { getElevations } from './elevation.js';
import { canopyWithin } from './canopy.js';
import { bestWayFor, onAnyWay, nearestWay } from './lookahead.js';
import { pointAt, haversine, bearing } from './geo.js';
import { prior, priorDist, fuse, summarize, fuseHazard } from './model.js';
import { reportEvidence, trailOffset } from './reports.js';

export const CHUNK = 50; // meters

/**
 * Assess a single point.
 * ctx: { elevation, shade, bridge }. If elevation is missing it's looked up.
 */
const within = (promise, ms, fallback) =>
  ms === Infinity ? promise : Promise.race([promise, new Promise((r) => setTimeout(() => r(fallback), ms))]);

/**
 * soilWait: how long (ms) to wait for the soil survey before going on without it.
 * The USDA service sometimes takes 10 s+; the estimate is still useful without soil and is refreshed when it arrives.
 */
/** Ground rising to the south faces north and gets little winter sun: elevation 60 m north (eN) and south (eS). */
function northShade(eN, eS) {
  return eN != null && eS != null ? Math.max(0, Math.min(0.8, ((eS - eN) / 120) * 3)) : 0;
}

/** The map's surface for a way: an untagged one is read from the ways around it (osm.surfaceInContext). */
function mapSurface(tags, wayId) {
  const way = wayId != null ? graph.ways.get(wayId) : null;
  return way && way.tags.highway === tags.highway && way.tags.surface === tags.surface ? surfaceInContext(way) : surfaceInfo(tags);
}

/** Under trees, an untagged trail is more likely dirt (paved paths run through parks and towns, not woods). */
function canopyHint(surface, canopy) {
  if (surface.known || surface.kind == null || !/^(Trail|Footpath|Bike path|Track|Bridleway)$/.test(surface.kind)) return surface;
  if (canopy == null || canopy < 0.5 || !(surface.pavedProb > 0.03 && surface.pavedProb < 0.9)) return surface;
  const pavedProb = surface.pavedProb * 0.7;
  return { ...surface, pavedProb, paved: pavedProb >= 0.5, label: unknownLabel(surface.kind, pavedProb), canopyWhy: 'Untagged and under trees, so more likely dirt' };
}

export async function assessPoint(p, { tags, slopePct = null, time, asOf, evidence = [], ctx = null, soilWait = 1500, onWay = null, wayDist = 0, nearTags = null, wayId = null }) {
  let surface = mapSurface(tags, wayId);
  const needShade = ctx?.shade === undefined; // a single spot: work out which way the ground faces here
  const dLat = 60 / 111000;
  const [soil, wxSeries, elev, canopy, ns] = await Promise.all([
    within(getSoil(p), soilWait, null),
    getWeather(p, asOf).catch(() => null),
    ctx?.elevation !== undefined ? Promise.resolve([ctx.elevation]) : getElevations([p]),
    ctx?.canopy !== undefined ? Promise.resolve(ctx.canopy) : canopyWithin(p, soilWait > 5000 ? 10000 : 2500),
    needShade ? getElevations([{ lat: p.lat + dLat, lon: p.lon }, { lat: p.lat - dLat, lon: p.lon }]).catch(() => [null, null]) : null,
  ]);
  const c = { ...(ctx || {}), elevation: elev[0], canopy };
  surface = blendOffWay(canopyHint(surface, canopy), onWay, wayDist, nearTags);
  if (needShade) c.shade = northShade(ns[0], ns[1]);
  const a = { p, surface, soil, wxSeries, slopePct, ctx: c, evidence, wayId };
  return Object.assign(a, evaluate(a, time));
}

/** Run the model for an assessed spot at time t (cheap: no network). */
export function evaluate(a, time) {
  const tw = trailWay(a);
  const trail = tw ? trailOffset(tw.id, tw.tags?.name, a.p, time) : null;
  const pr = prior({ surface: a.surface, soil: a.soil, wxSeries: a.wxSeries, time, slopePct: a.slopePct, ctx: a.ctx, trail });
  const reports = reportEvidence(a.p, time, {
    wetness: pr.factors.wetness ?? 0.3,
    rainSince: (t0) => a.wxSeries?.rainBetween(t0, time) ?? 0,
  });
  const pd = priorDist(pr);
  const summary = summarize(fuse(pd, [...reports, ...(a.evidence || [])]));
  summary.hazard = fuseHazard(pr.hazard, reports);
  const priorSummary = summarize(pd);
  priorSummary.hazard = pr.hazard;
  return { prior: pr, reports, summary, priorSummary, time };
}

/** The mapped trail an assessed spot is on (for per-trail corrections): the way it was assessed on, else the nearest. */
export function trailWay(a) {
  if (a.trailWay === undefined) {
    a.trailWay = (a.wayId != null && graph.ways.get(a.wayId)) || nearestWay(a.p, 20)?.way || null;
  }
  return a.trailWay;
}

/** Hour-by-hour predictions for an assessed spot */
export function timeline(a, t0, hours = 24) {
  const start = Math.floor(t0 / 3600e3) * 3600e3;
  return Array.from({ length: hours }, (_, h) => {
    const t = start + h * 3600e3;
    const e = evaluate(a, t);
    const night = a.wxSeries ? a.wxSeries.hour(a.wxSeries.index(t)).sw < 20 : false;
    return { t, summary: e.summary, ice: e.prior.ice, hazard: e.summary.hazard, night };
  });
}

/**
 * Split a path into chunks and assess each.
 * path: { points, wayIds|null, cum }
 * opts: { time, asOf, speed (m/s), chunk (m), tagsAt(d)→tags, etaAt(d)→seconds, aspect (bool), hours, onProgress }
 */
export async function assessPath(path, opts) {
  const { time, asOf, speed = 0, aspect = true } = opts;
  const total = path.cum[path.cum.length - 1];
  const size = opts.chunk ?? CHUNK;
  const n = Math.max(1, Math.ceil(total / size));
  const bounds = Array.from({ length: n + 1 }, (_, i) => Math.min(total, i * size));
  const bPts = bounds.map((d) => pointAt(path.points, path.cum, d));
  const mids = Array.from({ length: n }, (_, i) => pointAt(path.points, path.cum, (bounds[i] + bounds[i + 1]) / 2));

  // Elevation at chunk edges (slope). Routes from BRouter already carry elevation, so use that.
  const hasEle = path.points.every((p) => p.ele != null);
  const elev = hasEle ? bounds.map((d) => eleAt(path, d)) : await getElevations(bPts);
  // Which way the ground faces: elevation 60 m north and south, sampled at up to ~60 places (API limits).
  const dLat = 60 / 111000;
  const every = Math.max(1, Math.ceil(n / 60));
  const sampleIdx = aspect ? Array.from({ length: Math.ceil(n / every) }, (_, k) => Math.min(n - 1, k * every + (every >> 1))) : [];
  const nsElev = sampleIdx.length
    ? await getElevations(sampleIdx.flatMap((i) => [{ lat: mids[i].lat + dLat, lon: mids[i].lon }, { lat: mids[i].lat - dLat, lon: mids[i].lon }]))
    : [];
  opts.onProgress?.('Checking soil and weather…');

  let done = 0;
  const chunks = await Promise.all(
    Array.from({ length: n }, async (_, i) => {
      const d0 = bounds[i], d1 = bounds[i + 1], dm = (d0 + d1) / 2;
      const mid = mids[i];
      let tags = opts.tagsAt?.(dm), wayId = null;
      if (tags && !tags.surface && graph.ways.size) {
        // A routed stretch says what kind of way it is but not which one: find it, so an untagged surface can be read from its neighbours
        const bw = bestWayFor(mid, null, 15, opts.mode);
        if (bw && bw.way.tags.highway === tags.highway && !bw.way.tags.surface) wayId = bw.way.id;
      }
      if (!tags && path.wayIds) {
        const seg = Math.max(0, path.cum.findIndex((c) => c >= dm) - 1);
        wayId = path.wayIds[Math.min(seg, path.wayIds.length - 1)];
        tags = graph.ways.get(wayId)?.tags;
      }
      let onWay = null, wayDist = 0, nearTags = null;
      if (!tags) {
        // A drawn route (GPX, straight line) can leave the mapped ways, e.g. across a dirt lot: if the nearest way
        // is well beyond its own width, blend toward open ground instead of taking that way's surface.
        const pa = pointAt(path.points, path.cum, Math.max(0, dm - 20)), pb = pointAt(path.points, path.cum, Math.min(total, dm + 20));
        const bw = bestWayFor(mid, haversine(pa, pb) > 5 ? bearing(pa, pb) : null, 40, opts.mode);
        if (bw) {
          tags = bw.way.tags; wayId = bw.way.id;
          // Drawn routes have a point every ~30 m and cut corners, so allow ~10 m of slack.
          const any = onAnyWay(mid, 10);
          onWay = any ? any.p : 0; wayDist = any ? any.dist : bw.dist; nearTags = any?.tags ?? null;
        }
      }
      const mapLoading = !tags && mapLoadingAt(mid); // no trail found *yet*: the map tile is still downloading
      tags = tags ?? { highway: 'path' };
      const len = d1 - d0;
      const slopePct = elev[i] != null && elev[i + 1] != null && len > 10 ? ((elev[i + 1] - elev[i]) / len) * 100 : null;
      let shade = 0;
      if (sampleIdx.length) {
        const k = Math.min(sampleIdx.length - 1, Math.floor(i / every));
        const eN = nsElev[2 * k], eS = nsElev[2 * k + 1];
        // Ground rising to the south faces north and gets little winter sun.
        shade = northShade(eN, eS);
      }
      const etaS = opts.etaAt ? opts.etaAt(dm) : speed > 0.5 ? d0 / speed : 0;
      const eleMid = elev[i] != null && elev[i + 1] != null ? (elev[i] + elev[i + 1]) / 2 : elev[i];
      const a = await assessPoint(mid, { tags, slopePct, time: time + etaS * 1000, asOf, ctx: { elevation: eleMid, shade }, soilWait: opts.soilWait, onWay, wayDist, nearTags, wayId });
      if (opts.hours) a.timeline = timeline(a, opts.timelineStart ?? time, opts.hours);
      if (++done % 20 === 0) opts.onProgress?.(`Checking soil and weather… ${Math.round((done / n) * 100)}%`);
      return Object.assign(a, { d0, d1, ele: eleMid, eta: etaS, tags, mapLoading, points: sliceBetween(path, d0, d1) });
    }),
  );
  return chunks;
}

function eleAt(path, d) {
  const i = Math.max(1, path.cum.findIndex((c) => c >= d));
  const a = path.points[i - 1], b = path.points[Math.min(i, path.points.length - 1)];
  const seg = path.cum[i] - path.cum[i - 1] || 1;
  const t = Math.max(0, Math.min(1, (d - path.cum[i - 1]) / seg));
  return a.ele + t * (b.ele - a.ele);
}

function sliceBetween(path, d0, d1) {
  const out = [pointAt(path.points, path.cum, d0)];
  for (let i = 0; i < path.points.length; i++) if (path.cum[i] > d0 && path.cum[i] < d1) out.push(path.points[i]);
  out.push(pointAt(path.points, path.cum, d1));
  return out;
}

/** Assess every trail way inside bounds (for the "paint trails" overview). */
export async function assessWaysInView(bounds, { time, asOf, limit = 600 }) {
  const ways = [];
  for (const way of graph.ways.values()) {
    if (!/^(path|track|footway|bridleway|cycleway)$/.test(way.tags.highway)) continue;
    const pts = wayPoints(way);
    if (pts.some((p) => bounds.contains([p.lat, p.lon]))) ways.push({ way, pts });
    if (ways.length >= limit) break;
  }
  const mids = ways.map(({ pts }) => pts[Math.floor(pts.length / 2)]);
  const elev = await getElevations(mids);
  return Promise.all(ways.map(async ({ way, pts }, i) => {
    const a = await assessPoint(mids[i], { tags: way.tags, time, asOf, ctx: { elevation: elev[i] }, wayId: way.id });
    return Object.assign(a, { way, pts, tags: way.tags });
  }));
}
