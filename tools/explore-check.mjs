// Offline check of exploring off a route (js/explore.js): the smallest loop through a tapped trail and back.
// node tools/explore-check.mjs
// Made-up map on open ground: a 2 km road running east, with trails off it.

const { findLoop, findLoopVia, spliceLoop, routeIndex, onRoute, suggestLoops } = await import('../js/explore.js');
const { cumulative } = await import('../js/geo.js');

let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'ok   ' : 'FAIL ') + msg); if (!cond) fails++; };
const near = (a, b, e) => Math.abs(a - b) <= e;

const LAT0 = 40, LON0 = -100;
const M_LAT = 1 / 110540, M_LON = 1 / (111320 * Math.cos((LAT0 * Math.PI) / 180));
const at = (x, y) => ({ lat: LAT0 + y * M_LAT, lon: LON0 + x * M_LON }); // meters east, north

const graph = { nodes: new Map(), ways: new Map() };
let nid = 1;
const nodeAt = new Map();
function node(x, y) {
  const k = `${x},${y}`;
  if (!nodeAt.has(k)) { const id = nid++; graph.nodes.set(id, { id, ...at(x, y), ways: new Set() }); nodeAt.set(k, id); }
  return nodeAt.get(k);
}
function way(id, xy, tags) {
  const nodes = xy.map(([x, y]) => node(x, y));
  graph.ways.set(id, { id, nodes, tags });
  for (const n of nodes) graph.nodes.get(n).ways.add(id);
}
const line = (x0, y0, x1, y1, step = 50) => {
  const n = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0) / step));
  return Array.from({ length: n + 1 }, (_, i) => [Math.round(x0 + ((x1 - x0) * i) / n), Math.round(y0 + ((y1 - y0) * i) / n)]);
};

// The road the route follows
way(1, line(0, 0, 2000, 0), { highway: 'residential' });
// A loop trail: north from 500, east along y=300, back south at 900
way(2, line(500, 0, 500, 300), { highway: 'path', surface: 'dirt' });
way(3, line(500, 300, 900, 300), { highway: 'path', surface: 'dirt' });
way(4, line(900, 300, 900, 0), { highway: 'path', surface: 'dirt' });
// A dead-end spur north from 1500
way(5, line(1500, 0, 1500, 300), { highway: 'track' });
// A trail nowhere near anything (not joined to the map)
way(6, line(3000, 2000, 3400, 2000), { highway: 'path' });
// A long way round from the loop's top corner: much longer than going straight back down
way(7, [...line(900, 300, 900, 1200), ...line(900, 1200, 1800, 1200).slice(1), ...line(1800, 1200, 1800, 0).slice(1)], { highway: 'path' });

const routePts = line(0, 0, 2000, 0, 20).map(([x, y]) => ({ ...at(x, y), ele: 10 }));
const route = { points: routePts, cum: cumulative(routePts) };
route.idx = routeIndex(routePts);

// 1. Tap the top of the loop trail
const l1 = findLoop(graph, route, at(700, 305), graph.ways.get(3));
ok(!l1.error, 'a loop is found for a trail near the route');
ok(near(l1.a0, 500, 20) && near(l1.a1, 900, 20), `it leaves the route at ~500 m and rejoins at ~900 m (got ${l1.a0?.toFixed(0)}, ${l1.a1?.toFixed(0)})`);
ok(near(l1.length, 1000, 30), `the detour is ~1 km (got ${l1.length?.toFixed(0)})`);
ok(near(l1.skipped, 400, 30) && !l1.spur, `it skips ~400 m of the route and isn't an out-and-back (got ${l1.skipped?.toFixed(0)})`);
ok(!l1.wayIds.has(7), 'it comes straight back, not the long way round');
const first = l1.detour[0], last = l1.detour[l1.detour.length - 1];
ok(near(first.lat, at(500, 0).lat, 1e-5) && near(last.lon, at(900, 0).lon, 2e-5), 'the detour starts and ends on the route');

