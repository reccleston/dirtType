// Explore off an uploaded route: tap a mapped trail near it, and get the smallest loop that rides that trail
// and comes back to the route. Everything here runs on the trail map already loaded (js/osm.js graph):
// no router request, so it works offline wherever the map is saved.

import { haversine, projectOnSegment, cumulative, slice } from './geo.js';

const CELL = 0.001; // route index cells, ~100 m
const SPUR_OK = 2.5;
// A tapped way that meets the route on both sides becomes part of it, and the stretch of route it bypasses is cut:
// the route goes through what you tapped. So where the two legs meet the route, how far apart along it counts
// only a little (not as riding it), unless that would cut most of the route.
const THROUGH = 0.15;
const MOST = 0.6;
/** What joining the route at x and y "costs": the legs, plus a little for the stretch of route that gets cut */
export function joinCost(x, y, total) {
  const d = Math.abs(x.at.along - y.at.along);
  return x.cost + y.cost + d * THROUGH + Math.max(0, d - MOST * total) * (1 - THROUGH);
}
const JOIN = 25; // a mapped node this close to the route counts as on it (GPX tracks sit a few meters off the map)
const ON_ROUTE = 30; // a tapped spot this close to the route is the route itself
export const MAX_POINTS = 6; // where to leave the route, up to 4 trails, where to rejoin it // out-and-back instead of a loop only when the loop is this many times longer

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
const WALK = 6; // where you may not ride: only a short bit, when there's no other way
function costFactor(tags = {}, can = null) {
  if (can && !can(tags)) return WALK;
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

// Mapped trails often stop a few meters short of the road or trail they meet (and on the simplified map, crossings
// and tile edges don't share a point at all). A trail end this close to another way is treated as joined to it.
export const GAP = 20;
const GAP_COST = 2; // a meter across an unmapped gap counts as two
const GCELL = 0.0003; // ~30 m
const gapCache = new WeakMap(); // graph -> { size, links: Map<nodeId, [{ id, d }]> }

/** Links across short gaps from dead-end trail ends to the nearest ways, both directions. Rebuilt when the map grows. */
export function gapLinks(graph) {
  const c = gapCache.get(graph);
  if (c && c.size === graph.nodes.size && c.ways === graph.ways.size) return c.links;
  const grid = new Map();
  const cell = (lat, lon) => `${Math.floor(lat / GCELL)}:${Math.floor(lon / GCELL)}`;
  for (const w of graph.ways.values()) {
    for (let i = 0; i + 1 < w.nodes.length; i++) {
      const a = graph.nodes.get(w.nodes[i]), b = graph.nodes.get(w.nodes[i + 1]);
      if (!a || !b) continue;
      const y0 = Math.floor(Math.min(a.lat, b.lat) / GCELL), y1 = Math.floor(Math.max(a.lat, b.lat) / GCELL);
      const x0 = Math.floor(Math.min(a.lon, b.lon) / GCELL), x1 = Math.floor(Math.max(a.lon, b.lon) / GCELL);
      if ((y1 - y0 + 1) * (x1 - x0 + 1) > 100) continue;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const k = `${y}:${x}`; let arr = grid.get(k); if (!arr) grid.set(k, (arr = [])); arr.push([w, i]);
      }
    }
  }
  const links = new Map();
  const add = (u, v, d) => {
    if (u === v) return;
    let a = links.get(u); if (!a) links.set(u, (a = []));
    const old = a.find((x) => x.id === v);
    if (!old) a.push({ id: v, d }); else if (d < old.d) old.d = d;
  };
  for (const w of graph.ways.values()) {
    for (const id of [w.nodes[0], w.nodes[w.nodes.length - 1]]) {
      const n = graph.nodes.get(id);
      if (!n || n.ways.size > 1) continue; // joined already
      const [cy, cx] = cell(n.lat, n.lon).split(':').map(Number);
      const best = new Map(); // way id -> nearest segment of that way
      for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 1; x <= cx + 1; x++) {
        for (const [v, i] of grid.get(`${y}:${x}`) || []) {
          if (v.id === w.id) continue;
          const a = graph.nodes.get(v.nodes[i]), b = graph.nodes.get(v.nodes[i + 1]);
          const r = projectOnSegment(n, a, b);
          if (r.dist <= GAP && (!best.has(v.id) || r.dist < best.get(v.id).r.dist)) best.set(v.id, { r, a, b });
        }
      }
      for (const { r, a, b } of best.values()) {
        for (const [m, t] of [[a, r.t], [b, 1 - r.t]]) {
          const d = r.dist * GAP_COST + t * haversine(a, b);
          add(id, m.id, d); add(m.id, id, d);
        }
      }
    }
  }
  gapCache.set(graph, { size: graph.nodes.size, ways: graph.ways.size, links });
  return links;
}

