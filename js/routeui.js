// A→B panel: pick two points anywhere, get a route, and see how the terrain changes along it
// and over the next 24 hours.

import { planRoute, gpxRoute, PROFILES } from './route.js';
import { assessPath, evaluate, timeline } from './assess.js';
import { bestTimes, verdict } from './besttime.js';
import { ensureArea, graph, isTrail, onGraphChange, surfaceInfo, allowed } from './osm.js';
import { findLoopVia, spliceLoop, snapToWay, suggestLoops, onRoute as nearRouteNow, MAX_POINTS } from './explore.js';
import { attachSearch } from './search.js';
import { drawStrip, stripDistanceAt, eleAlong } from './strip.js';
import { drawHeatmap, heatmapHit, cellColor } from './heatmap.js';
import { ALL, ROAD_INDEX, ICE, hasHazard } from './model.js';
import { ICE_KINDS, riskWindows, fmtWindow, fmtHour } from './roadwx.js';
import { fmtDist, fmtEle, cumulative, slice, nearestOnPolyline } from './geo.js';
import { garminCode, fitCourse, tcxCourse, gpxCourse } from './bikeexport.js';
import { isUpright } from './layout.js';
import { saveRoute, cutSegs, setGround, groundOf, compareGround, SAME } from './savedroutes.js';
import { keep } from './store.js';

const $ = (id) => document.getElementById(id);
const HOURS = 24;

