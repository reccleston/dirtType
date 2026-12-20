// Check the dirt wetness and frozen-ground calls (js/model.js prior) against real soil sensors.
// Stations: NOAA US Climate Reference Network (USCRN), hourly soil moisture and soil temperature at 5 cm,
// free and public. Weather inputs: the Open-Meteo historical forecast API (the same forecast models and
// fields the app reads live). Soil texture: USDA Soil Data Access, through js/soil.js like the app.
//
// Run: node tools/soil-check.mjs [start YYYY-MM-DD] [end YYYY-MM-DD] [station count] [--list]
//      defaults: 2025-01-01 2025-12-31 24
//
// Be gentle with the free services: one request at a time, a pause between requests to each host,
// back off on 429/5xx, stop on 403, and every reply is saved under tools/.cache/soil-check (git-ignored),
// so a second run with the same arguments makes no requests at all. The client name is generic and no
// personal details go in any request.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const [start = '2025-01-01', end = '2025-12-31', count = '24'] = args;
const LIST = process.argv.includes('--list');
// --ideas: also test the research ideas (deeper soil layers, 6 cm soil temperature, a drying bucket, rain
// scaling, a fitted spread). Costs one extra Open-Meteo request (4 variables) and one extra soil survey request
// per station the first time; everything else comes from the cache.
const IDEAS = process.argv.includes('--ideas');

const CACHE = fileURLToPath(new URL('./.cache/soil-check/', import.meta.url));
mkdirSync(CACHE, { recursive: true });
const UA = 'dirttype-soil-check/1.0';
const GAP = { 'www.ncei.noaa.gov': 2000, 'historical-forecast-api.open-meteo.com': 8000, 'sdmdataaccess.sc.egov.usda.gov': 3000 };
const lastHit = new Map();
const realFetch = globalThis.fetch;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let requests = 0, fromCache = 0;

/** fetch with a disk cache and a polite pace per host. Same signature as fetch (GET or POST with a string body). */
async function politeFetch(url, opts = {}) {
  const u = new URL(String(url));
  const key = createHash('sha1').update((opts.method || 'GET') + ' ' + u.href + ' ' + (opts.body || '')).digest('hex');
  const file = CACHE + key;
  if (existsSync(file)) { fromCache++; return new Response(readFileSync(file), { status: 200 }); }
  const host = u.hostname.toLowerCase();
  for (let tries = 0; ; tries++) {
    const wait = (lastHit.get(host) || 0) + (GAP[host] ?? 3000) - Date.now();
    if (wait > 0) await sleep(wait);
    lastHit.set(host, Date.now());
    requests++;
    let res;
    try {
      res = await realFetch(u, { ...opts, headers: { ...(opts.headers || {}), 'User-Agent': UA }, signal: AbortSignal.timeout(120e3) });
    } catch (e) { // dropped connection or timeout: wait and try again, twice at most
      const why = e.cause?.code || e.name || e.message;
      if (tries < 2) { console.error(`${host}: ${why}; trying again in 30 s`); await sleep(30000); continue; }
      throw new Error(`${host}: ${why}`);
    }
    if (res.ok) {
      const buf = Buffer.from(await res.arrayBuffer());
      writeFileSync(file, buf);
      return new Response(buf, { status: 200 });
    }
    if (res.status === 403) {
      console.error(`${host} refused us (403). Stopping so we don't get blocked.`);
      process.exit(2);
    }
    if (res.status === 429) {
      const why = await res.text();
      // A daily or hourly cap won't clear in a few seconds: stop rather than keep knocking.
      if (/daily|hourly/i.test(why) || tries >= 1) {
        console.error(`${host} says we're over its limit (${why.slice(0, 120)}). Stopping; what's downloaded so far is cached.`);
        process.exit(3);
      }
    }
    if ((res.status === 429 || res.status >= 500) && tries < 3) {
      const ra = +res.headers.get('retry-after');
      const ms = ra > 0 ? ra * 1000 : 30000 * (tries + 1);
      console.error(`${host} answered ${res.status}; waiting ${Math.round(ms / 1000)} s`);
      await sleep(ms);
      continue;
    }
    return res; // other errors go to the caller
  }
}
globalThis.fetch = politeFetch;

