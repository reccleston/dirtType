# dirtType on bike computers

On a bike computer, a page tells you the ground here and what's coming up, for example
"TACKY → MUDDY in 400 m". You flip to that page with the computer's own page button, like any other data page.

| | Garmin Edge | Wahoo ELEMNT |
|---|---|---|
| How | A Connect IQ **data field** (`garmin/`). Put it on its own data page, one field filling the screen, or in a large field on a shared page. | Wahoo has no SDK for custom data fields, so you load a **course file with terrain cues** (`wahoo/`). The cues appear in the route's cue list and turn prompts. |
| Shows | Ground here (with colour), the next change within the look-ahead distance (default 2 km), and a colour strip of what's ahead. | A cue at each terrain change, named like "Muddy 400m". |
| Data | A short code pasted into the field's settings in Garmin Connect. It holds no map coordinates. | The .fit course file. You can also load it on a Garmin, where the cues show in Up Ahead. |
| Live, without a route | No. The bike computer can't run the terrain model, so it needs a route analyzed in the web app. | No, same reason. |

## Flow

1. In dirtType (the web app), load a GPX or plan an A→B route, then set **Leave**.
2. In the route panel under **Bike computer**:
   - **⬇ Course file (.fit)**: import it in the Wahoo app (Routes → import) or Garmin Connect (Courses → import).
   - **Garmin code**: copy it, then in the Garmin Connect app go to your Edge → Connect IQ apps → dirtType →
     Settings and paste it into **Terrain code**.
3. Ride. On Garmin, start the course for the most accurate position along the route. Without the course, it
   uses ride distance, so start at the route's start.

The forecast is for the departure time you chose, so export again close to the ride for fresher weather.

## Files

- `FORMAT.md`: the two export formats. This is the only contract between the web app and the devices.
- `garmin/`: the Connect IQ data field (Monkey C). See `garmin/README.md` to build and install it.
- `wahoo/fitcourse.js`: the FIT course writer, used by the web app. See `wahoo/README.md`.
- `../js/bikeexport.js`: turns the route analysis into both exports.
- `../tools/fit-check.mjs`: checks both exports offline (`node tools/fit-check.mjs`).
