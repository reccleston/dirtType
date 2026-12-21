// Research ideas tested against the USCRN soil stations: loaded by `node tools/soil-check.mjs --ideas`.
// Nothing here changes the app. Each idea is scored next to today's model on the same station-hours.
//
//  - Deeper Open-Meteo soil layers (3–9 cm, 9–27 cm), read as each spot's own percentiles
//  - Blends of those with the app's rain index, with the blend weight fitted leaving one station out
//  - A two-stage drying bucket (FAO-56 surface layer) using the soil survey's field capacity and wilting point
//  - Rain scaled up by 25%, and a three-point mix for rain error (×0.6, ×1.25, ×2.0)
//  - Frozen ground from Open-Meteo's 6 cm soil temperature instead of the surface value
//  - A fitted spread and an 80% range, both fitted leaving one station out
//
// Scores: ranked probability score (RPS, lower is better; respects the Firm…Sloppy order), bias and how many
// stations each idea wins on. The 24 stations are the units, not the tens of thousands of samples.
//
// Not testable here: anything about how sticky a soil is or how high its water table sits, because the
// "measured" level scales each probe between its own driest and wettest, so differences between places drop out.

import { prior, priorDist } from '../js/model.js';
import { surfaceInfo } from '../js/osm.js';
import { climateFrom } from '../js/weather.js';

const EXTRA_VARS = 'soil_moisture_3_to_9cm,soil_moisture_9_to_27cm,soil_temperature_6cm';
const SDA = 'https://SDMDataAccess.sc.egov.usda.gov/Tabular/post.rest';
const dirt = surfaceInfo({ highway: 'path', surface: 'dirt' });
const SCALES = [0.6, 1.25, 2.0], MIX_W = [0.25, 0.5, 0.25];
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
// Same as moistureWetness() in js/model.js: soil moisture to wetness from rough texture limits (no percentiles)
function textureWetness(sm, soil) {
  if (sm == null) return null;
  const clay = soil?.clay ?? 15, sand = soil?.sand ?? 40;
  const wp = 0.04 + clay * 0.006 - sand * 0.0002;
  const sat = 0.38 + clay * 0.003 - sand * 0.0004;
  return clamp((sm - wp) / (sat - wp));
}

/** Field capacity and wilting point (volume fractions) of the top horizon, weighted by component share */
async function waterProps(lat, lon) {
  const g = 0.004, y = Math.round(lat / g) * g, x = Math.round(lon / g) * g; // same spot js/soil.js asks about
  const sql = `SELECT c.comppct_r, h.wthirdbar_r, h.wfifteenbar_r
    FROM SDA_Get_Mukey_from_intersection_with_WktWgs84('point(${x.toFixed(5)} ${y.toFixed(5)})') k
    JOIN component c ON c.mukey = k.mukey
    JOIN chorizon h ON h.cokey = c.cokey
    WHERE h.hzdept_r = 0`;
  const r = await fetch(SDA, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ format: 'JSON+COLUMNNAME', query: sql }) });
  if (!r.ok) return null;
  const tbl = JSON.parse(await r.text()).Table;
  if (!tbl || tbl.length < 2) return null;
  let w = 0, fc = 0, wp = 0;
  for (const row of tbl.slice(1)) {
    const pct = +row[0] || 0, a = row[1], b = row[2];
    if (!pct || a == null || b == null) continue;
    w += pct; fc += pct * a; wp += pct * b;
  }
  return w ? { fc: fc / w / 100, wp: wp / w / 100 } : null;
}

/**
 * FAO-56 surface layer, hour by hour: rain refills it, evaporation empties it at the full rate (1.15 × ET0)
 * until REW mm are gone, then in proportion to what's left. Returns wetness 0..1 (1 − depletion / TEW).
 */