// js/soil.js caches in localStorage; a Map is enough (the disk cache above keeps the replies).
const ls = new Map();
globalThis.localStorage = { getItem: (k) => ls.get(k) ?? null, setItem: (k, v) => ls.set(k, String(v)), removeItem: (k) => ls.delete(k) };

const { prior } = await import('../js/model.js');
const { getSoil } = await import('../js/soil.js');
const { Series } = await import('../js/weather.js');
const { surfaceInfo } = await import('../js/osm.js');
const ideas = IDEAS ? await import('./soil-ideas.mjs') : null;

const VARS = [
  'precipitation', 'soil_moisture_0_to_1cm', 'soil_moisture_1_to_3cm',
  'soil_temperature_0cm', 'temperature_2m', 'et0_fao_evapotranspiration',
  'cloud_cover', 'wind_speed_10m', 'shortwave_radiation', 'dew_point_2m',
  'snowfall', 'snow_depth', 'weather_code',
].join(',');

const text = async (url) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} → ${r.status}`);
  return r.text();
};

// ---------- 1. USCRN stations and their hourly files ----------
const years = [];
for (let y = +start.slice(0, 4); y <= +end.slice(0, 4); y++) years.push(y);
const BASE = 'https://www.ncei.noaa.gov/pub/data/uscrn/products/hourly02/';
const header = (await text(BASE + 'HEADERS.txt')).split('\n').map((l) => l.trim().split(/\s+/));
const cols = header.find((l) => l.includes('WBANNO') && l.includes('SOIL_MOISTURE_5'));
const col = Object.fromEntries(cols.map((c, i) => [c, i]));

const listing = await text(`${BASE}${years[0]}/`);
const files = [...new Set([...listing.matchAll(/CRNH0203-\d{4}-([A-Z]{2})_([^"<>]+?)\.txt/g)].map((m) => `${m[1]}_${m[2]}`))]
  .filter((s) => !/^(AK|HI)_/.test(s)) // lower 48: soil survey, forecast models and the app's users
  .sort();
const step = Math.max(1, Math.floor(files.length / +count));
const picked = files.filter((_, i) => i % step === 0).slice(0, +count);
if (LIST) { console.log(files.join('\n')); process.exit(0); }
console.log(`USCRN: ${files.length} stations in the lower 48, checking ${picked.length}, ${start} to ${end}\n`);

const num = (v) => (v == null || +v <= -99 ? null : +v); // -99 / -9999 are "missing"

// ---------- 2. Run the model at every 3rd hour and compare ----------
const dirt = surfaceInfo({ highway: 'path', surface: 'dirt' });
const t0 = Date.parse(start + 'T00:00Z'), t1 = Date.parse(end + 'T23:00Z');
const all = []; // one row per station-hour
const stationInfo = [];

for (const name of picked) {
  let obs = new Map(), lat = null, lon = null;
  try {
    for (const y of years) {
      const body = await text(`${BASE}${y}/CRNH0203-${y}-${name}.txt`);
      for (const line of body.split('\n')) {
        const f = line.trim().split(/\s+/);
        if (f.length < cols.length) continue;
        const d = f[col.UTC_DATE], hh = f[col.UTC_TIME];
        const t = Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8), +hh.slice(0, 2));
        if (t < t0 || t > t1) continue;
        lat = +f[col.LATITUDE]; lon = +f[col.LONGITUDE];
        obs.set(t, { sm5: num(f[col.SOIL_MOISTURE_5]), st5: num(f[col.SOIL_TEMP_5]), sur: num(f[col.SUR_TEMP]), p: num(f[col.P_CALC]) });
      }
    }
  } catch (e) { console.log(`${name.padEnd(28)} skipped: ${e.message}`); continue; }
  if (lat == null) { console.log(`${name.padEnd(28)} skipped: no data in the period`); continue; }

  process.stdout.write(`${name.padEnd(28)} `);
  const soil = await getSoil({ lat, lon });
  const pad = (ms) => new Date(ms).toISOString().slice(0, 10);
  const u = new URL('https://historical-forecast-api.open-meteo.com/v1/forecast');
  u.searchParams.set('latitude', lat.toFixed(3));
  u.searchParams.set('longitude', lon.toFixed(3));
  u.searchParams.set('hourly', VARS);
  u.searchParams.set('timezone', 'GMT');
  u.searchParams.set('start_date', pad(t0 - 7 * 864e5)); // a week of lead-in for the rain index
  u.searchParams.set('end_date', end);
  let j;
  try {
    const r = await fetch(u);
    if (!r.ok) throw new Error(`Open-Meteo ${r.status}`);
    j = JSON.parse(await r.text());
  } catch (e) { console.log(`skipped: ${e.message}`); continue; }
  const series = new Series(j.hourly.time.map((t) => Date.parse(t + 'Z')), j.hourly, j.elevation);
  let extra = null;
  if (ideas) {
    try { extra = await ideas.prepare({ lat, lon, u, j, series, soil, Series }); }
    catch (e) { console.log(`(ideas skipped: ${e.message}) `); }
  }

  const rows = [];
  let pStation = 0, pModel = 0, pHours = 0;
  let lastBigRain = -Infinity;
  for (let i = 0; i < series.times.length; i++) {
    const t = series.times[i];
    if (t < t0 || t > t1) continue;
    const o = obs.get(t);
    // rain totals over hours where the station gauge has data
    if (o?.p != null) { pStation += o.p; pModel += series.precip[i] ?? 0; pHours++; }
    let r24 = 0; for (let k = Math.max(0, i - 23); k <= i; k++) r24 += series.precip[k] ?? 0;
    if (r24 >= 5) lastBigRain = t;
    if (new Date(t).getUTCHours() % 3 || !o) continue;
    const p = prior({ surface: dirt, soil, wxSeries: series, time: t, slopePct: 5, ctx: { canopy: 0, shade: 0 } });
    const wx = p.factors.wx;
    rows.push({
      name, t, month: new Date(t).getUTCMonth(),
      sm5: o.sm5, st5: o.st5, sur: o.sur,
      mean: p.mean, wet: p.factors.wetness, susc: p.factors.susceptibility,
      omSm: wx.sm0 != null && wx.sm1 != null ? (wx.sm0 + wx.sm1) / 2 : null,
      modelSoilT: wx.soilTemp, frozen: wx.frozen, thawing: wx.thawing,
      sinceRain: (t - lastBigRain) / 3600e3,
      ...(extra ? ideas.rowExtras(extra, i, t, p) : {}),
    });
  }

  // Station's own moisture range when not frozen (a frozen probe reads dry), so sensor calibration and
  // soil differences drop out: 0 = as dry as this spot got, 1 = as wet as it got.
  const wetSm = rows.filter((r) => r.sm5 != null && r.st5 != null && r.st5 > 0.5).map((r) => r.sm5).sort((a, b) => a - b);
  const lo = q(wetSm, 0.02), hi = q(wetSm, 0.98);
  for (const r of rows) {
    if (r.sm5 == null || r.st5 == null || r.st5 <= 0.5 || hi - lo < 0.03) continue;
    r.rel = Math.max(0, Math.min(1, (r.sm5 - lo) / (hi - lo)));
    // What the model would call it if it knew this measured wetness (same ladder formula, same soil)
    r.obsMean = Math.min(4, 4.4 * r.susc * Math.pow(r.rel, 0.9));
  }
  if (extra) ideas.scaleStation(rows);
  all.push(...rows);
  const info = { name, lat, lon, soil: soil ? `${soil.texture ?? '?'} ${soil.clay != null ? Math.round(soil.clay) + '% clay' : ''} ${soil.hydgrp ?? ''}`.trim() : 'no soil data', n: rows.length,
    rain: pHours > 24 * 30 ? { station: pStation, model: pModel } : null, rows };
  stationInfo.push(info);
  const m = rows.filter((r) => r.rel != null);
  console.log(`${String(rows.length).padStart(5)} samples, ${String(m.length).padStart(5)} with moisture · ${info.soil}`);
}

console.log(`\n${requests} requests made, ${fromCache} answered from the cache.\n`);

// ---------- 3. Scores ----------
function q(sorted, f) { return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(f * sorted.length))] : NaN; }
function rank(a) { const idx = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]); const r = []; idx.forEach(([, i], k) => (r[i] = k)); return r; }
function pearson(a, b) {
  const n = a.length; if (n < 10) return NaN;
  const ma = a.reduce((s, v) => s + v, 0) / n, mb = b.reduce((s, v) => s + v, 0) / n;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) { sab += (a[i] - ma) * (b[i] - mb); saa += (a[i] - ma) ** 2; sbb += (b[i] - mb) ** 2; }
  return sab / Math.sqrt(saa * sbb);
}
const spearman = (a, b) => pearson(rank(a), rank(b));
const median = (a) => { const s = a.filter((v) => !isNaN(v)).sort((x, y) => x - y); return s.length ? s[s.length >> 1] : NaN; };
const f2 = (v) => (isNaN(v) ? '  –  ' : (v >= 0 ? ' ' : '') + v.toFixed(2));
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '–');
const LV = ['Firm', 'Tacky', 'Soft', 'Muddy', 'Sloppy'];
const lvl = (m) => Math.max(0, Math.min(4, Math.round(m)));

function wetScores(rows) {
  const m = rows.filter((r) => r.rel != null);
  let same = 0, within1 = 0, bias = 0, mae = 0, missedMud = 0, falseMud = 0, obsMud = 0, modelMud = 0;
  for (const r of m) {
    const a = lvl(r.mean), b = lvl(r.obsMean);
    if (a === b) same++;
    if (Math.abs(a - b) <= 1) within1++;
    bias += r.mean - r.obsMean; mae += Math.abs(r.mean - r.obsMean);
    if (b >= 3) { obsMud++; if (a <= 1) missedMud++; }
    if (a >= 3) { modelMud++; if (b <= 1) falseMud++; }
  }
  return { n: m.length, same, within1, bias: bias / m.length, mae: mae / m.length, obsMud, missedMud, modelMud, falseMud,
    rho: spearman(m.map((r) => r.wet), m.map((r) => r.rel)), rhoOM: spearman(m.filter((r) => r.omSm != null).map((r) => r.omSm), m.filter((r) => r.omSm != null).map((r) => r.rel)) };
}

console.log('## Wetness (dirt, open ground, unfrozen hours)\n');
console.log('"Measured" = the same ladder formula fed with the station\'s own 5 cm soil moisture,');
console.log('scaled between the driest and wettest it got. Levels: 0 Firm … 4 Sloppy.\n');
console.log('station                       n     same   ±1     bias   MAE    rank-corr  OM-input');
for (const s of stationInfo) {
  const w = wetScores(s.rows);
  if (!w.n) continue;
  console.log(`${s.name.slice(0, 26).padEnd(26)} ${String(w.n).padStart(5)}  ${pct(w.same, w.n).padStart(5)} ${pct(w.within1, w.n).padStart(5)}  ${f2(w.bias)}  ${f2(w.mae).trim().padStart(5)}  ${f2(w.rho)}      ${f2(w.rhoOM)}`);
}
const W = wetScores(all);
console.log(`\nALL ${W.n} samples: same level ${pct(W.same, W.n)}, within one level ${pct(W.within1, W.n)}, bias ${f2(W.bias)} levels (+ = model wetter), MAE ${W.mae.toFixed(2)}`);
console.log(`Rank correlation, model wetness vs measured: median per station ${f2(median(stationInfo.map((s) => wetScores(s.rows).rho)))}; Open-Meteo's own soil moisture vs measured: ${f2(median(stationInfo.map((s) => wetScores(s.rows).rhoOM)))}`);
console.log(`Measured Muddy or worse: ${W.obsMud} samples; model said Firm/Tacky in ${pct(W.missedMud, W.obsMud)} of them`);
console.log(`Model said Muddy or worse: ${W.modelMud} samples; measured Firm/Tacky in ${pct(W.falseMud, W.modelMud)} of them\n`);

