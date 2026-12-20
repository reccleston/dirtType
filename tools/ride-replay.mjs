// Replay a real ride recorded with the Sensor Logger iPhone app through dirtType's own model, at home.
//
//   node tools/ride-replay.mjs <export.zip | folder> [--notes notes.txt] [--trip dirttype-trip.gpx]
//                              [--hike] [--offline] [--csv out.csv] [--cache file.json] [--block 250]
//
// What it does:
//  - Reads the Sensor Logger export (Location.csv, Accelerometer.csv, Metadata.csv, Annotation.csv if present).
//  - Runs the recorded GPS track through the app's terrain model the way the app runs a loaded route
//    (js/assess.js assessPath: trail map, soil, weather at the ride's time, slope, canopy), 50 m at a time.
//  - Feeds the accelerometer through the app's own MotionSensor (1 s RMS windows), SurfaceSense (pavement or
//    not) and VibrationAnalyzer (how soft the dirt is),
//    once per GPS fix, exactly as the app does on a live ride, and fuses the result into the call.
//  - Compares, stretch by stretch: your notes on the real ground, the model alone, the model + vibration,
//    and (with --trip) what the app actually showed on the ride (its "Save GPX" trip file).
//
// Every outside request is saved to replay-cache.json next to the export (keep rides in routes/, which is
// git-ignored), so the first run asks the servers once and later runs are offline and repeatable.
// notes.txt and the app's trip file (dirttype-trip-*.gpx) are picked up from that folder too.
// --offline never touches the network. Nothing here prints or saves coordinates.
//
// Notes file: one line per change of ground, in order; each lasts until the next line.
//   0:00 road            minutes:seconds since the recording started (or h:mm:ss)
//   2:15 tacky  under the trees
//   1.2km muddy          distance along the ride (m, km or mi)
//   2:41pm soft          clock time on the phone (needs Metadata.csv for the time zone)
//   3:30 icy             "icy" sets the ice flag for that stretch without changing the ground
// Words: firm, tacky, soft, muddy, sloppy, road (also dry, hardpack, mud, wet, paved, pavement, asphalt).
// Sensor Logger annotations (tap "Annotate" while riding) that start with one of those words count too.

