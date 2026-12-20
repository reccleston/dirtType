// Open-Meteo hourly weather, soil moisture and road-relevant fields, cached on a ~5 km grid.
// The grid cell has one elevation. Temperatures are corrected to the real point's elevation
// (about 6.5 °C colder per 1000 m higher), so a pass can freeze while the valley stays wet.

import { idbGet, idbSet } from './store.js';

const GRID = 0.05;
const LAPSE = 0.0065; // °C per meter
const FRESH = 3600e3; // live weather is reused for an hour (it's hourly data), on this device across visits
const STALE_OK = 24 * 3600e3; // if Open-Meteo refuses (e.g. 429), day-old data beats none
const STALE_FORECAST = 60 * 3600e3; // ...and a saved forecast that still covers the next few hours is fine for 2.5 days (saved for a ride with no signal)
const cache = new Map(); // key -> { t, job }
// After Open-Meteo says "too many requests", don't ask again for a minute: fail fast so the estimate
// goes ahead without weather (it says so and widens its spread) instead of every check waiting ~30 s.
let blockedUntil = 0;
const VARS = [
  'precipitation', 'soil_moisture_0_to_1cm', 'soil_moisture_1_to_3cm',
  'soil_temperature_0cm', 'soil_temperature_6cm', 'temperature_2m', 'et0_fao_evapotranspiration',
  'cloud_cover', 'wind_speed_10m', 'shortwave_radiation', 'dew_point_2m',
  'snowfall', 'snow_depth', 'weather_code',
].join(',');

const ymd = (d) => d.toISOString().slice(0, 10);

