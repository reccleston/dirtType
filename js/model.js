// Trail condition model.
// Two separate questions:
//   1. What is the ground like? Dirt sits on a wetness ladder from firm (0) to sloppy (4).
//      Pavement is its own type, "Road" (index 5), because wetness doesn't turn it to mud.
//   2. Is it frozen or icy? That's a hazard flag that can sit on top of any type:
//      a road with black ice, frozen dirt, frost, snow.
// The model makes a prior from map, soil, weather and slope, then fuses in evidence
// (phone vibration, your reports) Bayes-style to get a probability for each type.

export const LEVELS = [
  { key: 'firm', label: 'Firm', color: '#c9a227', desc: 'Dry, hard-packed. Fast rolling.' },
  { key: 'tacky', label: 'Tacky', color: '#5fa83b', desc: 'Slightly moist. Best grip, hero dirt.' },
  { key: 'soft', label: 'Soft', color: '#2f9c95', desc: 'Damp and giving. Slower, some sinking.' },
  { key: 'muddy', label: 'Muddy', color: '#8a5a2b', desc: 'Wet mud. Slippery, sticks to tires.' },
  { key: 'sloppy', label: 'Sloppy', color: '#5b3a1e', desc: 'Saturated, deep mud, standing water. Consider avoiding: riding it damages the trail.' },
];
export const ROAD = { key: 'road', label: 'Road', color: '#8e9196', desc: 'Paved road or path.' };
export const ALL = [...LEVELS, ROAD];
export const ROAD_INDEX = 5;
// The ice flag (not a level): drawn as blue stripes over whatever the ground is.
export const ICE = { key: 'icy', label: 'Ice/frozen', color: '#a9d4ff', desc: 'Black ice, frost, snow or frozen ground. Slippery.' };
export const HAZARD_MIN = 0.3; // show the flag from this risk up

import { iceAt, ICE_KINDS } from './roadwx.js';

const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));

/** How easily the soil itself turns to mud (0..1) */
function soilSusceptibility(soil) {
  if (!soil || soil.clay == null) return { s: 0.55, why: null };
  let s;
  const c = soil.clay;
  if (c < 8) s = 0.3; else if (c < 15) s = 0.45; else if (c < 22) s = 0.6; else if (c < 30) s = 0.75; else s = 0.9;
  if (soil.silt > 50) s += 0.1; // silty soils go slick and greasy
  if (soil.sand > 70) s -= 0.15; // sands drain fast
  if (soil.hydgrp?.startsWith('D')) s += 0.08;
  if (soil.hydgrp?.startsWith('A')) s -= 0.08;
  s = clamp(s);
  const tex = soil.texture || 'soil';
  const word = s > 0.7 ? 'holds water and turns to mud' : s < 0.4 ? 'drains quickly' : 'drains moderately';
  return { s, why: `${cap(tex)} (${Math.round(c)}% clay) ${word}` };
}

/** Hours until old rain stops mattering, from how well the soil drains */
function dryingTau(soil) {
  if (!soil) return 30;
  let tau = { A: 14, B: 24, C: 40, D: 60 }[soil.hydgrp?.[0]] ?? 30;
  const dc = (soil.drainage || '').toLowerCase();
  if (dc.includes('excessively')) tau *= 0.7;
  if (dc.includes('poorly')) tau *= 1.5;
  if (soil.clay != null) tau *= 0.8 + soil.clay / 50;
  return tau;
}

/** Soil moisture (m³/m³) to wetness 0..1, scaled to the soil type */
function moistureWetness(sm, soil) {
  if (sm == null) return null;
  const clay = soil?.clay ?? 15, sand = soil?.sand ?? 40;
  // Rough wilting point and saturation by texture
  const wp = 0.04 + clay * 0.006 - sand * 0.0002;
  const sat = 0.38 + clay * 0.003 - sand * 0.0004;
  return clamp((sm - wp) / (sat - wp));
}

/**
 * Prior from static and weather inputs.
 * inputs: { surface (from osm.surfaceInfo), soil, wxSeries, time, slopePct,
 *          ctx: { elevation, shade (0..1, north-facing), bridge } }
 * trail: { offset, days } learned from your reports on this trail (reports.trailOffset), or null
 * Returns { mean, rawMean (before the trail correction), sigma, roadProb, hazard, ice, reasons[], factors{} }
 */
