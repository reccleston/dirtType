# dirtType

See the ground you're biking or hiking on right now, and what's coming up on the trail ahead. Dirt runs firm → tacky → soft → muddy → sloppy, and pavement is its own type, **Road**. Ice is a separate **❄ flag** (blue stripes) that can sit on top of any of them: black ice on a road, or frozen ground on a trail.

It combines OpenStreetMap trail surfaces, USDA soil texture, Open-Meteo rain and soil moisture, and slope. When you turn it on, your phone's vibration sharpens the estimate. Your own reports also correct it. Every prediction lists why.

## Use it

**On your iPhone:** open **https://reccleston.github.io/dirtType/** in Safari, then tap Share → *Add to Home Screen*. It works anywhere you have signal, with no Mac needed. The app shell and map tiles you've seen also work offline.

To update the hosted app, commit and push to `main`. GitHub Pages rebuilds in about a minute, and the phone picks up the change on its next load.

The hosted site doesn't include personal GPX routes (`routes/`, `samples/*.gpx` are git-ignored). There, the first demo button asks you to pick a GPX file and rides it.

## Run it locally (development)

```bash
node serve.mjs
```

- **On this Mac:** open http://localhost:5173
- **On your iPhone (same Wi-Fi):** open the `https://<mac-ip>:5174` address the server prints. Safari warns about the certificate the first time: tap *Show Details* → *visit this website*. If macOS asks whether `node` may accept incoming connections, choose Allow, or the phone can't connect.

To keep it on your home screen, tap Share → *Add to Home Screen*.

## Using it on a ride

1. Mount the phone and tap **▶ Start**. Allow Location. The screen stays awake while tracking, because Safari pauses GPS when the screen locks.
2. Optional: tap **〰 Vibe** and allow Motion. For the first ~20 s of riding it learns your normal vibration. After that, ground that feels softer or harsher than usual moves the estimate. When it agrees with the map, certainty goes up.
3. The top card shows the condition here and how sure it is. The bars show the probability of each condition; dashed lines mark the map-only estimate.
4. The **Trail ahead** strip shows the next 2 km: color is the condition, height is confidence, and the white line is elevation. The note under the card calls out the next change, for example "Muddy in 400 m for ~150 m".
5. Tap **✎ Report** to log what the ground is really like (any of the types, including Road, or **❄ Icy/frozen**). Reports override predictions nearby for about a day, and wetter weather extends that.

## Search and A→B

- **Search** (top of the map): a city, an address, a place, or coordinates like `40.01, -105.27`. Choosing a result drops a pin with buttons for *Check ground*, *Start (A)* and *End (B)*.
- **A→B**: set two points (search, 📍 to pick on the map, ◎ for your location, or drag the pins). Choose how you're travelling (mountain bike, hike, road bike, gravel, car or straight line) and when you're leaving, then tap **Analyze terrain**. You get:
  - the distance, climb and time, plus how much of the route is in each condition,
  - an **ice card** that says where and when the route is likely to ice, and whether you'd hit it at your departure time,
  - a strip of the conditions you'd meet along the way,
  - a **24-hour heatmap** of every point of the route (white line = you). It shows when a stretch freezes overnight and clears by day. Tap an hour to leave then,
  - a list of stretches. Tap one to jump to it on the map.

## Roads and ice

Roads ice when the **surface** is at or below 0 °C and there is water on it. The app estimates the surface temperature hour by hour: clear, calm nights make pavement colder than the air, sun warms it, and bridges, higher ground and shaded north-facing slopes stay colder. The water comes from recent rain, snow, freezing rain, frost, or snowmelt that refreezes after dark. Tap anything on the map to see a 24-hour bar for that spot.

## Testing on the Mac

The test tools are in the right-hand panel (⚙︎ on the phone):

- **Demo route: chill as!** replays the project's test route (`samples/chill-as.gpx`): a 26 km loop mixing streets, greenways, a lakeside path and dirt fire roads. **Demo trail: Duthie Hill, WA** follows real singletrack automatically. **Ride from a map tap** starts anywhere you tap.
- During a test ride a bar on the map shows ⏸/▶, your distance, and ✕ to end it. **Drag the orange rider** back and forth along the route to scrub: the strip, "now" card and look-ahead update as you drag, and going back erases the trail you hadn't ridden yet. The ride pauses at the end, so you can keep scrubbing.
- Popups show the OpenStreetMap tags behind each guess (`OSM: highway=… · surface=…`), so you can see why a stretch was called Road or dirt. A wrong surface usually means a wrong or missing OSM tag, which you can fix on openstreetmap.org.
- **Load GPX route** follows a planned route and looks ahead along it. **Replay route** rides it.
- **Simulated vibration** includes a slider for "real ground vs prediction" and a hidden mud patch, so you can watch vibration correct the map.
- **As of** shows conditions at a past date (up to about 85 days back).
- **Color all trails in view** colors every trail on screen.
- Tap any trail to see its condition and the reasons.
- Add `?demo` to the URL to start the chill-as test route straight away, or `?demo=duthie` for the Duthie Hill trail demo.

## Files

| File | What it does |
|---|---|
| `js/model.js` | Condition ladder, the prior from map, soil, weather and slope, and Bayesian fusion |
| `js/vibration.js` | Motion sensor, vibration-to-evidence analyzer, vibration simulator |
| `js/osm.js` | Overpass trail loading, tile cache, surface tag interpretation |
| `js/soil.js` | USDA Soil Data Access lookups |
| `js/weather.js` | Open-Meteo weather and soil moisture |
| `js/elevation.js` | Elevation for slope |
| `js/lookahead.js` | Snaps you to a trail and traces where it goes next |
| `js/assess.js` | Runs the model over trail stretches |
| `js/tracker.js` | Live GPS, replay, GPX |
| `js/strip.js` | The terrain strip |
| `js/roadwx.js` | Hourly road and surface temperature, and the ice risk model |
| `js/search.js` | Place and address search |
| `js/route.js` | A→B routing (BRouter, straight line) |
| `js/routeui.js` | The A→B panel |
| `js/heatmap.js` | Time × distance heatmap |
| `js/app.js` | UI wiring |
| `serve.mjs` | Dev server (HTTP for the Mac, HTTPS for the phone) |

See `PROJECT_LOG.md` for decisions, data sources and known limits.
