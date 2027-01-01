# dirtType: working notes

A phone web app (PWA, plain ES modules + Leaflet, no build step) that shows the ground on a trail or road now
and ahead: Firm, Tacky, Soft, Muddy, Sloppy, Road, plus an ice flag. It's hosted on GitHub Pages from `main`
at https://reccleston.github.io/dirtType/. The bike computer versions are in `bike/`.

Start with `README.md` (what it does), then `PROJECT_LOG.md` (every decision and test, newest first), then
`bike/README.md` and `bike/FORMAT.md`.

## Run and check

- `node serve.mjs`, then http://localhost:5173. HTTPS on port 5174 is for a phone on the same Wi-Fi.
- `node tools/check-all.mjs`: every offline check below at once. Also runs on GitHub for every pull request.
- `node tools/surface-check.mjs`: pavement or dirt (vibration on a ride, neighbouring ways when planning). Offline.
- `node tools/trip-check.mjs`: the ride kept on the phone while recording (saving in blocks, GPX gaps). Offline.
- `node tools/review-check.mjs`: looking back over a recorded ride (stretches, map lines, gaps). Offline.
- `node tools/compare-check.mjs`: finding rides of the same route and lining them up. Offline.
- `node tools/saved-check.mjs`: saved routes (what's stored, and that a loaded one is the same route). Offline.
- `node tools/ask-check.mjs`: the locked prediction, the questions after a ride, and reading a ride file. Offline.
- `node tools/fit-check.mjs`: bike computer exports (Garmin code round-trip, FIT course decode). Offline.
- `node tools/rwis-check.mjs [start] [end] [stations] [--fit]`: road surface model against Iowa DOT
  pavement sensors. Uses IEM and the Open-Meteo archive; run it rarely.
- `node tools/ride-replay.mjs <sensor-logger.zip> [--offline]`: replays a real ride (GPS + accelerometer)
  through the model and vibration code and compares with the rider's notes. Real rides live in `routes/`.
  Demo: `samples/replay-demo/` (made by `tools/make-replay-sample.mjs`).
- `node tools/soil-check.mjs [start] [end] [stations] [--ideas]`: dirt wetness and frozen calls against NOAA USCRN soil
  sensors, weather from Open-Meteo's historical forecast API. Cached in `tools/.cache/`; run it rarely.
- `node tools/privacy-check.mjs [--history]`: keys, location files, coordinates, emails and undeclared servers. Offline.
  It also runs on GitHub for every pull request (`.github/workflows/privacy.yml`).
- Garmin data field: `bike/garmin/README.md`. It needs the Connect IQ SDK and hasn't been compiled yet.

## Every release

- Bump `APP_VERSION` in `js/app.js` and `VERSION` in `sw.js` together. Add any new JS file to `SHELL` in `sw.js` and to the
  preload list in `index.html` (`node tools/app-files-check.mjs` checks both). Outside requests go through `fetchIn` in `js/net.js`.
- Update `README.md` and add a `PROJECT_LOG.md` entry: what changed, why, and what was tested.
- Commits use the GitHub noreply address that is already in `git config`. Pushing to `main` deploys.
- Don't push until the owner says to. Commit locally and push in larger batches when asked, and say what isn't
  live yet. Bump the version once per push.

## Privacy (the owner's standing instructions)

- Never put the owner's name, email or location in files or commits. Don't publish places, coordinates or
  street names from personal routes. `routes/` is git-ignored and only `samples/calmer-than.gpx` is published.
- Routes and GPX files are never uploaded, and are stored on the phone only when the user taps ☆ Save (owner's ask,
  2026-12-21). "Clear saved places" must delete every cached place and every saved route.
- A removed place-specific request is not to be logged.
- Run `node tools/privacy-check.mjs --history` before every push. If it finds something, take it out of the commit, not
  just the file. Don't add to its allowed files without asking the owner.
- A new outside service, or new data sent to one, needs a line in `privacy.html` and an entry in the
  Content-Security-Policy in `index.html`, in the same change. No scripts from other sites: keep a copy in `vendor/`.
- No analytics, ads, accounts or uploads without asking the owner: they change what the law requires.

## Public servers: be gentle

The app relies on free services: Overpass (private.coffee, kumi.systems), OpenFreeMap, Open-Meteo, AWS
terrain tiles, USDA soil, MRLC canopy, BRouter, Nominatim and Photon.

- Nominatim forbids searching as you type: only ask it when the user presses Search.
- Don't contact services that have warned or blocked us unless needed. overpass-api.de banned the dev
  network and was removed. Open-Meteo has sent 429s; it's needed for weather, but leave it out of tests that
  aren't about weather.
- For UI tests, block outside requests in the test page by overriding `window.fetch` for other origins.
  Mock server replies to test failure paths. Don't wipe caches between tests.
- `js/osm.js` uses one server at a time, rests servers that fail, and falls back to OpenFreeMap. Keep it that way.

## Bike computers

The web app does all terrain work. `js/bikeexport.js` turns the route panel's results into a Garmin code and
a FIT course with terrain cues (formats in `bike/FORMAT.md`). Model changes reach the devices with the next
export. Only a format change needs device code changes: bump the format version, and keep
`bike/garmin/source/Profile.mc` and `decodeCode` in step.