/**
 * One leg: from the tapped spot through one end of its stretch of trail, out along mapped ways until it meets the route.
 * Returns the places it can meet the route: [{ node, cost, len, at: {dist, along, point}, path: [nodeIds from start] }].
 */
function leg(graph, starts, banned, hitRoute, maxLen, { max = 60, used = null, avoid = null, can = null } = {}) {
  const best = new Map(), len = new Map(), prev = new Map();
  const heap = new Heap();
  for (const s of starts) {
    if (s.cost < (best.get(s.id) ?? Infinity)) { best.set(s.id, s.cost); len.set(s.id, s.len); heap.push({ c: s.cost, n: s.id }); }
  }
  const out = [];
  const done = new Set();
  const gaps = gapLinks(graph);
  while (heap.size) {
    const { c, n } = heap.pop();
    if (done.has(n) || c > best.get(n)) continue;
    done.add(n);
    const at = hitRoute(graph.nodes.get(n));
    if (at) {
      const path = [n];
      for (let k = n; prev.has(k); ) { k = prev.get(k); path.push(k); }
      out.push({ node: n, cost: c, len: len.get(n), at, path: path.reverse() });
      if (out.length >= max) break;
      continue; // the leg ends where it meets the route
    }
    const node = graph.nodes.get(n);
    for (const wid of node.ways) {
      const way = graph.ways.get(wid);
      if (!way) continue;
      const f = costFactor(way.tags, can);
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
          const cc = c + d * f * (used?.has(edgeKey(n, m)) ? 5 : 1) * (avoid ? avoid(n, m) : 1); // keep off trail already ridden on this loop, and off the bit being cut
          if (cc < (best.get(m) ?? Infinity)) { best.set(m, cc); len.set(m, l); prev.set(m, n); heap.push({ c: cc, n: m }); }
        }
      }
    }
    for (const { id: m, d } of gaps.get(n) || []) { // across a short unmapped gap
      if (banned.has(edgeKey(n, m)) || !graph.nodes.has(m)) continue;
      const l = len.get(n) + d;
      if (l > maxLen) continue;
      const cc = c + d * (used?.has(edgeKey(n, m)) ? 5 : 1) * (avoid ? avoid(n, m) : 1);
      if (cc < (best.get(m) ?? Infinity)) { best.set(m, cc); len.set(m, l); prev.set(m, n); heap.push({ c: cc, n: m }); }
    }
  }
  return out;
}

/**
 * The route through the tapped way: it leaves the route, rides the way, and rejoins the route, cutting what it bypasses
 * (a small loop for a trail off the route, a shortcut for a road between two parts of it; out and back on a dead end).
 * can(tags): may you ride there? Ways where you may not are only used for a short bit when nothing else joins up.
 * route: { points, cum, idx? }; tap: {lat, lon}; way: the mapped way under the tap (osm.js graph).
 * The loop leaves the route at `a0` (meters along it), rides the detour and rejoins at `a1` (a0 ≤ a1);
 * the route between a0 and a1 is what the loop skips.
 * Returns { detour: points from the route at a0 to the route at a1, a0, a1, length, skipped, spur, tap, wayIds, dirt }
 * or { error: 'onRoute' | 'noWay' | 'noTrail' }.
 */
