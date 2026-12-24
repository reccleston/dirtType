// Road and surface ice risk, hour by hour.
//
// Ice needs two things at once: a surface at or below freezing, and water on it.
// 1. Surface temperature isn't air temperature. On clear, calm nights pavement radiates heat
//    to the sky and runs several degrees colder. Sun warms it in the day, unless the spot is shaded.
//    Bridges have cold air underneath and no ground heat, so they freeze first.
//    Higher spots are colder (elevation-corrected air temperature).
// 2. Water comes from recent rain or melt, falling snow or freezing rain, or frost
//    (the surface colder than the dew point).

const FREEZING_RAIN = new Set([56, 57, 66, 67]);
const SNOW_CODES = new Set([71, 73, 75, 77, 85, 86]);

export const ICE_KINDS = {
  none: { label: 'No ice', color: null },
  cold: { label: 'Cold and dry', color: '#9fc5e8' },
  nearFreezing: { label: 'Near freezing, so watch for ice', color: '#7fb2e0' },
  frost: { label: 'Frost', color: '#6fa8dc' },
  snow: { label: 'Snow or slush', color: '#cfe2f3' },
  blackIce: { label: 'Black ice likely', color: '#3d85c6' },
  freezingRain: { label: 'Freezing rain', color: '#1c4587' },
  frozenGround: { label: 'Frozen ground', color: '#6fa8dc' },
  frozenCrust: { label: 'Frozen crust', color: '#6fa8dc' },
  reported: { label: 'Reported icy', color: '#6fa8dc' },
};

/**
 * How much direct sun a spot misses, 0..1: from the slope facing away from the sun (shade) and tree cover (canopy).
 */
export function sunBlock(ctx = {}) {
  return 1 - (1 - (ctx.shade || 0)) * (1 - 0.85 * (ctx.canopy || 0));
}

/**
 * Estimated surface temperature (°C) for one hour.
 * h: one hour of weather, with air24 (mean air temperature over the last 24 h) when known.
 * ctx: { paved, bridge, shade (0..1, north-facing), canopy (0..1, tree cover), elevation }
 *
 * Pavement coefficients were fitted to Iowa DOT road sensors (RWIS) over winter 2026 and checked on two other
 * winters (see tools/rwis-check.mjs and PROJECT_LOG.md). Pavement stores heat, so it follows the last day's air
 * temperature as well as the current one, and cools less on clear nights than the old guess said.
 */
export function surfaceTemp(h, ctx = {}) {
  const calm = 1 / (1 + h.wind / 15); // wind mixes warmer air down and limits cooling
  const clear = 1 - h.cloud / 100;
  const sky = 1 - 0.6 * (ctx.canopy || 0); // trees overhead block the cold night sky
  let ts = h.airT;
  if (ctx.paved && h.air24 != null) ts += 0.2 * (h.air24 - h.airT); // heat stored in the pavement
  if (h.sw < 20) {
    // Night: radiative cooling
    ts -= ((ctx.paved ? 1.5 : 2.5) * clear * calm + 0.4) * sky;
    if (ctx.bridge) ts -= 1.5;
  } else {
    // Day: sun warms dark pavement more than dirt, but not in shade or under trees
    const gain = ctx.paved ? 14 : 5;
    ts += (h.sw / 1000) * gain * (1 - sunBlock(ctx));
    if (ctx.bridge) ts -= 0.7;
  }
  return ts;
}

/**
 * Ice risk at hour index i of a weather series.
 * Returns { risk 0..1, kind, ts (surface °C), why }
 */
