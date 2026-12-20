// Waveform drawing, shared by the top card (how likely each ground type is) and the Trail ahead strip.
// Thin mirrored bars, like an audio waveform, with the ground colors blending into each other.

/** Deterministic 0..1 "noise" for a number (bars keep their shape as you move, like a track's waveform). */
export function hash(n) {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * Horizontal gradient through colored segments [{ x0, x1, color, alpha? }], each color holding across most of
 * its segment and blending into the next over up to `fade` px.
 */
export function segmentGradient(ctx, segs, w, fade = 10) {
  const g = ctx.createLinearGradient(0, 0, w, 0);
  let last = 0;
  const stop = (x, c) => { const p = Math.min(1, Math.max(last, x / w)); g.addColorStop(p, c); last = p; };
  if (!segs.length) { g.addColorStop(0, '#555'); g.addColorStop(1, '#555'); return g; }
  // Merge neighbours of the same color so each blend sits at a real change
  const m = [];
  for (const s of segs) {
    const l = m[m.length - 1];
    if (l && l.color === s.color && Math.abs(l.x1 - s.x0) < 1) l.x1 = s.x1; else m.push({ ...s });
  }
  for (const s of m) {
    const f = Math.min(fade, (s.x1 - s.x0) / 3);
    stop(s.x0 + f, s.color);
    stop(s.x1 - f, s.color);
  }
  return g;
}

/** Path of mirrored bars around midY. heights(x) gives the half-height at a bar's center x (0 = no bar). */
export function barsPath(ctx, w, midY, heights, { step = 3, width = 2, x0 = 0, x1 = w } = {}) {
  ctx.beginPath();
  for (let x = x0; x < x1; x += step) {
    const hh = heights(x + width / 2);
    if (!(hh > 0.4)) continue;
    const r = Math.min(width / 2, hh);
    // A bar with rounded ends
    ctx.roundRect ? ctx.roundRect(x, midY - hh, width, hh * 2, r) : ctx.rect(x, midY - hh, width, hh * 2);
  }
}

/**
 * Top card: the chance of each ground type as one flowing waveform across the six types.
 * dist / ghost: arrays of probabilities (ghost = the map's prediction before reports and vibration, drawn as an outline).
 */
export function drawDistWave(canvas, dist, colors, ghost = null) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const n = colors.length, mid = h / 2, maxH = h / 2 - 1;
  const cx = (i) => ((i + 0.5) / n) * w;
  // Smooth envelope through the six centers (cosine easing), tapering at the ends
  const env = (vals, x) => {
    const top = Math.max(0.0001, ...vals);
    const amp = vals.map((p) => 0.05 + 0.95 * Math.pow(p / top, 0.85) * (0.55 + 0.45 * top)); // the likeliest peaks; a sure answer peaks higher
    const t = (x / w) * n - 0.5;
    const i = Math.floor(t), f = t - i;
    const a = amp[Math.max(0, Math.min(n - 1, i))], b = amp[Math.max(0, Math.min(n - 1, i + 1))];
    let v = a + (b - a) * (1 - Math.cos(f * Math.PI)) / 2;
    const edge = Math.min(x, w - x) / (w / n / 2); // fade out at both ends
    if (edge < 1) v *= Math.sin((Math.max(0, edge) * Math.PI) / 2);
    return v;
  };
  const segs = colors.map((c, i) => ({ x0: (i / n) * w, x1: ((i + 1) / n) * w, color: c }));
  const grad = segmentGradient(ctx, segs, w, w / n / 2);

  // Soft glow of the envelope
  if (dist) {
    ctx.beginPath();
    ctx.moveTo(0, mid);
    for (let x = 0; x <= w; x += 2) ctx.lineTo(x, mid - env(dist, x) * maxH);
    for (let x = w; x >= 0; x -= 2) ctx.lineTo(x, mid + env(dist, x) * maxH);
    ctx.closePath();
    ctx.globalAlpha = 0.16;
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  // The bars
  const vals = dist || colors.map(() => 0);
  barsPath(ctx, w, mid, (x) => env(vals, x) * maxH * (0.72 + 0.28 * hash(Math.round(x))), { step: 3, width: 2 });
  ctx.fillStyle = dist ? grad : 'rgba(255,255,255,0.12)';
  ctx.fill();
  // Prediction before your reports / vibration: a thin outline
  if (ghost) {
    ctx.beginPath();
    for (let x = 0; x <= w; x += 2) { const y = mid - env(ghost, x) * maxH; x ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.setLineDash([]);
  }
  // Center line
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  ctx.fillRect(0, mid - 0.5, w, 1);
}
