// The terrain strip: a horizontal band from what you just rode (left) to what's ahead (right).
// Color shows the condition, its height shows confidence, and a line shows the elevation profile.

import { fmtDist } from './geo.js';

const BEHIND = 300; // meters of history shown

/** Distance (m) under canvas x, for hover lookups */
export function stripDistanceAt(canvas, x, { chunks = [], behind = BEHIND }) {
  const ahead = chunks.length ? chunks[chunks.length - 1].d1 : 2000;
  const span = behind + Math.max(ahead, behind ? 500 : 1);
  return (x / canvas.clientWidth) * span - behind;
}

/** Ice flag: pale blue diagonal stripes over whatever the ground color is. Stronger = more likely. */
export function drawIceStripes(ctx, x, y, w, h, risk) {
  if (!(risk >= 0.3) || w <= 0) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.strokeStyle = `rgba(190,225,255,${0.55 + 0.45 * Math.min(1, risk)})`;
  ctx.lineWidth = 2;
  ctx.beginPath();
  const gap = 6;
  // Lines where x + y is a multiple of gap, so stripes continue across neighbouring cells and rows
  for (let k = Math.floor((x + y) / gap); k * gap <= x + w + y + h; k++) {
    const c = k * gap;
    ctx.moveTo(c - y - h, y + h); ctx.lineTo(c - y, y);
  }
  ctx.stroke();
  ctx.restore();
}

export function drawStrip(canvas, { chunks = [], history = [], traveled = 0, behind = BEHIND, summaryOf = (c) => c.summary, marker = null }) {
  const BEHIND = behind;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) { canvas.width = w * dpr; canvas.height = h * dpr; }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const ahead = chunks.length ? chunks[chunks.length - 1].d1 : 2000;
  const span = BEHIND + Math.max(ahead, BEHIND ? 500 : 1);
  const x = (d) => ((d + BEHIND) / span) * w;
  const top = 14, bandH = h - top - 18;

  // Background
  ctx.fillStyle = 'rgba(255,255,255,0.04)';
  ctx.fillRect(0, top, w, bandH);

  // Behind: what was observed (fused estimate) at each point you passed
  for (let i = 1; i < history.length; i++) {
    const a = history[i - 1], b = history[i];
    const da = a.traveled - traveled, db = b.traveled - traveled;
    if (db < -BEHIND) continue;
    drawBand(ctx, x(Math.max(-BEHIND, da)), x(db), top, bandH, b.color, b.confidence, 0.85);
    drawIceStripes(ctx, x(Math.max(-BEHIND, da)), top, x(db) - x(Math.max(-BEHIND, da)) + 0.5, bandH, b.hazard);
  }

  // Ahead: predicted
  for (const c of chunks) {
    const s = summaryOf(c);
    drawBand(ctx, x(c.d0), x(c.d1), top, bandH, s.level.color, s.confidence, c.guess ? 0.6 : 1); // a likely path draws lighter
    drawIceStripes(ctx, x(c.d0), top, x(c.d1) - x(c.d0) + 0.5, bandH, s.hazard?.risk);
  }

  // Elevation profile
  const eles = chunks.map((c) => c.ele).filter((e) => e != null);
  if (eles.length > 1) {
    const lo = Math.min(...eles), hi = Math.max(...eles), rng = Math.max(15, hi - lo);
    ctx.beginPath();
    let started = false;
    for (const c of chunks) {
      if (c.ele == null) continue;
      const px = x((c.d0 + c.d1) / 2), py = top + bandH - 4 - ((c.ele - lo) / rng) * (bandH - 10);
      started ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
      started = true;
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.7)';
    ctx.font = '10px system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(`${Math.round(hi - lo)} m relief`, w - 4, top + 11);
  }

  // Hover marker
  if (marker != null) {
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.fillRect(x(marker) - 1, top, 2, bandH);
  }

  // You
  if (BEHIND > 0) {
  ctx.fillStyle = '#fff';
  ctx.fillRect(x(0) - 1.5, top - 4, 3, bandH + 8);
  ctx.beginPath();
  ctx.moveTo(x(0) - 6, top - 10); ctx.lineTo(x(0) + 6, top - 10); ctx.lineTo(x(0), top - 3); ctx.fill();
  }

  // Ticks
  ctx.fillStyle = 'rgba(255,255,255,0.6)';
  ctx.font = '10px system-ui, sans-serif';
  ctx.textAlign = 'center';
  const step = niceStep(ahead / 5);
  for (let d = step; d < ahead - step * 0.3; d += step) {
    ctx.fillRect(x(d), top + bandH, 1, 4);
    ctx.fillText(fmtDist(d), x(d), h - 3);
  }
  ctx.textAlign = 'left';
  ctx.fillText(BEHIND ? 'behind' : 'A', 2, h - 3);
  if (!BEHIND) { ctx.textAlign = 'right'; ctx.fillText('B', w - 2, h - 3); }
}

export function niceStep(raw) {
  const steps = [100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 25000, 50000, 100000];
  return steps.find((s) => s >= raw) || 100000;
}

function drawBand(ctx, x0, x1, top, bandH, color, confidence, alpha) {
  // Low confidence draws as a shorter, faded band.
  const hgt = bandH * (0.45 + 0.55 * Math.min(1, confidence));
  ctx.globalAlpha = alpha * (0.55 + 0.45 * confidence);
  ctx.fillStyle = color;
  ctx.fillRect(x0, top + (bandH - hgt), Math.max(1, x1 - x0 + 0.5), hgt);
  ctx.globalAlpha = 1;
}
