// Place and address search: Photon (OSM-based, type-ahead friendly), with Nominatim as backup when you press Search.
// Nominatim forbids searching as you type, and Photon's shared server is for light use: so it waits for a pause
// in typing, and an answer already fetched isn't asked for again.
// You can also type coordinates like "47.578, -121.973".

import { fetchIn } from './net.js';

const PHOTON = 'https://photon.komoot.io/api/';
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';

/** Search for places. bias: {lat, lon} to prefer nearby results. Returns [{name, detail, lat, lon, bbox?}] */
export async function geocode(q, bias = null, signal, { typing = false } = {}) {
  const coord = q.match(/^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (coord) {
    const lat = +coord[1], lon = +coord[2];
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return [{ name: `${lat.toFixed(5)}, ${lon.toFixed(5)}`, detail: 'Coordinates', lat, lon }];
  }
  try {
    return await photon(q, bias, signal);
  } catch (e) {
    if (e.name === 'AbortError' || typing) throw e;
    return nominatim(q, signal);
  }
}

const answers = new Map(); // Photon's answers this visit, by URL
async function photon(q, bias, signal) {
  const u = new URL(PHOTON);
  u.searchParams.set('q', q);
  u.searchParams.set('limit', '6');
  u.searchParams.set('lang', 'en');
  if (bias) { u.searchParams.set('lat', bias.lat.toFixed(2)); u.searchParams.set('lon', bias.lon.toFixed(2)); } // ~1 km is enough to prefer nearby places
  if (answers.has(u.href)) return answers.get(u.href);
  const res = await fetchIn(10000, u, { signal });
  if (!res.ok) throw new Error(`Photon ${res.status}`);
  const j = await res.json();
  const seen = new Set();
  const places = j.features.filter((f) => {
    // Drop duplicates (e.g. a city as both a point and a boundary)
    const p = f.properties;
    const k = `${p.name}|${p.street}|${p.housenumber}|${p.city}|${p.state}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).map((f) => {
    const p = f.properties;
    const street = [p.housenumber, p.street].filter(Boolean).join(' ');
    const name = p.name || street || p.city || 'Unnamed place';
    const detail = [p.name && street, p.city !== name && p.city, p.state, p.countrycode !== 'US' && p.country]
      .filter(Boolean).join(', ');
    const [lon, lat] = f.geometry.coordinates;
    const ext = p.extent; // [west, north, east, south]
    return { name, detail: detail || p.osm_value || '', lat, lon, bbox: ext ? [[ext[3], ext[0]], [ext[1], ext[2]]] : null };
  });
  answers.set(u.href, places);
  return places;
}

async function nominatim(q, signal) {
  const u = new URL(NOMINATIM);
  u.searchParams.set('q', q);
  u.searchParams.set('format', 'jsonv2');
  u.searchParams.set('limit', '6');
  const res = await fetchIn(10000, u, { signal });
  if (!res.ok) throw new Error(`Nominatim ${res.status}`);
  const j = await res.json();
  return j.map((r) => ({
    name: r.name || r.display_name.split(',')[0],
    detail: r.display_name.split(',').slice(1, 4).join(',').trim(),
    lat: +r.lat, lon: +r.lon,
    bbox: r.boundingbox ? [[+r.boundingbox[0], +r.boundingbox[2]], [+r.boundingbox[1], +r.boundingbox[3]]] : null,
  }));
}

/**
 * Wire a text input to a results list.
 * onPick(place) is called with the chosen place. getBias() returns {lat, lon} or null.
 */
export function attachSearch(input, list, { onPick, getBias = () => null }) {
  let timer = null, ctrl = null, results = [], active = -1;

  const close = () => { list.classList.add('hidden'); active = -1; };
  const render = () => {
    if (!results.length) { list.innerHTML = '<div class="sr-empty">No matches</div>'; list.classList.remove('hidden'); return; }
    list.innerHTML = results.map((r, i) =>
      `<button type="button" class="sr-item${i === active ? ' active' : ''}" data-i="${i}"><b>${esc(r.name)}</b><span>${esc(r.detail)}</span></button>`).join('');
    list.classList.remove('hidden');
  };
  const pick = (r) => {
    if (!r) return;
    input.value = r.name;
    close();
    input.blur();
    onPick(r);
  };
  const run = async (q, typing = false) => {
    ctrl?.abort();
    ctrl = new AbortController();
    list.innerHTML = '<div class="sr-empty">Searching…</div>';
    list.classList.remove('hidden');
    try {
      results = await geocode(q, getBias(), ctrl.signal, { typing });
      active = -1;
      render();
    } catch (e) {
      if (e.name !== 'AbortError') { list.innerHTML = `<div class="sr-empty">${typing ? 'Press Search to look it up' : 'Search failed. Check your connection'}</div>`; }
    }
  };

  input.addEventListener('input', () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 3) { close(); return; }
    timer = setTimeout(() => run(q, true), 600);
  });
  input.addEventListener('keydown', async (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!results.length) return;
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
      render();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(timer);
      if (active >= 0) pick(results[active]);
      else {
        const q = input.value.trim();
        if (q.length < 2) return;
        await run(q);
        pick(results[0]);
      }
    } else if (e.key === 'Escape') close();
  });
  list.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus so the click lands
  list.addEventListener('click', (e) => {
    const b = e.target.closest('.sr-item');
    if (b) pick(results[+b.dataset.i]);
  });
  input.addEventListener('blur', () => setTimeout(close, 150));
  input.addEventListener('focus', () => { if (results.length && input.value.trim().length >= 3) render(); });
}

function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
