// Fallback trail map from OpenFreeMap vector tiles (OpenStreetMap data in the OpenMapTiles schema).
// Free, no key, served from a CDN, CORS open. Used only when every Overpass server is resting (see osm.js).
//
// Less detail than Overpass: surface is only paved/unpaved, and there are no names or OSM ids.
// Ways get stable made-up (negative) ids, and junctions are rebuilt by matching coordinates (to ~1 m).

const TILEJSON = 'https://tiles.openfreemap.org/planet';
const Z = 14; // the most detailed zoom: every path and track
let tileUrl = null; // the template changes with each weekly build; read it from the TileJSON (cached a day)
const TEMPLATE_KEY = 'dirttype:ofm'; // the last template, for starting up with no signal (not a place)

/** The tile URL template ({z}/{x}/{y}) of OpenFreeMap's current build. Offline, the last one seen. */
let asking = null; // one TileJSON request at a time
export async function tileTemplate() {
  if (tileUrl && Date.now() - tileUrl.t < 864e5) return tileUrl.u;
  asking ??= (async () => {
    try {
      const r = await fetch(TILEJSON);
      if (!r.ok) throw new Error('OpenFreeMap ' + r.status);
      const j = await r.json();
      tileUrl = { u: j.tiles[0], t: Date.now() };
      try { localStorage.setItem(TEMPLATE_KEY, tileUrl.u); } catch { /* private mode */ }
    } catch (e) {
      const last = tileUrl?.u || localStorage.getItem(TEMPLATE_KEY);
      if (!last) throw e;
      tileUrl = { u: last, t: Date.now() - 864e5 + 6e4 }; // try the TileJSON again in a minute
    }
    return tileUrl.u;
  })().finally(() => { asking = null; });
  return asking;
}
const template = tileTemplate;

// ---- Minimal protobuf / Mapbox Vector Tile reader (only what the transportation layer needs) ----
function reader(buf) {
  const b = new Uint8Array(buf);
  let pos = 0;
  const varint = () => {
    let v = 0, shift = 0, byte;
    do { byte = b[pos++]; v += (byte & 0x7f) * 2 ** shift; shift += 7; } while (byte >= 0x80);
    return v;
  };
  return {
    get pos() { return pos; }, set pos(v) { pos = v; }, b, varint,
    end: b.length,
    skip(wire) {
      if (wire === 0) varint();
      else if (wire === 1) pos += 8;
      else if (wire === 2) pos += varint();
      else if (wire === 5) pos += 4;
      else throw new Error('vector tile: bad wire type');
    },
    str(len) { const s = new TextDecoder().decode(b.subarray(pos, pos + len)); pos += len; return s; },
    f32() { const v = new DataView(b.buffer, b.byteOffset + pos, 4).getFloat32(0, true); pos += 4; return v; },
    f64() { const v = new DataView(b.buffer, b.byteOffset + pos, 8).getFloat64(0, true); pos += 8; return v; },
  };
}
const zigzag = (n) => (n % 2 ? -(n + 1) / 2 : n / 2);

function readValue(r, end) {
  let v = null;
  while (r.pos < end) {
    const key = r.varint(), field = key >> 3, wire = key & 7;
    if (field === 1) v = r.str(r.varint());
    else if (field === 2) v = r.f32();
    else if (field === 3) v = r.f64();
    else if (field === 4 || field === 5) v = r.varint();
    else if (field === 6) v = zigzag(r.varint());
    else if (field === 7) v = !!r.varint();
    else r.skip(wire);
  }
  return v;
}

function packed(r) {
  const end = r.varint() + r.pos, out = [];
  while (r.pos < end) out.push(r.varint());
  return out;
}

/** Decode one layer by name: { extent, features: [{ type, props, geom: [[[x, y], ...], ...] }] } */
export function decodeLayer(buf, want) {
  return decodeLayers(buf, [want])[want] || { extent: 4096, features: [] };
}