export function initRoutePanel({ map, toast, mapMsg, getBias, getMyPosition, popupHtml, checkGround, onShow, onRoute, onRide, onSaved, onOpenSaved }) {
  const st = { terrain: localStorage.getItem('dirttype:terrain') === 'road' ? 'road' : 'dirt', similar: new Map(), alts: null, altSel: 0, baseAlts: new Map(), vias: [], viaHistory: [], viaPicking: null, gpx: null, full: null, seg: null, segPicking: null, A: null, B: null, markers: {}, picking: null, res: null, departRow: 0, hoverD: null, hoverCell: null, ctrl: null };
  const layer = L.layerGroup().addTo(map);
  const viaLayer = L.layerGroup().addTo(map); // the rider's own stops (drawn above the route)
  let hoverMarker = null;

  // Profile choices
  $('rpProfile').innerHTML = Object.entries(PROFILES).map(([k, p]) => `<option value="${k}">${p.label}</option>`).join('');
  $('rpProfile').value = localStorage.getItem('dirttype:profile') || 'mtb';
  $('rpProfile').onchange = () => { keep('dirttype:profile', $('rpProfile').value); modeUi(); };

  // ---- Road / Dirt switch: three road-heavy routes, or three that look for dirt ----
  const terrainOn = () => !st.gpx && !!PROFILES[$('rpProfile').value]?.terrain;
  function modeUi() {
    const dirt = st.terrain === 'dirt';
    $('rpTerrainMode').classList.toggle('dirt', dirt);
    $('rpTerrainMode').classList.toggle('hidden', !terrainOn());
    $('rpModeSw').setAttribute('aria-checked', String(dirt));
    for (const b of $('rpTerrainMode').querySelectorAll('.ms-lbl')) b.classList.toggle('on', b.dataset.m === st.terrain);
    if (!terrainOn()) $('rpModeNote').classList.add('hidden');
  }
  function setTerrain(m) {
    if (m === st.terrain) return;
    st.terrain = m;
    keep('dirttype:terrain', m);
    modeUi();
    if (st.res && !st.gpx && st.A && st.B) analyze(); // already showing routes: swap to the other set (reused if seen before)
  }
  $('rpModeSw').onclick = () => setTerrain(st.terrain === 'dirt' ? 'road' : 'dirt');
  for (const b of $('rpTerrainMode').querySelectorAll('.ms-lbl')) b.onclick = () => setTerrain(b.dataset.m);
  // Slide it with a finger too
  {
    let x0 = null;
    $('rpModeSw').addEventListener('pointerdown', (e) => { x0 = e.clientX; });
    $('rpModeSw').addEventListener('pointerup', (e) => {
      if (x0 != null && Math.abs(e.clientX - x0) > 12) { setTerrain(e.clientX > x0 ? 'dirt' : 'road'); e.preventDefault(); $('rpModeSw').dataset.slid = '1'; }
      x0 = null;
    });
    $('rpModeSw').addEventListener('click', (e) => { if ($('rpModeSw').dataset.slid) { delete $('rpModeSw').dataset.slid; e.stopImmediatePropagation(); } }, true);
  }
  modeUi();

  attachSearch($('inA'), $('resA'), { onPick: (p) => { dropVias(); setPoint('A', p); }, getBias });
  attachSearch($('inB'), $('resB'), { onPick: (p) => { dropVias(); setPoint('B', p); }, getBias });

  function pinIcon(letter) {
    return L.divIcon({ className: '', iconSize: [28, 36], iconAnchor: [14, 34],
      html: `<div class="ab-pin ab-pin-${letter.toLowerCase()}"><span>${letter}</span></div>` });
  }

  function setPoint(which, place, { silent = false } = {}) {
    st[which] = place;
    $(which === 'A' ? 'inA' : 'inB').value = place.name;
    if (st.markers[which]) st.markers[which].setLatLng([place.lat, place.lon]);
    else {
      st.markers[which] = L.marker([place.lat, place.lon], { icon: pinIcon(which), draggable: true, zIndexOffset: 900, title: which === 'A' ? 'Start (drag to move)' : 'End (drag to move)' }).addTo(map);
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

  function dropPoint(which) {
    if (st.markers[which]) map.removeLayer(st.markers[which]);
    st.markers[which] = null; st[which] = null;
  }

  // Pick on map
  for (const w of ['A', 'B']) {
    $(`pick${w}`).onclick = () => {
      st.picking = w;
      mapMsg(`Tap the map to set ${w === 'A' ? 'the start (A)' : 'the end (B)'}`);
      if (isUpright()) $('routePanel').classList.add('peek');
    };
  }
  $('meA').onclick = () => {
    const p = getMyPosition();
    if (!p) { toast('No GPS position yet. Start GPS, or search instead'); return; }
    dropVias();
    setPoint('A', { lat: p.lat, lon: p.lon, name: 'My location' });
  };
  $('swapAB').onclick = () => {
    const was = { A: st.A, B: st.B }, typed = { A: $('inA').value, B: $('inB').value };
    st.vias.reverse(); // the same way, driven the other direction
    for (const [to, from] of [['A', 'B'], ['B', 'A']]) {
      if (was[from]) setPoint(to, was[from], { silent: true });
      else { dropPoint(to); $(`in${to}`).value = typed[from]; } // only one was set: it moves, and leaves its own box empty
    }
    if (st.res) analyze();
  };

  function handleMapClick(p) {
    if (st.explore) { exploreTap(p); return true; }
    if (st.segPicking) { segTap(p); return true; }
    if (st.viaPicking) { viaTap(p); return true; }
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
  const nextHour = () => localIso(Math.ceil(Date.now() / 3600e3) * 3600e3);
  let pastPicked = false; // you chose a time gone by on purpose ("what would it have said")
  /** Keep the leave time sensible in an app that stays open for days: one that has gone by moves to the next hour. */
  function departNow({ past = false } = {}) {
    $('rpDepart').max = localIso(Date.now() + 6 * 864e5); // about what the forecast covers
    $('rpDepart').min = localIso(Date.now() - 80 * 864e5);
    if (!past) pastPicked = false;
    if (!pastPicked && !(new Date($('rpDepart').value).getTime() > Date.now() - 60e3)) $('rpDepart').value = nextHour();
  }
  $('rpDepart').value = nextHour();
  departNow();

  $('rpGo').onclick = () => { departNow({ past: true }); analyze(); };

  async function analyze({ fit = true } = {}) {
    if (!st.gpx && (!st.A || !st.B)) { toast('Set both A and B first'); return; }
    st.ctrl?.abort();
    st.ctrl = new AbortController();
    st.altsBusy = 0;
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
        route = gpxRoute(st.gpx.name, st.gpx.points, profile, st.gpx.ways);
        // Trail map along the whole route, one ~3 km tile area at a time
        const step = Math.max(1, Math.floor(route.points.length / Math.max(1, Math.ceil(route.length / 2500))));
        const todo = [];
        for (let i = 0; i < route.points.length; i += step) todo.push(route.points[i]);
        todo.push(route.points[route.points.length - 1]);
        let done = 0;
        await Promise.all(todo.map((p) => ensureArea(p, 1500).catch(() => {}).then(() => status(`Loading the trail map along the route… ${++done}/${todo.length}`))));
        if (st.ctrl.signal.aborted) return;
      } else {
        // Seen these routes before (the switch flipped back, or a stop was removed)? Reuse the first one: no router request
        const seen = !st.vias.length && st.baseAlts.get(JSON.stringify([st.A.lat, st.A.lon, st.B.lat, st.B.lon, profile, depart, terrainOn() ? st.terrain : null]));
        route = seen?.[0]?.route || await planRoute(st.A, st.B, profile, st.ctrl.signal, 0, st.vias, terrainOn() ? st.terrain : null);
      }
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
        hours: HOURS, timelineStart: start, onProgress: status, mode: profile === 'hike' ? 'hike' : 'bike', soilWait: 25000,
      });
      // Other ways round (A→B on a routed profile): BRouter's alternatives, one request at a time.
      // With the rider's own stops, their route is compared with the original options (kept from before, if still valid).
      withinForecast(chunks);
      st.alts = [{ route, chunks, mine: st.vias.length > 0 }];
      if (!st.gpx && PROFILES[profile]?.brouter) {
        const terr = terrainOn() ? st.terrain : null;
        const keyFor = (t) => JSON.stringify([st.A.lat, st.A.lon, st.B.lat, st.B.lon, profile, depart, t]);
        const key = keyFor(terr);
        st.altsBusy = 0;
        const fetchAlt = async (k, have, t = terr) => {
          try {
            const r = await planRoute(st.A, st.B, profile, st.ctrl.signal, k, [], t);
            if (have.some((a) => sameRoute(a.route, r))) return;
            const ch = await assessPath(r, {
              time: depart, asOf, chunk: Math.max(50, Math.ceil(r.length / 200 / 10) * 10), tagsAt: r.tagsAt, etaAt: r.etaAt,
              hours: HOURS, timelineStart: start, mode: profile === 'hike' ? 'hike' : 'bike', soilWait: 25000,
            });
            have.push({ route: r, chunks: withinForecast(ch) });
          } catch (e) {
            if (e.name === 'AbortError') throw e;
            if (e.busy) st.altsBusy++;
            console.warn('alternative route', k, e.message); // no alternative there, or the router is busy: fine
          }
        };
        if (!st.vias.length) {
          if (st.baseAlts.has(key)) { for (const b of st.baseAlts.get(key)) if (!sameRoute(b.route, route)) st.alts.push(b); } // seen before (back to the original, or the switch flipped back): no need to ask again
          else {
            for (const k of [1, 2]) { status(`Comparing other routes… ${k} of 2`); await fetchAlt(k, st.alts); }
            if (!st.altsBusy) st.baseAlts.set(key, st.alts.slice()); // don't remember a set the busy server cut short
          }
        } else {
          if (!st.baseAlts.has(key)) {
            const base = [];
            for (const k of [0, 1, 2]) { status(`Getting the original routes to compare… ${k + 1} of 3`); await fetchAlt(k, base); }
            if (!st.altsBusy) st.baseAlts.set(key, base);
            else st.baseAlts.set('tmp', base);
          }
          for (const b of st.baseAlts.get(key) || st.baseAlts.get('tmp') || []) if (!sameRoute(b.route, route)) st.alts.push(b);
          st.baseAlts.delete('tmp');
        }
        // Are road and dirt routes really different here? Ask for the other side's first choice once (one request)
        // and compare. In town over a short way there's often no dirt to choose from.
        if (terr) {
          const other = terr === 'road' ? 'dirt' : 'road';
          const pairKey = keyFor('pair');
          if (!st.similar.has(pairKey)) {
            let otherSet = st.baseAlts.get(keyFor(other));
            if (!otherSet) { status('Checking how different the ' + other + ' routes are…'); otherSet = []; await fetchAlt(0, otherSet, other); }
            const mineSet = st.baseAlts.get(key) || st.alts;
            if (otherSet.length && mineSet.length) st.similar.set(pairKey, setsAlike(mineSet, otherSet, start + Math.round((depart - start) / 3600e3) * 3600e3));
          }
          st.modeNote = st.similar.get(pairKey) || null;
        } else st.modeNote = null;
      } else st.modeNote = null;
      st.departRow = Math.round((depart - start) / 3600e3);
      st.res = { route, chunks, start, depart, profile, asOf, at: Date.now() };
      st.altSel = st.alts.length > 1 && !st.vias.length ? rankAlts()[0].i : 0; // your own changes are always shown
      st.res.route = st.alts[st.altSel].route; st.res.chunks = st.alts[st.altSel].chunks;
      route = st.res.route;
      onRoute?.(route, st.gpx?.name);
      if (st.gpx) { st.full = st.res; if (st.seg) st.res = segmentResult(st.seg.d0, st.seg.d1); }
      st.departRow = Math.round((depart - start) / 3600e3);
      const noWx = st.res.chunks.filter((c) => !c.wxSeries).reduce((s, c) => s + (c.d1 - c.d0), 0);
      const busyNote = st.altsBusy && st.alts.length < 3 && !st.gpx
        ? `⚠︎ The routing service was busy, so ${st.alts.length < 2 ? 'only one route is' : 'only ' + st.alts.length + ' routes are'} shown. Tap Analyze again in a minute for the other options.`
        : '';
      status(busyNote || (noWx > 0
        ? `⚠︎ No weather data for ${fmtDist(noWx)} of this route (the weather service may be busy), so those parts ignore rain, frost and ice. Try Analyze again in a minute.`
        : ''));
      $('rpResults').classList.remove('hidden');
      render();
      if (isUpright()) $('routePanel').classList.add('peek'); // phone: show the whole route first; tap the title for details
      if (fit) fitShown(true);
      return true;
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
    if (st.explore?.busy) exploreBar(msg);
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
    abUi();
    const multi = !st.gpx && st.alts?.length > 1;
    $('rpMini').textContent = (multi ? `${altName(st.altSel, rankAlts()).replace('★ ', '')} of ${st.alts.length} · ` : '') + `${fmtDist(route.length)} · ` + ALL.map((l, i) => [l, chunks.reduce((s, c) => s + (c.trip.summary.best === i ? c.d1 - c.d0 : 0), 0)])
      .filter(([, m]) => m > 0).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([l, m]) => `${l.label} ${Math.round((m / route.length) * 100)}%`).join(' · ');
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

    renderBest();
    renderBans();
    renderIce(departT);
    renderAlts();
    renderModeNote();
    renderEdit();
    saveUi();
    newsUi();
    $('rpGarminBox').classList.add('hidden'); // a new result needs a new code
    drawRouteOnMap();
    redrawCanvases();
    renderSegments();
  }

  /** Stretches where the map says you may not ride. Short ones are usually the sidewalk or trail next to yours. */
  function renderBans() {
    const spots = [];
    for (const c of st.res.chunks) {
      if (!c.tags || can(c.tags)) continue;
      const prev = spots.at(-1);
      if (prev && c.d0 - prev.d1 < 150 && (!c.tags.name || c.tags.name === prev.name)) { prev.d1 = c.d1; prev.m += c.d1 - c.d0; } else spots.push({ d0: c.d0, d1: c.d1, m: c.d1 - c.d0, name: c.tags.name });
    }
    const long = spots.filter((s) => s.m >= 100), el = $('rpBans');
    el.classList.toggle('hidden', !long.length);
    if (!long.length) return;
    el.innerHTML = `<b>⛔︎ The map says no ${banned()} on ${fmtDist(long.reduce((m, s) => m + s.m, 0))} of this route</b>` +
      `<ul>${long.slice(0, 4).map((s) => `<li><a href="#" data-d="${s.d0}">${fmtDist(s.d0)}–${fmtDist(s.d1)}</a>${s.name ? ' on ' + esc(s.name) : ''}</li>`).join('')}</ul>` +
      '<span class="muted">The map can be wrong or out of date: the signs on the trail decide.</span>';
    el.querySelectorAll('a[data-d]').forEach((a) => a.onclick = (e) => { e.preventDefault(); focusAt(+a.dataset.d); });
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
    if (st.seg && st.full) L.polyline(st.full.route.points.map((p) => [p.lat, p.lon]), { color: '#fff', weight: 4, opacity: 0.35, dashArray: '6 6' }).addTo(layer);
    const multi = !st.gpx && st.alts?.length > 1;
    if (multi) {
      // The other routes: faded, under the chosen one; tap one to show it
      st.alts.forEach((a, i) => {
        if (i === st.altSel) return;
        // Dark grey so they stand out on any map, but clearly not the chosen one
        const ll = a.route.points.map((p) => [p.lat, p.lon]);
        L.polyline(ll, { color: '#0e0f11', weight: 8, opacity: 0.5 }).addTo(layer);
        L.polyline(ll, { color: '#4a5058', weight: 4.5, opacity: 0.95, dashArray: '10 6', lineCap: 'butt' }).addTo(layer);
        L.polyline(ll, { color: '#fff', weight: 18, opacity: 0.01, className: 'alt-hit' })
          .bindTooltip(() => altTip(i), { sticky: true, direction: 'top', className: 'alt-tip' })
          .on('click', (e) => { L.DomEvent.stopPropagation(e); useAlt(i); }).addTo(layer);
      });
    }
    // With other options on the map, the chosen one gets one bright outline so it never blends with them
    if (multi) L.polyline(st.res.route.points.map((p) => [p.lat, p.lon]), { color: '#f4f5f7', weight: 19, opacity: 1, lineJoin: 'round' }).addTo(layer);
    for (const c of st.res.chunks) {
      const ll = c.points.map((p) => [p.lat, p.lon]);
      L.polyline(ll, { color: '#000', weight: multi ? 7 : 9, opacity: multi ? 0.6 : 0.35 }).addTo(layer);
      const canEdit = !st.gpx && PROFILES[st.res.profile]?.brouter;
      const pop = () => (multi ? altPopup(st.altSel) + '<hr class="pop-hr">' : '') + popupHtml({ ...c, ...c.trip }) + `<br><small>Reached ~${fmtTime(c.trip.time)}</small>` +
        (canEdit ? `<button class="via-here" data-d="${Math.round((c.d0 + c.d1) / 2)}">✎ Go a different way here</button>` : '');
      // Exploring: a tap on the route is a point to leave or rejoin it, so the route's own popups are off
      const line = L.polyline(ll, { color: c.trip.summary.level.color, weight: 5, opacity: 0.95, interactive: !st.explore }).addTo(layer);
      if (!st.explore) line.bindPopup(pop);
      if (hasHazard(c.trip.summary.hazard)) {
        const ice = L.polyline(ll, { color: ICE.color, weight: 4, opacity: 1, dashArray: '1 8', lineCap: 'round', interactive: !st.explore }).addTo(layer);
        if (!st.explore) ice.bindPopup(pop);
      }
    }
  }

  // ---- Route alternatives: compare up to 3 ways from A to B ----
  /** The same way round if most of b's points are within 25 m of a */
  function sameRoute(a, b) {
    if (Math.abs(a.length - b.length) > 0.05 * a.length) return false;
    let near = 0, n = 0;
    for (let i = 0; i < b.points.length; i += Math.max(1, Math.floor(b.points.length / 60))) {
      n++;
      if ((nearestOnPolyline(a.points, a.cum, b.points[i])?.dist ?? Infinity) < 25) near++;
    }
    return near / n > 0.9;
  }

  /** Road and dirt sets alike? null if they differ, or a short reason. */
  function setsAlike(a, b, t0) {
    const dirt = (set) => Math.max(...set.map((x) => altStats(x, t0).dirt));
    const shared = b.some((x) => a.some((y) => sameRoute(y.route, x.route) || sameRoute(x.route, y.route)));
    const gap = Math.abs(dirt(a) - dirt(b));
    // noDirt: even the dirt-seeking router found next to none, so the map has no dirt to offer between these points
    if (shared || gap < 10) return { gap, short: Math.min(...a.map((x) => x.route.length)) < 8000, noDirt: Math.max(dirt(a), dirt(b)) < 5 };
    return null;
  }
  function renderModeNote() {
    const n = st.modeNote, el = $('rpModeNote');
    if (!n || !terrainOn()) { el.classList.add('hidden'); return; }
    el.innerHTML = `<b>Road and dirt routes are nearly the same here.</b> ` +
      (n.noDirt ? 'The map shows no dirt paths along any way between these points (the paths here are paved), so both switch settings find much the same way.'
       : n.short ? 'On a short trip in town there isn\'t much dirt to choose from, so both switch settings find much the same way.'
       : 'There isn\'t a real dirt (or road) choice between these two points, so both switch settings find much the same way.');
    el.classList.remove('hidden');
  }

  /** What you'd meet on one route, leaving at the chosen hour */
  function altStats(a, t0 = st.res.start + st.departRow * 3600e3) {
    const len = { ice: 0, mud: 0, sloppy: 0, soft: 0, road: 0 };
    let worst = null;
    for (const c of a.chunks) {
      const t = t0 + (c.eta || 0) * 1000;
      if (!c.trip || c.trip.time !== t) c.trip = evaluate(c, t);
      const s = c.trip.summary, m = c.d1 - c.d0;
      if (hasHazard(s.hazard)) len.ice += m;
      if (s.best === 3) len.mud += m;
      if (s.best === 4) { len.sloppy += m; len.mud += m; }
      if (s.best === 2) len.soft += m;
      if (s.best === ROAD_INDEX) len.road += m;
      if (worst == null || severity(s.best) > severity(worst)) worst = s.best;
    }
    const L0 = a.route.length;
    const pct = (m) => (m / L0) * 100;
    // Lower is better: metres of tricky ground (ice worst), plus time as the tie-breaker (1 min ≈ 25 m of mud),
    // so a long detour doesn't win and equal ground goes to the quickest
    // The Road / Dirt switch: road mode prefers paved metres, dirt mode prefers unpaved ones (mud and ice still count against)
    const pref = st.modeNote || !terrainOn() ? 0 : st.terrain === 'road' ? (L0 - len.road) * 0.8 : len.road * 0.8;
    const score = len.ice * 4 + len.sloppy * 1 + len.mud * 2 + len.soft * 0.5 + 0.4 * a.route.duration + pref;
    return { ice: pct(len.ice), mud: pct(len.mud), soft: pct(len.soft), road: pct(len.road), dirt: 100 - pct(len.road), risky: pct(Math.max(len.ice, 0) + len.mud),
      length: L0, duration: a.route.duration, ascent: a.route.ascent, worst, score };
  }

  /** Routes best first: [{ i, s }] */
  function rankAlts() {
    return st.alts.map((a, i) => ({ i, s: altStats(a) })).sort((x, y) => x.s.score - y.s.score);
  }

  const pctTxt = (v) => (v > 0 && v < 1 ? '<1' : Math.round(v)) + '%';
  /** Why this route is ranked where it is, in a sentence or two */
  function altWhy(i, ranked) {
    const me = ranked.find((r) => r.i === i).s, others = ranked.filter((r) => r.i !== i).map((r) => r.s);
    const best = ranked[0].i === i;
    const bits = [];
    const mins = (s) => Math.round(s / 60);
    const tm = terrainOn() && !st.modeNote ? st.terrain : null;
    if (best) {
      if (tm === 'dirt' && others.every((o) => me.dirt - o.dirt >= 3)) bits.push(`the most dirt (${pctTxt(me.dirt)} vs ${others.map((o) => pctTxt(o.dirt)).join(' and ')})`);
      if (tm === 'road' && others.every((o) => me.road - o.road >= 3)) bits.push(`the most road (${pctTxt(me.road)} vs ${others.map((o) => pctTxt(o.road)).join(' and ')})`);
      const minRisk = Math.min(...others.map((o) => o.ice * 2 + o.mud));
      if (bits.length && me.ice * 2 + me.mud >= minRisk - 2) { /* dirt or road share is the reason */ }
      else if (me.ice * 2 + me.mud < minRisk - 2) bits.push(`least ice and mud (${pctTxt(me.ice + me.mud)} vs ${others.map((o) => pctTxt(o.ice + o.mud)).join(' and ')})`);
      else if (others.every((o) => o.duration >= me.duration)) bits.push('about the same ground as the others, and the quickest');
      else bits.push('the best mix of ground and time');
      const lessClimb = others.every((o) => o.ascent != null && me.ascent != null && o.ascent - me.ascent > 20);
      if (lessClimb) bits.push('the least climbing');
      return 'Best: ' + bits.join('; ') + '.';
    }
    const b = ranked[0].s;
    if (tm === 'dirt' && b.dirt - me.dirt >= 3) bits.push(`less dirt (${pctTxt(me.dirt)} vs ${pctTxt(b.dirt)})`);
    if (tm === 'road' && b.road - me.road >= 3) bits.push(`less road (${pctTxt(me.road)} vs ${pctTxt(b.road)})`);
    if (me.ice - b.ice >= 1) bits.push(`more ice (${pctTxt(me.ice)} vs ${pctTxt(b.ice)})`);
    if (me.mud - b.mud >= 1) bits.push(`more mud (${pctTxt(me.mud)} vs ${pctTxt(b.mud)})`);
    if (mins(me.duration) - mins(b.duration) >= 2) bits.push(`${mins(me.duration) - mins(b.duration)} min longer`);
    if (me.ascent != null && b.ascent != null && me.ascent - b.ascent > 20) bits.push(`${Math.round(me.ascent - b.ascent)} m more climbing`);
    const plus = [];
    if (me.ascent != null && b.ascent != null && b.ascent - me.ascent > 20) plus.push(`${Math.round(b.ascent - me.ascent)} m less climbing`);
    if (mins(b.duration) - mins(me.duration) >= 2) plus.push(`${mins(b.duration) - mins(me.duration)} min quicker`);
    if (b.mud + b.ice - me.mud - me.ice >= 1) plus.push('less ice and mud');
    if (!bits.length) bits.push(Math.abs(me.mud - b.mud) < 1 && Math.abs(me.ice - b.ice) < 1 ? 'about the same ground; a little slower' : 'a little more soft or muddy ground');
    return 'Behind the best: ' + bits.join(', ') + '.' + (plus.length ? ` But: ${plus.join(', ')}.` : '');
  }

  const altName = (i, ranked) => {
    const k = ranked.findIndex((r) => r.i === i);
    if (st.alts[i]?.mine) return k === 0 ? '✎ Your route ★ best' : `✎ Your route (#${k + 1})`;
    return k === 0 ? '★ Best route' : `Option ${k + 1}`;
  };

  function altRows(s) {
    return `<div class="alt-stats">` +
      `<span><b>${fmtDist(s.length)}</b> · ~${fmtDur(s.duration)}${s.ascent != null ? ` · ↑ ${Math.round(s.ascent)} m` : ''}</span>` +
      `<span><i class="ice-swatch"></i>Ice ${pctTxt(s.ice)}</span>` +
      `<span><i style="background:${ALL[3].color}"></i>Mud ${pctTxt(s.mud)}</span>` +
      `<span><i style="background:${ALL[2].color}"></i>Soft ${pctTxt(s.soft)}</span>` +
      `<span><i style="background:${ALL[ROAD_INDEX].color}"></i>Road ${pctTxt(s.road)}</span>` +
      `<span>Worst: <b style="color:${ALL[s.worst ?? 0].color}">${ALL[s.worst ?? 0].label}</b></span></div>`;
  }

  /** Popup header for the shown route on the map: name, why, numbers */
  function altPopup(i) {
    const ranked = rankAlts(), s = ranked.find((r) => r.i === i).s;
    return `<div class="alt-pop"><b>${altName(i, ranked)}</b> <span class="muted">(shown)</span>` +
      `<p>${esc(altWhy(i, ranked))}</p>${altRows(s)}</div>`;
  }
  /** Hover label for another route on the map (desktop): which one, and that a tap shows it */
  function altTip(i) {
    const ranked = rankAlts(), a = st.alts[i];
    return `<b>${altName(i, ranked)}</b> · ${fmtDist(a.route.length)} · ~${fmtDur(a.route.duration)}<br><span class="muted">Tap to show this route</span>`;
  }

  // ---- When to go: the best hour of each day the forecast covers ----
  let bestRun = 0;
  const bestCache = new WeakMap(); // chunks -> { from, days }
  function renderBest() {
    const el = $('rpBest'), { chunks, route, asOf } = st.res, run = ++bestRun;
    if (asOf || !chunks.length) { el.classList.add('hidden'); return; }
    const from = Math.ceil(Date.now() / 3600e3) * 3600e3, have = bestCache.get(chunks);
    if (have?.from === from) { drawBest(have.days); return; }
    setTimeout(() => { // after the route itself is on screen
      if (run !== bestRun || st.res?.chunks !== chunks) return;
      const days = bestTimes(chunks, { from, duration: route.duration });
      bestCache.set(chunks, { from, days });
      drawBest(days);
    }, 60);
  }
  function drawBest(days) {
    const el = $('rpBest');
    el.classList.toggle('hidden', days.length < 2);
    if (days.length < 2) return;
    const top = days.reduce((a, b) => (b.score < a.score - 0.02 ? b : a)); // equally good: the sooner one
    const leave = st.res.start + st.departRow * 3600e3, dayOf = (t) => new Date(t).toDateString();
    const name = (t) => (dayOf(t) === dayOf(Date.now()) ? 'Today' : new Date(t).toLocaleDateString([], { weekday: 'short' }));
    const L0 = top.length, mud = top.byLevel[3] + top.byLevel[4];
    const why = [mud > 0.02 * L0 ? `${Math.round((mud / L0) * 100)}% muddy` : 'no mud expected', top.ice > 0.02 * L0 && `${Math.round((top.ice / L0) * 100)}% icy`, top.rain >= 0.5 && `${top.rain.toFixed(top.rain < 10 ? 1 : 0)} mm of rain while you're out`].filter(Boolean).join(', ');
    el.innerHTML = `<div class="strip-head"><span>When to go</span><span>tap a day to leave then</span></div><div class="best-days">` + days.map((d) => {
      const on = leave === d.t, word = verdict(d);
      const bar = d.byLevel.map((m, i) => (m > 0 ? `<i style="flex:${m};background:${ALL[i].color}"></i>` : '')).join('');
      return `<button data-t="${d.t}" class="${d === top ? 'top ' : ''}${on ? 'on' : ''}" aria-pressed="${on}" aria-label="${name(d.t)} at ${fmtHour(d.t)}: ${word}${d === top ? ', the best day' : ''}">` +
        `<b>${name(d.t)}</b><span>${fmtHour(d.t)}</span><span class="best-bar">${bar}</span><small>${word}</small></button>`;
    }).join('') + `</div><p class="muted small">Best: <b>${name(top.t)}${top.until > top.t ? `, leaving ${fmtHour(top.t)} to ${fmtHour(top.until)}` : ` at ${fmtHour(top.t)}`}</b> (${why}). In daylight, from the forecast: less sure after 2 or 3 days.</p>`;
  }
  $('rpBest').addEventListener('click', (e) => { const b = e.target.closest('[data-t]'); if (b) leaveAt(+b.dataset.t); });

  /** The hour-by-hour rows end where the forecast does, instead of repeating its last hour. */
  function withinForecast(chunks) {
    const n = Math.min(...chunks.map((c) => (c.wxSeries ? c.timeline.filter((h) => h.t <= c.wxSeries.end).length : HOURS)));
    if (n < HOURS) for (const c of chunks) c.timeline.length = Math.max(1, n);
    return chunks;
  }

  /** Leave at another time: the same ground, looked at again. No requests, unlike Analyze. */
  function leaveAt(t) {
    const row = (t - st.res.start) / 3600e3;
    if (row >= 0 && row < st.res.chunks[0].timeline.length) st.departRow = Math.floor(row);
    else {
      const start = Math.floor(t / 3600e3) * 3600e3;
      // Copies: the ones kept for "seen these routes before" stay as they were
      const redo = (chunks) => withinForecast(chunks.map((c) => ({ ...c, trip: null, timeline: timeline(c, start, HOURS) })));
      const keepBest = (from, to) => { const b = bestCache.get(from); if (b) bestCache.set(to, b); return to; };
      if (st.alts) st.alts = st.alts.map((a) => ({ ...a, chunks: keepBest(a.chunks, redo(a.chunks)) }));
      const was = st.res, full = st.full;
      const moved = (r, chunks) => ({ ...r, start, depart: t, chunks });
      if (full) st.full = moved(full, keepBest(full.chunks, redo(full.chunks)));
      st.res = full ? (was === full ? st.full : moved(was, keepBest(was.chunks, redo(was.chunks)))) : moved(was, st.alts ? st.alts[st.altSel].chunks : redo(was.chunks));
      st.departRow = 0;
    }
    $('rpDepart').value = localIso(t);
    pastPicked = false;
    render();
    const word = new Date(t).toLocaleDateString([], { weekday: 'long' });
    toast(`Leaving ${new Date(t).toDateString() === new Date().toDateString() ? 'today' : word} at ${fmtHour(t)}`);
  }

  function renderAlts() {
    const box = $('rpAlts');
    if (st.gpx || !st.alts || st.alts.length < 2) { box.classList.add('hidden'); return; }
    const ranked = rankAlts();
    const tm = terrainOn() ? (st.terrain === 'dirt' ? ' for dirt' : ' for road') : '';
    box.innerHTML = `<h4>${st.alts.length} routes${tm}, best first</h4><p class="muted small alt-hint">Tap one here or on the map to show it.</p>` + ranked.map(({ i, s }) =>
      `<button class="alt-row${i === st.altSel ? ' on' : ''}" data-alt="${i}"><div class="alt-head"><b>${altName(i, ranked)}</b>` +
      `${i === st.altSel ? ' <span class="muted">· shown</span>' : ''}</div><div class="alt-why">${esc(altWhy(i, ranked))}</div>${altRows(s)}</button>`).join('');
    box.classList.remove('hidden');
  }

  function useAlt(i) {
    if (!st.alts?.[i] || i === st.altSel) return;
    map.closePopup();
    st.altSel = i;
    st.res.route = st.alts[i].route; st.res.chunks = st.alts[i].chunks;
    onRoute?.(st.res.route);
    render();
    fitShown();
    toast(`Showing ${altName(i, rankAlts()).replace('★ ', '').toLowerCase()}`);
  }
  $('rpAlts').addEventListener('click', (e) => { const b = e.target.closest('[data-alt]'); if (b) useAlt(+b.dataset.alt); });
  map.on('popupopen', (e) => {
    const el = e.popup.getElement();
    const v = el?.querySelector('.via-here');
    if (v) v.onclick = () => startViaPick(+v.dataset.d);
    const r = el?.querySelector('.via-remove');
    if (r) r.onclick = () => { map.closePopup(); setVias(st.vias.filter((_, k) => k !== +r.dataset.k)); };
  });

  // ---- Your own changes: stops the route must pass through ----
  function dropVias() {
    st.vias = []; st.viaHistory = []; st.viaPicking = null;
    viaLayer.clearLayers();
  }
  /** Change the stops (keeping the old ones for Undo) and analyze again */
  function setVias(vias, { undo = false } = {}) {
    if (!undo) st.viaHistory.push(st.vias.map((v) => ({ ...v })));
    if (st.viaHistory.length > 30) st.viaHistory.shift();
    st.vias = vias;
    drawVias();
    analyze();
  }
  function startViaPick(d) {
    map.closePopup();
    st.viaPicking = { d };
    mapMsg('Tap where the route should go instead (tap a trail or road)');
    if (isUpright()) $('routePanel').classList.add('peek');
  }
  /** A tapped spot becomes a stop, placed in order by where along the route it replaces */
  function viaTap(p) {
    const { d } = st.viaPicking;
    st.viaPicking = null;
    mapMsg(null);
    const R = st.res.route;
    const along = st.vias.map((v) => nearestOnPolyline(R.points, R.cum, v)?.along ?? 0);
    let k = along.findIndex((a) => a > d);
    if (k < 0) k = st.vias.length;
    const next = st.vias.slice();
    next.splice(k, 0, { lat: p.lat, lon: p.lon });
    setVias(next);
  }
  const viaIcon = (n) => L.divIcon({ className: '', iconSize: [22, 22], iconAnchor: [11, 11], html: `<div class="via-pin">${n}</div>` });
  function drawVias() {
    viaLayer.clearLayers();
    st.vias.forEach((v, k) => {
      const m = L.marker([v.lat, v.lon], { icon: viaIcon(k + 1), draggable: true, zIndexOffset: 950, title: `Stop ${k + 1} (drag to move)` }).addTo(viaLayer);
      m.bindPopup(`<b>Stop ${k + 1}</b><br><small>Drag to move it.</small><br><button class="via-remove" data-k="${k}">Remove this stop</button>`);
      m.on('dragend', (e) => {
        const ll = e.target.getLatLng();
        setVias(st.vias.map((x, j) => (j === k ? { lat: ll.lat, lon: ll.lng } : x)));
      });
    });
  }
  function renderEdit() {
    const can = !st.gpx && st.res && PROFILES[st.res.profile]?.brouter;
    $('rpEdit').classList.toggle('hidden', !can);
    if (!can) return;
    $('rpUndo').disabled = !st.viaHistory.length;
    $('rpReset').disabled = !st.vias.length;
    $('rpEditHint').innerHTML = st.vias.length
      ? `Your route goes through ${st.vias.length} stop${st.vias.length > 1 ? 's' : ''} you chose. Drag a stop to adjust it, tap it to remove it, or tap the route to change another part.`
      : "Tap the route, then <b>Go a different way here</b>, then tap where you'd rather go. Drag a stop to adjust it; tap it to remove it.";
  }
  $('rpUndo').onclick = () => { if (st.viaHistory.length) setVias(st.viaHistory.pop(), { undo: true }); };
  $('rpReset').onclick = () => setVias([]);
  $('rpTerrain').onclick = () => {
    if (!st.res) return;
    fitShown();
    $('routePanel').classList.add('peek');
    setTimeout(() => document.getElementById('btnPaint')?.click(), 400); // colors every trail in view (the same as in ⚙︎ tools)
  };

  function redrawCanvases() {
    if (!st.res) return;
    // Elevation at the point in focus (hovered or tapped), else at the start: the same readout as the ride strip
    const d = st.hoverD ?? 0, ele = eleAlong(st.res.chunks, d);
    drawStrip($('rpStrip'), { chunks: st.res.chunks, behind: 0, summaryOf: (c) => c.trip.summary, marker: st.hoverD, here: { d, ele } });
    drawHeatmap($('rpHeat'), { chunks: st.res.chunks, departRow: st.departRow, hover: st.hoverCell });
    $('rpStripMeta').textContent = (ele != null ? `${fmtEle(ele)} ${st.hoverD != null ? `at ${fmtDist(d)}` : 'at start'} · ` : '') +
      `leaving ${fmtTime(st.res.start + st.departRow * 3600e3)}`;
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
    $('rpHover').innerHTML = `<b>${fmtDist((c.d0 + c.d1) / 2)}</b> at ${fmtTime(t)}: <b style="color:${cell ? cellColor(cell) : s.level.color}">${s.level.label}</b> ${Math.round(s.confidence * 100)}%${iceTxt}${ts} · ${esc(c.surface.label)}${c.ele != null ? ` · ${fmtEle(c.ele)}` : ''}`;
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
    if (!st.res) departNow({ past: true });
    $('routePanel').classList.remove('hidden');
    onShow?.(true);
    if (!st.A && !st.gpx) {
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
  /** Forget the A→B or GPX result: lines, pins, inputs. The panel stays as it is (open or closed). */
  function clear() {
    layer.clearLayers();
    removePins();
    $('inA').value = ''; $('inB').value = '';
    st.res = null; st.alts = null; st.altSel = 0; st.baseAlts = new Map(); st.modeNote = null; renderModeNote();
    dropVias();
    $('rpAlts').classList.add('hidden');
    leaveGpx();
    $('rpResults').classList.add('hidden');
    showHover(null);
  }
  $('rpClear').onclick = () => { clear(); onRoute?.(null); };

  // ---- Uploaded route (GPX): the whole route at once, then optionally a segment of it ----
  function removePins() {
    dropPoint('A'); dropPoint('B');
  }
  function leaveGpx() {
    endExplore({ drop: true });
    st.explored = null;
    st.gpx = null; st.full = null; st.seg = null; st.segPicking = null; st.saved = null;
    newsUi();
    $('rpRide').textContent = '▶ Ride this route';
    $('routePanel').classList.remove('gpx');
    $('rpSeg').classList.add('hidden');
    $('rpTitle').textContent = 'A → B terrain';
    $('rpTitle').classList.remove('from-ride');
    modeUi();
  }

  /**
   * Analyze a whole uploaded route (GPX): no A or B to set.
   * ride: the Activity it was made from (its start time) · edited: its line was changed since
   * explore: open Explore as soon as the route is ready, as if its button was tapped
   */
  function showRoute(name, points, { ways = null, profile = null, savedId = null, ride = null, edited = false, explore = false } = {}) {
    removePins();
    $('inA').value = ''; $('inB').value = '';
    st.saved = savedId ? { id: savedId, name, points, ground: ways?.ground ?? null, opened: true } : null;
    newsUi();
    if (PROFILES[profile]) $('rpProfile').value = profile; // the way you travelled when you saved it
    // Loading a route is about going from now on: a leave time that has gone by moves up to the next hour
    departNow();
    const gpx = st.gpx = { name, points, ways, ride, edited }; st.full = null; st.seg = null; st.segPicking = null; st.explored = null;
    $('routePanel').classList.add('gpx');
    $('rpSeg').classList.remove('hidden');
    $('rpTitle').textContent = name;
    $('rpTitle').classList.toggle('from-ride', ride != null);
    modeUi();
    segUi();
    open();
    analyze().then((ok) => { if (ok && explore && st.gpx === gpx && !st.explore) $('rpExplore').click(); });
  }

  // Travel mode and departure time re-run the analysis by themselves for a GPX (there's no Analyze button)
  $('rpProfile').addEventListener('change', () => { if (st.gpx) analyze(); });
  $('rpDepart').addEventListener('change', () => {
    pastPicked = new Date($('rpDepart').value).getTime() < Date.now() - 60e3;
    if (st.gpx) analyze();
  });

  function segUi() {
    const full = st.full?.route;
    $('rpSegAll').classList.toggle('hidden', !st.seg);
    $('rpSegPick').classList.toggle('hidden', !!st.explore || !st.gpx);
    $('rpExplore').textContent = st.explore ? '✕ Stop exploring' : '🧭 Explore nearby trails';
    const kept = !st.explore && st.explored?.adds.length;
    $('rpExploreKept').classList.toggle('hidden', !kept);
    if (kept) $('rpExploreKeptInfo').textContent = `${st.explored.adds.length} added trail${kept > 1 ? "s" : ""} (+${fmtDist(st.explored.adds.reduce((s, a) => s + a.loop.length, 0))}).`;
    $('rpSegPick').textContent = st.segPicking ? 'Cancel' : st.seg ? '📍 Pick another segment' : '📍 Pick a segment';
    $('rpRide').textContent = st.seg ? `▶ Ride this segment (${fmtDist(st.seg.d0)}–${fmtDist(st.seg.d1)})` : '▶ Ride this route';
    $('rpSegInfo').textContent = st.explore
      ? 'Exploring: tap any trail or road to ride it. Your route goes through it and back, and the stretch it bypasses is cut (red dots); a dead end is out and back. To choose where to leave and rejoin: tap your route, the ways to ride, then your route again. Every change goes straight into the route; Undo takes it back.'
      : st.segPicking
      ? (st.segPicking.length ? 'Now tap where the segment ends.' : 'Tap the route where the segment starts.')
      : st.seg ? `Segment ${fmtDist(st.seg.d0)} → ${fmtDist(st.seg.d1)} of ${fmtDist(full?.length ?? 0)}. Drag the pins along the route to adjust.`
      : !st.gpx ? 'Explore to check the ground around this route, add trails (more dirt) or cut stretches out.'
      : 'Showing the whole route. Pick two points on it to look at just that part.';
  }

  $('rpSegPick').onclick = () => {
    if (!st.full) { toast('Wait for the route to finish loading'); return; }
    if (st.segPicking) { st.segPicking = null; mapMsg(null); $('routePanel').classList.remove('peek'); segUi(); return; }
    st.segPicking = [];
    mapMsg('Tap the route where the segment starts');
    if (isUpright()) $('routePanel').classList.add('peek');
    segUi();
  };
  // Ride the uploaded route as a test ride (from the segment's start, if one is picked). The panel closes; the Route button reopens it.
  $('rpRide').onclick = () => { close(); onRide?.(st.seg ? { ...st.seg } : null); };

  $('rpSegAll').onclick = () => {
    st.seg = null; removePins();
    st.res = st.full;
    render(); segUi();
    fitShown();
  };

  /** Where along the full route a tapped point is (nearest spot within ~150 m), optionally near a previous spot */
  function alongRoute(p, near = null) {
    const r = st.full.route;
    let from = 0, to = r.points.length - 1;
    if (near != null) { // dragging: stay on the same pass of a loop or out-and-back
      from = Math.max(0, r.cum.findIndex((c) => c >= near - 2000) - 1);
      const j = r.cum.findIndex((c) => c > near + 2000);
      to = j < 0 ? r.points.length - 1 : j;
    }
    const n = nearestOnPolyline(r.points, r.cum, p, from, to);
    return n && n.dist < 150 ? n : null;
  }

  function segTap(p) {
    const n = alongRoute(p);
    if (!n) { toast('Tap closer to the route'); return; }
    st.segPicking.push(n.along);
    pin(st.segPicking.length === 1 ? 'A' : 'B', n.point);
    if (st.segPicking.length === 1) { mapMsg('Now tap where the segment ends'); segUi(); return; }
    let [d0, d1] = st.segPicking;
    st.segPicking = null; mapMsg(null);
    $('routePanel').classList.remove('peek');
    if (Math.abs(d1 - d0) < 50) { toast('Pick two points at least 50 m apart'); removePins(); segUi(); return; }
    if (d1 < d0) { [d0, d1] = [d1, d0]; swapPins(); }
    setSegment(d0, d1);
  }

  function pin(which, p) {
    if (st.markers[which]) { st.markers[which].setLatLng([p.lat, p.lon]); return; }
    const m = L.marker([p.lat, p.lon], { icon: pinIcon(which), draggable: true, zIndexOffset: 900, title: which === 'A' ? 'Start (drag to move)' : 'End (drag to move)' }).addTo(map);
    m.on('dragend', () => {
      if (!st.seg) return;
      const prev = which === 'A' ? st.seg.d0 : st.seg.d1;
      const ll = m.getLatLng();
      const n = alongRoute({ lat: ll.lat, lon: ll.lng }, prev);
      if (!n) { toast('Drop the pin on the route'); pin(which, st.markers[which] && pointOnFull(prev)); return; }
      let d0 = which === 'A' ? n.along : st.seg.d0, d1 = which === 'B' ? n.along : st.seg.d1;
      if (Math.abs(d1 - d0) < 50) { toast('Keep the pins at least 50 m apart'); pin(which, pointOnFull(prev)); return; }
      if (d1 < d0) { [d0, d1] = [d1, d0]; swapPins(); }
      setSegment(d0, d1);
    });
    st.markers[which] = m;
  }
  const pointOnFull = (d) => { const r = st.full.route; return slice(r.points, r.cum, d, d)[0]; };
  function swapPins() {
    const a = st.markers.A, b = st.markers.B;
    if (!a || !b) return;
    const la = a.getLatLng(), lb = b.getLatLng();
    a.setLatLng(lb); b.setLatLng(la);
  }

  function setSegment(d0, d1) {
    st.seg = { d0, d1 };
    pin('A', pointOnFull(d0)); pin('B', pointOnFull(d1));
    st.res = segmentResult(d0, d1);
    render(); segUi();
    if (isUpright()) $('routePanel').classList.add('peek');
    fitShown(true);
  }

  /** Fit what's shown (route or segment) into the part of the map the panel doesn't cover */
  function fitShown(afterResize = false) {
    if (!st.res) return;
    if (afterResize) { setTimeout(fitShown, 320); return; } // the cards around the map may still be changing size
    const shown = !st.gpx && st.alts?.length > 1 ? st.alts.flatMap((x) => x.route.points) : st.res.route.points; // all the routes being compared
    const b = L.latLngBounds(shown.map((p) => [p.lat, p.lon]));
    // Where the panel comes to rest (offsetTop and offsetLeft leave out the slide it may be in the middle of)
    const panel = $('routePanel'), open = !panel.classList.contains('hidden'), mapBox = map.getContainer().getBoundingClientRect();
    const top = panel.offsetTop + (panel.classList.contains('peek') ? peekDrop() : 0);
    const coverB = open && isUpright() ? Math.max(0, mapBox.bottom - top) : 0;
    const coverR = open && !isUpright() ? Math.max(0, mapBox.right - panel.offsetLeft) : 0;
    map.fitBounds(b, { paddingTopLeft: [20, 70], paddingBottomRight: [20 + coverR, 34 + coverB], maxZoom: 16 });
  }
  /** How far down the sheet sits when it's collapsed (the .peek rule in styles.css) */
  function peekDrop() {
    const panel = $('routePanel');
    return Math.max(0, panel.offsetHeight - parseFloat(getComputedStyle(panel).getPropertyValue('--peek-h')));
  }
  // Phone: hide the details to see the map (peek), or show them again. Tap the title or the arrow, or swipe the sheet.
  function setPeek(on) {
    if (!isUpright() || st.picking || st.segPicking) return;
    const panel = $('routePanel');
    if (panel.classList.contains('peek') === on) return;
    panel.classList.toggle('peek', on);
    if (on) panel.scrollTop = 0;
    $('rpToggle').title = on ? 'Show details' : 'Hide details to see the map';
    $('rpToggle').setAttribute('aria-label', on ? 'Show details' : 'Hide details');
    if (on) fitShown(); // the map moves along with the sheet
  }
  let swipedAt = 0;
  const togglePeek = () => { if (Date.now() - swipedAt > 400) setPeek(!$('routePanel').classList.contains('peek')); };
  $('rpTitle').parentElement.onclick = togglePeek;
  $('rpToggle').onclick = togglePeek;

  // Swipe: down on the handle or header (or anywhere once the details are scrolled to the top) hides them;
  // up on the collapsed sheet shows them. The sheet follows the finger, then settles.
  {
    const panel = $('routePanel');
    let drag = null;
    panel.addEventListener('touchstart', (e) => {
      if (!isUpright() || e.touches.length !== 1 || st.picking || st.segPicking) return;
      if (e.target.closest('input, select, textarea, canvas, .leaflet-container')) return;
      const t = e.touches[0];
      const onHead = !!e.target.closest('.rp-head, .rp-grab');
      drag = { y0: t.clientY, x0: t.clientX, t0: Date.now(), dy: 0, onHead, top: panel.scrollTop <= 0, peek: panel.classList.contains('peek'), live: false, from: 0, max: 0 };
    }, { passive: true });
    panel.addEventListener('touchmove', (e) => {
      if (!drag) return;
      const t = e.touches[0];
      const dy = t.clientY - drag.y0, dx = t.clientX - drag.x0;
      if (!drag.live) {
        if (Math.abs(dy) < 8 || Math.abs(dx) > Math.abs(dy)) return; // not a vertical swipe (yet)
        // Expanded: only a pull down from the header, or from the top of the scrolled details, moves the sheet.
        // Anything else is ordinary scrolling of the details.
        const ok = drag.peek ? true : dy > 0 && (drag.onHead || drag.top);
        if (!ok) { drag = null; return; }
        drag.live = true;
        drag.from = new DOMMatrix(getComputedStyle(panel).transform).m42; // where it is now, even if caught mid-slide
        drag.max = peekDrop();
        panel.classList.add('dragging');
      }
      drag.dy = dy;
      e.preventDefault(); // the sheet moves, not the page
      panel.style.transform = `translateY(${Math.min(drag.max, Math.max(0, drag.from + dy))}px)`; // under the finger, between open and collapsed
    }, { passive: false });
    const end = () => {
      if (!drag) return;
      const { live, dy, t0, peek } = drag;
      drag = null;
      if (!live) return;
      panel.classList.remove('dragging');
      panel.style.transform = ''; // it glides on from where the finger left it
      const fast = Math.abs(dy) / Math.max(1, Date.now() - t0) > 0.5; // a flick counts even if short
      if (!peek && (dy > 70 || (fast && dy > 20))) setPeek(true);
      else if (peek && (dy < -40 || (fast && dy < -15))) setPeek(false);
      swipedAt = Date.now(); // a swipe isn't also a tap on the title
    };
    panel.addEventListener('touchend', end);
    panel.addEventListener('touchcancel', end);
  }

  // ---- Save the route shown (or the segment picked), to load and ride another day (js/savedroutes.js) ----
  const waysOf = (r) => (r.segs?.length ? { segs: r.segs } : r.straight ? { straight: true } : null);
  /** The line on screen: a loaded route's own points, or the A→B option shown */
  const shownPoints = () => (st.gpx && !st.seg ? st.gpx.points : st.res?.route.points);
  const isSaved = () => (st.seg ? !!st.segSaved && st.segSaved === shownPoints() : !!st.saved && st.saved.points === shownPoints());
  function saveUi() {
    const on = isSaved();
    $('rpSave').textContent = on ? '★ Saved' : st.saved && st.gpx && !st.seg ? '☆ Save changes' : '☆ Save';
    $('rpSave').title = on ? 'See your saved routes' : 'Keep this route in the app, to load and ride another day';
    $('rpSave').classList.toggle('on', on);
  }
  function suggestedName() {
    if (st.gpx) return st.seg ? `${st.gpx.name} (${fmtDist(st.seg.d0)}–${fmtDist(st.seg.d1)})` : st.gpx.name;
    const place = (p) => (p?.name && !/^(Pin |My location)/.test(p.name) ? p.name.split(',')[0] : null);
    const a = place(st.A), b = place(st.B);
    return a && b ? `${a} → ${b}` : b ? `To ${b}` : `A→B ${fmtDist(st.res.route.length)}`;
  }
  $('rpSave').onclick = () => {
    if (!st.res) return;
    if (isSaved()) { onOpenSaved?.(); return; }
    const over = st.gpx && !st.seg && st.saved; // a saved route you changed: update it, or keep both
    $('saveTitle').textContent = over ? 'Save changes' : st.seg ? 'Save this segment' : 'Save this route';
    $('saveName').value = over ? st.saved.name : suggestedName();
    $('saveNew').classList.toggle('hidden', !over);
    $('saveGo').textContent = over ? 'Update' : 'Save';
    $('saveName').classList.toggle('from-ride', st.gpx?.ride != null);
    $('saveSheet').showModal();
  };
  $('saveCancel').onclick = () => $('saveSheet').close();
  $('saveNew').onclick = () => save(false);
  $('saveForm').onsubmit = (e) => { e.preventDefault(); save(!$('saveNew').classList.contains('hidden')); };
  async function save(over) {
    const seg = st.seg, points = shownPoints(), route = st.res.route, gpx = st.gpx, saved = st.saved;
    let name = $('saveName').value.trim() || suggestedName();
    if (!over && saved && gpx && !seg && name === saved.name) name = suggestedName() === name ? `${name} (2)` : suggestedName();
    const known = gpx ? gpx.ways : waysOf(route);
    const ways = seg && known?.segs ? { segs: cutSegs(known.segs, seg.d0, seg.d1) } : known;
    // The ground as predicted now, to compare with next time. After a change in Explore it may still be being checked:
    // then it's added as soon as it's ready.
    const ready = route.points === points;
    const ground = ready ? groundNow() : null;
    $('saveGo').disabled = $('saveNew').disabled = true;
    const entry = await saveRoute({ id: over ? saved.id : null, name, points, segs: ways?.segs, straight: ways?.straight, ground, ascent: (ready && route.ascent) ?? null,
      ride: gpx?.ride, edited: !!(gpx?.edited || st.explored || seg),
      kind: gpx?.ride != null ? 'ride' : st.explored ? 'changed' : gpx ? (over ? saved.kind : null) || 'gpx' : 'ab', profile: $('rpProfile').value });
    $('saveGo').disabled = $('saveNew').disabled = false;
    if (!entry) { toast("Couldn't save it: this browser isn't letting dirtType store anything"); return; }
    $('saveSheet').close();
    if (seg) st.segSaved = points;
    else if (shownPoints() === points) {
      st.saved = { id: entry.id, name, points, ground, pending: !ready };
      if (st.gpx) { st.gpx.name = name; $('rpTitle').textContent = name; }
    }
    saveUi(); newsUi();
    toast(`Saved “${name}”. Find it under the bookmark button by the search box`);
    onSaved?.({ entry, points, whole: !seg, offline: $('saveOffline').checked });
    $('saveOffline').checked = false;
  }
  const groundNow = () => groundOf(st.res.chunks, st.res.start + st.departRow * 3600e3);
  /** A saved route you opened: is its ground the same as when you saved it? Says so at the top of the panel. */
  function newsUi() {
    const el = $('rpNews'), s = st.saved;
    const here = s && st.res && !st.seg && isSaved() && st.res.route.points === s.points;
    if (here && s.pending) { s.pending = false; s.ground = groundNow(); setGround(s.id, s.ground); }
    // Saved without a prediction (straight from an Activity): today's is the one to compare with next time
    if (here && s.opened && !s.ground && !s.first && st.res.chunks.some((c) => c.wxSeries)) { s.first = true; setGround(s.id, groundNow()); }
    const on = !!(here && s.opened);
    el.classList.toggle('hidden', !on);
    $('routePanel').classList.toggle('has-news', on);
    if (!on) return;
    const now = groundNow(), then = s.ground;
    const saved = then?.runs.some((r) => r.best != null), fresh = now.runs.some((r) => r.best != null);
    const diff = saved && fresh ? compareGround(then, now) : null;
    const len = st.res.route.length, offline = navigator.onLine === false;
    let head, more = '', cls = '';
    if (!fresh) {
      cls = 'warn';
      head = "<b>Couldn't get the weather,</b> so this isn't up-to-date terrain" + (then ? " and can't be compared with when you saved it." : '.');
    } else if (s.first) {
      head = "<b>New terrain, predicted now.</b> This is the first look at this route. From next time, you're told if the terrain has changed.";
    } else if (!diff || diff.known < len / 2) {
      head = '<b>New terrain, predicted now.</b> There was no weather when you saved this route, so there\'s nothing to compare it with.';
    } else {
      if (diff.changed >= SAME) {
        cls = 'changed';
        head = `<b>Updated terrain:</b> ${fmtDist(diff.changed)} of ${fmtDist(len)} has changed since you saved it ${dayText(then.made)}.`;
        const bits = diff.moves.filter((m) => m.m >= SAME).slice(0, 4).map((m) => `<span>${swatch(m.from)}${ALL[m.from].label} → ${swatch(m.to)}<b>${ALL[m.to].label}</b> ${fmtDist(m.m)}</span>`);
        if (diff.iceNew >= SAME) bits.push(`<span><i class="ice-swatch"></i><b>New ice risk</b> ${fmtDist(diff.iceNew)}</span>`);
        if (diff.iceGone >= SAME) bits.push(`<span><i class="ice-swatch"></i>Ice risk gone ${fmtDist(diff.iceGone)}</span>`);
        more = `<div class="bd-legend">${bits.join('')}</div>` +
          `<div class="news-row"><span>Then</span>${runBar(then)}</div><div class="news-row"><span>Now</span>${runBar(now)}</div>`;
      } else head = `<b>Same terrain</b> as when you saved it ${dayText(then.made)}.${offline ? '' : ' Just checked again.'}`;
      more += `<div class="muted small">Then: leaving ${fmtDay(then.leave)}. Now: leaving ${fmtDay(now.leave)}.</div>`;
    }
    if (offline && fresh) more += '<div class="muted small">No signal: this uses the forecast already on your phone.</div>';
    el.className = `rp-news ${cls}`;
    el.innerHTML = `<div>${head}</div><div class="news-more">${more}</div>`;
  }
  const swatch = (i) => `<i style="background:${ALL[i].color}"></i>`;
  const runBar = (g) => {
    let d = 0;
    return `<div class="bd-bar">${g.runs.map((r) => { const w = r.d1 - d; d = r.d1; return `<i class="${r.ice ? 'icy' : ''}" style="flex:${w};background-color:${r.best == null ? 'transparent' : ALL[r.best].color}"></i>`; }).join('')}</div>`;
  };
  const isToday = (t) => new Date(t).toDateString() === new Date().toDateString();
  const dayText = (t) => (isToday(t) ? 'earlier today' : `on ${new Date(t).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}`);
  const fmtDay = (t) => new Date(t).toLocaleString([], { ...(isToday(t) ? {} : { weekday: 'short', month: 'short', day: 'numeric' }), hour: 'numeric', minute: '2-digit' }) + (isToday(t) ? ' today' : '');

  /** A saved route was renamed or deleted in the list while it's loaded here */
  function savedChanged(id, name) {
    if (st.saved?.id !== id) return;
    if (name == null) st.saved = null;
    else {
      if (st.gpx && isSaved()) { st.gpx.name = name; $('rpTitle').textContent = name; }
      st.saved.name = name;
    }
    if (st.res) saveUi();
  }

  // ---- Bike computer export (js/bikeexport.js): the same terrain as shown here, for the trip as planned ----
  const saveCourse = (make, ext, type) => (ev) => {
    ev?.preventDefault();
    if (!st.res) return;
    const { route, chunks } = st.res;
    try {
      const data = make(route, chunks, (st.gpx?.name || 'dirtType route').slice(0, 15), st.res.start + st.departRow * 3600e3);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([data], { type }));
      const named = ext === 'gpx' && st.gpx?.name ? st.gpx.name.replace(/\s*\+\s*/g, '-plus-').replace(/[^\w.-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') : null; // a .gpx keeps the route's name
      a.download = `${named || 'dirttype-course'}${st.seg ? '-segment' : ''}.${ext}`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      toast(ext === 'gpx' ? 'Saved the route as a .gpx file' : 'Course saved. Import it in the Wahoo or Garmin Connect app');
    } catch (e) { toast("Couldn't make the course file: " + e.message); }
  };
  $('rpFit').onclick = saveCourse(fitCourse, 'fit', 'application/vnd.ant.fit');
  $('rpTcx').onclick = saveCourse(tcxCourse, 'tcx', 'application/vnd.garmin.tcx+xml');
  $('rpGpxOut').onclick = saveCourse(gpxCourse, 'gpx', 'application/gpx+xml');
  $('rpGpxBtn').onclick = saveCourse(gpxCourse, 'gpx', 'application/gpx+xml');
  $('rpGarmin').onclick = () => {
    if (!st.res) return;
    const box = $('rpGarminBox');
    if (!box.classList.contains('hidden')) { box.classList.add('hidden'); return; }
    const g = garminCode(st.res.chunks, st.res.route.length);
    $('rpGarminCode').value = g.parts[0];
    $('rpGarminCode2').value = g.parts[1];
    for (const id of ['rpGarminCode2', 'rpGarminCopy2', 'rpGarminTwo']) $(id).classList.toggle('hidden', !g.parts[1]);
    box.classList.remove('hidden');
    if (g.smoothedTo) toast(`Long route: stretches under ${fmtDist(g.smoothedTo)} were merged to fit the code`);
  };
  const copy = (id) => {
    const t = $(id);
    (navigator.clipboard?.writeText(t.value) ?? Promise.reject()).then(() => toast('Copied'), () => { t.select(); document.execCommand?.('copy'); toast('Copied'); });
  };
  $('rpGarminCopy').onclick = () => copy('rpGarminCode');
  $('rpGarminCopy2').onclick = () => copy('rpGarminCode2');

  /** The full route's results, cut to d0–d1 and measured from the segment's start (you leave at the chosen time from there) */
  function segmentResult(d0, d1) {
    const F = st.full, R = F.route;
    const etaA = R.etaAt ? R.etaAt(d0) : 0;
    const chunks = [];
    for (const c of F.chunks) {
      if (c.d1 <= d0 || c.d0 >= d1) continue;
      const a = Math.max(c.d0, d0), b = Math.min(c.d1, d1);
      if (b - a < 1) continue;
      chunks.push({ ...c, trip: null, d0: a - d0, d1: b - d0, eta: Math.max(0, (c.eta ?? 0) - etaA),
        points: a === c.d0 && b === c.d1 ? c.points : slice(R.points, R.cum, a, b) });
    }
    const points = slice(R.points, R.cum, d0, d1);
    const inner = R.points.filter((p, i) => R.cum[i] >= d0 && R.cum[i] <= d1); // the GPX's own points keep their elevation
    let ascent = null;
    if (inner.length > 1 && inner.every((p) => p.ele != null)) { ascent = 0; for (let i = 1; i < inner.length; i++) ascent += Math.max(0, inner[i].ele - inner[i - 1].ele); }
    const route = {
      points, cum: cumulative(points), length: d1 - d0, ascent,
      duration: R.etaAt ? R.etaAt(d1) - etaA : (d1 - d0) / 1.3,
      profileLabel: `${fmtDist(d0)}–${fmtDist(d1)} of ${R.profileLabel}`,
    };
    return { ...F, route, chunks };
  }

  // ---- Explore off a route: check the ground nearby, then add trails to it ----
  // One tap on a trail adds it (the smallest loop back to the route). A tap on the route starts a cut: tap trails,
  // then the route again to rejoin. Every change goes straight into the route; the bar has Undo and Done.
  // Each addition is drawn over the route: the new stretch glows, and any bit it cuts stays on the map as red dots.
  map.createPane('explorePane').style.zIndex = 390; // under the route's own lines (overlayPane is 400)
  const exploreLayer = L.layerGroup().addTo(map); // added loops
  const trailsLayer = L.layerGroup().addTo(map); // trails you can tap
  const pendingLayer = L.layerGroup().addTo(map); // points tapped but not connected yet
  map.createPane('suggestPane').style.zIndex = 395; // over the blue trails, under the route
  const suggestLayer = L.layerGroup().addTo(map); // suggested loops

  // A→B result: Explore turns the route shown into your own route (like an uploaded one), then explores it.
  // The A/B pins and other route options go; Clear starts a new A→B.
  function adoptAB() {
    const r = st.res.route;
    const saved = st.saved?.points === r.points ? st.saved : null;
    const name = saved?.name || `A→B ${fmtDist(r.length)}`;
    removePins(); dropVias();
    st.alts = null; st.altSel = 0; st.modeNote = null; renderModeNote();
    $('rpAlts').classList.add('hidden'); $('rpEdit').classList.add('hidden');
    st.gpx = { name, points: r.points.map((q) => ({ lat: q.lat, lon: q.lon, ...(q.ele != null ? { ele: q.ele } : {}) })), ways: waysOf(r) };
    if (saved) saved.points = st.gpx.points; else st.saved = null;
    st.full = st.res; st.seg = null; st.segPicking = null; st.explored = null;
    $('routePanel').classList.add('gpx');
    $('rpSeg').classList.remove('hidden');
    $('rpTitle').textContent = name;
    modeUi(); segUi();
    onRoute?.(r, name);
  }
  /** An A→B result gets the same box at the top as an uploaded route, with the Explore button (no segment picking) */
  function abUi() {
    if (st.gpx) return;
    $('rpSeg').classList.toggle('hidden', !st.res);
    segUi();
  }

  $('rpExplore').onclick = () => {
    if (st.explore) { endExplore(); return; }
    if (!st.gpx && st.res) adoptAB(); // A→B: the route shown becomes your own route first
    if (!st.full) { toast('Wait for the route to finish loading'); return; }
    if (st.seg) { st.seg = null; removePins(); st.res = st.full; render(); }
    st.segPicking = null;
    // Trails added earlier carry on (Undo in the bar can take them off too)
    const kept = st.explored;
    st.explore = { base: kept?.base ?? { name: st.gpx.name, points: st.gpx.points, ways: st.gpx.ways }, adds: kept ? kept.adds.slice() : [],
      pending: [], busy: false, checking: 0, queue: null, sugg: [] };
    drawExplore(); drawRouteOnMap();
    $('routePanel').classList.add('exploring');
    document.body.classList.add('exploring');
    segUi();
    close(); // the map is the point now; the Route button brings the details back
    if (map.getZoom() < 14) map.setZoom(14); // close enough to see and tap trails
    exploreBar();
    showTrails();
    loadAround();
    suggestSoon(300);
  };

  const curRoute = () => { const pts = st.gpx.points; return { points: pts, cum: cumulative(pts) }; };

  // One tap adds: a tap on a trail adds it at once by the smallest loop back to the route. A tap on the route starts
  // a cut: tap trails, then the route again where to rejoin, and it connects on that tap. No Connect, no Keep.
  /** May you go here, the way you're travelling? (A car isn't checked: trails aren't for cars anyway) */
  const can = (tags) => { const m = $('rpProfile').value; return m === 'car' || allowed(tags, m === 'hike' ? 'hike' : 'bike'); };
  const banned = () => ($('rpProfile').value === 'hike' ? 'walking' : 'bikes');

  function exploreTap(p) {
    const ex = st.explore;
    if (ex.busy) { ex.queue = p; return; } // still joining the last tap: this one goes next
    const onIt = nearRouteNow(curRoute(), p);
    const nw = tapWay(p, onIt);
    if (!nw) {
      if (mapLoadingAtTap(p)) { flash('Loading the trail map here… tap again in a moment'); ensureArea(p, 1500, { background: false }).catch(() => {}); return; }
      if (onIt) { flash("Your route isn't on a mapped way here, so it can't be joined here. Tap it along a mapped trail or road"); return; }
      checkGround(p, () => ({ note: 'No mapped trail or road here. Tap a <b class="ex-blue">blue trail</b> or a road to ride it.' }));
      return;
    }
    const pt = addPoint(p, nw.way, onIt);
    const pend = ex.pending, startedOnRoute = pend[0].onRoute;
    if (onIt && pend.length === 1) { exploreBar(); return; } // leaving the route here: now the trails
    if (!startedOnRoute || onIt || pend.length >= MAX_POINTS) { connect(); return; } // a trail on its own, or the rejoin tap
    exploreBar(); // a trail on the way: tap more, or the route to rejoin
    return pt;
  }

  /** The way a tap means: a trail within ~35 m first (the blue lines), else any mapped way within ~20 m. On the route, the route's own way. */
  function tapWay(p, onIt) {
    let best = null;
    for (const w of graph.ways.values()) {
      if (!w.nodes.length) continue;
      const trail = isTrail(w.tags) && !/^(sidewalk|crossing)$/.test(w.tags.footway || '');
      const lim = onIt ? 30 : trail ? 35 : 25;
      const g = nearWay(w, p, lim);
      if (g == null) continue;
      const score = g - (trail && !onIt ? 15 : 0);
      if (!best || score < best.score) best = { way: w, score };
    }
    return best;
  }
  const wayBoxes = new WeakMap();
  function nearWay(w, p, lim) {
    let bx = wayBoxes.get(w);
    if (!bx || bx.n0 !== w.nodes.length) {
      let s = 90, n = -90, west = 180, e = -180;
      for (const id of w.nodes) { const q = graph.nodes.get(id); if (!q) continue; s = Math.min(s, q.lat); n = Math.max(n, q.lat); west = Math.min(west, q.lon); e = Math.max(e, q.lon); }
      wayBoxes.set(w, (bx = { s, n, w: west, e, n0: w.nodes.length }));
    }
    const dLat = lim / 111000, dLon = lim / (111000 * Math.cos((p.lat * Math.PI) / 180));
    if (p.lat < bx.s - dLat || p.lat > bx.n + dLat || p.lon < bx.w - dLon || p.lon > bx.e + dLon) return null;
    const g = snapToWay(graph, w, p);
    return g && g.dist <= lim ? g.dist : null;
  }
  const mapLoadingAtTap = (p) => !nearAnyLoaded(p);
  const nearAnyLoaded = (p) => { for (const w of graph.ways.values()) if (nearWay(w, p, 400) != null) return true; return false; };

  function addPoint(p, way, onRoute = false) {
    const ex = st.explore;
    const g = snapToWay(graph, way, p);
    const pt = { p: g ? g.p : p, way, onRoute };
    ex.pending.push(pt);
    drawPending();
    return pt;
  }

  /** The tapped points of a cut in progress (numbered rings) and the trail each sits on, highlighted */
  function drawPending() {
    pendingLayer.clearLayers();
    const ex = st.explore;
    if (!ex) return;
    ex.pending.forEach((pt, i) => {
      if (!pt.onRoute) {
        const ll = pt.way.nodes.map((id) => graph.nodes.get(id)).filter(Boolean).map((q) => [q.lat, q.lon]);
        L.polyline(ll, { pane: 'explorePane', color: '#38c8ff', weight: 7, opacity: 0.85, interactive: false }).addTo(pendingLayer);
      }
      L.marker([pt.p.lat, pt.p.lon], { interactive: false, zIndexOffset: 850,
        icon: L.divIcon({ className: '', iconSize: [26, 26], html: `<div class="ex-num ex-pending${pt.onRoute ? ' ex-on-route' : ''}">${pt.onRoute ? (i ? '⤵' : '⤴') : i}</div>` }) }).addTo(pendingLayer);
    });
    if (ex.pending.length > 1) L.polyline(ex.pending.map((pt) => [pt.p.lat, pt.p.lon]), { color: '#38c8ff', weight: 2, opacity: 0.8, dashArray: '3 6', interactive: false }).addTo(pendingLayer);
  }

  /** Join the pending points into the route. The route changes at once; the ground check follows in the background. */
  async function connect() {
    const ex = st.explore;
    if (!ex || ex.busy || !ex.pending.length) return;
    ex.busy = true; ex.flash = null;
    map.closePopup();
    exploreBar('Joining it to your route…');
    try {
      // The map around each point, if it isn't in yet (a few seconds at most)
      await Promise.race([Promise.all(ex.pending.map((pt) => ensureArea(pt.p, 1500).catch(() => {}))), new Promise((r) => setTimeout(r, 6000))]);
      if (st.explore !== ex) return;
      const before = st.gpx.points, cum = cumulative(before);
      const loop = findLoopVia(graph, { points: before, cum }, ex.pending, { can: ex.pending.every((pt) => can(pt.way.tags)) ? can : null }); // tapped it anyway: then ride it
      if (loop.error) {
        const msg = {
          onRoute: 'Tap trails too, or your route again further along to cut that stretch',
          tooClose: 'Those two route points are too close together to cut anything',
          noWay: "That trail doesn't join back to your route within 5 km on the map",
          noLink: `No mapped way from point ${loop.stop} to point ${loop.stop + 1}`,
          noTrail: 'No mapped trail there',
        }[loop.error];
        // A single trail that won't join: drop it. A cut in progress: drop only the last tap, so the rest can carry on.
        if (ex.pending.length === 1 || !ex.pending[0].onRoute) ex.pending = [];
        else ex.pending.pop();
        drawPending();
        flash(msg, 5000);
        return;
      }
      const name = ex.pending.filter((pt) => !pt.onRoute).map((pt) => pt.way.tags.name).find(Boolean);
      const pend = ex.pending;
      ex.pending = [];
      ex.busy = false;
      applyLoop(loop, pend, name);
    } catch (e) {
      console.error(e);
      ex.pending = []; drawPending();
      flash('Could not join that: ' + e.message);
    } finally {
      if (st.explore === ex) {
        ex.busy = false;
        if (!ex.flash) exploreBar();
        if (ex.queue) { const q = ex.queue; ex.queue = null; exploreTap(q); }
      }
    }
  }

  /** Put a found loop into the route (the route as it is now: a0/a1 are along it) */
  function applyLoop(loop, pending, name) {
    const ex = st.explore;
    const before = st.gpx.points, cum = cumulative(before);
    const skippedPts = loop.skipped > 5 ? slice(before, cum, loop.a0, loop.a1) : null;
    ex.adds.push({ before, loop, skippedPts, pending });
    ex.adds[ex.adds.length - 1].ways = st.gpx.ways; // the router's ways fit the line before this change only
    st.gpx = { ...st.gpx, points: spliceLoop(before, cum, loop), ways: null };
    syncName();
    drawPending(); drawExplore();
    showLoop(loop);
    const no = pending.some((pt) => !pt.onRoute && pt.way && !can(pt.way.tags));
    flash(`${no ? `⛔︎ The map says no ${banned()} there. ` : ''}Added ${fmtDist(loop.length)}${name ? ` on ${name}` : ''}${loop.spur ? ' (out and back: dead end)' : ''}${loop.skipped > 20 ? `, cut ${fmtDist(loop.skipped)}` : ''}`, no ? 7000 : 4000);
    recheck();
    suggestSoon();
  }

  // ---- Suggestions: the best few dirt loops off the route in view, drawn orange; tap one to add it ----
  const isDirtWay = (t) => isTrail(t) && !/^(sidewalk|crossing)$/.test(t.footway || '') && (surfaceInfo(t).pavedProb ?? 0) < 0.5;
  let suggestT = null, suggestRun = 0;
  /** keep: the route didn't change (the map moved), so the ones shown stay until the new ones are ready */
  function suggestSoon(ms = 600, { keep = false } = {}) {
    clearTimeout(suggestT);
    suggestRun++; // anything running is out of date now
    if (!keep) { suggestLayer.clearLayers(); if (st.explore) st.explore.sugg = []; }
    suggestT = setTimeout(suggest, ms);
  }
  async function suggest() {
    const ex = st.explore;
    if (!ex || map.getZoom() < 13) return;
    const run = ++suggestRun;
    const b = map.getBounds();
    const pts = st.gpx.points;
    const found = await suggestLoops(graph, { points: pts, cum: cumulative(pts) },
      { box: { s: b.getSouth(), n: b.getNorth(), w: b.getWest(), e: b.getEast() }, isDirt: isDirtWay, can, stop: () => run !== suggestRun || st.explore !== ex || st.gpx.points !== pts });
    if (!found || run !== suggestRun || st.explore !== ex) return;
    ex.sugg = found;
    drawSuggestions();
    if (!ex.busy && !ex.flash) exploreBar();
  }
  function drawSuggestions() {
    suggestLayer.clearLayers();
    const ex = st.explore;
    if (!ex) return;
    ex.sugg.forEach((sg) => {
      const d = sg.loop.detour, ll = d.map((q) => [q.lat, q.lon]);
      L.polyline(ll, { pane: 'suggestPane', color: '#0e0f11', weight: 8, opacity: 0.55, interactive: false }).addTo(suggestLayer);
      L.polyline(ll, { pane: 'suggestPane', color: '#ffb020', weight: 4.5, opacity: 0.95, dashArray: '8 7', interactive: false }).addTo(suggestLayer);
      // The chip sits on the loop, in view, as far along it from the route as it can
      const size = map.getSize();
      const fits = (q) => { const c = map.latLngToContainerPoint([q.lat, q.lon]); return c.x > 60 && c.x < size.x - 60 && c.y > 70 && c.y < size.y - 90; };
      let far = d[Math.floor(d.length / 2)], best = -1;
      d.forEach((q, i) => { const k = Math.min(i, d.length - 1 - i); if (k > best && fits(q)) { best = k; far = q; } });
      const m = L.marker([far.lat, far.lon], { zIndexOffset: 900, keyboard: false,
        icon: L.divIcon({ className: '', iconSize: [0, 0], html: `<div class="ex-sug">+${fmtDist(sg.newDirt)} dirt</div>` }) }).addTo(suggestLayer);
      m.on('click', (e) => { L.DomEvent.stopPropagation(e); takeSuggestion(sg); });
    });
  }
  function takeSuggestion(sg) {
    const ex = st.explore;
    if (!ex || ex.busy || ex.pending.length) { if (ex?.pending.length) flash('Finish or cancel the cut first'); return; }
    if (!ex.sugg.includes(sg)) return; // the route changed since
    const name = [...sg.loop.wayIds].map((id) => graph.ways.get(id)?.tags.name).find(Boolean);
    map.closePopup();
    applyLoop(sg.loop, [], name);
  }

  /** The ground on the changed route, in the background. A newer change cancels an older check (analyze aborts it). */
  function recheck() {
    const ex = st.explore;
    if (!ex) { analyze({ fit: false }); return; }
    ex.checking = (ex.checking || 0) + 1;
    if (!ex.flash) exploreBar();
    analyze({ fit: false }).finally(() => { if (st.explore === ex) { ex.checking--; if (!ex.flash && !ex.busy) exploreBar(); } });
  }

  /** A short note in the explore bar (where a toast would cover its buttons), then back to the totals */
  function flash(msg, ms = 3500) {
    const ex = st.explore;
    if (!ex) { toast(msg); return; }
    ex.busy = false;
    ex.flash = msg;
    exploreBar(msg);
    setTimeout(() => { if (st.explore === ex && ex.flash === msg) { ex.flash = null; if (!ex.busy) exploreBar(); } }, ms);
  }

  /** Undo: a cut in progress first (its last tap), else the last addition */
  function undoTrail() {
    const ex = st.explore;
    if (!ex) return;
    if (ex.pending.length) { ex.pending.pop(); drawPending(); exploreBar(); return; }
    const last = ex.adds.pop();
    if (!last) return;
    st.gpx = { ...st.gpx, points: last.before, ways: last.ways };
    syncName();
    drawExplore(); drawPending();
    flash(`Took off ${fmtDist(last.loop.length)}`, 2500);
    recheck();
    suggestSoon();
  }

  /** The route's name says what was added, as you go (there's no Keep: what you add is in the route) */
  function syncName() {
    const ex = st.explore;
    st.explored = ex.adds.length ? { base: ex.base, adds: ex.adds } : null;
    st.gpx = { ...st.gpx, name: exploredName(ex.base) };
    $('rpTitle').textContent = st.gpx.name;
  }

  /** Stop exploring. What was added stays in the route (Undo last trail and Original route are in the panel).
   *  drop: the route is being cleared anyway, so only tidy up. */
  function endExplore({ drop = false } = {}) {
    const ex = st.explore;
    if (!ex) return;
    st.explore = null;
    exploreLayer.clearLayers(); trailsLayer.clearLayers(); pendingLayer.clearLayers(); suggestLayer.clearLayers();
    clearTimeout(suggestT); suggestRun++;
    if (st.res && !drop) drawRouteOnMap(); // the route's popups back on
    $('exploreBar').classList.add('hidden');
    $('routePanel').classList.remove('exploring');
    document.body.classList.remove('exploring');
    if (!st.gpx || drop) return; // the route itself is being cleared
    st.explored = ex.adds.length ? { base: ex.base, adds: ex.adds } : null;
    st.gpx = { ...st.gpx, name: exploredName(ex.base) };
    $('rpTitle').textContent = st.gpx.name;
    if (st.full) onRoute?.(st.full.route, st.gpx.name); // the ride and exports carry the new name
    segUi();
  }
  const exploredName = (base) => {
    const e = st.explored;
    if (st.saved?.points === st.gpx.points) return st.saved.name; // saved like this: the name you gave it
    return e ? `${e.base.name} + ${e.adds.length} trail${e.adds.length > 1 ? 's' : ''}` : base.name;
  };

  // After Keep: take the last addition off, or go back to the route as uploaded (the Route panel's explore box)
  $('rpExploreUndo').onclick = () => {
    const e = st.explored;
    if (!e || st.explore) return;
    const last = e.adds.pop();
    if (!e.adds.length) st.explored = null;
    st.gpx = { ...st.gpx, points: last.before, ways: last.ways };
    st.gpx.name = exploredName(e.base);
    $('rpTitle').textContent = st.gpx.name;
    segUi();
    toast(st.explored ? 'Took the last added trail off' : 'Back to the route as you loaded it');
    analyze({ fit: false });
  };
  $('rpExploreOrig').onclick = () => {
    const e = st.explored;
    if (!e || st.explore) return;
    st.explored = null;
    st.gpx = { ...st.gpx, points: e.base.points, ways: e.base.ways };
    st.gpx.name = exploredName(e.base);
    $('rpTitle').textContent = st.gpx.name;
    segUi();
    toast('Back to the route as you loaded it');
    analyze({ fit: false });
  }

  function exploreBar(note = null) {
    const ex = st.explore, bar = $('exploreBar');
    if (!ex) { bar.classList.add('hidden'); return; }
    const n = ex.adds.length, pend = ex.pending;
    const added = ex.adds.reduce((s, a) => s + a.loop.length, 0), skipped = ex.adds.reduce((s, a) => s + a.loop.skipped, 0);
    let what, btns;
    if (pend.length && pend[0].onRoute) {
      const k = pend.length - 1;
      what = k ? `<b>${k} trail${k > 1 ? 's' : ''}</b>: tap more, or <b class="ex-blue">your route</b> to rejoin it` : 'Now tap the <b class="ex-blue">trails</b> to ride, then your route to rejoin it';
      btns = '<button data-x="cancel">Cancel</button>' + (k ? '<button data-x="connect" class="primary">⤴ Loop back</button>' : '');
    } else {
      what = map.getZoom() < 13 ? 'Zoom in to see the trails'
        : n ? `<b>+${fmtDist(added)}</b> · ${n} trail${n > 1 ? 's' : ''}${skipped > 20 ? ` · cuts ${fmtDist(skipped)}` : ''}`
        : ex.sugg?.length ? `Tap an <b class="ex-orange">orange</b> suggestion, or any <b class="ex-blue">trail</b> or road to ride it`
        : 'Tap any <b class="ex-blue">trail</b> or road to ride it; the bit of route it bypasses is cut';
      btns = (n ? '<button data-x="undo">↶ Undo</button>' : '') + '<button data-x="done" class="primary">Done</button>';
    }
    const working = ex.busy || ex.checking > 0;
    bar.innerHTML = `<div class="ex-msg"><span class="ex-dot${working ? ' busy' : ''}"></span><span>${note ? esc(note) : what}</span></div><div class="ex-btns">${btns}</div>`;
    bar.querySelectorAll('button').forEach((b) => b.disabled = !!ex.busy);
    bar.classList.remove('hidden');
  }
  $('exploreBar').addEventListener('click', (e) => {
    const x = e.target.closest('button')?.dataset.x;
    if (!x || st.explore?.busy) return;
    if (x === 'undo') undoTrail();
    else if (x === 'done') { const n = st.explore.adds.length; endExplore(); if (n) toast('Ride it, save it or export it from the Route panel'); }
    else if (x === 'connect') connect();
    else if (x === 'cancel') { st.explore.pending = []; map.closePopup(); drawPending(); exploreBar(); }
  });
  for (const ev of ['click', 'dblclick', 'touchstart', 'pointerdown', 'wheel']) L.DomEvent.on($('exploreBar'), ev, L.DomEvent.stopPropagation);

  /** The additions, over the route: a glow under each new stretch, the skipped bits of the original dotted, numbered taps */
  function drawExplore() {
    exploreLayer.clearLayers();
    const ex = st.explore;
    if (!ex) return;
    ex.adds.forEach((a, i) => {
      const ll = a.loop.detour.map((q) => [q.lat, q.lon]);
      L.polyline(ll, { pane: 'explorePane', color: '#38c8ff', weight: 17, opacity: 0.38, lineJoin: 'round', lineCap: 'round', interactive: false }).addTo(exploreLayer);
      L.polyline(ll, { pane: 'explorePane', color: '#38c8ff', weight: 10, opacity: 0.9, lineJoin: 'round', lineCap: 'round', interactive: false }).addTo(exploreLayer);
      if (a.skippedPts) L.polyline(a.skippedPts.map((q) => [q.lat, q.lon]), { color: '#ff5a5f', weight: 4, opacity: 0.95, dashArray: '1 8', lineCap: 'round' })
        .bindTooltip(`Cut from the route by addition ${i + 1} (${fmtDist(a.loop.skipped)})`, { sticky: true }).addTo(exploreLayer);
      // Where the loop leaves and rejoins your route
      for (const d of [a.loop.detour[0], a.loop.detour[a.loop.detour.length - 1]]) {
        L.circleMarker([d.lat, d.lon], { radius: 6, color: '#f1f3f5', weight: 2.5, fillColor: '#38c8ff', fillOpacity: 1, interactive: false }).addTo(exploreLayer);
      }
    });
  }

  /** The new loop in view, clear of the search bar and the explore bar */
  function showLoop(loop) {
    const b = L.latLngBounds(loop.detour.map((q) => [q.lat, q.lon]));
    if (map.getBounds().pad(-0.1).contains(b)) return; // in view already: keep the map still while you tap on
    map.fitBounds(b, { paddingTopLeft: [20, 70], paddingBottomRight: [70, 120], maxZoom: Math.max(16, map.getZoom()) });
  }

  /** Mapped trails in view, drawn clearly so it's plain what can be tapped. Redrawn as the map moves. */
  function showTrails() {
    trailsLayer.clearLayers();
    if (!st.explore || map.getZoom() < 13) return;
    const view = map.getBounds().pad(0.2);
    let n = 0;
    for (const w of graph.ways.values()) {
      if (!isTrail(w.tags) || /^(sidewalk|crossing)$/.test(w.tags.footway || '')) continue;
      const ll = [];
      let inView = false;
      for (const id of w.nodes) { const q = graph.nodes.get(id); if (!q) continue; ll.push([q.lat, q.lon]); if (!inView && view.contains(ll[ll.length - 1])) inView = true; }
      if (!inView) continue;
      // Dirt and gravel stand out; paved paths are there too, but quieter
      const paved = (surfaceInfo(w.tags).pavedProb ?? 0) >= 0.5;
      if (!can(w.tags)) { // not for you: there, but plainly not one of the blue ones
        L.polyline(ll, { pane: 'explorePane', color: '#ff6b5e', weight: 2, opacity: 0.8, dashArray: '2 7', interactive: false }).addTo(trailsLayer);
        if (++n > 2500) break;
        continue;
      }
      L.polyline(ll, { pane: 'explorePane', color: '#0b2a36', weight: paved ? 4 : 7, opacity: paved ? 0.4 : 0.75, interactive: false }).addTo(trailsLayer);
      L.polyline(ll, { pane: 'explorePane', color: '#38c8ff', weight: paved ? 1.8 : 3.5, opacity: paved ? 0.55 : 0.95, dashArray: paved ? '5 5' : null, interactive: false }).addTo(trailsLayer);
      if (++n > 2500) break;
    }
  }
  /** Exploring past the route corridor: fetch the trail map where you look (gently, in the background) */
  function loadAround() {
    if (!st.explore || map.getZoom() < 13) return;
    const c = map.getCenter();
    ensureArea({ lat: c.lat, lon: c.lng }, 1500, { background: true }).catch(() => {});
  }
  let trailsT = null;
  const trailsSoon = () => { if (!st.explore) return; clearTimeout(trailsT); trailsT = setTimeout(() => { showTrails(); if (!st.explore.busy && !st.explore.flash) exploreBar(); }, 250); };
  map.on('moveend', () => { trailsSoon(); loadAround(); if (st.explore && !st.explore.busy) suggestSoon(800, { keep: true }); });
  onGraphChange(() => { trailsSoon(); if (st.explore && !st.explore.busy) suggestSoon(1200, { keep: true }); });

  /** Back from a test ride: the panel open at the route options (or the route's details), with every route in view */
  function showRoutes() {
    open();
    $('routePanel').classList.remove('peek');
    const box = !$('rpAlts').classList.contains('hidden') ? $('rpAlts') : $('rpResults');
    setTimeout(() => box.scrollIntoView({ block: 'start', behavior: 'smooth' }), 0);
    fitShown(true);
  }
  /** The route shown and what was predicted along it (whole, even with a segment picked), for a ride to be checked against */
  function planned() {
    const r = st.full || st.res;
    return r && !r.asOf ? { points: r.route.points, etaAt: r.route.etaAt, chunks: r.chunks, at: r.at } : null;
  }
  return { open, close, clear, setPoint, planned, showRoute, showRoutes, savedChanged,
    savedId: () => (st.saved && st.saved.points === (st.gpx ? st.gpx.points : st.res?.route.points) ? st.saved.id : null),
    handleMapClick, hasGpx: () => !!st.gpx, exploring: () => !!st.explore,
    routeCount: () => (st.res ? (!st.gpx && st.alts?.length) || 1 : 0), isOpen: () => !$('routePanel').classList.contains('hidden') };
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