export function iceAt(series, i, ctx = {}) {
  const h = series.hour(i, ctx.elevation);
  if (ctx.tunnel) return { risk: 0, kind: 'none', ts: h.airT, why: ['Tunnel or covered'], t: h.t };
  let s24 = 0, n24 = 0;
  for (let k = Math.max(0, i - 23); k <= i; k++) { s24 += series.hour(k, ctx.elevation).airT; n24++; }
  h.air24 = s24 / n24;
  let ts = surfaceTemp(h, ctx);
  const block = sunBlock(ctx);

  // How wet is the surface? Rain in the last few hours, drying faster on pavement in sun and wind.
  let wet = 0;
  for (let k = i, age = 0; k >= 0 && age < 12; k--, age++) {
    const hk = series.hour(k, ctx.elevation);
    const tau = (ctx.paved ? 3 : 6) * (hk.airT < 2 ? 2 : 1) * (1 + block); // cold, shaded spots stay wet
    wet += hk.precip * Math.exp(-age / tau);
  }
  let snowRecent = 0;
  for (let k = i, age = 0; k >= 0 && age < 24; k--, age++) snowRecent += series.hour(k, ctx.elevation).snowfall;
  const snowOnGround = h.snowDepth > 0.02 || snowRecent > 0.5;
  const lyingSnow = !ctx.paved && h.snowDepth > 0.02; // the weather model still has snow lying here

  const why = [];
  let risk = 0, kind = 'none';
  if (FREEZING_RAIN.has(h.code) && ts < 1.5) {
    risk = 0.95; kind = 'freezingRain'; why.push('Freezing rain forecast');
  } else if ((SNOW_CODES.has(h.code) || h.snowfall > 0.1) && ts < 1.5) {
    risk = 0.8; kind = 'snow'; why.push(`Snowing (${h.snowfall.toFixed(1)} cm/h)`);
  } else if (snowOnGround && (ts < 1 || lyingSnow) && (!ctx.paved || snowRecent > 0.5)) {
    // Trails stay snow-covered. Roads only count as snowy right after fresh snow, before plowing.
    // The surface estimate is for bare ground, and snow can't get above 0 °C: on a mild day it lies there melting.
    if (lyingSnow) ts = Math.min(ts, 0);
    risk = ctx.paved ? 0.6 : 0.7; kind = 'snow'; why.push(snowRecent > 0.5 ? `${snowRecent.toFixed(0)} cm fresh snow in 24 h` : `${Math.round(h.snowDepth * 100)} cm snow on the ground`);
  } else if (snowOnGround && ctx.paved && ts <= 0 && meltedRecently(series, i, ctx.elevation)) {
    // Snowbanks melt in the day, run across the road, and refreeze after dark.
    risk = 0.7; kind = 'blackIce'; why.push('Snowmelt refreezing on the road');
  } else if (wet > 0.3 && ts <= 0) {
    risk = Math.min(0.95, 0.6 + wet * 0.1); kind = 'blackIce'; why.push('Wet surface below freezing');
  } else if (ts <= 0 && ts <= h.dew + 0.5) {
    risk = 0.5; kind = 'frost'; why.push('Surface colder than the dew point, so frost forms');
  } else if (wet > 0.3 && ts < 1.5) {
    risk = 0.35; kind = 'nearFreezing'; why.push('Wet and hovering near 0 °C');
  } else if (ts <= 0) {
    risk = 0.1; kind = 'cold'; why.push('Below freezing but dry');
  }
  if (risk > 0) {
    why.push(`Surface ≈ ${ts.toFixed(1)} °C (air ${h.airT.toFixed(1)} °C)`);
    if (ctx.bridge) why.push('Bridge, which freezes first');
    if ((ctx.shade || 0) > 0.3) why.push('Shaded, north-facing slope');
    if ((ctx.canopy || 0) > 0.4) why.push(`Under trees (${Math.round(ctx.canopy * 100)}% cover): ${h.sw < 20 ? 'less frost' : 'little sun to melt it'}`);
    const dT = series.tempOffset(ctx.elevation);
    if (dT < -0.8) why.push(`${Math.round(-dT / 0.0065)} m above the forecast grid, so colder`);
  }
  return { risk, kind, ts, why, t: h.t };
}

/** Was it above freezing with sun at some point in the last 12 h (so snow melted)? */
function meltedRecently(series, i, elevation) {
  for (let k = i, age = 0; k >= 0 && age < 12; k--, age++) {
    const h = series.hour(k, elevation);
    if (h.airT > 1 || (h.airT > -2 && h.sw > 300)) return true;
  }
  return false;
}

/** Group a timeline into "from–to" windows where risk ≥ min */
export function riskWindows(timeline, min = 0.3) {
  const wins = [];
  let cur = null;
  for (const h of timeline) {
    if (h.risk >= min) {
      if (!cur) cur = { start: h.t, end: h.t + 3600e3, peak: h.risk, kind: h.kind };
      else { cur.end = h.t + 3600e3; if (h.risk > cur.peak) { cur.peak = h.risk; cur.kind = h.kind; } }
    } else if (cur) { wins.push(cur); cur = null; }
  }
  if (cur) wins.push(cur);
  return wins;
}

export const fmtHour = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric' }).replace(':00', '').toLowerCase();
export const fmtWindow = (w) => `${fmtHour(w.start)}–${fmtHour(w.end)}`;