// A road between two parts of the route (the route swings out west and comes back): one tap on it takes the route
// through it and cuts the swing, instead of riding it out and back.
{
  const g4 = { nodes: new Map(), ways: new Map() };
  const at4 = new Map();
  let id4 = 1;
  const nd = (x, y) => { const k = `${x},${y}`; if (!at4.has(k)) { const id = id4++; g4.nodes.set(id, { id, ...at(x, y), ways: new Set() }); at4.set(k, id); } return at4.get(k); };
  const way4 = (wid, xy, tags) => { const ids = xy.map(([x, y]) => nd(x, y)); g4.ways.set(wid, { id: wid, nodes: ids, tags }); ids.forEach((n) => g4.nodes.get(n).ways.add(wid)); };
  const swing = [...line(0, 600, -1200, 600), ...line(-1200, 600, -1200, -200).slice(1), ...line(-1200, -200, 0, -200).slice(1)];
  way4(1, line(0, 1000, 0, 600), { highway: 'residential' });
  way4(2, swing, { highway: 'path', surface: 'dirt' });
  way4(3, line(0, -200, 0, -800), { highway: 'residential' });
  way4(4, line(0, 600, 0, -200), { highway: 'residential', name: 'Spring' });
  const rp = [...line(0, 1000, 0, 600, 20), ...line(0, 600, -1200, 600, 20).slice(1), ...line(-1200, 600, -1200, -200, 20).slice(1),
    ...line(-1200, -200, 0, -200, 20).slice(1), ...line(0, -200, 0, -800, 20).slice(1)].map(([x, y]) => at(x, y));
  const r4 = { points: rp, cum: cumulative(rp) };
  const sc = findLoop(g4, r4, at(5, 200), g4.ways.get(4));
  ok(!sc.error && !sc.spur, `a road joining two parts of the route is ridden through, not out and back (got ${sc.error || (sc.spur ? 'out and back' : 'through')})`);
  ok(near(sc.a0, 400, 30) && near(sc.a1, 3600, 30) && near(sc.length, 800, 30), `it leaves at 400 m, rejoins at 3.6 km and is 800 m long (got ${sc.a0?.toFixed(0)}, ${sc.a1?.toFixed(0)}, ${sc.length?.toFixed(0)})`);
  const newPts = spliceLoop(r4.points, r4.cum, sc);
  ok(near(cumulative(newPts).at(-1), 1800, 40) && newPts.every((q) => Math.abs(q.lon - LON0) < 10 * M_LON), `the swing is cut: the route is now 1.8 km straight down (got ${cumulative(newPts).at(-1).toFixed(0)} m)`);
}

// Suggestions on the first map: the dirt loop off the road is one; the unjoined trail isn't
{
  const isDirt = (t) => t.highway === 'path' || t.highway === 'track';
  const sg = await suggestLoops(graph, route, { box: { s: at(0, -500).lat, n: at(0, 2500).lat, w: at(-500, 0).lon, e: at(4000, 0).lon }, isDirt });
  ok(sg.some((x) => near(x.loop.a0, 500, 30) && near(x.loop.a1, 900, 30)), `the loop trail is suggested (got ${sg.map((x) => `${x.loop.a0.toFixed(0)}–${x.loop.a1.toFixed(0)}`).join(', ')})`);
  ok(sg.every((x) => x.newDirt >= 400), 'every suggestion adds at least 400 m of dirt');
  ok(sg.every((x) => !x.loop.wayIds.has(6)), 'the trail not joined to anything is never suggested');
  ok(sg.length === new Set(sg.map((x) => `${Math.round(x.loop.a0 / 150)}:${Math.round(x.loop.a1 / 150)}`)).size, 'no two suggestions are the same loop');
}

