// A→B routes. BRouter (brouter.de) gives a real bike, hike or car route, with the OSM tags of
// every segment and timing. "Straight line" crosses whatever is in between.

import { cumulative, haversine, pointAt } from './geo.js';
import { nearestWay } from './lookahead.js';
import { fetchIn } from './net.js';

export const PROFILES = {
  mtb: { label: 'Mountain bike', brouter: 'mtb', speed: 4.5, terrain: true },
  hike: { label: 'Hike', brouter: 'hiking-mountain', speed: 1.3 },
  road: { label: 'Road bike', brouter: 'fastbike', speed: 6.5, terrain: true },
  gravel: { label: 'Gravel / touring', brouter: 'trekking', speed: 5, terrain: true },
  car: { label: 'Car', brouter: 'car-fast', speed: 18 },
  line: { label: 'Straight line', brouter: null, speed: 1.3 },
};
/**
 * Road / Dirt switch (bike modes): which BRouter profile to route with, and settings for it.
 * Dirt is BRouter's own mtb profile pushed harder towards dirt (BRouter takes `profile:<name>=<value>` overrides):
 * path_preference 40 (default 20) makes streets and paved paths cost more against trails, and MTB_factor 1
 * (default 0) adds a bonus for ways the map labels dirt, ground, gravel and the like, and a smaller one for
 * trails with no surface on the map. So the route bends to the nearest mapped dirt instead of the straightest
 * street. Tried on four areas: about 1.5 km more dirt on a 7 km ride where there was dirt to find; the same
 * streets in town where the map has none.
 */
export const TERRAIN_ROUTER = {
  road: { profile: 'fastbike' },
  dirt: { profile: 'mtb', params: { path_preference: 40, MTB_factor: 1 } },
};

/** Returns { points, cum, length, ascent, duration (s), tagsAt(d), etaAt(d), profile } */
/**
 * alt: BRouter's alternative route index (0 = its first choice, 1–3 = other ways round).
 * vias: points the route must pass through, in order (the rider's own changes); BRouter has no alternatives then.
 */
export async function planRoute(a, b, profileKey, signal, alt = 0, vias = [], terrain = null) {
  const prof = PROFILES[profileKey] || PROFILES.mtb;
  if (!prof.brouter) return straightLine(a, b, prof, profileKey);
  // The Road / Dirt switch picks the router's preference; the travel mode still sets the speed
  const tr = (PROFILES[profileKey]?.terrain && TERRAIN_ROUTER[terrain]) || { profile: prof.brouter };
  const extra = Object.entries(tr.params || {}).map(([k, v]) => `&profile:${k}=${v}`).join('');

  const ll = [a, ...vias, b].map((p) => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`).join('|');
  const u = `https://brouter.de/brouter?lonlats=${ll}&profile=${tr.profile}${extra}&alternativeidx=${vias.length ? 0 : alt}&format=geojson`;
  // brouter.de is free and shared: when it's busy it kills requests ("thread-priority-watchdog") or says 503/429.
  // Try again twice, gently (2 s, then 5 s), before giving up.
  let res, text;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetchIn(45000, u, { signal });
      text = await res.text();
    } catch (e) {
      if (signal?.aborted) throw e;
      throw new Error(globalThis.navigator?.onLine === false
        ? 'No signal. Finding a new route needs a connection; a saved route or a .gpx file works without one.'
        : "Couldn't reach the routing service. Check your signal and try again.");
    }
    const busy = res.status === 429 || res.status === 503 || /watchdog|too many|busy|overload/i.test(text.slice(0, 200));
    if (!busy || attempt >= 2) break;
    await new Promise((ok, no) => {
      const t = setTimeout(ok, attempt ? 5000 : 2000);
      signal?.addEventListener('abort', () => { clearTimeout(t); no(new DOMException('Aborted', 'AbortError')); }, { once: true });
    });
  }
  if (!res.ok || text.trim().startsWith('Error') || !text.trim().startsWith('{')) {
    const err = new Error(text.slice(0, 160).replace(/\s+/g, ' ') || `Routing failed (${res.status})`);
    err.busy = res.status === 429 || res.status === 503 || /watchdog|too many|busy|overload/i.test(text.slice(0, 200));
    if (err.busy) err.message = 'The routing service is busy right now. Try again in a minute.';
    throw err;
  }
  const f = JSON.parse(text).features[0];
  const props = f.properties;
  const coords = f.geometry.coordinates;
  const points = coords.map(([lon, lat, ele]) => ({ lat, lon, ele }));
  const cum = cumulative(points);
  const times = (props.times || []).map(Number);

  // Each message row describes the stretch ending at its lon/lat, with that way's tags.
  const [head, ...rows] = props.messages || [];
  const col = (n) => head?.indexOf(n) ?? -1;
  const iLon = col('Longitude'), iLat = col('Latitude'), iTags = col('WayTags');
  const segs = []; // {end (m along route), tags}
  let searchFrom = 0;
  for (const r of rows) {
    const end = { lat: +r[iLat] / 1e6, lon: +r[iLon] / 1e6 };
    // Find this end point on the polyline (moving forward only).
    let best = searchFrom, bestD = Infinity;
    for (let k = searchFrom; k < points.length && k < searchFrom + 400; k++) {
      const d = haversine(points[k], end);
      if (d < bestD) { bestD = d; best = k; }
      if (d < 1) break;
    }
    searchFrom = best;
    segs.push({ end: cum[best], tags: parseTags(r[iTags]) });
  }

  const etaAt = (d) => {
    if (times.length === points.length) {
      let i = cum.findIndex((c) => c >= d);
      if (i <= 0) return times[0] || 0;
      const t = (d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1);
      return times[i - 1] + t * (times[i] - times[i - 1]);
    }
    return d / prof.speed;
  };
  return {
    points, cum,
    length: cum[cum.length - 1],
    ascent: +props['filtered ascend'] || ascentOf(points),
    duration: +props['total-time'] || cum[cum.length - 1] / prof.speed,
    segs, tagsAt: tagsFrom(segs), etaAt, profile: profileKey, profileLabel: prof.label,
    routed: true, // tagsAt is the router's own record of each way it took (a GPX's is only a guess from the map)
  };
}

