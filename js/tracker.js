// Position sources: live GPS, or replaying a track (for desk testing).
// Each emits fixes: { lat, lon, speed (m/s), heading (deg|null), accuracy (m), t (ms), simulated }

import { haversine, bearing, cumulative, pointAt } from './geo.js';

export class LiveSource {
  constructor(onFix, onError) {
    this.onFix = onFix; this.onError = onError; this.prev = null; this.id = null;
  }
  start() {
    if (!('geolocation' in navigator)) { this.onError(new Error('No GPS in this browser')); return; }
    this.id = navigator.geolocation.watchPosition(
      (pos) => {
        const c = pos.coords;
        const fix = { lat: c.latitude, lon: c.longitude, accuracy: c.accuracy, t: pos.timestamp, speed: c.speed, heading: c.heading, alt: c.altitude };
        // Fill in speed and heading when the browser doesn't provide them.
        if (this.prev) {
          const d = haversine(this.prev, fix), dt = (fix.t - this.prev.t) / 1000;
          if ((fix.speed == null || isNaN(fix.speed)) && dt > 0) fix.speed = d / dt;
          if ((fix.heading == null || isNaN(fix.heading)) && d > 3) fix.heading = bearing(this.prev, fix);
        }
        if (fix.heading != null && isNaN(fix.heading)) fix.heading = null;
        fix.speed = fix.speed ?? 0;
        this.prev = fix;
        this.onFix(fix);
      },
      (err) => this.onError(err),
      { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 },
    );
  }
  stop() {
    if (this.id != null) navigator.geolocation.clearWatch(this.id);
    this.id = null;
  }
}

/**
 * Plays a track at `speedup`× real time. Uses timestamps from the track if present,
 * otherwise a steady pace for the activity (bike 5 m/s, hike 1.3 m/s).
 */
export class ReplaySource {
  constructor(points, onFix, { speedup = 5, pace = 5, onEnd } = {}) {
    this.points = points; this.onFix = onFix; this.onEnd = onEnd;
    this.cum = cumulative(points);
    this.speedup = speedup; this.pace = pace;
    this.along = 0; this.timer = null; this.simT = Date.now();
    this.hasTimes = points.every((p) => p.t);
  }
  get length() { return this.cum[this.cum.length - 1]; }

  get paused() { return this.timer == null; }
  get ended() { return this.along >= this.length; }

  start() {
    this.stop();
    if (this.ended) this.along = 0; // play again from the top
    this.timer = setInterval(() => this.tick(), 1000);
    this.tick();
  }
  stop() { clearInterval(this.timer); this.timer = null; }
  pause() { this.stop(); }
  resume() { if (this.paused) this.start(); }

  /** Jump to a distance along the track (for scrubbing). Emits a fix right away. */
  seek(d) {
    d = Math.max(0, Math.min(this.length, d));
    const back = pointAt(this.points, this.cum, Math.max(0, d - 10));
    const fwd = pointAt(this.points, this.cum, Math.min(this.length, Math.max(d, 10)));
    this.along = d;
    const p = pointAt(this.points, this.cum, d);
    this.onFix({
      lat: p.lat, lon: p.lon, speed: this.pace, heading: bearing(d >= 10 ? back : p, d >= 10 ? p : fwd),
      accuracy: 5, t: Date.now(), simulated: true, scrub: true, along: d,
    });
  }

  tick() {
    const dtSim = this.speedup; // seconds of simulated time per real second
    let speed = this.pace * (0.85 + Math.random() * 0.3);
    if (this.hasTimes) {
      // Speed from the recorded track around here
      const i = Math.max(1, this.cum.findIndex((c) => c >= this.along));
      const a = this.points[i - 1], b = this.points[Math.min(i, this.points.length - 1)];
      const dt = (b.t - a.t) / 1000;
      if (dt > 0) speed = Math.min(20, haversine(a, b) / dt);
    }
    const prevPt = pointAt(this.points, this.cum, this.along);
    this.along += speed * dtSim;
    this.simT += dtSim * 1000;
    let ended = false;
    if (this.along >= this.length) {
      this.along = this.length;
      this.stop();
      ended = true;
    }
    const p = pointAt(this.points, this.cum, this.along);
    const jitter = () => (Math.random() - 0.5) * 0.00002; // ~1-2 m GPS noise
    this.onFix({
      lat: p.lat + jitter(), lon: p.lon + jitter(),
      speed, heading: bearing(prevPt, p), accuracy: 5, t: Date.now(), simulated: true, along: this.along,
    });
    if (ended) this.onEnd?.();
  }
}

/** Parse GPX (trk or rte points) into [{lat, lon, ele?, t?}] */
export function parseGpx(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  // By local name, so prefixed tags (<gpx:trkpt>) and any namespace work. Every track and segment, in file order.
  const tags = (root, name) => [...root.getElementsByTagNameNS('*', name)];
  let nodes = tags(doc, 'trkpt');
  if (!nodes.length) nodes = tags(doc, 'rtept');
  const pts = [];
  for (const n of nodes) {
    const p = { lat: parseFloat(n.getAttribute('lat')), lon: parseFloat(n.getAttribute('lon')) };
    if (!isFinite(p.lat) || !isFinite(p.lon) || Math.abs(p.lat) > 90 || Math.abs(p.lon) > 180) continue;
    const ele = tags(n, 'ele')[0], time = tags(n, 'time')[0];
    if (ele && isFinite(parseFloat(ele.textContent))) p.ele = parseFloat(ele.textContent);
    if (time) p.t = Date.parse(time.textContent);
    const last = pts[pts.length - 1];
    if (last && last.lat === p.lat && last.lon === p.lon) continue; // repeated points (paused recordings) add nothing
    pts.push(p);
  }
  if (pts.length && pts.some((p) => p.ele == null)) for (const p of pts) delete p.ele; // partial elevation would skew climbing
  const named = tags(doc, 'trk')[0] || tags(doc, 'rte')[0] || tags(doc, 'metadata')[0];
  const nameEl = named && [...named.children].find((c) => c.localName === 'name');
  const name = (nameEl || tags(doc, 'name')[0])?.textContent.trim() || 'Route';
  return { name, points: pts };
}

/** Build a GPX file from points */
export function toGpx(name, points) {
  const pts = points.map((p) =>
    `<trkpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}">${p.t ? `<time>${new Date(p.t).toISOString()}</time>` : ''}</trkpt>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="dirtType" xmlns="http://www.topografix.com/GPX/1/1">
<trk><name>${name.replace(/[<&>]/g, '')}</name><trkseg>
${pts}
</trkseg></trk></gpx>`;
}
