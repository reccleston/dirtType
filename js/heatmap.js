// Time × distance heatmap. Each column is a stretch of the route, each row an hour.
// It shows when and where conditions change, such as a bridge or shaded climb that ices over
// overnight and clears by mid-morning. The white line is you: where you'd be at each hour
// if you leave at the chosen time.

import { ICE_KINDS, fmtHour } from './roadwx.js';
import { fmtDist } from './geo.js';
import { niceStep, drawIceStripes } from './strip.js';

const LABEL_W = 38;
const TOP = 4;
const BOTTOM = 16;

export function cellColor(cell) {
  return cell.summary.level.color;
}

export function drawHeatmap(canvas, { chunks, departRow = 0, hover = null }) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return; // hidden: drawn when shown
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) { canvas.width = w * dpr; canvas.height = h * dpr; }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (!chunks.length || !chunks[0].timeline) return;

  const hours = chunks[0].timeline.length;
  const total = chunks[chunks.length - 1].d1;
  const gw = w - LABEL_W, gh = h - TOP - BOTTOM;
  const rowH = gh / hours;
  const x = (d) => LABEL_W + (d / total) * gw;
  const y = (r) => TOP + r * rowH;

  // Cells
  for (const c of chunks) {
    const x0 = x(c.d0), x1 = x(c.d1);
    c.timeline.forEach((cell, r) => {
      ctx.globalAlpha = 0.45 + 0.55 * cell.summary.confidence;
      ctx.fillStyle = cellColor(cell);
      ctx.fillRect(x0, y(r), Math.max(1, x1 - x0 + 0.6), rowH + 0.6);
    });
  }
  ctx.globalAlpha = 1;
  // Ice flag on top: merge runs of icy columns per row so stripes stay continuous
  for (let r = 0; r < hours; r++) {
    let runStart = null, runRisk = 0;
    const flush = (end) => { if (runStart != null) drawIceStripes(ctx, x(runStart), y(r), x(end) - x(runStart), rowH, runRisk); runStart = null; runRisk = 0; };
    for (const c of chunks) {
      const hz = c.timeline[r].hazard?.risk ?? 0;
      if (hz >= 0.3) { if (runStart == null) runStart = c.d0; runRisk = Math.max(runRisk, hz); }
      else flush(c.d0);
    }
    flush(total);
  }

  // Hour labels, with night hours marked
  ctx.font = '10px system-ui, sans-serif';
  ctx.textAlign = 'right';
  const tl = chunks[0].timeline;
  tl.forEach((cell, r) => {
    if (cell.night) { ctx.fillStyle = 'rgba(120,140,200,0.18)'; ctx.fillRect(0, y(r), LABEL_W - 3, rowH + 0.5); }
    const every = rowH < 9 ? 3 : 2;
    if (r % every === 0) {
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.fillText(fmtHour(cell.t), LABEL_W - 5, y(r) + rowH / 2 + 3.5);
    }
  });

  // Departure row
  ctx.strokeStyle = 'rgba(255,255,255,0.9)';
  ctx.lineWidth = 1;
  ctx.strokeRect(LABEL_W - 0.5, y(departRow) + 0.5, gw, rowH - 1);

  // You: leave at departRow, move along at the route's pace
  ctx.beginPath();
  let started = false;
  for (const c of chunks) {
    const r = departRow + (c.eta ?? 0) / 3600;
    if (r > hours) break;
    const px = x((c.d0 + c.d1) / 2), py = y(r) + rowH / 2;
    started ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
    started = true;
  }
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 2.5;
  ctx.shadowColor = 'rgba(0,0,0,0.8)'; ctx.shadowBlur = 3;
  ctx.stroke();
  ctx.shadowBlur = 0;

  // Hover crosshair
  if (hover) {
    ctx.strokeStyle = 'rgba(255,255,255,0.8)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x(hover.c.d0) - 0.5, y(hover.row) - 0.5, Math.max(2, x(hover.c.d1) - x(hover.c.d0)) + 1, rowH + 1);
  }

  // Distance ticks
  ctx.fillStyle = 'rgba(255,255,255,0.6)';
  ctx.textAlign = 'center';
  const step = niceStep(total / 5);
  for (let d = step; d < total - step * 0.3; d += step) ctx.fillText(fmtDist(d), x(d), h - 3);
  ctx.textAlign = 'left'; ctx.fillText('A', LABEL_W, h - 3);
  ctx.textAlign = 'right'; ctx.fillText('B', w - 1, h - 3);
}

/** Which chunk and hour row is under canvas (x, y)? */
export function heatmapHit(canvas, ex, ey, chunks) {
  if (!chunks.length || !chunks[0].timeline) return null;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const hours = chunks[0].timeline.length;
  const total = chunks[chunks.length - 1].d1;
  const row = Math.floor(((ey - TOP) / (h - TOP - BOTTOM)) * hours);
  if (row < 0 || row >= hours) return null;
  if (ex < LABEL_W) return { row, c: null };
  const d = ((ex - LABEL_W) / (w - LABEL_W)) * total;
  const c = chunks.find((k) => k.d1 >= d) || chunks[chunks.length - 1];
  return { row, c, cell: c.timeline[row] };
}
