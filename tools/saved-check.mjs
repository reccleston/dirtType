// Offline check of saved routes (js/savedroutes.js, js/route.js): what's stored, and that a loaded one is the same route.
// node tools/saved-check.mjs

import { isDeepStrictEqual } from 'node:util';
import { routeRecords, shapeOf, cutSegs } from '../js/savedroutes.js';
import { gpxRoute, knownWays } from '../js/route.js';
import { cumulative } from '../js/geo.js';

let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'ok   ' : 'FAIL ') + msg); if (!cond) fails++; };

// A made-up spot: 101 points heading east
const points = Array.from({ length: 101 }, (_, i) => ({ lat: 40 + Math.sin(i / 10) / 1000, lon: -100 + i / 5000, ele: 100 + i, t: 1e12 + i * 1000 }));
const total = cumulative(points).at(-1);
const segs = [{ end: total * 0.4, tags: { highway: 'residential' } }, { end: total * 0.7, tags: { highway: 'path', surface: 'dirt' } }, { end: total, tags: { highway: 'track' } }];

const stored = structuredClone(new Map(routeRecords({ id: 'x', name: 'Loop', kind: 'ab', profile: 'mtb', created: 1, updated: 2, points, segs, ascent: 100 })));
const head = stored.get('routes:x'), body = stored.get('route:x');
ok(stored.size === 2 && head && body, 'a list entry and the route are stored apart');
ok(isDeepStrictEqual(body.points, points.map(({ t, ...p }) => p)), 'every point comes back exactly, and times from a recording are left out');
ok(head.length === total && head.ascent === 100, 'the list knows the length and climb');
ok(!JSON.stringify(head).includes('-100.'), 'the list entry has no coordinates');

const r = gpxRoute(head.name, body.points, head.profile, body);
ok(r.length === total && r.routed && r.tagsAt(total * 0.5).surface === 'dirt', 'a saved A→B route keeps the ways the router gave it');
ok(!gpxRoute('x', points, 'mtb', null).tagsAt, 'a plain .gpx has no known ways');
const plain = gpxRoute('x', points, 'mtb', { v: 1, points, segs: null, straight: false });
ok(!plain.tagsAt && !plain.routed && knownWays(points) === null, 'any other route is matched to the map, like a GPX');
ok(gpxRoute('x', points, 'line', { straight: true }).tagsAt(10).highway === 'none', 'a straight line over open ground stays open ground');

const part = cutSegs(segs, total * 0.5, total * 0.8);
ok(part.length === 2 && Math.abs(part[0].end - total * 0.2) < 1e-6 && Math.abs(part[1].end - total * 0.3) < 1e-6, "a segment keeps its part of the ways");
ok(cutSegs(null, 0, 1) === null, 'no ways: nothing to cut');

const sh = shapeOf(points);
ok(sh.length <= 61 && sh.flat().every((v) => v >= 0 && v <= 100) && sh[0][0] === 0 && sh.at(-1)[0] === 100, 'the little picture fits its box, west to east');
ok(shapeOf([points[0], points[0]]).flat().every(Number.isFinite), 'a route that goes nowhere still draws');

console.log(fails ? `${fails} failed` : 'All good');
process.exit(fails ? 1 : 0);
