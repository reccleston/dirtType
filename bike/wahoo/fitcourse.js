// FIT course file writer: a route plus named course points ("Muddy 400 m") at each terrain change.
// Wahoo ELEMNT (ACE / BOLT 3 / ROAM 3) lists course points in the route's cue sheet with their name;
// Garmin Edge shows them in "Up Ahead". Plain ES module, no dependencies; used by the web app (js/bikeexport.js)
// and checked by tools/fit-check.mjs.
//
// FIT basics: 14-byte header, then definition + data messages (little endian), then a CRC-16 of everything.
// Message numbers and fields below are from the FIT profile (file_id 0, course 31, lap 19, event 21,
// record 20, course_point 32).

const FIT_EPOCH = 631065600; // 1989-12-31T00:00:00Z in Unix seconds
const T = { enum: 0x00, uint8: 0x02, uint16: 0x84, sint32: 0x85, uint32: 0x86, string: 0x07 };
const SIZE = { [T.enum]: 1, [T.uint8]: 1, [T.uint16]: 2, [T.sint32]: 4, [T.uint32]: 4 };

/** Course point types (FIT enum course_point) used here */
export const POINT = { generic: 0, danger: 5 }; // danger: used for ice

const CRC_TABLE = [0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401, 0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400];
export function crc16(bytes, crc = 0) {
  for (const b of bytes) {
    let tmp = CRC_TABLE[crc & 0xf]; crc = (crc >> 4) & 0x0fff; crc = crc ^ tmp ^ CRC_TABLE[b & 0xf];
    tmp = CRC_TABLE[crc & 0xf]; crc = (crc >> 4) & 0x0fff; crc = crc ^ tmp ^ CRC_TABLE[(b >> 4) & 0xf];
  }
  return crc;
}

const semicircles = (deg) => Math.round((deg * 2 ** 31) / 180);
const fitTime = (ms) => Math.round(ms / 1000) - FIT_EPOCH;

class Writer {
  constructor() { this.bytes = []; this.defs = new Map(); }
  u8(v) { this.bytes.push(v & 0xff); }
  u16(v) { this.u8(v); this.u8(v >> 8); }
  u32(v) { this.u16(v & 0xffff); this.u16(Math.floor(v / 65536) & 0xffff); }
  str(s, n) { // UTF-8, null-padded to n bytes, always null-terminated
    const b = new TextEncoder().encode(s).slice(0, n - 1);
    for (let i = 0; i < n; i++) this.u8(i < b.length ? b[i] : 0);
  }
  /** fields: [[fieldNum, baseType, size?]] */
  define(local, global, fields) {
    this.u8(0x40 | local); this.u8(0); this.u8(0); this.u16(global); this.u8(fields.length);
    for (const [num, type, size] of fields) { this.u8(num); this.u8(size ?? SIZE[type]); this.u8(type); }
    this.defs.set(local, fields);
  }
  data(local, values) {
    this.u8(local);
    const fields = this.defs.get(local);
    fields.forEach(([, type, size], i) => {
      const v = values[i];
      if (type === T.string) this.str(v ?? '', size);
      else if (SIZE[type] === 1) this.u8(v ?? 0xff);
      else if (SIZE[type] === 2) this.u16(v ?? 0xffff);
      else if (type === T.sint32) this.u32(v == null ? 0x7fffffff : v < 0 ? v + 2 ** 32 : v);
      else this.u32(v ?? 0xffffffff);
    });
  }
}

/**
 * points: [{ lat, lon, ele?, dist (m), time (ms) }] along the route, in order.
 * coursePoints: [{ lat, lon, dist, time, name, type? }] (type from POINT, default generic).
 * Returns a Uint8Array with the .fit file.
 */
export function encodeCourse({ name = 'dirtType', points, coursePoints = [], created = Date.now() }) {
  if (!points || points.length < 2) throw new Error('A course needs at least 2 points');
  const w = new Writer();
  const first = points[0], last = points[points.length - 1];
  const hasEle = points.every((p) => p.ele != null);

  // file_id: a course file
  w.define(0, 0, [[0, T.enum], [1, T.uint16], [2, T.uint16], [4, T.uint32]]);
  w.data(0, [6, 255, 0, fitTime(created)]); // type=course, manufacturer=development
  // course: name and sport
  w.define(1, 31, [[5, T.string, 16], [4, T.enum]]);
  w.data(1, [name, 2]); // sport=cycling
  // lap: the whole course
  w.define(2, 19, [[253, T.uint32], [2, T.uint32], [3, T.sint32], [4, T.sint32], [5, T.sint32], [6, T.sint32], [7, T.uint32], [8, T.uint32], [9, T.uint32]]);
  const elapsed = Math.max(1, Math.round((last.time - first.time) / 1000)) * 1000; // scale 1000
  w.data(2, [fitTime(first.time), fitTime(first.time), semicircles(first.lat), semicircles(first.lon), semicircles(last.lat), semicircles(last.lon), elapsed, elapsed, Math.round(last.dist * 100)]);
  // event: timer start
  w.define(3, 21, [[253, T.uint32], [0, T.enum], [1, T.enum]]);
  w.data(3, [fitTime(first.time), 0, 0]); // event=timer, type=start
  // records: the route itself
  const rec = [[253, T.uint32], [0, T.sint32], [1, T.sint32], [5, T.uint32]];
  if (hasEle) rec.push([2, T.uint16]); // altitude, scale 5, offset 500
  w.define(4, 20, rec);
  for (const p of points) {
    const v = [fitTime(p.time), semicircles(p.lat), semicircles(p.lon), Math.round(p.dist * 100)];
    if (hasEle) v.push(Math.max(0, Math.min(65534, Math.round((p.ele + 500) * 5))));
    w.data(4, v);
  }
  // course points: the terrain cues
  w.define(5, 32, [[254, T.uint16], [1, T.uint32], [2, T.sint32], [3, T.sint32], [4, T.uint32], [5, T.enum], [6, T.string, 16]]);
  coursePoints.forEach((c, i) => w.data(5, [i, fitTime(c.time), semicircles(c.lat), semicircles(c.lon), Math.round(c.dist * 100), c.type ?? POINT.generic, c.name]));
  // event: timer stop
  w.data(3, [fitTime(last.time), 0, 4]); // type=stop_all

  const body = w.bytes;
  const header = [14, 0x20, 0, 0, 0, 0, 0, 0, 0x2e, 0x46, 0x49, 0x54, 0, 0]; // size, protocol 2.0, profile, data size, ".FIT", crc
  const profile = 2132; header[2] = profile & 0xff; header[3] = profile >> 8;
  const n = body.length; header[4] = n & 0xff; header[5] = (n >> 8) & 0xff; header[6] = (n >> 16) & 0xff; header[7] = (n >>> 24) & 0xff;
  const hc = crc16(header.slice(0, 12)); header[12] = hc & 0xff; header[13] = hc >> 8;
  const all = [...header, ...body];
  const c = crc16(all);
  all.push(c & 0xff, c >> 8);
  return new Uint8Array(all);
}