/** Decode several layers at once: { name: { extent, features } } for the wanted names found in the tile. */
export function decodeLayers(buf, wanted) {
  const want = new Set(wanted), out = {};
  const r = reader(buf);
  while (r.pos < r.end) {
    const key = r.varint();
    if ((key >> 3) !== 3 || (key & 7) !== 2) { r.skip(key & 7); continue; }
    const end = r.varint() + r.pos;
    let name = null, extent = 4096;
    const keys = [], values = [], feats = [];
    while (r.pos < end) {
      const k = r.varint(), field = k >> 3;
      if (field === 1) name = r.str(r.varint());
      else if (field === 2) { const fe = r.varint() + r.pos; feats.push([r.pos, fe]); r.pos = fe; }
      else if (field === 3) keys.push(r.str(r.varint()));
      else if (field === 4) { const ve = r.varint() + r.pos; values.push(readValue(r, ve)); }
      else if (field === 5) extent = r.varint();
      else r.skip(k & 7);
    }
    if (!want.has(name)) continue;
    const features = feats.map(([s, e]) => {
      r.pos = s;
      let type = 0, tags = [], geomRaw = [];
      while (r.pos < e) {
        const k = r.varint(), field = k >> 3;
        if (field === 2) tags = packed(r);
        else if (field === 3) type = r.varint();
        else if (field === 4) geomRaw = packed(r);
        else r.skip(k & 7);
      }
      const props = {};
      for (let i = 0; i + 1 < tags.length; i += 2) props[keys[tags[i]]] = values[tags[i + 1]];
      // Geometry commands: MoveTo starts a new line, LineTo extends it
      const geom = [];
      let x = 0, y = 0, line = null;
      for (let i = 0; i < geomRaw.length;) {
        const cmd = geomRaw[i] & 7, count = geomRaw[i] >> 3;
        i++;
        if (cmd === 7) continue; // ClosePath
        for (let c = 0; c < count; c++) {
          x += zigzag(geomRaw[i++]); y += zigzag(geomRaw[i++]);
          if (cmd === 1) { line = [[x, y]]; geom.push(line); } else line?.push([x, y]);
        }
      }
      return { type, props, geom };
    });
    out[name] = { extent, features };
    r.pos = end;
  }
  return out;
}

// ---- OpenMapTiles transportation → OSM-style tags the model understands ----
const PATHS = new Set(['path', 'footway', 'cycleway', 'bridleway', 'pedestrian']);
const ROADS = new Set(['primary', 'secondary', 'tertiary']);
const MINOR = new Set(['residential', 'unclassified', 'living_street', 'road']);
export function toTags(p) {
  let highway = null;
  if (p.class === 'path') highway = PATHS.has(p.subclass) ? p.subclass : p.subclass ? null : 'path'; // no steps, platforms, corridors
  else if (p.class === 'track') highway = 'track';
  else if (p.class === 'service') highway = 'service';
  else if (p.class === 'minor') highway = MINOR.has(p.subclass) ? p.subclass : 'unclassified';
  else if (ROADS.has(p.class)) highway = p.class + (p.ramp ? '_link' : '');
  if (!highway || p.access === 'no') return null; // same exclusions as the Overpass query
  const t = { highway, _via: 'OpenFreeMap' }; // shown in popups: this came from the simplified map
  if (p.surface === 'paved' || p.surface === 'unpaved') t.surface = p.surface;
  if (p.brunnel === 'bridge') t.bridge = 'yes';
  if (p.brunnel === 'tunnel') t.tunnel = 'yes';
  if (p.service) t.service = p.service;
  if (p.bicycle) t.bicycle = p.bicycle;
  if (p.foot) t.foot = p.foot;
  if (p.mtb_scale) t['mtb:scale'] = p.mtb_scale;
  return t;
}