export function prior({ surface, soil, wxSeries, time, slopePct, ctx = {}, trail = null }) {
  const reasons = [];
  const factors = {};

  // 1. Susceptibility: how muddy this ground can get
  const soilS = soilSusceptibility(soil);
  const natural = surface.susceptibility >= 0.55; // dirt or ground, where the soil underneath matters
  let susc = natural
    ? 0.4 * surface.susceptibility + 0.6 * soilS.s
    : 0.85 * surface.susceptibility + 0.15 * soilS.s;
  factors.susceptibility = susc;
  reasons.push(surface.label + (surface.known || surface.kind != null ? '' : ' (guess)'));
  if (surface.ctxWhy) reasons.push(surface.ctxWhy);
  if (surface.canopyWhy) reasons.push(surface.canopyWhy);
  if (surface.offWhy) reasons.push(surface.offWhy);
  if (soilS.why && natural) reasons.push(soilS.why);

  // 2. Wetness: how wet the ground is right now
  const tau = dryingTau(soil);
  let wetness = 0.3, thaw = false;
  let hazard = { risk: 0, kind: 'none', why: [] };
  let wx = null;
  if (wxSeries) {
    wx = wxSeries.at(time, tau, ctx);
    const wAPI = 1 - Math.exp(-wx.api / 10);
    // Best: 3–9 cm soil moisture read against this spot's own year (its 2nd to 98th percentile), mostly, plus a
    // little of the rain index. Against NOAA soil probes this cut the scoring error (RPS) from 0.183 to 0.102 and
    // beat the old formula at all 21 stations (tools/soil-check.mjs --ideas). Until that year is downloaded for
    // this cell (once, the first time it's looked at), the old formula: the top 3 cm on a texture scale, half and
    // half with the rain index.
    const clim = wxSeries.clim;
    const useClim = !!clim && wx.sm39 != null;
    const smAvg = wx.sm0 != null && wx.sm1 != null ? (wx.sm0 + wx.sm1) / 2 : wx.sm0 ?? wx.sm1;
    const wSM = useClim ? clamp((wx.sm39 - clim.p2) / (clim.p98 - clim.p2)) : moistureWetness(smAvg, soil);
    wetness = wSM == null ? wAPI : useClim ? 0.9 * wSM + 0.1 * wAPI : 0.5 * wSM + 0.5 * wAPI;
    factors.soilRange = useClim ? wSM : null;
    if (wx.rain1h > 0.3) wetness += 0.15;
    wetness = clamp(wetness);
    factors.wetness = wetness;
    factors.wx = wx;

    if (wx.rain1h > 0.3) reasons.push(`Raining now (${wx.rain1h.toFixed(1)} mm/h)`);
    if (wx.rain72 >= 1) reasons.push(`${wx.rain72.toFixed(0)} mm rain in last 72 h (${wx.rain24.toFixed(0)} mm in 24 h)`);
    else reasons.push('Little or no rain in last 72 h');
    if (useClim) reasons.push(`Soil 3–9 cm down at ${Math.round(wSM * 100)}% of its usual range here → ${wetWord(wetness)}`);
    else if (smAvg != null) reasons.push(`Surface soil moisture ${(smAvg * 100).toFixed(0)}% → ${wetWord(wetness)} (rough: no soil history for this spot yet)`);
    // Shade: trees and north-facing slopes keep the sun and wind off, so rain lingers (already in the drying math)
    if (natural) {
      const wetish = wetness > 0.35 && wx.rain72 >= 1;
      if (ctx.canopy != null && ctx.canopy >= 0.5) reasons.push(`Under trees (${Math.round(ctx.canopy * 100)}% canopy)` + (wetish ? ', so it dries slowly' : ''));
      else if (ctx.canopy != null && ctx.canopy < 0.15 && wetish) reasons.push('Open sky, so it dries faster');
      if ((ctx.shade || 0) > 0.3) reasons.push('North-facing slope' + (wetish ? ', so it stays wet longer' : ''));
    }
    // Ice and frost. Paved surfaces go by road ice risk, and dirt by frozen soil.
    const ice = iceAt(wxSeries, wxSeries.index(time), { ...ctx, paved: surface.paved, bridge: ctx.bridge ?? surface.bridge, tunnel: surface.tunnel });
    factors.ice = ice;
    if (surface.paved || !natural) {
      hazard = { risk: ice.risk, kind: ice.kind, why: ice.why };
    } else {
      // Dirt: frozen soil, snow cover, or frost and ice on top (a bit less slick than on pavement)
      if (wx.frozen) {
        hazard = { risk: wx.soilTemp6 < -2 ? 0.9 : 0.7, kind: 'frozenGround', why: [`Soil ≈ ${wx.soilTemp6.toFixed(1)} °C`] };
      } else if (wx.crust) {
        // Only the top is frozen (frost, a crust): slick, and it softens as soon as the sun gets on it
        hazard = { risk: wx.soilTemp < -2 ? 0.6 : 0.45, kind: 'frozenCrust', why: [`surface ≈ ${wx.soilTemp.toFixed(1)} °C, soil below ≈ ${wx.soilTemp6.toFixed(1)} °C`] };
      }
      const r = ice.kind === 'snow' ? ice.risk : ice.risk * 0.6;
      if (r > hazard.risk) hazard = { risk: r, kind: ice.kind, why: ice.why };
    }
    if (surface.paved && wx.rain24 > 1 && hazard.risk < HAZARD_MIN) reasons.push('Road may be wet from recent rain');
    if (natural && wx.frozen) reasons.push(`Ground frozen (soil ≈ ${wx.soilTemp6.toFixed(1)} °C): firm but slippery`);
    else if (natural && wx.thawing) {
      thaw = true;
      reasons.push('Thawing after an overnight freeze, so the surface is greasy');
    } else if (natural && wx.crust) reasons.push(`Frozen on top only (surface ≈ ${wx.soilTemp.toFixed(1)} °C): slick, and the ground below isn't frozen`);
    if (hazard.risk >= HAZARD_MIN && hazard.kind !== 'frozenGround' && hazard.kind !== 'frozenCrust') reasons.push(`${ICE_KINDS[hazard.kind].label}: ${hazard.why.join(', ')}`);
    else if (wx.tempOffset < -1) reasons.push(`About ${(-wx.tempOffset).toFixed(1)} °C colder than the forecast grid (higher up)`);
    if (wx.rainNext3h > 1) reasons.push(`Rain coming: ${wx.rainNext3h.toFixed(1)} mm in next 3 h`);
  } else {
    reasons.push('No weather data, so wetness is a guess');
  }

  // 3. Slope: flat ground holds water, steep ground sheds it
  if (slopePct != null) {
    factors.slope = slopePct;
    const a = Math.abs(slopePct);
    if (a < 2) { wetness = clamp(wetness + 0.08); if (wetness > 0.4) reasons.push('Flat section, so water pools'); }
    else if (a > 12) { wetness = clamp(wetness - 0.1); if (wetness > 0.4) reasons.push(`Steep (${a.toFixed(0)}%), so it drains but is slick`); }
  }

  let mean = clamp(4.4 * susc * Math.pow(wetness, 0.9), 0, 4);
  if (!natural && surface.susceptibility < 0.35) mean *= 0.7; // gravel and rock rarely get truly muddy
  if (thaw) mean = clamp(mean + 0.8 * susc, 0, 4);
  const rawMean = mean;
  // Your reports on this trail say it's usually wetter or drier than all of the above predicts.
  if (trail?.offset && natural && !wx?.frozen) {
    mean = clamp(mean + trail.offset, 0, 4);
    factors.trail = trail.offset;
    const lv = Math.abs(trail.offset);
    reasons.push(`Your reports on ${trail.days} days: this trail runs ${trail.offset > 0 ? 'wetter' : 'drier'} than predicted (${trail.offset > 0 ? '+' : '−'}${lv.toFixed(1)} level)`);
  }
  if (natural && wx?.frozen) mean = Math.min(mean, 0.2); // water locked up as ice: frozen dirt is hard

  // The spread that scored best against the soil probes for the 3–9 cm reading (fitted leaving one station out)
  let sigma = factors.soilRange != null ? 0.9 : 0.55;
  if (!surface.known) sigma += 0.3;
  if (!soil || soil.clay == null) sigma += 0.25;
  if (!wxSeries) sigma += 0.6;

  // How sure are we this is pavement? Tagged pavement is near certain; untagged roads usually are.
  const roadProb = surface.pavedProb ?? (surface.paved ? 0.97 : 0);
  if (!surface.known && roadProb > 0.03 && roadProb < 0.9) reasons.push(`Surface not mapped: ${Math.round(roadProb * 100)}% likely paved` + (surface.ctxWhy || surface.canopyWhy ? '' : ' for this kind of way'));

  return { mean, rawMean, sigma, roadProb, hazard, ice: factors.ice ?? null, reasons, factors };
}

