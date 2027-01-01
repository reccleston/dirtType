// Service worker: keep the app shell, recently seen map tiles and terrain tiles available offline.
// OpenFreeMap vector tiles (the "Offline" background map) are kept here too, and saved areas' copies are read first.
// Live data (weather, soil, trail map) always goes to the network; the app caches what it needs itself.

const VERSION = 'dirttype-v72';
const SHELL = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest', 'privacy.html', 'terms.html', 'samples/calmer-than.gpx', 'icons/icon.svg', 'icons/icon-192.png',
  'js/app.js', 'js/assess.js', 'js/canopy.js', 'js/vectortiles.js', 'js/basemap.js', 'js/offline.js', 'js/wave.js', 'js/bikeexport.js', 'bike/wahoo/fitcourse.js', 'js/elevation.js', 'js/explore.js', 'js/geo.js', 'js/lookahead.js', 'js/model.js', 'js/net.js', 'js/besttime.js', 'js/scorecard.js',
  'js/osm.js', 'js/reports.js', 'js/review.js', 'js/rides.js', 'js/check.js', 'js/compare.js', 'js/compareui.js', 'js/docs.js', 'js/journal.js', 'js/roadwx.js', 'js/search.js', 'js/route.js', 'js/savedroutes.js', 'js/routeui.js', 'js/heatmap.js', 'js/layout.js', 'js/library.js', 'js/soil.js', 'js/store.js', 'js/strip.js', 'js/tracker.js', 'js/trip.js', 'js/update.js', 'js/vibration.js', 'js/weather.js',
  'vendor/leaflet/leaflet.css', 'vendor/leaflet/leaflet.js', 'vendor/leaflet/images/marker-icon.png', 'vendor/leaflet/images/marker-icon-2x.png', 'vendor/leaflet/images/marker-shadow.png',
];
const TILE_CACHE = 'dirttype-tiles';
const MAX_TILES = 1500;
const ELEV_CACHE = 'dirttype-elev'; // terrain (elevation) tiles, ~95 KB each
const MAX_ELEV = 400; // ~38 MB
const VTILE_CACHE = 'dirttype-vtiles'; // OpenFreeMap vector tiles you've looked at, ~10–150 KB each
const MAX_VTILES = 600;
const SAVED_BASEMAP = 'dirttype-basemap'; // vector tiles of saved areas and routes (js/basemap.js), not trimmed
const TILE_AGE = 30 * 864e5; // refresh a map tile older than this when there's signal (terrain never changes)
// The weekly build name is left out of the key, so saved tiles outlive a new build (same rule as basemap.js)
const OFM_TILE = /^\/planet\/[^/]+\/(\d+\/\d+\/\d+\.pbf)$/;

// On your own computer the files come fresh from the disk every time, so edits show up on the next load
const DEV = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(location.hostname);

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(VERSION);
    await c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })));
    // All files of one version, or none: right after a release a server can still hand out an old file. Then this
    // install fails, the version on the phone stays, and the browser tries again at the next check.
    const app = await (await c.match('js/app.js')).text();
    if (app.match(/APP_VERSION = '(v\d+)/)?.[1] !== VERSION.replace('dirttype-', '')) {
      await caches.delete(VERSION);
      throw new Error('mixed versions');
    }
  })());
});

// A new version waits until the page that's open has loaded all of its own files (js/update.js says so), or is closed.
// Taking over halfway would give it some files of each version.
self.addEventListener('message', (e) => { if (e.data === 'switch') self.skipWaiting(); });

self.addEventListener('activate', (e) => {
  // Only this app's own caches: other pages on the same address may have some too
  const keep = [VERSION, TILE_CACHE, ELEV_CACHE, VTILE_CACHE, SAVED_BASEMAP];
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('dirttype-') && !keep.includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;

  if (url.hostname === 'tiles.openfreemap.org' && OFM_TILE.test(url.pathname)) {
    e.respondWith(vectorTile(e, `https://tiles.openfreemap.org/planet/_/${url.pathname.match(OFM_TILE)[1]}`));
    return;
  }
  // Map pictures and terrain (elevation) tiles: cache first, so places you've been work without signal.
  if (/(^|\.)tile\.(openstreetmap|opentopomap)\.org$/.test(url.hostname)) { e.respondWith(mapPicture(e)); return; }
  if (url.pathname.startsWith('/elevation-tiles-prod/')) { e.respondWith(terrainTile(e)); return; }
  if (url.origin === location.origin) e.respondWith(DEV ? fromDisk(e.request) : ownFile(e.request));
});