function bucket(precip, et0, soilT, tew, rew) {
  const out = new Array(precip.length);
  let De = tew / 2;
  for (let k = 0; k < precip.length; k++) {
    De = Math.max(0, De - (precip[k] ?? 0));
    const Kr = De <= rew ? 1 : (tew - De) / (tew - rew);
    let E = Kr * 1.15 * (et0[k] ?? 0);
    if ((soilT[k] ?? 5) <= 0) E *= 0.2; // frozen ground barely evaporates
    De = Math.min(tew, De + E);
    out[k] = 1 - De / tew;
  }
  return out;
}

export async function prepare({ lat, lon, u, j, soil, Series }) {
  const u2 = new URL(u);
  u2.searchParams.set('hourly', EXTRA_VARS);
  const r = await fetch(u2);
  if (!r.ok) throw new Error(`Open-Meteo ${r.status} for the extra layers`);
  const h = JSON.parse(await r.text()).hourly;
  if (h.time.length !== j.hourly.time.length || h.time[0] !== j.hourly.time[0]) throw new Error('extra layers not aligned');
  const times = j.hourly.time.map((t) => Date.parse(t + 'Z'));
  const scaled = SCALES.map((k) => new Series(times, { ...j.hourly, precipitation: j.hourly.precipitation.map((v) => (v == null ? null : v * k)) }, j.elevation));
  // The app's own frozen calls once 6 cm soil temperature is in its weather (v40)
  const with6 = new Series(times, { ...j.hourly, soil_temperature_6cm: h.soil_temperature_6cm }, j.elevation);
  const wp = await waterProps(lat, lon);
  let bk = null, bk125 = null, tew = null;
  if (wp && wp.fc > wp.wp) {
    tew = 1000 * (wp.fc - 0.5 * wp.wp) * 0.10; // mm, 10 cm layer
    const clay = soil?.clay ?? 15, sand = soil?.sand ?? 40;
    const rew = Math.min(clay >= 35 ? 10 : sand >= 70 ? 5 : 8, tew * 0.9);
    const P = j.hourly.precipitation;
    bk = bucket(P, j.hourly.et0_fao_evapotranspiration, j.hourly.soil_temperature_0cm, tew, rew);
    bk125 = bucket(P.map((v) => (v ?? 0) * 1.25), j.hourly.et0_fao_evapotranspiration, j.hourly.soil_temperature_0cm, tew, rew);
  }
  // The app itself (v43): js/weather.js with 3–9 cm moisture in its weather and the cell's range attached the way
  // the app attaches it (climateFrom over the year, unfrozen at 6 cm by the model). Two versions: the range taken
  // from the whole year, and taken from the other half of the year than the hour being scored (out of sample).
  const hourly39 = { ...j.hourly, soil_moisture_3_to_9cm: h.soil_moisture_3_to_9cm, soil_temperature_6cm: h.soil_temperature_6cm };
  const app = new Series(times, hourly39, j.elevation);
  app.clim = climateFrom(h.soil_moisture_3_to_9cm, h.soil_temperature_6cm);
  if (app.clim.none) app.clim = null;
  const half = (t) => (new Date(t).getUTCMonth() < 6 ? 0 : 1);
  const appX = [0, 1].map((hf) => {
    const s = new Series(times, hourly39, j.elevation);
    const c = climateFrom(h.soil_moisture_3_to_9cm.map((v, k) => (half(times[k]) === hf ? null : v)), h.soil_temperature_6cm);
    s.clim = c.none ? null : c;
    return s;
  });
  return { app, appX, with6, snow: j.hourly.snow_depth, sm39: h.soil_moisture_3_to_9cm, sm927: h.soil_moisture_9_to_27cm, st6: h.soil_temperature_6cm, scaled, soil, bk, bk125, tew };
}

