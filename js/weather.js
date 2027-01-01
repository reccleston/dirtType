// Open-Meteo hourly weather, soil moisture and road-relevant fields, cached on a ~5 km grid.
// The grid cell has one elevation. Temperatures are corrected to the real point's elevation
// (about 6.5 °C colder per 1000 m higher), so a pass can freeze while the valley stays wet.

import { idbGet, idbSet } from './store.js';
import { fetchIn, resting } from './net.js';

const GRID = 0.05;
const LAPSE = 0.0065; // °C per meter
const FRESH = 3600e3; // live weather is reused for an hour (it's hourly data), on this device across visits
const STALE_OK = 24 * 3600e3; // if Open-Meteo refuses (e.g. 429), day-old data beats none
const STALE_FORECAST = 60 * 3600e3; // ...and a saved forecast that still covers the next few hours is fine for 2.5 days (saved for a ride with no signal)
export const FORECAST_DAYS = 7; // for "When to go" in the route panel
const cache = new Map(); // key -> { t, job }
// After Open-Meteo says "too many requests", don't ask again for a minute: fail fast so the estimate
// goes ahead without weather (it says so and widens its spread) instead of every check waiting ~30 s.
let blockedUntil = 0;
const rest = resting({ key: 30e3 }); // other failures (no answer, server trouble): a cell waits 30 s, the service a minute or more
const VARS = [
  'precipitation', 'soil_moisture_0_to_1cm', 'soil_moisture_1_to_3cm', 'soil_moisture_3_to_9cm',
  'soil_temperature_0cm', 'soil_temperature_6cm', 'temperature_2m', 'et0_fao_evapotranspiration',
  'cloud_cover', 'wind_speed_10m', 'shortwave_radiation', 'dew_point_2m',
  'snowfall', 'snow_depth', 'weather_code',
].join(',');

const ymd = (d) => d.toISOString().slice(0, 10);
const cellOf = (p) => {
  const gy = Math.round(p.lat / GRID) * GRID, gx = Math.round(p.lon / GRID) * GRID;
  return { gy, gx, cell: `${gy.toFixed(2)}:${gx.toFixed(2)}` };
};

/** asOf: Date for a past "what would it have said" view, or null for now. */
export function getWeather(p, asOf = null) {
  const { gy, gx, cell } = cellOf(p);
  const day = asOf ? ymd(asOf) : 'live';
  const key = `${cell}:${day}`;
  // Weather saved by "save an area" is in the cache too, without the soil range: it is looked up (or its
  // download started) here, when a spot in the cell is actually assessed.
  const withClim = async (s) => { if (!s.clim) s.clim = await soilClimate(cell, gy, gx, s); return s; };
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < FRESH) return hit.job.then(withClim);
  const job = loadSeries(key, gy, gx, asOf).catch((e) => { cache.delete(key); throw e; });
  cache.set(key, { t: Date.now(), job });
  return job.then(withClim);
}

// ---------- This cell's own soil moisture range (one year, downloaded once) ----------
// Open-Meteo's 3–9 cm soil moisture follows the ground well, but its level differs from place to place. Read as
// "how wet for this spot" (between its 2nd and 98th percentile over a year), it tracked NOAA soil probes far
// better than any fixed scale (tools/soil-check.mjs --ideas). The year is fetched once per 5 km cell, only for
// cells the app actually assesses (never by "save an area"), one at a time, and kept on this device for good.
// "Clear saved places" deletes it with the rest of the database.
const climMem = new Map(); // cell -> { p2, p98 } | { none: true }
const climSaved = new Map(); // cell -> lookup in this device's database (once per visit)
const climTried = new Map(); // cell -> time of a failed download, so a failing cell waits before the next try
const climListeners = new Set();
const CLIM_RETRY = 30 * 60e3;
let climChain = Promise.resolve(); // one download at a time
/** Called when a cell's soil range arrives (so screens drawn without it can refresh). */
export const onSoilClimateArrived = (fn) => climListeners.add(fn);

/** 2nd and 98th percentile of 3–9 cm soil moisture over hours when the soil at 6 cm isn't frozen. */
export function climateFrom(sm39, st6) {
  const v = [];
  for (let k = 0; k < sm39.length; k++) if (sm39[k] != null && st6[k] != null && st6[k] > 0.5) v.push(sm39[k]);
  if (v.length < 24 * 30) return { none: true }; // under a month of unfrozen hours: not enough to say
  v.sort((a, b) => a - b);
  const p2 = v[Math.floor(0.02 * v.length)], p98 = v[Math.floor(0.98 * v.length)];
  return p98 - p2 < 0.01 ? { none: true } : { p2, p98 };
}

