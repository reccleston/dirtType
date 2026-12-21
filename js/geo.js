// Small geodesy helpers. Points are {lat, lon}. Distances are in meters.

const R = 6371000;
const toRad = (d) => (d * Math.PI) / 180;
const toDeg = (r) => (r * 180) / Math.PI;

export function haversine(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Initial bearing a→b in degrees, 0..360 */
export function bearing(a, b) {
  const y = Math.sin(toRad(b.lon - a.lon)) * Math.cos(toRad(b.lat));
  const x =
    Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat)) -
    Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(toRad(b.lon - a.lon));
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/** Smallest absolute difference between two bearings, 0..180 */
export function angleDiff(a, b) {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/** Project p onto segment a-b (local flat approximation). Returns {t, dist, point}. */
export function projectOnSegment(p, a, b) {
  const kx = Math.cos(toRad(p.lat)) * 111320;
  const ky = 110540;
  const ax = (a.lon - p.lon) * kx, ay = (a.lat - p.lat) * ky;
  const bx = (b.lon - p.lon) * kx, by = (b.lat - p.lat) * ky;
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const px = ax + t * dx, py = ay + t * dy;
  return {
    t,
    dist: Math.hypot(px, py),
    point: { lat: a.lat + t * (b.lat - a.lat), lon: a.lon + t * (b.lon - a.lon) },
  };
}

/** Cumulative distances along a polyline */
export function cumulative(points) {
  const out = [0];
  for (let i = 1; i < points.length; i++) out.push(out[i - 1] + haversine(points[i - 1], points[i]));
  return out;
}

/** Point at distance d along polyline (with precomputed cumulative array) */
export function pointAt(points, cum, d) {
  if (d <= 0) return points[0];
  const total = cum[cum.length - 1];
  if (d >= total) return points[points.length - 1];
  let i = 1;
  while (cum[i] < d) i++;
  const seg = cum[i] - cum[i - 1] || 1;
  const t = (d - cum[i - 1]) / seg;
  const a = points[i - 1], b = points[i];
  const q = { lat: a.lat + t * (b.lat - a.lat), lon: a.lon + t * (b.lon - a.lon) };
  if (a.ele != null && b.ele != null) q.ele = a.ele + t * (b.ele - a.ele); // keeps a route's own elevation (GPX, BRouter)
  return q;
}

/** Nearest location on polyline: {index (segment start), t, dist, along, point} */
export function nearestOnPolyline(points, cum, p, fromIndex = 0, toIndex = points.length - 1) {
  let best = null;
  for (let i = Math.max(0, fromIndex); i < Math.min(points.length - 1, toIndex); i++) {
    const r = projectOnSegment(p, points[i], points[i + 1]);
    if (!best || r.dist < best.dist) {
      best = { index: i, t: r.t, dist: r.dist, point: r.point, along: cum[i] + r.t * (cum[i + 1] - cum[i]) };
    }
  }
  return best;
}

/** Slice polyline between distances d0 and d1 */
export function slice(points, cum, d0, d1) {
  const out = [pointAt(points, cum, d0)];
  for (let i = 0; i < points.length; i++) if (cum[i] > d0 && cum[i] < d1) out.push(points[i]);
  out.push(pointAt(points, cum, d1));
  return out;
}

export function fmtDist(m) {
  if (m < 1000) return `${Math.round(m)} m`;
  return `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
}

/** Elevation, written the same way everywhere it's shown (strip headers on the ride panel and the route panel) */
export function fmtEle(m) {
  return `Elev ${Math.round(m)} m`;
}
