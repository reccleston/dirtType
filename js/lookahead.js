// Figure out which trail you're on, and trace where it goes next.

import { graph, onGraphChange, wayPoints, onWayProb, allowed } from './osm.js';
import { projectOnSegment, bearing, angleDiff, haversine, cumulative, pointAt, nearestOnPolyline } from './geo.js';

// ---- Spatial index of way segments (grid of ~100 m cells) ----
const CELL = 0.001;
let index = new Map();
let dirty = true;
onGraphChange(() => { dirty = true; });

function rebuild() {
  index = new Map();
  for (const way of graph.ways.values()) {
    for (let i = 0; i < way.nodes.length - 1; i++) {
      const a = graph.nodes.get(way.nodes[i]), b = graph.nodes.get(way.nodes[i + 1]);
      const y0 = Math.floor(Math.min(a.lat, b.lat) / CELL), y1 = Math.floor(Math.max(a.lat, b.lat) / CELL);
      const x0 = Math.floor(Math.min(a.lon, b.lon) / CELL), x1 = Math.floor(Math.max(a.lon, b.lon) / CELL);
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const k = `${y}:${x}`;
        if (!index.has(k)) index.set(k, []);
        index.get(k).push([way.id, i]);
      }
    }
  }
  dirty = false;
}

function nearbySegments(p, radius) {
  if (dirty) rebuild();
  const r = Math.ceil(radius / 100);
  const cy = Math.floor(p.lat / CELL), cx = Math.floor(p.lon / CELL);
  const out = new Set();
  for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) {
    for (const s of index.get(`${y}:${x}`) || []) out.add(s[0] + ':' + s[1]);
  }
  return [...out].map((s) => s.split(':').map(Number));
}

/** Nearest way to a point, within maxDist meters. Returns {way, dist} or null. */
export function nearestWay(p, maxDist = 30) {
  let best = null;
  for (const [wid, i] of nearbySegments(p, maxDist)) {
    const way = graph.ways.get(wid);
    const r = projectOnSegment(p, graph.nodes.get(way.nodes[i]), graph.nodes.get(way.nodes[i + 1]));
    if (r.dist <= maxDist && (!best || r.dist < best.dist)) best = { way, dist: r.dist };
  }
  return best;
}

const ROADS = /^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|road)(_link)?$/;

/**
 * How much less likely you are to be on this kind of way, in "meters" of extra distance.
 * Streets often have separately mapped sidewalks a few meters away; a rider is on the street.
 */
export function classPenalty(tags, mode = 'bike') {
  const hw = tags.highway || '';
  if (!allowed(tags, mode)) return 10; // you're more likely on the one beside it where you may ride
  if (mode === 'hike') return ROADS.test(hw) ? 3 : 0;
  if (hw === 'footway') return /^(sidewalk|crossing)$/.test(tags.footway || '') || !tags.surface ? 12 : 6;
  if (hw === 'steps') return 25;
  if (hw === 'pedestrian') return 6;
  if (hw === 'path' && !tags.surface) return 4;
  if (hw === 'cycleway' || tags.bicycle === 'designated') return -2;
  return 0;
}

/**
 * Best way for a stretch of route: near, running the same direction, and the kind of way you'd use.
 * brg: direction of travel in degrees (or null). Returns {way, dist, score} or null.
 */
export function bestWayFor(p, brg, maxDist = 25, mode = 'bike') {
  let best = null;
  for (const [wid, i] of nearbySegments(p, maxDist)) {
    const way = graph.ways.get(wid);
    const a = graph.nodes.get(way.nodes[i]), b = graph.nodes.get(way.nodes[i + 1]);
    const r = projectOnSegment(p, a, b);
    if (r.dist > maxDist) continue;
    let score = r.dist + classPenalty(way.tags, mode);
    if (brg != null && haversine(a, b) > 3) {
      const sb = bearing(a, b);
      const off = Math.min(angleDiff(brg, sb), angleDiff(brg, (sb + 180) % 360));
      score += Math.min(off, 60) / 4; // crossing street at 90° ≈ +15 m
    }
    if (!best || score < best.score) best = { way, dist: r.dist, score };
  }
  return best;
}

/**
 * Probability you're on *some* mapped way (any kind), and the distance to the way that best explains it.
 * Taking the best over all nearby ways means a sidewalk, a crossing street or a corner-cutting route
 * still counts as "on the map"; only ground away from every mapped way reads as open ground.
 */
export function onAnyWay(p, accuracy = 6, maxDist = 60) {
  let best = { p: 0, dist: null, tags: null };
  for (const [wid, i] of nearbySegments(p, maxDist)) {
    const way = graph.ways.get(wid);
    const r = projectOnSegment(p, graph.nodes.get(way.nodes[i]), graph.nodes.get(way.nodes[i + 1]));
    if (r.dist > maxDist) continue;
    const pr = onWayProb(r.dist, way.tags, accuracy);
    if (pr > best.p || best.dist == null || (pr === best.p && r.dist < best.dist)) best = { p: pr, dist: r.dist, tags: way.tags };
  }
  return best.dist == null ? null : best;
}

