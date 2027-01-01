// dirtType: what's the ground like here, and what's coming up?

import { ensureArea, onGraphChange, mapLoadingAt, blendOffWay, graph, allowed, mapSourceStatus } from './osm.js';
import { onSoilArrived } from './soil.js';
import { onSoilClimateArrived } from './weather.js';
import { matchPosition, traceAhead, nearestWay, bestWayFor, onAnyWay, RouteFollower } from './lookahead.js';
import { assessPath, assessPoint, assessWaysInView, timeline, evaluate } from './assess.js';
import { attachSearch } from './search.js';
import { initRoutePanel } from './routeui.js';
import { cellColor } from './heatmap.js';
import { riskWindows, fmtWindow, fmtHour, ICE_KINDS } from './roadwx.js';
import { ALL, ROAD_INDEX, ICE, priorDist, fuse, summarize, fuseHazard, hasHazard } from './model.js';
import { MotionSensor, VibrationAnalyzer, SurfaceSense, liveEstimate, simulatedRms } from './vibration.js';
import { keep } from './store.js';
import { initUpdates } from './update.js';
import { addReport, noteModel, trailsLearned, loadReports, removeReports, clearReports, exportReports } from './reports.js';
import { newTrip, saveTrip, loadTrip, clearTrip, tripGpx, rideFromGpx } from './trip.js';
import { listRides, loadRide, saveRide, deleteRide } from './rides.js';
import { dayFrom, dayText, groundText } from './journal.js';
import { LockedPlan, mapPrediction, conditionsOf, lockedAt, pickAsks, saidOn, saidAt, learnable, conditionsAt } from './check.js';
import { answersOf, score, words as scoreWords } from './scorecard.js';
import { LiveSource, ReplaySource, Odometer, parseGpx } from './tracker.js';
import { drawStrip, eleAlong } from './strip.js';
import { drawDistWave } from './wave.js';
import { reviewTrack, summaryAt, indexAt } from './review.js';
import { sameRoute } from './compare.js';
import { initCompare } from './compareui.js';
import { haversine, fmtDist, fmtEle, slice, bearing, pointAt, nearestOnPolyline } from './geo.js';
import { areaBoxes, download } from './offline.js';
import { initLibrary, rowMenu, wireRowMenus } from './library.js';
import { listRoutes, loadSavedRoute, saveRoute, deleteRoute, renameRoute, ridePoints } from './savedroutes.js';
import { gpxRoute, knownWays } from './route.js';
import { vectorBaseLayer } from './basemap.js';
import { isWide, isUpright } from './layout.js';
import { initDocs } from './docs.js';

let offJob = null; // a running "save for offline" download ({ aborted })

const $ = (id) => document.getElementById(id);
const AHEAD = 2000; // meters to look ahead along a loaded route
const GUESS = 1000; // live GPS without a route: how far to follow the trail you're on (a guess, so kept short)
const SHORT = ['FRM', 'TCK', 'SFT', 'MUD', 'SLP', 'ROAD'];
const DEMO_ROUTE = 'samples/calmer-than.gpx';
// Home-screen app on iPhone: iOS sometimes reports a page height shorter than the screen (it leaves out the
// status bar it draws over the page), which left an empty band under the bottom bar. Size the app to the whole
// screen there. In a browser tab, or an app window narrower than the screen (iPad split view), leave it alone.
function fitScreen() {
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  const root = document.documentElement;
  if (!standalone) { root.style.removeProperty('--app-h'); return; }
  const portrait = matchMedia('(orientation: portrait)').matches;
  const sw = portrait ? Math.min(screen.width, screen.height) : Math.max(screen.width, screen.height);
  const sh = portrait ? Math.max(screen.width, screen.height) : Math.min(screen.width, screen.height);
  const full = Math.abs(window.innerWidth - sw) < 2 ? sh : 0; // the window spans the screen: it's the whole screen
  root.style.setProperty('--app-h', Math.max(window.innerHeight, full) + 'px');
}
fitScreen();
window.addEventListener('resize', fitScreen);
window.addEventListener('orientationchange', () => setTimeout(fitScreen, 300));

const APP_VERSION = 'v72 · 2027-01-01'; // shown in the tools panel, so you can tell which version the phone runs

const state = {
  mode: localStorage.getItem('dirttype:mode') || 'bike',
  source: null, live: false, sim: false,
  fix: null, prevFix: null, traveled: 0,
  match: null, route: null, simRoute: null, // simRoute: the path of a test ride started from a map tap
  chunks: [], chunksAt: 0, refreshing: false, refreshPending: false, lastRefreshPt: null, lastRefreshT: 0,
  here: null, history: [],
  follow: true, picking: false, inspectPt: null,
  asOf: null,
  vibe: { enabled: false, real: null, lastRms: null, lastT: 0, analyzer: new VibrationAnalyzer(), sense: new SurfaceSense() },
  simCfg: { offset: 0, patchUntil: -1 },
  wakeLock: null,
  trip: null, // live GPS recording (see js/trip.js), also kept on the phone until its summary is closed
  hiddenAt: 0, // when the page was last hidden during a live ride
  away: null, // back from a lock, another app or a reload, waiting for good GPS: { from: last fix before, back }
  gap: false, // the next recorded point comes after a stretch that wasn't recorded
  plan: null, // the analyzed route's predictions, locked in for the ride being recorded (js/check.js)
  review: null, // looking back over a ride: { trip, track, kept, checking }. kept: it's saved, or came from a file
};
const now = () => state.asOf?.getTime() ?? Date.now();

// ---------- Map ----------
// Keep popups clear of the search bar at the top of the map
L.Popup.prototype.options.autoPanPaddingTopLeft = L.point(10, 70);
L.Popup.prototype.options.maxWidth = 320;
const map = L.map('map', { zoomControl: false, attributionControl: true }).setView([39.5, -98.5], 4);
// The map's box changes when the cards around it grow or shrink (not only on window resize): keep Leaflet's size in step,
// or fitting a route leaves its ends hidden under the cards.
if ('ResizeObserver' in window) new ResizeObserver(() => map.invalidateSize({ pan: false })).observe(map.getContainer());
L.control.zoom({ position: 'topright' }).addTo(map);
const OSM_CREDIT = '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';
// The ground colours come from the weather, so its credit (Open-Meteo asks for a link beside its data) stays on the map
map.attributionControl.addAttribution('<a href="https://open-meteo.com/" target="_blank" rel="noopener">Weather data by Open-Meteo.com</a>');
const baseLayers = {
  street: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: `© ${OSM_CREDIT}`,
  }),
  topo: L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
    maxZoom: 17, attribution: `© ${OSM_CREDIT}, SRTM | © <a href="https://opentopomap.org" target="_blank" rel="noopener">OpenTopoMap</a> (CC-BY-SA)`,
  }),
  vector: vectorBaseLayer(L), // drawn on the phone; the one "Save for offline" keeps
};
let layerName = localStorage.getItem('dirttype:layer') || 'street';
if (!baseLayers[layerName]) layerName = 'street';
baseLayers[layerName].addTo(map);
// With no signal, picture tiles you haven't looked at fail: draw the saved vector map under them to fill the gaps.
// Any failed tile counts, not only when the phone says it's offline (on a weak signal it often says it's online).
const gapFill = vectorBaseLayer(L, { zIndex: 0 });
for (const name of ['street', 'topo']) {
  baseLayers[name].on('tileerror', () => {
    if (layerName === name && !map.hasLayer(gapFill)) gapFill.addTo(map);
  });
}
window.addEventListener('online', () => { if (map.hasLayer(gapFill)) map.removeLayer(gapFill); });

const paintLayer = L.layerGroup().addTo(map);
const routeLayer = L.layerGroup().addTo(map);
const historyLayer = L.layerGroup().addTo(map);
const aheadLayer = L.layerGroup().addTo(map);
const reportLayer = L.layerGroup().addTo(map);
let youMarker = null;

function youIcon(heading) {
  const rot = heading ?? 0;
  const arrow = heading != null ? `<path class="you-arrow" d="M11 1 L16 12 L11 9.5 L6 12 Z" fill="#fff" transform="rotate(${rot} 11 11)"/>` : '';
  return L.divIcon({
    className: '',
    iconSize: [22, 22],
    html: `<svg class="you-icon" viewBox="0 0 22 22"><circle cx="11" cy="11" r="8" fill="#b8875a" stroke="#f1f3f5" stroke-width="2.5"/>${arrow}</svg>`,
  });
}

map.on('dragstart', () => {
  if (state.live || state.sim) { state.follow = false; $('recenter').classList.remove('hidden'); }
});
$('recenter').onclick = () => {
  state.follow = true; $('recenter').classList.add('hidden');
  if (state.fix) map.setView([state.fix.lat, state.fix.lon], Math.max(map.getZoom(), 16));
};
map.on('click', (e) => {
  const p = { lat: e.latlng.lat, lon: e.latlng.lng };
  if (routeUI?.handleMapClick(p)) return;
  if (state.review && reviewTap(e)) return;
  if (state.picking) { state.picking = false; mapMsg(null); startAutoRide(p); }
  else inspect(p);
});

// ---------- Legend and report buttons ----------
$('legend').innerHTML = ALL.map((l) => `<span><i style="background:${l.color}"></i>${l.label}</span>`).join('') +
  `<span><i class="ice-swatch"></i>❄︎ ${ICE.label} (flag)</span>`;
$('reportButtons').innerHTML = ALL.map((l, i) =>
  `<button value="${i}" style="background:${l.color}">${l.label}<small>${l.desc.split('.')[0]}</small></button>`).join('') +
  `<button value="icy" class="report-icy">❄︎ Icy / frozen<small>Ice, frost or frozen ground here</small></button>`;
// Top card: the chance of each ground type, drawn as one flowing waveform (js/wave.js), labels underneath
$('dist').innerHTML = `<canvas id="distWave" class="dist-wave"></canvas><div class="dist-lbls">${ALL.map((l) => `<span style="--c:${l.color}">${l.label}</span>`).join('')}</div>`;
const wave = { from: null, to: null, ghost: null, t0: 0, raf: 0 };
/** Glide the waveform to new values over ~0.45 s */
function setWave(dist, ghost = null) {
  const now0 = performance.now();
  const cur = wave.to && wave.from ? lerpWave(Math.min(1, (now0 - wave.t0) / 450)) : wave.to;
  wave.from = cur || dist?.map(() => 0) || null; wave.to = dist; wave.ghost = ghost; wave.t0 = now0;
  cancelAnimationFrame(wave.raf);
  const tick = () => {
    const k = Math.min(1, (performance.now() - wave.t0) / 450);
    drawDistWave($('distWave'), wave.to ? lerpWave(k) : null, ALL.map((l) => l.color), wave.ghost);
    if (k < 1) wave.raf = requestAnimationFrame(tick);
  };
  tick();
  const best = dist ? dist.indexOf(Math.max(...dist)) : -1;
  [...$('dist').querySelectorAll('.dist-lbls span')].forEach((el, i) => el.classList.toggle('on', i === best));
}
function lerpWave(k) {
  const e = 1 - Math.pow(1 - k, 3); // ease out
  return wave.to.map((v, i) => (wave.from?.[i] ?? 0) * (1 - e) + v * e);
}
window.addEventListener('resize', () => drawDistWave($('distWave'), wave.to, ALL.map((l) => l.color), wave.ghost));
setWave(null);

// ---------- Position pipeline ----------
// New trail map tiles or soil data arrived: redo the estimate now instead of waiting for the next 25 m / 15 s.
let dataTimer = null;
function dataArrived() {
  if (!(state.live || state.sim) || !state.fix) return;
  clearTimeout(dataTimer);
  dataTimer = setTimeout(() => { state.lastRefreshT = 0; refreshAhead(); }, 400);
}
onGraphChange(dataArrived);
onSoilArrived(dataArrived);
onSoilClimateArrived(dataArrived); // this spot's soil moisture range (a year of history) arrived

const odometer = new Odometer();
function onFix(fix) {
  if (state.review) { reviewFix(fix); return; }
  if (state.live && !fix.simulated && !liveFix(fix)) return;
  if (fix.along != null) {
    // Test ride: distance comes straight from the replay, so scrubbing back and forth works.
    if (fix.along < state.traveled - 1) trimHistory(fix.along);
    state.traveled = fix.along;
    const r = state.simRoute || state.route; // a test ride's own path (e.g. a segment) comes first
    if (r && state.source?.points === r.points) {
      r.lastIndex = Math.max(0, state.source.cum.findIndex((c) => c > fix.along) - 1);
    }
  } else if (state.fix) {
    state.traveled += odometer.add(fix);
  } else { odometer.drop(); odometer.add(fix); }
  state.prevFix = state.fix;
  state.fix = fix;

  moveRider(fix);
  renderSimBar();

  ensureArea(fix, 2500).then(() => mapMsg(null)).catch(() => mapMsg("Couldn't load trail map (offline?)"));

  // Which trail am I on?
  const route = state.simRoute || state.route; // a test ride's own path (e.g. a segment) comes first
  if (route) {
    const m = route.locate(fix);
    state.match = m && m.dist < 80 ? m : null;
  } else {
    const heading = travelHeading(fix);
    const prevWay = state.match?.wayId, prevDir = state.match?.dir;
    const prevKnown = state.match?.dirKnown;
    state.match = matchPosition(fix, heading, state.match, 45, state.mode);
    if (state.match) state.match.dirKnown = heading != null || (prevKnown && state.match.wayId === prevWay);
    // Turned onto another trail (or turned around): redo the likely path straight away
    if (state.live && state.match && (state.match.wayId !== prevWay || state.match.dir !== prevDir)) state.lastRefreshT = 0;
  }

  const moved = state.lastRefreshPt ? haversine(state.lastRefreshPt, fix) : Infinity;
  if (moved > 25 || Date.now() - state.lastRefreshT > 15000) refreshAhead();
  updateHere();
}

/** Put the rider's marker (and the map, when following) at a fix */
function moveRider(fix) {
  if (fix.smooth && youMarker) glideRider(); // a playing test ride: the rider is drawn every frame (see glideRider)
  else {
    stopGlide();
    if (!youMarker) makeYouMarker(fix);
    else { youMarker.setLatLng([fix.lat, fix.lon]); youMarker.setIcon(youIcon(fix.speed > 0.8 || fix.scrub ? fix.heading : null)); }
    if (state.follow) map.setView([fix.lat, fix.lon], Math.max(map.getZoom(), 16), { animate: false });
  }
}

/** Which way you're heading: the GPS heading when moving, else from where you were ~15 m ago (walking pace often has no heading). */
function travelHeading(fix) {
  if (fix.speed > 0.8 && fix.heading != null && !Number.isNaN(fix.heading)) return fix.heading;
  for (let i = state.history.length - 1; i >= 0; i--) {
    const h = state.history[i];
    const d = haversine(h, fix);
    if (d >= 15) return d < 120 ? bearing(h, fix) : null;
    if (h.gap) return null; // what came before wasn't recorded
  }
  return null;
}

/** Live GPS with no route: follow the trail you're on as a likely path, only when it's fairly sure which way and that you're on it. */
function guessAllowed() {
  const m = state.match;
  if (!state.live || !m || !m.dirKnown || m.dist > 30) return false;
  return state.onWay == null || state.onWay >= 0.5;
}

/** Recompute the path ahead and its predictions. */
async function refreshAhead() {
  if (state.review) return; // a recorded ride isn't predicted again
  if (state.refreshing) { state.refreshPending = true; return; }
  state.refreshing = true;
  const fix = state.fix;
  const traveledAt = state.traveled;
  try {
    // A loaded route says where you're going.
    let path = null;
    const route = state.simRoute || state.route; // a test ride's own path (e.g. a segment) comes first
    let guess = false;
    if (route && state.match) path = route.ahead(state.match.along, AHEAD);
    // Live GPS without a route: a likely path, following the trail you're on. Only a guess; it redraws when you turn.
    else if (!route && guessAllowed()) { path = traceAhead(state.match, GUESS); guess = true; }

    let chunks;
    if (path && path.cum[path.cum.length - 1] > 20) {
      // An A→B route knows which way each stretch is on (as in the route panel); otherwise match to the trail map
      chunks = await assessPath(path, { time: now(), asOf: state.asOf, speed: fix.speed, mode: state.mode, tagsAt: path.tagsAt ?? undefined });
      if (guess) for (const c of chunks) c.guess = true;
    } else {
      // No route (or off it): assess the ground right here, on the way you're matched to.
      const way = (!route && state.match && graph.ways.get(state.match.wayId)) || nearestWay(fix, 40)?.way || null;
      const tags = way?.tags ?? null;
      const a = await assessPoint(fix, { tags: tags ?? { highway: 'path' }, time: now(), asOf: state.asOf, wayId: way?.id ?? null });
      chunks = [{ ...a, d0: 0, d1: 50, here: true, ele: null, tags: tags ?? { highway: 'path' }, mapLoading: !tags && mapLoadingAt(fix), points: [fix] }];
    }
    if (state.review) return; // the ride was stopped while this was on its way
    state.chunks = chunks;
    state.chunksAt = traveledAt;
    state.lastRefreshPt = fix;
    state.lastRefreshT = Date.now();
    drawAhead();
    updateHere();
  } catch (e) {
    console.error(e);
    mapMsg('Prediction failed: ' + e.message);
  } finally {
    state.refreshing = false;
    if (state.refreshPending) { state.refreshPending = false; refreshAhead(); }
  }
}