import { readFileSync, writeFileSync, existsSync, statSync, readdirSync, mkdirSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// ---------------------------------------------------------------- browser stand-ins
// The app's modules expect a browser. localStorage lives in memory (nothing from your phone leaks in:
// no saved reports, so no per-trail corrections); IndexedDB is missing, which the app already handles.
// Node can't decode the terrain PNGs, so the app's "terrain tile failed" warnings are expected: hide them.
for (const k of ['warn', 'error']) {
  const orig = console[k].bind(console);
  console[k] = (...a) => { if (!/terrain tile/.test(String(a[0]))) orig(...a); };
}
if (!globalThis.localStorage) {
  const m = new Map();
  globalThis.localStorage = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

/**
 * fetch with a disk cache. Keyed by method, URL and body. Terrain PNG tiles are refused (node can't decode
 * them; the app then asks the Open-Meteo elevation API instead, as it does when tiles fail in a browser).
 * responder(url, init) can answer misses (the synthetic sample uses it); offline makes a miss fail.
 */
export function installFetch({ cachePath = null, offline = false, responder = null } = {}) {
  const realFetch = globalThis.__realFetch || globalThis.fetch;
  globalThis.__realFetch = realFetch;
  // Cache entries: { f: 2, status, type, body, b64 } (b64: binary body, e.g. vector tiles). Older entries
  // stored binary bodies as text, which broke them, so they're dropped.
  const loaded = cachePath && existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, 'utf8')) : {};
  const cache = Object.fromEntries(Object.entries(loaded).filter(([, v]) => v.f === 2));
  const stats = { hits: 0, fetched: 0, failed: 0, hosts: {} };
  let dirty = Object.keys(cache).length !== Object.keys(loaded).length;
  const isText = (type) => /json|text|xml|javascript/i.test(type || '');
  const toResponse = (e) => new Response(e.b64 ? Buffer.from(e.body, 'base64') : e.body, { status: e.status, headers: { 'content-type': e.type || '' } });
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body == null ? '' : String(init.body);
    const host = new URL(url).hostname;
    const key = `${method} ${url}${body ? '\n' + body : ''}`;
    const note = (ok) => { const h = (stats.hosts[host] ||= { ok: 0, failed: 0 }); ok ? h.ok++ : h.failed++; };
    if (/elevation-tiles-prod/.test(url)) return new Response('', { status: 404 });
    const hit = cache[key];
    if (hit) { stats.hits++; note(hit.status < 400); return toResponse(hit); }
    let res = responder ? await responder(url, { method, body }) : null;
    if (!res) {
      if (offline) { stats.failed++; note(false); throw new TypeError(`offline: ${host} is not in the replay cache`); }
      const headers = { ...(init.headers || {}), 'User-Agent': 'dirtType-ride-replay (dev tool)' };
      try {
        res = await realFetch(url, { ...init, headers });
      } catch (e) { stats.failed++; note(false); throw e; }
      stats.fetched++;
    }
    const type = res.headers.get('content-type') || '';
    const buf = Buffer.from(await res.arrayBuffer());
    const b64 = !isText(type);
    const entry = { f: 2, status: res.status, type, body: b64 ? buf.toString('base64') : buf.toString('utf8'), b64 };
    // A trail-map server that answers 200 with something other than JSON (an error page) is having trouble:
    // say what it sent, and don't keep it.
    const badMap = /overpass/.test(host) && res.ok && !/^\s*\{/.test(entry.body);
    if (badMap) {
      // Overpass's error pages are XHTML; the useful part is the "Error: …" paragraph.
      const words = entry.body.replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const i = words.search(/error|remark|rate|too many|timeout/i);
      console.warn(`replay: ${host} sent ${type || 'no type'}, not map data: ${words.slice(Math.max(0, i), Math.max(0, i) + 300)}`);
    }
    note(res.ok && !badMap);
    // Keep answers that will be the same next time; not rate limits or server trouble.
    if (!badMap && res.status < 500 && res.status !== 429 && res.status !== 403) { cache[key] = entry; dirty = true; }
    return toResponse(entry);
  };
  return {
    stats,
    save() {
      if (!cachePath || !dirty) return false;
      mkdirSync(dirname(cachePath), { recursive: true });
      writeFileSync(cachePath, JSON.stringify(cache));
      return true;
    },
  };
}

// ---------------------------------------------------------------- reading the export
/** Files in a zip (stored or deflated) as { name: Buffer }. Enough for Sensor Logger's exports. */
export function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not a zip file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = {};
  for (let k = 0; k < count; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad zip directory');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/') || /(^|\/)__MACOSX\//.test(name)) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + csize);
    out[name] = method === 0 ? data : method === 8 ? inflateRawSync(data) : null;
  }
  return out;
}