/** Turn a prior into a discrete distribution over [firm..sloppy, road] */
export function priorDist(p) {
  const d = LEVELS.map((_, i) => Math.exp(-((i - p.mean) ** 2) / (2 * p.sigma ** 2)));
  const s = d.reduce((a, b) => a + b, 0);
  const out = d.map((v) => (v / s) * (1 - (p.roadProb || 0)));
  out.push(p.roadProb || 0);
  return out;
}

/**
 * Evidence: { position (on the dirt ladder), sigma, weight (0..1), label } or { road: true, weight }.
 * Road behaves like firm ground for ladder evidence.
 */
export function fuse(dist, evidences) {
  let post = dist.slice();
  for (const ev of evidences) {
    if (!ev || !(ev.weight > 0) || ev.icy) continue; // ice reports are a hazard, not a type
    if (ev.surface) {
      // Phone vibration says pavement or not: ev.llr = log(likelihood dirt / likelihood pavement).
      // Only the Road-versus-dirt split moves; which dirt level is left to the other evidence.
      const k = Math.exp(ev.llr);
      post = post.map((v, i) => (i === ROAD_INDEX ? v : v * k));
      const s = post.reduce((a, b) => a + b, 0) || 1;
      post = post.map((v) => v / s);
      continue;
    }
    if (ev.road) {
      // You said it's a road: blend straight toward Road, even where the map didn't know
      post = post.map((v, i) => (1 - ev.weight) * v + (i === ROAD_INDEX ? ev.weight : 0));
      continue;
    }
    const lik = post.map((_, i) => {
      const pos = i === ROAD_INDEX ? 0 : i;
      const g = Math.exp(-((pos - ev.position) ** 2) / (2 * ev.sigma ** 2));
      return ev.weight * g + (1 - ev.weight);
    });
    if (ev.ladderOnly) {
      // Only how soft the dirt is (vibration on the dirt ladder): the Road-versus-dirt split stays where it was
      const dirt0 = post.reduce((a, v, i) => a + (i === ROAD_INDEX ? 0 : v), 0);
      const upd = post.map((v, i) => (i === ROAD_INDEX ? v : v * lik[i]));
      const dirt1 = upd.reduce((a, v, i) => a + (i === ROAD_INDEX ? 0 : v), 0) || 1;
      post = upd.map((v, i) => (i === ROAD_INDEX ? v : (v / dirt1) * dirt0));
      continue;
    }
    post = post.map((v, i) => v * lik[i]);
    const s = post.reduce((a, b) => a + b, 0) || 1;
    post = post.map((v) => v / s);
  }
  return post;
}