export function findLoop(graph, route, tap, way, { maxLeg = 5000, join = JOIN, onRoute = ON_ROUTE, isDirt = null, can = null } = {}) {
  const { points, cum } = route;
  const idx = route.idx || routeIndex(points);
  const seg = snapToWay(graph, way, tap);
  if (!seg) return { error: 'noTrail' };
  const P = seg.p;
  const here = nearRoute(idx, points, cum, P);
  if (here && here.dist < onRoute) return { error: 'onRoute' };

  const hitRoute = (n) => { const r = nearRoute(idx, points, cum, n); return r && r.dist <= join ? r : null; };
  const banned = new Set([edgeKey(seg.a.id, seg.b.id)]); // each leg leaves the tapped spot its own way
  const dA = haversine(P, seg.a), dB = haversine(P, seg.b);
  const legA = leg(graph, [{ id: seg.a.id, cost: dA * costFactor(way.tags), len: dA }], banned, hitRoute, maxLeg, { can });
  const legB = leg(graph, [{ id: seg.b.id, cost: dB * costFactor(way.tags), len: dB }], banned, hitRoute, maxLeg, { can });

  // Through: out on one leg, back on the other, cutting the bit of route between where they meet it
  const total = cum[cum.length - 1];
  let pick = null;
  for (const x of legA) for (const y of legB) {
    const loop = joinCost(x, y, total);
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
  // Meters of dirt on the new bit (an out-and-back rides it twice, but it's the same dirt)
  let dirt = 0;
  if (isDirt) {
    const onTap = isDirt(way.tags) ? dA + dB : 0; // roughly the tapped stretch
    dirt = pathDirt(graph, pick.x.path, isDirt) + (pick.spur ? 0 : pathDirt(graph, pick.y.path, isDirt)) + Math.min(onTap, haversine(seg.a, seg.b));
  }
  return { detour, a0, a1, length: c[c.length - 1], skipped: a1 - a0, spur: pick.spur, tap: P, wayIds, dirt };
}

/** Meters along a path of node ids that are on ways isDirt says yes to */
function pathDirt(graph, ids, isDirt) {
  let m = 0;
  for (let i = 0; i + 1 < ids.length; i++) {
    const a = graph.nodes.get(ids[i]), b = graph.nodes.get(ids[i + 1]);
    for (const w of a.ways) {
      const way = graph.ways.get(w);
      if (way && isDirt(way.tags) && way.nodes.includes(b.id)) { m += haversine(a, b); break; }
    }
  }
  return m;
}

/**
 * The best few loops off the route, for more dirt: every dirt trail in the box (within 2 km of the route) gets its
 * smallest loop, and the loops are ranked by new dirt, less a little for each extra meter of riding.
 * Runs in slices so the map stays smooth; stop() returning true abandons it. Resolves to [{ loop, score, newDirt }].
 */
export async function suggestLoops(graph, route, { box, isDirt, isCandidate = isDirt, max = 3, stop = () => false, slice: n = 8, can = () => true } = {}) {
  const { points, cum } = route;
  const idx = route.idx || (route.idx = routeIndex(points));
  // Coarse distance to the route: its points every ~60 m, in ~1 km cells
  const K = 0.01, near = new Map();
  for (let i = 0, last = -Infinity; i < points.length; i++) {
    if (cum[i] - last < 60 && i !== points.length - 1) continue;
    last = cum[i];
    const k = `${Math.floor(points[i].lat / K)}:${Math.floor(points[i].lon / K)}`;
    let a = near.get(k); if (!a) near.set(k, (a = [])); a.push(points[i]);
  }
  const routeDist = (p) => {
    const cy = Math.floor(p.lat / K), cx = Math.floor(p.lon / K);
    let d = Infinity;
    for (let y = cy - 2; y <= cy + 2; y++) for (let x = cx - 2; x <= cx + 2; x++) for (const q of near.get(`${y}:${x}`) || []) d = Math.min(d, haversine(p, q));
    return d;
  };
  const cands = [];
  for (const w of graph.ways.values()) {
    if (!isCandidate(w.tags) || !can(w.tags)) continue;
    const mid = graph.nodes.get(w.nodes[w.nodes.length >> 1]);
    if (!mid || mid.lat < box.s || mid.lat > box.n || mid.lon < box.w || mid.lon > box.e) continue;
    const d = routeDist(mid);
    if (d < 40 || d > 2000) continue;
    cands.push({ w, mid, d });
  }
  cands.sort((a, b) => a.d - b.d);
  const found = [];
  const seenWays = new Set();
  for (let i = 0; i < Math.min(cands.length, 160); i++) {
    if (i % n === 0) { await new Promise((r) => setTimeout(r, 0)); if (stop()) return null; }
    const { w, mid } = cands[i];
    if (seenWays.has(w.id)) continue; // already on a loop found from another trail
    const loop = findLoop(graph, { points, cum, idx }, mid, w, { maxLeg: 3000, isDirt, can });
    if (loop.error || [...loop.wayIds].some((id) => graph.ways.has(id) && !can(graph.ways.get(id).tags))) continue;
    for (const id of loop.wayIds) seenWays.add(id);
    const newDirt = loop.dirt;
    const extra = Math.max(0, loop.length - loop.skipped);
    if (newDirt < 400 || newDirt < 0.4 * loop.length) continue; // mostly road or path: not worth suggesting
    found.push({ loop, newDirt, score: newDirt - 0.35 * extra - (loop.spur ? 0.5 * newDirt : 0) });
  }
  found.sort((a, b) => b.score - a.score);
  // Different loops only: not the same stretch of route left and rejoined with much the same trails
  const out = [];
  for (const f of found) {
    if (out.some((o) => Math.abs(o.loop.a0 - f.loop.a0) < 150 && Math.abs(o.loop.a1 - f.loop.a1) < 150)) continue;
    if (out.some((o) => overlap(o.loop.wayIds, f.loop.wayIds) > 0.5)) continue;
    out.push(f);
    if (out.length >= max) break;
  }
  return out;
}
const overlap = (a, b) => { let k = 0; for (const x of b) if (a.has(x)) k++; return k / Math.max(1, Math.min(a.size, b.size)); };

/** Where on a mapped way a tap lands: the nearest stretch between two of its nodes, as { a, b, p, dist }. */
export function snapToWay(graph, way, tap) {
  let seg = null;
  for (let i = 0; i + 1 < way.nodes.length; i++) {
    const a = graph.nodes.get(way.nodes[i]), b = graph.nodes.get(way.nodes[i + 1]);
    if (!a || !b) continue;
    const r = projectOnSegment(tap, a, b);
    if (!seg || r.dist < seg.dist) seg = { i, dist: r.dist, a, b, p: r.point };
  }
  return seg;
}

/** Is p on the route already (within ~30 m)? */
export function onRoute(route, p) {
  const idx = route.idx || (route.idx = routeIndex(route.points));
  const r = nearRoute(idx, route.points, route.cum, p);
  return !!r && r.dist < ON_ROUTE;
}

/** Every pass of the route within tol of p (a loop or out-and-back passes some places twice): [{ dist, along, point }] */
export function routePasses(route, p, tol = ON_ROUTE) {
  const { points, cum } = route;
  const idx = route.idx || (route.idx = routeIndex(points));
  const cy = Math.floor(p.lat / CELL), cx = Math.floor(p.lon / CELL);
  const hits = [];
  const seen = new Set();
  for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 1; x <= cx + 1; x++) {
    for (const i of idx.get(`${y}:${x}`) || []) {
      if (seen.has(i)) continue;
      seen.add(i);
      const r = projectOnSegment(p, points[i], points[i + 1]);
      if (r.dist <= tol) hits.push({ dist: r.dist, along: cum[i] + r.t * (cum[i + 1] - cum[i]), point: r.point });
    }
  }
  hits.sort((a, b) => a.along - b.along);
  const out = [];
  for (const h of hits) {
    const l = out[out.length - 1];
    if (l && h.along - l.lastAlong < 60) { l.lastAlong = h.along; if (h.dist < l.dist) Object.assign(l, { dist: h.dist, along: h.along, point: h.point }); }
    else out.push({ ...h, lastAlong: h.along });
  }
  return out;
}