/** Chunks with distances measured from where you are now */
function shiftedChunks() {
  const off = state.traveled - state.chunksAt;
  return state.chunks
    .filter((c) => c.d1 - off > 0)
    .map((c) => ({ ...c, d0: Math.max(0, c.d0 - off), d1: c.d1 - off }));
}

/** The fused "right here" estimate: model prior + reports + vibration */
/**
 * How likely you are to actually be on the way you were matched to (when assessing just the spot you are on).
 * The nearest mapped way can be a street 20 m away while you're standing in an unmapped dirt lot.
 * Smoothed over a few fixes so one jumpy GPS reading doesn't flip the answer.
 */
function onWayNow(base) {
  const fix = state.fix;
  if (!(base.here || base.guess) || !fix || base.mapLoading) { state.onWay = null; return null; } // routes handle this in assessPath
  const any = onAnyWay(fix, fix.accuracy, 100);
  if (!any) { state.onWay = null; return null; }
  const p = any.p, dist = any.dist, tags = any.tags;
  state.onWay = state.onWay == null ? p : 0.6 * state.onWay + 0.4 * p;
  return { p: state.onWay, dist, tags };
}

function updateHere() {
  if (state.review) return;
  const chunks = shiftedChunks();
  let base = chunks[0];
  if (!base) return;
  const ow = onWayNow(base);
  if (ow && ow.p < 0.97) {
    // Re-run the model here with the surface blended toward open ground (cheap: no network).
    const a = { ...base, surface: blendOffWay(base.surface, ow.p, ow.dist, ow.tags) };
    base = Object.assign(a, evaluate(a, now()));
  }
  const priorMean = base.prior.mean;

  // Vibration (optional). While riding it gets the final say on pavement or not, and on how soft the dirt is.
  let rms = null;
  if (state.vibe.enabled && state.fix && !state.fix.scrub) {
    if (state.fix.simulated && $('simVibe').checked) {
      const patch = state.traveled < state.simCfg.patchUntil ? 2 : 0;
      const truth = Math.max(0, Math.min(4, priorMean + state.simCfg.offset + patch));
      rms = simulatedRms({ truePosition: truth, roughness: base.surface.roughness, speed: state.fix.speed, mode: state.mode });
    } else if (!state.fix.simulated && Date.now() - state.vibe.lastT < 3000) {
      rms = state.vibe.lastRms;
    }
  }
  const { pd, post, surfEv, vibEv } = liveEstimate(base, { rms, speed: state.fix?.speed ?? 0, mode: state.mode, sense: state.vibe.sense, analyzer: state.vibe.analyzer, fuse, priorDist });
  const summary = summarize(post);
  summary.hazard = fuseHazard(base.prior.hazard, base.reports);
  state.here = { base, summary, priorSummary: summarize(pd), vibEv, surfEv, rms };

  // History (for the strip and the map trail)
  if (state.fix) {
    const last = state.history[state.history.length - 1];
    const gap = state.gap && !!last;
    if (!last || gap || state.traveled - last.traveled > 5) {
      state.gap = false;
      state.history.push({ gap, traveled: state.traveled, lat: state.fix.lat, lon: state.fix.lon, color: summary.level.color, confidence: summary.confidence, hazard: summary.hazard.risk });
      if (state.live && state.trip && !state.fix.simulated) recordTrip(last, summary, gap);
      if (gap) drawGap(last, state.fix);
      else if (last && state.traveled - last.traveled < 300) { // a big scrub jump leaves a gap, not a straight line
        // The same ground goes on as one line: a line for every 5 m made a long ride thousands of shapes, and the map slow
        const color = summary.level.color, ice = hasHazard(summary.hazard), seg = [[last.lat, last.lon], [state.fix.lat, state.fix.lon]];
        let run = last.run;
        if (run && run.color === color && run.ice === ice && run.n < 200) { run.n++; for (const l of run.lines) l.addLatLng(seg[1]); }
        else {
          run = { color, ice, n: 1, lines: [L.polyline(seg, { color, weight: 5, opacity: 0.9 }).addTo(historyLayer)] };
          if (ice) run.lines.push(L.polyline(seg, iceLineStyle(3)).addTo(historyLayer));
        }
        state.history[state.history.length - 1].run = run;
      }
      if (state.history.length > 5000) state.history.shift();
    }
  }
  renderNow(chunks);
}

// ---------- Scrubbing a test ride ----------
// During a test ride the Trail ahead strip scrolls the ride. Touching it pauses the ride.
const scrub = { active: false, lastSeek: 0, pending: null, timer: null, pointer: null };

function makeYouMarker(fix) {
  youMarker = L.marker([fix.lat, fix.lon], { icon: youIcon(fix.heading), zIndexOffset: 1000, title: 'You', keyboard: false }).addTo(map);
}

// ---------- Smooth test ride ----------
// The ride's fixes come once a second (the terrain work runs then). In between, the rider glides along the
// route every frame at the ride's speed, the arrow turns smoothly, and the map moves with it (sub-pixel, so
// the rider sits still in the middle while the ground slides by).
const glide = { raf: 0, heading: null, lastT: 0, moveEndT: 0 };
function glideRider() {
  const src = state.source;
  if (!(src instanceof ReplaySource) || src.paused || !youMarker) return;
  if (state.follow && map.getZoom() < 16) map.setView([state.fix.lat, state.fix.lon], 16, { animate: false });
  if (!glide.raf) { glide.lastT = performance.now(); glide.raf = requestAnimationFrame(glideFrame); }
}
/** Keep the map centered on the rider without Leaflet's whole-pixel panning. Tiles and lines catch up twice a second. */
function followRider(layerPt, now) {
  const off = layerPt.subtract(map.containerPointToLayerPoint(map.getSize().divideBy(2)));
  if (Math.abs(off.x) > map.getSize().x / 2 || Math.abs(off.y) > map.getSize().y / 2) {
    map.setView(map.layerPointToLatLng(layerPt), map.getZoom(), { animate: false }); glide.moveEndT = now; return;
  }
  if (Math.abs(off.x) < 0.01 && Math.abs(off.y) < 0.01) return;
  map._rawPanBy(off); // Leaflet 1.9's own unrounded pan; panBy() rounds to whole pixels and fires moveend each time
  map.fire('move');
  if (now - glide.moveEndT > 400) { glide.moveEndT = now; map.fire('moveend'); }
}
function stopGlide() { cancelAnimationFrame(glide.raf); glide.raf = 0; glide.heading = null; }
function glideFrame(now) {
  glide.raf = 0;
  const src = state.source;
  if (!(src instanceof ReplaySource) || src.paused || !youMarker || scrub.active) { glide.heading = null; return; }
  const d = src.alongAt(now);
  const p = pointAt(src.points, src.cum, d);
  youMarker.setLatLng([p.lat, p.lon]);
  // Leaflet snaps markers to whole pixels; place it exactly so it doesn't wobble against the panning map.
  const el = youMarker.getElement();
  if (!map._animatingZoom) {
    const pt = map.project([p.lat, p.lon]).subtract(map.getPixelOrigin());
    if (el) L.DomUtil.setPosition(el, pt);
    if (state.follow) followRider(pt, now);
  }
  // Heading: along the route around here (wider look at higher speeds), eased so corners turn rather than snap
  const span = Math.max(8, Math.min(40, src.rate * 400));
  const target = bearing(pointAt(src.points, src.cum, Math.max(0, d - span)), pointAt(src.points, src.cum, Math.min(src.length, d + span)));
  const dt = Math.min(100, now - glide.lastT); glide.lastT = now;
  if (glide.heading == null) glide.heading = target;
  else glide.heading += ((((target - glide.heading) % 360) + 540) % 360 - 180) * (1 - Math.exp(-dt / 120));
  let arrow = el?.querySelector('.you-arrow');
  if (el && !arrow) { youMarker.setIcon(youIcon(glide.heading)); arrow = youMarker.getElement().querySelector('.you-arrow'); }
  arrow?.setAttribute('transform', `rotate(${glide.heading.toFixed(1)} 11 11)`);
  setRideLabel(d, src.length);
  glide.raf = requestAnimationFrame(glideFrame);
}

function beginScrub() {
  const src = state.source;
  if (!(src instanceof ReplaySource)) return;
  scrub.active = true;
  if (!src.paused) src.pause();
  state.follow = true; $('recenter').classList.add('hidden'); // keep the rider in view while scrubbing
  renderSimBar();
}
function endScrub() {
  if (!scrub.active) return;
  scrub.active = false;
  flushScrub();
  renderSimBar();
}
// Drag the Trail ahead strip to move along the ride, like scrolling: drag left to go forward.
// The distance moved matches the strip under your finger; a flick keeps it gliding.
const stripEl = $('strip');
const drag = { x0: 0, d0: 0, lastX: 0, lastT: 0, v: 0, glide: null };
function stripSpanM() { // meters across the strip's width (see strip.js: 300 m behind + what's ahead)
  const ch = shiftedChunks();
  return 300 + Math.max(ch.length ? ch[ch.length - 1].d1 : 2000, 500);
}
function moveRideTo(d) {
  const src = state.source;
  d = Math.max(0, Math.min(src.length, d));
  setRideLabel(d, src.length);
  scrubTo(d);
  return d;
}
stripEl.addEventListener('pointerdown', (e) => {
  if (!(state.source instanceof ReplaySource) || (e.pointerType === 'mouse' && e.button !== 0)) return;
  e.preventDefault();
  cancelAnimationFrame(drag.glide); drag.glide = null;
  try { stripEl.setPointerCapture(e.pointerId); } catch {}
  beginScrub();
  scrub.pointer = e.pointerId;
  Object.assign(drag, { x0: e.clientX, d0: scrub.pending ?? state.source.along, lastX: e.clientX, lastT: e.timeStamp, v: 0, mPerPx: stripSpanM() / Math.max(1, stripEl.clientWidth) });
});
stripEl.addEventListener('pointermove', (e) => {
  if (!scrub.active || scrub.pointer !== e.pointerId) return;
  e.preventDefault();
  moveRideTo(drag.d0 - (e.clientX - drag.x0) * drag.mPerPx);
  const dt = e.timeStamp - drag.lastT;
  if (dt > 0) drag.v = 0.7 * drag.v + 0.3 * (-(e.clientX - drag.lastX) * drag.mPerPx / dt); // m per ms
  drag.lastX = e.clientX; drag.lastT = e.timeStamp;
});
const endDrag = (e) => {
  if (scrub.pointer !== e.pointerId) return;
  scrub.pointer = null;
  if (Math.abs(drag.v) < 0.05 || e.timeStamp - drag.lastT > 80) { endScrub(); return; } // no flick
  drag.v = Math.max(-20, Math.min(20, drag.v)); // at most ~2.5 km of glide
  let d = scrub.pending ?? state.source.along, t = performance.now();
  const step = (now) => {
    const dt = Math.min(50, now - t); t = now;
    d += drag.v * dt; drag.v *= Math.pow(0.992, dt); // a flick glides about ⅛ s × its speed
    const at = moveRideTo(d);
    if (Math.abs(drag.v) < 0.02 || at !== d) { drag.glide = null; endScrub(); return; }
    drag.glide = requestAnimationFrame(step);
  };
  drag.glide = requestAnimationFrame(step);
};
stripEl.addEventListener('pointerup', endDrag);
stripEl.addEventListener('pointercancel', endDrag);

// Seek at most every 70 ms while dragging; always land on the final spot.
function scrubTo(d) {
  scrub.pending = d;
  const wait = 70 - (Date.now() - scrub.lastSeek); // ~14 updates a second while dragging
  if (wait <= 0) flushScrub();
  else if (!scrub.timer) scrub.timer = setTimeout(flushScrub, wait);
}
function flushScrub() {
  clearTimeout(scrub.timer); scrub.timer = null;
  if (scrub.pending == null || !(state.source instanceof ReplaySource)) return;
  const d = scrub.pending; scrub.pending = null;
  scrub.lastSeek = Date.now();
  state.source.seek(d);
}

function setRideLabel(d, len) {
  const pct = len > 0 ? (d / len) * 100 : 0;
  // One decimal, so it visibly moves (on a 28 km route, 1% is 280 m)
  const part = state.ridePart; // riding a segment: also say how far along the whole route that is
  $('ridePct').textContent = `${pct >= 99.95 ? '100' : pct.toFixed(1)}% · ${fmtDist(d)} of ${fmtDist(len)}` +
    (part ? ` (${Math.round(((part.d0 + d) / part.total) * 100)}% of route)` : '');
  $('rideProgFill').style.width = `${Math.min(100, pct)}%`;
}

/** Going backwards: drop the trail you "haven't ridden yet" from history and the map. */
function trimHistory(d) {
  while (state.history.length && state.history[state.history.length - 1].traveled > d) {
    const { run } = state.history.pop();
    if (!run) continue;
    if (--run.n) for (const l of run.lines) l.setLatLngs(l.getLatLngs().slice(0, -1));
    else for (const l of run.lines) historyLayer.removeLayer(l);
  }
  state.vibe.analyzer.reset(); state.vibe.sense.reset();
}

function renderSimBar() {
  document.body.classList.toggle('idle', !(state.live || state.sim || state.review || state.route)); // nothing to show yet
  document.body.classList.toggle('riding', !!(state.live || state.review || (state.sim && !state.source?.paused))); // the ground card and strip are in use
  const src = state.source;
  const on = state.sim && src instanceof ReplaySource;
  $('rideBar').classList.toggle('hidden', !on);
  $('strip').classList.toggle('scrollable', on);
  $('stripTitle').textContent = state.review ? (state.review.kept ? 'That day · drag to move' : 'Your ride · drag to move') : on ? 'Trail ahead · drag to move' : 'Trail ahead';
  if (!on) return;
  // One button: ▶ Start rides from wherever the rider is (including after dragging the graph); ■ Stop pauses there.
  $('simPause').textContent = !src.paused ? '■ Stop' : src.ended ? '↺ Start again' : '▶ Start';
  $('simPause').title = !src.paused ? 'Stop the ride here' : src.ended ? 'Ride again from the beginning' : 'Ride from here';
  $('simPause').classList.toggle('primary', src.paused);
  // ✕ only for rides that aren't a loaded route (a map-tap ride); a loaded route keeps its Start button until you clear it
  $('simEnd').classList.toggle('hidden', !!state.review || (!!state.route && !state.simRoute));
  // Riding an A→B or GPX result with its panel closed: a way back to the route options (or the route's details)
  const n = routeUI.routeCount();
  $('simRoutes').classList.toggle('hidden', !n || !!state.review || routeUI.isOpen());
  $('simRoutes').title = n > 1 ? 'Back to the route options, to compare them' : 'Back to the terrain along this route';
  $('simRoutes').setAttribute('aria-label', n > 1 ? 'Back to the routes' : 'Back to the route details');
  if (!scrub.active) setRideLabel(src.along, src.length); // don't fight the finger
}
$('simPause').onclick = () => {
  const src = state.source;
  if (!(src instanceof ReplaySource)) return;
  if (src.paused) { src.start(); state.follow = true; $('recenter').classList.add('hidden'); } else src.pause();
  renderSimBar();
};
$('simRoutes').onclick = () => {
  const src = state.source;
  if (src instanceof ReplaySource && !src.paused) src.pause(); // stop where you are; ▶ Start carries on from here
  routeUI.showRoutes();
};
$('simEnd').onclick = () => { // end a segment or map-tap ride; with a route loaded, go back to riding the whole route
  if (state.route) { rideRoute({ autoplay: false }); toast('Back to the whole route. ▶ Start to ride it'); } else { resetMap(); toast('Test ride ended'); }
};