export function summarize(dist) {
  // Road vs not-road is the first question; which dirt level is the second. So "Road" only wins with ≥ 50%.
  // (Otherwise 30% road beat five dirt levels of ~14% each, even though it's 70% likely *not* road.)
  let best = 0;
  for (let i = 1; i < LEVELS.length; i++) if (dist[i] > dist[best]) best = i;
  if ((dist[ROAD_INDEX] ?? 0) >= 0.5) best = ROAD_INDEX;
  let mean = 0, s = 0;
  for (let i = 0; i < LEVELS.length; i++) { mean += i * dist[i]; s += dist[i]; }
  return { best, level: ALL[best], confidence: dist[best], mean: s ? mean / s : 0, dist };
}

/** Combine the weather-based ice hazard with your "Icy" reports nearby */
export function fuseHazard(hazard, evidences = []) {
  let h = hazard || { risk: 0, kind: 'none', why: [] };
  for (const ev of evidences) {
    if (!ev?.icy) continue;
    const r = 1 - (1 - h.risk) * (1 - ev.weight * 0.95);
    if (r > h.risk) h = { risk: r, kind: h.risk >= HAZARD_MIN ? h.kind : 'reported', why: [...(h.why || []), 'You reported ice nearby'] };
  }
  return h;
}

export const hasHazard = (h) => !!h && h.risk >= HAZARD_MIN;

const wetWord = (w) => (w < 0.2 ? 'dry' : w < 0.4 ? 'slightly moist' : w < 0.6 ? 'moist' : w < 0.8 ? 'wet' : 'saturated');
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