// Where bikes aren't allowed: a shortcut with bicycle=no is left alone when there's another way, and never suggested
{
  const { allowed } = await import('../js/osm.js');
  const can = (t) => allowed(t);
  const pts = graph.ways.get(1).nodes.map((n) => graph.nodes.get(n)), road = { points: pts, cum: cumulative(pts) };
  const isDirt = (t) => t.surface === 'dirt';
  const box = { s: at(0, -500).lat, n: at(0, 2500).lat, w: at(-500, 0).lon, e: at(4000, 0).lon };
  const top = graph.ways.get(3), was = top.tags;
  const before = await suggestLoops(graph, road, { box, isDirt, can });
  top.tags = { ...was, bicycle: 'no' };
  const after = await suggestLoops(graph, road, { box, isDirt, can });
  ok(before.some((x) => x.loop.wayIds.has(3)) && !after.some((x) => x.loop.wayIds.has(3)), 'a loop over a trail closed to bikes is no longer suggested');
  const hike = await suggestLoops(graph, road, { box, isDirt, can: (t) => allowed(t, 'hike') });
  ok(hike.some((x) => x.loop.wayIds.has(3)), 'on foot the same trail is still suggested');
  const bike = findLoop(graph, road, at(500, 150), graph.ways.get(2), { can });
  ok(!bike.error, 'a trail whose only way on is closed can still be joined (walking a bit, or out and back)');
  top.tags = was;
  ok(allowed({ bicycle: 'designated' }) && allowed({}) && !allowed({ bicycle: 'dismount' }) && allowed({ foot: 'no' }) && !allowed({ foot: 'no' }, 'hike'), 'only a plain "no" or "dismount" counts as closed');
}


// 2. The route with the loop in it
const pts = spliceLoop(route.points, route.cum, l1);
const len = cumulative(pts).at(-1);
ok(near(len, 2000 - 400 + 1000, 40), `the new route is ~2.6 km (got ${len.toFixed(0)})`);
ok(pts[0] === route.points[0] || near(pts[0].lat, route.points[0].lat, 1e-9), 'it still starts at the route start');
ok(near(pts.at(-1).lon, route.points.at(-1).lon, 1e-9), 'and finishes at the route finish');
let jump = 0;
for (let i = 1; i < pts.length; i++) jump = Math.max(jump, cumulative([pts[i - 1], pts[i]])[1]);
ok(jump < 60, `no jumps in the new route (longest step ${jump.toFixed(0)} m)`);

// 3. A dead-end spur: out and back the same way
const l2 = findLoop(graph, route, at(1505, 250), graph.ways.get(5));
ok(!l2.error && l2.spur, 'a dead end is ridden out and back');
ok(near(l2.a0, 1500, 20) && near(l2.a1, 1500, 20) && near(l2.length, 500, 30), `out ~250 m and back from ~1500 m (got ${l2.length?.toFixed(0)} m)`);

// 4. Tapping the route itself, or a trail that doesn't connect
ok(findLoop(graph, route, at(1000, 3), graph.ways.get(1)).error === 'onRoute', 'tapping the route itself says so');
ok(findLoop(graph, route, at(3200, 2000), graph.ways.get(6)).error === 'noWay', 'a trail with no mapped way back says so');

// 5. Too far: legs are capped
ok(findLoop(graph, route, at(1300, 1205), graph.ways.get(7), { maxLeg: 300 }).error === 'noWay', 'legs longer than the cap are not used');

// 6. A second addition on top of the first (the route now includes the loop)
const route2 = { points: pts, cum: cumulative(pts) };
const l3 = findLoop(graph, route2, at(1500, 280), graph.ways.get(5));
ok(!l3.error && near(l3.length, 560, 40), `a second trail can be added to the explored route (got ${l3.length?.toFixed(0)} m)`);

