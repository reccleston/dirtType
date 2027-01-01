# dirtType

See the ground you're biking or hiking on right now, and what's coming up on the trail ahead. Dirt runs firm → tacky → soft → muddy → sloppy, and pavement is its own type, **Road**. Ice is a separate **❄ flag** (blue stripes) that can sit on top of any of them: black ice on a road, or frozen ground on a trail.

It combines OpenStreetMap trail surfaces, USDA soil texture, Open-Meteo rain and soil moisture, slope and which way the ground faces from AWS Terrain Tiles (USGS elevation), and tree cover from the NLCD Tree Canopy layer (lower 48 US states). When you turn it on, your phone's vibration sharpens the estimate. Your own reports also correct it. Every prediction lists why.

## Use it

Open **https://reccleston.github.io/dirtType/** in your phone's browser. There's nothing to install and no account.

- **iPhone (Safari):** tap Share → *Add to Home Screen*.
- **Android (Chrome):** tap ⋮ → *Add to Home screen* (or *Install app*).
- **Sideways:** on a phone (any size, Pro Max included) the map fills the left and the readouts move to a column
  on the right. On an iPad or a computer the map sits beside the readouts and Settings.
- **Any computer:** it runs in any modern browser, which is handy for planning a route. Live GPS and vibration need a phone.

It works anywhere you have signal. The app and the map tiles you've already seen also work offline, and so does
everything in an area or route you've saved (see "Riding without signal").

**Privacy:** there's no account, no ads, no tracking and no server of ours. Rides, saved routes, reports and GPX files stay on the phone. To draw the map and work out the ground, the app asks free public services about an area; [privacy.html](privacy.html) lists each one and what it's sent. **Settings → Privacy** has two buttons: **Clear saved places** deletes cached maps and weather, saved routes and rides (your reports and settings stay), and **Delete everything** deletes those too. [terms.html](terms.html) has the terms, safety notes and credits. Both open inside the app from Settings.

**No bills:** the app has no API keys and no paid services, so extra users can't run up a charge. The free services do have limits and conditions: Open-Meteo's free tier is for non-commercial use only (no ads or subscriptions), and komoot's Photon, Overpass and BRouter are shared servers meant for light use. Read their terms again before charging money, showing ads, or if the app gets busy.

Personal GPX routes go in `routes/`, which is git-ignored, so they never leave your computer. The only published route is the demo, `samples/calmer-than.gpx`, a copy with the author and Strava metadata removed.

## Run it locally (development)

It's plain HTML and JavaScript with no build step. You need [Node.js](https://nodejs.org) 18 or newer on Windows, macOS or Linux. For testing on a phone you also need `openssl`, which comes with macOS and most Linux systems, and with Git for Windows.

```bash
node serve.mjs
```

- **On your computer:** open http://localhost:5173
- **On a phone on the same Wi-Fi:** open the `https://<your-computer's-ip>:5174` address the server prints. Phones only allow GPS and motion sensors over HTTPS, so the server makes its own certificate. The browser warns about it the first time; choose to continue to the site (*Show Details* → *visit this website* on iPhone, *Advanced* → *Proceed* on Android). If your computer's firewall asks whether `node` may accept incoming connections, allow it, or the phone can't connect.

To publish your own copy, fork the repo and turn on GitHub Pages for the `main` branch. Each push rebuilds the site in about a minute, and phones pick up the change on their next load or two.

## Using it on a ride

