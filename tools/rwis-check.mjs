// Check the road surface temperature model (js/roadwx.js) against real pavement sensors.
// Iowa DOT road weather stations (RWIS), archived by the Iowa Environmental Mesonet: free, no key.
// Weather inputs come from the Open-Meteo historical archive, like the app's forecast inputs.
//
// Run: node tools/rwis-check.mjs [start YYYY-MM-DD] [end YYYY-MM-DD] [station count]
// Nothing is saved; the results print to the terminal.

import { surfaceTemp } from '../js/roadwx.js';

const [start = '2026-01-05', end = '2026-02-15', count = '12'] = process.argv.slice(2);
const fToC = (f) => (f - 32) * 5 / 9;

async function get(url, kind = 'json') {
  for (let tries = 0; tries < 3; tries++) {
    const r = await fetch(url);
    if (r.ok) return kind === 'json' ? r.json() : r.text();
    await new Promise((res) => setTimeout(res, 3000));
  }
  throw new Error(`${url} failed`);
}

const stations = (await get('https://mesonet.agron.iastate.edu/geojson/network/IA_RWIS.geojson')).features
  .filter((f) => f.properties.archive_begin && f.properties.archive_begin < start)
  .sort((a, b) => a.id.localeCompare(b.id));
const step = Math.max(1, Math.floor(stations.length / +count));
const picked = stations.filter((_, i) => i % step === 0).slice(0, +count);

const rows = []; // { obs, air, h }
for (const st of picked) {
  const [lon, lat] = st.geometry.coordinates;
  const txt = await get(`https://mesonet.agron.iastate.edu/cgi-bin/request/rwis.py?network=IA_RWIS&stations=${st.id}` +
    `&sts=${start}T00:00Z&ets=${end}T00:00Z&vars=tfs0&what=txt&tz=UTC`, 'text');
  const byHour = new Map();
  for (const line of txt.split('\n').slice(1)) {
    const [, t, v] = line.split(',');
    if (!t || v === '' || v === 'M' || isNaN(+v)) continue;
    const c = fToC(+v);
    if (c < -45 || c > 60) continue;
    const hr = t.slice(0, 13); // "YYYY-MM-DD HH"
    const b = byHour.get(hr) || []; b.push(c); byHour.set(hr, b);
  }
  const wx = await get(`https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}&start_date=${start}&end_date=${end}` +
    '&hourly=temperature_2m,dew_point_2m,cloud_cover,wind_speed_10m,shortwave_radiation&timezone=GMT');
  const h = wx.hourly;
  let n = 0;
  for (let i = 0; i < h.time.length; i++) {
    const obs = byHour.get(h.time[i].replace('T', ' ').slice(0, 13));
    if (!obs || h.temperature_2m[i] == null) continue;
    obs.sort((a, b) => a - b);
    let s24 = 0, n24 = 0;
    for (let k = Math.max(0, i - 23); k <= i; k++) if (h.temperature_2m[k] != null) { s24 += h.temperature_2m[k]; n24++; }
    const hour = { airT: h.temperature_2m[i], dew: h.dew_point_2m[i], cloud: h.cloud_cover[i], wind: h.wind_speed_10m[i], sw: h.shortwave_radiation[i], air24: s24 / n24 };
    rows.push({ obs: obs[obs.length >> 1], air: hour.airT, h: hour });
    n++;
  }
  if (!process.argv.includes('--quiet')) console.log(`${st.id.padEnd(6)} ${st.properties.sname.slice(0, 28).padEnd(28)} ${n} hours`);
}

function score(model, filter = () => true) {
  let n = 0, bias = 0, mae = 0, hit = 0, miss = 0, falseAlarm = 0, freezeObs = 0;
  for (const r of rows) {
    if (!filter(r)) continue;
    const ts = model(r.h);
    const e = ts - r.obs;
    n++; bias += e; mae += Math.abs(e);
    const o = r.obs <= 0, m = ts <= 0;
    if (o) freezeObs++;
    if (o && m) hit++; else if (o) miss++; else if (m) falseAlarm++;
  }
  return { n, bias: bias / n, mae: mae / n, pod: hit / (hit + miss), far: falseAlarm / Math.max(1, hit + falseAlarm), freezeObs };
}
const fmt = (s) => `n=${String(s.n).padStart(6)}  bias ${s.bias.toFixed(2).padStart(6)} °C  MAE ${s.mae.toFixed(2)} °C  ` +
  `freezing caught ${(s.pod * 100).toFixed(0)}%  false freezing ${(s.far * 100).toFixed(0)}%`;

const groups = {
  all: () => true,
  night: (r) => r.h.sw < 20,
  'night, clear & calm': (r) => r.h.sw < 20 && r.h.cloud < 30 && r.h.wind < 10,
  day: (r) => r.h.sw >= 20,
  'day, sunny (>400 W/m²)': (r) => r.h.sw > 400,
  'near freezing (air -3..3 °C)': (r) => Math.abs(r.air) <= 3,
};
const model = (h) => surfaceTemp(h, { paved: true });
const airOnly = (h) => h.airT;
console.log(`\nRWIS check ${start} → ${end}, ${picked.length} stations, ${rows.length} station-hours\n`);
for (const [name, f] of Object.entries(groups)) {
  console.log(name);
  console.log('  model      ' + fmt(score(model, f)));
  console.log('  air temp   ' + fmt(score(airOnly, f)));
}

// --fit: try other coefficients for the same model shape, plus pavement heat storage (pull toward the last 24 h of air)
const cand = (k, c, g, m) => (h) => {
  const calm = 1 / (1 + h.wind / 15), clear = 1 - h.cloud / 100;
  let ts = h.airT + m * (h.air24 - h.airT);
  if (h.sw < 20) ts -= k * clear * calm + c; else ts += (h.sw / 1000) * g;
  return ts;
};
const ci = process.argv.indexOf('--cand');
if (ci > 0) {
  const [k, c, g, m] = process.argv[ci + 1].split(',').map(Number);
  console.log(`\ncandidate ${k},${c},${g},${m}`);
  for (const [name, f] of Object.entries(groups)) console.log(name.padEnd(30) + fmt(score(cand(k, c, g, m), f)));
}
if (process.argv.includes('--fit')) {
  const cand2 = (k, c, g, m) => (h) => {
    const calm = 1 / (1 + h.wind / 15), clear = 1 - h.cloud / 100;
    let ts = h.airT + m * (h.air24 - h.airT);
    if (h.sw < 20) ts -= k * clear * calm + c; else ts += (h.sw / 1000) * g;
    return ts;
  };
  let best = null;
  for (const k of [0, 0.5, 1, 1.5, 2, 2.5, 3]) for (const c of [-0.6, -0.3, 0, 0.2, 0.4]) for (const g of [6, 8, 10, 12, 14, 16]) for (const m of [0, 0.2, 0.3, 0.4, 0.5]) {
    const sc = score(cand2(k, c, g, m));
    if (!best || sc.mae < best.sc.mae) best = { k, c, g, m, sc };
  }
  console.log(`\nbest fit: night cooling ${best.k}·clear·calm + ${best.c}, day gain ${best.g}, 24 h pull ${best.m}`);
  for (const [name, f] of Object.entries(groups)) console.log(name.padEnd(30) + fmt(score(cand(best.k, best.c, best.g, best.m), f)));
}
