// When to go: the whole route, scored for every daylight hour the forecast covers, and the best hour of each day.
// It runs the same model as the rest of the route panel on the weather already downloaded, so nothing is asked from any server.

import { evaluate } from './assess.js';
import { hasHazard, ROAD_INDEX, ALL } from './model.js';

const HOUR = 3600e3;
const SAMPLES = 40; // stretches checked per hour: enough for the shares, and a week takes well under a second

/** About n stretches spread along the route, each standing for its neighbours: [{ c, m }] (m: metres it stands for) */
export function sampleChunks(chunks, n = SAMPLES) {
  const step = Math.max(1, chunks.length / n), out = [];
  for (let k = 0; k * step < chunks.length - 1e-9; k++) {
    const part = chunks.slice(Math.floor(k * step), Math.max(Math.floor(k * step) + 1, Math.floor((k + 1) * step)));
    out.push({ c: part[part.length >> 1], m: part.reduce((s, c) => s + c.d1 - c.d0, 0) });
  }
  return out;
}

/**
 * How the route is if you leave at t: { score, byLevel (metres per ground), ice (metres), length, rain (mm while you're out) }.
 * score, 0 best: metres of trouble per metre of route. Ice counts most, then sloppy, muddy, soft (as when routes are
 * compared), plus a little for what the model isn't sure of and for riding in the rain.
 */
export function rateAt(samples, t, duration) {
  const byLevel = new Array(ALL.length).fill(0);
  let ice = 0, unsure = 0, length = 0;
  for (const { c, m } of samples) {
    const s = evaluate(c, t + (c.eta || 0) * 1000).summary;
    byLevel[s.best] += m;
    length += m;
    if (hasHazard(s.hazard)) ice += m;
    // Close to muddy counts as partly muddy, so an hour just under the line doesn't look perfect
    if (s.best !== ROAD_INDEX && s.best < 3) unsure += m * ((s.dist?.[3] ?? 0) + (s.dist?.[4] ?? 0));
  }
  const wx = samples[samples.length >> 1]?.c.wxSeries;
  const rain = wx ? wx.rainBetween(t + 1, t + Math.max(duration, 3600) * 1000) : 0;
  const score = (ice * 4 + byLevel[4] * 3 + byLevel[3] * 2 + byLevel[2] * 0.5 + unsure) / Math.max(1, length) + Math.min(1, rain / 4) * 0.5;
  return { score, byLevel, ice, length, rain };
}

/**
 * The best hour to leave on each day from `from` on, oldest first: [{ day, t, hours (that rate about the same), ...rateAt }].
 * Only hours you'd start and, when the route fits in a day, finish in daylight. Days the forecast doesn't cover are left out.
 */
export function bestTimes(chunks, { from = Date.now(), duration = 0, days = 7 } = {}) {
  // A stretch without weather rates the same every day, so leave those out; with too many of them there's no honest comparison
  const all = chunks.length;
  chunks = chunks.filter((c) => c.wxSeries);
  if (!all || chunks.length < 0.7 * all) return [];
  const wx = chunks.map((c) => c.wxSeries);
  const end = Math.min(...wx.map((w) => w.end));
  const mid = wx[wx.length >> 1];
  const light = (t) => mid.hour(mid.index(t)).sw >= 20;
  const samples = sampleChunks(chunks), out = [];
  const midnight = new Date(from); midnight.setHours(0, 0, 0, 0);
  for (let d = 0; d < days; d++) {
    const day = new Date(midnight); day.setDate(day.getDate() + d); // by the calendar, so a clock change doesn't shift it
    const next = new Date(day); next.setDate(next.getDate() + 1);
    const hours = [];
    for (let t = +day; t < +next; t += HOUR) {
      if (t < from || t + duration * 1000 > end || !light(t)) continue;
      hours.push({ t, done: light(t + duration * 1000) && t + duration * 1000 < +next });
    }
    const fits = hours.some((h) => h.done) ? hours.filter((h) => h.done) : hours;
    if (!fits.length) continue;
    const rated = fits.map((h) => ({ t: h.t, ...rateAt(samples, h.t, duration) }));
    let best = rated[0];
    for (const r of rated) if (r.score < best.score - 0.02) best = r;
    // The run of hours around it that are about as good
    const i = rated.indexOf(best), same = (r) => r && r.score <= best.score + 0.08;
    let b = i; while (same(rated[b + 1]) && rated[b + 1].t - rated[b].t === HOUR) b++;
    out.push({ day: +day, ...best, until: rated[b].t });
  }
  return out;
}

/** In a word, for the score of a day */
export function verdict(r) {
  const share = (m) => m / Math.max(1, r.length);
  if (share(r.ice) >= 0.1) return 'Icy';
  const mud = share(r.byLevel[3] + r.byLevel[4]);
  if (mud >= 0.35) return 'Muddy';
  if (mud >= 0.1) return 'Mud';
  if (r.rain >= 2) return 'Rain';
  if (share(r.byLevel[2]) >= 0.35) return 'Soft';
  return 'Good';
}