1. Mount the phone and tap **▶ GPS**. Allow Location. The screen stays on the whole time dirtType is open, and turns off only when you lock the phone or switch apps (Settings › Screen turns this off to save battery). While GPS tracks it always stays on, because phone browsers pause GPS when the screen locks.
2. Optional: tap **〰 Vibe** (and allow Motion if your phone asks). For the first ~20 s of riding it learns your normal vibration. After that, ground that feels softer or harsher than usual moves the estimate. When it agrees with the map, certainty goes up. On a bike it also decides pavement or dirt: if a stretch the map calls a street keeps feeling like dirt (a short dirt cut-through, say), it shows and is saved as dirt, and a smooth path the map doesn't describe reads as Road.
3. The top card shows the condition here and how sure it is. The bars show the probability of each condition; dashed lines mark the map-only estimate. A **Later** line shows what changes over the next ~18 hours right where you are, for example "❄︎ Black ice likely after 9 pm", "Frost tomorrow 7–8 am" or "Turns Muddy from 3 pm". It's hidden when nothing changes.
4. With a route loaded (a GPX file or A→B), the **Trail ahead** strip shows the next 2 km of it: color is the condition, height is confidence, and the white line is elevation, with a dot where you are; the header shows your elevation there ("Elev 312 m"). The route panel's strip shows the same for its start, or for the point you hover or tap. The note under the card calls out the next change, for example "Muddy in 400 m for ~150 m". Without a route, live GPS shows a **likely path**: the next 1 km of the way you're on, as a light dotted line marked "a guess". It only appears once the app is fairly sure which way you're heading and that you're on the way, and it redraws when you turn. Test rides never guess.
5. **▶ GPS records your trip** until you tap **■ Stop**. One screen then asks what to do with it: give it a **name** if you like, then **Save to Activities** or **Discard**. **Look back first** shows the whole ride before you decide, with Save ride and the trashcan (discard) still there: it's on the map in its ground colors, and the strip, elevation and **▶ Start** work as in a route preview. Drag the strip or tap the line to go to a spot and see the ground as it was judged there, and the time you passed. **Details** shows the distance on each type of ground. A route loaded before or during this waits until you're done. While it records, and until you save or discard it, a copy is kept on your phone (never uploaded).
   - **Locked the phone or switched apps?** The ride isn't lost. When you come back, recording goes on by itself. If the phone closed dirtType in the meantime, or you were away for more than an hour, it asks: **Resume** or **Finish ride**. A route you had loaded needs loading again after the phone closed the app: one tap in **Saved routes** if you saved it, or the file again if you didn't.
   - A web app gets no GPS while the phone is locked or another app is open, so that stretch can't be recorded. It shows as a dotted grey line and as "Not recorded" under Details, and doesn't count in the distance. Keep dirtType open on the screen to record a whole ride.
   - **Once it's saved, two or three questions.** Before it shows you the ground, the app marks a stretch in white and asks what the ground was like there. One stretch is picked at random, the others are where it was least sure or where Vibe disagreed with it. Your answer comes before its prediction so that it can't sway you. *Not sure* and *Skip questions* are fine. Rides on mapped pavement, very short rides, rides with no weather data, and rides you looked back over first get none.
   - **Prediction next to reality.** Each point of the ride keeps what was predicted: the plan, if you analyzed a route before riding it, or else what the map and weather said before Vibe or a report changed it. It's fixed when you ride and never worked out again. Looking back, the line under the top card shows it ("Planned: Soft, 46% sure · you said Muddy"), and Details lists every answer beside its prediction.
   - **Activities** (the bookmark button on the map) is a journal of your saved rides, by month: the name, the day, the weather, how the ground was and what you wrote. **✎ Write about this ride** adds an entry or changes the name, right after the ride or later. **⋯** beside a ride in the list renames or deletes it too. Opening a ride always shows that day: its ground, the prediction made then, your answers and notes. Nothing is predicted again, it works with no signal, and today's routes and colors are hidden while it's open. What you know about the ride sits under the strip, so the map stays clear: **Close ride** leaves it, **▶ Start** plays it back, and the trashcan deletes it (it asks first). Saved rides live on this phone only, and a browser can clear them if you don't open the app for a long time (less likely once it's on your Home Screen), so keep a GPX file of the ones that matter.
   - **Scorecard** (the third tab there) says how often the prediction was right, from your answers after rides. Only the stretch picked at random on each ride counts, and under 10 of those it doesn't give a percentage.
   - **Make a route** from a ride: give it a name of its own, then **Save to Routes**, or **Save and edit** to add trails or cut stretches in Explore first. The ride stays in Activities, unchanged. In Routes, the new route's name is bronze and the line under it says which ride it came from, and whether you edited it.
   - **The same route over time.** When you've saved other rides of the route you're looking at, **Compare 3 rides** shows them all: one bar per day, newest first, with that day's weather. The bars are lined up spot by spot, so drag across them to see what one place was like each time. A line at the top names the stretch that changed most, and dots are what you said yourself. Tap a date to open that ride at the same spot. Riding it the other way round, or in laps, still counts; a ride that covers under about 80% of the route doesn't, unless both came from the same saved route (then half is enough). It shows the latest 12.
   - **The GPX file** opens in any app, and carries the terrain, prediction, answers and notes for dirtType. Load it under Settings → Routes and choose **Open the ride** (as it was) or **Plan it as a route** (predicted for today). Notes are in the file too, so think of that before sharing it.