const bins = [[0, 6], [6, 24], [24, 48], [48, 96], [96, 240], [240, Infinity]];
console.log('After a rain day (≥ 5 mm in 24 h), average level: model vs measured');
for (const [a, b] of bins) {
  const m = all.filter((r) => r.rel != null && r.sinceRain >= a && r.sinceRain < b);
  if (!m.length) continue;
  const avg = (k) => m.reduce((s, r) => s + r[k], 0) / m.length;
  console.log(`  ${(b === Infinity ? `${a} h+` : `${a}–${b} h`).padEnd(10)} n ${String(m.length).padStart(6)}   model ${avg('mean').toFixed(2)}   measured ${avg('obsMean').toFixed(2)}   diff ${f2(avg('mean') - avg('obsMean'))}`);
}

console.log('\nBy soil (how easily it turns to mud):');
for (const [name, a, b] of [['sandy / drains fast', 0, 0.45], ['loam', 0.45, 0.65], ['clay-ish / holds water', 0.65, 2]]) {
  const w = wetScores(all.filter((r) => r.susc >= a && r.susc < b));
  if (w.n) console.log(`  ${name.padEnd(24)} n ${String(w.n).padStart(6)}  same ${pct(w.same, w.n).padStart(4)}  bias ${f2(w.bias)}  MAE ${w.mae.toFixed(2)}`);
}
console.log('\nBy month (bias, + = model wetter):');
console.log('  ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].map((mn, k) => {
  const w = wetScores(all.filter((r) => r.month === k)); return w.n ? `${mn} ${f2(w.bias).trim()}` : null;
}).filter(Boolean).join('  '));

