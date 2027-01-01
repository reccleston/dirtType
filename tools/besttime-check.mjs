// Offline check of "When to go" (js/besttime.js): made-up weeks of weather on a made-up route.
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const { Series } = await import('../js/weather.js');
const { surfaceInfo } = await import('../js/osm.js');
const { bestTimes, sampleChunks, verdict } = await import('../js/besttime.js');

let bad = 0;
const ok = (what, yes, got = '') => { console.log(yes ? '✓' : '✗', what, yes ? '' : `(got ${got})`); if (!yes) bad++; };

const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
const H = 3600e3, t0 = +midnight - 6 * 24 * H, N = 13 * 24;
/** wet(day) 0..1: how wet the ground is that day (0 = today) · temp(day, hour) · rain(day, hour) mm */
function week({ wet = () => 0.1, temp = () => 15, rain = () => 0, hours = N }) {
  const each = (f) => Array.from({ length: hours }, (_, i) => f(Math.floor(i / 24) - 6, i % 24));
  const sun = (d, h) => Math.max(0, 600 * Math.sin(((h - 6) / 12) * Math.PI));
  const s = new Series(Array.from({ length: hours }, (_, i) => t0 + i * H), {
    precipitation: each(rain), soil_moisture_0_to_1cm: each((d) => 0.1 + 0.3 * wet(d)), soil_moisture_1_to_3cm: each((d) => 0.1 + 0.3 * wet(d)), soil_moisture_3_to_9cm: each((d) => 0.1 + 0.3 * wet(d)),
    soil_temperature_0cm: each(temp), soil_temperature_6cm: each(temp), temperature_2m: each(temp), et0_fao_evapotranspiration: each(() => 0.1), cloud_cover: each(() => 30), wind_speed_10m: each(() => 8),
    shortwave_radiation: each(sun), dew_point_2m: each((d, h) => temp(d, h) - 8), snowfall: each(() => 0), snow_depth: each(() => 0), weather_code: each(() => 0),
  }, 50);
  s.clim = { p2: 0.1, p98: 0.4 };
  return s;
}
const route = (wxSeries, n = 100) => Array.from({ length: n }, (_, i) => ({ d0: i * 100, d1: (i + 1) * 100, eta: i * 25, p: { lat: 10 + i * 0.001, lon: 10 }, surface: surfaceInfo({ highway: 'path', surface: 'dirt' }),
  soil: { clay: 25, sand: 35, silt: 40, hydgrp: 'C', texture: 'loam' }, wxSeries, slopePct: 2, ctx: { elevation: 50, shade: 0, canopy: 0 }, evidence: [], trailWay: null }));
const from = +midnight, duration = 2500;
const at = (r) => new Date(r.t).getHours();

{
  const rain = (d, h) => (d <= 1 && d >= 0 ? 2 : 0);
  const days = bestTimes(route(week({ wet: (d) => [0.95, 0.95, 0.8, 0.55, 0.15, 0.1, 0.1][d] ?? 0.9, rain })), { from, duration });
  ok('a day for each one the forecast covers', days.length === 7, days.length);
  const best = days.reduce((a, b) => (b.score < a.score - 0.02 ? b : a));
  ok('after two days of rain the best day is a dry one later in the week', best.day >= +midnight + 3.5 * 24 * H, new Date(best.t));
  ok('the wet day says so', /mud|Muddy|Rain/.test(verdict(days[0])) && verdict(best) === 'Good', verdict(days[0]) + ' / ' + verdict(best));
  ok('only daylight hours', days.every((d) => at(d) >= 6 && at(d) <= 17), days.map(at));
}
{
  const temp = (d, h) => (h < 11 ? -4 : 6);
  const days = bestTimes(route(week({ temp, wet: () => 0.3 })), { from, duration });
  ok('a frosty morning: leave after it thaws', days.every((d) => at(d) >= 10), days.map(at));
}
{
  const rain = (d, h) => (h < 12 ? 1.5 : 0);
  const days = bestTimes(route(week({ rain })), { from, duration });
  ok('rain until noon: leave in the afternoon', days.every((d) => at(d) >= 11), days.map(at));
}
{
  const late = bestTimes(route(week({})), { from: +midnight + 15 * H, duration: 4 * 3600 });
  ok('too late to finish today in daylight: said only if nothing else is left', late.length >= 6 && late.slice(1).every((d) => at(d) <= 14), late.map(at));
  ok('never a time gone by', late.every((d) => d.t >= +midnight + 15 * H));
  const short = bestTimes(route(week({ hours: 9 * 24 })), { from, duration });
  ok('weather saved with only 3 days: only those', short.length === 3, short.length);
  const gap = route(week({})); gap[40].wxSeries = null;
  ok('a small part without weather: still says', bestTimes(gap, { from, duration }).length === 7);
  for (let i = 0; i < 40; i++) gap[i].wxSeries = null;
  ok('a large part without weather: no advice', bestTimes(gap, { from, duration }).length === 0);
}
{
  for (const n of [1, 7, 40, 41, 200]) {
    const s = sampleChunks(route(null, n)), m = s.reduce((a, x) => a + x.m, 0);
    if (m !== n * 100 || s.length > 41) ok(`the sample stands for the whole route (${n} stretches)`, false, `${m} m in ${s.length}`);
  }
  const t = performance.now(); bestTimes(route(week({}), 200), { from, duration });
  const ms = performance.now() - t;
  ok(`a week for 200 stretches takes ${Math.round(ms)} ms`, ms < 1500);
}
process.exit(bad ? 1 : 0);