export function rowExtras(x, i, t, p) {
  const wx = p.factors.wx;
  const ps = x.scaled.map((s) => prior({ surface: dirt, soil: x.soil, wxSeries: s, time: t, slopePct: 5, ctx: { canopy: 0, shade: 0 } }));
  let wasFrozen6 = false;
  for (let k = Math.max(0, i - 18); k < i; k++) if (x.st6[k] != null && x.st6[k] <= -0.5) wasFrozen6 = true;
  const st6 = x.st6[i];
  const app6 = x.with6.at(t, 30, {});
  const pa = x.app.clim ? prior({ surface: dirt, soil: x.soil, wxSeries: x.app, time: t, slopePct: 5, ctx: { canopy: 0, shade: 0 } }) : null;
  const sx = x.appX[new Date(t).getUTCMonth() < 6 ? 0 : 1];
  const px = sx.clim ? prior({ surface: dirt, soil: x.soil, wxSeries: sx, time: t, slopePct: 5, ctx: { canopy: 0, shade: 0 } }) : null;
  return {
    appMean: pa?.mean ?? null, appSigma: pa?.sigma ?? null,
    appXMean: px?.mean ?? null, appXSigma: px?.sigma ?? null,
    appFrozen: app6.frozen, appCrust: app6.crust,
    om39: x.sm39[i], om927: x.sm927[i], st6,
    frozen6: st6 != null && st6 <= -0.5,
    frozen6b: st6 != null && st6 <= 0,
    frozen6snow: st6 != null && st6 <= -0.5 && !((x.snow[i] ?? 0) >= 0.05), // 5 cm of snow or more insulates the soil
    wTex39: textureWetness(x.sm39[i], x.soil),
    crust: wx.frozen && !(st6 != null && st6 <= -0.5),
    wAPI: 1 - Math.exp(-wx.api / 10),
    raining: wx.rain1h > 0.3,
    mScaled: ps.map((q) => q.mean),
    bk: x.bk?.[i] ?? null, bk125: x.bk125?.[i] ?? null,
  };
}

/** Each layer as this spot's own percentile (2nd to 98th, unfrozen hours), like the probe's "measured" scale */
export function scaleStation(rows) {
  for (const [k, out] of [['omSm', 'w03'], ['om39', 'w39'], ['om927', 'w927']]) {
    const v = rows.filter((r) => r[k] != null && r.st5 != null && r.st5 > 0.5).map((r) => r[k]).sort((a, b) => a - b);
    if (v.length < 50) continue;
    const lo = v[Math.floor(0.02 * v.length)], hi = v[Math.floor(0.98 * v.length)];
    if (hi - lo < 0.01) continue;
    for (const r of rows) if (r[k] != null) r[out] = clamp((r[k] - lo) / (hi - lo));
  }
  // The same 3–9 cm percentiles, but taken from the other half of the year than the hour being scored, so the
  // model's scale is not fitted on the hours it is judged on (the probe's scale still is).
  for (const half of [0, 1]) {
    const v = rows.filter((r) => r.om39 != null && r.st5 != null && r.st5 > 0.5 && (r.month < 6 ? 0 : 1) !== half).map((r) => r.om39).sort((a, b) => a - b);
    if (v.length < 50) continue;
    const lo = v[Math.floor(0.02 * v.length)], hi = v[Math.floor(0.98 * v.length)];
    if (hi - lo < 0.01) continue;
    for (const r of rows) if (r.om39 != null && (r.month < 6 ? 0 : 1) === half) r.w39x = clamp((r.om39 - lo) / (hi - lo));
  }
}