/** CSV text → array of objects (by header name; Sensor Logger columns move around between versions). */
export function parseCsv(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const split = (l) => {
    const out = []; let cur = '', q = false;
    for (let i = 0; i < l.length; i++) {
      const c = l[i];
      if (q) { if (c === '"' && l[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
      else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
    }
    out.push(cur);
    return out;
  };
  const head = split(lines[0]).map((h) => h.trim());
  return lines.slice(1).map((l) => Object.fromEntries(split(l).map((v, i) => [head[i], v])));
}

/** Sensor Logger export (zip or unzipped folder) → { files: { 'Location.csv': text, ... }, name } */
export function readExport(path) {
  const files = {};
  if (statSync(path).isDirectory()) {
    const walk = (d) => { for (const f of readdirSync(d, { withFileTypes: true })) f.isDirectory() ? walk(join(d, f.name)) : (files[f.name] = readFileSync(join(d, f.name), 'utf8')); };
    walk(path);
  } else {
    for (const [name, buf] of Object.entries(unzip(readFileSync(path)))) if (buf) files[basename(name)] = buf.toString('utf8');
  }
  return { files, name: basename(path).replace(/\.zip$/i, '') };
}

const num = (v) => (v === '' || v == null ? NaN : Number(v));
const ms = (r) => (r.time ? Number(BigInt(r.time.split('.')[0]) / 1000000n) : NaN);

export function loadRecording(files) {
  const need = (n) => { if (!files[n]) throw new Error(`${n} is missing from the export (turn on Location and Accelerometer in Sensor Logger)`); return parseCsv(files[n]); };
  const meta = files['Metadata.csv'] ? parseCsv(files['Metadata.csv'])[0] || {} : {};
  const fixes = need('Location.csv').map((r) => ({
    t: ms(r), lat: num(r.latitude), lon: num(r.longitude),
    speed: num(r.speed), accuracy: num(r.horizontalAccuracy), alt: num(r.altitude),
  })).filter((f) => isFinite(f.t) && isFinite(f.lat) && isFinite(f.lon) && !(f.accuracy > 50)).sort((a, b) => a.t - b.t);
  // iOS Accelerometer.csv is acceleration without gravity, in m/s², the same as Safari's devicemotion
  // `acceleration`. Android's TotalAcceleration.csv includes gravity: the app's own high-pass filter handles that.
  let accelName = 'Accelerometer.csv', withGravity = false;
  if (!files[accelName] && files['TotalAcceleration.csv']) { accelName = 'TotalAcceleration.csv'; withGravity = true; }
  const accel = need(accelName).map((r) => ({ t: ms(r), x: num(r.x), y: num(r.y), z: num(r.z) }))
    .filter((a) => isFinite(a.t) && isFinite(a.x)).sort((a, b) => a.t - b.t);
  const annotations = files['Annotation.csv'] ? parseCsv(files['Annotation.csv']).map((r) => ({
    t: ms(r), text: (r.text ?? r.annotation ?? r.label ?? Object.values(r).find((v) => isNaN(Number(v))) ?? '').trim(),
  })).filter((a) => isFinite(a.t) && a.text) : [];
  const start = Number(meta['recording epoch time']) || fixes[0]?.t || accel[0]?.t;
  return { meta, fixes, accel, withGravity, annotations, start, tz: meta['recording timezone'] || undefined };
}

// ---------------------------------------------------------------- your notes
const WORDS = {
  firm: 0, dry: 0, hardpack: 0, 'hard-packed': 0, hardpacked: 0, tacky: 1, soft: 2, damp: 2, muddy: 3, mud: 3, wet: 3,
  sloppy: 4, slop: 4, road: 5, paved: 5, pavement: 5, asphalt: 5, concrete: 5, icy: 'icy', ice: 'icy', frozen: 'icy',
};
function levelWord(text) {
  const w = text.toLowerCase().match(/^[a-z-]+/)?.[0];
  return w && w in WORDS ? WORDS[w] : null;
}

/** Notes text → [{ at: { s } | { m } | { clock }, level, icy, text }] */
export function parseNotes(text) {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const m = line.match(/^(\S+)\s+(.*)$/);
    if (!m) continue;
    const [, when, rest] = m;
    let at = null, k;
    if ((k = when.match(/^(\d+(?:\.\d+)?)(m|km|mi)$/i))) at = { m: +k[1] * { m: 1, km: 1000, mi: 1609.344 }[k[2].toLowerCase()] };
    else if ((k = when.match(/^(\d{1,2}):(\d{2})(am|pm)$/i))) at = { clock: ((+k[1] % 12) + (k[3].toLowerCase() === 'pm' ? 12 : 0)) * 60 + +k[2] };
    else if ((k = when.match(/^(?:(\d+):)?(\d+):(\d{2})$/))) at = { s: (+(k[1] || 0)) * 3600 + +k[2] * 60 + +k[3] };
    if (!at) { console.warn(`notes: can't read the time or distance in "${raw.trim()}"`); continue; }
    const lv = levelWord(rest);
    if (lv == null) { console.warn(`notes: no ground word (firm, tacky, soft, muddy, sloppy, road, icy) in "${raw.trim()}"`); continue; }
    out.push({ at, level: lv === 'icy' ? null : lv, icy: lv === 'icy', text: rest });
  }
  return out;
}

// ---------------------------------------------------------------- the replay
export async function replay(rec, { mode = 'bike', notes = [], trip = null, onProgress = () => {} } = {}) {
  const { MotionSensor, VibrationAnalyzer, SurfaceSense, liveEstimate } = await import('../js/vibration.js');
  const { assessPath } = await import('../js/assess.js');
  const { ensureArea } = await import('../js/osm.js');
  const { priorDist, fuse, summarize, ALL, hasHazard } = await import('../js/model.js');
  const { haversine } = await import('../js/geo.js');

  // 1. GPS: speed where the phone didn't give one, and distance along the ride.
  const fixes = rec.fixes;
  if (fixes.length < 5) throw new Error('fewer than 5 GPS fixes in Location.csv');
  let along = 0;
  fixes.forEach((f, i) => {
    const p = fixes[i - 1];
    if (p) {
      const d = haversine(p, f), dt = (f.t - p.t) / 1000;
      along += d < 300 ? d : 0; // a GPS jump isn't distance covered (same rule as the app's trip)
      if (!(f.speed >= 0) && dt > 0) f.speed = d / dt;
    }
    if (!(f.speed >= 0)) f.speed = 0;
    f.along = along;
    f.elapsed = (f.t - rec.start) / 1000;
  });
  const length = along;

  // 2. The model along the track, as the app does for a loaded route (50 m chunks, time = when you got there).
  const pts = [], cum = [];
  for (const f of fixes) if (!pts.length || f.along - cum[cum.length - 1] >= 1) { pts.push({ lat: f.lat, lon: f.lon }); cum.push(f.along); }
  if (pts.length < 2) throw new Error("the GPS track doesn't move");
  const tAt = (d) => { const i = fixes.findIndex((f) => f.along >= d); return (i < 0 ? fixes.at(-1) : fixes[i]).t; };
  const t0 = fixes[0].t;
  onProgress('Loading the trail map…');
  const mapErrors = [];
  for (let d = 0; d <= length + 999; d += 1000) {
    const p = pts[Math.max(0, cum.findIndex((c) => c >= Math.min(d, length)))] || pts.at(-1);
    await ensureArea(p, 1500).catch((e) => mapErrors.push(e.message));
  }
  onProgress('Running the model…');
  const chunks = await assessPath({ points: pts, cum, wayIds: null }, {
    time: t0, asOf: new Date(t0), mode, aspect: true, soilWait: 20000,
    etaAt: (d) => (tAt(d) - t0) / 1000,
  });
  const chunkAt = (d) => chunks.find((c) => d >= c.d0 && d < c.d1) || chunks.at(-1);

  // 3. Vibration: the app's MotionSensor on the recorded accelerometer, with its clock driven by the recording.
  const windows = [];
  let clock = 0;
  const realNow = performance.now;
  performance.now = () => clock;
  try {
    const sensor = new MotionSensor(({ rms }) => windows.push({ rms, t: clock }));
    clock = rec.accel[0]?.t ?? 0; sensor.last = clock;
    for (const a of rec.accel) {
      clock = a.t;
      const v = { x: a.x, y: a.y, z: a.z };
      sensor.onMotion(rec.withGravity ? { acceleration: null, accelerationIncludingGravity: v } : { acceleration: v });
    }
  } finally { performance.now = realNow; }
  const hz = rec.accel.length > 1 ? (rec.accel.length - 1) / ((rec.accel.at(-1).t - rec.accel[0].t) / 1000) : 0;

  // 4. Notes → a level for every fix.
  const clockMin = (t) => {
    const s = new Date(t).toLocaleTimeString('en-GB', { timeZone: rec.tz, hour12: false });
    const [h, m, sec] = s.split(':').map(Number); return h * 60 + m + sec / 60;
  };
  const marks = [
    ...notes.map((n) => ({ ...n, startD: noteStart(n) })),
    ...rec.annotations.map((a) => ({ ...a, lv: levelWord(a.text) })).filter((a) => a.lv != null).map((a) => ({
      level: a.lv === 'icy' ? null : a.lv, icy: a.lv === 'icy', text: a.text + ' (annotation)', startD: fixAtTime(a.t).along,
    })),
  ].filter((n) => n.startD != null).sort((a, b) => a.startD - b.startD);
  function fixAtTime(t) { return fixes.find((f) => f.t >= t) || fixes.at(-1); }
  function noteStart(n) {
    if (n.at.m != null) return n.at.m;
    if (n.at.s != null) return fixAtTime(rec.start + n.at.s * 1000).along;
    if (n.at.clock != null) { const f = fixes.find((x) => clockMin(x.t) >= n.at.clock - 1 / 120); return f ? f.along : null; }
    return null;
  }
  const truthAt = (d) => {
    let lvl = null, icy = false, note = null;
    for (const n of marks) {
      if (n.startD > d) break;
      if (n.icy) icy = true; else { lvl = n.level; icy = false; note = n; }
    }
    return { level: lvl, icy, note };
  };

  // 5. What the app showed on the ride (Save GPX trip file): nearest point in time.
  const tripAt = (t) => {
    if (!trip?.length) return null;
    let lo = 0, hi = trip.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; trip[m].t < t ? (lo = m + 1) : (hi = m); }
    const c = [trip[lo - 1], trip[lo]].filter(Boolean).sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t))[0];
    return Math.abs(c.t - t) < 15000 ? c : null;
  };

  // 6. Once per GPS fix, as the app's updateHere() does.
  const analyzer = new VibrationAnalyzer(), sense = new SurfaceSense();
  let wi = 0;
  const rows = fixes.map((f, i) => {
    const c = chunkAt(f.along);
    while (wi + 1 < windows.length && windows[wi + 1].t <= f.t) wi++;
    const w = windows[wi] && windows[wi].t <= f.t && f.t - windows[wi].t < 3000 ? windows[wi] : null;
    const { pd, post, surfEv, vibEv } = liveEstimate(c, { rms: w?.rms ?? null, speed: f.speed, mode, sense, analyzer, fuse, priorDist });
    const s = summarize(post), sp = summarize(pd);
    const truth = truthAt(f.along);
    const app = tripAt(f.t);
    return {
      i, t: f.t, elapsed: f.elapsed, along: f.along, step: i ? f.along - fixes[i - 1].along : 0, speed: f.speed,
      rms: w?.rms ?? null, surface: c.surface.label, paved: c.surface.paved, mapLoading: !!c.mapLoading,
      priorBest: sp.best, priorMean: c.prior.mean, best: s.best, confidence: s.confidence,
      vib: vibEv ? { note: vibEv.note, ratio: vibEv.ratio, position: vibEv.position } : analyzer.current?.warming ? { warming: true } : null,
      surf: surfEv ? { note: surfEv.note, ratio: surfEv.ratio, llr: surfEv.llr } : null,
      ice: hasHazard(c.prior.hazard), truth: truth.level, truthIcy: truth.icy, truthNote: truth.note,
      app: app ? app.best : null, appIce: app ? app.ice : null,
    };
  });

  const reasons = [...new Set(chunks.flatMap((c) => c.prior.reasons || []))];
  return {
    rows, chunks, windows, hz, length, marks, mapErrors, reasons, ALL,
    duration: (fixes.at(-1).t - fixes[0].t) / 1000,
    inputs: {
      map: chunks.some((c) => c.tags && !c.mapLoading && c.surface.known),
      weather: chunks.some((c) => c.wxSeries), soil: chunks.some((c) => c.soil),
      elevation: chunks.some((c) => c.ele != null), canopy: chunks.some((c) => c.ctx?.canopy != null),
    },
  };
}