// ---------- Rendering ----------
/** Top card: the ground type, its ice flag, and how sure it is */
function renderGround(summary) {
  const lvl = summary.level;
  $('badge').style.background = lvl.color;
  $('badge').textContent = SHORT[summary.best];
  $('badge').classList.toggle('icy', hasHazard(summary.hazard));
  $('badge').classList.toggle('long', SHORT[summary.best].length > 3);
  // Ice flag pill, separate from the ground type
  const hz = $('hazard');
  if (hasHazard(summary.hazard)) {
    hz.innerHTML = `❄︎ <b>${ICE_KINDS[summary.hazard.kind]?.label || 'Ice'}</b> · ${Math.round(summary.hazard.risk * 100)}%` +
      (summary.hazard.why?.length ? ` <span>${esc(summary.hazard.why.filter((w) => !/^Surface/.test(w)).slice(0, 2).join(', '))}</span>` : '');
    hz.classList.remove('hidden');
  } else hz.classList.add('hidden');
  $('nowLabel').textContent = lvl.label;
  $('confPct').textContent = Math.round(summary.confidence * 100) + '%';
}

/** Which trail or street, and what it's made of */
function whereText({ base, summary, surfEv }) {
  // When vibration overrules the map on pavement or not, say so instead of the map's surface
  const felt = surfEv && (summary.best === ROAD_INDEX) !== base.surface.paved ? (summary.best === ROAD_INDEX ? 'Feels paved' : 'Feels like dirt') + ' (map: ' + base.surface.label.toLowerCase() + ')' : null;
  const bits = [base.surface.name, felt || base.surface.label, summary.best !== ROAD_INDEX && base.soil?.texture].filter(Boolean);
  return base.mapLoading
    ? ['Trail map loading… general ground for now', base.soil?.texture].filter(Boolean).join(' · ')
    : bits.join(' · ') || summary.level.desc;
}

function renderNow(chunks) {
  if (state.review) { renderReview(); return; }
  const h = state.here;
  if (!h) return;
  const { summary, priorSummary, base, vibEv, surfEv } = h;
  const lvl = summary.level;
  renderGround(summary);
  renderOutlook(base, summary);
  $('nowSub').textContent = whereText(h);

  const showGhost = vibEv || surfEv || base.reports.length;
  if (!wave.to || summary.dist.some((v, i) => Math.abs(v - wave.to[i]) > 0.005)) setWave(summary.dist.slice(), showGhost ? priorSummary.dist : null);

  // Vibration line
  const vl = $('vibeLine');
  if (state.vibe.enabled) {
    vl.classList.remove('hidden');
    const cur = state.vibe.analyzer.current, sc = state.vibe.sense.current;
    if (vibEv || surfEv) {
      const gain = Math.round((summary.confidence - summarize(fuse(priorDist(base.prior), base.reports)).confidence) * 100);
      const parts = [surfEv && `<b>${surfEv.note}</b>`, vibEv && `<b>${vibEv.note}</b> (${vibEv.ratio.toFixed(2)}× your usual)`].filter(Boolean);
      vl.innerHTML = `〰 Vibration: ${parts.join(' · ')}` +
        (gain ? ` · ${gain > 0 ? '+' : ''}${gain}% certainty` : '') + ' · dashed line = map-only estimate';
    } else if (cur?.warming && sc?.warming) {
      vl.innerHTML = `〰 Vibration: learning your baseline… (${cur.n}/20 s of riding)`;
    } else if (state.live && state.vibe.real === false) {
      vl.innerHTML = '〰 Vibration: no motion sensor on this device';
    } else {
      vl.innerHTML = '〰 Vibration: waiting for movement';
    }
  } else vl.classList.add('hidden');

  // Why
  const why = [...base.prior.reasons];
  if (base.reports.length) why.push(`${base.reports.length} recent report(s) nearby`);
  if (surfEv) why.push(`Vibration: ${surfEv.note} (${surfEv.ratio.toFixed(2)}× your pavement)`);
  if (vibEv) why.push(`Vibration: ${vibEv.note}`);
  if (base.soil?.name) why.push(`Soil map unit: ${base.soil.name}`);
  if (state.asOf) why.push(`Showing conditions as of ${state.asOf.toLocaleString()}`);
  $('whyList').innerHTML = why.map((r) => `<li>${esc(r)}</li>`).join('');

  // What's coming
  const note = $('aheadNote');
  const onTrail = chunks.length > 1 && chunks[1].guess ? 'If you keep going this way: ' : '';
  // A change worth flagging lasts at least 100 m, or is a big jump (e.g. a short mud hole).
  const change = chunks.find((c, i) => {
    if (c.d0 <= 30 || c.summary.best === summary.best || c.summary.confidence < 0.35) return false;
    const next = chunks[i + 1];
    const lasts = next && next.summary.best === c.summary.best;
    const big = c.summary.best !== ROAD_INDEX && summary.best !== ROAD_INDEX && Math.abs(c.summary.best - summary.best) >= 2;
    return lasts || big;
  });
  // Ice ahead matters more than a change of ground, so it goes first.
  const iceAhead = !hasHazard(summary.hazard) && chunks.find((c) => c.d0 > 30 && hasHazard(c.summary.hazard));
  if (iceAhead) {
    let end = iceAhead.d1;
    for (const c of chunks) if (c.d0 >= iceAhead.d0 && hasHazard(c.summary.hazard)) end = c.d1; else if (c.d0 > iceAhead.d0) break;
    const k = ICE_KINDS[iceAhead.summary.hazard.kind]?.label || 'Ice';
    note.innerHTML = onTrail + `❄︎ <b>${k}</b> in ${fmtDist(iceAhead.d0)} for ~${fmtDist(end - iceAhead.d0)}` +
      (iceAhead.surface.bridge ? ' · bridge' : '') + ` · on ${esc(iceAhead.summary.level.label.toLowerCase())}`;
    note.classList.remove('hidden');
  } else if (change) {
    let end = change.d1;
    for (const c of chunks) if (c.d0 >= change.d0 && c.summary.best === change.summary.best) end = c.d1; else if (c.d0 > change.d0) break;
    const why2 = change.prior.reasons.find((r) => /flat|steep|clay|loam|silt|sand|gravel|rock/i.test(r));
    note.innerHTML = onTrail + `<b style="color:${change.summary.level.color}">⬤</b> <b>${change.summary.level.label}</b> in ${fmtDist(change.d0)}` +
      ` for ~${fmtDist(end - change.d0)}` + (why2 ? ` · ${esc(why2)}` : '');
    note.classList.remove('hidden');
  } else if (chunks.length > 1) {
    note.textContent = onTrail + `Same conditions for the next ${fmtDist(chunks[chunks.length - 1].d1)}`;
    note.classList.remove('hidden');
  } else note.classList.add('hidden');

  // Elevation where you are: along the route (from the unshifted chunks, so midpoints stay put), else at this spot
  const eleNow = elevationHere(chunks);
  drawStrip($('strip'), { chunks, history: state.history, traveled: state.traveled, here: { d: 0, ele: eleNow } });
  const guessing = chunks.length > 1 && chunks[1].guess;
  if (!state.sim) $('stripTitle').textContent = guessing ? 'Likely path ahead' : 'Trail ahead';
  $('stripMeta').textContent = (eleNow != null ? `${fmtEle(eleNow)} · ` : '') + (guessing ? `${fmtDist(chunks[chunks.length - 1].d1)} this way · a guess`
    : chunks.length > 1 ? `${fmtDist(chunks[chunks.length - 1].d1)} ahead`
    : state.route || state.simRoute ? 'off the route'
    : state.live ? (state.trip?.dist > 20 ? `recording · ${fmtDist(state.trip.dist)}` : 'start moving to see the likely path') + ' · or load a route'
    : 'load a route (GPX or A→B) to see what\'s ahead');
}

function elevationHere(chunks) {
  if (!chunks[0]) return null;
  return chunks[0].here ? chunks[0].ctx?.elevation ?? null : eleAlong(state.chunks, state.traveled - state.chunksAt);
}

/**
 * Later today, right here: when ice comes or goes, and when the ground changes (e.g. after rain, or frozen
 * ground thawing to mud). From the same model run hour by hour; cached per spot and hour, since this runs on every fix.
 */
let outlookKey = null;
function renderOutlook(base, summary) {
  const el = $('outlook');
  const t0 = now();
  const key = base.wxSeries ? `${base.p.lat.toFixed(4)},${base.p.lon.toFixed(4)},${base.surface.label},${Math.floor(t0 / 3600e3)},${summary.best},${hasHazard(summary.hazard)}` : null;
  if (key === outlookKey) return;
  outlookKey = key;
  if (!key) { el.classList.add('hidden'); return; }
  const tl = timeline(base, t0, 18).slice(1); // the next 17 hours after this one
  const bits = [];
  const fmtAt = (t) => { // "9 pm", or "tomorrow 8 am" when it's past midnight
    const d = new Date(t), today = new Date(t0);
    return (d.getDate() !== today.getDate() ? 'tomorrow ' : '') + fmtHour(t);
  };
  // Ice: when it starts, or when it ends if it's icy now
  const iceNow = hasHazard(summary.hazard);
  const wins = riskWindows(tl.map((h) => ({ ...h.hazard, t: h.t })), 0.3);
  if (iceNow) {
    const clear = tl.find((h) => !hasHazard(h.hazard));
    bits.push(clear ? `<span class="ice">❄︎ Icy until <b>${fmtAt(clear.t)}</b></span>` : '<span class="ice">❄︎ Icy for the next 18 h</span>');
  } else if (wins.length) {
    const w = wins[0];
    const k = (ICE_KINDS[w.kind]?.label || 'Ice').replace(/, so watch for ice$/, '');
    const day = (t) => new Date(t).toDateString();
    const when = w.end >= tl[tl.length - 1].t + 3600e3 ? `after <b>${fmtAt(w.start)}</b>` // still icy at the end of the outlook
      : day(w.start) === day(w.end) ? `<b>${fmtAt(w.start).replace(new RegExp(` ${fmtHour(w.end).split(' ')[1]}$`), '')}–${fmtHour(w.end)}</b>` // "tomorrow 7–8 am"
      : `from <b>${fmtAt(w.start)}</b> until ${fmtAt(w.end)}`;
    bits.push(`<span class="ice">❄︎ ${esc(k)} ${when}</span>`);
  }
  // Ground: the first lasting change (at least 2 hours), on dirt only. Pavement stays Road.
  if (summary.best !== ROAD_INDEX) {
    for (let i = 0; i < tl.length - 1; i++) {
      const b = tl[i].summary.best;
      if (b !== summary.best && b !== ROAD_INDEX && tl[i + 1].summary.best === b && tl[i].summary.confidence >= 0.35) {
        const lv = ALL[b];
        const verb = tl[i].hazard?.kind === 'frozenGround' ? 'Freezes' : b < summary.best ? 'Dries to' : 'Turns'; // frozen dirt is firm, not dry
        bits.push(`<b style="color:${lv.color}">⬤</b> ${verb} <b>${esc(lv.label)}</b> ${b < summary.best ? 'by' : 'from'} ${fmtAt(tl[i].t)}`);
        break;
      }
    }
  }
  el.innerHTML = bits.length ? 'Later: ' + bits.join(' · ') : '';
  el.classList.toggle('hidden', !bits.length);
}

function drawAhead() {
  aheadLayer.clearLayers();
  for (const c of state.chunks) {
    const ll = c.points.map((p) => [p.lat, p.lon]);
    if (c.guess) { // a likely path: lighter and dashed, so it reads as a suggestion, not the way you must go
      L.polyline(ll, { color: c.summary.level.color, weight: 5, opacity: 0.75, dashArray: '2 9', lineCap: 'round' })
        .bindPopup(() => '<div class="pop-guess">Likely path (a guess: follows the way you\'re on)</div>' + popupHtml(c))
        .addTo(aheadLayer);
      continue;
    }
    L.polyline(ll, { color: '#000', weight: 10, opacity: 0.35 }).addTo(aheadLayer);
    L.polyline(ll, { color: c.summary.level.color, weight: 6, opacity: 0.95 })
      .bindPopup(() => popupHtml(c))
      .addTo(aheadLayer);
    if (hasHazard(c.summary.hazard)) L.polyline(ll, iceLineStyle(4)).bindPopup(() => popupHtml(c)).addTo(aheadLayer);
  }
}

/** Ice flag on map lines: a pale blue dotted line drawn on top of the ground color */
function iceLineStyle(weight = 4) {
  return { color: ICE.color, weight, opacity: 1, dashArray: '1 8', lineCap: 'round' };
}

function popupHtml(a) {
  const s = a.summary;
  const hz = s.hazard && hasHazard(s.hazard)
    ? `<div class="pop-ice">❄︎ <b>${ICE_KINDS[s.hazard.kind]?.label || 'Ice'}</b> · ${Math.round(s.hazard.risk * 100)}%</div>` : '';
  return `<b style="color:${s.level.color}">${s.level.label}</b> · ${Math.round(s.confidence * 100)}% sure<br>` + hz +
    `${esc([a.surface.name, a.surface.label].filter(Boolean).join(' · '))}` +
    (a.surface.difficulty ? ` · difficulty ${esc(a.surface.difficulty)}` : '') + '<br>' +
    (a.tags && !allowed(a.tags, state.mode) ? `<b class="pop-ban">⛔︎ ${state.mode === 'hike' ? 'No walking' : 'No bikes'} here, the map says</b><br>` : '') +
    `<small>${a.prior.reasons.slice(1).map(esc).join('<br>')}</small>` +
    tagsHtml(a.tags) +
    (a.soil?.name ? `<br><small>Soil: ${esc(a.soil.name)}</small>` : '') +
    (a.reports.length ? `<br><small>${a.reports.length} report(s) nearby</small>` : '') +
    (a.timeline ? hoursHtml(a.timeline) : '');
}

/** The raw OpenStreetMap tags behind the guess, so a wrong call can be traced (and fixed on OSM). */
function tagsHtml(tags) {
  if (!tags) return '';
  const keys = ['highway', 'footway', 'surface', 'tracktype', 'smoothness', 'lit', 'bridge', 'tunnel', 'bicycle', 'foot'];
  const kv = keys.filter((k) => tags[k]).map((k) => `${k}=${tags[k]}`);
  if (!tags.surface && tags.highway !== 'none') kv.push('surface not mapped');
  return kv.length ? `<br><small class="osm-tags">${tags._via ? 'OSM via OpenFreeMap (simplified)' : 'OSM'}: ${esc(kv.join(' · '))}</small>` : '';
}

const STRIPES = 'repeating-linear-gradient(135deg, rgba(190,225,255,.95) 0 2px, transparent 2px 5px)';

/** 24 small colored cells, one per hour, plus when ice is likely */
function hoursHtml(tl) {
  const cells = tl.map((h) => {
    const icy = hasHazard(h.hazard);
    const bg = icy ? `${STRIPES}, ${cellColor(h)}` : cellColor(h);
    return `<i style="background:${bg}${h.night ? ';opacity:.85' : ''}" title="${fmtHour(h.t)}: ${h.summary.level.label}` +
      `${icy ? ' · ' + (ICE_KINDS[h.hazard.kind]?.label || 'Ice') : ''}${h.ice ? ' · surface ≈ ' + h.ice.ts.toFixed(1) + ' °C' : ''}"></i>`;
  }).join('');
  const wins = riskWindows(tl.map((h) => ({ ...h.hazard, t: h.t })), 0.3);
  const minTs = Math.min(...tl.map((h) => h.ice?.ts ?? 99));
  const note = wins.length
    ? `❄︎ ${ICE_KINDS[wins[0].kind].label}: ${wins.length === 1 && wins[0].end - wins[0].start >= 23 * 3600e3 ? 'all of the next 24 h' : wins.map(fmtWindow).join(', ')}`
    : minTs < 3 ? `No ice expected. Coldest surface ≈ ${minTs.toFixed(1)} °C` : '';
  return `<div class="hours"><div class="hours-bar">${cells}</div>` +
    `<div class="hours-lbl"><span>${fmtHour(tl[0].t)}</span><span>next 24 h</span><span>${fmtHour(tl[tl.length - 1].t)}</span></div>` +
    (note ? `<div class="hours-note">${note}</div>` : '') + '</div>';
}

