// Offline check of the ride's locked prediction, the questions afterwards (js/check.js), the journal (js/journal.js) and reading a ride file (js/trip.js).
// Made-up points, no network. Run: node tools/ask-check.mjs

const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const { stretches, pickAsks, lockedAt, saidOn, saidAt, learnable, LockedPlan } = await import('../js/check.js');
const { reviewTrack } = await import('../js/review.js');
const { cleanTrip, newTrip } = await import('../js/trip.js');
const { Series } = await import('../js/weather.js');
const { addReport, removeReports, loadReports } = await import('../js/reports.js');

let fails = 0;
const ok = (cond, msg, got) => { console.log((cond ? 'ok   ' : 'FAIL ') + msg + (cond || got === undefined ? '' : `  got ${JSON.stringify(got)}`)); if (!cond) fails++; };
const M = 1 / 111195, T = Date.UTC(2026, 11, 20, 18);
const sure = (i, p = 0.7) => ({ d: Array.from({ length: 6 }, (_, k) => (k === i ? p : +((1 - p) / 5).toFixed(3))), ice: false });
/** legs: [meters, predicted level, extra]; a point every 5 m heading north */
function ride(legs) {
  const pts = [{ lat: 0, lon: 0, t: T, d: 0, best: legs[0][1], pre: sure(legs[0][1]), ...legs[0][2] }];
  for (const [m, level, extra = {}] of legs) for (let k = 0; k < m / 5; k++) {
    const d = pts.at(-1).d + 5;
    pts.push({ lat: d * M, lon: 0, t: T + d * 200, d, best: level, pre: sure(level), ...extra });
  }
  return reviewTrack(pts);
}
const span = (tr, s) => [tr.cum[s.i0], tr.cum[s.i1]];

// Which stretches could be asked about
let tr = ride([[200, 1], [40, 3], [200, 2]]);
ok(JSON.stringify(stretches(tr).map((s) => span(tr, s))) === '[[0,200],[240,440]]', 'one stretch per predicted ground, short ones left out', stretches(tr).map((s) => span(tr, s)));
tr = ride([[700, 1]]);
ok(stretches(tr).length === 3 && stretches(tr).every((s) => s.len <= 300), 'a long stretch is asked about in parts');
ok(stretches(ride([[400, 5, { pre: sure(5, 0.97) }]])).length === 0, 'mapped pavement is not asked about');
ok(stretches(ride([[200, 1, { pre: undefined }]])).length === 0, 'no prediction, nothing to ask');
ok(stretches(ride([[200, 1]]), [{ lat: 100 * M, lon: 0, t: T + 1000 }]).length === 0, 'not where you already reported');
ok(stretches(ride([[200, 1]]), [{ lat: 100 * M, lon: 0, t: T - 864e5 }]).length === 1, "yesterday's report doesn't count");
tr = ride([[100, 1], [5, 1, { gap: true }], [100, 1]]);
ok(stretches(tr).every((s) => !(s.i0 < 21 && s.i1 >= 21)), 'never across a gap', stretches(tr).map((s) => [s.i0, s.i1]));

// Which are picked
const felt = { best: 3, vibe: { rms: 2, v: 4, off: true } };
tr = ride([[300, 1], [200, 5, { pre: sure(5, 0.97), ...felt }], [200, 1], [300, 2, { pre: sure(2, 0.35) }], [900, 0]]);
for (const r of [0, 0.3, 0.6, 0.999]) {
  const asks = pickAsks(tr, { rand: () => r });
  const whys = asks.map((a) => a.why).sort().join();
  ok(asks.length >= 2 && asks.length <= 3 && asks.filter((a) => a.why === 'random').length === 1, `two or three questions, one at random (${r}): ${whys}`);
  ok(asks.every((a, i) => !i || a.d0 - asks[i - 1].d1 >= 150), 'well apart, in ride order', asks.map((a) => [a.d0, a.d1]));
}
const asks = pickAsks(tr, { rand: () => 0.999 });
ok(asks.some((a) => a.why === 'vibe' && a.d0 === 300), 'asks where Vibe disagreed, even on mapped pavement');
ok(asks.some((a) => a.why === 'unsure' && a.d0 === 700), 'asks where it was least sure', asks.map((a) => [a.why, a.d0]));
ok(asks.every((a) => a.pre && a.answer === null), 'each question keeps the locked prediction and no answer yet');
ok(pickAsks(ride([[80, 1]])).length === 1 && pickAsks(ride([[40, 1]])).length === 0, 'a short ride gets one question, a tiny one none');
let hits = 0;
for (let i = 0; i < 2000; i++) if (pickAsks(ride([[200, 1], [200, 2]]), { max: 1, rand: () => (i + 0.5) / 2000 })[0].pre.d[1] > 0.5) hits++;
ok(Math.abs(hits - 1000) < 20, 'the random one is fair by distance', hits);

