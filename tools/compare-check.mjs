// Offline check of comparing one route over several rides (js/compare.js). Made-up rides on open sea, no network.
// Run: node tools/compare-check.mjs

import { spots, match, sameRoute, changedMost, STEP } from '../js/compare.js';
import { ROAD_INDEX } from '../js/model.js';

let failed = 0;
const check = (name, ok, got = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : `  got ${JSON.stringify(got)}`}`); if (!ok) failed++; };
const M = 1 / 111195, DAY = 864e5; // degrees per meter near the equator
/** A ride 5 m at a time from a to b meters north, `off` meters east; ground(m) → level. GPS wobble of a few meters. */
function ride(day, a, b, ground, { off = 0, savedId = null, t0 = day * DAY, turn = false, check, marks } = {}) {
  const legs = turn ? [[a, b], [b, a]] : [[a, b]], pts = [];
  for (const [from, to] of legs) for (let k = 0; k <= Math.abs(to - from) / 5; k++) {
    const m = from + Math.sign(to - from) * k * 5, i = pts.length;
    pts.push({ lat: (m + 3 * Math.sin(i + day)) * M, lon: (off + 5 * Math.cos(i * 1.7 + day)) * M, t: t0 + i * 1000, d: i * 5, best: ground(m), ice: false, name: m < 1000 ? 'Test Trail' : 'Fern Path' });
  }
  const la = pts.map((p) => p.lat), lo = pts.map((p) => p.lon);
  return { trip: { t0, pts, savedId, check, marks }, line: { id: t0, t0, box: [Math.min(...la), Math.min(...lo), Math.max(...la), Math.max(...lo)] } };
}
const find = (open, all) => { let loads = 0; return sameRoute(open.trip, all.map((r) => r.line).sort((a, b) => b.t0 - a.t0), async (id) => { loads++; return all.find((r) => r.line.id === id)?.trip; }).then((f) => ({ f, loads })); };
const ids = (f) => f?.rides.map((r) => r.id / DAY);

const dry = () => 0, wetEnd = (m) => (m > 1400 ? 3 : 1);
const now = ride(30, 0, 2000, wetEnd);
const s = spots(now.trip);
check('a spot every 25 m', s.length === 80 && s[0].d === STEP / 2 && s.every((p) => p.best != null), s.length);

const before = ride(10, 0, 2000, dry), back = ride(12, 2000, 0, dry), laps = ride(14, 0, 2000, dry, { turn: true });
const part = ride(16, 0, 1200, dry), beyond = ride(18, 0, 4000, dry), beside = ride(20, 0, 2000, dry, { off: 80 }), far = ride(22, 9000, 11000, dry);
let { f, loads } = await find(now, [now, before, back, laps, part, beyond, beside, far]);
check('finds it ridden the same way, the other way, and there and back; newest first', String(ids(f)) === '30,14,12,10', ids(f));
check('leaves out half of it, twice its length, a parallel trail and somewhere else', !ids(f).some((d) => [16, 18, 20, 22].includes(d)));
check("rides beside it or somewhere else aren't even opened", loads === 5, loads);
check('ridden the other way, the bars still line up', f.rides[2].spots.every((q, i) => q && Math.abs(q.lat - f.ref[i].lat) / M < 30));
check('no other ride: nothing to compare', (await find(now, [now, far])).f === null);

const saved = ride(30, 0, 2000, dry, { savedId: 7 }), cut = ride(16, 0, 1200, dry, { savedId: 7 });
({ f } = await find(saved, [saved, cut]));
check('a shortened ride of the same saved route counts, with the rest left empty', f?.rides[1].spots.slice(0, 46).every(Boolean) && f.rides[1].spots.slice(52).every((q) => q === null), f?.rides[1].spots.map((q) => !!q));
check('two rides without a saved route are not "the same saved route"', (await find(now, [now, part])).f === null);

const many = Array.from({ length: 20 }, (_, i) => ride(i + 1, 0, 2000, dry));
({ f } = await find(many[0], many));
check('twelve at most, always with the open one, and it says there are more', f.rides.length === 12 && f.more && f.rides[11].id === many[0].trip.t0, ids(f));

({ f } = await find(now, [now, before]));
let c = changedMost(f);
check('names where it changed most, and when', c && c.name === 'Fern Path' && Math.abs(c.i0 * STEP - 1400) <= 25 && c.i1 === 79 && c.dry.best === 0 && c.dry.t0 === 10 * DAY && c.wet.best === 3 && c.wet.t0 === 30 * DAY, c);
({ f } = await find(before, [before, back]));
check('the same ground twice: no change to name', changedMost(f) === null);
const blip = ride(11, 0, 2000, (m) => (m > 500 && m < 550 ? 4 : 0));
({ f } = await find(before, [before, blip]));
check('50 m of something else is not called a change', changedMost(f) === null, changedMost(f));
const paved = ride(11, 0, 2000, () => ROAD_INDEX);
({ f } = await find(before, [before, paved]));
check("pavement isn't compared with dirt", changedMost(f) === null);

const talk = ride(12, 2000, 0, dry, { check: { asks: [{ d0: 200, d1: 300, answer: 3, icy: false }] }, marks: [{ d: 1000, level: 'icy' }, { d: 1500, level: null, text: 'a note' }] });
({ f } = await find(now, [now, talk]));
const said = f.rides[1].said;
check('what you said lands on the right spot, also when ridden the other way', said.length === 2 && said[0].level === 3 && Math.abs(said[0].mid * STEP - 1750) <= 50 && said[1].icy && Math.abs(said[1].mid * STEP - 1000) <= 50, said);

const gap = ride(13, 0, 2000, dry); gap.trip.pts.splice(150, 51); gap.trip.pts[150].gap = true;
({ f } = await find(now, [now, gap]));
check('a stretch that was not recorded stays empty', f && f.rides[1].spots[35] === null && f.rides[1].spots[20] && f.rides[1].spots[60], f && f.rides[1].spots.map((q) => +!!q).join(''));
check('nothing near: no match', match(s, spots(far.trip)).every((q) => q === null));

const long = Array.from({ length: 5 }, (_, i) => ride(i + 1, 0, 60000, dry)), t = performance.now();
await find(long[0], long);
check('five 60 km rides in under 2 s', performance.now() - t < 2000, performance.now() - t);

console.log(failed ? `${failed} failed` : 'All good');
process.exit(failed ? 1 : 0);
