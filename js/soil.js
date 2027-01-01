// USDA Soil Data Access (SSURGO): surface soil texture and drainage at a point.
// US only. Outside the US, or if the service is down, returns null and the model leans on other inputs.

import { fetchIn, resting } from './net.js';
import { keep } from './store.js';

const URL_SDA = 'https://SDMDataAccess.sc.egov.usda.gov/Tabular/post.rest';
const GRID = 0.004; // ~400 m
const mem = new Map();
const rest = resting(); // a silent or failing service is left alone for a while; the model works without soil
const soilListeners = new Set();
/** Called whenever a new soil lookup finishes (so screens drawn without it can refresh). */
export const onSoilArrived = (fn) => soilListeners.add(fn);

export function getSoil(p) {
  const y = Math.round(p.lat / GRID) * GRID;
  const x = Math.round(p.lon / GRID) * GRID;
  const key = `soil:${y.toFixed(4)}:${x.toFixed(4)}`;
  if (!mem.has(key)) {
    let cached = null;
    try { cached = JSON.parse(localStorage.getItem(key) || 'null'); } catch {}
    const job = cached !== null
      ? Promise.resolve(cached.v)
      : query(key, y, x).then((v) => {
          keep(key, JSON.stringify({ v }));
          setTimeout(() => soilListeners.forEach((fn) => fn()), 0);
          return v;
        }).catch((e) => { mem.delete(key); if (e !== RESTING) console.warn('soil lookup failed', e); return null; });
    mem.set(key, job);
  }
  return mem.get(key);
}

// The soil service is slow-ish, so run at most 4 lookups at once.
let running = 0;
const waiting = [];
const RESTING = new Error('soil service is resting');
async function query(key, lat, lon) {
  if (rest.is(key)) throw RESTING;
  if (running >= 4) await new Promise((r) => waiting.push(r));
  running++;
  try {
    if (rest.is(key)) throw RESTING; // it stopped answering while this one waited its turn
    const v = await runQuery(lat, lon);
    rest.ok(key);
    return v;
  } catch (e) {
    if (e !== RESTING) rest.fail(key, e);
    throw e;
  } finally { running--; waiting.shift()?.(); }
}

async function runQuery(lat, lon) {
  const sql = `SELECT mu.muname, c.compname, c.comppct_r, c.hydgrp, c.drainagecl,
      h.claytotal_r, h.sandtotal_r, h.silttotal_r, h.om_r
    FROM SDA_Get_Mukey_from_intersection_with_WktWgs84('point(${lon.toFixed(5)} ${lat.toFixed(5)})') k
    JOIN mapunit mu ON mu.mukey = k.mukey
    JOIN component c ON c.mukey = mu.mukey
    JOIN chorizon h ON h.cokey = c.cokey
    WHERE h.hzdept_r = 0
    ORDER BY c.comppct_r DESC`;
  const res = await fetchIn(12000, URL_SDA, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'JSON+COLUMNNAME', query: sql }),
  });
  if (!res.ok) throw new Error(`SDA ${res.status}`);
  const j = await res.json();
  if (!j.Table || j.Table.length < 2) return null; // no survey here (e.g. outside the US)
  const [cols, ...rows] = j.Table;
  const recs = rows.map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i]])));

  // Weighted average over components that have texture data.
  let w = 0, clay = 0, sand = 0, silt = 0, om = 0, omW = 0;
  for (const r of recs) {
    const pct = +r.comppct_r || 0;
    if (r.claytotal_r == null || !pct) continue;
    w += pct; clay += pct * r.claytotal_r; sand += pct * (+r.sandtotal_r || 0); silt += pct * (+r.silttotal_r || 0);
    if (r.om_r != null) { om += pct * r.om_r; omW += pct; }
  }
  const top = recs[0];
  const firstWith = (k) => recs.find((r) => r[k])?.[k] ?? null;
  if (!w) {
    return { name: top.muname, clay: null, sand: null, silt: null, organic: null, hydgrp: firstWith('hydgrp'), drainage: firstWith('drainagecl'), texture: null };
  }
  const soil = {
    name: top.muname,
    clay: clay / w, sand: sand / w, silt: silt / w,
    organic: omW ? om / omW : null,
    hydgrp: firstWith('hydgrp'),
    drainage: firstWith('drainagecl'),
  };
  soil.texture = textureClass(soil.sand, soil.silt, soil.clay);
  return soil;
}

/** USDA texture triangle (simplified) */
export function textureClass(sand, silt, clay) {
  if (clay >= 40) return silt >= 40 ? 'silty clay' : sand > 45 ? 'sandy clay' : 'clay';
  if (clay >= 27) return sand > 45 ? 'sandy clay loam' : silt > 40 ? 'silty clay loam' : 'clay loam';
  if (clay >= 20 && sand > 45) return 'sandy clay loam';
  if (silt >= 80 && clay < 12) return 'silt';
  if (silt >= 50) return 'silt loam';
  if (sand >= 85) return 'sand';
  if (sand >= 70) return 'loamy sand';
  if (sand >= 52 || (clay < 7 && silt < 50)) return 'sandy loam';
  return 'loam';
}
