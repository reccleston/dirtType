# Garmin Edge: dirtType data field (Connect IQ)

A data field that shows the ground here, the next terrain change within the look-ahead distance, and a
colour strip of what's ahead. It reads a terrain code made by the dirtType web app (format: `../FORMAT.md`).
The device does no terrain calculation and needs no internet.

- Devices in `manifest.xml`: Edge 1040, 1050, 540, 840, 530, 830, 1030 Plus, Explore 2. Add more by product id.
- Settings, set in the Garmin Connect app or Garmin Express:
  - **Terrain code**, and **part 2** for long routes
  - **Look ahead (km)**, 0.5–10, default 2
- Position along the route:
  - When you navigate the course: route length minus "distance to destination".
  - Otherwise: ride distance, so start at the route's start.
- Field sizes: a full-page field shows everything. Half and third fields show shorter names. A small field
  shows one line plus the strip.

## Build and try it (needs the Connect IQ SDK)

**Not compiled yet.** This was written without the SDK, so expect a few compile fixes on the first build.

1. Install the Connect IQ SDK Manager from developer.garmin.com/connect-iq (needs a free Garmin developer
   account) and a recent SDK. Install the Monkey C extension in VS Code. You also need Java.
2. Make a developer key once: in VS Code, run "Monkey C: Generate a Developer Key". Keep it out of git;
   `*.der` is ignored.
3. In this folder, run "Monkey C: Build for Device" and choose your Edge model. Or from the command line:
   ```bash
   monkeyc -f monkey.jungle -d edge840 -o bin/dirtType.prg -y /path/to/developer_key.der
   ```
4. Try it in the simulator ("Monkey C: Run"). Then set the code under File → Edit Persistent Storage /
   App Settings, and play back a FIT file of a ride.
5. Sideload onto the Edge: connect it by USB and copy `bin/dirtType.prg` to `GARMIN/APPS/`. On the Edge, add
   the dirtType field to a data page under Activity Profiles → Data Screens.
6. Settings for a sideloaded app can be edited in the simulator, or once the app is published (even as a
   beta) through the Garmin Connect app. Before publishing, you can paste a code by editing the field's
   default in `resources/settings/properties.xml` and rebuilding.

## Files

- `source/Profile.mc`: reads the code. It mirrors `decodeCode` in `../../js/bikeexport.js`.
- `source/DirtTypeField.mc`: what's drawn.
- `source/DirtTypeApp.mc`: app entry; reloads when settings change.
- `resources/`: settings, strings, icon.
