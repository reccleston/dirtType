// Open-Meteo elevation (~90 m DEM), batched and cached on a ~30 m grid.

const GRID = 0.0003;
const cache = new Map(); // key -> number

const keyOf = (p) => `${Math.round(p.lat / GRID)}:${Math.round(p.lon / GRID)}`;

/** Returns elevations (m) for points, in order. Unknown values come back null. */
export async function getElevations(points) {
  const missing = [];
  const seen = new Set();
  for (const p of points) {
    const k = keyOf(p);
    if (!cache.has(k) && !seen.has(k)) { seen.add(k); missing.push(p); }
  }
  for (let i = 0; i < missing.length; i += 100) {
    const chunk = missing.slice(i, i + 100);
    try {
      const u = new URL('https://api.open-meteo.com/v1/elevation');
      u.searchParams.set('latitude', chunk.map((p) => p.lat.toFixed(5)).join(','));
      u.searchParams.set('longitude', chunk.map((p) => p.lon.toFixed(5)).join(','));
      const res = await fetch(u);
      if (!res.ok) throw new Error(`elevation ${res.status}`);
      const { elevation } = await res.json();
      chunk.forEach((p, j) => cache.set(keyOf(p), elevation[j]));
    } catch (e) {
      console.warn('elevation lookup failed', e);
    }
  }
  return points.map((p) => cache.get(keyOf(p)) ?? null);
}