// The plan comes first, and is locked
ok(lockedAt({ pre: sure(1), plan: sure(3) }).from === 'plan' && lockedAt({ pre: sure(1) }).summary.best === 1 && lockedAt({}) === null, "the plan's prediction is the one checked, else the map and weather's");
const hours = Array.from({ length: 24 * 9 }, (_, i) => T - 6 * 864e5 + i * 3600e3), flat = (v) => hours.map(() => v);
const wx = new Series(hours, { precipitation: flat(0), soil_moisture_0_to_1cm: flat(0.2), soil_moisture_1_to_3cm: flat(0.2), soil_moisture_3_to_9cm: flat(0.2), soil_temperature_0cm: flat(9), soil_temperature_6cm: flat(9),
  temperature_2m: flat(10), et0_fao_evapotranspiration: flat(0.1), cloud_cover: flat(50), wind_speed_10m: flat(5), shortwave_radiation: flat(100), dew_point_2m: flat(3), snowfall: flat(0), snow_depth: flat(0), weather_code: flat(1) }, 100);
const chunk = (d0, d1, extra) => ({ d0, d1, p: { lat: d0 * M, lon: 0 }, surface: { label: 'Trail', susceptibility: 0.7, known: true, pavedProb: 0 }, soil: null, slopePct: 3, ctx: {}, trailWay: null,
  wxSeries: wx, ...extra, points: [] });
try {
  const line = Array.from({ length: 21 }, (_, i) => ({ lat: i * 10 * M, lon: 0 }));
  const chunks = [chunk(0, 100), { ...chunk(100, 200), wxSeries: null }];
  const plan = new LockedPlan({ points: line, chunks, at: T, etaAt: (d) => d / 5 }, null, T);
  const said = plan.under({ lat: 50 * M, lon: 0 });
  addReport({ lat: 50 * M, lon: 0, level: 4, t: T });
  ok(said?.at === T && plan.under({ lat: 50 * M, lon: 0 }) === said, 'a report during the ride leaves the locked plan alone');
  ok(plan.under({ lat: 150 * M, lon: 0 }) === null, 'a stretch planned without weather has no prediction to check');
  ok(plan.under({ lat: 50 * M, lon: 0.001 }) === null, 'nothing is claimed off the planned route');
  removeReports([T]);
  ok(loadReports().length === 0, 'a report can be taken back');
} catch (e) { ok(false, 'locking a plan: ' + e.stack); }

// What was said
const trip = { ...newTrip(6, T), t1: T + 9e5, dist: 800, pts: tr.points, name: 'Loop', check: { done: true, asks: asks.map((a, i) => ({ ...a, answer: i ? 'unsure' : 3 })) },
  marks: [{ d: 120, lat: 0, lon: 0, t: T + 5, level: null, text: 'Fallen tree' }, { d: 700, lat: 0, lon: 0, t: T + 9, level: 'icy', text: null }] };
ok(saidOn(trip).length === 3 && saidAt(trip, 130).text === 'Fallen tree' && saidAt(trip, 700).icy, 'answers and your own marks are found where they were said');
ok(learnable({ wet: 0.4, road: 0, dirt: true, frozen: false, raw: 1.7 }) === 1.7 && learnable({ wet: 0.4, road: 0.9, dirt: true, raw: 1 }) === null && learnable(null) === null, 'only thawed dirt teaches a trail');

// Reading a ride file
const copy = () => structuredClone(trip);
ok(cleanTrip(copy())?.pts.length === trip.pts.length && cleanTrip(copy()).marks.length === 2, 'a good ride comes through whole');
let bad = copy(); bad.pts[3].best = 9; bad.pts[4].dist = ['<b>']; bad.marks[0].level = '<img>'; bad.check.asks[0].answer = 12;
bad = cleanTrip(bad);
ok(bad.pts.length === trip.pts.length - 1 && !bad.pts[3].dist && bad.marks.length === 1 && bad.check.asks.every((a) => a.answer !== 12), 'broken values are dropped');
ok(cleanTrip(copy(), trip.pts.length * 2) === null, 'a file another app thinned out is just a route');
ok(cleanTrip({ ...copy(), byLevel: 'x' }) === null, 'a broken ride is just a route');

// The journal
const { dayFrom, dayText, groundText, wordsOf } = await import('../js/journal.js');
ok(dayText(dayFrom(wx, T)) === '10 °C, partly cloudy · dry for 3 days', "the day's weather in words", dayText(dayFrom(wx, T)));
ok(dayText({ temp: -2, code: 73, cloud: 100, rain24: 6.2, rain72: 9, snow: 0.05, frozen: true }) === '-2 °C, snow · 6 mm of rain in the day before · 5 cm of snow · frozen ground' && dayText(null) === '', 'a winter day, and a ride with no weather');
ok(groundText({ byLevel: [0, 700, 0, 100, 0, 200], dist: 1000 }) === 'Mostly Tacky, some Road and Muddy' && groundText({ byLevel: [0, 0, 0, 0, 0, 900], dist: 900, ice: 200 }) === 'All Road, icy in places', 'the ground in words');
ok(wordsOf({ ...trip, text: 'Great day' }).join() === 'Great day,Fallen tree', 'what you wrote, the ride first');
ok(cleanTrip({ ...copy(), day: { temp: '<b>' }, text: 'x' }).day === null, 'broken weather in a file is dropped');

console.log(fails ? `${fails} failed` : 'All good');
process.exit(fails ? 1 : 0);
