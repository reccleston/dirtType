// Builds samples/replay-demo/: a made-up 1.8 km ride in Sensor Logger's export format, so tools/ride-replay.mjs
// runs before any real ride is recorded. Everything is invented: the trails, soil, weather and the ground truth.
//
//   node tools/make-replay-sample.mjs        (then: node tools/ride-replay.mjs samples/replay-demo/demo-ride.zip --offline)
//
// The made-up ground, riding east:
//   0–400 m      residential street, asphalt                  truth: Road
//   400–1000 m   dirt track                                   truth: Tacky
//   1000–1400 m  dirt singletrack along a creek               truth: Muddy (the rider slows down)
//   1400–1800 m  gravel track up the far side                 truth: Firm
// The accelerometer is shaped like the app's own simulator (js/vibration.js simulatedRms): softer ground damps it.

import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { deflateRawSync, crc32 } from 'node:zlib';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installFetch, readExport, loadRecording, parseNotes, parseTrip, replay } from './ride-replay.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'samples', 'replay-demo');
const T0 = Date.UTC(2026, 10, 14, 20, 0, 0); // 2 pm in the made-up place's time zone
const TZ = 'America/Chicago';
const LAT = 40.0003, LON0 = -100.0105; // a made-up spot in open country (same as tools/trail-check.mjs)
const M_PER_DEG_LON = 111320 * Math.cos((LAT * Math.PI) / 180);

// Seeded random numbers, so the sample is the same every time.
let seed = 7;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());

const STRETCHES = [
  { to: 400, truth: 'road', pos: 0, rough: 0.1, speed: 6.0, tags: { highway: 'residential', surface: 'asphalt', name: 'Demo Street' } },
  { to: 1000, truth: 'tacky', pos: 1, rough: 0.45, speed: 4.5, tags: { highway: 'track', surface: 'dirt', tracktype: 'grade3', name: 'Demo Track' } },
  { to: 1400, truth: 'muddy', pos: 3, rough: 0.6, speed: 2.6, tags: { highway: 'path', surface: 'dirt', 'mtb:scale': '1', bicycle: 'yes', name: 'Creek Trail' } },
  { to: 1800, truth: 'firm', pos: 0, rough: 0.5, speed: 4.8, tags: { highway: 'track', surface: 'gravel', tracktype: 'grade2', name: 'Demo Track' } },
];
const stretchAt = (d) => STRETCHES.find((s) => d < s.to) || STRETCHES.at(-1);
// The path wiggles a little north and south so it isn't a ruler line.
const at = (d) => ({ lat: LAT + (Math.sin(d / 180) * 12) / 111320, lon: LON0 + d / M_PER_DEG_LON });

// ---- the ride: 1 Hz GPS, 50 Hz accelerometer
const loc = [], acc = [];
let d = 0, t = 0, warm = 0;
while (d < 1800) {
  const s = stretchAt(d);
  warm = Math.min(1, warm + 0.1); // pedal away from the start
  const v = s.speed * warm * (1 + 0.08 * Math.sin(t / 9));
  const p = at(d);
  const noise = () => gauss() * 1.5 / 111320;
  loc.push({ t, lat: p.lat + noise(), lon: p.lon + noise(), speed: v, acc: 4 + rand() * 3 });
  // Vibration for the coming second, shaped like the app's simulator: (0.6 + speed) * 1.4 * roughness * damping
  const truePos = s.truth === 'road' ? 0 : s.pos;
  const rms = (0.6 + v) * 1.4 * Math.exp(1.2 * (s.rough - 0.5)) * Math.exp(-0.45 * truePos) * Math.exp((rand() - 0.5) * 0.35);
  for (let k = 0; k < 50; k++) {
    const sd = rms / Math.sqrt(3);
    acc.push({ t: t + k / 50, x: gauss() * sd, y: gauss() * sd, z: gauss() * sd });
  }
  d += v; t += 1;
}
const ns = (s) => (BigInt(T0) * 1000000n + BigInt(Math.round(s * 1e9))).toString();
const f = (v, n) => v.toFixed(n);
const files = {
  'Metadata.csv': 'version,device name,recording epoch time,recording time,recording timezone,platform,appVersion,standardisation\n' +
    `4,Demo phone,${T0},${new Date(T0).toISOString().slice(0, 19).replace('T', '_').replace(/:/g, '-')},${TZ},ios,1.40,false\n`,
  'Location.csv': 'time,seconds_elapsed,bearingAccuracy,speedAccuracy,verticalAccuracy,horizontalAccuracy,speed,bearing,altitude,longitude,latitude\n' +
    loc.map((r) => [ns(r.t), f(r.t, 3), 10, 0.5, 4, f(r.acc, 1), f(r.speed, 2), 90, 800, f(r.lon, 7), f(r.lat, 7)].join(',')).join('\n') + '\n',
  'Accelerometer.csv': 'time,seconds_elapsed,z,y,x\n' + acc.map((r) => [ns(r.t), f(r.t, 3), f(r.z, 4), f(r.y, 4), f(r.x, 4)].join(',')).join('\n') + '\n',
  'Annotation.csv': 'time,seconds_elapsed,text\n' + `${ns(tAtDist(1400))},${f(tAtDist(1400), 3)},firm again on the gravel climb\n`,
};
function tAtDist(dist) { let dd = 0, tt = 0, w = 0; while (dd < dist) { const s = stretchAt(dd); w = Math.min(1, w + 0.1); dd += s.speed * w * (1 + 0.08 * Math.sin(tt / 9)); tt++; } return tt; }