// The app's own files come from the phone, all from one version, so it opens at once however weak the signal is.
// A new version is a changed sw.js: the browser checks for one on every opening and installs it in the background,
// and js/app.js then switches to it (or offers to).
async function ownFile(req) {
  const c = await caches.open(VERSION);
  const hit = await c.match(req, { ignoreSearch: req.mode === 'navigate' });
  return hit || fetch(req);
}
async function fromDisk(req) {
  try {
    const res = await fetch(req.url, { cache: 'no-cache' });
    if (res.ok) (await caches.open(VERSION)).put(req, res.clone());
    return res;
  } catch (err) {
    const hit = await caches.match(req, { ignoreSearch: req.mode === 'navigate' });
    if (hit) return hit;
    throw err;
  }
}

// The newest `max` tiles are kept. Listing them all is slow, so it's done now and then, not on every tile.
async function trim(c, max) {
  if (Math.random() > 0.03) return;
  const keys = await c.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - max)).map((k) => c.delete(k)));
}

// Map pictures. The map asks for them as plain images, and a plain image from another site can't be read or checked
// here, so it is asked for again as a readable file (both map services allow that). One older than 30 days is still
// shown at once, and refreshed in the background for the next time.
const asking = new Set();
async function mapPicture(e) {
  const c = await caches.open(TILE_CACHE);
  const hit = await c.match(e.request.url);
  const get = async () => {
    const res = await fetch(e.request.url, { mode: 'cors', credentials: 'omit' });
    if (!res.ok) return res;
    const copy = new Response(await res.blob(), { headers: { 'Content-Type': res.headers.get('Content-Type') || 'image/png', 'x-saved': String(Date.now()) } });
    await c.put(e.request.url, copy.clone());
    await trim(c, MAX_TILES);
    return copy;
  };
  if (!hit) return get().catch(() => fetch(e.request));
  if (Date.now() - +(hit.headers.get('x-saved') || 0) > TILE_AGE && !asking.has(e.request.url)) {
    asking.add(e.request.url);
    e.waitUntil(get().catch(() => {}).finally(() => asking.delete(e.request.url)));
  }
  return hit;
}

// Terrain never changes, so a tile is never downloaded twice
async function terrainTile(e) {
  const c = await caches.open(ELEV_CACHE);
  const hit = await c.match(e.request);
  if (hit) return hit;
  const res = await fetch(e.request);
  if (res.ok) e.waitUntil(c.put(e.request, res.clone()).then(() => trim(c, MAX_ELEV)).catch(() => {}));
  return res;
}

// Vector tile: a saved copy, then a looked-at copy, then the network. A copy older than 30 days is shown at once
// and refreshed in the background.
async function vectorTile(e, key) {
  const saved = await caches.open(SAVED_BASEMAP), seen = await caches.open(VTILE_CACHE);
  const savedHit = await saved.match(key);
  const hit = savedHit || (await seen.match(key));
  const get = async () => {
    const res = await fetch(e.request);
    if (!res.ok) return res;
    const empty = res.status === 204;
    const copy = new Response(empty ? null : await res.blob(), {
      status: empty ? 204 : 200, headers: { 'Content-Type': 'application/x-protobuf', 'x-saved': String(Date.now()) },
    });
    await (savedHit ? saved : seen).put(key, copy.clone());
    if (!savedHit) await trim(seen, MAX_VTILES);
    return copy;
  };
  if (!hit) return get();
  if (Date.now() - +(hit.headers.get('x-saved') || 0) > TILE_AGE && !asking.has(key)) {
    asking.add(key);
    e.waitUntil(get().catch(() => {}).finally(() => asking.delete(key)));
  }
  return hit;
}
