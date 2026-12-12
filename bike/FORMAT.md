# Bike computer formats

The web app does all the terrain work. Bike computers only read what it exports, so model changes reach
them with the next export, with no device code to change. Only a change to these formats needs device work.
If you change a format, bump its version and keep old readers working.

Both exports come from `js/bikeexport.js`, using the route panel's results: the trip as planned, at the
chosen departure time.

## 1. Garmin data field code (`DT1`)

The code is plain letters and digits. Garmin Connect's settings fields take about 800 characters, so the
web app splits longer codes into two fields (`code`, `code2`), each up to 780 characters. The device joins them.

```
DT1 LLLL (S NN)(S NN)...
```

| Part | Meaning |
|---|---|
| `DT1` | Format version 1 |
| `LLLL` | Route length, 4 base-36 digits (0–9, A–Z), in 10 m units |
| `S` | State: `0` Firm, `1` Tacky, `2` Soft, `3` Muddy, `4` Sloppy, `5` Road; `G`–`L` are the same six with ice |
| `NN` | Length of the stretch, 2 base-36 digits, in 50 m units (stretches over 64.75 km are split) |

- Stretches run in order from the start. The last one ends at the route length.
- Readers ignore spaces, line breaks and letter case.
- If the code would be longer than 2 × 780 characters, the exporter folds stretches shorter than 100 m,
  then 200 m and so on, into their neighbours. Ice always survives a merge.

Readers:
- `bike/garmin/source/Profile.mc` (on the device)
- `decodeCode` in `js/bikeexport.js` (used by `tools/fit-check.mjs`)

Keep the two in step.

## 2. FIT course with terrain cues

This is a standard FIT course file, written by `bike/wahoo/fitcourse.js`. It contains these messages:
- `file_id` (type course)
- `course` (name, cycling)
- one `lap`
- timer start and stop `event`s
- one `record` per route point (position, distance, altitude if every point has one, timestamps at the
  planned pace)
- one `course_point` at the start of each terrain stretch

Terrain stretches shorter than 150 m are folded in, so the cue list stays readable.

Each course point is named `<Terrain>[+ice] <length>`, at most 15 bytes, for example `Muddy 400m` or
`Road+ice 1.2km`. Its type is `generic`, or `danger` when icy.

- Wahoo ELEMNT (ACE, BOLT 3, ROAM 3) lists these in the route's cue sheet by name.
- Garmin Edge shows them in **Up Ahead**.
