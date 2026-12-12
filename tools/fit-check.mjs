// Checks the bike computer exports without a device or network:
//  - builds a course from the demo GPX with made-up terrain, writes it, then decodes it with an independent
//    FIT reader (header, CRCs, every definition and data message) and checks records and cues;
//  - round-trips the Garmin code through decodeCode, which mirrors bike/garmin/source/Profile.mc.
// Run: node tools/fit-check.mjs [out-folder]   (writes test-course.fit/.tcx/.gpx there if given)

import { readFileSync, writeFileSync } from 'node:fs';
import { garminCode, decodeCode, fitCourse, tcxCourse, gpxCourse, terrainRuns } from '../js/bikeexport.js';
import { crc16 } from '../bike/wahoo/fitcourse.js';
import { cumulative } from '../js/geo.js';

// Demo route points (the published sample), parsed simply
const gpx = readFileSync(new URL('../samples/calmer-than.gpx', import.meta.url), 'utf8');
const points = [...gpx.matchAll(/<trkpt lat="([-\d.]+)" lon="([-\d.]+)"[^>]*>(?:\s*<ele>([-\d.]+)<\/ele>)?/g)]
  .map((m) => ({ lat: +m[1], lon: +m[2], ele: m[3] != null ? +m[3] : null }));
const cum = cumulative(points);
const length = cum[cum.length - 1];
const route = { points, cum, length, etaAt: (d) => d / 5 };

// Made-up terrain every 100 m: a repeating pattern with some ice and some short blips
const chunks = [];
for (let d = 0, i = 0; d < length; d += 100, i++) {
  const best = [5, 5, 1, 1, 3, 2, 0, 5, 4, 1][Math.floor(i / 7) % 10];
  const blip = i % 23 === 0 ? 3 : best;
  chunks.push({ d0: d, d1: Math.min(length, d + 100), trip: { summary: { best: blip, hazard: { risk: i % 50 < 4 ? 0.6 : 0 } } } });
}

let fails = 0;
const check = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) fails++; };

// ---- Garmin code ----
const g = garminCode(chunks, length);
const dec = decodeCode(g.code);
check(dec && Math.abs(dec.total - length) <= 10, `code total ${dec?.total} m vs route ${Math.round(length)} m`);
const end = dec.runs[dec.runs.length - 1].d1;
check(Math.abs(end - length) <= 50, `code runs end at ${end} m`);
const raw = terrainRuns(chunks);
const stateAt = (runs, d) => runs.find((r) => d >= r.d0 && d < r.d1);
let agree = 0, n = 0;
for (let d = 25; d < length - 50; d += 50) { const a = stateAt(raw, d), b = stateAt(dec.runs, d); n++; if (a && b && a.best === b.best && a.ice === b.ice) agree++; }
check(agree / n > 0.9, `code matches the analysis at ${Math.round((agree / n) * 100)}% of 50 m steps`);
console.log('  test code for the Garmin simulator:', g.code);
check(g.parts[0].length <= 780 && g.parts[1].length <= 780 && /^[0-9A-Z]+$/.test(g.code), `code is ${g.code.length} chars (${g.parts.filter(Boolean).length} field(s)), letters and digits only`);

// ---- FIT course ----
const fit = fitCourse(route, chunks, 'calmer than!');
const outDir = process.argv[2];
if (outDir) writeFileSync(`${outDir}/test-course.fit`, fit);
const dv = new DataView(fit.buffer);
const hsize = fit[0], dataSize = dv.getUint32(4, true);
check(hsize === 14 && String.fromCharCode(...fit.slice(8, 12)) === '.FIT', 'header: 14 bytes, ".FIT"');
check(crc16(fit.slice(0, 12)) === dv.getUint16(12, true), 'header CRC');
check(hsize + dataSize + 2 === fit.length, `data size ${dataSize} matches file length ${fit.length}`);
check(crc16(fit.slice(0, fit.length - 2)) === dv.getUint16(fit.length - 2, true), 'file CRC');

