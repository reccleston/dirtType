// Offline check of the distance while recording (js/tracker.js Odometer): made-up rides with GPS wobble.
import { Odometer } from '../js/tracker.js';
import { haversine } from '../js/geo.js';

let bad = 0;
const check = (what, got, want, pct, m = 0) => {
  const ok = Math.abs(got - want) <= Math.max(m, (want * pct) / 100);
  console.log(`${ok ? '✓' : '✗'} ${what}: ${Math.round(got)} m, really ${Math.round(want)} m`);
  if (!ok) bad++;
};

/** legs: [[seconds, m/s], …] · sd: wobble in metres · measured: does the phone give GPS's own speed? · every: seconds between fixes */
function ride(legs, { sd = 3, measured = true, every = 1, seed = 7, stuck = false } = {}) {
  let s = seed;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const g = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
  const od = new Odometer(), rho = 0.9 ** every, k = Math.sqrt(1 - rho * rho);
  let ex = 0, ey = 0, x = 0, y = 0, t = 0, sum = 0, old = 0, prev = null, real = 0;
  for (const [secs, v] of legs) for (let i = 0; i < secs; i += every) {
    const turn = Math.sin(t / 20); // a winding trail
    x += v * every * Math.cos(turn); y += v * every * Math.sin(turn); real += v * every; t += every;
    ex = rho * ex + k * sd * g(); ey = rho * ey + k * sd * g();
    const fix = { lat: 10 + (y + ey) / 111320, lon: 10 + (x + ex) / (111320 * Math.cos(Math.PI / 18)), accuracy: sd * 2, t: t * 1000 };
    if (measured) fix.measured = stuck ? 0 : Math.max(0, v + (v ? 0.3 : 0.15) * g());
    sum += od.add(fix);
    if (prev) old += haversine(prev, fix);
    prev = fix;
  }
  return { sum, real, old };
}
const run = (what, legs, pct, m, opts) => { const r = ride(legs, opts); check(what, r.sum, r.real, pct, m); return r; };

run('a ride', [[600, 5]], 3);
run('a ride with a 10 min stop', [[300, 5], [600, 0], [300, 5]], 3);
run('a slow climb under trees', [[600, 1]], 8, 0, { sd: 5 });
const still = run('20 min standing still', [[1200, 0]], 0, 40, { sd: 5 });
console.log(`  (adding up every step would give ${Math.round(still.old)} m)`);
run('no GPS speed: a ride', [[600, 5]], 8, 0, { measured: false });
run('no GPS speed: a hike', [[900, 1.3]], 20, 0, { measured: false });
run('no GPS speed: a fix every 5 s', [[600, 5]], 8, 0, { measured: false, every: 5 });
run('a phone that says "0 m/s" while you move', [[600, 5]], 8, 0, { stuck: true });
{
  const od = new Odometer(), at = (lat, t) => ({ lat, lon: 0, t, accuracy: 5 });
  od.add(at(0, 0));
  check('a GPS jump of 2 km', od.add(at(0.018, 1000)), 0, 0);
  check('...and it carries on from there', od.add(at(0.0182, 2000)), 22, 5);
  od.drop();
  check('a stretch that wasn\'t recorded', od.add(at(0.0192, 9e5)), 0, 0);
}
process.exit(bad ? 1 : 0);