6. Tap **✎ Report** to log what the ground is really like (any of the types, including Road, or **❄ Icy/frozen**), or tap **✓ … is right** to confirm what's shown. It works on any ride, and while looking back over one: scrub to the spot first, and it counts from the time you passed it. You can add a **note**, alone or with a report; notes are kept with the ride and don't change predictions. **✕** in Details takes any of it back. Answers to the questions count as reports. Reports override predictions nearby for about a day, and wetter weather extends that.
7. **Trails you ride often learn from your reports.** Each dirt report also saves what the model predicted there (before your reports), and which trail you were on. Once a trail has reports from 3 or more different days, the app works out whether it usually runs wetter or drier than predicted and shifts that trail's prediction by that much on every later ride, up to 1½ levels. The "why" list says so, for example "Your reports on 4 days: this trail runs wetter than predicted (+0.6 level)", and Settings shows how many trails it's learning. Pieces of a trail with the same name within 3 km count as one trail. Older days count less (half as much after about 4 months), and it only applies on dirt that isn't frozen. Reports made without weather data, on roads or on frozen ground don't count, and neither do reports from before v35. Deleting your reports deletes what it learned.

**On a phone, the route panel is a bottom sheet:** swipe it down, or tap the arrow or the title, to see the map with just a one-line summary. Swipe it up to see the details again. Panels and messages glide in and out. With Reduce Motion on in the phone's settings, they fade in place instead.

**Where the trail map comes from:** the free public Overpass servers, used one at a time. The app sticks with one until it fails, then gives that server a rest and moves to the next:
- **"Slow down" replies:** the rest is as long as the server asks, or 1 minute, doubling while it keeps happening.
- **Errors:** 2 minutes, doubling up to an hour.
- **A ban:** a day.

It never asks two servers for the same thing, runs at most 2 requests at once, and waits a minute before retrying a trail-map area that failed. If every server is resting, it uses OpenFreeMap's map tiles instead. Those have every road and trail, but only "paved" or "unpaved" rather than dirt, gravel and so on. Popups then say "OSM via OpenFreeMap (simplified)". Settings shows which source is in use and which servers are resting.

## Saving routes to ride later

Tap **☆ Save** beside **▶ Ride this route** in the route panel. It works for a planned A→B route, a .gpx you loaded, a
route you changed in Explore, or just the segment you picked. The **bookmark button** beside the search box (or
**Settings → Saved routes**) lists them; tap one to load it. You get exactly the line you saved, Explore changes
included, with the ground predicted fresh for when you're leaving, so you can preview it before you go. A note at the top says
whether the terrain has **changed since you last saved the route**: how much of it, from what to what, and bars for then and now. It then works like any loaded route: ride it,
record along it, explore from it, export it. A planned A→B route also keeps what the router knew about each path, so
it reads the same ground as when you planned it. **⋯** renames or deletes a route (one is open at a time). If you change a saved route, the
button says **☆ Save changes**, and you can update it or save the change as a new route.

Saved routes stay on this phone only. They're separate from **Download for no signal** (below): *Save* keeps the route
itself; *Download* fetches the map, soil and weather along it, which go out of date. The Save sheet has a tick box to
do both at once.

## Riding without signal

Before a ride, download the area or your route. You can do this from **Settings → Ride without signal** (2, 5 or 10 km
around the map's center), or from the route panel with **⬇ Download for no signal** (about 1 km either
side of the route). It downloads the trail map, soil, tree cover, elevation, weather and the background map to your phone. Then the
ride works with no signal, and the trail map never makes you wait on your first visit. The saved forecast stays
usable for about 2 days.