/** The app's trip file (Save GPX): [{ t, best, ice }]. */
export function parseTrip(text, ALL) {
  const out = [];
  for (const m of text.matchAll(/<trkpt\b[^>]*>([\s\S]*?)<\/trkpt>/g)) {
    const t = Date.parse(m[1].match(/<time>([^<]+)<\/time>/)?.[1] ?? '');
    const desc = (m[1].match(/<desc>([^<]*)<\/desc>/)?.[1] ?? '').replace(/&lt;/g, '<').replace(/&amp;/g, '&');
    const best = ALL.findIndex((l) => desc.toLowerCase().startsWith(l.label.toLowerCase()));
    if (isFinite(t) && best >= 0) out.push({ t, best, ice: /ice flagged/i.test(desc) });
  }
  return out.sort((a, b) => a.t - b.t);
}

// ---------------------------------------------------------------- the report
const fmtT = (s) => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return (h ? `${h}:${String(m).padStart(2, '0')}` : `${m}`) + `:${String(x).padStart(2, '0')}`; };
const fmtD = (m) => (m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(2)} km`);

/** The level covering the most distance in rows (by key), or null. */
function dominant(rows, key) {
  const by = new Map();
  for (const r of rows) if (r[key] != null) by.set(r[key], (by.get(r[key]) || 0) + (r.step || 0.01));
  let best = null, bd = 0;
  for (const [k, d] of by) if (d > bd) { best = k; bd = d; }
  return best;
}
const median = (a) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** Split into stretches: at each note, else every `block` meters. */
export function stretches(result, block = 250) {
  const { rows, marks, length } = result;
  const cuts = marks.length ? [...new Set([0, ...marks.map((m) => m.startD).filter((d) => d > 0 && d < length)])].sort((a, b) => a - b)
    : Array.from({ length: Math.ceil(length / block) }, (_, i) => i * block);
  return cuts.map((d0, i) => {
    const d1 = cuts[i + 1] ?? Infinity;
    const rs = rows.filter((r) => r.along >= d0 && r.along < d1);
    if (!rs.length) return null;
    const ratios = rs.map((r) => r.vib?.ratio).filter((v) => v != null);
    const sratios = rs.map((r) => r.surf?.ratio).filter((v) => v != null);
    return {
      d0, d1: Math.min(d1, length), e0: rs[0].elapsed, e1: rs.at(-1).elapsed, rows: rs,
      truth: dominant(rs, 'truth'), truthIcy: rs.some((r) => r.truthIcy), prior: dominant(rs, 'priorBest'), fused: dominant(rs, 'best'),
      app: dominant(rs, 'app'), appIce: rs.some((r) => r.appIce), modelIce: rs.some((r) => r.ice), surface: dominant(rs, 'surface'),
      vibRatio: median(ratios), vibN: ratios.length, surfRatio: median(sratios), warming: rs.some((r) => r.vib?.warming), paved: rs.every((r) => r.paved),
      speed: median(rs.map((r) => r.speed)), note: rs.find((r) => r.truthNote)?.truthNote?.text ?? null,
    };
  }).filter(Boolean);
}

/** Distance-weighted share of rows where `key` matches the notes (exact and within one level). */
function score(rows, key) {
  let n = 0, hit = 0, near = 0;
  for (const r of rows) {
    if (r.truth == null || r[key] == null) continue;
    const w = r.step || 0; n += w;
    if (r[key] === r.truth) hit += w;
    const road = r[key] === 5 || r.truth === 5;
    if (road ? r[key] === r.truth : Math.abs(r[key] - r.truth) <= 1) near += w;
  }
  return n ? { exact: hit / n, near: near / n, dist: n } : null;
}

export function report(result, rec, { block = 250 } = {}) {
  const L = (i) => (i == null ? '–' : result.ALL[i].label);
  const out = [];
  const when = new Date(rec.fixes[0].t).toLocaleString('en-US', { timeZone: rec.tz, dateStyle: 'medium', timeStyle: 'short' });
  out.push(`Ride: ${when}${rec.tz ? ` (${rec.tz})` : ''} · ${fmtD(result.length)} · ${fmtT(result.duration)} · ${rec.fixes.length} GPS fixes · accelerometer ${result.hz.toFixed(0)} Hz`);
  const yes = (b) => (b ? 'yes' : 'NO');
  const I = result.inputs;
  out.push(`Model inputs: trail map ${yes(I.map)}, weather ${yes(I.weather)}, soil ${yes(I.soil)}, elevation ${yes(I.elevation)}, canopy ${yes(I.canopy)}`);
  if (result.mapErrors.length) out.push(`  trail map trouble: ${[...new Set(result.mapErrors)].join('; ')}`);
  const warm = result.rows.find((r) => r.vib && !r.vib.warming);
  out.push(`Vibration: ${result.windows.length} one-second windows; ` + (warm ? `the app's estimate starts at ${fmtT(warm.elapsed)} (it needs 20 s of riding on dirt first)` : 'never warmed up (needs 20 s of riding on dirt above ~4 km/h)'));
  if (result.marks.length) out.push(`Your notes: ${result.marks.length} (${result.marks.filter((m) => /annotation/.test(m.text)).length} from Sensor Logger annotations)`);
  out.push('');

  const S = stretches(result, block);
  const hasApp = S.some((s) => s.app != null);
  const cols = ['Time', 'Distance', 'Map says', 'Notes', 'Model', '+Vibration', 'Vibration feel', ...(hasApp ? ['App showed'] : [])];
  const feel = (s) => [
    s.surfRatio != null && `${s.surfRatio.toFixed(2)}× pavement`,
    s.vibRatio != null && `${s.vibRatio.toFixed(2)}× usual ${s.vibRatio < 0.78 ? '(damped)' : s.vibRatio > 1.28 ? '(harsher)' : ''}`.trim(),
  ].filter(Boolean).join(', ') || (s.warming ? 'warming up' : '–');
  const ice = (b) => (b ? ' ❄' : '');
  const table = S.map((s) => [
    `${fmtT(s.e0)}–${fmtT(s.e1)}`, `${fmtD(s.d0)}–${fmtD(s.d1)}`, s.surface || '–',
    L(s.truth) + ice(s.truthIcy), L(s.prior) + ice(s.modelIce), L(s.fused), feel(s), ...(hasApp ? [L(s.app) + ice(s.appIce)] : []),
  ]);
  const wid = cols.map((c, i) => Math.max(c.length, ...table.map((r) => r[i].length)));
  const line = (r) => r.map((v, i) => v.padEnd(wid[i])).join('  ').trimEnd();
  out.push(line(cols), wid.map((w) => '─'.repeat(w)).join('  '), ...table.map(line), '');

  // Where they disagree, in words.
  const flags = [];
  const off = (a, b) => a != null && b != null && a !== b;
  for (const s of S) {
    const where = `${fmtT(s.e0)}–${fmtT(s.e1)} (${fmtD(s.d0)}–${fmtD(s.d1)})`;
    const parts = [];
    if (s.truth != null) {
      if (off(s.prior, s.truth)) parts.push(`you said ${L(s.truth)}, the model said ${L(s.prior)}`);
      if (s.fused !== s.prior) {
        const better = Math.abs((s.fused % 5) - s.truth) < Math.abs((s.prior % 5) - s.truth);
        parts.push(`vibration moved it to ${L(s.fused)} (${s.fused === s.truth ? 'matching' : better ? 'closer to' : 'further from'} your note)`);
      } else if (off(s.prior, s.truth) && s.vibRatio != null) {
        parts.push(`vibration (${s.vibRatio.toFixed(2)}× usual) didn't change it`);
      }
      if (s.truthIcy !== s.modelIce) parts.push(s.truthIcy ? 'you noted ice the model missed' : 'the model flagged ice you didn\'t note');
    } else if (s.fused !== s.prior) {
      parts.push(`model said ${L(s.prior)}, vibration moved it to ${L(s.fused)} (${feel(s)})`);
    }
    if (hasApp && s.app != null && s.app !== s.fused) parts.push(`on the ride the app showed ${L(s.app)}, the replay gives ${L(s.fused)}`);
    if (parts.length) flags.push(`• ${where}: ${parts.join('; ')}.`);
  }
  out.push(flags.length ? 'Disagreements:' : 'No disagreements.', ...flags);

  const sp = score(result.rows, 'priorBest'), sf = score(result.rows, 'best'), sa = score(result.rows, 'app');
  if (sp) {
    const pc = (v) => `${Math.round(v * 100)}%`;
    out.push('', `Agreement with your notes over ${fmtD(sp.dist)}: model ${pc(sp.exact)} (within a level ${pc(sp.near)}), ` +
      `model + vibration ${pc(sf.exact)} (${pc(sf.near)})` + (sa ? `, app on the ride ${pc(sa.exact)} (${pc(sa.near)})` : '') + '.');
  }
  if (result.reasons.length) out.push('', 'Model reasons seen on this ride:', ...result.reasons.slice(0, 12).map((r) => `  - ${r}`));
  return out.join('\n');
}