/**
 * Match a GPS fix to a trail segment and direction of travel.
 * heading: degrees or null. prev: last match (for continuity).
 */
export function matchPosition(p, heading, prev, maxDist = 45, mode = 'bike') {
  let best = null;
  for (const [wid, i] of nearbySegments(p, maxDist)) {
    const way = graph.ways.get(wid);
    const a = graph.nodes.get(way.nodes[i]), b = graph.nodes.get(way.nodes[i + 1]);
    const r = projectOnSegment(p, a, b);
    if (r.dist > maxDist) continue;
    const segBrg = bearing(a, b);
    let dir = 1, headingPenalty = 0;
    if (heading != null) {
      const fwd = angleDiff(heading, segBrg), back = angleDiff(heading, (segBrg + 180) % 360);
      dir = fwd <= back ? 1 : -1;
      headingPenalty = Math.min(fwd, back) / 6; // 30° off ≈ 5 m penalty
    } else if (prev && prev.wayId === wid) {
      dir = prev.dir;
    }
    let score = r.dist + headingPenalty + classPenalty(way.tags, mode);
    if (prev && prev.wayId === wid) score -= 6; // stick with the trail you're on
    if (!best || score < best.score) best = { score, wayId: wid, seg: i, t: r.t, dir, dist: r.dist, point: r.point };
  }
  return best;
}

/**
 * Trace the trail ahead from a match for `distance` meters.
 * At the end of a way, continue onto the connecting way with the same name or the straightest line.
 * Returns { points, wayIds (per segment), cum }.
 */
export function traceAhead(match, distance = 2000) {
  const points = [match.point];
  const wayIds = [];
  let total = 0;
  let way = graph.ways.get(match.wayId);
  let dir = match.dir;
  let i = dir > 0 ? match.seg + 1 : match.seg; // next node index along the way
  const visited = new Set([`${way.id}:${dir}`]);

  const push = (node) => {
    const last = points[points.length - 1];
    total += haversine(last, node);
    points.push({ lat: node.lat, lon: node.lon });
    wayIds.push(way.id);
  };

  while (total < distance) {
    if (i >= 0 && i < way.nodes.length) {
      push(graph.nodes.get(way.nodes[i]));
      i += dir;
      continue;
    }
    // End of this way: pick the next one.
    const endId = way.nodes[dir > 0 ? way.nodes.length - 1 : 0];
    const endNode = graph.nodes.get(endId);
    const prevPt = points[points.length - 2] || points[0];
    const inBrg = bearing(prevPt, endNode);
    let best = null;
    for (const wid of endNode.ways) {
      if (wid === way.id) continue;
      const w = graph.ways.get(wid);
      const pos = w.nodes.indexOf(endId);
      for (const d of [1, -1]) {
        const nextIdx = pos + d;
        if (nextIdx < 0 || nextIdx >= w.nodes.length || visited.has(`${wid}:${d}`)) continue;
        const outBrg = bearing(endNode, graph.nodes.get(w.nodes[nextIdx]));
        let score = angleDiff(inBrg, outBrg);
        if (w.tags.name && w.tags.name === way.tags.name) score -= 60;
        if (sameClass(w.tags, way.tags)) score -= 15;
        if (!best || score < best.score) best = { score, w, d, nextIdx };
      }
    }
    if (!best) break; // dead end
    way = best.w; dir = best.d; i = best.nextIdx;
    visited.add(`${way.id}:${dir}`);
  }
  return { points, wayIds, cum: cumulative(points) };
}

const TRAILS = new Set(['path', 'track', 'footway', 'bridleway', 'cycleway']);
const sameClass = (a, b) => TRAILS.has(a.highway) === TRAILS.has(b.highway);

/** For a planned route (GPX): where am I on it, and what's ahead. */
export class RouteFollower {
  /** tagsAt(d): the way at distance d along the route, when the router said which (A→B routes) */
  constructor(points, tagsAt = null) {
    this.points = points;
    this.tagsAt = tagsAt;
    this.cum = cumulative(points);
    this.lastIndex = 0;
  }
  get length() { return this.cum[this.cum.length - 1]; }

  locate(p) {
    // Search near the last position first, then the whole route if we're lost.
    let m = nearestOnPolyline(this.points, this.cum, p, this.lastIndex - 5, this.lastIndex + 200);
    if (!m || m.dist > 60) m = nearestOnPolyline(this.points, this.cum, p);
    if (m) this.lastIndex = m.index;
    return m;
  }

  ahead(along, distance) {
    const end = Math.min(this.length, along + distance);
    const pts = [pointAt(this.points, this.cum, along)];
    for (let i = 0; i < this.points.length; i++) if (this.cum[i] > along && this.cum[i] < end) pts.push(this.points[i]);
    pts.push(pointAt(this.points, this.cum, end));
    const tagsAt = this.tagsAt ? (d) => this.tagsAt(along + d) : null;
    return { points: pts, wayIds: null, cum: cumulative(pts), tagsAt };
  }
}
