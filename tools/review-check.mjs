// Offline check of the ride review (js/review.js): recorded trip points turned into the strip's stretches and the
// map's lines. Made-up points on open sea, no network. Run: node tools/review-check.mjs

import { reviewTrack, summaryAt, indexAt } from '../js/review.js';
import { ALL, ROAD_INDEX, hasHazard } from '../js/model.js';

let failed = 0;
const check = (name, ok, got = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : `  got ${JSON.stringify(got)}`}`); if (!ok) failed++; };
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const M = 1 / 111195; // degrees of latitude per meter
/** n points 5 m apart heading north from `from` meters, `d` counted from d0 */
const leg = (from, n, best, d0, extra = {}) => Array.from({ length: n }, (_, i) => ({ lat: from * M, lon: 0, t: i * 1000, best, ice: false, d: d0 + i * 5, ...extra }))
  .map((p, i) => ({ ...p, lat: (from + i * 5) * M }));

// 200 m of Road, then 200 m of Soft
const plain = [...leg(0, 41, ROAD_INDEX, 0), ...leg(205, 40, 2, 205)];
let t = reviewTrack(plain);
check('length is the recorded distance', near(t.length, 400, 0.01), t.length);
check('stretches cover the ride with no holes', t.chunks[0].d0 === 0 && t.chunks.at(-1).d1 === t.length && t.chunks.every((c, i) => !i || c.d0 === t.chunks[i - 1].d1));
check('stretches are joined up to about 25 m', t.chunks.length <= 18 && t.chunks.every((c) => c.d1 - c.d0 <= 30), t.chunks.length);
check('one map line per ground', t.runs.length === 2 && t.runs[0].best === ROAD_INDEX && t.runs[1].best === 2, t.runs.map((r) => r.best));
check('ground changes where it was recorded', near(t.chunks.find((c) => c.summary.best === 2).d0, 200, 0.01));
check('a spot shows the ground recorded there', plain[indexAt(t.cum, 150)].best === ROAD_INDEX && plain[indexAt(t.cum, 300)].best === 2);
check('the start and the end are in range', indexAt(t.cum, 0) === 0 && indexAt(t.cum, t.length) === plain.length - 1);

// A gap: recording stopped, and carried on 2 km further
for (const [name, extra] of [['a long jump', {}], ['a point marked as a gap', { gap: true }]]) {
  const far = name === 'a long jump' ? 2000 : 250;
  const second = leg(far, 21, 1, 100); Object.assign(second[0], extra);
  t = reviewTrack([...leg(0, 21, 1, 0), ...second]);
  check(`${name} adds no distance`, near(t.length, 200, 0.01), t.length);
  check(`${name} breaks the map line`, t.gaps.length === 1 && t.runs.length === 2 && t.runs.every((r) => r.points.length === 21), t.runs.map((r) => r.points.length));
}

// Ice, elevation, and points from before the review existed
t = reviewTrack([...leg(0, 21, 0, 0), ...leg(105, 20, 0, 105, { ice: true, risk: 0.8, kind: 'black' })]);
check('ice starts its own stretch and line', t.runs.length === 2 && t.runs[1].ice && hasHazard(t.chunks.at(-1).summary.hazard) && !hasHazard(t.chunks[0].summary.hazard));
t = reviewTrack(leg(0, 21, 0, 0, { ele: 90, ground: 120 }));
check("elevation is the map's when known", t.chunks.every((c) => c.ele === 120));
t = reviewTrack(leg(0, 21, 0, 0, { ele: 90 }));
check("elevation is the GPS's when the map's isn't", t.chunks.every((c) => c.ele === 90));
t = reviewTrack(leg(0, 21, 3, 0).map(({ lat, lon, best, ice, t }) => ({ lat, lon, best, ice, t })));
check('bare points still work', near(t.length, 100, 0.5) && t.chunks[0].summary.level === ALL[3] && summaryAt({ best: 3, ice: true }).hazard.risk >= 0.3, t.length);

console.log(failed ? `\n${failed} failed` : '\nAll good');
process.exit(failed ? 1 : 0);