/** Tap the map: the ground there. action(nearestWay) can add a note and a button under it ({ note, label, run }; exploring off a route). */
async function inspect(p, action = null) {
  state.inspectPt = p;
  const pop = L.popup(action ? { autoPanPaddingBottomRight: L.point(10, 110) } : {}).setLatLng([p.lat, p.lon]).setContent('Checking the ground…').openOn(map); // exploring: clear of the explore bar at the bottom
  try {
    // Don't keep the popup waiting on a slow trail-map server: give it 6 s, then use what we have.
    await Promise.race([ensureArea(p, 300).catch(() => {}), new Promise((r) => setTimeout(r, 6000))]);
    const nw = bestWayFor(p, null, 40, state.mode);
    const tags = nw?.way.tags ?? { highway: 'path' };
    const a = await assessPoint(p, { tags, time: now(), asOf: state.asOf, wayId: nw?.way.id ?? null });
    a.tags = tags;
    a.timeline = timeline(a, now(), 24);
    const html = (nw ? '' : '<small>No mapped trail here, so this is the general ground.</small><br>') + popupHtml(a);
    const act = action?.(nw);
    if (!act) { pop.setContent(html); return; }
    const div = document.createElement('div');
    div.innerHTML = html + (act.note ? `<div class="pop-note">${act.note}</div>` : '') + (act.label ? `<button class="pop-add">${act.label}</button>` : '');
    if (act.label) div.querySelector('.pop-add').onclick = () => { map.closePopup(pop); act.run(); };
    pop.setContent(div);
  } catch (e) {
    pop.setContent('Could not check here: ' + esc(e.message));
  }
}

// ---------- Control bar: line icons with a label underneath ----------
const ICONS = {
  gps: '<circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="2" fill="currentColor"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="1.5" fill="currentColor"/>',
  bike: '<circle cx="6" cy="16" r="3.6"/><circle cx="18" cy="16" r="3.6"/><path d="M6 16l4-7h5l3 7M10 9l3 7h-7M13.5 6.5h2.5"/>',
  hike: '<circle cx="13" cy="4.5" r="1.8"/><path d="M12.5 8l-2.5 5 3 2.5V21M10 13l-2.5 7.5M12.5 8l3 3.5 2.5 1M15 11l3.5 9.5"/>',
  vibe: '<path d="M2.5 12h2l2-5 3 10 3-12 3 12 2-5h4"/>',
  report: '<path d="M5 21V4M5 4.5h11l-2 3.5 2 3.5H5"/>',
  settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
};
function setBtn(id, icon, label) {
  $(id).innerHTML = `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${ICONS[icon]}</svg><span class="lb">${label}</span>`;
}
setBtn('btnGo', 'gps', 'GPS');
setBtn('btnReport', 'report', 'Report');
setBtn('btnTools', 'settings', 'Settings');
setBtn('btnVibe', 'vibe', 'Vibe off');

// ---------- Live GPS ----------
$('btnGo').onclick = async () => {
  if (reviewFirst()) return;
  if (state.live) { stopAll(); if (state.route && !state.review) rideRoute({ autoplay: false }); return; }
  if (!localStorage.getItem('dirttype:hello')) { $('helloSheet').showModal(); return; }
  startRide();
};
function startRide() {
  stopAll();
  resetRide();
  clearTrip();
  startLive(newTrip(ALL.length));
}
// Once, before the first ride: it's a prediction, eyes up, and what happens to your location
$('helloGo').onclick = () => {
  try { localStorage.setItem('dirttype:hello', '1'); } catch { /* private mode: it asks again next time */ }
  $('helloSheet').close();
  startRide();
};
$('helloCancel').onclick = () => $('helloSheet').close();

/** Start GPS and record into trip: a new one, or one picked up again after a reload */
function startLive(trip) {
  state.live = true;
  state.trip = trip;
  renderSimBar();
  state.plan = null; lockPlan();
  keepTrip(true);
  setBtn('btnGo', 'stop', 'Stop');
  $('btnGo').classList.add('on');
  state.follow = true;
  state.source = new LiveSource(onFix, (err) => {
    toast(err.code === 1 ? 'Location permission denied. Allow it in Settings › Safari › Location.' : 'GPS: ' + err.message);
  });
  state.source.start();
  mapMsg('Waiting for GPS…');
  keepAwake();
}

function stopAll() {
  const wasLive = state.live;
  state.source?.stop();
  state.source = null;
  state.live = false; state.sim = false;
  renderSimBar();
  setBtn('btnGo', 'gps', 'GPS');
  $('btnGo').classList.remove('on');
  keepAwake();
  if (wasLive && state.chunks[0]?.guess) { // the likely path only means something while you're moving
    state.chunks = []; aheadLayer.clearLayers();
    drawStrip($('strip'), { chunks: [], history: state.history, traveled: state.traveled });
    $('stripTitle').textContent = 'Trail ahead'; $('stripMeta').textContent = 'GPS stopped'; $('aheadNote').classList.add('hidden');
  }
  const away = state.away;
  state.away = null; state.gap = false; state.hiddenAt = 0;
  if (wasLive && state.trip && !state.trip.t1) {
    state.trip.t1 = Date.now();
    if (away && state.trip.t1 - away.from > GAP_MS) state.trip.away += state.trip.t1 - away.from; // stopped before GPS came back
    endTrip();
  }
}

/** Fix the analyzed route's predictions now, before you ride them (or as soon as a route loaded on the way is analyzed) */
function lockPlan() {
  const planned = !state.asOf && routeUI.planned();
  if (planned && planned.chunks !== state.plan?.source) state.plan = new LockedPlan(planned, state.fix);
}

// ---------- Trip recording (live GPS, from ▶ GPS to ■ GPS) ----------
// A copy stays on this phone while it records (js/trip.js), until it's saved or discarded. Starting GPS again starts a new trip.
function recordTrip(last, summary, gap) {
  const t = state.trip, f = state.fix;
  const step = last ? state.traveled - last.traveled : 0;
  if (step > 0 && step < 300) { // a GPS jump isn't distance you covered
    t.dist += step;
    t.byLevel[summary.best] += step;
    if (hasHazard(summary.hazard)) t.ice += step;
  }
  const ice = hasHazard(summary.hazard), { base, vibEv, surfEv, rms } = state.here;
  lockPlan();
  if (state.match && state.route) { t.name ??= state.route.name; t.savedId ??= state.route.savedId ?? null; } // which route you rode
  if (!t.day && !state.asOf && base.wxSeries) t.day = dayFrom(base.wxSeries, now(), base.ctx);
  const pre = state.asOf ? null : mapPrediction(base), plan = state.plan?.under(f) ?? null;
  const withF = pre && !(state.traveled - t.fAt < 25);
  if (withF) t.fAt = state.traveled;
  t.pts.push({
    lat: f.lat, lon: f.lon, ele: f.alt ?? null, t: f.t || Date.now(), best: summary.best, ice, c: +summary.confidence.toFixed(3), d: +state.traveled.toFixed(2), ...(gap && { gap }),
    // For looking back over the ride (js/review.js)
    ground: elevationHere(shiftedChunks()), rough: base.surface.roughness, dist: summary.dist.map((v) => +v.toFixed(2)),
    name: base.surface.name || null,
    // The prediction as it stood, to check against what you say afterwards (js/check.js)
    ...(pre && { pre }), ...(plan && { plan }), ...(withF && { f: conditionsOf(base) }),
    ...(rms != null && { vibe: {
      rms: +rms.toFixed(2), v: +f.speed.toFixed(1), ...(surfEv && { llr: +surfEv.llr.toFixed(2) }), ...(vibEv && { r: +vibEv.ratio.toFixed(2) }),
      ...((vibEv || surfEv) && summarize(fuse(priorDist(base.prior), base.reports)).best !== summary.best && { off: true }),
    } }),
    where: base.mapLoading ? "The trail map hadn't loaded here yet" : whereText(state.here),
    ...(ice && { risk: +summary.hazard.risk.toFixed(2), kind: summary.hazard.kind }),
  });
}

// ---------- Interrupted rides ----------
// A web app gets no GPS while the phone is locked or another app is open; that can't be changed from here. So: keep the
// ride, start GPS again on return, and mark the stretch in between as not recorded instead of inventing a straight line.
const GAP_MS = 20000;      // no fixes for longer than this while away: a gap, not a pause between fixes
const ASK_MS = 3600e3;     // away longer than this: ask before recording again
const KEEP_MS = 5000;      // how often the ride is saved while recording
let keptAt = 0;
function keepTrip(force = false) {
  if (!state.trip || (!force && Date.now() - keptAt < KEEP_MS)) return;
  keptAt = Date.now();
  state.trip.vibe = state.vibe.enabled;
  saveTrip(state.trip).then((ok) => { if (!ok) console.warn("Couldn't save the ride in progress on this phone"); });
}

/** Every live fix comes through here first. False: leave this one out. */
function liveFix(fix) {
  const t = state.trip, a = state.away;
  if (a) {
    // The first fixes after waking up are often old or rough: give GPS up to 10 s to settle
    if (Date.now() - a.back < 10000 && (fix.accuracy > 100 || fix.t < a.back - 5000)) return false;
    state.away = null;
    const ms = Date.now() - a.from, lastPt = t?.pts.at(-1);
    if (ms > GAP_MS && lastPt) {
      t.away += ms;
      t.gapDist += haversine(lastPt, fix);
      state.gap = true;
      state.fix = null; state.match = null; // don't join this fix to the one before the gap
      toast(`Recording again. The ${fmtDuration(ms)} you were away isn't in the track`);
    }
  }
  if (t) { t.seen = Date.now(); keepTrip(); }
  return true;
}

document.addEventListener('visibilitychange', () => {
  if (!state.live) return;
  if (document.visibilityState === 'hidden') { state.hiddenAt = Date.now(); keepTrip(true); } else backToRide();
});
window.addEventListener('pagehide', () => { if (state.live) keepTrip(true); });

/** The page is visible again and still has the ride: carry on by itself, or ask if it's been long */
function backToRide() {
  const ms = Date.now() - state.hiddenAt;
  if (!state.hiddenAt || $('resumeSheet').open) return;
  state.hiddenAt = 0;
  if (ms < 3000) return;
  state.away = { from: state.trip.seen, back: Date.now() };
  if (Date.now() - state.trip.seen > ASK_MS) { state.source.stop(); askResume(); return; }
  state.source.restart();
}

/** Opened again after iOS closed or reloaded the app: offer the unfinished ride, or go back to looking over the finished one */
async function findTrip() {
  const t = await loadTrip();
  if (!t || state.live) return;
  if (!t.pts.length && (t.t1 || Date.now() - t.seen > ASK_MS)) { clearTrip(); return; } // nothing in it
  stopAll(); resetRide();
  state.trip = t;
  restoreTrack(t);
  if (t.t1) endTrip(); else askResume();
}

function askResume() {
  const t = state.trip, at = new Date(t.seen);
  const day = at.toDateString() === new Date().toDateString() ? {} : { weekday: 'short' };
  $('resumeInfo').textContent = `Recording stopped at ${at.toLocaleTimeString([], { ...day, hour: 'numeric', minute: '2-digit' })}, ` +
    `${fmtDuration(Date.now() - t.seen)} ago. ` + (t.dist > 0 ? `${fmtDist(t.dist)} so far is safe.` : 'Nothing was recorded yet.');
  $('resumeSheet').showModal();
}
$('resumeSheet').addEventListener('cancel', (e) => e.preventDefault()); // a choice is needed: Resume or Finish
$('resumeGo').onclick = () => {
  const t = state.trip;
  $('resumeSheet').close();
  if (state.live) { state.source.restart(); mapMsg('Waiting for GPS…'); } else startLive(t);
  state.away = { from: t.seen, back: Date.now() };
  if (t.vibe && !state.vibe.enabled) $('btnVibe').click(); // iOS only allows the motion sensor from a tap: this one
};
$('resumeEnd').onclick = () => {
  $('resumeSheet').close();
  state.trip.t1 = state.trip.seen; // it ended when recording did
  if (state.live) stopAll();
  endTrip();
};

/** The ride is over: look back over it. Its copy on the phone goes when it's saved or discarded (finishReview). */
function endTrip() {
  const t = state.trip;
  if (t.dist + t.gapDist < 20 || t.pts.length < 2) { clearTrip(); toast('GPS stopped'); return; }
  keepTrip(true);
  startReview(t);
}

/** Put a saved ride's track back on the map and in the strip */
function restoreTrack(t) {
  state.traveled = t.pts.at(-1)?.d ?? 0;
  state.history = t.pts.slice(-5000).map((p) => ({ gap: !!p.gap, traveled: p.d, lat: p.lat, lon: p.lon, color: ALL[p.best].color, confidence: p.c, hazard: p.ice ? 1 : 0 }));
  for (let i = 1, run = []; i < t.pts.length; i++) { // one line per stretch of the same ground
    const p = t.pts[i], prev = t.pts[i - 1], next = t.pts[i + 1];
    if (p.gap) { drawGap(prev, p); continue; }
    if (!run.length) run.push([prev.lat, prev.lon]);
    run.push([p.lat, p.lon]);
    if (next && !next.gap && next.best === p.best && next.ice === p.ice) continue;
    L.polyline(run, { color: ALL[p.best].color, weight: 5, opacity: 0.9 }).addTo(historyLayer);
    if (p.ice) L.polyline(run, iceLineStyle(3)).addTo(historyLayer);
    run = [];
  }
  if (t.pts.length > 1) map.fitBounds(L.latLngBounds(t.pts.map((p) => [p.lat, p.lon])), { padding: [30, 30], maxZoom: 16 });
}
/** Dotted grey: you went from a to b, but the way there wasn't recorded */
function drawGap(a, b, style = {}) {
  L.polyline([[a.lat, a.lon], [b.lat, b.lon]], { ...style, color: '#9aa1a9', weight: 3, opacity: 0.9, dashArray: '1 8' }).addTo(historyLayer);
}

