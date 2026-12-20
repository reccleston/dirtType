// Explore off an uploaded route: tap a mapped trail near it, and get the smallest loop that rides that trail
// and comes back to the route. Everything here runs on the trail map already loaded (js/osm.js graph):
// no router request, so it works offline wherever the map is saved.

import { haversine, projectOnSegment, cumulative, slice } from './geo.js';

const CELL = 0.001; // route index cells, ~100 m
const SPUR_OK = 2.5; // out-and-back instead of a loop only when the loop is this many times longer

/** A grid of the route's segments, so "how far is this node from the route" is quick. */
export function routeIndex(points) {
  const cells = new Map();
  const add = (k, i) => { let a = cells.get(k); if (!a) cells.set(k, (a = [])); if (a[a.length - 1] !== i) a.push(i); };
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1];
    const y0 = Math.floor(Math.min(a.lat, b.lat) / CELL), y1 = Math.floor(Math.max(a.lat, b.lat) / CELL);
    const x0 = Math.floor(Math.min(a.lon, b.lon) / CELL), x1 = Math.floor(Math.max(a.lon, b.lon) / CELL);
    if ((y1 - y0 + 1) * (x1 - x0 + 1) > 400) continue; // a long jump with no points between (bad GPX): skip it
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) add(`${y}:${x}`, i);
  }
  return cells;
}

/** Nearest spot on the route to p (within ~100 m), as { dist, along, point }, or null. */
export function nearRoute(idx, points, cum, p) {
  const cy = Math.floor(p.lat / CELL), cx = Math.floor(p.lon / CELL);
  let best = null;
  const seen = new Set();
  for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 1; x <= cx + 1; x++) {
    for (const i of idx.get(`${y}:${x}`) || []) {
      if (seen.has(i)) continue;
      seen.add(i);
      const r = projectOnSegment(p, points[i], points[i + 1]);
      if (!best || r.dist < best.dist) {
        const segLen = cum[i + 1] - cum[i];
        best = { dist: r.dist, along: cum[i] + r.t * segLen, point: r.point };
      }
    }
  }
  return best;
}

const BUSY = /^(primary|secondary|trunk)(_link)?$/;
/** Cost per meter: plain distance, but keep off busy roads when a trail or quiet street does the same job. */
function costFactor(tags = {}) {
  if (BUSY.test(tags.highway || '')) return 1.6;
  if (tags.highway === 'tertiary') return 1.2;
  return 1;
}

class Heap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(x) {
    const a = this.a; a.push(x);
    let i = a.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (a[p].c <= a[i].c) break; [a[p], a[i]] = [a[i], a[p]]; i = p; }
  }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < a.length && a[l].c < a[m].c) m = l;
        if (r < a.length && a[r].c < a[m].c) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]]; i = m;
      }
    }
    return top;
  }
}

const edgeKey = (u, v) => (u < v ? `${u}|${v}` : `${v}|${u}`);

/**
 * One leg: from the tapped spot through one end of its stretch of trail, out along mapped ways until it meets the route.
 * Returns the places it can meet the route: [{ node, cost, len, at: {dist, along, point}, path: [nodeIds from start] }].
 */
function leg(graph, start, startCost, startLen, banned, hitRoute, maxLen) {
  const best = new Map([[start, startCost]]);
  const len = new Map([[start, startLen]]);
  const prev = new Map();
  const heap = new Heap();
  heap.push({ c: startCost, n: start });
  const out = [];
  const done = new Set();
  while (heap.size) {
    const { c, n } = heap.pop();
    if (done.has(n) || c > best.get(n)) continue;
    done.add(n);
    const at = hitRoute(graph.nodes.get(n));
    if (at) {
      const path = [n];
      for (let k = n; prev.has(k); ) { k = prev.get(k); path.push(k); }
      out.push({ node: n, cost: c, len: len.get(n), at, path: path.reverse() });
      if (out.length >= 60) break;
      continue; // the leg ends where it meets the route
    }
    const node = graph.nodes.get(n);
    for (const wid of node.ways) {
      const way = graph.ways.get(wid);
      if (!way) continue;
      const f = costFactor(way.tags);
      for (let i = 0; i < way.nodes.length; i++) {
        if (way.nodes[i] !== n) continue;
        for (const j of [i - 1, i + 1]) {
          const m = way.nodes[j];
          if (m == null || m === n || banned.has(edgeKey(n, m))) continue;
          const nb = graph.nodes.get(m);
          if (!nb) continue;
          const d = haversine(node, nb);
          const l = len.get(n) + d;
          if (l > maxLen) continue;
          const cc = c + d * f;
          if (cc < (best.get(m) ?? Infinity)) { best.set(m, cc); len.set(m, l); prev.set(m, n); heap.push({ c: cc, n: m }); }
        }
      }
    }
  }
  return out;
}