The saved background map comes from OpenFreeMap, which allows offline use (OpenStreetMap's own map pictures
don't allow bulk downloads). It's drawn on the phone, so it's a little plainer than the Street map: land cover,
water, buildings, roads and trails, peaks and place names, but no road or trail names yet. You can pick it in
**Settings → Map → Background map → Offline-ready**. If you stay on Street or Topo, it fills in automatically
wherever those pictures can't load. **Clear saved places** deletes all of it.

## On a bike computer (Garmin, Wahoo)

After analyzing a route, the route panel's **Bike computer** section offers two exports:
- **⬇ Course file (.fit):** a course with a cue at every terrain change ("Muddy 400m"). It works on Wahoo
  ELEMNT (cue list) and Garmin Edge (Up Ahead). If your computer doesn't show the cues, the same course is offered as .tcx
  and .gpx.
- **Garmin code:** for the dirtType Connect IQ data field. It shows the ground here, the next change and a
  colour strip of the next 2 km, on its own data page.

See `bike/README.md`. The web app does the terrain work, so improvements reach the bike computers with the
next export.

## Search and A→B

- **Search** (top of the map): a city, an address, a place, or coordinates like `40.01, -105.27`. Choosing a result drops a pin with buttons for *Check ground*, *Start (A)* and *End (B)*.
- **A→B**: set two points (search, 📍 to pick on the map, ◎ for your location, or drag the pins). **⇅** swaps them, and finds the routes again if they were showing. Choose how you're travelling (mountain bike, hike, road bike, gravel, car or straight line) and when you're leaving, then tap **Analyze terrain**. You get:
  - **Road / Dirt switch** (bike modes): slide it to Road for three road-heavy routes, or to Dirt for three that look for trails, tracks and gravel, each with its best picked. Dirt bends the route towards the nearest ways the map labels as dirt or gravel, even if that's a bit longer. If the two sets come out nearly the same (often on a short trip in town), the panel says so, and says when the map shows no dirt paths there at all. Flipping back and forth reuses routes already found.
  - **up to 3 routes, best first.** The best is drawn in its ground colours with a white outline, and the others as dark grey dashes. The ranking weighs ice, mud
    and soft ground at your departure time, with travel time as the tie-breaker. Each route shows its distance,
    time, climb, ice %, mud %, soft %, road % and worst ground, and says why it ranks where it does. Tap a grey
    route on the map (or a row in the list) and it becomes the one shown; on a computer, hovering a grey route
    names it. On a phone with the panel swiped down, the one-line summary says which option is shown ("Option 2 of 3"),
  - **change the route yourself.** Tap the route, choose **✎ Go a different way here**, then tap where you'd
    rather go. The route is redrawn through that stop, and you can add as many as you like. Drag a stop to
    adjust it, or tap it to remove it. **Undo** and **Reset** are in the panel. **Show terrain around the
    route** colours the nearby trails and roads, so you can see where the better ground is. Your route is
    compared with the original options, using the same reasons and numbers,
  - the distance, climb and time, plus how much of the route is in each condition,
  - an **ice card** that says where and when the route is likely to ice, and whether you'd hit it at your departure time,
  - a strip of the conditions you'd meet along the way,
  - a **24-hour heatmap** of every point of the route (white line = you). It shows when a stretch freezes overnight and clears by day. Tap an hour to leave then,
  - a list of stretches. Tap one to jump to it on the map.
- **When the map doesn't say what a path is made of** (no surface tag), there's no sensor to ask when planning, so
  the app looks at what the path connects to. An untagged link between two paved pieces of a bike path is almost
  surely paved; an untagged trail between dirt trails, or under trees, is probably dirt. It says so honestly, as
  "Trail: surface unknown, likely paved", with a lower certainty, rather than picking one. On a ride with Vibe on,
  the phone's feel of the ground decides instead.

## How wet the dirt is

Wetness comes mostly from Open-Meteo's soil moisture **3–9 cm down**, read against **this spot's own past year**:
the app places today's value between the driest and wettest that 5 km grid cell got (its 2nd and 98th percentile,
over hours when the soil wasn't frozen). A tenth comes from recent rain, with a bump while it's raining. Checked
against NOAA soil probes at 21 stations, this was much closer than the old fixed scale (see `PROJECT_LOG.md`, v43).

That past year is one download per 5 km cell (one request to Open-Meteo's historical forecast API, one at a
time), made only the first time the app looks at a spot in that cell, and then kept on the phone for good.
"Save an area" doesn't fetch it. Until it arrives, or with no signal in a cell you've never looked at, the app
uses the older, rougher reading (the top 3 cm of soil on a scale set by soil texture, half and half with rain),
and the "why" list says so. **Clear saved places** deletes these too.

## Roads and ice

Roads ice when the **surface** is at or below 0 °C and there is water on it. The app estimates the surface temperature hour by hour: clear, calm nights make pavement colder than the air, sun warms it, and bridges, higher ground and shaded north-facing slopes stay colder. The water comes from recent rain, snow, freezing rain, frost, or snowmelt that refreezes after dark. Tap anything on the map to see a 24-hour bar for that spot.

On dirt the app tells **frozen ground** from a **frozen crust**. Frozen ground (the soil 6 cm down is frozen) is firm but slippery. A frozen crust (only the top frozen, often frost) is slick, and it softens to whatever is underneath once the sun is on it.

Shade matters both ways. **Trees and north-facing slopes** keep dirt wet longer after rain (less sun and wind), though leaves catch part of a light shower. On roads, shade keeps ice from melting in the day, while trees overhead also stop the pavement losing heat to the sky at night, so there's less frost under them. The road surface model was checked against real pavement sensors (see `PROJECT_LOG.md`).

## Testing without going outside

The test tools are under **Settings** (the bottom bar) → **Test rides**:

- **Demo route: calmer than!** replays the project's test route (`samples/calmer-than.gpx`): a 28 km loop around the Middlesex Fells and Mystic Lakes, MA, mixing streets, greenways, lakeside paths and dirt fire roads. **Ride from a map tap** follows the trail nearest to wherever you tap. **Settings → Load a GPX route** rides any GPX file.
- **Riding a route (demo, uploaded GPX or A→B):** as soon as a route is loaded, the rider waits at its start, with one button above the Trail ahead graph. **▶ Start** rides from wherever the rider is, and the button becomes **■ Stop**, which pauses there. The **5×** chip next to it changes the rider's speed (1× to 20×, and it glides smoothly at every speed), so a long route previews in a couple of minutes. At the end it reads **↺ Start again**. The demo starts riding by itself.
- **Drag the Trail ahead graph** to move along the route at any time, before starting, while riding or after stopping. It works like scrolling: drag left to go forward, right to go back, and a flick glides on. Then ▶ Start rides on from there. The bar shows the percent complete, e.g. "30.8% · 8.6 km of 28 km", plus "% of route" when riding a segment. ✕ appears for segment and map-tap rides: it goes back to the whole route, or ends a map-tap ride.
- Popups show the OpenStreetMap tags behind each guess (`OSM: highway=… · surface=…`), so you can see why a stretch was called Road or dirt. A wrong surface usually means a wrong or missing OSM tag, which you can fix on openstreetmap.org.
- **Clear** (the route panel's Clear, Settings → Clear route, or ✕ on a map-tap ride) starts fresh, like clearing directions in a map app. The route, the test rider and its trail go, and the map returns to you: your live position, your current location if the app is already allowed to see it, or else the view it opened with. Loading a new route (GPX, demo or A→B) also replaces the old one completely.
- **Load GPX route** shows the whole route analyzed start to finish (breakdown by condition, every stretch, ice, and the next 24 h), with no A or B to set. **Pick a segment** and tap two points on the route to see the same analysis for just that part; drag the pins along the route to adjust, or tap **Whole route** to go back. Changing Travel or Leave re-runs it. **When to go** shows the best daylight hour of each day the forecast covers (about a week), with a star on the best day; tap a day to see the route then. **🧭 Explore nearby trails** (in the same box) is for seeing what's around the route and changing it: the panel closes, mapped trails near the route are drawn in bright blue (the trail map loads wherever you look), and a blue bar at the bottom of the map says you're exploring. The app also **suggests** the best few dirt loops in view: they're drawn orange with a chip like "+2.2 km dirt" (the new dirt each adds), ranked by dirt gained for the extra riding, and tapping the chip adds it. They update as you move the map and after every change. Tap any trail or road and it's added straight away, with no popup and nothing to confirm: **your route goes through what you tapped**, leaving the route and rejoining it by the shortest mapped ways, and the stretch of route it bypasses is cut (red dots). A trail off to the side becomes a small loop; a road or trail joining two parts of the route becomes a shortcut that replaces the bit in between; a dead end is out and back. A cut never takes out most of the route unless nothing else joins up. Undo puts it back. Tap the next trail and it chains on. To **cut and reroute**: tap your route where you want to leave it, the trails you want to ride, then your route where you want to rejoin it; it joins on that last tap and the stretch in between is removed (red dots). **⤴ Loop back** instead finds the shortest way back, and Cancel drops the cut. Trails that stop a few meters short of the road (common on the map) are joined across gaps of up to 20 m. A tap off any trail checks the ground as usual. Everything runs on the trail map already loaded, with no router request, and the ground on the new route is checked in the background, so you can keep tapping. The new stretch glows blue, and white-ringed dots show where it leaves and rejoins the route. There's no Keep: every change goes straight into the route (named "name + 2 trails"). The bar shows what was added, **↶ Undo** and **Done**; Done closes Explore, and Explore again carries on. The Route panel has **↶ Undo last trail** and **Original route**. An **A→B** result has the same tool, in the same box at the top of the panel: **🧭 Explore nearby trails** turns the route shown into your own route (the A/B pins and other route options go; Clear starts a new A→B), so you can add dirt to a short ride in town. While exploring, dirt and gravel trails are drawn bold and paved paths thin and dashed. Trails the map says are closed to bikes (or to walkers, in Hike) are thin red dots and never suggested; tap one and it's added with a warning. Both kinds of route have **☆ Save** next to ▶ Ride this route, and **⬇ Download for no signal** and **⬇ Export .gpx** (named after the route, with a cue at every terrain change) under Take it with you. While a GPX is loaded, the **A→B** button reads **Route** and opens or closes this view; **Clear** removes the route. **▶ Ride this route** starts riding it from the beginning; it's there for A→B routes too. While riding an A→B or GPX route, a round **‹** back button sits at the left of the ride bar: it stops the rider where it is and opens the panel again at the route options, with every route in view, so you can compare and pick another. ▶ Start carries on from where you stopped. With a segment picked it becomes **▶ Ride this segment**: the ride covers only that segment, the percent counts the segment 0–100%, and also says how far along the whole route you are, e.g. "51.2% · 1.0 km (40% of route)". The loaded route, or an analyzed A→B route, is also what live GPS looks ahead along.
- **Simulated vibration** includes a slider for "real ground vs prediction" and a hidden mud patch, so you can watch vibration correct the map.
- **As of** shows conditions at a past date (up to about 85 days back).
- **Color all trails in view** colors every trail on screen.
- Tap any trail to see its condition and the reasons.
- Add `?demo` to the URL to start the demo route straight away.
- **Replay a real ride at home** (`tools/ride-replay.mjs`, needs Node): record the ride with the free
  [Sensor Logger](https://apps.apple.com/app/id1531582925) iPhone app (Location and Accelerometer on) while
  dirtType runs, then export it as a zip. Put the zip in a folder under `routes/` (never published) with a
  `notes.txt` of what the ground really was, and the trip GPX from dirtType's Save GPX if you have it:

  ```
  0:00 road            minutes:seconds since Sensor Logger started
  2:15 tacky  under the trees
  1.2km muddy          or a distance along the ride, or a clock time (2:41pm)
  ```

  `node tools/ride-replay.mjs routes/ride1/<export>.zip` runs the GPS through the model and the accelerometer
  through the vibration code, and prints each stretch with your note, the model, the model + vibration and
  what the app showed, then the disagreements and a score. The first run saves the server answers in the
  folder, so later runs (`--offline`) are repeatable. Try it on the made-up demo:
  `node tools/ride-replay.mjs samples/replay-demo/demo-ride.zip --offline`.
- The bottom of the tools panel shows the app version (e.g. "dirtType v9 · 2026-12-09"), so you can check that your phone has the latest.

## Files

| File | What it does |
|---|---|
| `js/model.js` | Condition ladder, the prior from map, soil, weather and slope, and Bayesian fusion |
| `js/vibration.js` | Motion sensor, vibration-to-evidence analyzer, vibration simulator |
| `js/osm.js` | Trail map loading (one Overpass server at a time, resting any that fail), tile cache, surface tag interpretation |
| `js/vectortiles.js` | Fallback trail map from OpenFreeMap vector tiles when every Overpass server is resting |
| `js/soil.js` | USDA Soil Data Access lookups |
| `js/weather.js` | Open-Meteo weather and soil moisture, saved on the device for an hour; each cell's year of 3–9 cm soil moisture (its usual range), saved for good |
| `js/elevation.js` | Elevation for slope and shade, from AWS Terrain Tiles (cached offline) |
| `js/besttime.js` | "When to go": the best daylight hour of each day for a route |
| `js/scorecard.js` | How often the prediction was right, from your answers after rides |
| `js/net.js` | Time limits for every outside request, and leaving a failing service alone for a while (offline check: `node tools/net-check.mjs`) |
| `js/update.js` | Switching to a new version without interrupting anything |
| `js/offline.js` | Save an area or a route corridor for riding without signal |
| `js/basemap.js` | The Offline-ready background map: OpenFreeMap vector tiles drawn on the phone, and saving them |
| `js/explore.js` | Exploring off an uploaded route: a new way through tapped points (on trails, or on the route to leave and rejoin it), cutting the stretch it replaces |
| `js/bikeexport.js` | Bike computer exports: Garmin code and FIT course with terrain cues (`bike/FORMAT.md`) |
| `bike/` | Garmin Connect IQ data field (`bike/garmin/`) and the FIT course writer for Wahoo (`bike/wahoo/`) |
| `tools/check-all.mjs` | Runs every offline check; also runs on every pull request |
| `tools/app-files-check.mjs` | Checks that the version matches everywhere and no file is missing from the service worker's list |
| `tools/distance-check.mjs` | Offline check of the distance while recording, with GPS wobble |
| `tools/besttime-check.mjs` | Offline check of "When to go" on made-up weeks of weather |
| `tools/score-check.mjs` | Offline check of the scorecard on made-up answers |
| `tools/fit-check.mjs` | Offline check of both bike exports |
| `privacy.html`, `terms.html`, `js/docs.js` | The privacy and terms pages, and the sheet that shows them in the app |
| `vendor/leaflet/` | Leaflet 1.9.4 (BSD 2-Clause), unchanged, so no other site's code runs in the app |
| `tools/privacy-check.mjs` | Looks for keys, location files, coordinates and emails in the code and its history; runs on every pull request |
| `js/reports.js` | Your reports, and the per-trail corrections learned from them |
| `tools/ride-replay.mjs` | Replays a Sensor Logger ride through the model and vibration code and compares with your notes |
| `tools/make-replay-sample.mjs` | Makes the made-up demo ride in `samples/replay-demo/` |
| `tools/explore-check.mjs` | Offline check of the explore loops on a made-up map: `node tools/explore-check.mjs` |
| `tools/trail-check.mjs` | Offline check of per-trail corrections: `node tools/trail-check.mjs` |
| `tools/surface-check.mjs` | Offline check of pavement-or-dirt (vibration on a ride, neighbouring ways when planning): `node tools/surface-check.mjs` |
| `js/canopy.js` | Tree canopy cover (NLCD 2021, 30 m) from MRLC, in ~2 km cells saved on the device |
| `tools/rwis-check.mjs` | Checks the road surface temperature model against Iowa DOT road sensors: `node tools/rwis-check.mjs [start] [end] [stations] [--fit]` |
| `tools/soil-check.mjs` | Checks the dirt wetness and frozen-ground calls against NOAA USCRN soil sensors (cached, rate-limited): `node tools/soil-check.mjs [start] [end] [stations] [--ideas]`; `--ideas` also scores research ideas (`tools/soil-ideas.mjs`) |
| `js/lookahead.js` | Snaps you to a trail or to a loaded route |
| `js/assess.js` | Runs the model over trail stretches |
| `js/tracker.js` | Live GPS, replay, GPX |
| `js/trip.js` | The ride being recorded: the copy kept on the phone, and its GPX (offline check: `node tools/trip-check.mjs`) |
| `js/savedroutes.js` | Routes you save to ride later (offline check: `node tools/saved-check.mjs`) |
| `js/library.js` | The Saved sheet: a tab for each kind of saved thing |
| `js/review.js` | Looking back over a recorded ride: its points turned into the strip and the map's lines (offline check: `node tools/review-check.mjs`) |
| `js/strip.js` | The terrain strip |
| `js/roadwx.js` | Hourly road and surface temperature, and the ice risk model |
| `js/search.js` | Place and address search |
| `js/route.js` | A→B routing (BRouter, straight line) |
| `js/routeui.js` | The A→B panel |
| `js/heatmap.js` | Time × distance heatmap |
| `js/app.js` | UI wiring |
| `serve.mjs` | Dev server (HTTP for your computer, HTTPS for a phone on the same Wi-Fi) |

See `PROJECT_LOG.md` for decisions, data sources and known limits.
