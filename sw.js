// Service worker: keep the app shell, recently seen map tiles and terrain tiles available offline.
// OpenFreeMap vector tiles (the "Offline" background map) are kept here too, and saved areas' copies are read first.
// Live data (weather, soil, trail map) always goes to the network; the app caches what it needs itself.

const VERSION = 'dirttype-v66';
const SHELL = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest', 'privacy.html', 'terms.html', 'samples/calmer-than.gpx', 'icons/icon.svg', 'icons/icon-192.png',
  'js/app.js', 'js/assess.js', 'js/canopy.js', 'js/vectortiles.js', 'js/basemap.js', 'js/offline.js', 'js/wave.js', 'js/bikeexport.js', 'bike/wahoo/fitcourse.js', 'js/elevation.js', 'js/explore.js', 'js/geo.js', 'js/lookahead.js', 'js/model.js',
  'js/osm.js', 'js/reports.js', 'js/review.js', 'js/rides.js', 'js/check.js', 'js/compare.js', 'js/compareui.js', 'js/docs.js', 'js/journal.js', 'js/roadwx.js', 'js/search.js', 'js/route.js', 'js/savedroutes.js', 'js/routeui.js', 'js/heatmap.js', 'js/layout.js', 'js/library.js', 'js/soil.js', 'js/store.js', 'js/strip.js', 'js/tracker.js', 'js/trip.js', 'js/vibration.js', 'js/weather.js',
  'vendor/leaflet/leaflet.css', 'vendor/leaflet/leaflet.js', 'vendor/leaflet/images/marker-icon.png', 'vendor/leaflet/images/marker-icon-2x.png', 'vendor/leaflet/images/marker-shadow.png',
];
const TILE_CACHE = 'dirttype-tiles';
const MAX_TILES = 1500;
const ELEV_CACHE = 'dirttype-elev'; // terrain (elevation) tiles, ~95 KB each
const MAX_ELEV = 400; // ~38 MB
const VTILE_CACHE = 'dirttype-vtiles'; // OpenFreeMap vector tiles you've looked at, ~10–150 KB each
const MAX_VTILES = 600;
const SAVED_BASEMAP = 'dirttype-basemap'; // vector tiles of saved areas and routes (js/basemap.js), not trimmed
const VTILE_AGE = 30 * 864e5; // refresh a vector tile older than this when there's signal
// The weekly build name is left out of the key, so saved tiles outlive a new build (same rule as basemap.js)
const OFM_TILE = /^\/planet\/[^/]+\/(\d+\/\d+\/\d+\.pbf)$/;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION && ![TILE_CACHE, ELEV_CACHE, VTILE_CACHE, SAVED_BASEMAP].includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;

  if (url.hostname === 'tiles.openfreemap.org' && OFM_TILE.test(url.pathname)) {
    e.respondWith(vectorTile(e.request, `https://tiles.openfreemap.org/planet/_/${url.pathname.match(OFM_TILE)[1]}`));
    return;
  }

  // Map tiles and terrain (elevation) tiles: cache first, so places you've been work without signal.
  // Terrain tiles never change, so they're also never re-downloaded.
  const tileCache = /tile\.openstreetmap\.org|tile\.opentopomap\.org/.test(url.hostname) ? [TILE_CACHE, MAX_TILES]
    : url.pathname.startsWith('/elevation-tiles-prod/') ? [ELEV_CACHE, MAX_ELEV] : null;
  if (tileCache) {
    const [name, max] = tileCache;
    e.respondWith(
      caches.open(name).then(async (c) => {
        const hit = await c.match(e.request);
        if (hit) return hit;
        const res = await fetch(e.request);
        if (res.ok) {
          c.put(e.request, res.clone());
          c.keys().then((keys) => { if (keys.length > max) keys.slice(0, keys.length - max).forEach((k) => c.delete(k)); });
        }
        return res;
      }),
    );
    return;
  }

  // App shell: network first (so edits show up), falling back to cache when offline.
  if (url.origin === location.origin) {
    // Own files: revalidate with the server every time (GitHub Pages caches for 10 min otherwise),
    // so a push shows up on the next load and old and new files never mix.
    e.respondWith(
      fetch(e.request.url, { cache: 'no-cache' })
        .then((res) => {
          if (res.ok) caches.open(VERSION).then((c) => c.put(e.request, res.clone()));
          return res;
        })
        .catch(() => caches.match(e.request)),
    );
  }
});

// Vector tile: a saved copy, then a looked-at copy, then the network. A copy older than 30 days is refreshed
// when the network answers, and used anyway when it doesn't.
async function vectorTile(req, key) {
  const saved = await caches.open(SAVED_BASEMAP), seen = await caches.open(VTILE_CACHE);
  const savedHit = await saved.match(key);
  const hit = savedHit || (await seen.match(key));
  if (hit && Date.now() - +(hit.headers.get('x-saved') || 0) < VTILE_AGE) return hit;
  let res;
  try { res = await fetch(req); } catch (err) { if (hit) return hit; throw err; }
  if (!res.ok) return hit || res;
  const empty = res.status === 204;
  const copy = new Response(empty ? null : await res.blob(), {
    status: empty ? 204 : 200, headers: { 'Content-Type': 'application/x-protobuf', 'x-saved': String(Date.now()) },
  });
  if (savedHit) await saved.put(key, copy.clone());
  else {
    await seen.put(key, copy.clone());
    seen.keys().then((keys) => { if (keys.length > MAX_VTILES) keys.slice(0, keys.length - MAX_VTILES).forEach((k) => seen.delete(k)); });
  }
  return copy;
}
