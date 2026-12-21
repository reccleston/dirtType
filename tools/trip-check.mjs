// Offline check of the ride kept on the phone while it records (js/trip.js): saving in blocks, reading back, GPX gaps.
// node tools/trip-check.mjs

import { isDeepStrictEqual } from 'node:util';
import { newTrip, tripRecords, readTrip, tripGpx } from '../js/trip.js';

let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'ok   ' : 'FAIL ') + msg); if (!cond) fails++; };

const T = Date.UTC(2026, 11, 20, 18);
const pt = (i, extra = {}) => ({ lat: 40 + i / 20000, lon: -100, ele: i % 2 ? 100 : null, t: T + i * 1000, best: i % 6, ice: false, c: 0.8, d: i * 5, ...extra }); // made-up spot
const store = new Map();
const save = (trip, from) => { for (const [k, v] of tripRecords(trip, from)) store.set(k, structuredClone(v)); };
const read = () => readTrip(async (k) => store.get(k) ?? null);

ok(await read() === null, 'nothing stored: no trip');

const trip = newTrip(6, T);
save(trip, 0);
ok((await read()).pts.length === 0, 'a ride with no points yet comes back');

// Saved a bit at a time, as during a ride, including saves that land on a block's edge
let from = 0;
for (const upTo of [1, 150, 200, 201, 399, 400, 1033]) {
  while (trip.pts.length < upTo) trip.pts.push(pt(trip.pts.length, trip.pts.length === 500 ? { gap: true } : {}));
  trip.dist = upTo * 5;
  save(trip, from); from = upTo;
  const back = await read();
  ok(isDeepStrictEqual(back, trip), `${upTo} points come back the same`);
}
ok(tripRecords(trip, 1030).length === 2, 'a later save rewrites only the newest block of points');

store.delete('trip:3');
ok((await read()).pts.length === 600, 'a missing block keeps everything before it');

const gpx = tripGpx(trip, () => 'Firm <1 & dry');
ok(gpx.match(/<trkpt /g).length === 1033, 'GPX has every point');
ok(gpx.match(/<trkseg>/g).length === 2 && gpx.match(/<\/trkseg>/g).length === 2, 'GPX starts a new segment after a gap');
ok(gpx.includes('Firm &lt;1 &amp; dry'), 'GPX text is escaped');

console.log(fails ? `${fails} failed` : 'All good');
process.exit(fails ? 1 : 0);