function fmtDuration(ms) {
  const m = Math.round(ms / 60000);
  return m < 1 ? "under 1 min" : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

const tripStats = (t) => {
  const dur = t.t1 - t.t0, rec = dur - (t.away || 0); // speed only counts the time that was recorded
  return `${fmtDist(t.dist)} · ${fmtDuration(dur)}` + (rec > 60000 ? ` · ${(t.dist / 1000 / (rec / 3600000)).toFixed(1)} km/h` : '');
};

/** The ride's terrain by type, as a sheet */
function showTrip(t) {
  const rows = tripLevels(t);
  $('tripStats').textContent = tripStats(t);
  $('tripBar').innerHTML = tripBar(rows);
  $('tripRows').innerHTML = rows.map((r) =>
    `<li><b style="color:${r.lv.color}">⬤</b> ${esc(r.lv.label)}<span>${fmtDist(r.d)} · ${Math.round((r.d / t.dist) * 100)}%</span></li>`).join('') +
    (t.ice > 0 ? `<li><b style="color:${ICE.color}">❄︎</b> Ice flagged<span>${fmtDist(t.ice)}</span></li>` : '') +
    (t.away > 0 ? `<li class="muted"><b>┈</b> Not recorded<span>${fmtDuration(t.away)}${t.gapDist >= 20 ? `, ${fmtDist(t.gapDist)} in a straight line` : ''}</span></li>` : '');
  const said = saidOn(t);
  $('tripCheck').classList.toggle('hidden', !said.length);
  $('tripChecks').innerHTML = said.map((x, i) => {
    const was = lockedAt(x.of);
    return `<li><button type="button" data-drop="${i}" class="icon-btn" title="Take this back" aria-label="Take this back">✕</button>` +
      `<div class="muted">${esc([x.name, x.blind ? `${fmtDist(x.d0)}–${fmtDist(x.d1)}` : fmtDist(x.d0)].filter(Boolean).join(' · '))}</div>` +
      `<div>${cap(saidHtml(x))}</div>` + (x.level != null || x.icy ? `<div class="muted">${was ? `${PREDICTED[was.from]}: ${groundHtml(was.summary.best, was.ice)}, ${Math.round(was.summary.confidence * 100)}% sure` : 'No prediction here'}</div>` : '') + '</li>';
  }).join('');
  $('tripSheet').showModal();
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
$('tripChecks').onclick = (e) => {
  const b = e.target.closest('[data-drop]'), t = state.review?.trip;
  if (!b || !t || !confirm('Take this back? It no longer counts as a report either.')) return;
  const { of, blind } = saidOn(t)[+b.dataset.drop];
  removeReports(of.reports ?? []);
  if (blind) of.answer = 'unsure'; else t.marks = t.marks.filter((m) => m !== of);
  $('tripSheet').close(); showTrip(t);
  saidChanged();
};
const tripLevels = (t) => ALL.map((lv, i) => ({ lv, d: t.byLevel[i] })).filter((r) => r.d > 0).sort((a, b) => b.d - a.d);
const tripBar = (rows) => rows.map((r) => `<span style="flex:${r.d};background:${r.lv.color}" title="${esc(r.lv.label)}"></span>`).join('');

// ---------- Looking back over a ride: just recorded, saved earlier, or from a file ----------
// The same strip, ride bar and rider as a route preview, but over the recorded ride: what it shows is what was
// judged at the time. A route loaded meanwhile waits, as it does on a live ride, and is ready once you're done.
// A ride just recorded starts with one choice: name and save it, or discard it (or look back over it first). The
// questions about the ground come once it's saved, before any of it is shown (js/check.js).
// kept: null (just recorded), 'saved', or 'file' (opened from a GPX and not saved here)
function startReview(t, kept = null) {
  resetRide();
  routeUI.close();
  const track = reviewTrack(t.pts);
  state.review = { trip: t, track, kept, checking: false };
  if (!kept && !t.check) {
    const asks = pickAsks(track, { reports: loadReports() });
    t.check = { asks, done: !asks.length };
    keepTrip(true); // so a reload asks the same questions
  }
  for (const id of ['outlook', 'vibeLine', 'aheadNote', 'why']) $(id).classList.add('hidden');
  outlookKey = null;
  state.follow = false; $('recenter').classList.add('hidden');
  mapMsg(null);
  if (kept) openRidePage(); else askSave();
}
/** The questions still open for this ride, then the ride itself */
function openRidePage() {
  const { check, t1 } = state.review.trip;
  if (check && !check.done && Date.now() - t1 < 864e5) startCheck(); else showRide(); // a day later you'd be guessing
}

// ---------- Right after Stop: name and save the ride, or discard it ----------
// Nothing of the ground is shown yet, so the questions after saving are still answered blind.
/** again: asked for from the ride itself, while looking back over it */
function askSave(again = false) {
  const { trip: t } = state.review;
  if (!again) { state.review.checking = true; document.body.classList.add('checking'); }
  $('finishStats').textContent = tripStats(t);
  $('finishName').value = t.name ?? '';
  $('finishName').placeholder = partOfDay(t.t0);
  $('finishLook').textContent = again ? 'Back to the ride' : 'Look back first';
  $('finishErr').classList.add('hidden');
  if (!$('finishSheet').open) $('finishSheet').showModal();
  $('finishSave').focus({ preventScroll: true }); // not the name: that would open the keyboard over the choice
  drawOutline($('finishMap'), state.review.track);
}
/** "Monday afternoon ride" */
function partOfDay(t) {
  const d = new Date(t), h = d.getHours();
  return `${d.toLocaleDateString([], { weekday: 'long' })} ${h < 5 || h >= 21 ? 'night' : h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening'} ride`;
}
/** The shape of the ride in one color, start to finish */
function drawOutline(canvas, { points, gaps }) {
  const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight, pad = 12;
  if (!w || !h) return; // hidden on a short screen
  canvas.width = w * dpr; canvas.height = h * dpr;
  const ctx = canvas.getContext('2d'), k = Math.cos((points[0].lat * Math.PI) / 180), broken = new Set(gaps.map((g) => g[1]));
  const xs = points.map((p) => p.lon * k), ys = points.map((p) => -p.lat);
  const [x0, x1, y0, y1] = [xs, ys].flatMap((v) => [v.reduce((a, b) => Math.min(a, b)), v.reduce((a, b) => Math.max(a, b))]);
  const scale = Math.min((w - 2 * pad) / (x1 - x0 || 1e-9), (h - 2 * pad) / (y1 - y0 || 1e-9));
  const at = (i) => [w / 2 + (xs[i] - (x0 + x1) / 2) * scale, h / 2 + (ys[i] - (y0 + y1) / 2) * scale];
  ctx.scale(dpr, dpr);
  ctx.lineWidth = 3; ctx.lineJoin = ctx.lineCap = 'round'; ctx.strokeStyle = '#c8cdd3';
  ctx.beginPath();
  points.forEach((p, i) => (!i || broken.has(p) ? ctx.moveTo(...at(i)) : ctx.lineTo(...at(i))));
  ctx.stroke();
  for (const [i, color] of [[0, '#fff'], [points.length - 1, '#d39b62']]) {
    ctx.beginPath(); ctx.arc(...at(i), 5, 0, 7);
    ctx.fillStyle = color; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#14171a'; ctx.stroke();
  }
}
const nameTyped = (id) => $(id).value.trim() || null;
$('finishSheet').querySelector('form').onsubmit = async (e) => { // Save, or Enter in the name
  e.preventDefault();
  const rv = state.review;
  rv.trip.name = nameTyped('finishName');
  $('finishSave').disabled = true;
  const ok = await storeRide(rv);
  $('finishSave').disabled = false;
  if (state.review !== rv) return;
  if (!ok) { rv.failed = true; $('finishErr').classList.remove('hidden'); return; }
  $('finishSheet').close();
  const { check } = rv.trip, open = check && !check.done ? check.asks.filter((a) => a.answer === null).length : 0;
  toast('Saved to Activities' + (open ? `. ${open === 1 ? 'One quick question' : 'A few quick questions'} about the ground, then your ride` : ''));
  if (open) startCheck(); else { leaveCheck(); showRide(); }
};
$('finishGpx').onclick = () => { state.review.trip.name = nameTyped('finishName'); exportTrip(state.review.trip); };
$('finishDiscard').onclick = () => $('reviewDiscard').click();
$('finishLook').onclick = lookBack;
$('finishSheet').addEventListener('cancel', (e) => { e.preventDefault(); lookBack(); }); // Esc or Back: the choice waits in the ride's card
function lookBack() {
  const rv = state.review, { check } = rv.trip;
  rv.trip.name = nameTyped('finishName');
  const first = rv.checking;
  if (check && !check.done) { check.done = true; check.seen = true; } // what the app thought is on show now, so an answer would no longer be blind
  keepTrip(true);
  $('finishSheet').close();
  if (first) { leaveCheck(); showRide(); } else renderReviewButtons();
}

/** Fit points in the map, clear of the search bar above and any questions below (they sit beside the map when it's wide) */
function fitReview(pts, maxZoom = 17) {
  map.invalidateSize({ pan: false }); // the cards around the map may have just changed
  map.fitBounds(L.latLngBounds(pts.map((p) => [p.lat, p.lon])), { paddingTopLeft: [30, 70], paddingBottomRight: [30, state.review.checking && isUpright() ? $('reviewBar').offsetHeight + 40 : 40], maxZoom, animate: false });
}
const rideLinePart = (pts, style) => L.polyline(pts.map((p) => [p.lat, p.lon]), { interactive: false, ...style }).addTo(historyLayer);
// A kept ride is a page from that day, so every line that isn't it (a loaded route, trails colored for today, later
// reports) is hidden while it's open. Its own lines are in this pane.
map.createPane('ridePane').style.zIndex = 440;

function showRide() {
  const { trip: t, track } = state.review, pane = 'ridePane';
  historyLayer.clearLayers();
  document.body.classList.toggle('looking-back', !!state.review.kept);
  state.sim = true; // the ride bar, the strip's drag and the gliding rider all work as on a test ride
  state.source = new ReplaySource(track.points, onFix, {
    speedup: +$('speedup').value, pace: state.mode === 'bike' ? 5 : 1.3,
    onEnd: () => { toast('End of your ride. Drag the graph to look again'); renderSimBar(); },
  });
  state.source.cum = track.cum; // a gap in the recording takes no distance
  for (const [a, b] of track.gaps) drawGap(a, b, { pane });
  for (const run of track.runs) rideLinePart(run.points, { pane, color: '#000', weight: 9, opacity: 0.35 }); // under every color, so joints stay clean
  for (const run of track.runs) {
    rideLinePart(run.points, { pane, color: ALL[run.best].color, weight: 5, opacity: 0.95 });
    if (run.ice) rideLinePart(run.points, { pane, ...iceLineStyle(3) });
  }
  drawSaid();
  renderEntry();
  $('reviewBar').classList.add('hidden'); $('reviewBox').classList.remove('hidden');
  renderReviewButtons();
  findSameRoute();
  keepAwake();
  fitReview(track.points);
  state.source.seek(0);
}

const dayName = (t, opts) => new Date(t).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', ...opts });
const clock = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
/** The ride's entry, under the strip so the map stays clear: the day, the conditions and what you wrote. Before it's saved, just the numbers. */
function renderEntry() {
  const { trip: t, kept } = state.review;
  const day = dayName(t.t0, new Date(t.t0).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' });
  $('reviewStats').textContent = kept ? t.name || day : tripStats(t);
  $('reviewDay').textContent = [kept && [t.name && new Date(t.t0).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', ...(new Date(t.t0).getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) }), clock(t.t0), tripStats(t)].filter(Boolean).join(' · '), dayText(t.day)].filter(Boolean).join('\n');
  $('reviewDay').classList.toggle('hidden', !$('reviewDay').textContent);
  $('reviewText').textContent = t.text ? `“${t.text}”` : '✎ Write about this ride';
  $('reviewText').classList.toggle('empty', !t.text);
}
$('reviewText').onclick = () => {
  $('storyText').value = state.review.trip.text ?? '';
  $('storyName').value = state.review.trip.name ?? '';
  $('storySheet').returnValue = '';
  $('storySheet').showModal();
};
$('storySheet').addEventListener('close', () => {
  if ($('storySheet').returnValue !== 'save' || !state.review) return;
  state.review.trip.text = $('storyText').value.trim() || null;
  state.review.trip.name = nameTyped('storyName');
  renderEntry();
  saidChanged();
});

/** What you said along the ride, in its color (a note alone is white): tap to go there */
const saidLayer = L.layerGroup().addTo(map);
function drawSaid() {
  saidLayer.clearLayers();
  for (const s of saidOn(state.review.trip)) {
    L.circleMarker([s.of.lat, s.of.lon], { pane: 'ridePane', radius: 8, color: '#fff', weight: 3, fillColor: s.level != null ? ALL[s.level].color : s.icy ? ICE.color : '#fff', fillOpacity: 1, bubblingMouseEvents: false })
      .on('click', () => goAlong((s.d0 + s.d1) / 2)).addTo(saidLayer);
  }
}
function goAlong(d) {
  if (!state.source.paused) state.source.pause();
  state.source.seek(d);
}
/** Something said was added or taken back: show it, and keep it with the ride */
async function saidChanged() {
  drawSaid(); renderReview(); drawReports();
  await keepReview();
  library.refresh();
}
/** Keep a change to the ride being looked at: in Activities, or in the copy from recording until it's saved */
async function keepReview() {
  const { trip, kept } = state.review;
  if (!kept) keepTrip(true);
  else if (kept === 'saved' && !(await saveRide(trip))) toast("Couldn't save that on this phone");
}

// ---------- A few questions after the ride ----------
// The top card, the strip and the line's colors stay hidden until they're answered or skipped, so what the app
// thought can't sway you.
$('checkButtons').innerHTML = ALL.map((l, i) => `<button data-level="${i}" style="background:${l.color}">${l.label}</button>`).join('');
map.createPane('checkPane').style.zIndex = 450; // its own pane, so every other line (the plan's colors too) can be hidden
function startCheck() {
  state.review.checking = true;
  document.body.classList.add('checking');
  if (youMarker) { map.removeLayer(youMarker); youMarker = null; }
  $('reviewBox').classList.add('hidden');
  $('reviewBar').classList.remove('hidden');
  renderCheck();
}
const nextAsk = () => state.review.trip.check.asks.find((a) => a.answer === null);
function renderCheck() {
  const { trip, track } = state.review, { asks } = trip.check, a = nextAsk();
  const at = new Date(a.t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  $('checkCount').textContent = `Question ${asks.indexOf(a) + 1} of ${asks.length}`;
  $('checkWhere').textContent = [a.name, `${fmtDist(a.d0)} into your ride, at ${at}`].filter(Boolean).join(' · ');
  $('checkIcy').checked = false;
  historyLayer.clearLayers();
  const pane = 'checkPane';
  for (const run of track.runs) rideLinePart(run.points, { pane, color: '#c8cdd3', weight: 4, opacity: 0.8 });
  const part = slice(track.points, track.cum, a.d0, a.d1);
  rideLinePart(part, { pane, color: '#000', weight: 15, opacity: 0.6 });
  rideLinePart(part, { pane, color: '#fff', weight: 9 });
  fitReview(part, 16);
}
function answerAsk(answer) {
  const a = nextAsk();
  if (!a) return;
  Object.assign(a, { answer, icy: answer === 'unsure' ? null : $('checkIcy').checked, answered: Date.now() });
  if (typeof answer === 'number') { // it counts as a report from when you were there
    const note = { lat: a.lat, lon: a.lon, source: 'check', way: a.f?.way ?? null, name: a.name };
    addReport({ ...note, level: answer, t: a.t, pm: answer <= 4 ? learnable(a.f) : null });
    a.reports = [a.t];
    if (a.icy) { addReport({ ...note, level: 'icy', t: a.t + 1 }); a.reports.push(a.t + 1); }
    drawReports();
  }
  if (nextAsk()) { keepReview(); renderCheck(); } else endCheck();
}
function endCheck() {
  const { check } = state.review.trip;
  check.done = true;
  keepReview();
  leaveCheck();
  showRide();
  const n = check.asks.filter((a) => typeof a.answer === 'number').length;
  if (n) toast('Thanks. Details shows your answers next to the prediction');
}
function leaveCheck() {
  if (state.review) state.review.checking = false;
  document.body.classList.remove('checking');
  map.invalidateSize({ pan: false });
}
$('checkButtons').onclick = (e) => { const b = e.target.closest('[data-level]'); if (b) answerAsk(+b.dataset.level); };
$('checkUnsure').onclick = () => answerAsk('unsure');
$('checkSkip').onclick = () => endCheck();

function reviewFix(fix) {
  state.traveled = fix.along; state.prevFix = state.fix; state.fix = fix;
  moveRider(fix);
  renderSimBar();
  renderReview();
}

function renderReview() {
  const { track } = state.review, d = state.traveled;
  const p = track.points[indexAt(track.cum, d)];
  const summary = summaryAt(p);
  renderGround(summary);
  $('nowSub').textContent = p.where || summary.level.desc;
  // What was predicted, and what you said if you were asked here
  const was = lockedAt(p), said = saidAt(state.review.trip, d), ghost = was?.d ?? null;
  $('aheadNote').innerHTML = [was && `${PREDICTED[was.from]}: ${groundHtml(was.summary.best, was.ice)}, ${Math.round(was.summary.confidence * 100)}% sure`,
    said && saidHtml(said)].filter(Boolean).join(' · ');
  $('aheadNote').classList.toggle('hidden', !was && !said);
  if (!wave.to || String(ghost) !== String(wave.ghost) || summary.dist.some((v, i) => Math.abs(v - wave.to[i]) > 0.005)) setWave(summary.dist, ghost);
  state.chunks = track.chunks.filter((c) => c.d1 >= d && c.d0 < d + AHEAD)
    .map((c) => (c.d1 < d + 1 ? { ...c, d1: d + 1 } : c)); // at the very end: a sliver ahead, so the strip keeps its scale
  state.chunksAt = 0;
  const past = track.history.filter((h) => h.traveled <= d && h.traveled > d - 400);
  past.push({ ...track.history[indexAt(track.cum, d)], traveled: d });
  const ele = eleAlong(track.chunks, d);
  drawStrip($('strip'), { chunks: shiftedChunks(), history: past, traveled: d, here: { d: 0, ele } });
  $('stripMeta').textContent = (ele != null ? `${fmtEle(ele)} · ` : '') + new Date(p.t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

const PREDICTED = { plan: 'Planned', map: 'Map and weather said' };
const saidHtml = (s) => [s.level != null ? `you said ${groundHtml(s.level, s.icy)}` : s.icy && 'you said ❄︎ <b>Icy</b>', s.text && `“${esc(s.text)}”`].filter(Boolean).join(' · ');
const groundHtml = (best, ice) => `<b style="color:${ALL[best].color}">⬤</b> <b>${ALL[best].label}</b>${ice ? ' ❄︎' : ''}`;

/** A tap on (or near) the ride's line goes to that spot. Elsewhere the map's own tap applies. */
function reviewTap(e) {
  const { track, checking, kept } = state.review;
  if (checking) return true; // a tap would show the prediction
  const at = nearestOnPolyline(track.points, track.cum, { lat: e.latlng.lat, lon: e.latlng.lng });
  if (!at || map.latLngToContainerPoint([at.point.lat, at.point.lon]).distanceTo(e.containerPoint) > 24) return !!kept; // on a kept ride, no checking today's ground
  if (!state.source.paused) state.source.pause();
  state.source.seek(at.along);
  return true;
}

function renderReviewButtons() {
  const { kept } = state.review;
  $('reviewDiscard').title = $('reviewDiscard').ariaLabel = kept ? 'Delete this ride' : 'Discard this ride';
  $('reviewDiscard').classList.toggle('hidden', kept === 'file');
  $('reviewSave').classList.toggle('hidden', kept === 'saved');
  $('reviewGpx').classList.toggle('hidden', !kept && !state.review.failed); // before that there's one choice to make
  $('reviewRoute').classList.toggle('hidden', !kept);
  $('reviewDone').classList.toggle('hidden', !kept);
}
$('reviewMore').onclick = () => showTrip(state.review.trip);
$('reviewGpx').onclick = () => exportTrip(state.review.trip);
$('reviewSave').onclick = async () => {
  const rv = state.review;
  if (!rv.kept) { askSave(true); return; } // name it first
  $('reviewSave').disabled = true;
  const ok = await storeRide(rv);
  $('reviewSave').disabled = false;
  if (!ok) { toast("Couldn't save it on this phone (it may be full)"); return; }
  if (state.review === rv) { renderReviewButtons(); renderEntry(); renderSimBar(); document.body.classList.add('looking-back'); fitReview(rv.track.points); findSameRoute(); }
  toast("Ride saved. It's in Activities, under the bookmark button");
};
/** Put the ride in Activities. True once it's really stored. */
async function storeRide(rv) {
  if (!(await saveRide(rv.trip))) return false;
  if (!rv.kept) clearTrip(); // the copy from recording: the saved ride replaces it
  rv.kept = 'saved';
  return true;
}
$('reviewDiscard').onclick = async () => {
  const { kept, trip } = state.review;
  if (!confirm(kept ? 'Delete this saved ride from this phone? This cannot be undone.' : 'Discard this ride? This deletes it and cannot be undone.')) return;
  if (kept && !(await deleteRide(trip.t0))) { toast("Couldn't delete it. Try again"); return; }
  finishReview(kept ? 'Ride deleted' : 'Ride discarded');
};
$('reviewDone').onclick = () => finishReview();
// ---------- A route made from an Activity: named, and changed in Explore if you like. The ride itself is never touched. ----------
$('reviewRoute').onclick = () => {
  const { trip: t, track } = state.review;
  $('routeName').value = rideRouteName(t);
  const gap = track.gaps.reduce((s, [a, b]) => s + haversine(a, b), 0);
  $('routeGap').textContent = `${fmtDist(gap)} of the ride wasn't recorded. The route crosses it in a straight line.`;
  $('routeGap').classList.toggle('hidden', gap < 50);
  $('routeSheet').showModal();
  $('routeName').select();
};
const rideRouteName = (t) => t.name || `Ride of ${new Date(t.t0).toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
$('routeCancel').onclick = () => $('routeSheet').close();
$('routeForm').onsubmit = (e) => { e.preventDefault(); makeRoute(); };
$('routeEdit').onclick = () => makeRoute(true);
/** Save it as a new route, then show it in Routes, or open it in Explore: the same editing as for any saved route */
async function makeRoute(edit = false) {
  const { trip: t } = state.review, points = ridePoints(t.pts), name = nameTyped('routeName') || rideRouteName(t);
  $('routeSave').disabled = $('routeEdit').disabled = true;
  const entry = await saveRoute({ name, points, kind: 'ride', ride: t.t0, profile: null, ascent: gpxRoute(name, points, 'mtb').ascent });
  $('routeSave').disabled = $('routeEdit').disabled = false;
  $('routeSheet').close();
  if (!entry) { toast("Couldn't save it: this browser isn't letting dirtType store anything"); return; }
  if (!edit) { library.open('routes'); return; } // the new route is at the top
  reviewFirst(); // closes the ride
  loadRoute({ name, points, savedId: entry.id, saved: true, ride: t.t0, explore: true });
}
// The same route on other days: once a kept ride is open, look for its other rides and offer to compare them
async function findSameRoute() {
  const rv = state.review;
  rv.same = null;
  $('reviewSame').classList.add('hidden');
  if (!rv.kept) return;
  const found = await sameRoute(rv.trip, (await listRides()) ?? [], loadRide).catch(() => null);
  if (state.review !== rv || !found) return;
  rv.same = found;
  $('reviewSame').textContent = `Compare ${found.more ? 'latest ' : ''}${found.rides.length} rides`; // this one and the others
  $('reviewSame').classList.remove('hidden');
}
const compare = initCompare({
  onOpen: async (id, d) => {
    if (id !== state.review?.trip.t0) {
      const t = await loadRide(id);
      if (!t) { toast("Couldn't open that ride"); return; }
      openRide(t, 'saved');
    }
    if (d != null) goAlong(d); // the same spot, on that day
  },
});
$('reviewSame').onclick = async () => {
  const rv = state.review;
  const found = await sameRoute(rv.trip, (await listRides()) ?? [], loadRide).catch(() => null); // again: an answer may have been added
  if (state.review === rv && found) compare.show(found, rv.trip.t0, state.traveled);
};

/** Close the ride being looked at. One just recorded and not saved is forgotten. */
function closeReview() {
  if ($('finishSheet').open) $('finishSheet').close();
  if (!state.review.kept) clearTrip(); // the copy kept on the phone
  document.body.classList.remove('looking-back');
  leaveCheck();
  saidLayer.clearLayers();
  state.review = null; state.trip = null;
  $('reviewBar').classList.add('hidden'); $('reviewBox').classList.add('hidden');
  $('why').classList.remove('hidden');
}
/** Done with it: back to the loaded route (if any) or an empty start */
function finishReview(msg = null) {
  closeReview();
  if (state.route) { stopAll(); resetNowCard(); rideRoute({ autoplay: false }); } else resetMap({ home: false });
  if (msg) toast(msg);
}
/** Something else was asked for. True: a new ride is still waiting for an answer; one that's kept just closes. */
function reviewFirst() {
  if (!state.review) return false;
  if (state.review.kept) { closeReview(); stopAll(); resetNowCard(); return false; }
  askSave(!state.review.checking);
  return true;
}

// ---------- Activities: the rides you've saved ----------
async function renderRides(el) {
  const rides = await listRides();
  if (!rides?.length) {
    el.innerHTML = `<p class="hint">${rides ? 'No rides yet. Record one with GPS, then tap Stop and save it.' : "Couldn't read your rides just now. Close this and try again."}</p>`;
    return;
  }
  let month = null;
  el.innerHTML = '<div class="rides">' + rides.map((r) => { // like a journal: by month, the day first, then how it was
    const m = new Date(r.t0).toLocaleDateString([], { month: 'long', year: 'numeric' });
    const head = m === month ? '' : `<h4>${esc(m)}</h4>`;
    month = m;
    const more = r.notes - (r.words?.length ?? 0);
    return head + `<div class="ride-row" data-id="${+r.id}"><button data-ride="${+r.id}"><b>${esc(r.name || dayName(r.t0))}</b>` +
      `<span class="muted">${esc([r.name && dayName(r.t0), clock(r.t0)].filter(Boolean).join(' · '))} · ${tripStats(r)}</span>` +
      `<span>${esc([groundText(r), dayText(r.day)].filter(Boolean).join('. '))}</span>` +
      (r.words ?? []).map((w) => `<q>${esc(w)}</q>`).join('') + (more > 0 ? `<span class="muted">and ${more} more note${more > 1 ? 's' : ''}</span>` : '') +
      `<span class="trip-bar">${tripBar(tripLevels(r))}</span></button>${rowMenu('ride', esc(r.name || dayName(r.t0)))}</div>`;
  }).join('') + '</div><p class="hint">Each ride opens as it was that day. Kept on this phone only.</p>';
  el.onclick = async (e) => {
    const b = e.target.closest('[data-ride]');
    if (!b) return;
    const t = await loadRide(+b.dataset.ride);
    if (t) openRide(t, 'saved'); else toast("Couldn't open that ride");
  };
  const find = (id) => rides.find((r) => String(r.id) === id);
  wireRowMenus(el, 'ride', {
    nameOf: (id) => find(id).name ?? '', refresh: library.refresh,
    async rename(id, name) { // left empty, it goes by its day again
      const r = find(id), open = state.review?.trip.t0 === r.t0 ? state.review.trip : null;
      if ((name || null) === (r.name ?? null)) return true;
      const t = open ?? await loadRide(r.id);
      if (!t || !(await saveRide({ ...t, name: name || null }))) { toast("Couldn't rename it"); return false; }
      if (open) { open.name = name || null; renderEntry(); }
      r.name = name || null; el.querySelector(`[data-id="${r.id}"] b`).textContent = name || dayName(r.t0);
      return true;
    },
    async remove(id) {
      const r = find(id);
      if (!(await deleteRide(r.id))) { toast("Couldn't delete it"); return false; }
      if (state.review?.kept === 'saved' && state.review.trip.t0 === r.t0) finishReview(); // it was open
      return true;
    },
  });
}
function openRide(t, kept) {
  if (state.live) { toast('Stop GPS first'); return; }
  if (reviewFirst()) return;
  stopAll();
  if (library.isOpen()) library.close();
  startReview(t, kept);
}

function exportTrip(t) {
  const gpx = tripGpx(t, (p) => ALL[p.best].label + (p.ice ? ', ice flagged' : ''));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([gpx], { type: 'application/gpx+xml' }));
  a.download = `dirttype-trip-${new Date(t.t0).toLocaleDateString('en-CA')}.gpx`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function resetRide() {
  state.simRoute = null; state.ridePart = null;
  state.traveled = 0; state.history = []; state.match = null; state.chunks = []; state.fix = null; state.prevFix = null;
  state.lastRefreshPt = null; state.simCfg.patchUntil = -1;
  state.vibe.analyzer.reset(); state.vibe.sense.reset();
  historyLayer.clearLayers(); aheadLayer.clearLayers();
}

// Screen wake lock. By default the screen stays on whenever dirtType is open (Settings › Screen); while GPS
// tracks or a test ride runs it always does, because phones pause GPS when the screen locks. The phone drops the
// lock by itself when it's locked or you switch apps, so we ask again each time the page is visible.
let awakePref = localStorage.getItem('dirttype:awake') !== 'off';
const wantAwake = () => awakePref || state.live || state.sim;
let awakeBusy = false, awakeAgain = false;
async function keepAwake() {
  if (!('wakeLock' in navigator)) return;
  if (awakeBusy) { awakeAgain = true; return; } // a request is in flight: settle again once it's done
  awakeBusy = true;
  try {
    if (wantAwake() && document.visibilityState === 'visible') {
      if (!state.wakeLock || state.wakeLock.released) {
        state.wakeLock = await navigator.wakeLock.request('screen');
        state.wakeLock.addEventListener('release', () => { state.wakeLock = null; });
      }
    } else if (state.wakeLock) {
      const l = state.wakeLock; state.wakeLock = null; await l.release();
    }
  } catch {
    // Some browsers refuse until the page has been touched (or in Low Power Mode): try again on the next tap
  } finally {
    awakeBusy = false;
    if (awakeAgain) { awakeAgain = false; keepAwake(); }
  }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') keepAwake(); });
document.addEventListener('pointerup', () => { if (wantAwake() && !state.wakeLock) keepAwake(); }, { passive: true });
keepAwake();
$('awakeChk').checked = awakePref;
if (!('wakeLock' in navigator)) {
  $('awakeChk').disabled = true;
  $('awakeHint').textContent = "This browser can't keep the screen on. On an iPhone, update to iOS 16.4 or later (18.4 or later for the home-screen app).";
}
$('awakeChk').onchange = () => {
  awakePref = $('awakeChk').checked;
  keep('dirttype:awake', awakePref ? 'on' : 'off');
  keepAwake();
};

// ---------- Mode and vibration ----------
function renderMode() {
  setBtn('btnMode', state.mode, state.mode === 'bike' ? 'Bike' : 'Hike');
}
renderMode();
$('btnMode').onclick = () => {
  state.mode = state.mode === 'bike' ? 'hike' : 'bike';
  keep('dirttype:mode', state.mode);
  state.vibe.analyzer.reset(); state.vibe.sense.reset();
  renderMode();
};

let motion = null;
$('btnVibe').onclick = async () => {
  const v = state.vibe;
  if (v.enabled) {
    v.enabled = false; motion?.stop();
  } else {
    v.enabled = true;
    v.analyzer.reset(); v.sense.reset();
    if (MotionSensor.supported()) {
      try {
        motion = motion || new MotionSensor(({ rms, t }) => { v.lastRms = rms; v.lastT = t; });
        v.real = await motion.start();
      } catch (e) {
        v.real = false;
        toast('Motion sensor: ' + e.message);
      }
    } else v.real = false;
    if (!v.real) toast('No motion sensor here, so test rides use simulated vibration');
    else toast('Vibration on. It learns your baseline in the first ~20 s of riding');
  }
  setBtn('btnVibe', 'vibe', v.enabled ? 'Vibe on' : 'Vibe off');
  $('btnVibe').classList.toggle('on', v.enabled);
  updateHere();
};

// ---------- Reports ----------
// On any ride, and while looking back over one: what the ground is really like, that the app has it right, or a note.
// The spot is the one you were at when you tapped Report, even if you keep moving. Looking back, it's the spot
// you've scrubbed to, at the time you passed it.
let reporting = null; // { p, t, way, name, d, shown, at: the recorded point, or null when nothing is being recorded }
$('btnReport').onclick = () => {
  const rv = state.review;
  if (rv?.checking) { toast('Answer or skip the questions first'); return; }
  const p = state.fix || state.inspectPt;
  if (!p) { toast('Start GPS or tap the map first'); return; }
  if (rv) {
    const i = indexAt(rv.track.cum, state.traveled), at = rv.track.points[i];
    reporting = { p: at, t: at.t, d: state.traveled, shown: at.best, at, f: conditionsAt(rv.track.points, i), name: at.name ?? null };
    reporting.way = reporting.f?.way ?? null;
  } else {
    // Which trail you're on, so reports over many rides can learn whether it runs wetter or drier than predicted
    const way = (state.fix && state.match && graph.ways.get(state.match.wayId)) || bestWayFor(p, null, 25, state.mode)?.way || null;
    const pts = state.live && state.fix && state.trip?.pts;
    reporting = { p, t: now(), way, name: way?.tags.name ?? null, d: state.traveled, shown: state.fix ? state.here?.summary.best ?? null : null, at: pts?.at(-1) ?? null };
  }
  const { shown, at } = reporting;
  $('reportTitle').textContent = rv ? 'What was the ground like here?' : "What's the ground like here?";
  $('reportConfirm').classList.toggle('hidden', shown == null);
  if (shown != null) $('reportConfirm').innerHTML = `✓ ${groundHtml(shown)} is right`;
  $('reportNoteBox').classList.toggle('hidden', !at); // a note is kept with a ride
  $('reportNote').value = ''; $('reportNoteOnly').classList.add('hidden');
  $('reportSheet').returnValue = ''; // closing it with Esc must not repeat the last answer
  $('reportSheet').showModal();
};
$('reportNote').oninput = () => $('reportNoteOnly').classList.toggle('hidden', !$('reportNote').value.trim());
$('reportSheet').addEventListener('close', () => {
  const v = $('reportSheet').returnValue, r = reporting;
  reporting = null;
  if (!r || v === 'cancel' || v === '') return;
  const rv = state.review, { p, t, way, at } = r, text = (at && $('reportNote').value.trim()) || null;
  const level = v === 'note' ? null : v === 'confirm' ? r.shown : v === 'icy' ? 'icy' : +v;
  if (level == null && !text) { toast('The note was empty, so nothing was saved'); return; }
  if (at) {
    const trip = rv ? rv.trip : state.trip; // a ride opened from Activities isn't the one being recorded
    (trip.marks ??= []).push({ d: +r.d.toFixed(1), lat: p.lat, lon: p.lon, t, name: r.name, level, text, ...(v === 'confirm' && { conf: true }), ...(rv && { after: true }),
      pre: at.pre ?? null, plan: at.plan ?? null, f: rv ? r.f : conditionsAt(trip.pts, trip.pts.length - 1), reports: level == null ? [] : [t] });
  }
  toast(level == null ? 'Note saved with this ride' : `Saved: ${reportLabel(level)}${text ? ', with your note' : ''}`);
  if (rv) {
    if (level != null) addReport({ lat: p.lat, lon: p.lon, level, t, source: 'review', way, name: r.name, pm: typeof level === 'number' && level <= 4 ? learnable(r.f) : null });
    saidChanged();
    return;
  }
  if (at) keepTrip(true);
  if (level == null) return;
  addReport({ lat: p.lat, lon: p.lon, level, t, source: p.simulated ? 'test' : 'live', way: way?.id ?? null, name: r.name });
  if (way && typeof level === 'number' && level <= 4) noteReportModel(p, way, t);
  drawReports();
  state.lastRefreshT = 0;
  if (state.fix) refreshAhead();
});
/** Save what the model predicted where you reported (its prior, before reports), to compare with what you saw. */
async function noteReportModel(p, way, t) {
  try {
    const a = await assessPoint(p, { tags: way.tags, time: t, asOf: state.asOf, wayId: way.id, soilWait: 8000 });
    const pr = a.prior;
    const usable = pr.factors.wetness != null && pr.roadProb < 0.5 && a.surface.susceptibility >= 0.55 && !pr.factors.wx?.frozen;
    noteModel(t, usable ? pr.rawMean : null);
    drawReports(); state.lastRefreshT = 0; // the trail's correction may have changed
  } catch (e) { console.warn('Report: could not note the prediction', e); }
}
const reportLabel = (level) => (level === 'icy' ? '❄︎ Icy / frozen' : ALL[level]?.label ?? '?');

function drawReports() {
  reportLayer.clearLayers();
  const reps = loadReports();
  for (const r of reps) {
    const icy = r.level === 'icy';
    L.circleMarker([r.lat, r.lon], { radius: 6, color: icy ? '#1c4587' : '#fff', weight: 2, fillColor: icy ? ICE.color : ALL[r.level]?.color, fillOpacity: 1 })
      .bindPopup(`Reported <b>${reportLabel(r.level)}</b><br><small>${new Date(r.t).toLocaleString()}</small>`)
      .addTo(reportLayer);
  }
  const learned = trailsLearned(reps);
  $('reportCount').textContent = `${reps.length} saved on this device` + (learned ? ` · learning ${learned} trail${learned > 1 ? 's' : ''}` : '');
}
drawReports();
$('btnExport').onclick = () => {
  const blob = new Blob([exportReports()], { type: 'application/json' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'dirttype-reports.json' });
  a.click();
};
$('btnClearReports').onclick = () => {
  if (!confirm('Delete all your saved reports on this device? This cannot be undone.')) return;
  clearReports(); drawReports(); state.lastRefreshT = 0;
};

// ---------- Privacy: forget everything about places you've looked at, or everything there is ----------
async function forget(all) {
  const rides = (await listRides())?.length, routes = (await listRoutes())?.length;
  if (!confirm((all ? 'Delete everything dirtType keeps on this phone: saved map, trail data, weather, reports, what it learned from them, and settings?' : 'Clear the saved map, trail data, weather and last map position from this phone?') + (routes ? ` Your ${routes} saved route${routes > 1 ? 's are' : ' is'} deleted too.` : '') + (rides ? ` Your ${rides} saved ride${rides > 1 ? 's are' : ' is'} deleted too; to keep one, open it and save its GPX first.` : '') + (state.live ? ' The ride you are recording is deleted too.' : '') + (all ? '' : ' Your reports and settings stay.') + ' This cannot be undone.')) return;
  try {
    state.trip = null; // a ride being recorded is place data too: stop saving it
    await clearTrip();
    await new Promise((res) => { const r = indexedDB.deleteDatabase('dirttype'); r.onsuccess = r.onerror = r.onblocked = () => res(); });
    if ('caches' in window) for (const k of await caches.keys()) if (k !== 'dirttype-v' + APP_VERSION.match(/v(\d+)/)[1]) await caches.delete(k);
    // Keep only your reports and settings; everything else is place data (including leftovers from older versions)
    const stays = /^dirttype:(reports|mode|profile|terrain|layer|awake|hello|overpass)$/; // overpass: which map servers are resting (no places)
    for (const k of Object.keys(localStorage)) if (all || !stays.test(k)) localStorage.removeItem(k);
    toast(all ? 'Deleted. Reloading…' : 'Cleared. Reloading…');
    setTimeout(() => location.reload(), 800);
  } catch (e) { toast("Couldn't clear everything: " + e.message); }
}
$('btnForget').onclick = () => forget(false);
$('btnForgetAll').onclick = () => forget(true);

// ---------- Ride without signal: save an area or the route's corridor ----------
async function saveOffline(what, points = state.route?.points) {
  if (offJob) return;
  if (navigator.onLine === false) { toast('No signal right now. Download areas while you have a connection'); return; }
  const boxes = what === 'route'
    ? areaBoxes({ points })
    : areaBoxes({ center: { lat: map.getCenter().lat, lon: map.getCenter().lng }, radiusKm: +$('offRadius').value });
  offJob = { aborted: false };
  const names = { trail: 'Trail map', soil: 'Soil', canopy: 'Tree cover', elev: 'Elevation', wx: 'Weather', base: 'Background map' };
  const status = (t) => { $('offStatus').textContent = t; };
  $('btnOffStop').classList.remove('hidden');
  for (const id of ['btnOffArea', 'btnOffRoute', 'rpOffline']) $(id).disabled = true;
  status('Getting ready…');
  if (what === 'route') toast('Downloading the map and weather along the route… (progress in Settings)');
  try {
    const r = await download(boxes, ({ step, done, total }) => status(`${names[step]}: ${done} of ${total}…`), offJob);
    const bits = [`trail map ${r.trail}`, `soil ${r.soil}${r.soilCapped ? ' (first 300)' : ''}`, `tree cover ${r.canopy}`, `elevation ${r.elev}`, `weather ${r.wx}`, `background map ${r.base}`];
    const msg = offJob.aborted ? 'Stopped. What finished is kept' : r.failed.length ? `Downloaded, but some parts failed (${r.failed.map((f) => names[f].toLowerCase()).join(', ')}). Try again later for the rest` : 'Ready to ride with no signal';
    status(`${msg} · ${new Date().toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })} · ${bits.join(', ')}`);
    toast(msg);
  } catch (e) {
    status("Couldn't download: " + e.message);
  } finally {
    offJob = null;
    $('btnOffStop').classList.add('hidden');
    $('btnOffArea').disabled = false;
    $('btnOffRoute').disabled = $('rpOffline').disabled = !state.route;
  }
}
$('btnOffArea').onclick = () => saveOffline('area');
$('btnOffRoute').onclick = () => saveOffline('route');
$('rpOffline').onclick = () => saveOffline('route');
$('btnOffStop').onclick = () => { if (offJob) offJob.aborted = true; };

// ---------- Test tools ----------
$('btnTools').onclick = () => { $('tools').classList.toggle('hidden'); $('btnTools').classList.toggle('on', !$('tools').classList.contains('hidden')); renderMapSource(); };
$('toolsClose').onclick = () => { $('tools').classList.add('hidden'); $('btnTools').classList.remove('on'); };
/** Which trail-map server is in use, and which are resting after errors */
function renderMapSource() {
  const st = mapSourceStatus();
  const fmtT = (t) => new Date(t).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  $('mapSource').textContent = `Trail map from ${st.server}` +
    (st.resting.length ? ` · resting: ${st.resting.map((r) => `${r.name} (until ${fmtT(r.until)})`).join(', ')}` : '');
}
renderMapSource();
$('appVersion').textContent = `dirtType ${APP_VERSION}`;

async function startAutoRide(p, label = 'that spot') {
  mapMsg('Finding a trail near ' + label + '…');
  try {
    await ensureArea(p, 800); // the rest loads in the background as you ride
  } catch (e) {
    mapMsg(null); toast("Couldn't load the trail map: " + e.message); return;
  }
  const m = matchPosition(p, null, null, 300);
  if (!m) { mapMsg(null); toast('No trail found near there'); return; }
  const a = traceAhead({ ...m, dir: 1 }, 8000), b = traceAhead({ ...m, dir: -1 }, 8000);
  const path = a.cum.at(-1) >= b.cum.at(-1) ? a : b;
  if (path.cum.at(-1) < 200) { mapMsg(null); toast('That trail is too short to ride. Try another spot'); return; }
  mapMsg(null);
  startReplay(path.points, `${fmtDist(path.cum.at(-1))} test ride`, { route: new RouteFollower(path.points) }); // a test ride knows its own path
}

/** Set up a test ride along points. autoplay=false puts the rider at the start, waiting for ▶ Start. */
function startReplay(points, label, { route = null, part = null, autoplay = true } = {}) {
  if (!state.review) stopAll(); // ends a live ride, which opens its review
  if (reviewFirst()) return;
  resetRide();
  state.simRoute = route; // the ride's own path, when it isn't the whole loaded route
  state.ridePart = part;  // { d0, total }: where a segment sits in the whole route
  state.sim = true;
  keepAwake();
  state.follow = autoplay; // a ride that's only ready shouldn't yank the map away from the route view
  routeLayer.clearLayers();
  if (state.route) drawRoute();
  else L.polyline(points.map((p) => [p.lat, p.lon]), { color: '#fff', weight: 2, opacity: 0.5, dashArray: '4 6' }).addTo(routeLayer);
  if (autoplay) map.setView([points[0].lat, points[0].lon], 16);
  state.source = new ReplaySource(points, onFix, {
    speedup: +$('speedup').value,
    pace: state.mode === 'bike' ? 5 : 1.3,
    onEnd: () => { toast(`End of the ${part ? 'segment' : 'route'}. Drag the graph to look again, or ↺ Start again`); renderSimBar(); },
  });
  if (!isWide()) $('tools').classList.add('hidden');
  if (!autoplay) { state.source.seek(0); renderSimBar(); return; } // rider waits at the start
  state.source.start();
  renderSimBar();
  setTimeout(() => { if (state.source instanceof ReplaySource && !state.source.paused) toast('Tip: drag the Trail ahead graph to move along the ride'); }, 2500);
  toast(`${label} started${state.vibe.enabled ? '' : '. Turn on Vibration to see it sharpen the estimate'}`);
}

$('btnDemo').onclick = () => loadDemoRoute();

/** The project's test route: a 28 km loop around the Middlesex Fells and Mystic Lakes (streets, greenways, paths, fire roads). */
async function loadDemoRoute(play = true) {
  try {
    const { name, points } = parseGpx(await (await fetch(DEMO_ROUTE)).text());
    newRoute();
    setRoute(name, points);
    if (play) rideRoute();
  } catch (e) {
    toast("Couldn't load the demo route: " + e.message);
  }
}
$('btnPick').onclick = () => {
  state.picking = true;
  mapMsg('Tap a trail on the map to start riding from there');
  if (!isWide()) $('tools').classList.add('hidden');
};
// Rider speed for previews: the chip in the ride bar cycles it; Settings › Test rides has the same setting
const SPEEDS = [1, 2, 5, 10, 20]; // 20× at most: faster skips past the terrain before you can read it
function setSpeed(v) {
  if (!SPEEDS.includes(v)) v = SPEEDS.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a)); // e.g. an old 100×
  $('speedup').value = String(v);
  $('simSpeed').textContent = `${v}×`;
  $('simSpeed').classList.toggle('fast', v >= 10);
  if (state.source instanceof ReplaySource) state.source.speedup = v;
}
$('speedup').onchange = () => setSpeed(+$('speedup').value);
$('simSpeed').onclick = () => {
  const cur = +$('speedup').value;
  setSpeed(SPEEDS[(SPEEDS.indexOf(cur) + 1) % SPEEDS.length] ?? 5);
};
setSpeed(+$('speedup').value);
$('truthOffset').oninput = () => {
  const v = +$('truthOffset').value;
  state.simCfg.offset = v;
  $('truthOffsetVal').textContent = v === 0 ? 'matches' : v > 0 ? `${v} level${v > 1 ? 's' : ''} wetter` : `${-v} level${v < -1 ? 's' : ''} drier`;
};
$('btnMudPatch').onclick = () => {
  if (!state.sim) { toast('Start a test ride first'); return; }
  state.simCfg.patchUntil = state.traveled + 250;
  toast('Hidden mud for the next 250 m. Watch the vibration line');
};

// GPX route
$('gpxFile').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const text = await file.text();
  e.target.value = '';
  const ride = !state.live && rideFromGpx(text);
  if (ride) { askRideFile(ride, text); return; }
  loadGpx(text);
};
function loadGpx(text) {
  const { name, points } = parseGpx(text);
  if (points.length < 2) { toast('No track points in that file'); return; }
  loadRoute({ name, points });
}
/**
 * Load a route to look at and ride: a GPX file, a saved route, or one from a past ride. Its ground is predicted fresh.
 * For a saved route also: ways (what the router said it follows), profile (Travel) and saved: true, as the line is
 * exactly the saved one. savedId alone says which saved route a past ride followed; its line is the ride's own.
 * ride, edited, explore: a route made from an Activity (see showRoute in js/routeui.js).
 */
function loadRoute({ name, points, ways = null, profile = null, savedId = null, saved = false, ride = null, edited = false, explore = false }) {
  newRoute();
  setRoute(name, points, { tagsAt: knownWays(points, ways), quiet: explore }); // no "tap Start" when you're about to edit
  state.route.savedId = savedId;
  if (!isWide()) $('tools').classList.add('hidden');
  routeUI.showRoute(name, points, { ways, profile, savedId: saved ? savedId : null, ride, edited, explore }); // the whole route, start to finish
}
/** A ride recorded here can be opened as it was, or be the route for a new ride, predicted for today */
function askRideFile(ride, text) {
  $('rideFileInfo').textContent = `${new Date(ride.t0).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })} · ${tripStats(ride)}`;
  $('rideFileOpen').onclick = async () => {
    $('rideFileSheet').close();
    const saved = await loadRide(ride.t0);
    openRide(saved || ride, saved ? 'saved' : 'file');
  };
  $('rideFileRoute').onclick = () => { $('rideFileSheet').close(); loadGpx(text); };
  $('rideFileSheet').showModal();
}
/** Before loading a new route: drop the old one, its rider and trail, and the route panel's old result. The new route's view replaces it. */
function newRoute({ keepPanel = false } = {}) {
  if (!keepPanel) { routeUI.clear(); routeUI.close(); }
  resetMap({ home: false });
}
function setRoute(name, points, { quiet = false, tagsAt = null } = {}) {
  state.route = new RouteFollower(points, tagsAt);
  state.route.name = name;
  drawRoute();
  if (!quiet) map.fitBounds(L.latLngBounds(points.map((p) => [p.lat, p.lon])), { padding: [30, 30] });
  $('btnClearRoute').disabled = false;
  if (!offJob) $('btnOffRoute').disabled = $('rpOffline').disabled = false;
  if (!quiet) toast(`Route loaded: ${name} (${fmtDist(state.route.length)}). Tap ▶ Start to ride it`);
  if (state.live) { state.lastRefreshT = 0; if (state.fix) onFix(state.fix); }
  else rideRoute({ autoplay: false }); // ready to ride: ▶ Start under the map
  ensureArea(points[0], 2000).catch(() => {});
}
function drawRoute() {
  routeLayer.clearLayers();
  if (!state.route) return;
  L.polyline(state.route.points.map((p) => [p.lat, p.lon]), { color: '#fff', weight: 3, opacity: 0.6, dashArray: '6 6' }).addTo(routeLayer);
}
/** Ride the loaded route from its start (autoplay) or just get the rider ready there */
function rideRoute({ autoplay = true } = {}) {
  if (!state.route) return;
  state.route.lastIndex = 0;
  // Preload trail tags along the route so surfaces can be matched.
  // The start first; the rest of the route downloads in the background, behind whatever is around you.
  ensureArea(state.route.points[0], 1000).catch(() => {});
  for (let i = 0; i < state.route.points.length; i += Math.max(1, Math.floor(state.route.points.length / 10))) ensureArea(state.route.points[i], 1500, { background: true }).catch(() => {});
  startReplay(state.route.points, state.route.name, { autoplay });
}
$('btnClearRoute').onclick = () => clearRoute();
function clearRoute() {
  routeUI.clear(); routeUI.close(); // the route panel's lines and pins too
  resetMap();
  toast(state.live ? 'Route cleared' : 'Cleared');
}

/**
 * A fresh start, like clearing directions in a map app: the route, the test rider, its colored trail and the
 * look-ahead all go, and the map goes back to you. With live GPS on, you (and your trip) stay; only the route goes.
 */
function resetMap({ home = true } = {}) {
  state.route = null; routeLayer.clearLayers();
  $('btnClearRoute').disabled = true;
  if (!offJob) $('btnOffRoute').disabled = $('rpOffline').disabled = true;
  if (state.live) {
    state.chunks = []; state.lastRefreshT = 0; aheadLayer.clearLayers();
    state.follow = true; $('recenter').classList.add('hidden');
    if (state.fix) onFix(state.fix);
  } else if (!state.review) { // a ride waiting to be saved or discarded stays
    stopAll();
    resetRide();
    if (youMarker) { map.removeLayer(youMarker); youMarker = null; }
    state.here = null;
    resetNowCard();
  }
  abLabel();
  if (home && !state.review) goHome();
}

function resetNowCard() {
  const b = $('badge');
  b.textContent = '—'; b.style.background = ''; b.classList.remove('icy', 'long');
  $('nowLabel').textContent = 'Start GPS or plan a route';
  $('nowSub').textContent = 'Or tap any trail on the map to check it';
  $('confPct').textContent = '';
  setWave(null);
  for (const id of ['hazard', 'outlook', 'vibeLine', 'aheadNote']) $(id).classList.add('hidden');
  outlookKey = null;
  $('whyList').innerHTML = '';
  drawStrip($('strip'), { chunks: [], history: [], traveled: 0 });
  $('stripTitle').textContent = 'Trail ahead';
  $('stripMeta').textContent = '';
}

/**
 * Back to you: your live position; else where you are now, if the phone already lets the app see it
 * (no new permission prompt); else the view dirtType opened with.
 */
async function goHome() {
  if (state.live && state.fix) { map.setView([state.fix.lat, state.fix.lon], Math.max(map.getZoom(), 16)); return; }
  const back = () => map.flyTo(homeView.center, homeView.zoom, { duration: 0.6 });
  try {
    const perm = await navigator.permissions?.query({ name: 'geolocation' });
    if (perm?.state !== 'granted') { back(); return; }
    navigator.geolocation.getCurrentPosition(
      (pos) => map.flyTo([pos.coords.latitude, pos.coords.longitude], 15, { duration: 0.6 }),
      back, { timeout: 5000, maximumAge: 60000 });
  } catch { back(); }
}

// As-of date
function asOfLimits() { // the app can stay open for days, so these move along
  $('asOf').max = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  $('asOf').min = new Date(Date.now() - 85 * 864e5).toISOString().slice(0, 16);
}
asOfLimits();
$('asOf').addEventListener('focus', asOfLimits);
$('asOf').onchange = () => {
  const v = $('asOf').value;
  state.asOf = v ? new Date(v) : null;
  state.lastRefreshT = 0;
  if (state.fix) refreshAhead();
  toast(state.asOf ? `Conditions as of ${state.asOf.toLocaleString()}` : 'Live conditions');
};
$('btnNow').onclick = () => { $('asOf').value = ''; $('asOf').onchange(); };

// Paint all trails in view
$('btnPaint').onclick = async () => {
  if (map.getZoom() < 13) { toast('Zoom in closer first'); return; }
  const b = map.getBounds();
  const c = b.getCenter();
  const radius = haversine({ lat: c.lat, lon: c.lng }, { lat: b.getNorth(), lon: b.getEast() });
  mapMsg('Loading trails…');
  try {
    await ensureArea({ lat: c.lat, lon: c.lng }, Math.min(radius, 6000));
    mapMsg('Checking ground conditions…');
    const res = await assessWaysInView(b, { time: now(), asOf: state.asOf });
    paintLayer.clearLayers();
    for (const r of res) {
      const ll = r.pts.map((p) => [p.lat, p.lon]);
      L.polyline(ll, { color: r.summary.level.color, weight: 5, opacity: 0.9 }).bindPopup(() => popupHtml(r)).addTo(paintLayer);
      if (hasHazard(r.summary.hazard)) L.polyline(ll, iceLineStyle(3)).bindPopup(() => popupHtml(r)).addTo(paintLayer);
    }
    mapMsg(null);
    toast(res.length ? `Colored ${res.length} trails` : 'No mapped trails in view');
  } catch (e) {
    mapMsg(null); toast('Failed: ' + e.message);
  }
};
$('btnUnpaint').onclick = () => paintLayer.clearLayers();

// Map layer
$('layerSel').value = layerName;
$('layerSel').onchange = () => {
  map.removeLayer(baseLayers[layerName]);
  layerName = $('layerSel').value;
  baseLayers[layerName].addTo(map);
  if (layerName === 'vector' && map.hasLayer(gapFill)) map.removeLayer(gapFill);
  keep('dirttype:layer', layerName);
};

// ---------- Helpers ----------
let toastTimer;
/** tap: what a tap on the message does (without it, a tap goes to the map under it) */
function toast(msg, { tap = null, ms = 3500 } = {}) {
  const t = $('toast');
  t.onclick = tap;
  t.classList.toggle('tappable', !!tap);
  t.textContent = msg; t.classList.remove('hidden');
  // Sit just above the Trail ahead graph so it never covers the ride controls or the graph you're dragging.
  const sw = $('stripWrap').getBoundingClientRect();
  t.style.bottom = sw.height && isUpright() ? `${Math.round(innerHeight - sw.top + 10)}px` : ''; // sideways and wide: the strip is in the side column
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}
function mapMsg(msg) {
  const m = $('mapMsg');
  if (!msg) m.classList.add('hidden'); else { m.textContent = msg; m.classList.remove('hidden'); }
}
function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

window.addEventListener('resize', () => renderNow(shiftedChunks()));

// Start from a useful place: last position, or the demo area.
let last = null;
try { last = JSON.parse(localStorage.getItem('dirttype:lastView') || 'null'); } catch { /* unreadable: start at the demo area */ }
if (Number.isFinite(last?.lat) && Number.isFinite(last?.lon)) map.setView([last.lat, last.lon], last.z);
else map.setView([42.445, -71.1], 13); // Middlesex Fells, MA
const homeView = { center: map.getCenter(), zoom: map.getZoom() }; // where Clear takes you back to (when your location isn't known)
map.on('moveend', () => {
  const c = map.getCenter();
  keep('dirttype:lastView', JSON.stringify({ lat: c.lat, lon: c.lng, z: map.getZoom() }));
});

if (new URLSearchParams(location.search).has('demo')) loadDemoRoute();

initUpdates({
  // Recording, a route or ride on screen, or a question waiting: never reload over it
  busy: () => !!(state.live || state.sim || state.route || state.review || state.trip || document.querySelector('dialog[open]')),
  offer: (reload) => toast('New version ready. Tap here to switch', { tap: reload, ms: 12000 }),
});

// ---------- Search and A→B ----------
const bias = () => { const c = map.getCenter(); return { lat: c.lat, lon: c.lng }; };
let placeMarker = null;
function showPlace(place) {
  if (place.bbox) map.fitBounds(place.bbox, { maxZoom: 15 });
  else map.setView([place.lat, place.lon], 15);
  state.follow = false;
  if (state.live || state.sim) $('recenter').classList.remove('hidden');
  if (placeMarker) map.removeLayer(placeMarker);
  placeMarker = L.marker([place.lat, place.lon], { title: place.name, alt: place.name }).addTo(map);
  const div = document.createElement('div');
  div.className = 'place-pop';
  div.innerHTML = `<b>${esc(place.name)}</b><br><small>${esc(place.detail || '')}</small><br>` +
    '<button data-act="check">Check ground</button><button data-act="A">Start (A)</button><button data-act="B">End (B)</button>';
  div.addEventListener('click', (e) => {
    const act = e.target.dataset?.act;
    if (!act) return;
    map.closePopup();
    if (act === 'check') inspect(place);
    else { routeUI.open(); routeUI.setPoint(act, place); }
  });
  placeMarker.bindPopup(div).openPopup();
}
attachSearch($('q'), $('qResults'), { onPick: showPlace, getBias: bias });

// Exploring a route: a tap on any coloured line (the ride ahead, painted trails) is a point for the explore tool,
// not that line's popup. Leaflet 1.9's Layer._openPopup stops the tap; skipping it lets the tap reach the map.
// (v45 had this; the v46 merge dropped it, so taps on the A→B route opened its popup instead of adding a point.)
{
  const openPopup = L.Layer.prototype._openPopup;
  L.Layer.prototype._openPopup = function (e) {
    if (this instanceof L.Path && routeUI?.exploring()) return;
    return openPopup.call(this, e);
  };
}
const routeUI = initRoutePanel({
  map, toast, mapMsg, getBias: bias,
  getMyPosition: () => state.fix,
  popupHtml,
  checkGround: inspect,
  // The analyzed route (A→B or GPX) is also the one live GPS looks ahead along
  onRoute: (route, gpxName) => {
    setTimeout(abLabel, 0);
    if (!route) { resetMap(); return; } // the panel's Clear
    if (gpxName && state.route?.points === route.points && state.route.name === gpxName) return;
    if (!gpxName) newRoute({ keepPanel: true }); // a new A→B result replaces whatever was there
    setRoute(gpxName || `A→B (${fmtDist(route.length)})`, route.points, { quiet: true, tagsAt: route.routed ? route.tagsAt : null });
    state.route.savedId = routeUI.savedId();
  },
  onSaved: ({ entry, points, whole, offline }) => {
    if (whole && state.route) { state.route.savedId = entry.id; state.route.name = entry.name; }
    if (offline) saveOffline('route', points);
  },
  onOpenSaved: () => library.open('routes'),
  // Ride the analyzed route, or only the picked segment of it (the slider then spans the segment)
  onRide: (seg) => {
    const r = state.route;
    if (!r) return;
    if (!seg) { rideRoute(); return; }
    const pts = slice(r.points, r.cum, seg.d0, seg.d1);
    ensureArea(pts[0], 1000).catch(() => {});
    const tagsAt = r.tagsAt ? (d) => r.tagsAt(seg.d0 + d) : null;
    startReplay(pts, `Segment ${fmtDist(seg.d0)}–${fmtDist(seg.d1)}`, { route: new RouteFollower(pts, tagsAt), part: { d0: seg.d0, total: r.length } });
  },
  onShow: (open) => {
    abLabel();
    $('btnAB').classList.toggle('on', open);
    document.body.classList.toggle('planning', open); // on a phone: more map (styles.css)
    if (open && !isWide()) $('tools').classList.add('hidden');
    renderSimBar(); // the ride bar's ‹ Routes shows only while the panel is closed
  },
});
$('btnAB').onclick = () => (routeUI.isOpen() ? routeUI.close() : routeUI.open());
/** With a GPX loaded, the A→B button opens and closes that route's terrain instead (Clear in the panel goes back to A→B) */
function abLabel() {
  const gpx = routeUI.hasGpx();
  $('btnAB').textContent = gpx ? 'Route' : 'A→B';
  $('btnAB').title = gpx ? 'Show or hide the terrain along your route' : 'Compare terrain between two points';
}

// ---------- The Saved sheet (bookmark button): each kind of saved thing adds its tab here ----------
const library = initLibrary();
$('btnSaved').onclick = () => library.open('routes');

const KINDS = { ab: 'planned A→B', gpx: 'from a .gpx', changed: 'changed in Explore' };
/** The two small lines under a route's name */
function routeLines(r) {
  const size = `${fmtDist(r.length)}${r.ascent != null ? ` · ↑ ${Math.round(r.ascent)} m` : ''}`;
  if (r.ride == null) return [`${size} · ${KINDS[r.kind] || 'route'}`, `Saved ${agoText(r.updated)}`];
  const day = new Date(r.ride), year = day.getFullYear() !== new Date().getFullYear() && { year: 'numeric' };
  return [`${size} · saved ${agoText(r.updated)}`, `From your ride on ${day.toLocaleDateString([], { month: 'short', day: 'numeric', ...year })}${r.edited ? ', edited' : ''}`];
}
const agoText = (t) => {
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 864e5);
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : days < 7 ? `${days} days ago` : new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric', ...(days > 300 ? { year: 'numeric' } : {}) });
};
library.addTab({
  id: 'routes', label: 'Routes',
  async render(el) {
    const list = await listRoutes();
    if (!list) { el.innerHTML = `<p class="lib-empty">Couldn't read your saved routes. Close dirtType and open it again.</p>`; return; }
    el.innerHTML = (list.length ? `<ul class="lib-list">${list.map((r) => `<li data-id="${esc(r.id)}">
        <button type="button" class="lib-open" data-x="open">
          <svg viewBox="-6 -6 112 112" width="46" height="46" aria-hidden="true"><polyline points="${r.shape.map((p) => p.map(Number).join(',')).join(' ')}"/></svg>
          <span class="lib-text"><b${r.ride != null ? ' class="from-ride"' : ''}>${esc(r.name)}</b>${routeLines(r).map((l) => `<small>${esc(l)}</small>`).join('')}</span>
        </button>
        ${rowMenu('route', esc(r.name))}
      </li>`).join('')}</ul>`
      : '<p class="lib-empty">No saved routes yet. Plan one with A→B, load a .gpx or explore around a route, then tap <b>☆ Save</b> in its panel. Or open a ride in Activities and tap <b>Make a route</b>. It stays on this phone, ready to load and ride another day.</p>') +
      '<button type="button" class="wide" data-x="gpx">Load a .gpx file</button>';
    const find = (id) => list.find((r) => r.id === id);
    el.onclick = (e) => { const b = e.target.closest('[data-x="open"], [data-x="gpx"]'); if (b) routeAction(b, find(b.closest('li')?.dataset.id)); };
    wireRowMenus(el, 'route', {
      nameOf: (id) => find(id).name, refresh: library.refresh,
      async rename(id, name) {
        const r = find(id);
        if (!name || name === r.name) return true;
        if (!(await renameRoute(r, name))) { toast("Couldn't rename it"); return false; }
        r.name = name; el.querySelector(`[data-id="${CSS.escape(id)}"] b`).textContent = name;
        routeUI.savedChanged(id, name);
        if (state.route?.savedId === id) state.route.name = name;
        return true;
      },
      async remove(id) {
        if (!(await deleteRoute(id))) { toast("Couldn't delete it"); return false; }
        routeUI.savedChanged(id, null);
        if (state.route?.savedId === id) state.route.savedId = null; // a loaded route stays loaded, just not saved
        return true;
      },
    });
  },
});
async function routeAction(btn, r) {
  const x = btn.dataset.x;
  if (x === 'gpx') { library.close(); $('gpxFile').click(); return; }
  if (x === 'open') {
    if (reviewFirst()) { library.close(); return; } // a ride waiting to be saved comes first; an open saved one closes
    const saved = await loadSavedRoute(r.id);
    if (!saved?.points?.length) { toast("Couldn't read that route"); return; }
    library.close();
    loadRoute({ name: r.name, points: saved.points, ways: saved, profile: r.profile, savedId: r.id, saved: true, ride: r.ride, edited: r.edited });
    return;
  }
}
library.addTab({ id: 'activities', label: 'Activities', render: renderRides });
// How often the prediction was right, from your answers after rides (js/scorecard.js)
library.addTab({
  id: 'score', label: 'Scorecard',
  async render(el) {
    const list = await listRides();
    if (!list) { el.innerHTML = `<p class="lib-empty">Couldn't read your saved rides. Close dirtType and open it again.</p>`; return; }
    const answers = [];
    for (const r of list) if (r.answers) { const t = await loadRide(r.id); if (t) answers.push(...answersOf(t)); } // one at a time: rides are big
    const s = score(answers), { head, lines } = scoreWords(s);
    const tag = (i) => `<b style="color:${ALL[i].color}">${ALL[i].label}</b>`;
    el.innerHTML = `<div class="score-head"><b>${esc(head)}</b><small>what it expected, against what you said before seeing it</small></div>` +
      `<ul class="score-lines">${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` +
      (s.misses.length ? `<h4>Latest misses</h4><ul class="lib-list">${s.misses.map((m) => `<li><button type="button" class="lib-open" data-ride="${m.ride}"><span class="lib-text"><span>You said ${tag(m.said)}, it expected ${tag(m.best)} (${Math.round(m.sure * 100)}%)</span>` +
        `<small>${esc([m.name, new Date(m.t).toLocaleDateString([], { month: 'short', day: 'numeric' })].filter(Boolean).join(' · '))}</small></span></button></li>`).join('')}</ul>` : '') +
      '<p class="muted small">Worked out on this phone from your saved rides, and sent nowhere.</p>';
    el.onclick = async (e) => {
      const b = e.target.closest('[data-ride]');
      if (!b) return;
      const t = await loadRide(+b.dataset.ride);
      if (!t) { toast("Couldn't open that ride"); return; }
      openRide(t, 'saved');
    };
  },
});

// For debugging in the console
renderSimBar();
window.dirtType = { state, map, routeUI, onFix }; // handles for testing from the console

initDocs();
findTrip(); // a ride that was cut off: pick it up again
