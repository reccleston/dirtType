# dirtType: project log

Running record of decisions, findings and gotchas. Newest entries at the bottom of each section.

## Goal

See what terrain you're biking or hiking on right now, and what's coming up. For example, notice when soft dirt is turning into mud. Must run on an iPhone on the trail, and be testable on the Mac.

## Decisions (2026-12-07)

| Decision | Choice | Why |
|---|---|---|
| Platform | Web app (PWA), plain ES modules, no build step | One codebase for iPhone Safari and the Mac. Nothing to compile, easy to serve. |
| Phone | iPhone (iOS Safari) | User's device |
| Region | United States | Lets us use the USDA soil survey (SSURGO) |
| Signals | OSM trail tags, weather and soil moisture, soil type, slope, phone vibration, user reports | The user chose all of them |
| Vibration | Optional. It sharpens the estimate but is never required | The user asked for it to work with and without vibration. |
| Map | Leaflet 1.9 (our own copy since v65), with OSM and OpenTopoMap tiles | Light, no API key |
| Search (v2) | Photon (komoot), with a Nominatim fallback, and typed "lat, lon" | Free, CORS, good type-ahead |
| A→B routing (v2) | BRouter (brouter.de) profiles mtb, hiking-mountain, fastbike, trekking, car-fast, plus our own straight line | Returns per-segment OSM tags, elevation and timing in one call |
| Road type + ice flag (v3) | "Road" is its own ground type, and ice/frozen is a separate hazard flag on top of any type, drawn as blue stripes | The user felt Road is its own trail type. Frozen dirt is firm, and a road can be icy, so "how muddy" and "how icy" are separate questions |
| Road weather (v2) | Hour-by-hour surface-temperature and ice model (`js/roadwx.js`) | The user wants to see roads freezing at some points of the day |

## Data sources (all free, no key, browser CORS checked 2026-12-07)

- **Open-Meteo forecast**: `api.open-meteo.com/v1/forecast`. Hourly precipitation, `soil_moisture_0_to_1cm`, `soil_moisture_1_to_3cm`, `soil_temperature_0cm`, `temperature_2m`, `et0_fao_evapotranspiration`. Supports `past_days` and `start_date`/`end_date` for recent past dates (2026-10-01 worked). The grid is a few km, so cache by about 0.05°.
- **Elevation (since 2026-12-09): AWS Terrain Tiles**, `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png`. Free, no key, no rate limit, CORS `*`, ~95 KB per z14 tile; in the US the source is USGS 3DEP. Height = R·256 + G + B/256 − 32768 m. The old **Open-Meteo elevation API** (`api.open-meteo.com/v1/elevation`, batches of 100) is now only a fallback when tiles can't be read.
- **USDA Soil Data Access**: `POST https://SDMDataAccess.sc.egov.usda.gov/Tabular/post.rest` with JSON `{"format":"JSON+COLUMNNAME","query":...}`. Use `SDA_Get_Mukey_from_intersection_with_WktWgs84('point(lon lat)')`, joined to component and chorizon at `hzdept_r=0`, for clay/sand/silt %, hydrologic group and drainage class. CORS is `*` and the preflight passes. Example at Duthie Hill: Alderwood gravelly sandy loam, hydrologic group B, 8% clay.
- **Open-Meteo road fields (v2)**: `cloud_cover`, `wind_speed_10m`, `shortwave_radiation`, `dew_point_2m`, `snowfall`, `snow_depth`, `weather_code`. The response's `elevation` is the grid cell height, used for the lapse-rate correction. Now `forecast_days=3`.
- **Photon**: `https://photon.komoot.io/api/?q=&limit=&lat=&lon=` (lat/lon bias). CORS is `*`. It returns duplicates (city as a node and as a boundary), which we dedupe.
- **Nominatim**: `https://nominatim.openstreetmap.org/search?format=jsonv2`. CORS is `*`. Backup only, limited to 1 request/s.
- **BRouter**: `https://brouter.de/brouter?lonlats=lon,lat|lon,lat&profile=…&alternativeidx=0&format=geojson`. CORS is `*`. `properties.messages` is a table (header row first) with `WayTags` such as "highway=path surface=dirt" for the stretch ending at each lon/lat (micro-degrees). `properties.times` holds seconds per coordinate. Coordinates include elevation.
- **Overpass (OSM)**: `https://overpass-api.de/api/interpreter`. CORS is `*`. It returned **406 with no User-Agent** from curl, which browsers don't hit. Duthie Hill trails carry `surface=dirt`, `mtb:scale`, `mtb:scale:imba`.

## Condition model (v1)

- Conditions run along a ladder: firm (0), tacky (1), soft (2), muddy (3), sloppy (4), plus a separate **frozen** state.
- The model's prior is a score on that ladder from these inputs. **Susceptibility** comes from the surface tag and soil clay %, and the hydrologic group. **Wetness** comes from Open-Meteo soil moisture plus an antecedent precipitation index whose decay is set by how well the soil drains and by evapotranspiration. **Slope** from elevation adjusts it: flat ground pools water and steep ground sheds it. The spread (sigma) grows when data is missing.
- Evidence is fused Bayesian-style, as a discrete distribution over the ladder:
  - **Vibration**: accelerometer RMS per unit speed, compared with the rider's running baseline for the session. Damped means softer, harsher means firmer or rougher. It has less weight in hike mode.
  - **Reports**: tap a condition. Each report weighs by distance (about 150 m) and age (decaying faster in dry weather).
- Confidence is the probability of the most likely condition. Each prediction lists its reasons ("why").

## Ground types and the ice flag (v3, 2026-12-07)

- **Types**: Firm, Tacky, Soft, Muddy, Sloppy (the dirt wetness ladder, 0–4) plus **Road** (index 5, gray `#8e9196`).
  - Pavement gets `roadProb` 0.97 when tagged and 0.8 for untagged roads. The rest of the probability goes on the dirt ladder.
  - Gravel and compacted surfaces stay on the dirt ladder, since they can soften.
  - The old "Frozen/Icy" level is gone.
- **Ice flag** `{risk, kind, why}` (`prior().hazard`, plus "Icy" reports through `fuseHazard`). It's shown when risk ≥ 0.3 (`HAZARD_MIN`).
  - Pavement and non-natural surfaces use the road-ice model directly.
  - Dirt uses frozen soil (0.7, or 0.9 below −2 °C), snow cover, or frost and black ice × 0.6.
  - Frozen dirt is pinned to the Firm end of the ladder, because the water is locked up as ice.
  - Ice kinds added: `frozenGround` and `reported`.
- **Reports**:
  - The sheet now has Firm…Sloppy, **Road**, and **❄ Icy/frozen**.
  - A Road report blends straight toward Road (a mixture update), so it wins even where the map has no road.
  - Icy reports raise the hazard and fade over about 8 h.
  - Old v1 reports with level 5 (Frozen) migrate to `'icy'` (`v: 2`).
- **Visuals**:
  - Stripes (`drawIceStripes`, lines where x + y is a multiple of 6 px so they continue across cells) on the strip and heatmap.
  - A dotted pale-blue line over map segments.
  - A ❄ corner on the badge, and a striped "❄ Black ice · 85%" pill under the ground type.
  - Striped hour cells in popups, and "❄ icy" in route stretches, breakdown and summary.
- Vibration is ignored on paved surfaces (it tells dirt conditions apart, not pavement).
- The OSM label "Road (surface untagged)" became "Surface untagged", because the type already says Road.
- Layout fix: grid children use `min-width: 0`. A long road name had made the top card 398 px wide on a 375 px phone.

## Road weather and ice model (v2, `js/roadwx.js`)

- Ice needs a surface at or below 0 °C **and** water on it.
- **Surface temperature** starts from air temperature, corrected to the point's elevation (lapse rate 6.5 °C/km from the grid cell's elevation).
  - Night: a clear, calm sky cools it further, by up to −3 °C on pavement and −2.5 °C on dirt, scaled by (1 − cloud) and 1/(1 + wind/15), minus 0.4 °C. Bridges lose another 1.5 °C.
  - Day: sun warms it by shortwave/1000 × 10 °C on pavement (5 °C on dirt), reduced by shade.
- **Shade** comes from which way the ground faces: elevation 60 m north versus south of a point, so ground rising southward faces north. It's sampled at up to 60 places per route and keeps the surface colder and wetter.
- **Water** comes from a decaying rain index (τ = 3 h on pavement, 6 h on dirt, doubled when cold and lengthened by shade), snowfall, freezing-rain codes 56/57/66/67, or frost (surface at or below the dew point).
- **Ice kinds**: freezing rain, snow or slush, black ice, frost, near freezing, cold and dry.
  - On **paved** roads, snow on the ground only counts after fresh snowfall (roads get plowed). Otherwise the hazard is "snowmelt refreezing": snow on the ground, a melt in the last 12 h, and the surface at or below 0 °C.
  - Tunnels and covered ways never ice.
- **In the condition model**, paved and other non-natural surfaces take frozen probability from ice risk ≥ 0.3. Dirt uses frozen soil (elevation- and shade-corrected) plus snow cover. The label is now "Frozen/Icy".
- **Synthetic checks:**
  - Clear, calm night, air +1.5 °C, after rain → black ice (surface −1.3 °C); a bridge reaches −2.8 °C.
  - Same night but cloudy and windy → near freezing (+1.1 °C).
  - Sun → no ice.
  - Dry, humid, clear night at −1 °C → frost.

## Gotchas / notes

- On iOS, `DeviceMotionEvent.requestPermission()` must be called from a user tap and needs HTTPS.
- Safari pauses geolocation when the screen locks, so the app uses the Wake Lock API to keep the screen on.
- Testing on the phone needs HTTPS from the Mac (`serve.mjs` with a self-signed certificate). With a self-signed certificate the service worker may not register, so offline install needs a trusted certificate such as mkcert or a tunnel.

- **Overpass rate limits.** Sending ~20 parallel 2 km tile requests got 429s, and overpass-api.de also returned 502s that day. The fix: 4 km tiles, nearest first, one request at a time, mirror fallback that remembers the last working mirror, and a 30 s timeout. The working mirror on 2026-12-07 was overpass.private.coffee. maps.mail.ru timed out.
- **Tile size.** A 4 km tile is too big for localStorage (~5 MB cap), so tiles are stored compacted (only the tags we use) in IndexedDB (`js/store.js`) for 14 days.
- **Vibration baseline is relative.** It compares against your own median for the ride. A long stretch of uniformly wet ground slowly becomes "usual", so vibration is best at catching changes. The map, soil and weather prior carries the absolute level.
- **Vibration tuning (v1).** Bike: sigma 0.7, weight 0.7, rising by +0.05 per consecutive agreeing second up to 0.95. Hike: sigma 1.2, weight 0.45, up to 0.75. Log-ratio to ladder scale is 2.2.
- **Reports.** A fresh report within 30 m is near-decisive (weight 0.97, sigma 0.45). The weight then fades with distance (120 m) and age (24 h, or 48 h if wet). Rain since a "dry" report weakens it.
- **Untagged singletrack.** Plenty of it in OSM has no `surface` tag ("Trail (surface untagged)"). Then soil and weather carry the estimate, with a wider sigma.
- **Firewall prompt.** `serve.mjs` binds HTTPS to 0.0.0.0, so macOS asks whether node may accept incoming connections. The phone needs that allowed.

- **Open-Meteo rate limit (v2).** One route used about 600 elevation points, which hit the free limit (429) and left part of the route with no weather, so it showed a false "Firm". The fixes: BRouter elevation is used instead of the elevation API, north/south shade sampling is capped at about 60 pairs, weather calls retry with backoff, and the route panel warns when any stretch has no weather. **Missing weather must never look like a clear forecast.**
- **USDA soil (SDA) can be slow**: about 11 s per query at times on 2026-12-07, at most 4 at once. Long routes may take a while the first time; after that, soil is cached forever.
- **Overpass mirrors.** private.coffee sometimes returns 200 with a body that isn't JSON. mail.ru works but takes 10–20 s. We now only "prefer" a mirror that answered in under 6 s. Tap popups wait at most 6 s for the trail map.