/**
 * A new way through several tapped points, in the order tapped, joined along mapped ways.
 * The first and last points can be on the route: that's where the new way leaves it and rejoins it, and the route
 * in between is cut out. A first or last point off the route is joined to it by the smallest loop.
 * stops: [{ p, way }]. A single point off the route is findLoop. Same result shape as findLoop.
 */
export function findLoopVia(graph, route, stops, opts = {}) {
  const { maxLeg = 5000, join = JOIN, can = null } = opts;
  const { points, cum } = route;
  const idx = route.idx || (route.idx = routeIndex(points));
  const segs = stops.map((s) => snapToWay(graph, s.way, s.p));
  if (segs.some((g) => !g)) return { error: 'noTrail' };
  const passes = segs.map((g) => routePasses(route, g.p));
  const n = segs.length;
  const onFirst = passes[0].length > 0, onLast = passes[n - 1].length > 0;
  if (n === 1) return onFirst ? { error: 'onRoute' } : findLoop(graph, route, stops[0].p, stops[0].way, opts);
  const startsOf = (g) => [{ id: g.a.id, cost: haversine(g.p, g.a), len: haversine(g.p, g.a) }, { id: g.b.id, cost: haversine(g.p, g.b), len: haversine(g.p, g.b) }];
  const nodePts = (ids) => ids.map((id) => { const q = graph.nodes.get(id); return { lat: q.lat, lon: q.lon }; });

  // Both ends on the route: the stretch between them is being cut, so the new way keeps off it where it can
  // (a pass of each end that makes the smallest cut; a point tapped twice by the route uses its nearest pass).
  let cut = null;
  if (onFirst && onLast) {
    for (const x of passes[0]) for (const y of passes[n - 1]) {
      const d = Math.abs(y.along - x.along);
      if (d > 30 && (!cut || d < cut.d)) cut = { d, x, y, lo: Math.min(x.along, y.along), hi: Math.max(x.along, y.along) };
    }
    if (!cut) return { error: 'tooClose' };
  }
  const avoid = cut ? (u, v) => {
    const inCut = (id) => {
      const ps = routePasses(route, graph.nodes.get(id), 15);
      return ps.length > 0 && ps.every((q) => q.along > cut.lo + 20 && q.along < cut.hi - 20);
    };
    return inCut(u) && inCut(v) ? 4 : 1;
  } : null;

  // Between points: the shortest way on the map
  const used = new Set();
  const middle = [];
  for (let k = 0; k + 1 < n; k++) {
    const g = segs[k], h = segs[k + 1];
    if (g.a.id === h.a.id && g.b.id === h.b.id) { middle.push([h.p]); continue; } // same stretch of trail
    const ends = new Set([h.a.id, h.b.id]);
    const r = leg(graph, startsOf(g), new Set(), (q) => (ends.has(q.id) ? {} : null), maxLeg * 2, { max: 1, used, avoid, can })[0];
    if (!r) return { error: 'noLink', stop: k + 1 };
    for (let i = 0; i + 1 < r.path.length; i++) used.add(edgeKey(r.path[i], r.path[i + 1]));
    middle.push([...nodePts(r.path), h.p]);
  }
  // The ends: on the route already, or the legs to the route that take it through the new way (see joinCost)
  const hitRoute = (q) => { const r = nearRoute(idx, points, cum, q); return r && r.dist <= join ? r : null; };
  const fixed = (pass) => [{ cost: 0, path: [], at: pass }];
  const first = cut ? fixed(cut.x) : onFirst ? passes[0].map((q) => fixed(q)[0]) : leg(graph, startsOf(segs[0]), new Set(), hitRoute, maxLeg, { used, can });
  const last = cut ? fixed(cut.y) : onLast ? passes[n - 1].map((q) => fixed(q)[0]) : leg(graph, startsOf(segs[n - 1]), new Set(), hitRoute, maxLeg, { used, can });
  let pick = null;
  for (const x of first) for (const y of last) {
    const loop = cut ? 0 : joinCost(x, y, cum[cum.length - 1]);
    if (!pick || loop < pick.loop) pick = { loop, x, y };
  }
  if (!pick) return { error: 'noWay' };
  const detour = dedupe([pick.x.at.point, ...nodePts([...pick.x.path].reverse()), segs[0].p, ...middle.flat(), ...nodePts(pick.y.path), pick.y.at.point]);
  let a0 = pick.x.at.along, a1 = pick.y.at.along;
  if (a1 < a0) { detour.reverse(); [a0, a1] = [a1, a0]; }
  const c = cumulative(detour);
  return { detour, a0, a1, length: c[c.length - 1], skipped: a1 - a0, spur: false, tap: segs[0].p, taps: segs.map((g) => g.p),
    leaves: onFirst, rejoins: onLast, wayIds: new Set(stops.map((s) => s.way.id)) };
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