// 7. Several points, in order: up the loop trail, round the long way, back to the route at 1800 m
const via = findLoopVia(graph, route, [{ p: at(700, 305), way: graph.ways.get(3) }, { p: at(1300, 1195), way: graph.ways.get(7) }]);
ok(!via.error, 'a loop through two tapped points is found');
ok(near(via.a0, 500, 20) && near(via.a1, 1800, 20), `it leaves at ~500 m and rejoins at ~1800 m (got ${via.a0?.toFixed(0)}, ${via.a1?.toFixed(0)})`);
ok(near(via.length, 3700, 60), `through both points it's ~3.7 km (got ${via.length?.toFixed(0)})`);
const viaPts = spliceLoop(route.points, route.cum, via);
let viaJump = 0;
for (let i = 1; i < viaPts.length; i++) viaJump = Math.max(viaJump, cumulative([viaPts[i - 1], viaPts[i]])[1]);
ok(viaJump < 60, `no jumps in the route through both points (longest step ${viaJump.toFixed(0)} m)`);
// Tapped in the other order: the same loop, ridden the same way along the route
const viaR = findLoopVia(graph, route, [{ p: at(1300, 1195), way: graph.ways.get(7) }, { p: at(700, 305), way: graph.ways.get(3) }]);
ok(!viaR.error && near(viaR.a0, 500, 20) && near(viaR.a1, 1800, 20), 'tapping the points in the other order gives the same loop');
// A point on an unconnected trail can't be linked
ok(findLoopVia(graph, route, [{ p: at(700, 305), way: graph.ways.get(3) }, { p: at(3200, 2000), way: graph.ways.get(6) }]).error === 'noLink', "a point that can't be reached from the one before says so");
ok(onRoute(route, at(1000, 10)) && !onRoute(route, at(1000, 80)), 'a tap 10 m from the route is on it, 80 m is not');

// 8. Cutting part of the route: the first and last points on the route are where the new way leaves and rejoins.
//    A second made-up map: the route runs east, wiggling between L (1000 m) and R (1400 m); a trail loops north
//    from L to R. Tap the route before L, the top of the loop, and the route after R: the wiggle is cut.
const g2 = { nodes: new Map(), ways: new Map() };
{
  graph.nodes = g2.nodes; graph.ways = g2.ways; nodeAt.clear(); // way() and node() now build the second map
  const wiggle = [];
  for (let x = 1000; x <= 1400; x += 25) wiggle.push([x, ((x - 1000) / 25) % 2 ? 90 : -90]);
  wiggle[0] = [1000, 0]; wiggle[wiggle.length - 1] = [1400, 0];
  way(11, line(0, 0, 1000, 0), { highway: 'track' });
  way(12, wiggle, { highway: 'path', name: 'Wiggle' });
  way(13, line(1400, 0, 2400, 0), { highway: 'track' });
  way(14, [...line(1000, 0, 1000, 600), ...line(1000, 600, 1400, 600).slice(1), ...line(1400, 600, 1400, 0).slice(1)], { highway: 'path', name: 'Ridge' });
}
const r2pts = [...line(0, 0, 1000, 0, 20), ...wiggle2(), ...line(1400, 0, 2400, 0, 20).slice(1)].map(([x, y]) => at(x, y));
function wiggle2() { const w = []; for (let x = 1025; x <= 1400; x += 25) w.push([x, x === 1400 ? 0 : ((x - 1000) / 25) % 2 ? 90 : -90]); return w; }
const r2 = { points: r2pts, cum: cumulative(r2pts) };
const wigLen = r2.cum[r2pts.findIndex((q) => q.lon >= at(1400, 0).lon - 1e-9)] - 1000;
const cutA = findLoopVia(g2, r2, [{ p: at(600, 5), way: g2.ways.get(11) }, { p: at(1200, 605), way: g2.ways.get(14) }, { p: at(1800, 5), way: g2.ways.get(13) }]);
ok(!cutA.error && cutA.leaves && cutA.rejoins, 'route → trail → route: the new way leaves and rejoins where the route was tapped');
ok(near(cutA.a0, 600, 20) && near(cutA.a1, 1000 + wigLen + 400, 25), `it leaves at 600 m and rejoins after the wiggle (got ${cutA.a0?.toFixed(0)}, ${cutA.a1?.toFixed(0)})`);
ok(near(cutA.length, 2400, 40), `the new way is ~2.4 km over the ridge (got ${cutA.length?.toFixed(0)})`);
const cutPts = spliceLoop(r2.points, r2.cum, cutA);
const wiggleLeft = cutPts.some((q) => Math.abs(Math.abs(q.lat - LAT0) - 90 * M_LAT) < 3 * M_LAT);
ok(!wiggleLeft, 'the wiggle is gone from the new route');
ok(near(cumulative(cutPts).at(-1), r2.cum.at(-1) - cutA.skipped + cutA.length, 5), 'the new route is the old one minus the cut plus the new way');
// Tapped the other way round: the same result along the route
const cutB = findLoopVia(g2, r2, [{ p: at(1800, 5), way: g2.ways.get(13) }, { p: at(1200, 605), way: g2.ways.get(14) }, { p: at(600, 5), way: g2.ways.get(11) }]);
ok(!cutB.error && near(cutB.a0, 600, 20) && near(cutB.a1, cutA.a1, 25), 'tapped in reverse, it cuts the same stretch');
// Just two points on the route: the stretch between is cut and the shortest other way joins them
const cutC = findLoopVia(g2, r2, [{ p: at(900, 5), way: g2.ways.get(11) }, { p: at(1500, 5), way: g2.ways.get(13) }]);
ok(!cutC.error && cutC.wayIds && near(cutC.length, 1800, 40), `two points on the route: the wiggle is replaced by the ridge (got ${cutC.length?.toFixed(0)} m)`);
// One point on the route alone can't make a new way
ok(findLoopVia(g2, r2, [{ p: at(600, 5), way: g2.ways.get(11) }]).error === 'onRoute', 'a single point on the route says to add a trail');

