// Position sources: live GPS, or replaying a track (for desk testing).
// Each emits fixes: { lat, lon, speed (m/s), heading (deg|null), accuracy (m), t (ms), simulated }

import { haversine, bearing, cumulative, pointAt } from './geo.js';

/**
 * Distance covered from GPS fixes. Adding up the steps between fixes counts the GPS wobble too: in a test, 10 minutes
 * standing still added 0.9 km, and a slow climb measured double. GPS's own speed comes from the radio signal and hardly wobbles,
 * so that gives the distance when the phone has it. Without it, a step only counts once it's clearly more than
 * the wobble. add(fix) returns the metres to add; drop() forgets where it was (after a stretch that wasn't recorded).
 */
export class Odometer {
  constructor() { this.drop(); }
  drop() { this.at = null; this.prev = null; }
  add(fix) {
    const { at, prev } = this;
    this.prev = fix;
    if (!at) { this.at = fix; return 0; }
    const d = haversine(at, fix), dt = (fix.t - prev.t) / 1000;
    const wobble = Math.max(8, Math.min(40, fix.accuracy || 10));
    if (fix.measured != null && prev.measured != null && dt > 0 && dt <= 5) {
      const v = (fix.measured + prev.measured) / 2;
      if (v >= 0.5) { this.at = fix; return v * dt; }
      // Standing still by its own account. Believe the position only if it has clearly moved on.
      if (d < 3 * wobble) return 0;
    } else if (d < wobble) return 0;
    this.at = fix;
    return d < 300 ? d : 0; // a jump isn't distance you covered
  }
}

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
        if (c.speed != null && c.speed >= 0) fix.measured = c.speed; // GPS's own speed (not worked out from positions): see Odometer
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
  /** Ask for GPS afresh: after the phone was locked, iOS can leave the old watch silent. */
  restart() { this.stop(); this.prev = null; this.start(); }
}

/**
 * Plays a track at `speedup`× real time. Uses timestamps from the track if present,
 * otherwise a steady pace for the activity (bike 5 m/s, hike 1.3 m/s).
 */
export class ReplaySource {
  constructor(points, onFix, { speedup = 5, pace = 5, onEnd } = {}) {
    this.points = points; this.onFix = onFix; this.onEnd = onEnd;
    this.cum = cumulative(points);
    this._speedup = speedup; this.pace = pace;
    this.along = 0; this.timer = null; this.simT = Date.now();
    this.hasTimes = points.every((p) => p.t);
    // Between fixes the rider moves at a steady rate from (along, baseT), so the map can draw it every frame.
    this.baseT = 0; this.rate = 0; // m per real ms
    this.vary = 0; // slow wander in speed (±15%) so a steady pace doesn't look robotic
  }
  get length() { return this.cum[this.cum.length - 1]; }

  get paused() { return this.timer == null; }
  get ended() { return this.along >= this.length; }

  get speedup() { return this._speedup; }
  set speedup(v) {
    if (!this.paused) { const now = performance.now(); this.along = this.alongAt(now); this.baseT = now; }
    this.rate *= v / (this._speedup || 1);
    this._speedup = v;
  }

  /** Where the rider is (m along the track) at performance.now() time t, between fixes. */
  alongAt(t = performance.now()) {
    if (this.paused) return this.along;
    return Math.min(this.length, this.along + this.rate * Math.max(0, t - this.baseT));
  }

  start() {
    this.stop();
    if (this.ended) this.along = 0; // play again from the top
    this.baseT = performance.now();
    this.rate = 0;
    this.timer = setInterval(() => this.tick(), 1000);
    this.tick();
  }
  stop() { clearInterval(this.timer); this.timer = null; this.rate = 0; }
  /** Stop where the rider is drawn now, and say so with a fix. */
  pause() {
    if (this.paused) return;
    this.along = this.alongAt();
    this.stop();
    this.seek(this.along, { scrub: false });
  }
  resume() { if (this.paused) this.start(); }

  /** Jump to a distance along the track (for scrubbing). Emits a fix right away. */
  seek(d, { scrub = true } = {}) {
    d = Math.max(0, Math.min(this.length, d));
    const back = pointAt(this.points, this.cum, Math.max(0, d - 10));
    const fwd = pointAt(this.points, this.cum, Math.min(this.length, Math.max(d, 10)));
    this.along = d; this.baseT = performance.now();
    const p = pointAt(this.points, this.cum, d);
    this.onFix({
      lat: p.lat, lon: p.lon, speed: this.pace, heading: bearing(d >= 10 ? back : p, d >= 10 ? p : fwd),
      accuracy: 5, t: Date.now(), simulated: true, scrub, along: d,
    });
  }

  /** Once a second: move to where the steady glide has reached, emit a fix, and set the speed for the next second. */
  tick() {
    const now = performance.now();
    const prevAlong = this.along;
    const prevPt = pointAt(this.points, this.cum, prevAlong);
    this.along = this.alongAt(now);
    this.simT += (now - this.baseT) * this._speedup;
    this.baseT = now;
    let ended = false;
    if (this.along >= this.length) {
      this.along = this.length;
      this.stop();
      ended = true;
    }
    // Speed for the coming second
    this.vary = 0.8 * this.vary + 0.2 * (Math.random() - 0.5) * 0.3;
    let speed = this.pace * (1 + this.vary);
    if (this.hasTimes) {
      // Speed from the recorded track around here
      const i = Math.max(1, this.cum.findIndex((c) => c >= this.along));
      const a = this.points[i - 1], b = this.points[Math.min(i, this.points.length - 1)];
      const dt = (b.t - a.t) / 1000;
      if (dt > 0) speed = Math.min(20, haversine(a, b) / dt);
    }
    if (!ended) this.rate = (speed * this._speedup) / 1000;
    const p = pointAt(this.points, this.cum, this.along);
    const jitter = () => (Math.random() - 0.5) * 0.00002; // ~1-2 m GPS noise
    this.onFix({
      lat: p.lat + jitter(), lon: p.lon + jitter(),
      speed, heading: bearing(this.along > prevAlong ? prevPt : pointAt(this.points, this.cum, Math.max(0, this.along - 10)), p),
      accuracy: 5, t: Date.now(), simulated: true, along: this.along, smooth: !ended,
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
