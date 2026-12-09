// Service worker: keep the app shell and recently seen map tiles available offline.
// Live data (weather, soil, trail map) always goes to the network; the app caches what it needs itself.

const VERSION = 'dirttype-v7';
const SHELL = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest', 'samples/calmer-than.gpx', 'icons/icon.svg', 'icons/icon-192.png',
  'js/app.js', 'js/assess.js', 'js/elevation.js', 'js/geo.js', 'js/lookahead.js', 'js/model.js',
  'js/osm.js', 'js/reports.js', 'js/roadwx.js', 'js/search.js', 'js/route.js', 'js/routeui.js', 'js/heatmap.js', 'js/soil.js', 'js/store.js', 'js/strip.js', 'js/tracker.js', 'js/vibration.js', 'js/weather.js',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
];
const TILE_CACHE = 'dirttype-tiles';
const MAX_TILES = 1500;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== TILE_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;

  // Map tiles: cache first, so trails you've viewed still show without signal.
  if (/tile\.openstreetmap\.org|tile\.opentopomap\.org/.test(url.hostname)) {
    e.respondWith(
      caches.open(TILE_CACHE).then(async (c) => {
        const hit = await c.match(e.request);
        if (hit) return hit;
        const res = await fetch(e.request);
        if (res.ok) {
          c.put(e.request, res.clone());
          c.keys().then((keys) => { if (keys.length > MAX_TILES) keys.slice(0, keys.length - MAX_TILES).forEach((k) => c.delete(k)); });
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
