// Activities as a journal: a ride's day in words, from what was stored when it was ridden. Nothing here looks up or
// predicts anything, so an entry reads the same whenever it's opened.

import { ALL } from './model.js';
import { saidOn } from './check.js';

const r0 = (v) => Math.round(v);

/** The day's weather where the ride started, kept with the trip */
export function dayFrom(wxSeries, t, ctx = {}) {
  const w = wxSeries.at(t, undefined, ctx), h = wxSeries.hour(wxSeries.index(t));
  return { temp: r0(w.airTemp), code: h.code, cloud: r0(h.cloud), rain24: +w.rain24.toFixed(1), rain72: +w.rain72.toFixed(1), snow: +w.snowDepth.toFixed(2), frozen: !!(w.frozen || w.crust) };
}

/** WMO weather codes, as Open-Meteo sends them */
function sky({ code, cloud }) {
  if (code >= 95) return 'thunderstorms';
  if (code === 56 || code === 57 || code === 66 || code === 67) return 'freezing rain';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
  if (code >= 51 && code <= 82) return code < 60 ? 'drizzle' : 'rain';
  if (code === 45 || code === 48) return 'fog';
  return cloud < 25 ? 'clear' : cloud < 70 ? 'partly cloudy' : 'cloudy';
}

/** "9 °C, cloudy · 6 mm of rain in the day before", or '' for a ride with no weather stored */
export function dayText(day) {
  if (!day) return '';
  const rain = day.rain24 >= 1 ? `${r0(day.rain24)} mm of rain in the day before` : day.rain72 >= 1 ? `${r0(day.rain72)} mm of rain in the 3 days before` : 'dry for 3 days';
  return [`${day.temp} °C, ${sky(day)}`, rain, day.snow >= 0.01 && `${r0(day.snow * 100)} cm of snow`, day.frozen && 'frozen ground'].filter(Boolean).join(' · ');
}

/** "Mostly Tacky, some Road and Muddy": the ground that day, by distance */
export function groundText({ byLevel, dist, ice = 0 }) {
  const rows = byLevel.map((d, i) => ({ d, label: ALL[i].label })).filter((r) => r.d >= 0.05 * dist).sort((a, b) => b.d - a.d);
  if (!rows.length) return '';
  const [first, ...rest] = rows, few = rest.slice(0, 2).map((r) => r.label).join(' and ');
  return (rest.length ? (first.d >= 0.5 * dist ? 'Mostly ' : 'A mix: ') + first.label + (first.d >= 0.5 * dist ? `, some ${few}` : `, ${few}`) : `All ${first.label}`) + (ice >= 0.05 * dist ? ', icy in places' : '');
}

/** What you wrote: about the ride as a whole, then along it */
export const wordsOf = (trip) => [trip.text, ...saidOn(trip).map((s) => s.text)].filter(Boolean);