console.log('\nRain totals, Open-Meteo vs the station gauge (the model\'s rain input):');
const rr = stationInfo.filter((s) => s.rain && s.rain.station > 20).map((s) => s.rain.model / s.rain.station);
console.log(`  median ratio ${median(rr).toFixed(2)} (1.00 = same), ${rr.filter((x) => x > 1.25 || x < 0.8).length} of ${rr.length} stations off by more than 20–25%`);

// ---------- 4. Frozen ground ----------
console.log('\n## Frozen ground\n');
console.log('Measured frozen = station soil at 5 cm ≤ −0.5 °C. Model frozen = the app\'s "Ground frozen" call.');
const fz = all.filter((r) => r.st5 != null);
const c = { hit: 0, miss: 0, fa: 0, cn: 0 };
for (const r of fz) { const o = r.st5 <= -0.5; c[o && r.frozen ? 'hit' : o ? 'miss' : r.frozen ? 'fa' : 'cn']++; }
console.log(`  ${fz.length} samples. Frozen measured ${c.hit + c.miss}, model said frozen ${c.hit + c.fa}`);
console.log(`  caught ${pct(c.hit, c.hit + c.miss)} of frozen hours; ${pct(c.fa, c.hit + c.fa)} of "frozen" calls were not frozen at 5 cm`);
const sk = all.filter((r) => r.sur != null);
const s2 = { hit: 0, miss: 0, fa: 0 };
for (const r of sk) { const o = r.sur <= -0.5; if (o && r.frozen) s2.hit++; else if (o) s2.miss++; else if (r.frozen) s2.fa++; }
console.log(`  against the ground's skin temperature (infrared, ≤ −0.5 °C): caught ${pct(s2.hit, s2.hit + s2.miss)}, false calls ${pct(s2.fa, s2.hit + s2.fa)}`);
const cold = all.filter((r) => r.st5 != null && r.st5 < 5);
console.log(`  model soil temperature minus measured 5 cm, in hours under 5 °C: median ${f2(median(cold.map((r) => r.modelSoilT - r.st5)))} °C`);
const th = all.filter((r) => r.thawing && r.rel != null);
if (th.length) {
  const avg = (k) => th.reduce((s, r) => s + r[k], 0) / th.length;
  console.log(`  "thawing, greasy" hours: ${th.length}; model level ${avg('mean').toFixed(2)} vs measured ${avg('obsMean').toFixed(2)}`);
}
console.log('\nPer station (frozen hours measured / caught / false calls):');
for (const s of stationInfo) {
  let o = 0, h = 0, f = 0;
  for (const r of s.rows) { if (r.st5 == null) continue; const fr = r.st5 <= -0.5; if (fr) o++; if (fr && r.frozen) h++; if (!fr && r.frozen) f++; }
  if (o || f) console.log(`  ${s.name.slice(0, 26).padEnd(26)} ${String(o).padStart(5)} ${String(h).padStart(5)} ${String(f).padStart(5)}`);
}

if (ideas) ideas.report(all, stationInfo);