// ---- a zip like Sensor Logger's (deflated CSVs in a folder)
function zip(entries) {
  const parts = [], dir = [];
  let off = 0;
  for (const [name, text] of entries) {
    const raw = Buffer.from(text), data = deflateRawSync(raw), nb = Buffer.from(name);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8);
    h.writeUInt32LE(crc32(raw), 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(nb.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(crc32(raw), 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(nb.length, 28); c.writeUInt32LE(off, 42);
    parts.push(h, nb, data); dir.push(c, nb);
    off += 30 + nb.length + data.length;
  }
  const cd = Buffer.concat(dir), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(entries.length, 8); e.writeUInt16LE(entries.length, 10);
  e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, e]);
}

// ---- notes as the rider would write them (one wrong guess about where the mud starts is realistic, but keep it simple)
const notes = `# Made-up notes for the demo ride. Times are minutes:seconds since Sensor Logger started.
0:00 road     street out of town
${mmss(tAtDist(400))} tacky    dirt track, good grip
${mmss(tAtDist(1000))} muddy    creek trail, sticky mud, slowed right down
# 1400 m: the "firm" annotation made in Sensor Logger on the ride covers the gravel climb
`;
function mmss(s) { return `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`; }

mkdirSync(OUT, { recursive: true });
rmSync(join(OUT, 'replay-cache.json'), { force: true });
writeFileSync(join(OUT, 'demo-ride.zip'), zip(Object.entries(files).map(([n, v]) => [`demo-ride_2026-11-14_20-00-00/${n}`, v])));
writeFileSync(join(OUT, 'notes.txt'), notes);

