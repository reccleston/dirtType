// Your own condition reports, stored on the device. Nearby, recent reports pull predictions toward what you saw.

import { haversine } from './geo.js';
import { ROAD_INDEX } from './model.js';

// level: 0..4 dirt ladder, 5 = road, or 'icy' (a hazard flag, not a ground type)

const KEY = 'dirttype:reports';

export function loadReports() {
  let all;
  try { all = JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; }
  // v1 saved "Frozen" as level 5. Level 5 is now Road, so convert old ones to the Icy flag.
  let changed = false;
  for (const r of all) if (!r.v) { if (r.level === 5) r.level = 'icy'; r.v = 2; changed = true; }
  if (changed) localStorage.setItem(KEY, JSON.stringify(all));
  return all;
}

export function addReport({ lat, lon, level, t = Date.now(), source = 'live' }) {
  const all = loadReports();
  all.push({ lat, lon, level, t, source, v: 2 });
  localStorage.setItem(KEY, JSON.stringify(all));
  return all;
}

export function clearReports() {
  localStorage.removeItem(KEY);
}

export function exportReports() {
  return JSON.stringify(loadReports(), null, 2);
}

/**
 * Evidence from reports near p at time t.
 * Weight falls off with distance (~120 m) and age (about a day, longer in wet weather).
 * Rain since the report also weakens it, because conditions have changed.
 */
export function reportEvidence(p, t, { wetness = 0.3, rainSince = () => 0 } = {}) {
  const out = [];
  const ageTau = (wetness > 0.5 ? 48 : 24) * 3600e3;
  for (const r of loadReports()) {
    if (r.t > t + 60e3) continue; // ignore reports "from the future" when looking at a past date
    const d = haversine(p, r);
    if (d > 500) continue;
    // You saw it with your own eyes: a fresh report within ~30 m is near-decisive.
    let w = 0.97 * Math.exp(-Math.max(0, d - 30) / 120) * Math.exp(-Math.max(0, t - r.t) / ageTau);
    const rain = rainSince(r.t);
    if (rain > 3 && typeof r.level === 'number' && r.level < 3) w *= Math.exp(-rain / 8); // rain since a "dry" report
    if (r.level === 'icy') w *= Math.exp(-(t - r.t) / (8 * 3600e3)); // ice changes within hours
    if (w < 0.03) continue;
    out.push(
      r.level === 'icy' ? { icy: true, weight: w, label: 'report' }
        : r.level === ROAD_INDEX ? { road: true, weight: w, label: 'report' }
        : { position: r.level, sigma: 0.45, weight: w, label: 'report' },
    );
  }
  return out;
}