/**
 * The smallest loop that rides the tapped trail and returns to the route.
 * route: { points, cum, idx? }; tap: {lat, lon}; way: the mapped way under the tap (osm.js graph).
 * The loop leaves the route at `a0` (meters along it), rides the detour and rejoins at `a1` (a0 ≤ a1);
 * the route between a0 and a1 is what the loop skips.
 * Returns { detour: points from the route at a0 to the route at a1, a0, a1, length, skipped, spur, tap, wayIds }
 * or { error: 'onRoute' | 'noWay' | 'noTrail' }.
 */
export function findLoop(graph, route, tap, way, { maxLeg = 5000, join = 15, onRoute = 25 } = {}) {
  const { points, cum } = route;
  const idx = route.idx || routeIndex(points);
  // Where on the tapped way: the nearest stretch between two of its nodes
  let seg = null;
  for (let i = 0; i + 1 < way.nodes.length; i++) {
    const a = graph.nodes.get(way.nodes[i]), b = graph.nodes.get(way.nodes[i + 1]);
    if (!a || !b) continue;
    const r = projectOnSegment(tap, a, b);
    if (!seg || r.dist < seg.dist) seg = { i, dist: r.dist, a, b, p: r.point };
  }
  if (!seg) return { error: 'noTrail' };
  const P = seg.p;
  const here = nearRoute(idx, points, cum, P);
  if (here && here.dist < onRoute) return { error: 'onRoute' };

  const hitRoute = (n) => { const r = nearRoute(idx, points, cum, n); return r && r.dist <= join ? r : null; };
  const banned = new Set([edgeKey(seg.a.id, seg.b.id)]); // each leg leaves the tapped spot its own way
  const dA = haversine(P, seg.a), dB = haversine(P, seg.b);
  const legA = leg(graph, seg.a.id, dA * costFactor(way.tags), dA, banned, hitRoute, maxLeg);
  const legB = leg(graph, seg.b.id, dB * costFactor(way.tags), dB, banned, hitRoute, maxLeg);

  // Smallest loop: out on one leg, back on the other, plus the bit of route between where they meet it
  let pick = null;
  for (const x of legA) for (const y of legB) {
    const loop = x.cost + y.cost + Math.abs(x.at.along - y.at.along);
    if (!pick || loop < pick.loop) pick = { loop, x, y, spur: false };
  }
  // A dead end (or a trail that only joins the route one way): ride out to the tap and back the same way.
  // A real loop is nicer than riding the same trail twice, so it wins unless it's far longer.
  for (const x of [...legA, ...legB]) {
    const loop = 2 * x.cost;
    if (!pick || (pick.spur ? loop < pick.loop : loop * SPUR_OK < pick.loop)) pick = { loop, x, y: x, spur: true };
  }
  if (!pick) return { error: 'noWay' };

  const nodePts = (ids) => ids.map((id) => { const n = graph.nodes.get(id); return { lat: n.lat, lon: n.lon }; });
  const goOut = [pick.x.at.point, ...nodePts([...pick.x.path].reverse()), P]; // route → tapped spot
  const comeBack = [...nodePts(pick.y.path), pick.y.at.point]; // tapped spot → route
  let detour = dedupe([...goOut, ...comeBack]);
  let a0 = pick.x.at.along, a1 = pick.y.at.along;
  if (a1 < a0) { detour.reverse(); [a0, a1] = [a1, a0]; }
  const wayIds = new Set();
  const collect = (ids) => { for (let i = 0; i + 1 < ids.length; i++) for (const w of graph.nodes.get(ids[i]).ways) if (graph.ways.get(w)?.nodes.includes(ids[i + 1])) wayIds.add(w); };
  collect(pick.x.path); collect(pick.y.path); wayIds.add(way.id);
  const c = cumulative(detour);
  return { detour, a0, a1, length: c[c.length - 1], skipped: a1 - a0, spur: pick.spur, tap: P, wayIds };
}

function dedupe(pts) {
  const out = [];
  for (const p of pts) { const q = out[out.length - 1]; if (!q || haversine(p, q) > 0.5) out.push(p); }
  return out;
}

/** The route with the loop put in: start → a0, the detour, a1 → finish. */
export function spliceLoop(points, cum, loop) {
  const total = cum[cum.length - 1];
  const before = loop.a0 > 0.5 ? slice(points, cum, 0, loop.a0) : [];
  const after = loop.a1 < total - 0.5 ? slice(points, cum, loop.a1, total) : [];
  return dedupe([...before, ...loop.detour, ...after]);
}