// ---- the made-up world the model sees, answered in place of the real servers and saved as the replay cache
const ways = [
  { id: 9001, from: 0, to: 400 }, { id: 9002, from: 400, to: 1000 }, { id: 9003, from: 1000, to: 1400 }, { id: 9004, from: 1400, to: 1800 },
];
function overpass() {
  const nodes = [], els = [];
  let nid = 1;
  const shared = new Map();
  for (const w of ways) {
    const ids = [];
    for (let dd = w.from; dd <= w.to + 0.1; dd += 25) {
      const key = Math.round(dd);
      if (!shared.has(key)) { const p = at(dd); shared.set(key, nid); nodes.push({ type: 'node', id: nid++, lat: +p.lat.toFixed(7), lon: +p.lon.toFixed(7) }); }
      ids.push(shared.get(key));
    }
    els.push({ type: 'way', id: w.id, nodes: ids, tags: stretchAt((w.from + w.to) / 2).tags });
  }
  return { version: 0.6, elements: [...els, ...nodes] };
}
function weather(url) {
  const u = new URL(url);
  const start = Date.parse(u.searchParams.get('start_date') + 'T00:00Z'), end = Date.parse(u.searchParams.get('end_date') + 'T23:00Z');
  const h = { time: [] };
  const vars = u.searchParams.get('hourly').split(',');
  for (const v of vars) h[v] = [];
  for (let tt = start; tt <= end; tt += 3600e3) {
    const hrs = (tt - T0) / 3600e3, hod = (new Date(tt).getUTCHours() + 18) % 24; // local hour
    h.time.push(new Date(tt).toISOString().slice(0, 16));
    const rain = hrs > -44 && hrs < -36 ? 2.5 : 0; // a wet evening two days before the ride
    const val = {
      precipitation: rain, soil_moisture_0_to_1cm: hrs > -44 ? 0.3 - Math.max(0, hrs + 36) * 0.001 : 0.2,
      soil_moisture_1_to_3cm: hrs > -44 ? 0.31 : 0.22, soil_temperature_0cm: 8 + 5 * Math.sin(((hod - 9) / 24) * 2 * Math.PI),
      temperature_2m: 9 + 6 * Math.sin(((hod - 9) / 24) * 2 * Math.PI), et0_fao_evapotranspiration: hod > 8 && hod < 17 ? 0.08 : 0.01,
      cloud_cover: rain ? 100 : 30, wind_speed_10m: 12, shortwave_radiation: hod > 7 && hod < 17 ? 300 * Math.sin(((hod - 7) / 10) * Math.PI) : 0,
      dew_point_2m: 3, snowfall: 0, snow_depth: 0, weather_code: rain ? 61 : 2,
    };
    for (const v of vars) h[v].push(+(val[v] ?? 0).toFixed(3));
  }
  return { latitude: LAT, longitude: LON0, elevation: 790, hourly: h };
}
function elevation(url) {
  const u = new URL(url);
  const lats = u.searchParams.get('latitude').split(',').map(Number), lons = u.searchParams.get('longitude').split(',').map(Number);
  // Down to the creek at ~1200 m, then up the gravel climb.
  return { elevation: lons.map((lon, i) => { const dd = (lon - LON0) * M_PER_DEG_LON; return +(800 - 20 * Math.exp(-(((dd - 1200) / 300) ** 2)) + (lats[i] - LAT) * 2000).toFixed(1); }) };
}
const soil = {
  Table: [
    ['muname', 'compname', 'comppct_r', 'hydgrp', 'drainagecl', 'claytotal_r', 'sandtotal_r', 'silttotal_r', 'om_r'],
    ['Demo silt loam, 0 to 6 percent slopes', 'Demo', '85', 'C', 'Somewhat poorly drained', '24', '15', '61', '2.5'],
  ],
};
const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
const responder = async (url) => {
  if (/overpass/.test(url)) return json(overpass());
  if (/open-meteo\.com\/v1\/forecast/.test(url)) return json(weather(url));
  if (/open-meteo\.com\/v1\/elevation/.test(url)) return json(elevation(url));
  if (/SDMDataAccess/i.test(url)) return json(soil);
  return new Response('not in the demo', { status: 404 }); // canopy, vector tiles: unknown, as outside the US
};
const net = installFetch({ cachePath: join(OUT, 'replay-cache.json'), responder });
const { files: f2 } = readExport(join(OUT, 'demo-ride.zip'));
const rec = loadRecording(f2);
const { ALL } = await import('../js/model.js');
const result = await replay(rec, { notes: parseNotes(notes) });
net.save();

// The app's own trip file as it would have saved it on the ride. Pretend vibration was off that day: the model alone.
const gpx = `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="dirtType" xmlns="http://www.topografix.com/GPX/1/1">\n<trk><name>dirtType trip</name><trkseg>\n` +
  result.rows.filter((r, i) => i % 2 === 0).map((r) => { const p = rec.fixes[r.i]; return `<trkpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}"><time>${new Date(r.t).toISOString()}</time><desc>${ALL[r.priorBest].label}</desc></trkpt>`; }).join('\n') +
  '\n</trkseg></trk>\n</gpx>\n';
writeFileSync(join(OUT, 'dirttype-trip-2026-11-14.gpx'), gpx);
console.log(`Wrote samples/replay-demo/: demo-ride.zip (${loc.length} GPS fixes, ${acc.length} accelerometer rows), notes.txt, ` +
  `dirttype-trip-2026-11-14.gpx (${parseTrip(gpx, ALL).length} points) and replay-cache.json.`);