- **Streets read as Soft (found on chill-as, 2026-12-07).** Route stretches without way IDs (GPX, straight lines) were matched to the *nearest* OSM way. In cities, sidewalks are mapped as separate `highway=footway` lines a few meters from the street, and an untagged footway was treated as dirt ("Trail, surface untagged"), so whole streets came out Soft. **Fix:**
  1. `bestWayFor()` in `lookahead.js` matches each stretch to a way that runs the **same direction** (up to +15 m penalty for a crossing street). It adds a **class penalty** by mode. For bikes: sidewalk, crossing or untagged footway +12, tagged footway +6, untagged path +4, steps +25, cycleway −2. For hiking: roads +3. Live GPS matching (`matchPosition`) uses the same class penalty, and tapping the map prefers the street too.
  2. Each way now has a **`pavedProb`**, which becomes the Road probability. Explicitly paved: 0.97. Untagged residential and other roads: 0.88. Service roads: 0.8. `footway=sidewalk` or crossing: 0.92. Untagged cycleway: 0.75. Untagged footway: 0.5. Untagged path: 0.12. Untagged track: 0.05. `lit=yes` or good smoothness raises it to at least 0.75 or 0.8.
  3. Dirt or gravel paths and tracks named "… Road" (Fells fire roads such as Brooks Road and Ram's Head Road) are labeled **"Dirt fire road"**, so the name doesn't suggest pavement.
  4. The OSM cache is now `osm3:` and keeps `footway`, `cycleway`, `lit` and `segregated`. If Overpass fails, the old `osm2:` tile is used until a refetch works.
- **What's left on chill-as is real dirt.** The rest of the non-Road stretches are 0–2 m from mapped dirt or gravel ways: park paths and fire roads, an unpaved lakeside path 7–24 m from a parkway, and gravel greenways. If one of these really is paved, the OSM tag is wrong. Popups now show the tags.

## Test route (from 2026-12-07)

`samples/chill-as.gpx`, "chill as!": 732 points with elevation, no times. A 26 km loop mixing streets, sidewalks, greenways, paths and dirt fire roads. This is the main demo (`Demo route` button, `?demo`). **The GPX is kept private:** it is git-ignored and not on the hosted site, where the Demo route button asks you to pick a GPX file instead.

- **Claude artifact is not an option (checked 2026-12-09).** Artifact pages run under a CSP and sandbox that block fetch/XHR to other hosts (Open-Meteo, Overpass, USDA SDA, BRouter, Photon), remote images (map tiles), geolocation, motion sensors and service workers. No page capability replaces them. The app would have no GPS, map, weather or trail data there. Fix the phone problems with real HTTPS hosting instead (static host: GitHub Pages / Netlify / Cloudflare Pages).
- **Hosting (2026-12-09): GitHub Pages**, at https://reccleston.github.io/dirtType/ from the public repo reccleston/dirtType, branch `main`, root folder. A public repo is needed on the free plan. Personal GPX files stay off it (`.gitignore`: `routes/`, `samples/*.gpx`, `.cert/`, `.claude/`). The demo button checks for the sample with a HEAD request and falls back to "ride a GPX file…". The GPX file input has no `accept` filter, because iOS greys out .gpx files otherwise. SW cache is now v5.
- **Overpass is the real bottleneck.** On 2026-12-09 overpass-api.de answered 502 "at capacity". A tiny test query took private.coffee 0.4 s and mail.ru 7.5 s; for full tiles, mail.ru won. The old sequential retries could hang ~30 s per mirror. Now the request is **hedged**: ask the preferred mirror, and if it hasn't answered in 4 s or fails, also ask the next one. The first valid JSON wins and the others are aborted. The winning mirror is remembered in localStorage (`dirttype:overpass`). The Duthie demo went from stuck (>70 s) to 13 s with a cold cache.

## Demo route change (2026-12-09)

- The demo is now **"calmer than!"** (`samples/calmer-than.gpx`): 787 points with elevation and no times, a 27.8 km loop through the Middlesex Fells, MA. It is **published on purpose**, as a sanitized copy with only the name and track points; the author name and Strava link were stripped. The original stays in `routes/` (git-ignored).
- chill-as is no longer published or used as the demo; it stays in `routes/` only. The HEAD check and the "pick a GPX" fallback were removed. The Duthie Hill auto-trail demo button and `?demo=duthie` were removed too: one demo is enough. "Ride from a map tap" still uses the same auto-trail code. SW cache is now v6. The default first view is the Middlesex Fells.
- **Stale files after a push.** GitHub Pages sends `Cache-Control: max-age=600`, so the network-first SW still got the old app.js from the browser's HTTP cache for up to 10 minutes. That could mix an old index.html with a new app.js. Fix: the SW fetches its own files with `cache: 'no-cache'`, revalidating by ETag, and installs the shell with `cache: 'reload'`. A push now shows up on the next load, or the one after for the load that installs the new SW. SW cache is now v7.

## v72: a calmer first screen, and better for screen readers (2027-01-01)

**Last part of the overhaul.** A check with axe-core (accessibility rules) and a look at every screen on two phone sizes, sideways and wide.

- **Just opened:** the empty graph, "Why?" and the empty Trail ahead strip are hidden until there's something in them, so the map is about twice as tall.
- **Screen readers:** the map's markers and the three graphs have names, and messages and loading steps are read out. The app has a title and named parts.
- **Thumbs:** "Why?" and the links in the ice and no-bikes cards have more room to tap. Short messages no longer wrap halfway across the screen.
- No contrast problems were found. What's left from axe is the order of heading sizes, which changes nothing in use.

**Tested:** start, live GPS, stop, save and questions, with Reduce Motion off and on; a real A→B with two routes; small, normal and sideways phones and a
wide screen; and v67's weak-signal tests again on this version. In Chromium as an iPhone, not on a real one.

## v71: a scorecard for the predictions (2027-01-01)

**Why:** the goal is a tool that can check itself without only agreeing with itself. The locked predictions and blind answers were there since v53,
but nothing added them up. (Planned 2026-12-21, done as part of the overhaul.)

- **Scorecard** is a third tab in Saved (`js/scorecard.js`): how often the locked prediction matched what you said before seeing it.
- **Only the stretch picked at random on each ride counts.** The others are picked for being hard, so they're listed apart.
- **It doesn't flatter itself:** under 10 random answers there's no percentage; above, it gives the range the real figure could be in, compares with always
  guessing your usual ground, and says when it's too sure of itself or leans wet or dry. Pavement for dirt is never "one step off".
- Ice warnings are counted as there, missed or false. The latest misses open their ride.
- Worked out on the phone from saved rides. Nothing is stored or sent, and no prediction changes because of it.

**Tested:** `tools/score-check.mjs` and made-up rides in the app. There are no real answers in it yet.

## v70: when to go, and a bigger map while planning (2027-01-01)

**Why:** the goal is planning a good day out, and the app could only answer "how is it if I leave at this hour", up to 2 days ahead.

- **When to go** (`js/besttime.js`, in the route panel): the best daylight hour of each of the next days, with its ground as a small bar, a word
  (Good, Soft, Mud, Muddy, Icy, Rain) and a star on the best day. It runs the same model for every daylight hour over about 40 stretches.
  Ice counts most, then sloppy, muddy, soft, as when routes are compared; being close to muddy and rain while you're out count a little.
  Tapping a day moves the whole panel to it without asking any server, on A→B too. A route with no weather on over 30% of it gets no advice.
- **Weather:** the same single request now covers 7 days instead of 3 (still one request, free, same place). The leave time goes up to 6 days ahead, and
  the hour-by-hour picture ends where the forecast does; before, it silently repeated the last hour.
- **Bigger map on a phone:** with the route panel or Explore open and no ride going, the ground card and the strip step aside. The map was a strip of
  about 210 px between them.
- **Not checked:** how good the forecast of the ground itself is several days out. The card says it's less sure after 2 or 3 days.

**Tested:** `tools/besttime-check.mjs` (made-up weeks: rain then drying, frosty mornings, rain until noon, missing weather), and the demo route in
the app with real weather, on a phone and a wide screen.

## v69: trails closed to bikes, and more surfaces (2027-01-01)

**Found while overhauling:** the map's "no bikes" was loaded but never used, so Explore could suggest a loop over a closed trail.

- **No bikes** (`allowed` in `js/osm.js`): `bicycle=no` or `dismount`; in Hike, `foot=no`. A trail that doesn't say counts as open, because most don't say.
- **Explore:** closed trails are thin red dots instead of blue and are never suggested. Joining a trail to the route keeps off them unless only a
  short bit connects it. Tapping one still adds it, as every tap does, and says the map has it closed.
- **A route** over at least 100 m of closed trail gets a red card listing where; a tapped trail says it in its popup. Both call it what the map
  says, since it can be wrong. Matching your position prefers the way next to it where you may ride.
- **Surfaces:** 20 more map values are read instead of guessed (cobbles, chipseal, brick, mulch, shells…), and a mix like `dirt;gravel` is averaged.
- **Fixed:** the quick check that skips far-away ways on an Explore tap compared the wrong number, so it never skipped its own preparation.

**Tested:** `explore-check` and `surface-check` got cases for all of this. In the app, on the demo route with made-up closures.

## v68: honest distance, and long rides stay light (2027-01-01)

**Found while overhauling:** the distance was the sum of every step between GPS fixes, so it counted the GPS wobble too.

- **Distance** (`Odometer` in `js/tracker.js`) comes from GPS's own speed when the phone gives it, and otherwise only counts steps clearly
  bigger than the wobble. Simulated, before and after: 10 min ride then 10 min stop on rough GPS 6083 → 2997 m (really 3000);
  hike with a stop 2272 → 779 (780); slow climb 1152 → 596 (600). It matters beyond the number: the share of each ground, the
  strip and comparing rides all use it. Rides already saved keep the distance they were recorded with.
- **The line behind you** is one shape per stretch of the same ground instead of one per 5 m (thousands on a long ride).
- **Your reports** are read from storage once, not for every stretch and hour of a route. 200 stretches × 24 h with 300 reports: 458 → 82 ms,
  with the same results to six decimals.

**Tested:** `tools/distance-check.mjs` (made-up rides, offline) and a fed-in GPS in the app. The wobble is simulated: a real ride should confirm it.

## v67: works on a weak signal (2027-01-01)

**Asked for:** an overhaul of every part of the app. This is the first part: what happens when the signal is poor.

- **Opens from the phone.** The service worker asked the network first for each of the app's ~50 files, with no time limit. Now the
  files on the phone are used and a new version is downloaded in the background. Opening with 3 s per request: 30.7 s before,
  0.1 s after. All files come from one version, never a mix: an install with an old file in it is refused and tried again later.
- **New versions** (`js/update.js`): just after opening, with nothing touched, the page switches by itself. Otherwise a message offers
  it, and the next opening has it anyway. Never during a ride, a route on screen or an open question.
- **Seen maps are really kept.** README said so, but the map asks for its pictures as plain images, which the service worker can't
  check, so none were kept (32 loaded, 0 kept). It now asks for them as readable files. After 30 days a tile is refreshed
  in the background while the old one shows. Terrain never changes and isn't asked for twice.
- **No service can hold up the app** (`js/net.js`): every request has a time limit that covers the whole answer, and a service that
  doesn't answer, or fails three times in a row, is left alone for a minute, then longer (up to 15). Before, a silent soil service left
  a route on "Checking soil and weather…" forever; now the result comes after about 17 s without soil. The signal coming back ends every rest.
- **Full storage:** soil lookups make room for your reports and settings. Before, a full storage could lose a report.
- **Leave time:** an app left open for days predicted for a leave time in the past. It moves to the next hour, unless you picked a past time.
- **Also:** A→B without signal says so; Clear saved places keeps the Road / Dirt switch, as it promised; modules load at once on the first visit.
- **Checks:** `tools/check-all.mjs` runs every offline check, also on GitHub for each pull request. New: `tools/net-check.mjs`, and
  `tools/app-files-check.mjs` (same version in both places, no file missing from the service worker's list).

**Tested:** in Chromium as an iPhone 14 with the service worker on, outside services mocked. Not tried on a real iPhone.
On localhost and home-network addresses files still come from the disk first, so edits show up at once.

## v65: privacy, terms and a check on every pull request (2026-12-24)

**Asked for:** a pass over privacy and legal risk in case the app gets big, with nothing sensitive public, and the same checks on every future build.

- **Pages:** `privacy.html` and `terms.html`, opened in a sheet from Settings (`js/docs.js`), because following a link from the
  home-screen app would cut off a ride. They're plain pages too. Both say what's true today: change them with the app.
- **Before the first ride**, one notice: it's a prediction, eyes up, the ride stays on the phone. Once per phone (`dirttype:hello`).
- **Delete everything** in Settings also removes reports and settings, which Clear saved places keeps.
- **Leaflet is our own copy** (`vendor/leaflet/`, 1.9.4 from npm, only the source map comment removed). Before, unpkg saw every
  visitor's IP address and could have changed the app's code.
- **Content-Security-Policy** in `index.html`: the browser refuses any script from elsewhere and any server not on the list.
- **Less sent out:** the search's map position is ~1 km instead of ~100 m, and the backup elevation lookup ~10 m instead of ~1 m.
- **Service rules:** Nominatim forbids search as you type, and the fallback did that when Photon failed. Now it's only asked when you
  press Search. Typing waits 600 ms instead of 350, and repeated searches are answered from memory. OpenStreetMap,
  OpenTopoMap and Open-Meteo credits on the map are links, as their licences ask.
- **`tools/privacy-check.mjs`** runs on GitHub for every pull request, over the whole history. It passes on all
  past versions; its one find was the public bike park the first version used as a test trail, marked as looked at.
- **Checked, no change needed:** no keys or paid services, so no bills. No personal email in any commit.
- **Before any ads, subscription or sale:** Open-Meteo needs a paid plan (the soil range uses its historical API, which isn't in the
  smallest one), and GitHub Pages isn't meant for running a business.
- **Tested:** all offline checks; in Chromium at phone size with outside servers mocked: the pages, the notice, both delete
  buttons, search, every service still allowed, a stranger refused, and offline. The privacy check was tried on planted
  examples of each problem. Not tried on an iPhone, or with the real servers.

## v64: ⇅ with only one point set (2026-12-22)

- With only A set, ⇅ in the A→B panel copied it into B and kept A, so both were the same place (and the same with only
  B). Now the point moves across and leaves its own box empty, pin included. Text typed but not picked yet moves too.
- Tested in a phone-size browser with a mock router: only A, only B, neither, typed text, both, and with routes showing
  (they're found again the other way). Not tried on an iPhone.

## v63: rename rides in the list, one menu open at a time (2026-12-22)

**Asked for:** rename Activities too, and only one rename/delete row open at once, with the last one retracting smoothly as the
next opens.

- **⋯ beside each ride** in Activities, with the same Rename and trashcan as Routes (it asks before deleting). A ride's name left
  empty goes back to its day. A ride that's open on the map is renamed there too. Routes made from it keep their own name.
- **One at a time** in both lists. The row folds by height with a fade (`.lib-fold`, `wireRowMenus` in `js/library.js`), and both
  move at once so the sheet doesn't jump. It moves with Reduce Motion on too, as the owner's phone probably has it on and a snap
  is what they objected to. A row left halfway through a rename starts afresh when opened again.
- **Tested** in Chromium at phone size with made-up rides and routes, Reduce Motion on and off. Not on a real iPhone.

## v62: make a route from an Activity (2026-12-22)

**Asked for:** edit and rename an Activity so it's added to Routes, with the Activity staying where it is, and the new
route's name in a different, fitting color. The editing should be identical to what's already built.

- **Make a route** on an opened ride asks for a name (it starts as the ride's), then **Save to Routes** or **Save and edit**.
  Both save a new route first. *Save and edit* then loads it and opens the same Explore as for any saved route: Done,
  ☆ Save changes and Update work as before. The ride's own records are only read.
- **Color:** the app's bronze (`--accent-hi`), in the list, the route panel's title and the save sheets. Not green, gold, teal,
  brown or blue, which mean ground or ice. The list also says it in words: "From your ride on Dec 13, edited".
- **Stored:** kind `ride`, with `ride` (the ride's start time) and `edited`, kept through renames, updates and Save as new.
- The line is the ride's GPS track with the map's heights, and standing still counted once. A part that wasn't recorded is
  crossed in a straight line, and the sheet says how much.
- A route saved this way has no prediction yet, so the first time it's opened that day's becomes the one to compare with.
- Fixed along the way: a toast swallowed taps on the map under it, so a tap on a trail could do nothing. Taps now go through.
- "Compare with 2 other rides" is now "Compare 3 rides" and "GPX file" is "GPX", so all the buttons fit on one row.
- **Tested:** `tools/saved-check.mjs` (new checks), and the whole flow in Chromium at phone size with a made-up ride, map and
  weather, with Reduce Motion on and off: the ride's records are byte-for-byte the same afterwards. Layout also looked at on a
  small phone, sideways and on a desktop. Not tried on a real iPhone.

## v61: fades with Reduce Motion on, and a page that stays put (2026-12-22)

**Asked for:** with v60 on an iPhone, Settings still opened choppily and ✕ made it vanish. Smoother, maybe with fades.

- **Cause:** a screen recording showed v60's new swiping but none of its transitions, even the arrow's: what the app does with
  Reduce Motion on (inferred, not confirmed on the phone). v60 switched all motion off for it, even the short glide the A→B
  sheet had before.
- **Now** Reduce Motion means a fade in place of about a quarter second for panels, dialogs and messages, both ways. The A→B
  sheet still settles after a swipe or a tap on its arrow, as iPhone sheets do. Without the setting, v60's motion is unchanged.
- **The page bounced** behind the A→B sheet when it was dragged. The sheet's header, and the whole sheet when it's down, no longer
  pan the page (`touch-action`), and the page has no bounce (`overscroll-behavior`). Settings and details still scroll.
- **Tested:** Chromium at phone size, frame by frame, with Reduce Motion on and off, including closing the sheet while it's down;
  small phone, sideways and desktop sizes too. The bounce is an iPhone behavior, so that fix isn't confirmed until it's tried on one.

## v60: panels that glide (2026-12-22)

**Asked for:** more fluidity and grace when the app's panels open, close and move, in the places where that's customary.
Things felt clunky, sharp and archaic.

- **What moves:** the A→B sheet slides up from the bottom (from the right on a computer or a sideways phone), Settings
  slides or fades in the same way, every dialog rises into place over a fading shade, and the bars and messages over the
  map, the ◎ button and search results fade in and out. Arriving takes 0.3 to 0.4 s, leaving is quicker.
- **What doesn't:** the cards above and below the map. Each step of their height would resize the map. Results in the
  route panel and a ride's information fade in but take their full size at once, so the map is still fitted correctly.
- **Swiping the A→B sheet** was the clunkiest part: on letting go it jumped back up, then squashed down. Collapsed is now
  the same sheet sitting lower (`.peek` is a transform, `--peek-h` is what stays visible), so it stays under the finger both
  ways, can be caught mid-slide, and glides on from where you let go. The map refits along with it instead of after it.
- **How:** one Motion block at the end of `styles.css`, driven by `.hidden` and a dialog's `open`, so no code waits for an
  animation. `fitShown` works from where the panel will rest, not where it is mid-slide.
- **Gotchas:** Safari has no `overlay` property, so a closing dialog leaves the top layer at once. Dialogs therefore spell out
  their own position and size, and the shade is `body::after`, not `::backdrop` (its slight blur went). `@starting-style` and
  `allow-discrete` need iOS 18; older phones open and close at once, as before. Reduce Motion turns all of it off.
- **Tested:** Chromium at four sizes (390×844, 320×568, sideways, desktop), reading each panel's position frame by frame:
  open, close, expand, collapse, slow swipes both ways, quick repeated taps, dialogs keeping their size as they close, Reduce
  Motion, and a recorded ride opened and closed. Not tried on a real iPhone.

## v59: a ride from Activities leaves the map clear (2026-12-22)

**Asked for:** on a phone the ride's box covered the ride, and closing the box to see it closed the ride too. Move the
information under the strip and legend, drop Ride again, and make every delete button a small square trashcan.

- **The information moved** from over the map into the strip's card, under the legend (`#reviewBox`). The ✕ is now
  **Close ride**, so it's plain what it closes. The colored distance bar went: the strip and Details show the same. The
  same goes for a new ride you look back over before saving. The questions after a ride are still over the map.
- **Short screens:** a small phone and a sideways one drop the legend while a saved ride is open. If it still doesn't fit,
  that card scrolls and the bottom buttons stay put.
- **Ride again is gone.** ▶ Start plays the ride back as it was that day. To get a past ride predicted for today, load its
  GPX file and pick **Plan it as a route**, or load the route if it's saved under Routes.
- **Trashcans** (`.trash`) for a saved ride, a new ride's Discard while looking back, a saved route and all reports. Each still
  asks first, and none sits next to Close. The screen after Stop keeps the word Discard, as that's one of its two choices.
- **Tested:** the offline ride checks, and Chromium with made-up rides at five sizes (393×852, 375×667, 320×568, sideways,
  desktop): the whole ride is inside the free part of the map each time, and nothing sits over it. Not tried on a real iPhone.

## v58: tap a road or trail and the route goes through it, cutting what it bypasses (2026-12-21)

- **Why (owner, on the live app):** in Explore, tapping a road that joins two parts of the route (a street straight
  down, where the route swung out and back) should make the route ride that road and cut the swing, leaving one
  complete route. Any edit should snap the route together like that, for roads as well as trails.
- **The rule now:** a tapped way that meets the route on both sides becomes part of it. Each side's leg runs the
  shortest mapped way to the route, and the stretch of route between where they meet it is cut. A trail off to the
  side still makes a small loop (its legs meet the route close together); a road or trail joining two far-apart
  parts of the route becomes a shortcut; a dead end is still out and back. Before, the pair of legs was chosen by
  the smallest loop (legs plus the route between them), so a shortcut looked like a huge loop and lost to riding the
  road out and back.
- **What changed:** `joinCost` in `js/explore.js`: legs plus 0.15 × the stretch cut, rising to full cost for any
  part of the cut beyond 60% of the route (so a tap never takes out most of the route when a smaller join exists).
  Used by one-tap adds, the ends of multi-tap cuts and suggestions. Roads are tappable from 25 m (was 20). The bar
  and panel say "tap any trail or road to ride it".
- **Tested:** `node tools/explore-check.mjs` adds a route that swings 3.2 km out west between two junctions with a
  road straight between them: one tap on the road rides it (800 m) and the route becomes 1.8 km, where the old rule
  rode the road out and back (the old code fails that check). Every earlier explore check passes. On the real map
  data around the 49 km uploaded route, out-and-backs fell from 31 to 27 of 146 trail taps (123 to 107 of 531 on
  the simplified map), failures unchanged, and no tap cut more than ~5.4 km. Browser at phone size, real saved
  tiles, outside blocked: a tap on a residential street between two parts of the route added 1.5 km and cut 696 m;
  suggestions, one-tap trails, cuts, Undo and Done unchanged. No console errors besides the blocked services.

## v57: one clear choice after Stop (2026-12-21)

**Asked for:** after Stop it wasn't clear what to do next. Offer to name and save the ride to Activities, or discard it.

- **Ride finished** opens right after Stop: the ride's shape, its numbers, an optional name (filled in with the route's
  name if you rode one), **Save to Activities** and **Discard**. It shows again if the app closes before you choose, and
  tapping GPS or loading something else brings it back.
- **Look back first** keeps the earlier ask (scroll through the ride before deciding). The card there has only Discard and
  Save ride; the GPX file comes once it's saved, or if saving fails.
- **Questions come after saving,** before the ground is shown, so they're still blind. If you looked back first there are
  none, since an answer wouldn't be blind any more (`check.seen`). A ride closed halfway through them asks the rest when
  it's opened within a day.
- **Names** lead in Activities and on the ride, with the day below; rides without one still lead with the day. ✎ Write
  about this ride can change it. It's the track name in the GPX file too.
- **Fixed:** ✎ Report on a ride opened from Activities did nothing (it looked for the ride being recorded).
- **Tested:** the offline ride checks, and Chromium with made-up rides at phone, small phone, sideways and desktop sizes:
  save, discard and changing your mind, look back first, close the app before choosing, a full phone, rename, reports on
  a reopened ride. Not tried on a real iPhone.

## v56: compare one route over several rides (2026-12-21)

**Asked for:** see what a route you've ridden looked like over days or weeks.

- **Compare with N other rides** shows on a saved ride when there are others. The sheet
  (`js/compareui.js`) has a bar per day, newest first, with the weather stored that day and dots for the rider's own
  answers. Dragging reads every day at one spot; a date opens that ride there. All of it is what was recorded: nothing
  is predicted, and it works with no signal.
- **Which rides count** (`js/compare.js`): by the tracks, not by name. The open ride is cut into 25 m spots and each is
  matched to the other ride's nearest within 30 m. At least 80% of each ride has to lie along the other, or 50% when both
  came from the same saved route (a ride cut short). Direction and laps don't matter, since the ground is the same.
  The list's box rules out rides elsewhere without opening them. Latest 12 at most.
- **Changed most** is the longest stretch of one trail with the widest difference in ground, 100 m or more. Pavement is
  left out. Below that it says the ground was much the same.
- **Limits:** a trail under 30 m from another counts as the same one, and on an out-and-back both ways share one spot.
- **Small phones:** on short screens (iPhone SE) the review card slid under the search bar. There a ride
  you look back on now hides the legend, the card's color bar and the odds wave, so the card and the route both fit.
- **Tested:** `tools/compare-check.mjs`, and Chromium with made-up rides at phone, small phone, sideways and desktop
  sizes: five days of one route (one ridden backwards, one icy), drag, arrow keys, open another day at the same spot,
  delete one. Not tried on a real iPhone.

## v55: save routes to ride later (2026-12-21)

**Asked for:** a place to save a planned, uploaded or altered route, then load it later and ride it.

- **☆ Save** sits beside ▶ Ride this route, for A→B, .gpx, explored routes and a picked segment. The bookmark button by
  the search box opens the list (`js/library.js`, a sheet with a tab per kind; Activities joins it).
- **What's stored** (`js/savedroutes.js`): the line at full precision, name, travel mode, climb, and for A→B the ways the
  router said it takes (`segs`), so a loaded route isn't re-guessed from the map. The ground is worked out fresh each time, and a leave time that has gone by moves to the next hour when any route is loaded.
- **Has the terrain changed?** (asked for before merging) The prediction at save time is kept with the route, one run per
  change of ground, only to compare with. Opening a saved route says "Updated terrain: 1.2 km of 2.4 km has changed since
  you saved it", with from → to, new or gone ice, and Then / Now bars; or that it's the same; or that there was no weather
  then or now, so it can't say. Under 50 m counts as the same. It follows the leave time you pick, and stays in view with
  the phone's sheet down. Saved in the middle of a ground check: the prediction is added when the check ends.
- **With Activities (v53):** Routes is the first tab. **Ride again** keeps the saved route's id for comparing rides, but its
  line is the ride's own GPS track, so it never counts as the saved route (Update would have overwritten that). Opening a
  route closes a saved ride; a new unsaved one comes first. Each tab is drawn apart, so a slow list can't land on the other.
- **Storage:** IndexedDB, list entries (`routes:<id>`) apart from the points (`route:<id>`). There's no index record, so a
  failed read can't wipe the list. The first save asks the browser for persistent storage.
- **Changed after saving:** "Save changes" offers Update or Save as new. `state.route.savedId` is set only while the loaded
  line is exactly the saved one, so rides can be grouped by route.
- **Save vs offline:** "Save for no signal" became "Download for no signal", because it keeps map data, not the route.
  The Save sheet has a tick box for both.
- **Privacy:** the old rule was that a loaded route is never stored. Now it's stored only on ☆ Save, on the phone only, and
  "Clear saved places" deletes saved routes too (its question says so).
- **Fixed on the way:** a route named "… + 2 trails" lost that ending when Explore was opened and closed without changes.
- **Tested:** `tools/saved-check.mjs`, and Chromium with a made-up map, router and weather, at phone, sideways and desktop
  sizes: save, change, update, segment, close and reopen the app, load with no signal, load during a live ride, rename,
  delete, clear. Loaded lines matched point for point, with the same ground. Not tried on a real iPhone.

## v53: check predictions against the rider, and keep rides in Activities (2026-12-21)

- **Why (owner):** the app should be able to check itself without only agreeing with itself, and a saved ride should keep
  its terrain and prediction, not just the track. Also: an Activities section, riding a past ride again, and reporting,
  confirming or noting things on any kind of ride.
- **The prediction is locked** (`js/check.js`). `plan`: an analyzed route's predictions are fixed when GPS starts (or when
  the route is analyzed on the way), for the time you'd get to each stretch. `pre`: the map and weather's prediction at
  each point, before Vibe or reports. The raw vibration and, every 25 m, the conditions behind the prediction are kept
  too, for a scorecard and for learning by kind of ground later. The plan itself isn't stored, because loaded routes never
  are: after the phone closes the app mid-ride, the rest of that ride is checked against the map and weather only.
- **Questions come before anything is shown.** The top card, strip and every colored line are hidden. One stretch is
  random, weighted by distance, so a score can use an unbiased sample (`why: 'random'`); then one where Vibe changed the
  answer on at least half of it; then the least sure. Pavement the map is 90% sure of is left out, or most town rides
  would score well for nothing. What you saw on screen while riding can still sway you; that can't be avoided here.
- **Answers count as reports** (owner: they should make predictions better), dated when you were there: nearby for about a
  day, and in the trail's correction after 3 days. They never change the locked prediction. Reports, confirmations and
  notes you add yourself are kept apart from the blind answers (`marks`), because they were made after seeing the app's.
- **Saved rides:** `rides:<id>` (list line, with a bounding box and saved-route id for comparing later) and `ride:<id>` in
  IndexedDB. Clear saved places deletes them and says so. The Saved sheet and `loadRoute` are shared with saved routes.
- **Activities is a journal** (owner: like looking back through a diary; a saved ride shows the terrain of that day). The
  day's weather is stored with the ride (`trip.day`), and what you write about it (`trip.text`), so an entry never needs a
  service or a new prediction (`js/journal.js`). While a kept ride is open, every other line on the map is hidden and a tap
  beside it does nothing, because both would show today's ground.
- **GPX:** dirtType's data is JSON in `<extensions>`; the text label in `<desc>` is unchanged (`tools/ride-replay.mjs` reads
  it). Values read from a file are checked; a file another app thinned out loads as a plain route.
- Fixed: closing the Report sheet with Esc could repeat the last report.
- **Not done:** the scorecard, learning by kind of ground, comparing rides of the same route.
- **Tested:** `tools/ask-check.mjs` and the other offline checks, and the app in Chromium (iPhone size upright and
  sideways, and a computer) with a made-up GPS ride, trail map and weather: planned and unplanned rides, a reload between
  questions, notes with markup in them, save, reopen, ride again, GPX there and back, a failed save, Clear saved places, old
  rides opened over a route loaded for today after the weather changed (no requests made, same ground as saved),
  made-up vibration. **Not tried on an iPhone yet.**

## v52: look back over a ride before saving or discarding it (2026-12-21)

- **Why (owner):** after a ride to the store: be able to review and scroll through the ride just done before the choice
  to save or discard it. Until now ■ GPS went straight to a summary with Save GPX and Done.
- **What changed:** ■ GPS now opens the ride itself: the whole track on the map in its ground colors, with the same
  strip, elevation readout, ride bar, speed chip and rider as a route preview (owner: previews should be the same
  everywhere). Drag the strip, tap the line, or play it. A bar on the map has the stats, Details (the old summary),
  Discard (asks first) and Save GPX.
- **It shows what was recorded, not a new prediction.** Each trip point now also keeps the chance of each type, the
  trail's name and surface, ice kind and risk, and the map's elevation. `js/review.js` turns them into the strip and
  the lines. Predicting again would need signal, and would lose what vibration and reports said at the time.
- **After Save GPX the ride stays** until Done, since the phone may still be asking where to put the file, or you may
  have cancelled that. The copy on the phone (v51) goes only on Done or Discard, so a reload brings the review back.
- **Nothing replaces an unsaved ride.** GPS and test rides say "Save or discard your ride first". A route loaded
  meanwhile waits, as on a live ride, and is ready afterwards.
- A gap in the recording takes no distance in the strip, and is the dotted grey line on the map.
- **Not done:** saved rides aren't listed in the app; Save still means a GPX file.
- **Tested:** `tools/review-check.mjs`, and the app in Chromium (iPhone size upright and sideways, and a computer)
  with a made-up GPS ride and trail map, outside services blocked: drag, play, tap the line, Details, Save GPX, Done,
  Discard (and cancelling it), GPS and a route load while looking back, a 10 min gap, reload before and after saving.
  The map's own elevation was only checked offline. **Not tried on an iPhone yet.**

## v51: a ride survives a locked screen, another app or a reload (2026-12-21)

- **Why (owner):** after a ride to the store: be able to resume recording if the screen locks or you switch apps.
- **What a web app can't do:** iOS gives it no GPS while it's locked or in the background, so that stretch can't be
  recorded. Only a native app could. What we can do is keep the ride, start again at once, and be honest about the gap.
- **What changed:**
  - `js/trip.js` keeps the ride in IndexedDB on the phone: every 5 s, and when the page is hidden. Points are stored in
    blocks of 200, so a save stays small on a long ride. The copy goes when the summary is closed (Done), when a new
    ride starts, or with Clear saved places.
  - Back from a lock or another app: GPS is asked for afresh (iOS can leave the old watch silent) and recording goes
    on by itself. After more than an hour, or if iOS closed the app, "Resume your ride?" asks: Resume or Finish ride.
    Finish ends the ride when recording stopped, not now. Resume also turns Vibe back on, since iOS needs a tap for it.
  - More than 20 s without fixes while away is a **gap**: dotted grey on the map, a new `<trkseg>` in the GPX, "Not
    recorded" in the summary with the time and straight-line distance. It counts in neither distance nor km/h.
  - The first fixes after waking are left out while they're old or rougher than 100 m, for up to 10 s.
  - A reload while the summary is open brings the summary back (Save GPX can open another app).
  - `store.js` reopens the database when a write fails, since iOS can drop the connection in the background.
- **Bug found on the way:** live distance was about **double**. Each fix was measured from two fixes back
  (`state.prevFix`), so a straight 500 m read 990 m. Trip distance, km/h and the per-ground distances were all affected,
  from v19 on. Now measured from the last fix. Test rides were right (they use the route's own distance).
- **Privacy:** the ride in progress is now stored on the phone (before: memory only). README and Settings say so.
- **Tested:** `tools/trip-check.mjs`, and the app in Chromium at iPhone size with made-up GPS, a faked lock and clock,
  outside services blocked: 12 min lock, fixes that keep coming while hidden, reload then Resume, 2 h away then Finish,
  reload on the summary, GPX segments, Done, a lock straight after Start, Clear saved places mid-ride. **Not tried on
  an iPhone yet.**

## v50: explore in one tap per trail, suggested dirt loops, and trails join across short map gaps (2026-12-21)

- **Why (owner, on the live v47):** too many taps to add a trail, adding them one by one, and going back and forth
  between Keep, the route panel and Explore again. Then (owner, yes to the offer): have the app suggest the best few
  dirt loops, so you don't hunt for them. (Built as v48; v49 shipped first, so this is v50.)
- **Measured first, on real map data** (Overpass tiles and OpenFreeMap tiles around a 49 km uploaded mountain route,
  tapping the middle of every trail 40 m–1.2 km from it): 34% of taps found no way back on the full map and 57% on
  the simplified (OpenFreeMap) map, and 78% of the simplified map's loops were out-and-backs. Mapped trails often
  stop a few meters short of the road or trail they meet, and the simplified map has no shared point at crossings
  or tile edges. Overpass was also failing most requests that day (one mirror down, the other busy), so the
  simplified map is what many explore taps really get.
- **What changed:**
  - `js/explore.js`: a dead-end trail end within 20 m of another way is joined to it (`gapLinks`, both
    directions, a gap meter costs two). Same taps afterwards: 12% fail on the full map, 20% on the simplified
    map, and out-and-backs there fall to 23%. A trail 40 m away still isn't joined.
  - One tap adds: a tap on a trail adds it straight away by the smallest loop back to the route, with no popup and
    no Connect. The next tap chains on. A tap on the route starts a cut: tap trails, then the route again to
    rejoin, and it joins on that tap (**⤴ Loop back** finds the shortest way back instead). Cancel drops the cut.
  - No Keep and no Discard: every change goes straight into the route and its name. The bar shows the total added,
    **↶ Undo** and **Done**. Done just closes Explore; opening it again carries on. Undo last trail and Original
    route stay in the panel.
  - The ground check of the new route runs in the background (a newer change cancels an older check), so you can
    tap the next trail at once; a tap while a trail is still being joined goes next. A failed check no longer
    undoes the trail. The map only moves if the new bit is out of view.
  - A tap off any mapped way still shows the ground popup; a tap where the trail map hasn't arrived yet says so.
  - **Suggestions** (`suggestLoops` in `js/explore.js`): every dirt trail in view, 40 m–2 km from the route, gets
    its smallest loop (3 km legs at most, nearest 160 trails), ranked by new dirt less 0.35 per extra meter ridden
    (half the dirt for an out-and-back). Loops under 400 m of dirt or under 40% dirt are dropped, and so are loops
    that leave and rejoin within 150 m of a better one or share half their trails with it. The top 3 are drawn as
    orange dashed lines with a "+2.2 km dirt" chip; tapping the chip adds it. They refresh when the map moves (kept
    on screen until the new ones are ready) and after each change. It runs in slices so the map stays smooth: about
    0.3–1 s per view on a laptop for the 49 km route, ~7 ms per trail.
  - While exploring, the trail-ahead strip hides so the map gets its room (back on Done).
- **Tested:** `node tools/explore-check.mjs` adds a trail that stops 12 m short of the road (now a loop, not an
  out-and-back) and one 40 m away (not joined). Browser at phone size with the uploaded route, Overpass mocked with
  the real tiles saved that day (simplified-map tiles where Overpass had failed), everything else outside blocked:
  one tap added a 1.1 km loop; a second tap right after added 2.3 km; Undo; a tap on open ground showed the ground
  popup; Done renamed the route "+ 1 trail"; Explore again carried on; route → trail → route cut 1.2 km and added
  2.0 km on the rejoin tap; Undo. Suggestions: three chips on opening Explore (+4.2, +1.9, +1.2 km dirt); tapping
  the first added 4.3 km and three new ones showed. explore-check also checks a suggestion on the made-up map. No
  console errors besides the blocked services.

## v49: Elevation where you are, on both route strips (2026-12-21)

- **Why (owner):** while previewing a route, show the current elevation in the side panel, the same way
  everywhere a route can be previewed.
- **What changed:**
  - The **Trail ahead** header reads e.g. "Elev 312 m · 2.0 km ahead" whenever the elevation is known: riding or
    dragging through a route (uploaded GPX, A→B, demo, segment), and on live GPS (the spot you're on).
  - The route panel's strip header reads "Elev 312 m at start · leaving 4:00 AM", and "Elev 340 m at 1.2 km" while
    you hover or tap the strip. Its hover line uses the same "Elev 340 m" wording.
  - Both strips put a white dot on the elevation line at that point. One formatter (`fmtEle` in `geo.js`) and one
    interpolation (`eleAlong` in `strip.js`) serve both, so they always agree.
  - `pointAt` now keeps a route's own elevation (GPX, BRouter) when it interpolates. Before, the ride strip's
    look-ahead lost it and fetched terrain tiles instead, so its numbers could differ from the route panel's.
- **Tested:** browser at desktop and phone size, outside services blocked, demo GPX: route panel "Elev 15 m at
  start", hover at 17 km "Elev 7 m"; ride strip "Elev 15 m" at the start and "Elev 13 m" 155 m in; the header
  fits on one line at 390 px. surface-check, fit-check, trail-check and explore-check pass.

## v47: A→B explore looks and works like the uploaded route's (2026-12-21)

- **Why (owner, on the live v46):** on an A→B result the Explore button sat far down under ▶ Ride, styled
  differently from the uploaded route's, and taps on the route didn't add points.
- **What changed:**
  - An A→B result shows the same box at the top of the panel as an uploaded route, with the same
    **🧭 Explore nearby trails** button (segment picking stays for uploaded routes). Tapping it makes the route your
    own (as in v45) and starts exploring. The separate button under ▶ Ride is gone.
  - Restored the v45 fix that lets a tap on a coloured line (the A→B route's look-ahead) land as an explore point:
    the v46 merge had dropped it, so on A→B routes those taps opened the line's popup instead.
- **Tested:** browser (phone size, outside services blocked, BRouter and Overpass mocked): the A→B result shows the
  box and button at the top; Explore → route → trail → route → Connect cut 670 m and added 1.6 km; Keep; Export .gpx
  92 points. The uploaded-route test passes unchanged. No console errors.

## v46: Settings sideways on a big iPhone no longer splits the screen in four (2026-12-21)

- **Why:** on a Pro Max iPhone held sideways, opening Settings squeezed the app into the top-left quarter with
  Settings in the bottom-right quarter. The fix was made as v37 (PR 6) but never merged, so it's carried here.
  Those phones are over 900 px wide sideways, so the computer layout (`min-width: 900px`) and the sideways-phone
  layout both applied. The computer layout makes Settings a cell of the page grid (`grid-area: tools`); the
  sideways grid has no such cell, so the browser added a row and a column and split the page four ways.
  Smaller iPhones are under 900 px sideways and never hit it.
- **Changed:** the computer layout now also needs a height over 520 px, so a phone held sideways only gets the
  sideways layout, and the sideways layout keeps Settings an overlay (`position: fixed; grid-area: auto`)
  either way. The JS checks that said "narrower than 900 px means phone" now use the same media rules from the
  new `js/layout.js` (`isWide`, `isSideways`, `isUpright`): closing Settings when the A→B panel opens, the A→B
  panel's peek and swipe (upright only), fitting a route beside the panel, and where messages sit.
- **Tested** in the iOS Simulator (iOS 27.3) on an iPhone 18 Pro Max: the live v44 site in Safari reproduces the
  split with Settings open sideways; this branch as a home-screen app shows the map left, readouts right and
  Settings as a panel on the right, sideways and upright. The same change tested as v37 on an iPhone 18 Pro
  (unchanged) and an iPad Pro 11" (map-and-column layout sideways, phone layout upright).
## v45: explore A→B routes too; save offline and export .gpx side by side (2026-12-21)

- **Why (owner):** the explore tool should also work after setting A and B, so a short ride in town can get more
  dirt, and both kinds of route should be easy to save for offline use and export as a .gpx.
- **What changed:**
  - A→B results have **🧭 Explore nearby trails (add dirt)** under ▶ Ride. It makes the route shown your own route
    (as if uploaded: name "A→B 1.6 km"; A/B pins, stops and other route options go; Clear starts a new A→B), then
    starts exploring. Everything from v44 applies (route points to leave and rejoin, cut, Undo, Keep, Original route).
  - While exploring, trails that are likely paved (surface pavedProb ≥ 0.5) are drawn thin and dashed, dirt and
    gravel bold, so the dirt to add stands out.
  - Exploring: a tap on any coloured line (the test ride's look-ahead, painted trails) now lands as an explore point
    instead of opening that line's popup (Leaflet's Layer._openPopup is skipped for paths while exploring).
  - "Take it with you": **⬇ Save for no signal** and a new **⬇ Export .gpx** button side by side (the .gpx was only a
    small link under the bike computer section). The .gpx is named after the route, e.g. "ralibu-plus-1-trail.gpx".
- **Tested:** browser (phone size, outside services blocked, BRouter and Overpass mocked): A→B 1.6 km → Explore →
  route → trail → route → Connect cut 670 m and added 1.6 km → Keep → "A→B 1.6 km + 1 trail" 2.5 km; Save for no
  signal enabled; Export .gpx downloaded "A-B-1.6-km-plus-1-trail.gpx" with 92 points. The uploaded-route test from
  v44 passes unchanged. explore, trail, surface and fit checks pass. No console errors.

## v44: explore can cut and reroute the route, and kept trails can be undone (2026-12-21)

- **Why (owner's test of v41 on a real loop near a peak):** he tried to make the route take a trail loop instead of a
  wiggly stretch, cutting that stretch out, and couldn't: every point had to be off the route, and the app picked
  where to leave and rejoin by the smallest loop, which kept the wiggle. Also no way to undo trails after Keep.
- **What changed:**
  - A tap on the route while exploring is now a point too (white, the route's own popups are off while
    exploring): the first point on the route is where the new way **leaves** it, the last is where it **rejoins**,
    and the route between is cut (drawn as red dots, "cuts 670 m" in the bar). The popup says which it is.
  - `findLoopVia`: with both ends on the route, it takes the pass of each that makes the smallest cut (routes that
    pass a place twice), and the ways between points pay 4× along the stretch being cut, so the new way keeps off
    it where there's another way. One end on the route: the other end gets the smallest-loop leg as before.
    Two route points alone = cut that stretch and take the shortest other way. A single route point says to add a trail.
  - Up to 6 points (leave, up to 4 trails, rejoin).
  - Keep is remembered: the Route panel shows "N added trails kept" with **↶ Undo last trail** and **Original route**.
    Explore again starts from the kept trails (they glow, and the bar's Undo can take them off); Discard goes back to
    how the route was when Explore started. A new upload or Clear forgets them.
- **Tested:** `node tools/explore-check.mjs` adds a second made-up map (a route wiggling between two junctions, a
  ridge trail looping between them): route → ridge top → route cuts the wiggle and rides the ridge (2.4 km), in
  either tap order; two route points alone take the ridge; one route point alone is refused. All checks pass, and
  the trail, surface and fit checks. Browser (phone size, outside services blocked, Overpass mocked with the uploaded
  route plus a made-up loop): route → trail → route → Connect cut 670 m (expected 671 m) and added 1.6 km; Keep;
  panel Undo last trail back to 48.9 km; one trail point still loops; Original route; no console errors.

## v43: dirt wetness from 3–9 cm soil moisture on each spot's own range (2026-12-21)

- **Why:** the soil station check found the dirt model about 0.8 level too dry everywhere and late to show mud.
  Open-Meteo's 3–9 cm soil moisture tracks the probes well, but its level varies from place to place, so a fixed
  texture scale reads it badly. Read as "how wet for this spot" it scored far better (design in the research
  thread; the owner chose a one-time download per area).
- **What changed:**
  - The weather request adds `soil_moisture_3_to_9cm` (same single call).
  - New per-cell soil range (`js/weather.js`): one request to the historical forecast API for the past year of
    3–9 cm moisture and 6 cm soil temperature, kept as the 2nd and 98th percentile over unfrozen hours (6 cm >
    0.5 °C), saved in IndexedDB for good (`smclim:<cell>`). Fetched only when a spot in that 5 km cell is assessed,
    one download at a time, never by "save an area"; a failed download waits 30 min. When it lands, the cell's
    weather gets it and the live view refreshes (like soil). "Clear saved places" deletes it with the database.
  - `prior()`: with the range, wetness = 0.9 × (3–9 cm placed between p2 and p98) + 0.1 × rain index (+0.15 while
    raining), spread 0.9. Without it (not downloaded yet, no signal in a new cell, or weather saved before v43),
    the old formula, and the "why" list says it's rough.
  - Per-trail offsets learned from reports were against the old, drier model, so they'll be a little off at first.
- **Tested:** a cache-only run of `tools/soil-check.mjs --ideas` on the Mac (0 requests, 21 USCRN stations,
  53,923 station-hours of 2025). `--ideas` now runs the app's own `prior()` with the range attached. RPS (lower is
  better): the old model 0.183; **v43 0.105**, better at 21 of 21 stations, bias −0.85 → −0.19 level, mud the probes saw
  but the model called Firm/Tacky 66% → 21%. With the range taken from the other half of the year (out of sample),
  0.109, still 21 of 21. The fitted spread came out 0.9–1. Caveat: the "measured" level scales each probe between its
  own driest and wettest, so the remaining bias can't be fully trusted; timing (rank correlation 0.46 → 0.56–0.65) can.
  Offline Node test with a mocked Open-Meteo: two cells looked at three times make exactly one range request each,
  in turn; the estimate switches from the old reading to the range once it arrives. surface-check, fit-check and
  trail-check pass; the page loads with no errors with outside requests blocked.

## v42: the Dirt switch looks harder for dirt (2026-12-21)

- **Why:** the owner's short in-town ride came back the same on Road and Dirt, and they asked for Dirt to bend
  towards the nearest way the map confidently labels as dirt, rather than the most direct one.
- **What changed:** Dirt still routes with BRouter's `mtb` profile, now with two settings passed in the request
  (`&profile:path_preference=40&profile:MTB_factor=1`). path_preference (default 20) makes streets and paved
  paths cost more against trails. MTB_factor (default 0) adds a bonus for ways tagged dirt, ground, gravel,
  compacted and the like, and less for trails with no surface on the map. Same single request, no upload.
  - When Road and Dirt still come out alike and neither finds any dirt (under 5%), the note now says the map
    shows no dirt paths between the points, instead of the general "not much dirt in town".
- **Tried and dropped:** our own BRouter profile (uploaded to `/brouter/profile`, mapped dirt at 1x cost up to
  streets at 2x). brouter.de's nginx sent 403 for some of its routes every time, it needs an upload per user, and
  on suburban conservation land it found *less* dirt than `mtb` (0.6 km vs 2.2 km), because mtb already charges
  streets 2–3x what it charges trails.
- **Tested** against brouter.de (requests 25 s apart; it sends watchdog errors and 403s when pushed):
  - Suburban conservation land, 7 km: mapped dirt 2.4 → 3.7 km of the ride (+31% length, 7.0 → 9.2 km).
  - The owner's in-town example and a city-park route: the same ways as before. The map has no labelled
    dirt there (the riverside paths are tagged asphalt), so no router setting can find any.
  - A forest-trail area: `mtb` was already mostly dirt.
  - Offline: route.js builds the URL with the settings for Dirt only, Road and the other modes are unchanged.

## v41: explore off an uploaded route and add trails to it (2026-12-20)

- **Why:** after uploading a route (e.g. one from a route site) there was no easy way to look around it and try a
  nearby trail. The owner asked for: tap the map around the route to see the ground (as before), tap a nearby
  trail to add it, with the smallest loop back to the route, shown as an overlay so it's clear you're exploring.
- **First try (same PR), owner's feedback:** one tap = one trail made it hard to steer the loop back to the route,
  and it was hard to tell when a trail could be added (faint dashes, an Add button only inside the popup).
  Asked for up to 4 points. So:
- **What changed:**
  - Route panel (GPX loaded) has **🧭 Explore nearby trails**. It closes the panel, zooms to 14 if further out,
    draws mapped trails in view in bright blue with a dark edge (zoom 13+), loads the trail map where you look
    (background, one area at a time), and shows a blue explore bar at the bottom of the map.
  - A map tap opens the usual ground popup. On a trail it also drops a numbered point on it and lights the trail
    up ("Point 1 of 4 on …", ✕ Remove). Off any trail, or on the route, the popup says why nothing was added.
  - Up to 4 points, tapped in riding order; **⤴ Connect** in the bar (automatic at 4), **Clear** drops them.
  - `js/explore.js`: one point = two Dijkstra legs leaving the trail in opposite directions until each meets the
    route (a node within 25 m of it, legs up to 5 km); a dead end, or a loop over 2.5× longer than going out and
    back, is out and back. Several points = shortest ways between them in order, then the legs from the first and
    last point to the route whose ends give the smallest loop (both legs plus the route between them). Legs pay 5×
    for trail already used between the points, so the loop doesn't come back the way it went. Busy roads cost
    1.6× (tertiary 1.2×). No router request: works offline where the trail map is saved.
  - The route becomes start → leave point → the new loop → rejoin point → finish and is analyzed again (strip,
    heatmap, exports and Ride use it). The new stretch glows blue under its terrain colours, ringed dots mark where
    it leaves and rejoins, and any stretch of the original it skips is grey dotted. Bar: "+901 m · skips 572 m",
    Undo, Keep (route renamed "name + N trails") and Discard (back to the upload). Clear ends it too.
  - Fix: the route strip and heatmap no longer throw when drawn while the panel is hidden (zero-width canvas).
- **Tested:** `node tools/explore-check.mjs` (made-up map: a loop off a road, a dead-end spur, a tap on the route,
  an unconnected trail, the leg cap, a second addition, a loop through two points in either order, an unreachable
  point) all pass; trail, surface and fit checks still pass. Browser (phone size, outside services blocked,
  Overpass mocked with the uploaded route as a road plus a made-up dirt loop): Explore → two points → Connect →
  +901 m loop skipping 572 m, Undo, one point → Connect, Keep renames the route, a tap on the route explains why
  nothing was added, Clear ends exploring. No console errors. Not yet tried on real trails or an iPhone.

## v40: frozen ground vs a frozen crust (2026-12-20)

- **Why:** the soil station check (v39 tools) found "Ground frozen" was really "the top is frozen": it used
  Open-Meteo's 0 cm soil temperature, and 76% of its calls had unfrozen soil 5 cm down. A frosty crust over soft
  dirt rides very differently from frozen ground.
- **What changed:** the weather request adds `soil_temperature_6cm` (one more variable, same single call).
  - **Frozen ground** (firm, slippery) now goes by the soil 6 cm down (≤ −0.5 °C), not the top.
  - **Frozen crust** is a new hazard (❄ flag, 45–60%) when only the top is frozen: slick, and the dirt below is
    as wet as the model says.
  - The thaw rule is unchanged (top frozen in the last 18 h and not now: greasy).
  - Weather saved before v40 has no 6 cm values, so it behaves as before until it's fetched again.
  - Bike exports are unchanged: they carry only an ice yes/no, so a crust shows as ice there.
- **Tested:** a cache-only run of `tools/soil-check.mjs --ideas` (0 requests, 21–24 USCRN stations, 2025,
  against 5 cm soil ≤ −0.5 °C). v39's 0 cm rule caught 76% of 2,114 frozen hours with 76% of 6,632 calls false.
  6 cm alone catches 77% with 62% of 4,250 calls false. Requiring top **and** 6 cm caught only 70% (60% false),
  so it was dropped. Crust calls (2,722) had skin temperature ≤ 0 °C in 94% and frozen 5 cm soil in only 5%.
  A "thawed on top, frozen below" mud call was tried and dropped: 5 cm soil was frozen in only 29% of its 551 calls.
  `--ideas` now also prints the app's own v40 calls ("App v40" lines); the main soil-check section still shows
  v39 behaviour because it doesn't fetch 6 cm. Synthetic weather through `Series.at` and `prior` gives frozen
  ground, crust and the old behaviour without 6 cm data as expected. surface-check, fit-check and trail-check pass.

## v39: pavement or dirt: the sensor decides on a ride, the neighbours when planning (2026-12-20)

(v37 and v38 are the sideways-layout and screen-awake PRs; this one is numbered after them.)

- **Why:** the first real ride (all paved, mostly bike path) read 13% Tacky, because paths with no surface tag
  default to dirt. Making untagged paths lean paved would hide what the owner wants to catch on a ride: a short
  dirt cut-through between two streets. One lean can't serve both, so it now depends on what the app knows.
- **On a ride (vibration on, bike mode):** the map is only the starting guess and vibration gets the final say on
  pavement or not. `SurfaceSense` (js/vibration.js) learns your own pavement feel (rms per speed) on ground the map is
  sure is paved (≥ 85%) and your dirt feel where it's sure it's dirt (≤ 5%). Until it has one of them it assumes dirt
  shakes 1.8× as hard. Each second gives a log likelihood ratio, dirt vs pavement, capped at ×3 at first and growing
  with every second that keeps feeling the same, up to ×60. So one curb or rough crossing doesn't flip a street, a dirt
  patch mapped as an untagged street turns to dirt in about 3 s (tests: 1–3 s), and even tagged asphalt turns if it
  keeps feeling like dirt (about 8 s). Smooth ground *tagged* dirt stays dirt (packed or damp dirt is smooth too).
  Hike mode leaves this to the map (steps drown out the ground). The saved trip records what it showed.
- The dirt-ladder analyzer (how soft) now runs wherever the estimate is dirt, including a patch the map called
  pavement, and its evidence no longer moves the Road-versus-dirt split (`ladderOnly` in model.fuse).
- App and replay share one function, `liveEstimate`, so the replay tool tests exactly what the app does.
  The replay's "Vibration feel" column now shows "× pavement" too.
- **Planning or a loaded GPX (no sensor):** an untagged trail, footpath or bike path reads its surface from the ways
  around it (`surfaceInContext`, js/osm.js). Tagged trails it joins vote (×2 for the same name, ×2 when it's paved, or
  dirt, at both ends); roads count a quarter; untagged pieces of the same kind are walked through for up to 400 m.
  An untagged link between paved pieces of a bike path goes from 12% to about 80–90% paved; between dirt trails to 3%.
  Under trees (≥ 50% canopy) an untagged trail is 30% less likely paved. Routed (A→B) stretches find their mapped way
  so they get the same treatment.
- Untagged ways no longer pretend: the label says e.g. "Trail: surface unknown, likely paved" (or "likely dirt or
  gravel"), and the reasons say why ("Joins paved paths at both ends"). The card shows "Feels like dirt (map: …)" when
  vibration overrules the map.
- **Tested:** `node tools/surface-check.mjs` (new, offline, 18 checks: neighbours, a dirt patch on a street, a bump,
  tagged asphalt, a smooth untagged path, starting on dirt, hike mode). The replay demo gives the same table as before
  (its dirt is tagged). Trail and FIT checks pass. App loads in Chromium with no console errors.
- **Not done:** the 1.8× dirt-to-pavement guess and the ×60 cap are from made-up data. The real bike-path ride should be
  replayed on the Mac with this branch, and a ride with a real dirt patch is needed to tune them.

## v38: the screen stays on while dirtType is open (2026-12-20)

- **Why:** the owner asked for the screen to stay on the whole time dirtType is open on the phone, and to turn
  off only when they lock the phone or switch apps. On the first real ride the phone went to sleep and iOS
  paused the app (the trip got 5 points). Before this, the app only held the screen on while GPS tracked.
- **What:** Settings › Screen › "Keep the screen on while dirtType is open", on by default, saved as
  `dirttype:awake` (kept by "Clear saved places"; it isn't place data). It uses the Screen Wake Lock API. The
  phone drops the lock by itself on lock or app switch, so the app asks again on every `visibilitychange` back
  to visible. If a request is refused (some browsers want a tap first, and Low Power Mode can refuse), the next
  tap anywhere tries again. GPS tracking and test rides hold the lock even with the setting off, as before.
  Without the API (iOS before 16.4) the checkbox is greyed out with a note. Home-screen apps on iOS only get
  the lock from iOS 18.4 (WebKit bug 254545).
- **Tested:** desktop Chromium at phone size, outside requests blocked, `navigator.wakeLock` replaced by a
  counting fake: lock taken on load; dropped when hidden and taken again when visible; unticking releases it
  and coming back doesn't retake it; the setting survives a reload; a refused request is retried on the next
  tap; 5 quick toggles end with nothing held; with the setting off, GPS takes the lock, keeps it across an app
  switch and releases it on Stop. No page errors. Not tried on an iPhone yet.

## Ride replay: test real rides at home (2026-12-20, tools only, no app change)

- **Why:** real-world testing means riding with dirtType open, then guessing afterwards why it said what it
  said. Recording the ride with the Sensor Logger iPhone app (Location + Accelerometer, zip export) lets the
  same ride be replayed through the model again and again at the desk, e.g. before and after a model change.
- **Added `tools/ride-replay.mjs`:** reads a Sensor Logger export (zip or folder) and replays it:
  - The GPS track goes through the app's own `assessPath` (50 m chunks, the ride's own times, weather as of
    the ride day), the same way the app treats a loaded GPX route. Live riding without a route looks ahead
    along the predicted trail instead; for the ground under you that gives the same model inputs.
  - The accelerometer goes through the app's own `MotionSensor` (1 s RMS windows, its clock driven by the
    recording) and `VibrationAnalyzer`, once per GPS fix and only off pavement, as `updateHere()` does.
    iOS `Accelerometer.csv` is acceleration without gravity in m/s², the same as Safari's `acceleration`.
  - It compares, per stretch: your notes (`notes.txt`: time, distance or clock time plus a ground word;
    Sensor Logger annotations that start with a ground word count too), the model alone, the model plus
    vibration, and with the app's own trip file (Save GPX) what the app actually showed. It lists the
    disagreements in words and scores each against your notes. `--csv` writes per-second rows.
  - Every outside request is saved to `replay-cache.json` next to the export, so a ride asks the servers
    once (a 2 km ride: ~4 Overpass tiles, 1 weather, 2 elevation batches, a few soil lookups) and then
    replays offline. Terrain PNG tiles are refused (node can't decode them), so elevation comes from
    the app's existing Open-Meteo fallback. `--offline` never touches the network. No coordinates are
    printed or written.
- **Added `samples/replay-demo/`** (made by `tools/make-replay-sample.mjs`, all invented): a 1.8 km ride on
  made-up trails with a street, tacky track, muddy creek trail and firm gravel, accelerometer shaped like
  the app's simulator, notes, one annotation, a fake trip file and the cache of made-up server answers.
- **Tested:** `node tools/ride-replay.mjs samples/replay-demo/demo-ride.zip --offline` runs with no
  network: 16 requests answered from the cache. Model alone matched the notes on 19% of the distance,
  model + vibration 39% (vibration turned the muddy creek from Soft to Muddy). Gravel reading 1.85×
  harsher than usual stayed Tacky: vibration's position is relative to the ride's average prior, so it
  only pulled halfway to Firm. That's the kind of thing to check on a real ride; the model is unchanged.
- **First real run (fixes):** the replay cache saved binary answers as text, which broke OpenFreeMap's
  vector tiles ("bad wire type"); it now keeps them as base64 and drops entries in the old format. An
  Overpass server answering 200 with something other than JSON is no longer cached, and the tool prints
  the error text it sent (on the first real ride both mirrors sent their XHTML error page; the
  simplified OpenFreeMap map stood in).
- **Privacy:** real rides go in `routes/` (git-ignored). `.gitignore` also ignores `*.zip`,
  `replay-cache.json` and `dirttype-trip-*.gpx` anywhere except the demo folder.

## Research ideas scored against the soil stations (2026-12-20, no app change)

- **Why:** three research passes listed ways to improve the dirt and frozen calls. `node tools/soil-check.mjs --ideas`
  (new `tools/soil-ideas.mjs`) scores them next to today's model on the same 2025 station-hours. It cost one extra
  Open-Meteo request (3–9 cm and 9–27 cm soil moisture, 6 cm soil temperature) and one extra soil survey request
  (field capacity, wilting point) per station: 48 in all, run from the owner's Mac. A second run came from cache.
- **Scores:** ranked probability score (RPS, lower is better, respects the Firm…Sloppy order) and wins per station
  (21 stations with every input). Weights and the spread were fitted leaving one station out.
- **Results (RPS; today's model 0.183, timing rank-corr 0.46):**
  - Open-Meteo 3–9 cm moisture as this spot's own percentile: 0.109 (21/21 stations), rank-corr 0.62. With
    percentiles taken from the *other* half of the year: 0.118 (18/20), rank-corr 0.68. Blended 0.9 with the rain
    index: 0.108. 0–3 cm and 9–27 cm percentiles do about as well (0.116, 0.110).
  - Today's formula fed 3–9 cm instead of 0–3 cm (no percentiles): 0.173 (21/21), rank-corr 0.55. Part of today's
    weakness is the texture formula clamping to 0 or 1.
  - FAO-56 drying bucket: 0.164 alone, 0.115 half and half with 3–9 cm percentiles (worse than percentiles alone).
  - Rain ×1.25: 0.1795; three-point rain mix: 0.1790. Real but small.
  - Fitted spread for the best idea: 0.9 (today 0.55), held-out RPS 0.102 vs 0.108; an 80% range covers 80% of
    held-out hours and is about 1.9 levels wide.
  - Frozen ground: 6 cm soil temperature ≤ −0.5 °C catches 77% of frozen hours (today 76%) with 62% false calls
    (today 76%). Calls where only the surface is frozen match the infrared skin temperature ≤ 0 °C 94% of the time,
    so "frost crust" is a fair label for them. Requiring no snow cover cut the catch to 49%: not used.
- **Honest limits:** the "measured" level scales each probe between its own driest and wettest, so the percentile
  ideas share its scale; the other-half-year row shows the lead isn't only from fitting on the same hours, but the
  absolute "0.8 level too dry" figure can't be trusted from this yardstick. Trust timing (rank-corr) more than bias.
  Not testable here: thaw over frozen ground, soil stickiness (plastic and liquid limits), water table depth.

## Soil station check of the dirt model (2026-12-20, no app change)

- **Why:** to see how good the wet/muddy and frozen calls are without riding. New `tools/soil-check.mjs` runs
  `prior()` for natural dirt on open ground every 3 h at NOAA USCRN stations (hourly soil moisture and soil
  temperature at 5 cm, an infrared ground-skin temperature and a rain gauge), with weather from the Open-Meteo
  historical forecast API (the same fields the app reads) and soil from USDA SDA via `js/soil.js`.
  "Measured" level = the same ladder formula fed with the station's own 5 cm moisture, scaled between the driest
  and wettest it got in the period (unfrozen hours only, since a frozen probe reads dry). `Series` in
  `js/weather.js` is now exported for the tool; nothing else in the app changed.
- **Gentle on the services:** one request at a time, 2–8 s apart per host, back off on 5xx, stop at once on 403
  or a 429 that names a daily/hourly cap, every reply cached in `tools/.cache/` (git-ignored), generic client
  name. Open-Meteo's daily cap was already used up on the shared cloud address, so the run was done from the
  owner's Mac (about 26 Open-Meteo requests in all). NOAA's server often times out on connect; the tool retries.
- **Result, 24 stations, all of 2025, 61,690 unfrozen samples:**
  - Same level 35%, within one level 79%. The model reads **drier than the sensors at all 24 stations and in
    every month**: 0.82 of a level on average, about 1.1–1.3 levels from December to April, 1.0 on clay-ish
    soil (about 0.5 on sand and loam).
  - It dries out too fast: 6 h after a rain day it's 0.4 level too dry, from 2 to 10 days after about 1.0–1.1.
    When the sensors read Muddy or worse, the model said Firm or Tacky 66% of the time. When the model said
    Muddy or worse, the sensors read Firm or Tacky only 11% of the time (it rarely calls mud wrongly).
  - Ranking (does it rise and fall with the sensor): median 0.48 per station. Open-Meteo's own top-3 cm soil
    moisture alone scores 0.55, so the rain index isn't adding skill at this depth. OK Goodwell is the outlier (−0.23).
  - Open-Meteo rain is about 20% below the station gauges (median ratio 0.80; 14 of 23 stations off by > 20–25%).
  - **Caveats:** the sensors are 5 cm under grass; a packed trail tread dries from the top faster, so part of
    the long after-rain gap is depth, not model error. The ladder mapping of the sensor is our own choice, so
    trust the direction and the patterns more than the exact size of the bias.
- **Frozen ground:** 2,114 frozen hours at 5 cm, 6,632 "Ground frozen" calls. It catches 76% of frozen hours,
  but 76% of its calls had unfrozen soil at 5 cm. Against the infrared ground-skin temperature only 6% are false,
  so it really answers "is the surface frozen" (frost crust, snow surface): e.g. 811 calls and no frozen soil at
  Gaylord, MI, where snow insulates the soil. In "thawing, greasy" hours it reads 0.98 vs 1.71 measured.
- **Not changed yet** (the owner decides): slower drying on clay and in the cold season, more weight on
  Open-Meteo soil moisture, and splitting "surface frozen" (short-lived crust) from "ground frozen".

## v36: the ride bar's back button is a round arrow (2026-12-20)

- **Why:** on a narrow side panel (desktop window, v35 live) "‹ Details" plus ■ Stop and the percent pushed the
  speed chip (5×) off the right edge of the ride bar, so it was cut off.
- **Changed:** ‹ Routes / ‹ Details is now a round 34 px back arrow, the same size as ✕, with the same tooltip
  and an aria-label ("Back to the routes" or "Back to the route details"). The percent text can now shrink
  (ending in "…") instead of pushing any button out of the bar.
- **Tested** in headless Chromium (BRouter faked, other outside requests blocked) at 1400×900, 1100×800,
  900×700, 390×844, 320×640, 844×390 and 667×375: the speed chip sits fully inside the bar every time, the
  arrow is 34×34. The percent text is shortened at 320 wide and on sideways phones (e.g. "0.7% · 88 m of 12…").
  A canvas "addColorStop non-finite" page error on resize shows up on main too; it's not from this change.

## v35: per-trail corrections learned from your reports (2026-12-20)

- **Why:** from the ideas list ("this trail is always wetter than predicted"). A spring, a clay band or a sunny
  ridge that the soil map and weather grid miss shows up again and again in reports on the same trail.
- **How:**
  - A report now saves the OSM way id and the trail's name (`way`, `name`). Right after a dirt report (Firm to
    Sloppy), the app assesses that spot and saves the prior's mean on the ladder before reports and before any
    trail correction (`pm`, from the new `prior().rawMean`). `pm` is null when the comparison means nothing: no
    weather, a road, a surface that isn't natural ground, or frozen ground.
  - `reports.computeOffset`: the misses (reported level − `pm`) on one trail, averaged per day so one ride's
    taps count once, weighted by age (half-life 120 days), and shrunk toward 0 with 2 pseudo-days. It needs
    3 different days, is capped at ±1.5 levels, and is ignored under ±0.15. "One trail" is the same way id, or
    the same name within 3 km (a trail is often split into several OSM ways).
  - `assess.evaluate` finds the trail for each spot (the way it was assessed on, else the nearest within 20 m)
    and passes `trailOffset(...)` to `prior()`, which adds it to the mean on natural, unfrozen ground and gives
    a reason. Results are cached per trail and day, and recomputed when reports change.
  - Settings shows "learning N trails" next to the report count. Clearing reports clears the corrections.
- **Guesses, to tune with real rides:** 3 days, 2 pseudo-days of shrinkage, 120-day half-life, the ±1.5 cap,
  3 km for names. The offset is the same whether the ground is dry or wet; a trail that only runs wetter after
  rain will also read slightly wetter on dry days. Scaling it by wetness is the obvious next step once there
  is data to tell.
- **Not done:** reports from before v35 have no `pm`, so they don't count (filling them in would mean asking
  Open-Meteo for past weather). A report made with no weather data (no signal and nothing cached) never counts.
- **Tested:**
  - `node tools/trail-check.mjs` (new, offline): 18 checks, including one day counting once, other trails,
    Road, Icy and unnoted reports ignored, same-name pieces within 3 km joined and 10 km apart kept apart,
    ageing, the cap, misses that cancel out, saved reports through localStorage, and `prior()` moving only on
    dirt, never below Firm, with the reason text. All pass.
  - Desktop Chromium at phone size with every outside request blocked (Leaflet served from a local copy): a
    made-up trail injected into the graph, a map tap, then a Muddy report. The saved report carried the way id
    and name, and `pm: null` because weather was blocked, as intended. Through `assessPoint` with 4 days of
    +1.5 misses, the prior moved by +1.0 with the reason listed, both by way id and by nearest way, and not at
    a spot 2 km away. No console errors. Not tried with live weather or on a phone.

## v34: smooth test-ride playback, speeds up to 20× (2026-12-20)

- **Why:** the rider arrow jumped once a second during a test ride (the replay sent one fix a second and the
  map snapped to it), and 50× and 100× went by too fast to read. The owner asked for smooth motion and a 20× cap.
- **How:** the replay still makes one fix a second for the terrain work, but between fixes it moves at a steady
  rate (`ReplaySource.alongAt(t)`, `js/tracker.js`), and the next fix lands where the glide got to, so nothing
  jumps. `glideFrame` in `js/app.js` draws the rider every frame along the route, places the marker without
  Leaflet's whole-pixel rounding, and, while following, moves the map by the same sub-pixel amount
  (`map._rawPanBy`, Leaflet 1.9 internal) so the rider stays still in the middle. Tiles and lines get a
  `moveend` twice a second. The arrow follows the route's direction and turns over ~0.1 s at corners instead of
  snapping. The speed wander (±15%) now drifts slowly instead of changing each second. ■ Stop stops right where
  the arrow is drawn.
- **Speeds:** 1×, 2×, 5×, 10×, 20× (chip and Settings). An old setting above 20× becomes 20×.
- **Checked** (headless Chromium, demo route, outside requests blocked): at 20× the rider moves 96 to 102 m/s
  every frame with no gaps, sits on the same screen pixel the whole time, and the map moves 99 to 102 m/s per
  frame; no frame took longer than 17 ms. Stop, Start, dragging the map (follow turns off), dragging the Trail
  ahead graph, and reaching the end all work, with no page errors. Not yet tried on an iPhone.
- **Version:** v34, because route picking (v33) shipped first.

## v33: picking a route: tap it on the map, and back from a test ride (2026-12-20)

- **Why:** the owner found the route options flow unclear. Tapping a grey route opened a popup with a
  "Use this route" step, and after **▶ Ride this route** there was no obvious way back to compare the options
  (only the A→B button, which doesn't say that).
- **Changed:**
  - Tapping a grey route on the map shows it straight away (no popup, no "Use this route"). On a computer,
    hovering a grey route shows its name, distance and time with "Tap to show this route". The list says
    "Tap one here or on the map to show it."
  - The phone's one-line summary (panel swiped down) starts with which route is shown, e.g. "Option 2 of 3".
  - The ride bar has **‹ Routes** (‹ Details for a single route) while an A→B or GPX ride runs with the panel
    closed. It pauses the rider, opens the panel at the route options (not the swiped-down view on a phone)
    and fits every route in view. ▶ Start resumes from the same spot.
  - The "drag the Trail ahead graph" tip no longer pops up 2.5 s after the ride if it's already stopped.
- **Version:** v33, because two unmerged branches both say v30 (smooth playback, per-trail corrections) and
  will take v31 and v32 when they ship.
- **Tested** in headless Chromium with BRouter faked (three bends of the demo route) and every other outside
  request blocked: 3 routes listed; hovering a grey route showed "Option 2 · 12 km · ~33 min / Tap to show this
  route"; tapping it made Option 2 the shown route with no popup and no pin dropped; ▶ Ride this route closed
  the panel and showed ‹ Routes; ‹ Routes reopened the list with Option 2 still highlighted, all routes in view,
  rider stopped (▶ Start). Same at phone size (390×844): the panel opens full at the route list.

## v30: the background map works offline (2026-12-20)

- **Why:** next on the ideas list. Saved areas and routes worked with no signal, but the map under them was
  blank unless you'd already looked at the place.
- **What:**
  - New background map, **Offline-ready** (`js/basemap.js`): OpenFreeMap vector tiles (OpenMapTiles schema),
    drawn on a canvas per tile as a Leaflet `GridLayer`. It draws land cover, land use, parks, water, streams,
    buildings (zoom 13+), roads with casings, tracks and paths (brown and red dashes, like the usual OSM map),
    railways, peaks with height in feet, and place names. Zooms 15–19 are drawn sharp from the zoom-14 tile.
    If a tile can't be had, it draws from a less detailed one (up to 4 zooms out).
  - Settings → Map: the "Switch to topo map" button is now a **Background map** choice of Street, Topo or
    Offline-ready.
  - **Save for offline** (area or route) now also saves the background map at zooms 10–14, 4 at a time, into the
    `dirttype-basemap` cache. That's about 16 tiles for 2 km, 79 for 5 km, 194 for 10 km, and ~130 for a 55 km
    route corridor.
  - **Filling gaps:** on Street or Topo, the first tile that fails to load puts the vector map underneath, so a
    saved area shows a map even on those. It doesn't wait for the phone to say it's offline, because on a weak
    signal it usually doesn't.
  - Service worker: vector tiles are answered from the saved cache, then a looked-at cache
    (`dirttype-vtiles`, newest 600), then the network. Copies older than 30 days are refreshed when there's
    signal and used anyway when there isn't. The cache key leaves out OpenFreeMap's weekly build name, so saved
    tiles outlive a new build. The last tile URL template is kept in localStorage (`dirttype:ofm`) so the map
    starts with no signal. The trail-map fallback (`js/vectortiles.js`) shares the template and the cache.
  - "Clear saved places" deletes both vector caches (checked).
- **Guesses to check on a real ride:** colors and line widths were chosen by eye, not compared with real
  tiles yet. Labels can be cut at tile edges, and there are no road or trail names. Tile sizes were assumed to
  be ~10–150 KB.
- **Tested** in headless Chromium with every outside server faked or blocked, using a made-up vector tile
  (lake, wood, nature reserve, stream, building, road, street, track, path, peak, village):
  - Online, the Offline-ready map drew at zooms 12, 14 and 16. 21 tiles were fetched and kept in
    `dirttype-vtiles`.
  - Saving a 2 km area saved 19 background tiles. Saving again fetched nothing.
  - Cut off (tile requests refused), with **Street** chosen and a reload, the OSM tiles failed and the saved
    vector map filled in at zooms 13 and 17, with no tile requests reaching the network. Offline-ready drew at
    zoom 15. An unsaved place stayed blank.
  - Clear saved places emptied `dirttype-basemap`. No console errors.

## v29: cleanup (2026-12-19)

- **Files:** every published file is used; each JS module is imported and listed in the service worker's
  `SHELL`, and every icon is referenced. Nothing was removed from the repo.
- **Code nothing called, removed:** `colorFor` (`js/model.js`), `TRAIL_TILE` (`js/osm.js`), `iceTimeline`
  (`js/roadwx.js`) and `toGpx` (`js/tracker.js`).
- **Styles:** removed the old box-bar rules for the top card (`.dist .bar/.fill/.ghost/.lbl`), which the
  waveform replaced. Eight rules that were set once and then changed again further down (from the facelift)
  are now one rule each with the final values, so the look is unchanged.
- **Local only (not in git):** deleted `.DS_Store` and `bike/test-files/` (`tools/fit-check.mjs` makes them
  again), plus the old test copies and route replies in the session scratch folder.
- **Checked:** `node tools/fit-check.mjs` passes, and the home-screen app in the iOS Simulator looks the same as
  before.

## v29: a sideways layout for phones (2026-12-19)

- **Seen in v28 testing:** sideways on a phone, the upright layout is taller than the 402 pt screen. The bottom bar
  went off screen, and the Dynamic Island covered the left edge of the map.
- **Fix** (`styles.css`, a media query for a sideways screen under 520 pt tall):
  - The map fills the left. The top card, Trail ahead and the bottom bar stack in a column on the right
    (360 pt, or 42% of the width).
  - The top card and waveform are smaller, Trail ahead takes the space left and scrolls if it must, and the
    bottom bar is tighter.
  - Left and right safe-area padding keep everything clear of the Dynamic Island on either side.
  - Settings opens as a full-height panel over the right column. A→B opens as a full-height sheet on the right,
    always open, with no peek handle (the same as on a computer).
  - Messages show over the map, not the column (`toast()` in `js/app.js` skips its above-the-strip position
    when sideways).
  - Upright and on a computer nothing changes.
- **Checked in the iOS Simulator** (iPhone 18 Pro, home-screen app):
  - Sideways with the camera on the left, then on the right: the bottom bar is fully on screen and nothing sits
    under the camera.
  - Settings opens down the right side, scrolls and closes. A→B shows A, B, Travel, Leave, the Road/Dirt
    switch and Analyze in one screen.
  - Turned back upright: the same as v28.
- **Seen, not fixed:** after turning the phone, thin seams can show between map tiles until the map is moved to
  a new area. It's a Safari drawing quirk with Leaflet tiles. Two tries didn't clear it (rounding the map's
  position after a resize, and tiles half a pixel larger), so both were taken out.

## v28: the home-screen app now fills the screen (2026-12-19)

- **Seen:** opened from the iPhone home screen, v27 left an empty band (about 90 pt) under the bottom bar.
- **Cause:** a known iOS quirk with home-screen web apps that use `black-translucent`: the page's 100% height
  can come out shorter than the screen, because the status bar is drawn over the page. `#app` used
  `height: 100%`.
- **Fix:**
  - `fitScreen()` in `js/app.js` runs only in a home-screen app (`navigator.standalone` or
    `display-mode: standalone`). It sets `--app-h` to the larger of `innerHeight` and the screen's height for
    the current orientation, using the screen height only when the window spans the screen's width (not iPad
    split view). It runs again on resize and rotation.
  - html, body and `#app` use `height: var(--app-h, 100%)`.
  - A browser tab is unchanged.
- **Checked in the iOS Simulator** (iPhone 18 Pro, iOS 27.3, screen 402×874 pt). Each build was served locally,
  added to the home screen with Safari's Add to Home Screen, and opened from there, with a temporary
  on-screen readout of the layout numbers (not committed).
  - **v27:** reproduced the empty band under the bottom bar.
  - **The numbers:** the safe areas are 62 pt top and 34 pt bottom. At launch, iOS reports
    `innerHeight`/`clientHeight` as 812, the screen minus the status bar, and later corrects `innerHeight` to
    874. CSS `100vh` is only 778.
  - **Adjusted:** a first version also set html/body to `100vh`. That was removed, because 778 made the body
    shorter than the app.
  - **v28:** the app is 874 tall, the bottom bar ends at 874, and the page doesn't scroll when swiped.
    Sideways, the app is 402 tall (the full screen height).
- **Not fixed (found while testing, same in v27):** sideways on a phone, the portrait layout (top card, map at
  least 180 pt, strip and bar) is taller than 402 pt. The bottom bar goes off screen, and the Dynamic Island
  covers the left edge (no left/right safe-area padding).

## A→B: other options went missing when the routing service was busy (2026-12-19, v27)

- **Seen:** the owner planned a ~24 km route and got only one route, with no options and no message.
- **Cause:** brouter.de is free and shared. Under load it refuses requests with "operation killed by
  thread-priority-watchdog" (HTTP 400). A check with three requests on an unrelated city route got 2 of the 3
  refused. Alternative routes were fetched in a `try` that only logged to the console, so they silently
  disappeared.
- **Fix:**
  - `planRoute` retries a busy reply (watchdog, 429, 503 or "busy") twice, gently: after 2 s, then 5 s. An
    error that is still busy is marked `busy`, with a plain message.
  - The route panel counts busy alternatives and says "The routing service was busy, so only one route is
    shown. Tap Analyze again in a minute for the other options."
  - A set cut short isn't remembered, so the next Analyze asks again.
- **Checked** with a fake BRouter that refuses alternatives like the real one:
  - Busy once: each alternative was retried once and all 3 routes showed with no warning.
  - Busy always: 3 tries each, the one route was still shown, and the warning appeared.

## A→B: Road / Dirt sliding switch (2026-12-19, v27)

- **Ask:** a sliding switch for A→B routes between Road and Dirt. Road shows 3 road-heavy routes and the best of
  them. Dirt shows 3 routes that try hardest to take the rider through dirt. If the two sets are too similar
  (a short trip in town, say), tell the rider.
- **Switch (`#rpTerrainMode`):** a machined track with a knob, Road on the left (silver) and Dirt on the right
  (bronze). Tap the track or a label, or slide it with a finger. The setting is remembered
  (`dirttype:terrain`). It shows for the bike modes (Mountain bike, Gravel, Road bike), not for Hike, Car,
  Straight line or a loaded GPX. Flipping it with routes on screen swaps to the other set at once.
- **Routing (`js/route.js`):** the switch picks BRouter's profile (`TERRAIN_ROUTER`: road → `fastbike`,
  dirt → `mtb`). The Travel choice still sets the speed. Each side gets BRouter's three alternatives
  (0, 1, 2), with duplicates dropped as before.
- **Ranking:** road mode adds a cost for unpaved metres, and dirt mode for paved ones (0.8 per metre). Ice, mud
  and time still count, so a muddy trail can still lose in dirt mode. "Why" names the reason ("the most dirt
  (x% vs y%)", "less road …"). The list header says "3 routes for dirt / for road".
- **Too similar:** the first time a pair of points is analyzed, the other side's first choice is fetched (one
  extra request) and compared.
  - The sets are "nearly the same" if any route is shared (over 90% of points within 25 m) or the best dirt
    shares differ by under 10 points.
  - A note then explains it, worded for a short trip in town when the routes are under 8 km.
  - The road/dirt preference is then left out of the ranking.
- **Gentle on BRouter:** each side's set is kept, so flipping back costs no requests (first route included).
- **Bug found while testing:** the comparison passed a route wrapper where a route was expected and threw.
  It was fixed before commit.
- **Checked** at 375×812 with BRouter mocked per profile (fastbike: residential, tertiary, cycleway; mtb: track,
  path, gravel track) and Open-Meteo faked, all else blocked:
  - Road gave 3 routes at 100% road, with fastbike 0/1/2 plus mtb 0 for the comparison, and no note.
  - Dirt gave 3 routes at 0% road, with the least muddy as best.
  - Flipping back made 0 requests.
  - With both profiles returning the same streets, the "nearly the same … short trip in town" note showed.
  - The switch was hidden for Hike and Car and shown for the three bike modes.

## A→B: other route options in dark grey, chosen route outlined (2026-12-19, v27)

- **Ask:** the routes that aren't highlighted in the three-route comparison were still hard to see. Make them a
  darker grey.
- **Change (`js/routeui.js`):** the other options are now one solid dark-grey dashed line (#4a5058 on a dark
  casing), instead of faint dashed condition colours on a pale casing. They show on both green park and pale
  streets.
- The chosen route gets one bright outline under its whole length, so a Road-grey best route never blends
  with the grey options. A first try outlined each piece separately, and the next piece covered it.
- Tapping an option still opens its "why" popup.
- **Checked** at 375×812 with a mocked router (three routes: track, residential, cycleway) and outside
  requests blocked.

## Flow: waveforms instead of boxes, and a rider speed control (2026-12-19, v27)

- **Ask:** a way to speed up the rider when previewing a route. Also, make the app feel more flowing and racy,
  with fewer "windows and buttons". For example, the top card's six terrain buckets should flow into one
  another, like a music waveform, and that should set the new look.
- **Speed:** a chip in the ride bar (`#simSpeed`) cycles 1×, 5×, 10×, 25×, 50× and 100×. It turns bronze at
  25× and above, and stays in step with Settings › Test rides › Replay speed. The ride speeds up at once
  (`ReplaySource.speedup`).
- **Top card waveform (`js/wave.js`, `drawDistWave`):** the six bars became one mirrored waveform of thin
  rounded bars.
  - The colour blends from Firm through Road across the width.
  - The height follows each type's chance on a smooth envelope, scaled so the likeliest peaks, and higher
    when the app is surer.
  - A soft glow sits behind it.
  - The prediction before your reports or vibration is shown as a dashed outline, which replaces the old
    dashed "ghost" bars.
  - It glides to new values over 0.45 s, and the likeliest label lights up in its colour.
- **Trail ahead strip (`js/strip.js`):** the same waveform language.
  - Colour blends at each change (`segmentGradient`).
  - Bar height is confidence. Rough ground looks more jagged.
  - The texture is tied to distance along the ride, so it scrolls as you move.
  - Behind you and guessed paths are faded. Ice is hatched. The elevation line is now a smooth curve.
- **Fewer boxes:**
  - Hard borders between the top card, map, strip and bar were replaced by soft fades.
  - The coming-up and ice notes are left-edge accents instead of boxes.
  - Secondary buttons (ride bar, route panel header, A/B rows) are ghosts.
  - The progress bar is thinner, and the route panel, Settings and list lines are lighter.
- **Checked** at 375×812 and 1280×800 with outside requests blocked:
  - A test render with mixed terrain and ice showed blending colours, hatched ice and a peak on the likeliest
    type.
  - The speed chip cycled through every speed and changed the live ride: 5× moved 49 m in 2 s, and 50×
    moved 486 m.
  - No console errors.

## Facelift: a machined-tool look (2026-12-19, v27)

- **Why:** the owner found the app dull and clunky. They wanted it to feel like a sleek, precise CNC-machined
  tool, with colours taken from a vintage Shimano XTR rear derailleur (machined silver and dark metal) plus
  brown. They also wanted the test tools out of the way.
- **Look (`styles.css`, rewritten):**
  - Colours: gunmetal and anodized-black panels with a faint brushed texture and hairline highlights. The main
    actions are polished machined silver (Start, Ride this route, Analyze, toasts). Brown and anodized bronze
    are used for warmth: switched-on states, section labels, the "coming up" note, the ride progress bar, and
    the you-are-here dot.
  - Small engraved-style uppercase labels and tabular numbers.
  - Leaflet controls, popups, search and dialogs restyled to match.
  - The ground colours and ice stripes are unchanged, because they're data.
  - Removed some broken leftover CSS (rule bodies with no selectors).
- **Easier to use:**
  - The bottom bar has line icons over labels (GPS / Stop, Bike / Hike, Vibe, Report, Settings) instead of
    emoji. JS sets them with `setBtn`.
  - The ⚙︎ panel is now **Settings**: map, routes (load a GPX), ride without signal, conditions, reports and
    privacy. The test-ride tools (demo route, ride from a map tap, replay speed, simulated vibration) are
    tucked into a collapsed "Test rides" section.
  - Settings has a close button, and on desktop it's hidden until opened instead of always taking up the
    column.
  - The empty top card says "Start GPS or plan a route", and the empty "confidence" caption is hidden.
  - In the route panel, saving for no signal and the bike computer exports moved to a "Take it with you"
    section at the end, after the route's own details.
  - New app icon in the same colours.
- **Checked** at phone (375×812) and desktop (1280×800) sizes, with outside requests blocked: the empty
  state, Settings, a loaded route with the panel peeking and open, and no console errors.

## A→B: change the route yourself (2026-12-19, v27)

- **Why:** the owner wanted to alter small parts of a proposed route, to have the most flexibility, and to check
  the terrain around it for a better line.
- **What:**
  - **Adding a stop:** the shown route's popups have "✎ Go a different way here". You then tap the map, and the
    spot becomes a stop (via point). It goes in order by where along the current route the change is
    (`nearestOnPolyline().along`), and BRouter routes A → stops → B (`planRoute(..., vias)`;
    `alternativeidx` is ignored with stops).
  - **Editing stops:** stops are numbered, draggable markers. Tap one to remove it. Undo keeps the last 30
    sets of stops, and Reset goes back to the original. Swapping A and B reverses the stops. A new A or B from
    search or "my location" drops them.
  - **Comparing:** "✎ Your route" is always the one shown, compared and ranked against the original options.
    Those are kept from the last analysis without stops (same A, B, profile and departure), so an edit costs
    one router request. Going back to no stops reuses them too.
  - **Show terrain around the route** fits the map to the routes and colours every trail in view (the ⚙︎
    "Color all trails in view" tool).
  - GPX routes can't be edited this way (they're drawn by the rider, not routed).
- **Tested** with BRouter faked to bend through the given stops and Open-Meteo faked, all else blocked:
  - The first analysis made 3 router requests (2 routes each way, alternatives 0–2).
  - Adding a stop made 1 request (3 points), and "✎ Your route ★ best" was ranked against the 3 originals.
    The ride followed the edited route's tags.
  - Dragging the stop rerouted. Undo put it back at its old spot. Removing it returned to "★ Best route"
    with one request, and Undo brought it back. Reset worked, and the Undo and Reset buttons enabled and
    disabled correctly.
  - On screen, stop 1 showed on the edited route with the originals faded.

## A→B: three routes compared, best first (2026-12-19, v27)

- **Why:** this was #2 on the ideas list. The owner asked for the best route plus the next two, the best one
  highlighted and the others faded, and a tap on a route explaining why, with the share of risky ground (ice,
  mud) and the climbing.
- **What:**
  - **Fetching:** for A→B on a routed profile, BRouter's alternatives 1 and 2 are fetched after the first
    route, one request at a time (`planRoute(..., alt)`). A route is dropped if it's the same way round
    (over 90% of its points within 25 m of an earlier one), or if BRouter has no alternative.
  - **Analysis:** each route gets the same terrain analysis.
  - **Ranking:** at the chosen departure hour, using ice m × 4 + mud m × 2 (+1 more for sloppy) + soft m × 0.5
    + 0.4 × travel seconds. Time breaks ties, and 1 min is worth about 25 m of mud. The best route is shown and
    ridden by default.
  - **Panel:** "N routes, best first" lists each route with a reason ("least ice and mud (3% vs 20% and 41%)",
    "2 min longer", "But: 30 m less climbing"), plus distance, time, climb, ice / mud / soft / road %, and
    worst ground. Tap a row to switch.
  - **Map:** the other routes are drawn faded (a light casing with dashed condition colours). Tapping one opens
    a popup with the same reasons and a "Use this route" button. Popups on the shown route start with its own
    reason.
  - **Re-ranking:** labels update if you pick another departure hour on the heatmap. The shown route stays as
    it was until you switch.
  - GPX routes are unchanged (only one route).
- **Also fixed:** the map's size wasn't updated when the cards around it changed height, so fitting a route
  could hide its start under the "Trail ahead" strip. A ResizeObserver now keeps Leaflet's size in step.
- **Tested** with BRouter and Open-Meteo faked in the test page (rain on the faked weather, so dirt turned
  muddy) and every other outside request blocked:
  - BRouter's first choice, a dirt track, was ranked below a paved road. A duplicate alternative was dropped
    (2 routes shown).
  - With three different routes: equal ground went to the quicker route, and the muddy track was third with
    "more mud (100% vs 0%), 25 m more climbing. But: 3 min quicker."
  - Tapping the faded route showed the popup. "Use this route" switched the panel, map and ride, and the ride
    followed the new route's way tags.
  - After the size fix, A, B and all three routes fit above the strip.
  - Cleaned up with Clear saved places.

## Ride without signal: save an area or route before a ride (2026-12-19, v27)

- **Why:** this was #1 on the ideas list. Nothing could be used offline unless you'd already been there, and the
  first visit to a new area always waited on Overpass.
- **What:** ⚙︎ → "Ride without signal" saves 2, 5 or 10 km around the map's center, and the route panel's
  "⬇ Save this route for no signal" saves a corridor of about 1 km along the loaded route (`js/offline.js`).
  It saves:
  - **Trail map:** Overpass tiles, one at a time, through the normal loader (spacing, resting servers,
    OpenFreeMap fallback).
  - **Soil:** only the ~400 m cells crossed by unpaved ways, at most 300, two at a time.
  - **Canopy and elevation:** the tiles covering the area.
  - **Weather:** Open-Meteo for up to 20 grid cells in one request (`prefetchWeather`), instead of one request
    per cell.
  - It shows progress, has a Stop button, and gives a summary at the end.
- **Offline behavior:**
  - With `navigator.onLine === false`, the trail loader uses saved tiles however old. It doesn't ask the
    servers or rest them, so coming back online doesn't leave them resting for an hour. An unsaved area fails
    at once.
  - A saved forecast that still covers the next 6 hours is used for up to 60 hours when the network fails.
    Before, the limit was 24 hours.
- **Not included:** the background map pictures. OpenStreetMap's tile policy forbids bulk prefetching, and
  OpenTopoMap is a small volunteer server. Places you've viewed stay cached by the service worker. A vector
  base map from OpenFreeMap, which allows offline use, would be the way to add it later.
- **Privacy:** everything is kept on the phone only and deleted by "Clear saved places" (checked).
- **Tested** with every outside server faked in the test page, so no real requests were made (checked in the
  network log):
  - A 2 km area saved 4 trail tiles, 5 soil cells, 12 canopy cells, 12 elevation tiles, and weather for 4
    cells in one Open-Meteo request, in 3 s.
  - After a reload with the connection cut, the trail map, weather (216 hours), soil and canopy all read back
    from the saved copies with no requests.
  - An unsaved place failed in 1 ms, and no server was marked as resting.
  - The fake data was then wiped with Clear saved places.
  - Not yet tried on a real phone in airplane mode.

## Riding an A→B route: roads no longer read as open ground (2026-12-19, v26)

- **Report:** on a planned A→B commute that was all road, the route panel said "Road 100%". But once the
  route was ridden, the top card said "Tacky · Off the mapped way (open ground)", and the strip showed
  Tacky and Soft stretches.
- **Cause:** the route panel uses the router's own record of each way it took (BRouter's WayTags,
  `route.tagsAt`). Riding the route kept only its points (`RouteFollower(points)`), so the look-ahead matched
  the line against the downloaded trail map instead. Where that map was missing ways, or simplified (the
  OpenFreeMap fallback), points more than ~10 m from a mapped line were blended toward open ground.
- **Fix:** `RouteFollower` keeps the router's `tagsAt`, and `ahead()` passes it on, shifted to the stretch
  ahead. `refreshAhead` gives it to `assessPath`, and segment rides shift it by the segment start. GPX routes
  are unchanged: their tags were only ever a guess from the map, so they still use map matching.
- **Tested (all outside requests blocked):**
  - The same road line ahead read "Paved" with the router's tags, and "Trail (surface untagged)" without
    them.
  - The offset is right for a stretch starting mid-route.
  - End to end with a mocked BRouter reply: the panel said Road 100%, Ride this route gave only Paved
    chunks, and the follower carried tagsAt.

## Bike computers: ROAM testing, .tcx and .gpx courses (2026-12-12, v25)

- **Ask:** the owner has a Wahoo ELEMNT ROAM, no Garmin, and wants to test with it. Keep the Garmin
  testing knowledge.
- **Research:** Wahoo documents custom points from route files only for ACE, BOLT 3 and ROAM 3. A forum
  thread asks for it on ROAM v2, so it likely isn't there. A rider reports FIT course points showing on a
  BOLT v2, and others say TCX cues work more reliably than GPX waypoints.
- **Change:** the same course can now be saved as .tcx (CoursePoints, names cut to the 10-character limit,
  full text in Notes) and .gpx (a waypoint per cue), from links under the .fit button.
  `tools/fit-check.mjs [folder]` writes all three as test files and prints a Garmin test code.
- **Test plan:** `bike/wahoo/README.md` (ROAM at home, then on a ride) and `bike/garmin/README.md`
  (Connect IQ simulator, since there's no Garmin to hand).
- **Tested:** fit-check passes (TCX: 38 points, names ≤ 10; GPX: 38 waypoints, 787 track points; both are
  well-formed XML). In the browser with outside requests blocked, all three downloads worked.
- **Not yet done:** the ROAM test itself. Record the model, firmware, and which formats show cues here.

## Bike computers: Garmin data field and Wahoo course cues (2026-12-12, v24)

- **Ask:** a page on a Garmin or Wahoo bike computer, reached with its page button, that reads out the terrain
  ahead for a given distance and what's coming up. Changes to the web app should still reach the bike
  computer versions.
- **Research (Dec 2026):**
  - Wahoo has no SDK for third-party data fields or pages on ELEMNT. Its developer tools cover phone apps
    and the cloud API only.
  - Wahoo does show custom points from route files in the cue sheet by name (ACE, BOLT 3, ROAM 3, firmware
    301724+).
  - Garmin Connect IQ data fields can't make web requests in the foreground. Background requests are
    limited to about 8 KB and run at most every 5 minutes.
  - Settings strings entered in Garmin Connect or Express are limited to about 800 characters.
  - The terrain model (Overpass, soil, weather) could never run on the device anyway.
- **Design:** the web app stays the only place terrain is worked out, and the devices read an export:
  - **Garmin:** a Connect IQ data field (`bike/garmin/`) reads a `DT1` code pasted into its settings
    (`bike/FORMAT.md`).
    - The code is a state and a 50 m-unit length per stretch, about 200 characters for the 28 km demo route.
    - It holds no coordinates.
    - Position along the route is course length minus distanceToDestination when navigating, otherwise
      elapsedDistance.
    - It draws the ground here, the next change within the look-ahead distance (setting, default 2 km),
      and a colour strip. It supports metric and statute units and scales to the field size.
  - **Wahoo (and Garmin natively):** a FIT course (`bike/wahoo/fitcourse.js`) with a `course_point` at each
    terrain stretch of 150 m or more, named like "Muddy 400m" or "Road+ice 1.2km" (type `danger` when icy).
  - `js/bikeexport.js` builds both from the route panel's results at the chosen departure time. The route
    panel has a **Bike computer** section: "⬇ Course file (.fit)" and "Garmin code" (two fields when longer
    than 780 characters, with copy buttons).
- **Tests:**
  - `tools/fit-check.mjs`: the Garmin code round-trips (100% agreement at 50 m steps, 202 characters).
  - The FIT file decodes with an independent reader: header and file CRCs, data size, 787 records,
    38 cues with names of 15 bytes or less, distance and time increasing.
  - In the browser, with every outside request blocked, the demo GPX analyzed. Both buttons worked:
    a `.fit` file with ".FIT" magic, and a code that decodes to the route length.
- **Not yet done:**
  - The Connect IQ project has not been compiled: there's no SDK or Java on this machine, and the SDK needs
    a Garmin developer account.
  - Neither export has been tried on a real Edge or ELEMNT.
- **Repo notes:** a `CLAUDE.md` now holds the working rules, so a new session can pick this up. Connect IQ build
  output and keys are git-ignored.

## Route panel: bigger arrow, swipe to hide and show; overpass-api.de dropped (2026-12-12, v23)

- **Arrow:** the tiny ▾ after the title is now a 44×40 button with a centred chevron. It points down to hide the details and up to show them.
- **Swipe (phones):** the route panel works like a bottom sheet, with a grab handle on top.
  - Swipe down on the handle or header to hide the details. Swiping down inside the details also hides them, but only once they're scrolled to the top; otherwise it scrolls as before.
  - Swipe up on the collapsed panel to show the details.
  - The panel follows your finger while dragging. A quick flick counts even if it's short.
  - A swipe isn't also counted as a tap on the title.
  - Input fields and graphs keep their own touch behaviour.
- **overpass-api.de removed** from the trail-map servers, at the user's request: don't contact services that have warned or blocked us unless we have to. The servers are now private.coffee and kumi.systems, then OpenFreeMap.
- **Test:** browser at 375×812 with every outside request blocked, so no data servers were contacted.
  - Tap: the panel collapsed to 92 px.
  - Swipe up: expanded. Swipe down on the header: collapsed.
  - Swipe down from the top of the details: collapsed.

## Trail map: one server at a time, resting failures, OpenFreeMap fallback (2026-12-09, v22)

- **Why:** during development, overpass-api.de began answering this network with "permanently banned". The old loader made the most of whichever mirror was fastest, which is rude to shared servers:
  - After 4 s it sent the same query to a second mirror.
  - It retried each area 3 times.
  - When an area failed it was dropped at once, so live GPS (one fix a second) and test rides asked for it again on the next fix.
  - Aborting a slow request in the browser doesn't stop the query on the server.
  - The privacy button, used after every test, wiped the 14-day tile cache, so each test refetched everything.
- **Servers surveyed (2026-12-09):**

  | Server | Status |
  |---|---|
  | overpass.private.coffee | Works, CORS, data from 2026-07-24; intermittent 500s and HTML errors |
  | overpass-api.de (incl. z. and lz4.) | Bans this network; fine for everyone else |
  | overpass.kumi.systems | Database missing, HTTP 504 |
  | overpass.openstreetmap.fr, overpass.osm.ch, overpass.nchc.org.tw | Whitelisted users only (and .ch is Switzerland-only data) |
  | overpass.osm.jp | Gone (DNS) |
  | ohsome API (HeiGIT) | v1 shut down 30 Nov 2026; v2 needs an API key, which a public app can't carry |
  | mail.ru, openstreetmap.ru | Left out (removed earlier at the user's request) |
  | OpenFreeMap vector tiles | Free, no key, CDN, CORS, weekly builds (current: 2026-11-22). Zoom-14 "transportation" layer has class, subclass, paved/unpaved, bridge/tunnel, access, bicycle, foot, mtb_scale; no names, no OSM ids |

- **New loader (`js/osm.js`):**
  - Servers in order: private.coffee, overpass-api.de, kumi.systems.
  - **Sticky:** keep the current server until it fails; never switch for speed or switch back on its own.
  - **Rests:**
    - 429: Retry-After, or 1 min doubling (up to 30 min).
    - 403 or "banned": 24 h.
    - 5xx, HTML, no answer in 35 s, or network error: 2 min doubling (up to 1 h).
    - A query that timed out: 1 min.
  - Rests are kept in localStorage (`dirttype:overpass`). It holds no places, so "Clear saved places" keeps it.
  - At most 2 requests at once, at least 1 s between starts, and no hedging.
  - A failed area isn't retried for 60 s.
  - When every server is resting, it uses, in order: an expired cached copy, the old osm2 copy, a saved simplified copy (≤ 3 days), or OpenFreeMap.
  - The simplified copy is kept only 3 days, so the full data is fetched once a server is healthy again.
- **OpenFreeMap fallback (`js/vectortiles.js`):**
  - A small protobuf/MVT reader for the transportation layer.
  - Lines are clipped to their own tile, so the overlap buffers don't double up.
  - Junctions are rebuilt from coordinates rounded to ~1 m. Ways get stable negative ids.
  - Classes map to OSM highway values, with the same exclusions as the Overpass query (steps, platforms, corridors, motorways, access=no).
  - Ways carry `_via: 'OpenFreeMap'` for popups.
- **Settings** shows "Trail map from …" and any resting servers, with when their rest ends.
- **Test:**
  - Real servers from this network: all three failed (HTML, 502, 504). It fell back to OpenFreeMap with 4,052 ways in 34 s, most of it waiting on the failures.
  - With all resting, a new area made no Overpass requests: 3,440 ways in 3 s, and asking again was instant.
  - On simplified data, unpaved paths read as "Unpaved", and the likely path traced 1.1 km across 3 joined ways.
  - **Simulated replies:**
    - private.coffee 429 with Retry-After 120: it rested 120 s, the app switched to overpass-api.de and stayed there for the next two areas.
    - A "banned" reply: a 24 h rest, then on to kumi.systems.

## Tree canopy, slope direction, road sensors and a "Later" outlook (2026-12-09, v21)

- **Tree canopy (NLCD 2021, 30 m):**
  - Read from MRLC's map server as plain-text grids, in 0.02° (~2 km) cells. It's free, needs no key, allows browser requests, and takes about 0.4 s and 20–30 KB per cell.
  - At most 4 downloads run at once. Cells are saved in IndexedDB, which "Clear saved places" deletes. Areas with no data are remembered as 'none'.
  - Each spot averages 3×3 pixels (~70 m), so a trail's own gap in the trees still reads as woods.
  - Outside the lower 48 the value is 255 (no data), so canopy is null and the model ignores it.
  - Test values: Fells woods 93%, an open field 12%, Montreal unknown.
- **Dirt:**
  - Leaves catch up to ~0.5 mm/h of rain, times the canopy fraction.
  - Drying (ET) is cut by a combined "sun block" from north-facing shade and canopy.
  - New Why lines: "Under trees (93% canopy), so it dries slowly", "Open sky, so it dries faster", "North-facing slope, so it stays wet longer".
- **Slope direction for single spots:** a tapped spot, the live "here" spot and painted trails now get north-facing shade from two extra elevation samples 60 m north and south. Routes already had it.
- **Road ice:**
  - Sun gain is cut by the sun block.
  - Night cooling is cut by up to 60% under canopy (trees block the cold sky).
  - Why line: "Under trees (…): less frost" at night, or "little sun to melt it" by day.
- **Checked against real pavement sensors** (`tools/rwis-check.mjs`, Iowa DOT RWIS via the Iowa Environmental Mesonet, hourly median of tfs0, with weather from the Open-Meteo archive):
  - **Before:** too cold on clear, calm nights (bias −2.4 to −3.3 °C) and too cool in strong sun.
  - **Fit on 5 Jan – 15 Feb 2026** (12 stations, 8,016 hours), pavement only:
    - Night cooling 1.5·clear·calm + 0.4 (was 3).
    - Day gain 14 (was 10).
    - Pull 20% toward the last 24 h mean air temperature (heat stored in the pavement).
  - **Checked on held-out winters:**

    | Period | MAE (°C) | Near 0 °C MAE (°C) | Freezing caught |
    |---|---|---|---|
    | Dec 2024 – Feb 2025 (13,999 h) | 2.39 → 2.13 | 1.77 → 1.55 | 97% → 95% |
    | 15 Nov 2025 – 4 Jan 2026 (8,246 h) | 1.72 → 1.50 | 1.48 → 1.23 | 94% → 95% |

  - Plain air temperature as a baseline: MAE 2.87 and 1.99 °C.
  - Dirt surfaces keep the old coefficients, because there's no sensor data to fit them.
  - Limits: these are highway sensors (treated, traffic-warmed) in one state. Freezing rain and snow cover aren't tested, only temperature.
- **"Later" line on the top card:**
  - Runs the same model hour by hour for the next 17 hours at your spot.
  - Ice: "Icy until 10 am", "Frost tomorrow 7–8 am", "Black ice likely after 9 pm", or "Frozen ground from 7 pm until tomorrow 9 am".
  - Ground: the first change lasting at least 2 h, on dirt only. For example "Turns Muddy from 3 pm", "Dries to Tacky by 2 pm", or "Freezes Firm by 7 pm".
  - Recomputed only when the spot, the hour or the headline changes. Hidden when nothing changes.
- **Test (desktop browser):**
  - Demo ride, A→B pieces and painted trails all run with canopy: 40/40 route stretches and 107 painted ways.
  - With "as of" set to 2 Dec 2026 at 4 pm, an open road showed "Frost tomorrow 7–8 am", and the same road under 93% canopy showed nothing.
  - An open dirt track showed "Frozen ground from 7 pm until tomorrow 9 am · Freezes Firm by 7 pm".
  - The full demo-route analysis couldn't finish, because Overpass was failing: overpass-api.de returns "permanently banned" for this network, and private.coffee returned 500s.
  - The "as of" setting only reaches about 3 months back; the Open-Meteo forecast API returns 400 for older dates. That limit was already there.

## Clear and new routes start fresh (2026-12-09, v20)

- **Before:** Clear removed only the route line. The test rider, its colored trail, the Trail ahead graph and the top card stayed where the route had been.
- **Clear** (in the route panel, Settings → Clear route, or ✕ on a map-tap ride) now works like clearing directions in a map app:
  - The route, the rider, its trail and the look-ahead go, and the top card goes back to "Start GPS or a test ride".
  - **Where the map goes:**
    - With live GPS on, it centers on you, and the trip keeps recording.
    - Otherwise, if the phone already lets the app see your location, it goes there (one quick reading, with no new permission prompt).
    - Otherwise it returns to the view the app opened with.
- **A new route** (GPX, demo, or a new A→B result) first removes the old route, its rider and trail, and the panel's old result, then shows the new route.
- **Test (desktop browser):**
  - Clearing the demo left nothing on the map and returned to the opening view.
  - Loading a 28 km route and then an 11.6 km one left only the second on the map, with the same line extent as loading it alone.
  - Clear with live GPS on kept the rider centered and the trip still recording.

## README for everyone (2026-12-09)

- The README no longer assumes a Mac and an iPhone. It covers installing on iPhone and Android, and using any computer for planning.
- Local development lists what Windows, macOS and Linux need (Node 18+, plus openssl for phone testing). It also explains the certificate warning on both phone types and how to publish a fork with GitHub Pages.
- The dev server's printed hints are worded the same way.

## Likely path ahead on live GPS, and trip recording (2026-12-09, v19)

- **Why:** v11 removed the guessed path because it felt like the app was telling the rider which way to go. It is useful when walking, so it's back in a softer form, and only during live GPS.
- **Likely path:** with live GPS on and no route loaded, the app follows the way you're on for 1 km (it was 2 km before) and predicts the terrain along it. It is drawn as a light dotted line, the strip is titled "Likely path ahead · a guess", and the note starts with "If you keep going this way:".
- **When it guesses:** only when it's fairly sure which way you're heading and that you're on the way.
  - Direction comes from the GPS heading, or from where you were about 15 m ago, because walking pace often gives no heading.
  - You must be within 30 m of the way, and the on-way estimate must be at least 50%.
  - Turning onto another way, or turning around, redraws it at once.
  - A loaded route still takes priority, and test rides never guess.
- **Recording:** ▶ GPS starts recording the journey and the terrain under each step. ■ GPS stops it and opens "Your trip": distance, time, average speed, a bar of terrain by distance, distance per type, and ice flagged.
  - **Save GPX** downloads the track, with each point's terrain in `<desc>`.
  - GPS jumps over 300 m don't count as distance.
- **Privacy:** the trip is kept only in memory. Nothing is stored unless you tap Save GPX, and starting GPS again starts a new trip.
- **Test:** a simulated walk on the demo route's first 1.5 km in a desktop browser, with no GPS heading.
  - Once the trail map loaded, the likely path showed 965–993 m ahead.
  - Stopping cleared it and showed the trip (Tacky 55%, Road 45%).
  - The GPX export had 232 points.
  - Not yet tried on the phone.

## One Start/Stop button for route rides; uploaded routes can be scrolled right away (2026-12-09)

- **User asked for:** having both "Stop" and "Replay route" (which only jumped back to the start) was confusing. They wanted a single Start/Stop that resumes from wherever you are, including after scrolling. Uploaded GPX routes should be scrollable just like the demo.
- **Now:**
  - Loading any route (GPX, A→B or the demo) sets up a paused ride at its start (`rideRoute({autoplay:false})`) without moving the map. The ride bar is there right away, and the graph can be dragged before starting.
  - The ride bar's button reads **▶ Start** (ride from here) / **■ Stop** (pause here) / **↺ Start again** (at the end). The demo autoplays.
  - ✕ shows only for segment and map-tap rides. With a route loaded it goes back to the whole route, paused at its start.
  - "Replay route" and the separate "Stop" in Test tools are gone. Live GPS's button is now **▶ GPS / ■ GPS**, so it isn't confused with the ride's Start. Stopping GPS with a route loaded gets the ride ready again.
- **Tested:**
  - Upload → ▶ Start, paused at 0 m, ✕ hidden. Start → ■ Stop, moving. Stop → holds at 74 m.
  - Drag to 984 m → Start rides on from there. At the end → ↺ Start again. Demo → ■ Stop, moving.
  - Right after an upload, dragging 60% of the strip moved to 1.4 km (5.0%) and the ride stayed paused.

## Scroll the ride by dragging the Trail ahead graph; slider bar removed (2026-12-09)

- **Decision (user):** dragging the terrain graph is more intuitive than a separate slider, and the slider bar didn't always show where it should.
- **Now:**
  - During a test ride, a horizontal drag on `#strip` moves the rider like scrolling (drag left = forward), at the graph's own scale: about 2.3 km per strip width (300 m behind + 2 km ahead). The ride pauses on touch.
  - A flick glides on, decaying by 0.992 per ms, with speed capped at 20 m/ms (about 2.5 km of glide at most).
  - Seeks are throttled to 70 ms while dragging.
  - Above the graph: ⏸/▶, a progress bar, the percent complete ("30.8% · 8.6 km of 28 km", plus "% of route" for a segment) and ✕. The header reads "Trail ahead · drag to move".
  - The `#simBar` slider, its CSS and its touch code are gone. Toasts now sit above the graph on phones.
- **Tested at phone size (synthetic touch):** dragging 80% of the width → +1.84 km; dragging back 40% → −0.92 km; a flick of 150 px glides to about 3.6 km; the ride pauses while dragging.

## Mail.ru Overpass mirror removed (2026-12-09)

- **Decision (user):** for privacy, coordinates go only to overpass.private.coffee and overpass-api.de. When both are busy, trail data may load a little slower. A saved preference for the old third mirror falls back to the first one.

## Whole route visible on phones; sturdier GPX reading; clear saved places (2026-12-09)

- **User report:** other GPX files didn't seem to load in full and the whole route couldn't be seen. **Main cause:** on a phone the route panel (64% of the screen) covered most of the map, and the route was fitted to the whole map, much of it hidden. **Fix:**
  - After analysis on a phone, the panel collapses to its title plus a one-line summary (e.g. "28 km · Road 61% · Tacky 24% · Soft 9%"). Tap the title (▴/▾) to expand or collapse.
  - The route, or the picked segment, is fitted to the part of the map the panel doesn't cover, measured after the panel's 0.25 s animation.
- **GPX parser hardened:**
  - Tags are matched by local name, so prefixed `gpx:trkpt` and other namespaces work.
  - All tracks and segments are read in order.
  - Repeated points are dropped, and invalid coordinates skipped.
  - Elevation is used only if every point has it.
  - The name comes from the track or route first, then the metadata.
  - Tested with synthetic variants built from the public sample (prefixed tags, two tracks or three segments, every point tripled): all give 787 points with the right end.
- **Privacy:**
  - Loaded GPX files were never stored (memory only); this was confirmed by an audit of every storage write.
  - New **Settings → Privacy → Clear saved places from this phone** deletes the IndexedDB cache, the map and terrain tile caches, soil, the last map view and older-version leftovers. It keeps reports, travel mode, profile and map layer. The README lists which services receive coordinates.
  - Tests only used the public sample route. The test browser's saved data was cleared afterwards.

## Ride only the segment (2026-12-09)

- **Bug (user, phone):** "Ride segment" started at the segment but carried on along the rest of the route.
- **Now:**
  - A segment ride replays only the segment's points. The ride's own path (`state.simRoute`) takes precedence over the loaded route for matching and look-ahead, so the "ahead" view ends at the segment end too.
  - The slider spans the segment 0–100%. The label adds the position in the whole route (`state.ridePart`), e.g. "51.2% · 1.0 km (40% of route)". At the end: "End of the segment".
  - The Ride button now sits under the summary, so A→B results can be ridden as well.
- **Tested:** segment 10–12 km → slider length 2.0 km, label 36% → 43% of the route, ride ends at 100%. Whole route still rides all 28 km.

## Route terrain: reopen anytime, ride the uploaded route (2026-12-09)

- **User asked for:** the terrain view could only be closed after an upload, with no way back; and a way to ride an uploaded route like the demo.
- **Now:**
  - While a GPX is loaded, the map's **A→B** button reads **Route** and toggles the route's terrain view. Clear in the panel removes the route and the button goes back to A→B.
  - **▶ Ride this route** in the panel closes it and starts a test ride, the same replay as the demo, with the slider. With a segment picked, it reads "▶ Ride from 10.0 km" and starts there.
- **Tested:** button A→B → Route after upload; close and reopen keep the results; ride from a 10 km segment start → test ride running at 10.07 km; the panel reopens mid-ride.

## GPX: whole route without A/B, then optional segment (2026-12-09)

- **Bug (phone):** uploading a GPX demanded A and B. With GPS on, opening the panel filled A with "My location", and setting a point cancelled the GPX route.
- **Now (user's design):**
  - A GPX shows right away as the whole route with predicted terrain. The A/B fields and the Analyze button are hidden (`#routePanel.gpx`), and the panel title is the route name.
  - **Pick a segment:** tap two points on the route, in either order. Taps snap to the nearest spot within 150 m. You get the same analysis for that part: summary, breakdown, ice, strip, 24 h heatmap and stretches.
  - Pins drag along the route. While dragging, the search stays within ±2 km of the previous spot, so a loop or out-and-back doesn't jump to the other pass. **Whole route** goes back.
  - The segment is cut from the full analysis (`segmentResult`), so there's no new network work. Times are measured from the segment start, leaving at the chosen time. Ascent comes from the GPX's own elevations.
  - Changing Travel or Leave re-analyzes and keeps the segment.
- **Tested at phone size with a GPS fix present:** no A/B prompt; segment 5–9 km → 4.0 km, ↑ 55 m, Road 74%; Whole route restores 28 km.

## Look ahead only along a loaded route; whole-route view for GPX (2026-12-09)

- **Decision (user):** no guessed route. Without a route the app used to trace ahead 2 km along whatever street was straightest at each junction, drawn as a dotted line. On city streets it was mostly wrong and made "Same conditions for the next 2.0 km" meaningless. The user wants just two things: terrain ahead along the route they're actually on, and terrain along the whole of an uploaded route.
- **Now:**
  - **No route:** only the ground where you are (the way you're matched to, with the off-the-mapped-way check). The strip says "load a route (GPX or A→B) to see what's ahead".
  - **Load GPX route** opens the route panel as **Route terrain** and analyzes the whole GPX start to finish: breakdown, every stretch, ice card and 24 h heatmap. It's timed at the chosen travel speed (`gpxRoute` in `route.js`), with ascent from the GPX elevations. The trail map loads along the route first, about every 2.5 km.
  - The GPX, or any analyzed A→B route, becomes the route live GPS looks ahead along (`onRoute`). Clear in the panel removes it.
  - "Ride from a map tap" test rides still build a path with `traceAhead`. That path is the ride's own route (`state.simRoute`), not a guess.
- **Tested:** calmer-than uploaded → full analysis (28 km, ↑ 260 m, Road 61%, Tacky 24%, Soft 9%, Firm 6%, 38 stretches). Live fixes along a street with no route → one "here" estimate, no line ahead, no ahead note. Demo replay still shows 2 km ahead.

## Off the mapped way: open ground instead of the nearest road (2026-12-09)

- **First real-world test (walk, live GPS, vibration off):** in an unmapped dirt lot ~10–30 m from a residential street, the app still said **Road**, dropping only from 97% to ~80%. **Cause:** without a planned route, the position snapped to the nearest mapped way within 45 m and took that way's surface, whatever the distance. Nothing asked "am I actually on it?". Note: the test location is deliberately not recorded here (this log is public).
- **Fix:**
  - **`onWayProb(dist, tags, accuracy)`** in `osm.js`: 1 inside the way's half-width (residential 4.5 m, service 3, primary 7, tertiary 5.5, track 2.5, paths 1.5, …). Beyond the edge it falls off as a Gaussian with σ = 0.7 × GPS accuracy, clamped to 4–25 m.
  - **`onAnyWay(p, accuracy)`** in `lookahead.js`: the best of that over **all** nearby ways. A sidewalk, a crossing street or a corner-cutting route still counts as on the map; only ground away from every mapped way reads as open ground. Measuring only against the chosen way misfired at junctions and corners (at a junction on the demo route).
  - **`blendOffWay(surface, p, dist, nearTags)`**: Road probability × p, and susceptibility and roughness blended toward open ground (0.7 / 0.65). Below 50% the label becomes "Off the mapped way (open ground)", with a reason like "You're ~15 m from <street>, so probably not on it (13% chance)".
  - **Live:** done in `updateHere` on every fix, smoothed (0.6 old / 0.4 new), and re-evaluated with `evaluate()` (no network). Vibration now also counts there, since it was only off for paved surfaces.
  - **Drawn routes (GPX, straight lines):** done in `assessPath`'s fallback with 10 m of slack, because GPX points are ~30 m apart and cut corners.
- **Headline rule changed:** Road wins only with ≥ 50%. Before, 30% road beat five dirt levels of ~14% each, even though it was 70% likely *not* road.
- **Tests:** simulated walk away from a residential road at ±6 m accuracy: 0 m → Road 97%, 8 m → Road 77%, 15 m → off-way, road 13%, 25 m → road 1%, back on the road → Road 93%. calmer-than route: Road 16.9 km; only 4 stretches flagged, none of them a real road. The strongest (14.2–14.3 km, onWay 0.00–0.01) are where the route leaves the mapped Fells paths.
- **Limits:** a phone reporting ±15 m or worse makes it more cautious. Areas mapped in OSM as polygons (e.g. `amenity=parking` + `surface=unpaved`) aren't read yet; only lines are.

## Slider fix for touch (2026-12-09)

- **Bug (reported on the phone):** the slider didn't move the rider in either direction, and the label didn't seem to work. On desktop with a mouse it worked, including on the hosted site. Cause: **iPhone Safari ignores taps and drags on a styled `<input type=range>` track** and moves it only if you grab the small thumb exactly. The label also rounded to whole percent, so on a 28 km route it sat at "0%" for the first 280 m.
- **Fix:** the whole `.seek` box (track and labels, `touch-action: none`) handles pointer events itself. On pointerdown it captures the pointer, pauses, and puts the thumb under the finger; pointermove follows; pointerup or pointercancel ends the scrub. The position is `(x − left − 11) / (width − 22)`, so the 22 px thumb's center lands under the finger. The native input has `pointer-events: none`, but arrow keys still work when it's focused. The label now has one decimal ("0.4% · 120 m").
- **Version tag** at the bottom of the tools panel ("dirtType v9 · 2026-12-09"), so you can check which version the phone is running. Bump `APP_VERSION` in `js/app.js` together with `VERSION` in `sw.js`.
- **Tested** at phone size with synthetic touch events (tap the track at 30% → paused at 8.3 km; slide to 70% → 19 km; slide back to 10% → 2.8 km, history trimmed). A real drag starting on the track went to 91.5% / 25 km, the map followed, and the card updated to the new spot in ~4 s. Not yet tried on a physical iPhone.

## Fewer Open-Meteo calls: terrain tiles and saved weather (2026-12-09)

- **Why:** Open-Meteo's free limits (about 10k calls/day, 5k/hour and 600/min per device) were hit from this Mac by a day of cache-cleared testing. Elevation and weather were the same quota. Elevation was the big spender: every look-ahead refresh (each 25 m or 15 s) asked for new points, including ~60 north/south shade samples whose positions shift as you move. Neither elevation nor weather survived a reload.
- **Elevation → terrain tiles** (`js/elevation.js`). Points are grouped by tile, decoded once with a canvas (`createImageBitmap` + `getImageData`) and interpolated bilinearly. Up to 48 decoded tiles are kept in memory. The zoom is 14 for spans under 25 km, 13 under 80 km, and 12 otherwise. The SW keeps the PNGs cache-first in `dirttype-elev` (max 400, ~38 MB), so it works offline where you've been. The Open-Meteo API is used only for points whose tile failed.
  - **Check against the calmer-than GPX's own elevations:** 99 points from 8 tiles in 0.35 s. Mean −0.9 m, mean absolute deviation 0.8 m, worst 6.7 m. A second lookup nearby took 0 ms. Open-Meteo elevation calls: 0.
- **Weather saved on the device** (`js/weather.js`, IndexedDB `wx:<cell>:<day>`). Live data is reused for 1 h, in memory and across reloads. Past "as of" days older than 5 days are kept for good. If Open-Meteo refuses, saved data up to 24 h old is used, with another try in 5 min. Tested with a stubbed response: first load 1 call, reload 0 calls, and a 2 h old copy was used when the network said 503.
- **Fail fast on 429.** One retry after 2 s; if still refused, no weather calls for 60 s. Before, each check could wait ~30 s in back-off, which left the card empty after a scrub. Now the card shows in ~2.6 s with "No weather data, so wetness is a guess" and a wider spread.
- A demo ride now makes only weather calls: about one per 5 km cell per hour. SW cache is now v8.

## Route slider replaces dragging the rider (2026-12-09)

- Dragging the rider marker on the map wasn't clear: it was hard to grab, and it wasn't obvious it could be dragged. It is replaced by a **horizontal 0–100% slider** in the test-ride bar (`#simSeek`, 0–1000, so 0.1% steps). Touching it **pauses the ride** (it does not auto-resume) and seeks, at most every 120 ms while sliding, landing on the final spot. The map follows the rider while you slide. The label shows "NN% · distance"; the ends show 0% and 100% · route length. The 0% end label hides under 380 px.
- Tested at phone width: sliding mid-ride paused at 78% (22 km), and ▶ carried on riding from there. Toasts are now placed just above the slider bar (measured from its position), because the welcome toast was covering it.
- Testing note: after many cache-cleared loads in one day, Open-Meteo returned **429** for weather and elevation from this Mac, so the card stayed empty during the slider test. That was a testing artifact; normal use makes ~1 weather call per 5 km cell.

## Faster first load (2026-12-09)

**Measured cold, at Blue Hills MA, nothing cached:** weather 0.04 s, elevation 0.08 s, soil 0.3 s (6 more cells 0.4 s), **one trail-map tile ~10 s, the 2.5 km area around you ~70 s.** Overpass is the whole problem. Only maps.mail.ru was answering properly that day, at ~12 s per request whatever the size: 1 km, 2 km and 4 km boxes all took the same. overpass-api.de gave 502s or 30 s timeouts. private.coffee answered 200 with an HTML "runtime error" page, which the JSON check rejects. So the fix is about **request count and order**, not tile size.

- **Tiles in parallel, nearest first.** A priority scheduler runs up to **2** requests at once, ordered by distance from you. A tile asked for again from closer moves up. Route preloads are `background`, so they wait behind anything near you. Why 2: with 3, mail.ru answered instant 504s.
- **Retries.** If every mirror fails for a tile, it retries after 2, 6 and 15 s, waiting outside the queue. Before, one failure left that tile missing until the next `ensureArea` call. A JSON reply with no elements and an error `remark` is rejected instead of being cached for 14 days as an empty tile.
- **Refresh when data lands.** `onGraphChange` (new tiles) and `onSoilArrived` (new soil) trigger a refresh, debounced 400 ms. Before, the estimate waited for 25 m of movement or 15 s.
- **Honest placeholder.** Until the tile under you arrives, the card says "Trail map loading… general ground for now" (`mapLoadingAt`), not "Trail (surface untagged)", which looked like a real answer.
- **Soil never blocks for more than 1.5 s** (`soilWait`). Without it the estimate still works with a wider spread, and it refreshes when soil arrives. The A→B route analysis still waits for soil (`soilWait: Infinity`) because it's a one-off report.
- **Result, cold demo route, one run each:** old version: placeholder-looking "Trail (surface untagged)" at 0.7 s, real answer at 19–21 s. New version: honest "loading" card at 0.7 s, real answer (Road · Lawrence Road) at **9.9 s**. The rest is Overpass latency; after the first visit, tiles come from IndexedDB instantly.

## Test results (2026-12-07, desktop browser, Duthie Hill demo)

- Without vibration: prior only. The "why" list showed surface, soil (Alderwood gravelly sandy loam), rain and soil moisture.
- Vibration agreeing with the map raised certainty from about 71% to 82% (Tacky).
- Ground 2 levels wetter than predicted (simulated): the estimate switched to Soft within ~2 s, then went back once conditions matched again.
- A "Muddy" report where you stand moved Tacky 43% to Muddy 57%.
- On the 375 px phone layout, the controls bar was cut off. Fixed with a grid and shorter labels.

## Test results v2 (2026-12-07)

- Search "Boulder, Colorado" listed the city, then CU Boulder. Enter picks the first result. Duplicates are now removed.
- Boulder → Nederland, CO by road bike: 27 km, climb about 909 m, about 3 h. The lower 11 km came out Firm. Above 11 km (higher, with 8 cm of snow beside the road): black ice from snowmelt refreezing 9 pm–6 am, and again from 6 pm, clear through the day.
  - The heatmap showed the ice band starting at 11 km and the highest section staying frozen about an hour longer.
  - Tapping the 10 am row → "you'd miss the icy hours" and 100% Firm.
- A Duthie Hill mountain-bike route (5.7 km) and a straight line (2.4 km) both worked. The straight line correctly crossed open ground, two named roads and the Braveheart trail.
- The Nederland "Check ground" popup showed Frozen/Icy 70%, with soil about −1.6 °C, 7 cm of snow, surface about −7 °C, and the 24-hour bar.
- On the phone layout, the A→B sheet and search bar fit, with no console errors. The live demo ride still works.

## Test results v3 (2026-12-07)

- Model checks:
  - Dry asphalt → Road 97%. An untagged road → Road 80%.
  - A wet clear night at 1 °C → Road 97% + ❄ black ice 85%.
  - Frozen dirt → Firm 72% + ❄ frozen ground 90%.
  - Wet dirt → Soft.
  - An "Icy" report on mild dirt → Tacky + ❄ reported 85%.
  - A "Road" report on a path → Road 90%.
- Boulder → Nederland: 100% Road, with "❄ icy" on 15 km of the trip (11–27 km). The heatmap shows stripes over gray overnight and clear by day. Summary: "worst: Road ❄ + ice".
- Live demo near Nederland: Peak-to-Peak Highway → **Road 97%** with a ❄ "Black ice" pill (snowmelt refreezing). FS 355D dirt track → **Firm 73%** with ❄ "Frozen ground 90%" (soil −2.3 °C).
- On the phone layout there's no horizontal overflow, the report sheet shows the 6 types plus Icy/frozen, and there are no console errors.

## Test results v4 (2026-12-07, chill-as route, 100 m stretches, bike)

- Before: Road 15.4 km, Soft 7.8, Tacky 2.9, Firm 0.2. Streets such as several main streets were matched to sidewalks next to them.
- After: Road 15.5, Soft 7.5, Tacky 3.0, Firm 0.2. Main streets now match the street itself and read **Road**. Every non-Road stretch now sits on a mapped dirt or gravel way. The totals barely moved because the old matches mostly landed on sidewalks that also read dirt, while the new matching catches the streets themselves.
- Scrubbing: dragging the rider back from 788 m to 652 m trimmed history to 652 m. Jumping to 9.4 km re-planned the look-ahead there. At 12 km the card read **Soft · Brooks Road · Dirt fire road**, and the popup showed `OSM: highway=path · surface=dirt`. No console errors.

## Ideas / next

- Test on a real iPhone ride: tune vibration for a handlebar mount versus a pocket.
- Done in v27: offline pre-download of an area or route. Done in v30: an offline vector background map (OpenFreeMap). Next for it: road and trail names.
- Done in v35: per-trail corrections from reports. Next: tune the guesses with real rides, maybe scale by wetness.
- Native iOS wrapper if screen-off tracking is needed.
- Validate the dirt/frost side of the surface model too (soil temperature networks such as SCAN/USCRN), not just pavement.
- Done in v27: compare BRouter alternatives and show 3 routes, best first.

## Progress

- 2026-12-07: Project started. APIs verified.
- 2026-12-07: v1 built and tested in a desktop browser, covering the map, live GPS, model, look-ahead strip, vibration (real and simulated), reports, GPX replay, as-of date, trail painting, PWA shell and HTTPS dev server. Not yet tried on a physical iPhone.
- 2026-12-07: v2 added address and city search, the A→B terrain analysis (BRouter or straight line, with condition breakdown, stretches, a strip, and a 24 h time × distance heatmap where you tap an hour to leave), the hourly road-ice model with elevation, shade and bridge effects, and 24 h hour bars in popups. Tested in the browser at desktop and phone sizes.
- 2026-12-07: v3 makes Road its own ground type and turns Frozen/Icy into a hazard flag (stripes) that can sit on any type, with Road and Icy reports, report migration, and a fix for the phone layout overflowing.
- 2026-12-07: v4 adds direction- and class-aware way matching plus paved odds, so streets no longer read as Soft because of nearby sidewalks. It also adds OSM tags in popups, a draggable rider for scrubbing test rides (pause, resume, end bar), and makes chill-as the main test route. SW cache is now v4.