// Independent message reader
const defs = {}, counts = {}, recs = [], cues = [];
let pos = hsize;
while (pos < hsize + dataSize) {
  const h = fit[pos++];
  if (h & 0x80) throw new Error('compressed timestamps not expected');
  const local = h & 0x0f;
  if (h & 0x40) {
    const arch = fit[pos + 1], global = dv.getUint16(pos + 2, arch === 0), nf = fit[pos + 4];
    pos += 5;
    const fields = [];
    for (let i = 0; i < nf; i++) { fields.push({ num: fit[pos], size: fit[pos + 1], type: fit[pos + 2] }); pos += 3; }
    defs[local] = { global, fields };
  } else {
    const d = defs[local];
    if (!d) throw new Error('data before definition');
    const v = {};
    for (const f of d.fields) {
      const b = fit.slice(pos, pos + f.size);
      if (f.type === 0x07) v[f.num] = new TextDecoder().decode(b).replace(/\0.*$/, '');
      else if (f.size === 1) v[f.num] = b[0];
      else if (f.size === 2) v[f.num] = dv.getUint16(pos, true);
      else if (f.type === 0x85) v[f.num] = dv.getInt32(pos, true);
      else v[f.num] = dv.getUint32(pos, true);
      pos += f.size;
    }
    counts[d.global] = (counts[d.global] || 0) + 1;
    if (d.global === 20) recs.push(v);
    if (d.global === 32) cues.push(v);
    if (d.global === 0) check(v[0] === 6, 'file_id type = course');
    if (d.global === 31) check(v[5] === 'calmer than!' && v[4] === 2, `course name "${v[5]}", sport cycling`);
  }
}
check(pos === hsize + dataSize, 'messages end exactly at the data size');
check(recs.length === points.length, `${recs.length} records for ${points.length} route points`);
const lat0 = (recs[0][0] * 180) / 2 ** 31, dist1 = recs[recs.length - 1][5] / 100;
check(Math.abs(lat0 - points[0].lat) < 1e-6 && Math.abs(dist1 - length) < 1, `first point and total distance (${dist1.toFixed(0)} m) round-trip`);
let mono = true;
for (let i = 1; i < recs.length; i++) if (recs[i][5] < recs[i - 1][5] || recs[i][253] < recs[i - 1][253]) mono = false;
check(mono, 'record distance and time never go backwards');
check(cues.length > 5 && cues.every((c) => c[6].length > 0 && new TextEncoder().encode(c[6]).length <= 15), `${cues.length} cues, names fit 16 bytes`);
console.log('  first cues:', cues.slice(0, 6).map((c) => `${(c[4] / 100000).toFixed(2)} km ${c[6]}${c[5] === 5 ? ' (danger)' : ''}`).join(' | '));
console.log('  messages:', JSON.stringify(counts));
// ---- TCX and GPX (same cues) ----
const tcx = tcxCourse(route, chunks, 'calmer than!'), gpxOut = gpxCourse(route, chunks, 'calmer than!');
if (outDir) { writeFileSync(`${outDir}/test-course.tcx`, tcx); writeFileSync(`${outDir}/test-course.gpx`, gpxOut); }
const tNames = [...tcx.matchAll(/<CoursePoint><Name>([^<]*)<\/Name>/g)].map((m) => m[1]);
check(tNames.length === cues.length && tNames.every((n) => n.length <= 10), `TCX: ${tNames.length} course points, names 10 chars or less (${tNames.slice(0, 3).join(' | ')})`);
check((tcx.match(/<Trackpoint>/g) || []).length === points.length && !/NaN|undefined/.test(tcx), 'TCX: every route point, no NaN');
check((gpxOut.match(/<wpt /g) || []).length === cues.length && (gpxOut.match(/<trkpt /g) || []).length === points.length && !/NaN|undefined/.test(gpxOut), 'GPX: a waypoint per cue and every route point');
console.log(fails ? `\n${fails} check(s) failed` : '\nall checks passed');
process.exit(fails ? 1 : 0);
