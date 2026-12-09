// A→B panel: pick two points anywhere, get a route, and see how the terrain changes along it
// and over the next 24 hours.

import { planRoute, gpxRoute, PROFILES } from './route.js';
import { assessPath, evaluate } from './assess.js';
import { ensureArea } from './osm.js';
import { attachSearch } from './search.js';
import { drawStrip, stripDistanceAt } from './strip.js';
import { drawHeatmap, heatmapHit, cellColor } from './heatmap.js';
import { ALL, ROAD_INDEX, ICE, hasHazard } from './model.js';
import { ICE_KINDS, riskWindows, fmtWindow, fmtHour } from './roadwx.js';
import { fmtDist } from './geo.js';

const $ = (id) => document.getElementById(id);
const HOURS = 24;

export function initRoutePanel({ map, toast, mapMsg, getBias, getMyPosition, popupHtml, onShow, onRoute }) {
  const st = { gpx: null, A: null, B: null, markers: {}, picking: null, res: null, departRow: 0, hoverD: null, hoverCell: null, ctrl: null };
  const layer = L.layerGroup().addTo(map);
  let hoverMarker = null;

  // Profile choices
  $('rpProfile').innerHTML = Object.entries(PROFILES).map(([k, p]) => `<option value="${k}">${p.label}</option>`).join('');
  $('rpProfile').value = localStorage.getItem('dirttype:profile') || 'mtb';
  $('rpProfile').onchange = () => localStorage.setItem('dirttype:profile', $('rpProfile').value);

  attachSearch($('inA'), $('resA'), { onPick: (p) => setPoint('A', p), getBias });
  attachSearch($('inB'), $('resB'), { onPick: (p) => setPoint('B', p), getBias });

  function pinIcon(letter) {
    return L.divIcon({ className: '', iconSize: [28, 36], iconAnchor: [14, 34],
      html: `<div class="ab-pin ab-pin-${letter.toLowerCase()}"><span>${letter}</span></div>` });
  }

  function setPoint(which, place, { silent = false } = {}) {
    if (st.gpx) { st.gpx = null; $('rpTitle').textContent = 'A → B terrain'; $(which === 'A' ? 'inB' : 'inA').value = ''; } // picking A or B leaves the GPX route
    st[which] = place;
    $(which === 'A' ? 'inA' : 'inB').value = place.name;
    if (st.markers[which]) st.markers[which].setLatLng([place.lat, place.lon]);
    else {
      st.markers[which] = L.marker([place.lat, place.lon], { icon: pinIcon(which), draggable: true, zIndexOffset: 900 }).addTo(map);
      st.markers[which].on('dragend', (e) => {
        const ll = e.target.getLatLng();
        setPoint(which, { lat: ll.lat, lon: ll.lng, name: `Pin ${ll.lat.toFixed(4)}, ${ll.lng.toFixed(4)}` }, { silent: true });
        if (st.A && st.B) analyze();
      });
    }
    if (silent) return;
    if (st.A && st.B) {
      map.fitBounds(L.latLngBounds([[st.A.lat, st.A.lon], [st.B.lat, st.B.lon]]), { padding: [40, 40], maxZoom: 15 });
    } else if (place.bbox) map.fitBounds(place.bbox, { maxZoom: 15 });
    else map.setView([place.lat, place.lon], Math.max(map.getZoom(), 13));
  }

  // Pick on map
  for (const w of ['A', 'B']) {
    $(`pick${w}`).onclick = () => {
      st.picking = w;
      mapMsg(`Tap the map to set ${w === 'A' ? 'the start (A)' : 'the end (B)'}`);
      if (window.innerWidth < 900) $('routePanel').classList.add('peek');
    };
  }
  $('meA').onclick = () => {
    const p = getMyPosition();
    if (!p) { toast('No GPS position yet. Start GPS, or search instead'); return; }
    setPoint('A', { lat: p.lat, lon: p.lon, name: 'My location' });
  };
  $('swapAB').onclick = () => {
    const a = st.A, b = st.B;
    if (b) setPoint('A', b, { silent: true });
    if (a) setPoint('B', a, { silent: true });
    if (st.res) analyze();
  };

  function handleMapClick(p) {
    if (!st.picking) return false;
    const w = st.picking;
    st.picking = null;
    mapMsg(null);
    $('routePanel').classList.remove('peek');
    setPoint(w, { lat: p.lat, lon: p.lon, name: `Pin ${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}` }, { silent: true });
    return true;
  }

  // Departure time
  const localIso = (t) => new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  $('rpDepart').value = localIso(Math.ceil(Date.now() / 3600e3) * 3600e3);
  $('rpDepart').max = localIso(Date.now() + 2 * 864e5);
  $('rpDepart').min = localIso(Date.now() - 80 * 864e5);

  $('rpGo').onclick = () => analyze();

  async function analyze() {
    if (!st.gpx && (!st.A || !st.B)) { toast('Set both A and B first'); return; }
    st.ctrl?.abort();
    st.ctrl = new AbortController();
    const profile = $('rpProfile').value;
    const depart = $('rpDepart').value ? new Date($('rpDepart').value).getTime() : Date.now();
    const start = Math.floor(depart / 3600e3) * 3600e3;
    const asOf = depart < Date.now() - 5 * 864e5 ? new Date(depart) : null;
    status(st.gpx ? 'Loading the trail map along the route…' : 'Finding a route…');
    $('rpResults').classList.add('hidden');
    $('rpGo').disabled = true;
    try {
      let route;
      if (st.gpx) {
        route = gpxRoute(st.gpx.name, st.gpx.points, profile);
        // Trail map along the whole route, one ~3 km tile area at a time
        const step = Math.max(1, Math.floor(route.points.length / Math.max(1, Math.ceil(route.length / 2500))));
        const todo = [];
        for (let i = 0; i < route.points.length; i += step) todo.push(route.points[i]);
        todo.push(route.points[route.points.length - 1]);
        let done = 0;
        await Promise.all(todo.map((p) => ensureArea(p, 1500).catch(() => {}).then(() => status(`Loading the trail map along the route… ${++done}/${todo.length}`))));
        if (st.ctrl.signal.aborted) return;
      } else route = await planRoute(st.A, st.B, profile, st.ctrl.signal);
      if (route.length > 400000) throw new Error('That route is over 400 km. Try two closer points');
      layer.clearLayers();
      L.polyline(route.points.map((p) => [p.lat, p.lon]), { color: '#fff', weight: 4, opacity: 0.5, dashArray: '6 6' }).addTo(layer);
      if (profile === 'line' && route.length < 15000) {
        status('Loading trail map along the line…');
        const mid = { lat: (st.A.lat + st.B.lat) / 2, lon: (st.A.lon + st.B.lon) / 2 };
        await ensureArea(mid, route.length / 2 + 300).catch(() => {});
      }
      const chunk = Math.max(50, Math.ceil(route.length / 200 / 10) * 10);
      status(`Checking ${Math.ceil(route.length / chunk)} stretches…`);
      const chunks = await assessPath(route, {
        time: depart, asOf, chunk, tagsAt: route.tagsAt, etaAt: route.etaAt,
        hours: HOURS, timelineStart: start, onProgress: status, mode: profile === 'hike' ? 'hike' : 'bike', soilWait: Infinity,
      });
      st.res = { route, chunks, start, depart, profile };
      onRoute?.(route, st.gpx?.name);
      st.departRow = Math.round((depart - start) / 3600e3);
      const noWx = chunks.filter((c) => !c.wxSeries).reduce((s, c) => s + (c.d1 - c.d0), 0);
      status(noWx > 0
        ? `⚠︎ No weather data for ${fmtDist(noWx)} of this route (the weather service may be busy), so those parts ignore rain, frost and ice. Try Analyze again in a minute.`
        : '');
      $('rpResults').classList.remove('hidden');
      render();
      map.fitBounds(L.latLngBounds(route.points.map((p) => [p.lat, p.lon])), { padding: [30, 30] });
    } catch (e) {
      if (e.name === 'AbortError') return;
      console.error(e);
      status('⚠︎ ' + (e.message || 'Something went wrong'));
    } finally {
      $('rpGo').disabled = false;
    }
  }

  function status(msg) {
    $('rpStatus').textContent = msg || '';
    $('rpStatus').classList.toggle('hidden', !msg);
  }

  /** Conditions you'd actually meet, leaving at the chosen hour */
  function tripAt(c) {
    const t = st.res.start + st.departRow * 3600e3 + (c.eta || 0) * 1000;
    if (!c.trip || c.trip.time !== t) c.trip = evaluate(c, t);
    return c.trip;
  }

  function render() {
    const { route, chunks } = st.res;
    const departT = st.res.start + st.departRow * 3600e3;
    chunks.forEach(tripAt);

    // Summary
    const arrive = departT + route.duration * 1000;
    const w = ALL[worstIdx(chunks)];
    const icyTrip = chunks.some((c) => hasHazard(c.trip.summary.hazard));
    $('rpSummary').innerHTML =
      `<div><b>${fmtDist(route.length)}</b>${route.ascent != null ? ` · ↑ ${Math.round(route.ascent)} m` : ''} · ~${fmtDur(route.duration)} · ${route.profileLabel}</div>` +
      `<div class="muted">Leave ${fmtTime(departT)} → arrive ~${fmtTime(arrive)} · worst: <b style="color:${w.color}">${w.label}</b>` +
      `${icyTrip ? ' <b class="ice-inline">❄︎ + ice</b>' : ''}</div>`;

    // Breakdown by condition (along the trip)
    const byLevel = new Array(ALL.length).fill(0);
    for (const c of chunks) byLevel[c.trip.summary.best] += c.d1 - c.d0;
    const total = route.length;
    const iceM = chunks.filter((c) => hasHazard(c.trip.summary.hazard)).reduce((s, c) => s + (c.d1 - c.d0), 0);
    $('rpBreakdown').innerHTML =
      `<div class="bd-bar">${byLevel.map((m, i) => m > 0 ? `<i style="width:${(m / total) * 100}%;background:${ALL[i].color}" title="${ALL[i].label}"></i>` : '').join('')}</div>` +
      `<div class="bd-legend">${byLevel.map((m, i) => m > 0 ? `<span><i style="background:${ALL[i].color}"></i>${ALL[i].label} ${fmtDist(m)} (${Math.round((m / total) * 100)}%)</span>` : '').join('')}` +
      (iceM > 0 ? `<span><i class="ice-swatch"></i>❄︎ icy on your trip: ${fmtDist(iceM)}</span>` : '') + '</div>';

    renderIce(departT);
    drawRouteOnMap();
    redrawCanvases();
    renderSegments();
  }

  function renderIce(departT) {
    const { chunks } = st.res;
    const el = $('rpIce');
    const risky = [];
    let coldest = null;
    for (const c of chunks) {
      const tl = c.timeline.map((h) => ({ ...h.hazard, ts: h.ice?.ts ?? 99, t: h.t }));
      const wins = riskWindows(tl, 0.3);
      const minTs = Math.min(...tl.map((h) => h.ts));
      if (!coldest || minTs < coldest.ts) coldest = { c, ts: minTs, t: tl.find((h) => h.ts === minTs)?.t };
      if (wins.length) risky.push({ c, wins, peak: Math.max(...wins.map((w) => w.peak)) });
    }
    if (!risky.length) {
      if (coldest && coldest.ts < 4) {
        el.innerHTML = `<b>No ice expected in the next 24 h.</b> Coldest surface ≈ ${coldest.ts.toFixed(1)} °C at ${fmtDist(coldest.c.d0)} around ${fmtHour(coldest.t)}.`;
        el.className = 'ice-card ok';
      } else { el.className = 'ice-card hidden'; el.innerHTML = ''; }
      return;
    }
    const iceLen = risky.reduce((s, r) => s + (r.c.d1 - r.c.d0), 0);
    // Overall window: earliest start to latest end
    const allWins = risky.flatMap((r) => r.wins);
    const first = Math.min(...allWins.map((w) => w.start)), last = Math.max(...allWins.map((w) => w.end));
    // Worst spots, merging neighbours
    const spots = [];
    for (const r of risky.sort((a, b) => a.c.d0 - b.c.d0)) {
      const prev = spots[spots.length - 1];
      if (prev && r.c.d0 - prev.d1 < 1) { prev.d1 = r.c.d1; if (r.peak > prev.peak) Object.assign(prev, { peak: r.peak, r }); }
      else spots.push({ d0: r.c.d0, d1: r.c.d1, peak: r.peak, r });
    }
    spots.sort((a, b) => b.peak - a.peak);
    // On your trip
    const onTrip = chunks.filter((c) => hasHazard(c.trip.summary.hazard));
    const tripLen = onTrip.reduce((s, c) => s + (c.d1 - c.d0), 0);

    el.className = 'ice-card';
    el.innerHTML =
      `<b>❄︎ Ice or frozen ground on ${fmtDist(iceLen)} of this route</b> ` +
      (last - first >= 22 * 3600e3 ? 'for most of the next 24 h.' : `in the next 24 h, between ${fmtHour(first)} and ${fmtHour(last)}.`) +
      `<ul>${spots.slice(0, 4).map((s) => {
        const w = s.r.wins.reduce((a, b) => (b.peak > a.peak ? b : a));
        const why = s.r.c.timeline.find((h) => h.hazard?.kind === w.kind)?.hazard.why.filter((x) => !/^Surface/.test(x)).join(', ');
        const allDay = s.r.wins.length === 1 && w.end - w.start >= 23 * 3600e3;
        return `<li><a href="#" data-d="${s.d0}">${fmtDist(s.d0)}–${fmtDist(s.d1)}</a> on ${esc(s.r.c.surface.paved ? 'road' : s.r.c.surface.label.toLowerCase())}: ${(ICE_KINDS[w.kind]?.label || 'ice').toLowerCase()} ${allDay ? 'all day' : s.r.wins.map(fmtWindow).join(', ')}${why ? ` <span class="muted">(${why})</span>` : ''}</li>`;
      }).join('')}</ul>` +
      (tripLen > 0
        ? `<div class="warn">Leaving ${fmtTime(departT)}, you'd cross ${fmtDist(tripLen)} with ice risk, first at ${fmtDist(onTrip[0].d0)} around ${fmtTime(departT + onTrip[0].eta * 1000)}.</div>`
        : `<div class="good">Leaving ${fmtTime(departT)}, you'd miss the icy hours.</div>`);
    el.querySelectorAll('a[data-d]').forEach((a) => a.onclick = (e) => { e.preventDefault(); focusAt(+a.dataset.d); });
  }

  function drawRouteOnMap() {
    layer.clearLayers();
    for (const c of st.res.chunks) {
      const ll = c.points.map((p) => [p.lat, p.lon]);
      L.polyline(ll, { color: '#000', weight: 9, opacity: 0.35 }).addTo(layer);
      const pop = () => popupHtml({ ...c, ...c.trip }) + `<br><small>Reached ~${fmtTime(c.trip.time)}</small>`;
      L.polyline(ll, { color: c.trip.summary.level.color, weight: 5, opacity: 0.95 }).bindPopup(pop).addTo(layer);
      if (hasHazard(c.trip.summary.hazard)) {
        L.polyline(ll, { color: ICE.color, weight: 4, opacity: 1, dashArray: '1 8', lineCap: 'round' }).bindPopup(pop).addTo(layer);
      }
    }
  }

  function redrawCanvases() {
    if (!st.res) return;
    drawStrip($('rpStrip'), { chunks: st.res.chunks, behind: 0, summaryOf: (c) => c.trip.summary, marker: st.hoverD });
    drawHeatmap($('rpHeat'), { chunks: st.res.chunks, departRow: st.departRow, hover: st.hoverCell });
    $('rpStripMeta').textContent = `leaving ${fmtTime(st.res.start + st.departRow * 3600e3)}`;
  }

  function renderSegments() {
    const segs = [];
    for (const c of st.res.chunks) {
      const lvl = c.trip.summary.best, surf = c.surface.label, icy = hasHazard(c.trip.summary.hazard);
      const last = segs[segs.length - 1];
      if (last && last.lvl === lvl && last.surf === surf && last.icy === icy) { last.d1 = c.d1; if (!last.name && c.surface.name) last.name = c.surface.name; }
      else segs.push({ d0: c.d0, d1: c.d1, lvl, surf, icy, name: c.surface.name, c });
    }
    // Merge tiny slivers (< 2% of route) into neighbours so the list stays readable
    const min = st.res.route.length * 0.02;
    const merged = [];
    for (const s of segs) {
      const last = merged[merged.length - 1];
      if (last && s.d1 - s.d0 < min && last.lvl === s.lvl && last.icy === s.icy) last.d1 = s.d1;
      else merged.push({ ...s });
    }
    $('rpSegments').innerHTML = merged.slice(0, 60).map((s) =>
      `<li data-d="${s.d0}"><i style="background:${ALL[s.lvl].color}"></i><span class="seg-d">${fmtDist(s.d0)}–${fmtDist(s.d1)}</span>` +
      `<b>${ALL[s.lvl].label}</b>${s.icy ? ' <b class="ice-inline">❄︎ icy</b>' : ''} · ${esc(s.surf)}${s.name ? ` · ${esc(s.name)}` : ''}</li>`).join('') +
      (merged.length > 60 ? `<li class="muted">…and ${merged.length - 60} more</li>` : '');
    $('rpSegments').querySelectorAll('li[data-d]').forEach((li) => li.onclick = () => focusAt(+li.dataset.d));
  }

  function focusAt(d) {
    const c = st.res.chunks.find((k) => k.d1 >= d) || st.res.chunks[0];
    const m = c.points[Math.floor(c.points.length / 2)];
    map.setView([m.lat, m.lon], Math.max(map.getZoom(), 15));
    showHover(c, null);
  }

  function showHover(c, cell) {
    if (!c) { if (hoverMarker) { map.removeLayer(hoverMarker); hoverMarker = null; } $('rpHover').textContent = ''; return; }
    const m = c.points[Math.floor(c.points.length / 2)];
    if (!hoverMarker) hoverMarker = L.circleMarker([m.lat, m.lon], { radius: 8, color: '#fff', weight: 3, fillOpacity: 0.2 }).addTo(map);
    else hoverMarker.setLatLng([m.lat, m.lon]);
    const s = cell ? cell.summary : c.trip.summary;
    const t = cell ? cell.t : c.trip.time;
    const ice = cell ? cell.ice : c.trip.prior.ice;
    const hz = cell ? cell.hazard : c.trip.summary.hazard;
    const iceTxt = hasHazard(hz) ? ` · ❄︎ ${ICE_KINDS[hz.kind]?.label || 'Ice'} ${Math.round(hz.risk * 100)}%` : '';
    const ts = ice ? ` · surface ≈ ${ice.ts.toFixed(1)} °C` : '';
    $('rpHover').innerHTML = `<b>${fmtDist((c.d0 + c.d1) / 2)}</b> at ${fmtTime(t)}: <b style="color:${cell ? cellColor(cell) : s.level.color}">${s.level.label}</b> ${Math.round(s.confidence * 100)}%${iceTxt}${ts} · ${esc(c.surface.label)}${c.ele != null ? ` · ${Math.round(c.ele)} m` : ''}`;
  }

  // Hover and tap on the strip
  const strip = $('rpStrip');
  const onStrip = (ex) => {
    if (!st.res) return;
    const d = stripDistanceAt(strip, ex, { chunks: st.res.chunks, behind: 0 });
    const c = st.res.chunks.find((k) => k.d1 >= d) || st.res.chunks[st.res.chunks.length - 1];
    st.hoverD = (c.d0 + c.d1) / 2; st.hoverCell = null;
    showHover(c, null);
    redrawCanvases();
  };
  strip.addEventListener('pointermove', (e) => onStrip(e.offsetX));
  strip.addEventListener('pointerdown', (e) => onStrip(e.offsetX));

  // Hover and tap on the heatmap. Tapping picks the departure hour.
  const heat = $('rpHeat');
  heat.addEventListener('pointermove', (e) => {
    if (!st.res) return;
    const hit = heatmapHit(heat, e.offsetX, e.offsetY, st.res.chunks);
    if (!hit || !hit.c) return;
    st.hoverCell = hit; st.hoverD = (hit.c.d0 + hit.c.d1) / 2;
    showHover(hit.c, hit.cell);
    redrawCanvases();
  });
  heat.addEventListener('click', (e) => {
    if (!st.res) return;
    const hit = heatmapHit(heat, e.offsetX, e.offsetY, st.res.chunks);
    if (!hit) return;
    st.departRow = hit.row;
    $('rpDepart').value = localIso(st.res.start + hit.row * 3600e3);
    render();
    toast(`Leaving at ${fmtTime(st.res.start + hit.row * 3600e3)}`);
  });
  const clearHover = () => { st.hoverD = null; st.hoverCell = null; showHover(null); redrawCanvases(); };
  strip.addEventListener('pointerleave', clearHover);
  heat.addEventListener('pointerleave', clearHover);
  window.addEventListener('resize', redrawCanvases);

  // Open and close
  function open() {
    $('routePanel').classList.remove('hidden');
    onShow?.(true);
    if (!st.A) {
      const me = getMyPosition();
      if (me) setPoint('A', { lat: me.lat, lon: me.lon, name: 'My location' }, { silent: true });
    }
    setTimeout(redrawCanvases, 0);
  }
  function close() {
    $('routePanel').classList.add('hidden');
    $('routePanel').classList.remove('peek');
    st.picking = null;
    mapMsg(null);
    onShow?.(false);
  }
  $('rpClose').onclick = close;
  $('rpClear').onclick = () => {
    layer.clearLayers();
    for (const w of ['A', 'B']) { if (st.markers[w]) map.removeLayer(st.markers[w]); st.markers[w] = null; st[w] = null; }
    $('inA').value = ''; $('inB').value = '';
    st.res = null; st.gpx = null; $('rpTitle').textContent = 'A → B terrain';
    $('rpResults').classList.add('hidden');
    onRoute?.(null);
    showHover(null);
  };

  /** Analyze a whole uploaded route (GPX) instead of an A→B route */
  function showRoute(name, points) {
    for (const w of ['A', 'B']) { if (st.markers[w]) map.removeLayer(st.markers[w]); st.markers[w] = null; st[w] = null; }
    st.gpx = { name, points };
    $('rpTitle').textContent = 'Route terrain';
    $('inA').value = `Start of ${name}`; $('inB').value = `End of ${name}`;
    open();
    analyze();
  }

  return { open, close, setPoint, showRoute, handleMapClick, isOpen: () => !$('routePanel').classList.contains('hidden') };
}

const severity = (i) => (i === ROAD_INDEX ? 0 : i);
function worstIdx(chunks) {
  // Muddiest dirt on the route; Road only if the whole route is road
  let w = chunks[0]?.trip.summary.best ?? 0;
  for (const c of chunks) {
    const b = c.trip.summary.best;
    if (severity(b) > severity(w) || (w === ROAD_INDEX && b !== ROAD_INDEX)) w = b;
  }
  return w;
}
function fmtTime(t) {
  const d = new Date(t);
  const sameDay = new Date().toDateString() === d.toDateString();
  return d.toLocaleString([], sameDay ? { hour: 'numeric', minute: '2-digit' } : { weekday: 'short', hour: 'numeric', minute: '2-digit' });
}
function fmtDur(s) {
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
}
function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
