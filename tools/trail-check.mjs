// Offline check of per-trail corrections (js/reports.js computeOffset, js/model.js prior with a trail offset).
// node tools/trail-check.mjs

const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };

const { computeOffset, trailOffset, addReport, noteModel, clearReports, trailsLearned, TRAIL } = await import('../js/reports.js');
const { prior } = await import('../js/model.js');

let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'ok   ' : 'FAIL ') + msg); if (!cond) fails++; };
const near = (a, b, e = 0.01) => Math.abs(a - b) < e;

const DAY = 864e5, T = Date.UTC(2026, 11, 20, 18);
const p = { lat: 40, lon: -100 }; // made-up spot
const rep = (dayAgo, level, pm, extra = {}) => ({ lat: p.lat, lon: p.lon, level, pm, t: T - dayAgo * DAY, way: 1, ...extra });

// 1. Too few days: nothing
ok(computeOffset([rep(1, 3, 2), rep(2, 3, 2)], 1, null, p, T) === null, 'two days of reports give no correction');
// 2. Several reports on one day count as one day
ok(computeOffset([rep(1, 3, 2), rep(1.01, 3, 2), rep(1.02, 3, 2)], 1, null, p, T) === null, 'three reports on one day are one day');
// 3. Three fresh days of +1: shrunk to ~3/(3+2) = 0.6 (a little less with ageing)
const o3 = computeOffset([rep(1, 3, 2), rep(2, 3, 2), rep(3, 3, 2)], 1, null, p, T);
ok(o3 && near(o3.offset, 0.6, 0.02) && o3.days === 3, `three days of +1 give ~+0.6 (got ${o3?.offset.toFixed(3)})`);
// 4. Drier: negative
const od = computeOffset([rep(1, 0, 1.5), rep(5, 1, 2), rep(9, 0, 1.2), rep(12, 1, 2.4)], 1, null, p, T);
ok(od && od.offset < -0.6, `a trail that keeps reading drier gets a negative offset (got ${od?.offset.toFixed(2)})`);
// 5. Clamp
const big = computeOffset(Array.from({ length: 30 }, (_, i) => rep(i + 1, 4, 0)), 1, null, p, T);
ok(big.offset === TRAIL.max, `capped at +${TRAIL.max}`);
// 6. Other trails, roads, ice, unknown predictions and future reports don't count
const noise = [rep(1, 3, 2, { way: 2 }), rep(2, 5, 0), rep(3, 'icy', null), rep(4, 3, null), rep(-2, 3, 2)];
ok(computeOffset([rep(1, 3, 2), rep(2, 3, 2), ...noise], 1, null, p, T) === null, 'other ways, Road, Icy, unnoted and future reports are ignored');
// 7. Same name, other piece of the trail within 3 km counts; same name 10 km away doesn't
const named = [rep(1, 3, 2, { way: 7, name: 'Ridge Trail' }), rep(2, 3, 2, { way: 8, name: 'Ridge Trail', lat: 40.01 }), rep(3, 3, 2, { way: 9, name: 'Ridge Trail', lat: 40.09 })];
ok(computeOffset(named, 7, 'Ridge Trail', p, T) === null, 'same name 10 km away is another trail');
named.push(rep(4, 3, 2, { way: 10, name: 'Ridge Trail', lon: -100.01 }));
ok(computeOffset(named, 7, 'Ridge Trail', p, T)?.days === 3, 'same name within 3 km is the same trail');
// 8. Old days fade
const old = computeOffset([rep(400, 4, 1), rep(401, 4, 1), rep(402, 4, 1)], 1, null, p, T);
const fresh = computeOffset([rep(1, 4, 1), rep(2, 4, 1), rep(3, 4, 1)], 1, null, p, T);
ok(old.offset < fresh.offset / 3, `days over a year old count much less (${old.offset.toFixed(2)} vs ${fresh.offset.toFixed(2)} fresh)`);
// 9. Mixed misses averaging ~0 give no correction
const mixed = computeOffset([rep(1, 3, 2), rep(2, 1, 2), rep(3, 2, 2), rep(4, 2, 2.1)], 1, null, p, T);
ok(mixed.offset === 0, 'misses that cancel out give 0');

// 10. Through localStorage: add, note, trailOffset cache invalidates on change
clearReports();
for (let d = 1; d <= 3; d++) { addReport({ lat: p.lat, lon: p.lon, level: 3, t: T - d * DAY, way: 1 }); noteModel(T - d * DAY, 2); }
ok(near(trailOffset(1, null, p, T)?.offset ?? 0, 0.6, 0.02), 'trailOffset reads saved reports');
ok(trailsLearned() === 1, 'one trail learned');
addReport({ lat: p.lat, lon: p.lon, level: 4, t: T - 4 * DAY, way: 1 }); noteModel(T - 4 * DAY, 2);
ok((trailOffset(1, null, p, T)?.offset ?? 0) > 0.65, 'a new report updates the correction');
clearReports();
ok(trailOffset(1, null, p, T) === null, 'clearing reports clears the correction');

// 11. The model applies it on dirt, not on pavement or frozen ground, and keeps rawMean
const dirt = { susceptibility: 0.8, label: 'Dirt', known: true, paved: false };
const road = { susceptibility: 0.1, label: 'Asphalt', known: true, paved: true };
const a0 = prior({ surface: dirt, soil: null, wxSeries: null, time: T, slopePct: 5 });
const a1 = prior({ surface: dirt, soil: null, wxSeries: null, time: T, slopePct: 5, trail: { offset: 0.8, days: 4 } });
ok(near(a1.mean, a0.mean + 0.8) && near(a1.rawMean, a0.mean), `dirt prior moves by the offset (${a0.mean.toFixed(2)} → ${a1.mean.toFixed(2)})`);
ok(a1.reasons.some((r) => /4 days.*wetter/.test(r)), 'and says why: ' + a1.reasons.find((r) => /days/.test(r)));
const r1 = prior({ surface: road, soil: null, wxSeries: null, time: T, slopePct: 5, trail: { offset: 0.8, days: 4 } });
const r0 = prior({ surface: road, soil: null, wxSeries: null, time: T, slopePct: 5 });
ok(near(r1.mean, r0.mean), 'pavement ignores it');
const dry = prior({ surface: dirt, soil: null, wxSeries: null, time: T, slopePct: 5, trail: { offset: -1.5, days: 4 } });
ok(dry.mean >= 0, 'never below Firm');

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
