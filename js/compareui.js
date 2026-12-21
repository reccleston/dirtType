// "This route over time": your saved rides of one route, one bar per day, lined up along the ride that's open.
// Drag across the bars to read every day's ground at one spot.

import { ALL, ICE } from './model.js';
import { fmtDist } from './geo.js';
import { drawIceStripes } from './strip.js';
import { STEP, changedMost } from './compare.js';
import { dayText } from './journal.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const BAR = 22, DOT = 5; // pixels

const ground = (best, ice) => `<b style="color:${ALL[best].color}">⬤</b> <b>${ALL[best].label}</b>${ice ? ' ❄︎' : ''}`;
/** "Fri, Nov 12", with the year when it isn't this one, and the time when two rides share the day */
function dayLabel(t, rides) {
  const d = new Date(t), same = rides.filter((r) => new Date(r.t0).toDateString() === d.toDateString()).length > 1;
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) })
    + (same ? `, ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : '');
}

/** onOpen(id, d): open that ride, d meters along it (null: that ride didn't pass the chosen spot) */
export function initCompare({ onOpen }) {
  const sheet = $('compareSheet'), rows = $('cmpRows'), slider = $('cmpWhere'); // the slider: the same choice by arrow keys
  let data = null, at = 0, openId = null; // at: the chosen spot's index

  function draw() {
    const n = data.ref.length;
    rows.querySelectorAll('canvas').forEach((canvas, k) => {
      const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight, ride = data.rides[k];
      if (!w) return;
      canvas.width = w * dpr; canvas.height = h * dpr;
      const ctx = canvas.getContext('2d'), x = (i) => (i / n) * w, top = (h - BAR) / 2;
      ctx.scale(dpr, dpr);
      for (let i = 0; i < n;) { // one block per change of ground
        const p = ride.spots[i];
        let j = i + 1;
        while (j < n && ride.spots[j]?.best === p?.best && ride.spots[j]?.ice === p?.ice) j++;
        if (p) {
          ctx.fillStyle = ALL[p.best].color; ctx.fillRect(x(i), top, x(j) - x(i), BAR);
          if (p.ice) drawIceStripes(ctx, x(i), top, x(j) - x(i), BAR, 1);
        } else { ctx.fillStyle = '#2a2e33'; ctx.fillRect(x(i), top + BAR / 2 - 1, x(j) - x(i), 2); } // not ridden that day
        i = j;
      }
      for (const s of ride.said) {
        ctx.beginPath(); ctx.arc(Math.max(DOT + 2, Math.min(w - DOT - 2, x(s.mid + 0.5))), h / 2, DOT, 0, 7);
        ctx.fillStyle = s.level != null ? ALL[s.level].color : ICE.color; ctx.fill();
        ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke();
      }
      const m = Math.max(1, Math.min(w - 1, x(at + 0.5)));
      ctx.fillStyle = '#000'; ctx.fillRect(m - 2, 0, 4, h);
      ctx.fillStyle = '#fff'; ctx.fillRect(m - 1, 0, 2, h);
    });
  }
  /** Choose a spot: every row says what was there */
  function choose(i) {
    at = Math.max(0, Math.min(data.ref.length - 1, i));
    const spot = data.ref[at], where = [fmtDist(spot.d), spot.name].filter(Boolean).join(' · ');
    slider.textContent = `At ${where}`;
    slider.setAttribute('aria-valuenow', at); slider.setAttribute('aria-valuetext', where);
    rows.querySelectorAll('.cmp-at').forEach((el, k) => {
      const ride = data.rides[k], p = ride.spots[at], said = ride.said.find((s) => s.at.includes(at));
      el.innerHTML = (p ? ground(p.best, p.ice) : '<span class="muted">not ridden</span>')
        + (said ? `<small>you said ${said.level != null ? ALL[said.level].label : 'Icy'}${said.level != null && said.icy ? ' ❄︎' : ''}</small>` : '');
    });
    draw();
  }

  /** found: from sameRoute(); id: the ride that's open; d: how far along it you are */
  function show(found, id, d) {
    data = found; openId = id;
    const change = changedMost(data), { rides } = data, name = (t) => dayLabel(t, rides);
    $('cmpChange').innerHTML = change
      ? `Changed most: <b>${esc([change.name, `${fmtDist(change.i0 * STEP)}–${fmtDist((change.i1 + 1) * STEP)}`].filter(Boolean).join(', '))}</b>. ${ground(change.dry.best)} on ${esc(name(change.dry.t0))}, ${ground(change.wet.best)} on ${esc(name(change.wet.t0))}.`
      : 'The ground was much the same each time.';
    slider.setAttribute('aria-valuemax', data.ref.length - 1);
    rows.innerHTML = rides.map((r) => `<div class="cmp-row${r.id === id ? ' on' : ''}"><div class="cmp-head">`
      + `<button type="button" data-id="${+r.id}"${r.id === id ? ' aria-current="true"' : ''}><b>${esc(name(r.t0))}</b><small>${esc(r.id === id ? 'Open now' : 'Open ›')}</small></button><span class="cmp-at"></span></div>`
      + `<div class="muted">${esc(dayText(r.day))}</div><canvas></canvas></div>`).join('');
    $('cmpNote').textContent = `${data.more ? 'Your latest rides of this route. ' : ''}Each bar is the ground as recorded that day, from the start of the ride you have open. Dots are what you said yourself.`;
    if (!sheet.open) sheet.showModal();
    $('cmpBody').scrollTop = 0;
    choose(d > 0 || !change ? Math.floor(d / STEP) : (change.i0 + change.i1) >> 1);
  }

  const spotAt = (e, canvas) => { const b = canvas.getBoundingClientRect(); return Math.floor(((e.clientX - b.left) / b.width) * data.ref.length); };
  let drag = null;
  rows.addEventListener('pointerdown', (e) => {
    if (e.target.tagName !== 'CANVAS') return;
    drag = e.target; drag.setPointerCapture(e.pointerId); choose(spotAt(e, drag));
  });
  rows.addEventListener('pointermove', (e) => { if (drag) choose(spotAt(e, drag)); });
  for (const end of ['pointerup', 'pointercancel']) rows.addEventListener(end, () => { drag = null; });
  slider.addEventListener('keydown', (e) => {
    const by = { ArrowLeft: -1, ArrowRight: 1, Home: -1e6, End: 1e6 }[e.key];
    if (!by) return;
    e.preventDefault(); choose(at + by);
  });
  rows.addEventListener('click', (e) => {
    const b = e.target.closest('[data-id]');
    if (!b) return;
    const ride = data.rides.find((r) => r.id === +b.dataset.id);
    sheet.close();
    onOpen(ride.id, ride.id === openId ? data.ref[at].d : ride.spots[at]?.d ?? null);
  });
  window.addEventListener('resize', () => { if (sheet.open) draw(); });
  return { show };
}
