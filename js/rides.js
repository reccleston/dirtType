// Rides you've saved, kept on this phone only (IndexedDB). A saved ride is the trip as recorded (js/trip.js): the
// track, the ground found, the prediction locked in at the time and your answers. Nothing in it is worked out again.
// 'ride:<start time>' is one whole ride; 'rides:<start time>' is its line in Activities.

import { saidOn } from './check.js';
import { wordsOf } from './journal.js';
import { idbGet, idbList, idbPutAll, idbDelete } from './store.js';

const keys = (id) => [`rides:${id}`, `ride:${id}`];

/** [south, west, north, east] */
const boxOf = (pts) => pts.reduce((b, p) => [Math.min(b[0], p.lat), Math.min(b[1], p.lon), Math.max(b[2], p.lat), Math.max(b[3], p.lon)], [90, 180, -90, -180]).map((v) => +v.toFixed(5));

/** The list's line for a ride */
export const rideLine = (t) => ({
  id: t.t0, t0: t.t0, t1: t.t1, dist: t.dist, away: t.away || 0, byLevel: t.byLevel,
  name: t.name ?? null, savedId: t.savedId ?? null, box: boxOf(t.pts), // to find rides of the same route without opening them all
  answers: saidOn(t).filter((s) => s.level != null).length,
  ice: t.ice || 0, day: t.day ?? null, words: wordsOf(t).slice(0, 3).map((w) => w.slice(0, 300)), notes: wordsOf(t).length,
});

/** Newest first */
export const listRides = async () => (await idbList('rides:'))?.sort((a, b) => b.t0 - a.t0) ?? null; // null: couldn't be read
export const loadRide = (id) => idbGet(keys(id)[1]);

/** True once it's really stored. Saving the same ride again replaces it. */
export function saveRide(trip) {
  navigator.storage?.persist?.().catch(() => {}); // ask the browser not to clear it when space runs low
  const [line, ride] = keys(trip.t0);
  return idbPutAll([[line, rideLine(trip)], [ride, trip]]);
}
export const deleteRide = (id) => idbDelete(keys(id));
