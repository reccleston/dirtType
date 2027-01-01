// Offline check of the scorecard (js/scorecard.js): made-up answers after made-up rides.
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const { answersOf, score, words, range, ENOUGH } = await import('../js/scorecard.js');

let bad = 0;
const ok = (what, yes, got = '') => { console.log(yes ? '✓' : '✗', what, yes ? '' : `(got ${JSON.stringify(got)})`); if (!yes) bad++; };
const sure = (i, p = 0.6) => Array.from({ length: 6 }, (_, k) => (k === i ? p : (1 - p) / 5));
const ask = (expected, said, { why = 'random', icy = null, ice = false, p, plan = null, live = expected } = {}) =>
  ({ d0: 0, d1: 100, name: null, t: 1e12, why, answer: said, icy, live, pre: { d: sure(expected, p), ice }, plan: plan == null ? null : { d: sure(plan), ice } });
const rides = (asks) => asks.flatMap((a, i) => answersOf({ t0: i, check: { asks: [a] } }));
const times = (n, f) => Array.from({ length: n }, (_, i) => f(i));

ok('no rides: explains how it works', /No answers/.test(words(score([])).head));
ok('"not sure" and unanswered are left out', answersOf({ t0: 1, check: { asks: [ask(1, 'unsure'), ask(1, null)] } }).length === 0);
ok('a ride without questions', answersOf({ t0: 1 }).length === 0);
ok('the plan made before the ride is what\'s checked, when there was one', rides([ask(1, 3, { plan: 3 })])[0].best === 3);

let s = score(rides([...times(8, () => ask(1, 1)), ...times(4, () => ask(1, 2)), ...times(9, () => ask(3, 0, { why: 'unsure' }))]));
ok('only random stretches count', s.n === 12 && s.right === 8 && s.near === 12 && s.hardN === 9 && s.hard === 0, s);
ok('says it expected the dirt drier', /drier/.test(words(s).lines.join()), words(s).lines);
ok('always guessing the usual ground does as well: says so', /No better/.test(words(s).lines.join()), words(s).lines);

s = score(rides(times(24, (i) => ask(i % 4, i % 4))));
ok('right on changing ground beats guessing', s.right === 24 && s.plain < 12 && /Better/.test(words(s).lines.join()), s.plain);
ok('right more often than it claims', /more often/.test(words(s).lines.join()));
s = score(rides(times(20, (i) => ask(i % 4, (i * 7 + 1) % 4, { p: 0.9 }))));
ok('sure and wrong: too sure of itself', /too sure/.test(words(s).lines.join()), words(s).lines);

s = score(rides(times(ENOUGH - 1, () => ask(1, 1))));
ok('few answers: no percentage', !/%/.test(words(s).head) && /Too few/.test(words(s).lines[0]), words(s));
ok('road for dirt is never "one step off"', score(rides([ask(5, 4)])).near === 0 && score(rides([ask(5, 5)])).near === 1);
s = score(rides([ask(1, 1, { icy: true, ice: true }), ask(1, 1, { icy: true }), ask(1, 1, { icy: false, ice: true }), ask(1, 1, { icy: false }), ask(1, 1)]));
ok('ice: there, missed and false alarms', s.ice.n === 4 && s.ice.hit === 1 && s.ice.missed === 1 && s.ice.falseAlarm === 1, s.ice);
const [lo, hi] = range(7, 10);
ok('7 of 10 could be 40 to 89%', Math.abs(lo - 0.397) < 0.01 && Math.abs(hi - 0.892) < 0.01, [lo, hi]);
process.exit(bad ? 1 : 0);
