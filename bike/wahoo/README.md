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

## Checking

`node tools/fit-check.mjs out.fit` builds a course from the demo route with made-up terrain, decodes it with
an independent FIT reader (header, CRCs, every message), and writes `out.fit` to try on a device.