// Real trails often stop short of the road they meet (or, on the simplified map, cross it with no shared point).
// A loop whose far end stops 12 m short of the road still closes, and a trail crossing the road without a junction joins it.
{
  const g3 = { nodes: new Map(), ways: new Map() };
  let id3 = 1;
  const way3 = (wid, xy, tags) => {
    const ids = xy.map(([x, y]) => { const id = id3++; g3.nodes.set(id, { id, ...at(x, y), ways: new Set() }); return id; });
    g3.ways.set(wid, { id: wid, nodes: ids, tags });
    ids.forEach((n) => g3.nodes.get(n).ways.add(wid));
    return ids;
  };
  const road = way3(1, line(0, 0, 2000, 0), { highway: 'residential' });
  const up = way3(2, line(500, 0, 500, 300), { highway: 'path' });
  // Share the junction at 500,0 with the road, like a real map
  const j = road[10]; g3.nodes.get(up[0]).ways.delete(2); g3.nodes.delete(up[0]); g3.ways.get(2).nodes[0] = j; g3.nodes.get(j).ways.add(2);
  const top = way3(3, line(500, 300, 900, 300), { highway: 'path' });
  g3.nodes.delete(top[0]); g3.ways.get(3).nodes[0] = g3.ways.get(2).nodes.at(-1); g3.nodes.get(g3.ways.get(2).nodes.at(-1)).ways.add(3);
  const down = way3(4, line(900, 300, 900, 12), { highway: 'path' }); // stops 12 m short of the road
  g3.nodes.delete(down[0]); g3.ways.get(4).nodes[0] = g3.ways.get(3).nodes.at(-1); g3.nodes.get(g3.ways.get(3).nodes.at(-1)).ways.add(4);
  const rp = line(0, 0, 2000, 0, 20).map(([x, y]) => at(x, y));
  const r3 = { points: rp, cum: cumulative(rp) };
  const gap = findLoop(g3, r3, at(700, 305), g3.ways.get(3));
  ok(!gap.error && !gap.spur && near(gap.a1, 900, 30), `a trail ending 12 m short of the road still makes a loop, not an out-and-back (got ${gap.error || (gap.spur ? 'spur' : gap.a1?.toFixed(0))})`);
  // A trail 40 m short is not joined
  const far = way3(5, line(1500, 300, 1500, 40), { highway: 'path' });
  const lone = findLoop(g3, r3, at(1500, 200), g3.ways.get(5));
  ok(lone.error === 'noWay', `a trail 40 m from the road isn't joined to it (got ${lone.error || 'a loop'})`);
}

console.log(fails ? `\n${fails} check(s) failed` : '\nAll explore checks passed');
process.exit(fails ? 1 : 0);
