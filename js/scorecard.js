// How good are the predictions? The app's own answer, from your rides: what it expected at a stretch against what you
// said the ground was, before you were shown what it expected (js/check.js). Worked out on this phone, sent nowhere.
//
// The score uses only the stretch picked at random on each ride. The other questions go to the spots the app was least
// sure of, or where Vibe disagreed, so they'd make it look worse than it is; they're counted apart.

import { ALL, ROAD_INDEX, summarize } from './model.js';
import { lockedAt } from './check.js';

export const ENOUGH = 10; // random answers before a percentage means much

/** Every answered question of one ride: { ride, d, name, t, random, said, icy, best, sure (0..1), ice, live } */
export function answersOf(trip) {
  return (trip.check?.asks ?? []).filter((a) => typeof a.answer === 'number').flatMap((a) => {
    const l = lockedAt(a);
    if (!l) return [];
    return [{ ride: trip.t0, d: (a.d0 + a.d1) / 2, name: a.name || null, t: a.t, random: a.why === 'random', said: a.answer, icy: a.icy ?? null,
      best: l.summary.best, sure: l.summary.confidence, ice: !!l.ice, live: a.live ?? null }];
  });
}

/** 95% range for k out of n (Wilson): wide when there are few */
export function range(k, n) {
  if (!n) return [0, 1];
  const z = 1.96, p = k / n, m = 1 + (z * z) / n, c = p + (z * z) / (2 * n), s = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [Math.max(0, (c - s) / m), Math.min(1, (c + s) / m)];
}

const road = (i) => i === ROAD_INDEX;
/** Off by how many steps on firm … sloppy; null when one of them is pavement and the other isn't */
export const stepsOff = (a) => (road(a.best) !== road(a.said) ? null : road(a.said) ? 0 : a.best - a.said);

export function score(answers) {
  const r = answers.filter((a) => a.random), n = r.length;
  const count = (f, of = r) => of.filter(f).length;
  const right = count((a) => a.best === a.said);
  const near = count((a) => { const s = stepsOff(a); return s != null && Math.abs(s) <= 1; });
  const dirt = r.filter((a) => !road(a.said) && !road(a.best));
  // The bar to beat: always guessing what you answer most on your other rides, without looking at any weather
  const plain = count((a) => {
    const other = new Array(ALL.length).fill(0);
    for (const b of r) if (b !== a) other[b.said]++;
    return other.indexOf(Math.max(...other)) === a.said;
  });
  const ice = answers.filter((a) => a.icy != null);
  return {
    n, right, near, range: range(right, n), plain,
    sure: n ? r.reduce((s, a) => s + a.sure, 0) / n : null, // what the app's own confidence said it would get right
    lean: dirt.length >= 5 ? dirt.reduce((s, a) => s + stepsOff(a), 0) / dirt.length : null, // + = expected it wetter than it was
    live: count((a) => a.live === a.said, r.filter((a) => a.live != null)), liveN: count((a) => a.live != null),
    hard: count((a) => a.best === a.said, answers.filter((a) => !a.random)), hardN: answers.length - n,
    ice: { n: ice.length, hit: count((a) => a.icy && a.ice, ice), missed: count((a) => a.icy && !a.ice, ice), falseAlarm: count((a) => !a.icy && a.ice, ice) },
    misses: answers.filter((a) => a.best !== a.said).sort((a, b) => b.t - a.t).slice(0, 6),
  };
}

const pct = (k, n) => `${Math.round((k / n) * 100)}%`;
/** The card in words: { head, lines: [] } */
export function words(s) {
  if (!s.n && !s.hardN) return { head: 'No answers yet', lines: ['After you record and save a ride, dirtType asks about two or three stretches before it shows what it expected. Those answers are checked here.'] };
  const head = s.n < ENOUGH ? `${s.right} of ${s.n} right so far` : `${pct(s.right, s.n)} right`;
  const lines = [];
  if (s.n < ENOUGH) lines.push(`Too few to judge: a fair percentage needs about ${ENOUGH} rides with an answer, and you have ${s.n}.`);
  else {
    lines.push(`From ${s.n} stretches picked at random. With that many, the real figure is somewhere from ${pct(s.range[0], 1)} to ${pct(s.range[1], 1)}.`);
    lines.push(`${pct(s.near, s.n)} right or one step off, such as Tacky for Soft.`);
    lines.push(s.right > s.plain ? `Better than always guessing your usual ground (${pct(s.plain, s.n)}).` : `No better than always guessing your usual ground (${pct(s.plain, s.n)}), so the weather and map aren't helping yet.`);
    if (s.sure - s.right / s.n > 0.15) lines.push(`It's too sure of itself: it claimed ${pct(s.sure, 1)} on average.`);
    else if (s.right / s.n - s.sure > 0.15) lines.push(`It's right more often than it claims (${pct(s.sure, 1)} on average).`);
    if (s.lean != null) lines.push(Math.abs(s.lean) < 0.3 ? 'No lean towards too wet or too dry.' : `It expects the dirt ${s.lean > 0 ? 'wetter' : 'drier'} than you find it, by about ${Math.abs(s.lean).toFixed(1)} of a step.`);
    if (s.liveN >= ENOUGH) lines.push(`On the spot, with Vibe and your reports: ${pct(s.live, s.liveN)} right.`);
  }
  if (s.hardN) lines.push(`Spots it was unsure of or where Vibe disagreed: ${s.hard} of ${s.hardN} right. Not in the score, because they're picked for being hard.`);
  if (s.ice.hit + s.ice.missed + s.ice.falseAlarm) lines.push(`Ice: ${s.ice.hit} warned and there, ${s.ice.missed} missed, ${s.ice.falseAlarm} warned but not there.`);
  return { head, lines };
}
