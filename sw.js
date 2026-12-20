// Service worker: keep the app shell, recently seen map tiles and terrain tiles available offline.
// Live data (weather, soil, trail map) always goes to the network; the app caches what it needs itself.

const VERSION = 'dirttype-v27';
const SHELL = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest', 'samples/calmer-than.gpx', 'icons/icon.svg', 'icons/icon-192.png',
  'js/app.js', 'js/assess.js', 'js/canopy.js', 'js/vectortiles.js', 'js/offline.js', 'js/wave.js', 'js/bikeexport.js', 'bike/wahoo/fitcourse.js', 'js/elevation.js', 'js/geo.js', 'js/lookahead.js', 'js/model.js',
  'js/osm.js', 'js/reports.js', 'js/roadwx.js', 'js/search.js', 'js/route.js', 'js/routeui.js', 'js/heatmap.js', 'js/soil.js', 'js/store.js', 'js/strip.js', 'js/tracker.js', 'js/vibration.js', 'js/weather.js',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
];
const TILE_CACHE = 'dirttype-tiles';
const MAX_TILES = 1500;
const ELEV_CACHE = 'dirttype-elev'; // terrain (elevation) tiles, ~95 KB each
const MAX_ELEV = 400; // ~38 MB

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== TILE_CACHE && k !== ELEV_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;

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
  if (url.origin === location.origin || url.hostname === 'unpkg.com') {
    // Own files: revalidate with the server every time (GitHub Pages caches for 10 min otherwise),
    // so a push shows up on the next load and old and new files never mix.
    const req = url.origin === location.origin ? fetch(e.request.url, { cache: 'no-cache' }) : fetch(e.request);
    e.respondWith(
      req
        .then((res) => {
          if (res.ok) caches.open(VERSION).then((c) => c.put(e.request, res.clone()));
          return res;
        })
        .catch(() => caches.match(e.request)),
    );
  }
});