// ---------- scoring ----------
const lvl = (m) => Math.max(0, Math.min(4, Math.round(m)));
const ladder = (r, w) => clamp(4.4 * r.susc * Math.pow(clamp(w), 0.9) + (r.thawing ? 0.8 * r.susc : 0), 0, 4);
const dist = (mean, sigma) => priorDist({ mean, sigma, roadProb: 0 }).slice(0, 5);
function rps(d, obs) {
  let F = 0, s = 0;
  for (let k = 0; k < 4; k++) { F += d[k]; s += (F - (obs <= k ? 1 : 0)) ** 2; }
  return s / 4;
}
const blend = (r, wSM, a) => (wSM == null ? null : clamp(a * wSM + (1 - a) * r.wAPI + (r.raining ? 0.15 : 0)));
function rank(a) { const idx = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]); const r = []; idx.forEach(([, i], k) => (r[i] = k)); return r; }
function spearman(a, b) {
  const n = a.length; if (n < 30) return NaN;
  const ra = rank(a), rb = rank(b), m = (n - 1) / 2;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) { sab += (ra[i] - m) * (rb[i] - m); saa += (ra[i] - m) ** 2; sbb += (rb[i] - m) ** 2; }
  return sab / Math.sqrt(saa * sbb);
}
const median = (a) => { const s = a.filter((v) => !isNaN(v)).sort((x, y) => x - y); return s.length ? s[s.length >> 1] : NaN; };
const f2 = (v) => (isNaN(v) ? '  –  ' : (v >= 0 ? '+' : '') + v.toFixed(2));
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '–');