/** The cell's range if this device has it; otherwise start the download and attach it to `series` when it lands. */
async function soilClimate(cell, lat, lon, series) {
  const have = (c) => (c && !c.none ? c : null);
  if (!climMem.has(cell)) {
    if (!climSaved.has(cell)) climSaved.set(cell, idbGet('smclim:' + cell).catch(() => null).then((c) => { if (c) climMem.set(cell, c); }));
    await climSaved.get(cell);
  }
  if (climMem.has(cell)) return have(climMem.get(cell));
  if (Date.now() - (climTried.get(cell) ?? -Infinity) < CLIM_RETRY) return null; // downloading, or failed lately
  climTried.set(cell, Date.now());
  const job = climChain.then(() => fetchClimate(cell, lat, lon));
  climChain = job.catch(() => {});
  job.then((c) => {
    climMem.set(cell, c);
    climTried.delete(cell);
    idbSet('smclim:' + cell, c).catch(() => {});
    if (have(c)) {
      series.clim = c;
      for (const [k, hit] of cache) if (k.startsWith(cell + ':')) hit.job.then((s) => { s.clim = c; }).catch(() => {});
      setTimeout(() => climListeners.forEach((fn) => fn()), 0);
    }
  }).catch((e) => console.warn('soil range download failed; trying again later', e));
  return null;
}

async function fetchClimate(cell, lat, lon) {
  if (climMem.has(cell)) return climMem.get(cell); // arrived while this one waited its turn
  if (Date.now() < blockedUntil) throw new Error('Open-Meteo: rate limited, waiting');
  const u = new URL('https://historical-forecast-api.open-meteo.com/v1/forecast');
  u.searchParams.set('latitude', lat.toFixed(3));
  u.searchParams.set('longitude', lon.toFixed(3));
  u.searchParams.set('hourly', 'soil_moisture_3_to_9cm,soil_temperature_6cm');
  u.searchParams.set('timezone', 'GMT');
  u.searchParams.set('start_date', ymd(new Date(Date.now() - 367 * 864e5)));
  u.searchParams.set('end_date', ymd(new Date(Date.now() - 2 * 864e5)));
  const res = await fetchIn(40000, u); // a whole year: slow on a weak signal, and nothing waits for it
  if (res.status === 429) blockedUntil = Date.now() + 60e3;
  if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
  const h = (await res.json()).hourly;
  if (!h?.soil_moisture_3_to_9cm) return { none: true };
  return climateFrom(h.soil_moisture_3_to_9cm, h.soil_temperature_6cm || []);
}

const toSeries = (j) => new Series(j.hourly.time.map((t) => Date.parse(t + 'Z')), j.hourly, j.elevation);

/** Device cache first (IndexedDB), then the network; fall back to older saved data if the network says no. */
async function loadSeries(key, lat, lon, asOf) {
  const saved = await idbGet('wx:' + key).catch(() => null);
  // A past day that ended more than 3 days ago won't change any more; live data is good for an hour.
  const settled = asOf && Date.now() - asOf > 5 * 864e5;
  if (saved && (settled || Date.now() - saved.t < FRESH)) return toSeries(saved.d);
  try {
    if (Date.now() < blockedUntil || rest.is(key)) throw new Error('the weather service said no a moment ago');
    let d;
    try { d = await fetchSeries(lat, lon, asOf); rest.ok(key); } catch (e) { rest.fail(key, e); throw e; }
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
    u.searchParams.set('forecast_days', String(FORECAST_DAYS));
    if (Date.now() < blockedUntil) throw new Error('the weather service is busy; try again in a minute');
    const res = await fetchIn(30000, u);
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
    u.searchParams.set('forecast_days', String(FORECAST_DAYS));
  }
  if (Date.now() < blockedUntil) throw new Error('Open-Meteo: rate limited, waiting');
  let res = await fetchIn(15000, u);
  if (res.status === 429) { // one short retry (per-minute limits clear quickly), then back off for a minute
    await new Promise((r) => setTimeout(r, 2000));
    res = await fetchIn(15000, u);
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
    this.sm39 = h.soil_moisture_3_to_9cm ?? null; // missing in weather saved before v43
    this.clim = null; // this cell's 3–9 cm range ({ p2, p98 }), attached once downloaded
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
    if (!(this.times[0] <= t)) return 0;
    let lo = 0, hi = this.times.length - 1; // the last hour that has started by t
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (this.times[m] <= t) lo = m; else hi = m - 1; }
    return lo;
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
      sm39: this.sm39?.[i] ?? null,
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
