// Phone vibration as optional evidence about the ground.
// Idea: firm ground passes vibration through to the phone, while soft ground and mud damp it.
// We compare against your own baseline for this ride, so phone mount, bike and tire pressure cancel out.

export class MotionSensor {
  constructor(onSample) {
    this.onSample = onSample; // ({ rms, t })
    this.sumSq = 0; this.n = 0; this.last = performance.now();
    this.hp = { x: 0, y: 0, z: 0, gx: 0, gy: 0, gz: 0 };
    this.handler = (e) => this.onMotion(e);
    this.active = false;
  }

  static supported() {
    return typeof window !== 'undefined' && 'DeviceMotionEvent' in window;
  }

  /** Must be called from a user tap on iOS */
  async start() {
    if (typeof DeviceMotionEvent?.requestPermission === 'function') {
      const r = await DeviceMotionEvent.requestPermission();
      if (r !== 'granted') throw new Error('Motion permission denied');
    }
    window.addEventListener('devicemotion', this.handler);
    this.active = true;
    // If no events arrive (desktop browsers), report that.
    return new Promise((resolve) => {
      let got = false;
      const probe = () => { got = true; window.removeEventListener('devicemotion', probe); };
      window.addEventListener('devicemotion', probe);
      setTimeout(() => { window.removeEventListener('devicemotion', probe); resolve(got); }, 1500);
    });
  }

  stop() {
    window.removeEventListener('devicemotion', this.handler);
    this.active = false;
  }

  onMotion(e) {
    let ax, ay, az;
    if (e.acceleration && e.acceleration.x != null) {
      ({ x: ax, y: ay, z: az } = e.acceleration);
    } else if (e.accelerationIncludingGravity) {
      // Remove gravity with a simple high-pass filter.
      const g = e.accelerationIncludingGravity, h = this.hp, k = 0.9;
      h.gx = k * h.gx + (1 - k) * g.x; h.gy = k * h.gy + (1 - k) * g.y; h.gz = k * h.gz + (1 - k) * g.z;
      ax = g.x - h.gx; ay = g.y - h.gy; az = g.z - h.gz;
    } else return;
    this.sumSq += ax * ax + ay * ay + az * az;
    this.n++;
    const now = performance.now();
    if (now - this.last >= 1000 && this.n > 5) {
      this.onSample({ rms: Math.sqrt(this.sumSq / this.n), t: Date.now() });
      this.sumSq = 0; this.n = 0; this.last = now;
    }
  }
}

/** Turns vibration samples into evidence on the condition ladder. */
export class VibrationAnalyzer {
  constructor() { this.reset(); }

  reset() {
    this.samples = []; // {resid, prior, speed, rms, t}
    this.ema = null;
    this.streak = 0; this.streakDir = 0;
  }

  /**
   * rms: vibration (m/s²), speed: m/s, priorMean: model's estimate here,
   * roughness: expected roughness of the surface (0..1), mode: 'bike' | 'hike'
   */
  add({ rms, speed, priorMean, roughness, mode, t = Date.now() }) {
    const moving = mode === 'bike' ? speed > 1.2 : speed > 0.3;
    if (!moving || !(rms > 0)) { this.current = null; return null; }
    const v = mode === 'bike' ? rms / (0.6 + speed) : rms;
    const resid = Math.log(v) - 1.2 * (roughness - 0.5);
    this.ema = this.ema == null ? resid : 0.5 * this.ema + 0.5 * resid;
    this.samples.push({ resid, prior: priorMean, speed, rms, t });
    if (this.samples.length > 900) this.samples.shift();
    return this.evidence(mode, speed);
  }

  evidence(mode, speed) {
    const n = this.samples.length;
    if (n < 20) { this.current = { warming: true, n }; return null; }
    const med = median(this.samples.map((s) => s.resid));
    const basePrior = this.samples.reduce((a, s) => a + s.prior, 0) / n;
    const r = this.ema - med; // >0 rougher or firmer than your usual; <0 damped
    let position = basePrior - 2.2 * r;
    let note = r < -0.25 ? 'Damped: softer than usual' : r > 0.25 ? 'Harsher: firmer or rougher than usual' : 'About your usual';
    if (mode === 'bike') {
      const medSpeed = median(this.samples.map((s) => s.speed));
      if (speed < 0.5 * medSpeed && r < -0.15) { position += 0.5; note += ', and you slowed sharply'; }
    }
    position = Math.max(-0.5, Math.min(4.5, position));
    // Persistence: one bump means little, but ground that keeps feeling different should win.
    const dir = Math.abs(r) > 0.2 ? Math.sign(r) : 0;
    this.streak = dir !== 0 && dir === this.streakDir ? (this.streak || 0) + 1 : dir !== 0 ? 1 : 0;
    this.streakDir = dir;
    const baseW = mode === 'bike' ? 0.7 : 0.45;
    const ev = {
      position,
      sigma: mode === 'bike' ? 0.7 : 1.2,
      weight: Math.min(mode === 'bike' ? 0.95 : 0.75, baseW + 0.05 * this.streak),
      label: 'vibration',
      note,
      ratio: Math.exp(r),
    };
    this.current = ev;
    return ev;
  }
}

/** Fake vibration for desktop testing, driven by the "true" condition and roughness. */
export function simulatedRms({ truePosition, roughness, speed, mode }) {
  const damping = Math.exp(-0.45 * Math.max(0, truePosition)); // softer → more damped
  const base = mode === 'bike' ? (0.6 + speed) * 1.4 : 2.2;
  const rough = Math.exp(1.2 * (roughness - 0.5));
  const noise = Math.exp((Math.random() - 0.5) * 0.35);
  return base * rough * damping * noise;
}

function median(a) {
  const s = a.slice().sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