/** Cut a line to the tile's own square [0, extent] (tiles overlap a little; this avoids doubled segments). */
function clipToTile(line, ext) {
  const inside = ([x, y]) => x >= 0 && x <= ext && y >= 0 && y <= ext;
  const cross = (a, b) => { // where segment a→b meets the square's edge
    let t0 = 0, t1 = 1;
    const dx = b[0] - a[0], dy = b[1] - a[1];
    for (const [p, q] of [[-dx, a[0]], [dx, ext - a[0]], [-dy, a[1]], [dy, ext - a[1]]]) {
      if (p === 0) { if (q < 0) return null; continue; }
      const r = q / p;
      if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; } else { if (r < t0) return null; if (r < t1) t1 = r; }
    }
    return [a[0] + t0 * dx, a[1] + t0 * dy, a[0] + t1 * dx, a[1] + t1 * dy];
  };
  const out = [];
  let cur = null;
  for (let i = 1; i < line.length; i++) {
    const c = cross(line[i - 1], line[i]);
    if (!c) { cur = null; continue; }
    const p0 = [c[0], c[1]], p1 = [c[2], c[3]];
    if (!cur) { cur = [p0]; out.push(cur); }
    cur.push(p1);
    if (!inside(line[i])) cur = null;
  }
  return out.filter((l) => l.length > 1);
}

const nodeId = (lat, lon) => -(1 + Math.round((lat + 90) * 1e5) * 36000001 + Math.round((lon + 180) * 1e5));

const z14 = new Map(); // "x/y" -> Promise<{ nodes, ways }>
function loadZ14(tx, ty) {
  const key = `${tx}/${ty}`;
  if (!z14.has(key)) {
    z14.set(key, (async () => {
      const url = (await template()).replace('{z}', Z).replace('{x}', tx).replace('{y}', ty);
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 20000);
      let buf;
      try {
        const r = await fetch(url, { signal: ctl.signal });
        if (r.status === 204 || r.status === 404) return { nodes: [], ways: [] }; // empty (sea, desert)
        if (!r.ok) throw new Error('OpenFreeMap ' + r.status);
        buf = await r.arrayBuffer();
      } finally { clearTimeout(timer); }
      const { extent, features } = decodeLayer(buf, 'transportation');
      const n = 2 ** Z;
      const toLL = ([x, y]) => {
        const lon = ((tx + x / extent) / n) * 360 - 180;
        const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (ty + y / extent)) / n))) * 180) / Math.PI;
        return { lat: +lat.toFixed(6), lon: +lon.toFixed(6) };
      };
      const nodes = new Map(), ways = [];
      features.forEach((f, fi) => {
        if (f.type !== 2) return; // lines only
        const tags = toTags(f.props);
        if (!tags) return;
        f.geom.flatMap((l) => clipToTile(l, extent)).forEach((line, li) => {
          const ids = [];
          for (const pt of line) {
            const ll = toLL(pt), id = nodeId(ll.lat, ll.lon);
            if (ids[ids.length - 1] === id) continue;
            if (!nodes.has(id)) nodes.set(id, { type: 'node', id, ...ll });
            ids.push(id);
          }
          if (ids.length > 1) ways.push({ type: 'way', id: -(1e15 + (ty * n + tx) * 800000 + fi * 8 + Math.min(li, 7)), nodes: ids, tags });
        });
      });
      return { nodes: [...nodes.values()], ways };
    })().catch((e) => { z14.delete(key); throw e; }));
  }
  return z14.get(key);
}

/** The trail map for a lat/lon box, in the same shape osm.js keeps Overpass answers ({ elements }). */
export async function vectorArea(s, w, n, e) {
  const N = 2 ** Z;
  const tx = (lon) => Math.floor(((lon + 180) / 360) * N);
  const ty = (lat) => Math.floor(((1 - Math.log(Math.tan((lat * Math.PI) / 180) + 1 / Math.cos((lat * Math.PI) / 180)) / Math.PI) / 2) * N);
  const jobs = [];
  for (let x = tx(w); x <= tx(e - 1e-9); x++) for (let y = ty(n); y <= ty(s + 1e-9); y++) jobs.push(loadZ14(x, y));
  const parts = await Promise.all(jobs);
  const nodes = new Map(), ways = new Map();
  for (const p of parts) {
    for (const nd of p.nodes) nodes.set(nd.id, nd);
    for (const wy of p.ways) ways.set(wy.id, wy);
  }
  return { elements: [...nodes.values(), ...ways.values()], source: 'OpenFreeMap' };
}
