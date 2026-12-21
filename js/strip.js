// The terrain strip: a waveform from what you just rode (left) to what's ahead (right).
// Color shows the condition (blending into the next), bar height shows confidence, rough ground looks more
// jagged, and a line shows the elevation profile. The bars' texture is tied to distance, so it scrolls as you ride.

import { fmtDist } from './geo.js';
import { hash, segmentGradient, barsPath } from './wave.js';

const BEHIND = 300; // meters of history shown

/** Distance (m) under canvas x, for hover lookups */
export function stripDistanceAt(canvas, x, { chunks = [], behind = BEHIND }) {
  const ahead = chunks.length ? chunks[chunks.length - 1].d1 : 2000;
  const span = behind + Math.max(ahead, behind ? 500 : 1);
  return (x / canvas.clientWidth) * span - behind;
}

/**
 * Elevation (m) at distance d along the chunks, from the chunk midpoints (each chunk's ele is at its middle).
 * Past the first or last midpoint it carries the slope on for up to half a chunk, i.e. to the chunk's edge.
 */
export function eleAlong(chunks, d) {
  const pts = chunks.filter((c) => c.ele != null).map((c) => [(c.d0 + c.d1) / 2, c.ele]);
  if (!pts.length || d == null) return null;
  if (pts.length === 1) return pts[0][1];
  let i = pts.findIndex((q) => q[0] >= d);
  if (i === -1) i = pts.length - 1; else if (i === 0) i = 1;
  const [d0, e0] = pts[i - 1], [d1, e1] = pts[i];
  const t = Math.max(-0.5, Math.min(1.5, (d - d0) / (d1 - d0 || 1)));
  return e0 + t * (e1 - e0);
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

export function drawStrip(canvas, { chunks = [], history = [], traveled = 0, behind = BEHIND, summaryOf = (c) => c.summary, marker = null, here = null }) {
  const BEHIND = behind;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return; // hidden (e.g. the route panel is closed): nothing to draw, and no zero-width gradient
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) { canvas.width = w * dpr; canvas.height = h * dpr; }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const ahead = chunks.length ? chunks[chunks.length - 1].d1 : 2000;
  const span = BEHIND + Math.max(ahead, BEHIND ? 500 : 1);
  const x = (d) => ((d + BEHIND) / span) * w;
  const top = 14, bandH = h - top - 18;

  // Segments to draw: behind (what was observed at each point you passed), then ahead (predicted)
  const segs = [];
  for (let i = 1; i < history.length; i++) {
    const a = history[i - 1], b = history[i];
    const da = a.traveled - traveled, db = b.traveled - traveled;
    if (db < -BEHIND) continue;
    segs.push({ x0: x(Math.max(-BEHIND, da)), x1: x(db), color: b.color, conf: b.confidence, rough: 0.35, ice: b.hazard, alpha: 0.8 });
  }
  for (const c of chunks) {
    const s = summaryOf(c);
    segs.push({ x0: x(c.d0), x1: x(c.d1), color: s.level.color, conf: s.confidence, rough: c.surface?.roughness ?? 0.4, ice: s.hazard?.risk, alpha: c.guess ? 0.55 : 1 }); // a likely path draws lighter
  }
  const mid = top + bandH / 2, maxH = bandH / 2;
  // Center line (the "track")
  ctx.fillStyle = 'rgba(255,255,255,0.07)';
  ctx.fillRect(0, mid - 0.5, w, 1);
  if (segs.length) {
    const grad = segmentGradient(ctx, segs, w, 8);
    let k = 0;
    const at = (px) => { while (k < segs.length - 1 && px >= segs[k].x1) k++; while (k > 0 && px < segs[k].x0) k--; return segs[k]; };
    const height = (px) => {
      const g = at(px);
      if (!g || px < g.x0 - 1 || px > g.x1 + 1) return 0;
      const dAbs = ((px / w) * span - BEHIND) + traveled; // distance along the whole ride: the texture moves with you
      const jag = 1 - (0.25 + 0.6 * g.rough) * hash(Math.round(dAbs / Math.max(4, span / w * 3)));
      return maxH * (0.38 + 0.62 * Math.min(1, g.conf)) * Math.max(0.25, jag);
    };
    // Faded parts (behind, a guessed path) and solid parts in two passes, so each gets its own opacity
    for (const alpha of [...new Set(segs.map((g) => g.alpha))]) {
      k = 0;
      barsPath(ctx, w, mid, (px) => (at(px)?.alpha === alpha ? height(px) : 0), { step: 3, width: 2 });
      ctx.globalAlpha = alpha;
      ctx.fillStyle = grad;
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    // Ice: stripes over the icy parts of the waveform
    for (const g of segs) if (g.ice >= 0.3) drawIceStripes(ctx, g.x0, top + 2, g.x1 - g.x0 + 0.5, bandH - 4, g.ice);
  }

  // Elevation profile
  const eles = chunks.map((c) => c.ele).filter((e) => e != null);
  if (eles.length > 1) {
    const lo = Math.min(...eles), hi = Math.max(...eles), rng = Math.max(15, hi - lo);
    const yOf = (e) => top + bandH - 4 - ((Math.max(lo, Math.min(hi, e)) - lo) / rng) * (bandH - 10);
    // A smooth curve through the chunk midpoints
    const pts = chunks.filter((c) => c.ele != null).map((c) => [x((c.d0 + c.d1) / 2), yOf(c.ele)]);
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
      ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
    }
    ctx.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.lineWidth = 1.4;
    ctx.shadowColor = 'rgba(0,0,0,0.7)'; ctx.shadowBlur = 3;
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    ctx.font = '10px system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(`${Math.round(hi - lo)} m relief`, w - 4, top + 11);
    // You (or the point in focus) on the profile: the elevation shown in the strip's header
    if (here?.ele != null && here.d != null) {
      ctx.beginPath();
      ctx.arc(x(here.d), yOf(here.ele), 4, 0, Math.PI * 2);
      ctx.fillStyle = '#fff';
      ctx.strokeStyle = 'rgba(0,0,0,0.75)';
      ctx.lineWidth = 1.5;
      ctx.fill();
      ctx.stroke();
    }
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