/** The way's tags at distance d, from the router's list of ways */
const tagsFrom = (segs) => (d) => (segs.find((x) => x.end >= d) || segs[segs.length - 1])?.tags ?? null;
/** A straight line: a mapped way only where the line actually runs along one; otherwise it's open ground. */
const openGround = (points, cum) => (d) => nearestWay(pointAt(points, cum, d), 12)?.way.tags ?? { highway: 'none' };
/** What's known about the ways under a saved A→B route: the router's list, or a straight line. Null for any other route. */
export const knownWays = (points, ways) =>
  ways?.segs?.length ? tagsFrom(ways.segs) : ways?.straight ? openGround(points, cumulative(points)) : null;

/**
 * A route from a GPX file (or a saved one), timed at the chosen travel speed. Surfaces come from the mapped ways it
 * follows, or for a saved A→B route from the ways the router said it takes (ways: { segs, straight }).
 */
export function gpxRoute(name, points, profileKey, ways) {
  const tagsAt = knownWays(points, ways);
  const prof = PROFILES[profileKey] || PROFILES.mtb;
  const speed = profileKey === 'line' ? PROFILES.hike.speed : prof.speed;
  const cum = cumulative(points);
  const total = cum[cum.length - 1];
  let ascent = null;
  if (points.every((p) => p.ele != null)) {
    ascent = 0;
    for (let i = 1; i < points.length; i++) ascent += Math.max(0, points[i].ele - points[i - 1].ele);
  }
  return {
    points, cum, length: total, ascent, duration: total / speed,
    etaAt: (d) => d / speed,
    profile: profileKey, profileLabel: `${name} · ${prof.label}`, gpx: true,
    ...(tagsAt ? { ...ways, tagsAt, routed: true } : {}),
  };
}

function straightLine(a, b, prof, key) {
  const total = haversine(a, b);
  const n = Math.max(2, Math.ceil(total / 25));
  const points = Array.from({ length: n + 1 }, (_, i) => ({
    lat: a.lat + ((b.lat - a.lat) * i) / n,
    lon: a.lon + ((b.lon - a.lon) * i) / n,
  }));
  const cum = cumulative(points);
  return {
    points, cum, length: total, ascent: null, duration: total / prof.speed,
    straight: true, tagsAt: openGround(points, cum),
    etaAt: (d) => d / prof.speed,
    profile: key, profileLabel: prof.label,
  };
}

function parseTags(s) {
  const tags = {};
  for (const kv of (s || '').split(' ')) {
    const i = kv.indexOf('=');
    if (i > 0) tags[kv.slice(0, i)] = kv.slice(i + 1);
  }
  return Object.keys(tags).length ? tags : null;
}

function ascentOf(points) {
  let up = 0;
  for (let i = 1; i < points.length; i++) {
    const d = (points[i].ele ?? 0) - (points[i - 1].ele ?? 0);
    if (d > 0) up += d;
  }
  return Math.round(up);
}