/** asOf: Date for a past "what would it have said" view, or null for now. */
export function getWeather(p, asOf = null) {
  const gy = Math.round(p.lat / GRID) * GRID;
  const gx = Math.round(p.lon / GRID) * GRID;
  const day = asOf ? ymd(asOf) : 'live';
  const key = `${gy.toFixed(2)}:${gx.toFixed(2)}:${day}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < FRESH) return hit.job;
  const job = loadSeries(key, gy, gx, asOf).catch((e) => { cache.delete(key); throw e; });
  cache.set(key, { t: Date.now(), job });
  return job;
}

const toSeries = (j) => new Series(j.hourly.time.map((t) => Date.parse(t + 'Z')), j.hourly, j.elevation);

/** Device cache first (IndexedDB), then the network; fall back to older saved data if the network says no. */
async function loadSeries(key, lat, lon, asOf) {
  const saved = await idbGet('wx:' + key).catch(() => null);
  // A past day that ended more than 3 days ago won't change any more; live data is good for an hour.
  const settled = asOf && Date.now() - asOf > 5 * 864e5;
  if (saved && (settled || Date.now() - saved.t < FRESH)) return toSeries(saved.d);
  try {
    const d = await fetchSeries(lat, lon, asOf);
    idbSet('wx:' + key, { t: Date.now(), d }).catch(() => {});
    return toSeries(d);
  } catch (e) {
    const covers = saved && Date.parse(saved.d.hourly.time.at(-1) + 'Z') > Date.now() + 6 * 3600e3;
    if (saved && (Date.now() - saved.t < STALE_OK || (covers && Date.now() - saved.t < STALE_FORECAST))) {
      console.warn('weather: using saved data from', new Date(saved.t).toLocaleTimeString(), e);
      const mem = cache.get(key);
      if (mem) mem.t = Date.now() - FRESH + 5 * 60e3; // try the network again in 5 min
      return toSeries(saved.d);
    }
    throw e;
  }
}

/** Grid cells (live weather) covering a box, as { key, lat, lon }. */
export function weatherCells(s, w, n, e) {
  const out = [];
  for (let y = Math.round(s / GRID); y <= Math.round(n / GRID); y++) {
    for (let x = Math.round(w / GRID); x <= Math.round(e / GRID); x++) {
      const gy = y * GRID, gx = x * GRID;
      out.push({ key: `${gy.toFixed(2)}:${gx.toFixed(2)}:live`, lat: gy, lon: gx });
    }
  }
  return out;
}

/**
 * Save live weather for many grid cells, asking Open-Meteo for up to 20 at a time in one request (kinder than
 * one request each). Cells saved in the last hour are skipped. Returns how many cells are now saved.
 */
export async function prefetchWeather(cells) {
  const todo = [];
  let have = 0;
  for (const c of cells) {
    const saved = await idbGet('wx:' + c.key).catch(() => null);
    if (saved && Date.now() - saved.t < FRESH) have++; else todo.push(c);
  }
  for (let i = 0; i < todo.length; i += 20) {
    const part = todo.slice(i, i + 20);
    const u = new URL('https://api.open-meteo.com/v1/forecast');
    u.searchParams.set('latitude', part.map((c) => c.lat.toFixed(3)).join(','));
    u.searchParams.set('longitude', part.map((c) => c.lon.toFixed(3)).join(','));
    u.searchParams.set('hourly', VARS);
    u.searchParams.set('timezone', 'GMT');
    u.searchParams.set('past_days', '6');
    u.searchParams.set('forecast_days', '3');
    if (Date.now() < blockedUntil) throw new Error('the weather service is busy; try again in a minute');
    const res = await fetch(u);
    if (res.status === 429) { blockedUntil = Date.now() + 60e3; throw new Error('the weather service is busy; try again in a minute'); }
    if (!res.ok) throw new Error(`weather ${res.status}`);
    let j = await res.json();
    if (!Array.isArray(j)) j = [j]; // one location comes back as an object
    part.forEach((c, k) => {
      if (!j[k]?.hourly) return;
      const d = { hourly: j[k].hourly, elevation: j[k].elevation };
      idbSet('wx:' + c.key, { t: Date.now(), d }).catch(() => {});
      cache.set(c.key, { t: Date.now(), job: Promise.resolve(toSeries(d)) });
      have++;
    });
    if (i + 20 < todo.length) await new Promise((r) => setTimeout(r, 1500));
  }
  return have;
}

async function fetchSeries(lat, lon, asOf) {
  const u = new URL('https://api.open-meteo.com/v1/forecast');
  u.searchParams.set('latitude', lat.toFixed(3));
  u.searchParams.set('longitude', lon.toFixed(3));
  u.searchParams.set('hourly', VARS);
  u.searchParams.set('timezone', 'GMT');
  if (asOf) {
    u.searchParams.set('start_date', ymd(new Date(asOf - 6 * 864e5)));
    u.searchParams.set('end_date', ymd(new Date(+asOf + 2 * 864e5)));
  } else {
    u.searchParams.set('past_days', '6');
    u.searchParams.set('forecast_days', '3');
  }
  if (Date.now() < blockedUntil) throw new Error('Open-Meteo: rate limited, waiting');
  let res = await fetch(u);
  if (res.status === 429) { // one short retry (per-minute limits clear quickly), then back off for a minute
    await new Promise((r) => setTimeout(r, 2000));
    res = await fetch(u);
    if (res.status === 429) blockedUntil = Date.now() + 60e3;
  }
  if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
  const j = await res.json();
  return { hourly: j.hourly, elevation: j.elevation }; // keep only what's used, for the device cache
}

export class Series {
  constructor(times, h, gridElevation) {
    this.times = times;
    this.gridElevation = gridElevation ?? null;
    this.precip = h.precipitation;
    this.sm0 = h.soil_moisture_0_to_1cm;
    this.sm1 = h.soil_moisture_1_to_3cm;
    this.soilT = h.soil_temperature_0cm;
    this.soilT6 = h.soil_temperature_6cm ?? null; // missing in weather saved before v40
    this.airT = h.temperature_2m;
    this.et0 = h.et0_fao_evapotranspiration;
    this.cloud = h.cloud_cover;
    this.wind = h.wind_speed_10m;
    this.sw = h.shortwave_radiation;
    this.dew = h.dew_point_2m;
    this.snowfall = h.snowfall;
    this.snowDepth = h.snow_depth;
    this.code = h.weather_code;
  }

  get start() { return this.times[0]; }
  get end() { return this.times[this.times.length - 1]; }

  /** Temperature correction (°C) for a point at `elevation` meters */
  tempOffset(elevation) {
    if (elevation == null || this.gridElevation == null) return 0;
    return -LAPSE * (elevation - this.gridElevation);
  }

  /** Total rain (mm) between two times */
  rainBetween(t0, t1) {
    let s = 0;
    for (let k = 0; k < this.times.length; k++) {
      if (this.times[k] >= t0 && this.times[k] <= t1) s += this.precip[k] ?? 0;
    }
    return s;
  }

  index(t) {
    let i = this.times.findIndex((x) => x > t) - 1;
    if (i < 0) i = this.times[0] > t ? 0 : this.times.length - 1;
    return i;
  }

  /** Raw values for one hour, corrected for elevation */
  hour(i, elevation = null) {
    const dT = this.tempOffset(elevation);
    return {
      t: this.times[i],
      airT: (this.airT[i] ?? 5) + dT,
      soilT: (this.soilT[i] ?? 5) + dT,
      dew: (this.dew[i] ?? 0) + dT * 0.6, // dew point falls more slowly with height
      precip: this.precip[i] ?? 0,
      snowfall: this.snowfall[i] ?? 0,
      snowDepth: this.snowDepth[i] ?? 0,
      cloud: this.cloud[i] ?? 50,
      wind: this.wind[i] ?? 5,
      sw: this.sw[i] ?? 0,
      code: this.code[i] ?? 0,
    };
  }

  /**
   * Summary at time t (ms). tauHours sets how fast past rain stops mattering,
   * which depends on how well the soil drains. ctx: { elevation, shade (0..1, north-facing), canopy (0..1, tree cover) }
   */
  at(t, tauHours = 36, ctx = {}) {
    const i = this.index(t);
    const dT = this.tempOffset(ctx.elevation);
    const shadeCold = (ctx.shade || 0) * 1.5; // shaded ground stays colder
    const sum = (arr, from, to) => {
      let s = 0;
      for (let k = Math.max(0, from); k <= Math.min(arr.length - 1, to); k++) s += arr[k] ?? 0;
      return s;
    };
    // Antecedent precipitation index: older rain counts less, and drying (ET) speeds that up.
    // Trees catch some rain before it reaches the ground (most of a light shower, little of a downpour),
    // and block the sun and wind that dry it.
    const canopy = ctx.canopy || 0;
    const block = 1 - (1 - (ctx.shade || 0)) * (1 - 0.85 * canopy);
    let api = 0;
    for (let k = i, age = 0; k >= 0 && age < 144; k--, age++) {
      const p = this.precip[k] ?? 0;
      const caught = Math.min(p, canopy * 0.5); // up to ~0.5 mm an hour held in the leaves
      api += (p - caught) * Math.exp(-age / tauHours);
    }
    const et24 = sum(this.et0, i - 23, i);
    api = Math.max(0, api - et24 * 0.5 * (1 - block * 0.6));

    // Frozen ground goes by the soil 6 cm down; the 0 cm value says whether the top is frozen. Checked against
    // NOAA soil stations (tools/soil-check.mjs --ideas): the 0 cm value alone called "frozen ground" when the soil
    // at 5 cm wasn't frozen 76% of the time (it was a frozen surface); 6 cm got that to 62%, catching as many.
    // A frozen top over unfrozen soil is a crust: the stations' skin temperature was ≤ 0 °C in 94% of those calls.
    const soilAt = (k) => (this.soilT[k] ?? 5) + dT - shadeCold;
    const deepAt = (k) => (this.soilT6?.[k] != null ? this.soilT6[k] + dT - shadeCold * 0.5 : soilAt(k));
    const soilNow = soilAt(i), deepNow = deepAt(i);
    let wasFrozen = false;
    for (let k = Math.max(0, i - 18); k < i; k++) if (soilAt(k) <= -0.5) wasFrozen = true;
    const topFrozen = soilNow <= -0.5;
    const deepFrozen = deepNow <= -0.5;
    const frozenNow = deepFrozen; // 6 cm alone catches more frozen hours than "top and 6 cm" (77% vs 70%)
    return {
      time: this.times[i],
      rain1h: this.precip[i] ?? 0,
      rain24: sum(this.precip, i - 23, i),
      rain72: sum(this.precip, i - 71, i),
      rainNext3h: sum(this.precip, i + 1, i + 3),
      rainNext24h: sum(this.precip, i + 1, i + 24),
      api,
      sm0: this.sm0[i],
      sm1: this.sm1[i],
      soilTemp: soilNow,
      soilTemp6: deepNow,
      airTemp: (this.airT[i] ?? 5) + dT,
      tempOffset: dT,
      snowDepth: this.snowDepth[i] ?? 0,
      et24,
      frozen: frozenNow,
      crust: topFrozen && !deepFrozen, // frozen on top only: slippery, but the dirt below is as wet as before
      thawing: !topFrozen && wasFrozen,
    };
  }
}