export function report(all, stations) {
  const rows = all.filter((r) => r.rel != null && r.wAPI != null);
  const byStation = new Map();
  for (const r of rows) { if (!byStation.has(r.name)) byStation.set(r.name, []); byStation.get(r.name).push(r); }
  const names = [...byStation.keys()];

  console.log('\n## Research ideas (tools/soil-ideas.mjs)\n');
  const cov = (k) => pct(all.filter((r) => r[k] != null).length, all.length);
  console.log(`Coverage: 3–9 cm moisture ${cov('om39')}, 9–27 cm ${cov('om927')}, 6 cm soil temperature ${cov('st6')}, drying bucket ${cov('bk')} of samples`);
  const tews = stations.map((s) => s.rows.find((r) => r.bk != null) ? s : null).filter(Boolean).length;
  console.log(`Soil survey field capacity and wilting point found for ${tews} of ${stations.length} stations\n`);

  // Fit a blend weight leaving one station out: returns the held-out mean per row
  const fitWeight = (getSM) => {
    const grid = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];
    const score = (rs, a) => { let s = 0, n = 0; for (const r of rs) { const w = blend(r, getSM(r), a); if (w == null) continue; s += rps(dist(ladder(r, w), 0.55), lvl(r.obsMean)); n++; } return n ? s / n : Infinity; };
    const per = new Map(), chosen = [];
    for (const nm of names) {
      const train = rows.filter((r) => r.name !== nm);
      let best = 0.5, bs = Infinity;
      for (const a of grid) { const s = score(train, a); if (s < bs) { bs = s; best = a; } }
      chosen.push(best);
      per.set(nm, best);
    }
    return { mean: (r) => { const w = blend(r, getSM(r), per.get(r.name)); return w == null ? null : ladder(r, w); }, chosen };
  };
  const f39 = fitWeight((r) => r.w39), f03 = fitWeight((r) => r.w03), fbk = fitWeight((r) => r.bk);

  const V = [
    ['Today\'s model', (r) => r.mean],
    ['Rain ×1.25', (r) => r.mScaled?.[1]],
    ['Rain mix ×0.6/1.25/2', (r) => r.mScaled?.[1], (r) => MIX_W.reduce((d, w, k) => d.map((v, i) => v + w * dist(r.mScaled[k], 0.55)[i]), [0, 0, 0, 0, 0])],
    ['Today\'s formula, 3–9 cm layer', (r) => (r.wTex39 == null ? null : ladder(r, clamp(0.5 * r.wTex39 + 0.5 * r.wAPI + (r.raining ? 0.15 : 0))))],
    ['3–9 cm texture scale alone', (r) => (r.wTex39 == null ? null : ladder(r, r.wTex39))],
    ['3–9 cm pct, other half-year', (r) => (r.w39x == null ? null : ladder(r, r.w39x))],
    ['0–3 cm percentile alone', (r) => (r.w03 == null ? null : ladder(r, r.w03))],
    ['3–9 cm percentile alone', (r) => (r.w39 == null ? null : ladder(r, r.w39))],
    ['9–27 cm percentile alone', (r) => (r.w927 == null ? null : ladder(r, r.w927))],
    ['0–3 cm pct + rain index, fitted', f03.mean],
    ['3–9 cm pct + rain index, fitted', f39.mean],
    ['Drying bucket alone', (r) => (r.bk == null ? null : ladder(r, r.bk))],
    ['Bucket, rain ×1.25', (r) => (r.bk125 == null ? null : ladder(r, r.bk125))],
    ['Bucket + rain index, fitted', fbk.mean],
    ['App v43 (prior(), own spread)', (r) => r.appMean, (r) => dist(r.appMean, r.appSigma)],
    ['App v43, other half-year range', (r) => r.appXMean, (r) => dist(r.appXMean, r.appXSigma)],
    ['Bucket ½ + 3–9 cm pct ½', (r) => (r.bk == null || r.w39 == null ? null : ladder(r, 0.5 * r.bk + 0.5 * r.w39))],
  ];

  // Score every variant on the same rows: those where every variant has a value
  // The other-half-year percentiles are left out of the "every idea has data" filter (stations with only half a
  // year would drop out of every row); that row skips hours it has no value for, and says how many it scored.
  const OPTIONAL = new Set(['3–9 cm pct, other half-year', 'App v43 (prior(), own spread)', 'App v43, other half-year range']);
  const common = rows.filter((r) => V.every(([label, f]) => OPTIONAL.has(label) || f(r) != null));
  console.log(`Scored on ${common.length} station-hours where every idea has data (${new Set(common.map((r) => r.name)).size} stations).`);
  console.log('RPS: lower is better. Wins: stations where it beats today\'s model on RPS. Bias: + = wetter than measured.\n');
  console.log('idea                              RPS    wins    bias   MAE   same  rank-corr  2–10 d after rain  clay bias  mud missed');
  const base = new Map();
  const results = [];
  for (const [label, f, df] of V) {
    const perSt = new Map();
    let sR = 0, sB = 0, sA = 0, same = 0, n = 0, obsMud = 0, missed = 0, rb = 0, rbn = 0, cb = 0, cbn = 0;
    for (const r of common) {
      const m = f(r), o = lvl(r.obsMean);
      if (m == null) continue;
      const R = rps(df ? df(r) : dist(m, 0.55), o);
      sR += R; sB += m - r.obsMean; sA += Math.abs(m - r.obsMean); if (lvl(m) === o) same++; n++;
      if (o >= 3) { obsMud++; if (lvl(m) <= 1) missed++; }
      if (r.sinceRain >= 48 && r.sinceRain < 240) { rb += m - r.obsMean; rbn++; }
      if (r.susc >= 0.65) { cb += m - r.obsMean; cbn++; }
      const ps = perSt.get(r.name) || { s: 0, n: 0, m: [], o: [] }; ps.s += R; ps.n++; ps.m.push(m); ps.o.push(r.rel); perSt.set(r.name, ps);
    }
    if (!base.size) for (const [k, v] of perSt) base.set(k, v.s / v.n);
    let wins = 0; for (const [k, v] of perSt) if (v.s / v.n < base.get(k) - 1e-9) wins++;
    const rho = median([...perSt.values()].map((v) => spearman(v.m, v.o)));
    results.push({ label, rps: sR / n, wins, f });
    console.log(`${(OPTIONAL.has(label) ? `${label} (${pct(n, common.length)})` : label).padEnd(32)} ${(sR / n).toFixed(4)} ${String(wins).padStart(2)}/${perSt.size}  ${f2(sB / n)}  ${(sA / n).toFixed(2)}  ${pct(same, n).padStart(4)}   ${f2(rho)}       ${f2(rbn ? rb / rbn : NaN)}            ${f2(cbn ? cb / cbn : NaN)}     ${pct(missed, obsMud)}`);
  }
  const span = (a) => `${Math.min(...a)}–${Math.max(...a)} (median ${median(a)})`;
  console.log(`\nFitted weight on soil moisture vs the rain index, leaving each station out: 0–3 cm ${span(f03.chosen)}, 3–9 cm ${span(f39.chosen)}, bucket ${span(fbk.chosen)}`);

  // Spread and an 80% range for the best idea, fitted leaving one station out
  const best = results.slice().sort((a, b) => a.rps - b.rps)[0];
  console.log(`\nBest by RPS: ${best.label}. Its spread (today fixed at 0.55) and an 80% range, fitted leaving one station out:`);
  const sig = [0.3, 0.4, 0.5, 0.55, 0.6, 0.7, 0.8, 0.9, 1.0, 1.2, 1.5];
  let sR = 0, n = 0, cover = 0, width = 0;
  const chosen = [];
  for (const nm of names) {
    const train = common.filter((r) => r.name !== nm), test = common.filter((r) => r.name === nm);
    if (!test.length) continue;
    let bsig = 0.55, bs = Infinity;
    for (const s of sig) { let t = 0; for (const r of train) t += rps(dist(best.f(r), s), lvl(r.obsMean)); if (t < bs) { bs = t; bsig = s; } }
    chosen.push(bsig);
    const err = train.map((r) => Math.abs(lvl(r.obsMean) - best.f(r))).sort((a, b) => a - b);
    const qv = err[Math.min(err.length - 1, Math.ceil(0.8 * (err.length + 1)) - 1)];
    for (const r of test) {
      sR += rps(dist(best.f(r), bsig), lvl(r.obsMean)); n++;
      const m = best.f(r), lo = Math.max(0, Math.ceil(m - qv - 1e-9)), hi = Math.min(4, Math.floor(m + qv + 1e-9));
      const o = lvl(r.obsMean); if (o >= lo && o <= hi) cover++; width += hi - lo + 1;
    }
  }
  console.log(`  spread chosen ${span(chosen)}; held-out RPS ${(sR / n).toFixed(3)} (vs ${best.rps.toFixed(3)} at 0.55)`);
  console.log(`  80% range: held-out coverage ${pct(cover, n)}, average ${(width / n).toFixed(1)} levels wide`);

  // Frozen ground
  console.log('\nFrozen ground, against the station\'s 5 cm soil (≤ −0.5 °C):');
  const fz = all.filter((r) => r.st5 != null && r.st6 !== undefined);
  for (const [label, k] of [['Today (0 cm model soil)', 'frozen'], ['6 cm ≤ −0.5 °C', 'frozen6'], ['6 cm ≤ 0 °C', 'frozen6b'], ['6 cm ≤ −0.5, not under snow', 'frozen6snow'], ['App v40: 6 cm frozen', 'appFrozen']]) {
    let hit = 0, miss = 0, fa = 0;
    for (const r of fz) { const o = r.st5 <= -0.5, c = !!r[k]; if (o && c) hit++; else if (o) miss++; else if (c) fa++; }
    console.log(`  ${label.padEnd(30)} caught ${pct(hit, hit + miss).padStart(4)} of ${hit + miss} frozen hours; ${pct(fa, hit + fa).padStart(4)} of ${hit + fa} calls false`);
  }
  const cr = all.filter((r) => r.crust && r.sur != null);
  console.log(`  "Crust only" calls (0 cm frozen, 6 cm not): ${cr.length}; skin temperature ≤ 0 °C in ${pct(cr.filter((r) => r.sur <= 0).length, cr.length)} of them`);
  const ac = all.filter((r) => r.appCrust && r.sur != null);
  console.log(`  App v40 "frozen crust" calls: ${ac.length}; skin ≤ 0 °C in ${pct(ac.filter((r) => r.sur <= 0).length, ac.length)}, 5 cm soil frozen in ${pct(ac.filter((r) => r.st5 != null && r.st5 <= -0.5).length, ac.length)}`);
  console.log('\nNot testable here: thaw over frozen ground (the probe reads no moisture while frozen), soil stickiness and water table.');
}