export function toCsv(result) {
  const L = (i) => (i == null ? '' : result.ALL[i].key);
  const head = 'elapsed_s,along_m,speed_ms,rms,surface,paved,model,model_mean,fused,confidence,vib_ratio,vib_note,ice,notes,notes_icy,app';
  const q = (s) => (s == null ? '' : /[",]/.test(s) ? `"${String(s).replace(/"/g, '""')}"` : s);
  return [head, ...result.rows.map((r) => [
    r.elapsed.toFixed(1), r.along.toFixed(1), r.speed.toFixed(2), r.rms?.toFixed(3) ?? '', q(r.surface), r.paved ? 1 : 0,
    L(r.priorBest), r.priorMean.toFixed(2), L(r.best), r.confidence.toFixed(2), r.vib?.ratio?.toFixed(2) ?? '', q(r.vib?.note ?? (r.vib?.warming ? 'warming up' : '')),
    r.ice ? 1 : 0, L(r.truth), r.truthIcy ? 1 : 0, L(r.app),
  ].join(','))].join('\n') + '\n';
}

// ---------------------------------------------------------------- command line
async function main(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--hike' || a === '--offline' || a === '-h' || a === '--help') args[a.replace(/^-+/, '')] = true;
    else if (a.startsWith('--')) args[a.slice(2)] = argv[++i];
    else args._.push(a);
  }
  if (args.help || args.h || !args._[0]) {
    console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
    return 0;
  }
  const src = resolve(args._[0]);
  const { files, name } = readExport(src);
  // The folder holding the export can also hold notes.txt, the app's trip GPX and the replay cache.
  const dir = statSync(src).isDirectory() ? src : dirname(src);
  const notesPath = args.notes || (existsSync(join(dir, 'notes.txt')) ? join(dir, 'notes.txt') : null);
  const tripPath = args.trip || readdirSync(dir).map((f) => join(dir, f)).find((f) => /dirttype-trip.*\.gpx$/i.test(f)) || null;
  const cachePath = resolve(args.cache || join(dir, 'replay-cache.json'));
  const net = installFetch({ cachePath, offline: !!args.offline });

  const rec = loadRecording(files);
  const notes = notesPath ? parseNotes(readFileSync(notesPath, 'utf8')) : [];
  const { ALL } = await import('../js/model.js');
  const trip = tripPath ? parseTrip(readFileSync(tripPath, 'utf8'), ALL) : null;
  const result = await replay(rec, { mode: args.hike ? 'hike' : 'bike', notes, trip, onProgress: (m) => process.stderr.write(m + '\n') });
  console.log(report(result, rec, { block: Number(args.block) || 250 }));
  if (args.csv) { writeFileSync(args.csv, toCsv(result)); console.log(`\nPer-second rows: ${args.csv}`); }
  const saved = net.save();
  const hosts = Object.entries(net.stats.hosts).map(([h, s]) => `${h} ${s.ok}${s.failed ? `/${s.failed} failed` : ''}`).join(', ');
  console.log(`\nRequests: ${net.stats.hits} from the cache, ${net.stats.fetched} over the network${hosts ? ` (${hosts})` : ''}.` +
    (saved ? ` Saved them to ${cachePath.replace(ROOT + '/', '')}.` : ''));
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e.message); process.exit(1); });
}
