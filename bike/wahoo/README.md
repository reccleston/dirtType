# Wahoo ELEMNT

Wahoo doesn't offer a way to put third-party data fields or pages on ELEMNT computers. As of December 2026
its developer tools only cover phone apps and the cloud API. So the Wahoo version is a route file: a FIT
course with a named cue at every terrain change, made by `fitcourse.js` and called from the web app
(`js/bikeexport.js` → **⬇ Course file (.fit)** in the route panel).

## On the ELEMNT

1. In dirtType, analyze the route, then tap **⬇ Course file (.fit)**.
2. Import the file with the Wahoo app: Routes → Import (FIT, GPX and TCX are accepted). The Wahoo app needs
   a data connection, because Wahoo converts the route in its cloud.
3. Sync, then pick the route on the ELEMNT. The terrain cues appear in the cue list with their names
   ("Muddy 400m", "Road+ice 1.2km") and come up as you approach them.

Wahoo says custom points in route files appear on ACE, BOLT 3 and ROAM 3 (firmware 301724 or later). Older
ELEMNT and BOLT v1 units may only show cues from routes made in RideWithGPS or Komoot. **Not yet tried on a
real ELEMNT.** If the cues don't show, the next thing to try is a TCX export, which some riders report works
more reliably for cues.

## Testing on an ELEMNT ROAM

Which ROAM matters. In the Wahoo app, open the device to see its name and firmware:
- **ROAM 3:** Wahoo documents custom points from route files, so the FIT cues should show by name.
- **ROAM (2019) or ROAM v2:** no official support. Riders report FIT course points showing on a BOLT v2, so
  it may work; test all three formats.

At home, no ride needed:
1. Make test files: `node tools/fit-check.mjs bike/test-files` writes `test-course.fit`, `.tcx` and `.gpx`
   (the public demo route with made-up terrain), or export a real route from the app: **⬇ Course file
   (.fit)**, and the **.tcx** / **.gpx** links under it.
2. Get each file onto the phone (AirDrop, Files, email to yourself) and import it in the Wahoo app:
   Routes → the + or import button → pick the file. Give each a different name so you can tell them apart.
3. Sync the ROAM. Pick the route and look at its cue list (the route preview) and the map page.
4. For each format, note: did it import, do the cues show, how is the name shown (cut short?), does an icy
   (danger) cue look different.

On a ride: export a short local route from the app, ride it, and note whether the cues pop up as you reach
each terrain change and how far ahead.

Record the results in `PROJECT_LOG.md` (device, firmware, format, what showed). If only one format works,
make it the main button.

## Checking

`node tools/fit-check.mjs [folder]` builds a course from the demo route with made-up terrain, decodes the
FIT with an independent reader (header, CRCs, every message), checks the TCX and GPX, and writes all three
to the folder if given.
