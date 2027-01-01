// Offline check of pavement-or-dirt: live (vibration gets the final say) and planning (untagged ways read from
// their neighbours). Made-up ways and made-up vibration; no network.
// node tools/surface-check.mjs

const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };

const { graph, surfaceInfo, surfaceInContext } = await import('../js/osm.js');
const { prior, priorDist, fuse, summarize, ROAD_INDEX } = await import('../js/model.js');
const { SurfaceSense, VibrationAnalyzer, liveEstimate } = await import('../js/vibration.js');

let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'ok   ' : 'FAIL ') + msg); if (!cond) fails++; };

// ---------------------------------------------------------------- planning: untagged ways in context
// A made-up grid: nodes along a line every ~100 m.
let nid = 1, wid = 1;
const node = (i) => { const id = nid++; graph.nodes.set(id, { id, lat: 40, lon: -100 + i * 0.00117, ways: new Set() }); return id; };
const way = (nodes, tags) => { const id = wid++; graph.ways.set(id, { id, nodes, tags }); nodes.forEach((n) => graph.nodes.get(n).ways.add(id)); return graph.ways.get(id); };
function line(spec) { // [[tags, length in nodes], ...] joined end to end
  let prev = node(0), k = 1;
  return spec.map(([tags, n]) => { const ns = [prev]; for (let i = 0; i < n; i++) ns.push(prev = node(k++)); return way(ns, tags); });
}

// 1. An untagged link in the middle of a named paved bike path
const [, link1] = line([[{ highway: 'cycleway', surface: 'asphalt', name: 'River Trail' }, 3], [{ highway: 'path', name: 'River Trail' }, 1], [{ highway: 'cycleway', surface: 'asphalt', name: 'River Trail' }, 3]]);
const s1 = surfaceInContext(link1);
ok(s1.pavedProb >= 0.8 && s1.paved, `untagged link between paved pieces of the same path: ${pc(s1.pavedProb)} paved (was ${pc(surfaceInfo(link1.tags).pavedProb)})`);
ok(/likely paved/.test(s1.label) && /both ends/.test(s1.ctxWhy || ''), `says why: "${s1.label}" / "${s1.ctxWhy}"`);

// 2. Unnamed, still between paved paths
const [, link2] = line([[{ highway: 'cycleway', surface: 'asphalt' }, 2], [{ highway: 'path' }, 1], [{ highway: 'footway', surface: 'concrete' }, 2]]);
const s2 = surfaceInContext(link2);
ok(s2.pavedProb >= 0.7, `unnamed untagged link between two paved paths: ${pc(s2.pavedProb)} paved`);

// 3. Untagged path between dirt trails
const [, link3] = line([[{ highway: 'path', surface: 'dirt' }, 2], [{ highway: 'path' }, 2], [{ highway: 'path', surface: 'ground' }, 2]]);
const s3 = surfaceInContext(link3);
ok(s3.pavedProb <= 0.05 && /likely dirt/.test(s3.label), `untagged path between dirt trails: ${pc(s3.pavedProb)} paved, "${s3.label}"`);

// 4. A chain of untagged pieces still finds the paved path two pieces away
const [, c1, c2] = line([[{ highway: 'cycleway', surface: 'asphalt' }, 2], [{ highway: 'cycleway' }, 1], [{ highway: 'cycleway' }, 1], [{ highway: 'cycleway', surface: 'asphalt' }, 2]]);
ok(surfaceInContext(c1).pavedProb > 0.8 && surfaceInContext(c2).pavedProb > 0.8, `a chain of untagged bike-path pieces between paved ones: ${pc(surfaceInContext(c1).pavedProb)}`);

// 5. On its own: no change from the kind-of-way default, and it says it doesn't know
const [lone] = line([[{ highway: 'path' }, 3]]);
const s5 = surfaceInContext(lone);
ok(s5.pavedProb === surfaceInfo(lone.tags).pavedProb && /Trail: surface unknown, likely dirt/.test(s5.label), `a lone untagged trail keeps its default (${pc(s5.pavedProb)}), "${s5.label}"`);

// 6. A short cut-through between two streets leans paved, but only a little (roads count less than paths)
const [, cut] = line([[{ highway: 'residential' }, 2], [{ highway: 'path' }, 1], [{ highway: 'residential' }, 2]]);
const s6 = surfaceInContext(cut);
ok(s6.pavedProb > 0.12 && s6.pavedProb < 0.6, `untagged cut-through between streets: ${pc(s6.pavedProb)} paved (unsure, so it says "${s6.label}")`);

// 7. Tagged ways are left alone
const [tagged] = line([[{ highway: 'path', surface: 'gravel' }, 2], [{ highway: 'cycleway', surface: 'asphalt' }, 2]]);
ok(surfaceInContext(tagged).pavedProb === 0, 'a tagged gravel path stays gravel next to pavement');

// ---------------------------------------------------------------- riding: vibration gets the final say
const surf = (tags) => surfaceInfo(tags);
const spot = (tags, pavedProb) => {
  const surface = { ...surf(tags), ...(pavedProb != null ? { pavedProb, paved: pavedProb >= 0.5 } : {}) };
  return { surface, prior: prior({ surface, soil: null, wxSeries: null, time: 0, slopePct: 0 }), reports: [] };
};
const PAVE = 1.0, DIRT = 2.0; // rms / (0.6 + speed): dirt shakes about twice as hard here
const speed = 6;
let noise = 1;
const jitter = () => { noise = (noise * 9301 + 49297) % 233280; return Math.exp(((noise / 233280) - 0.5) * 0.2); };
function ride(seq, mode = 'bike') {
  const sense = new SurfaceSense(), analyzer = new VibrationAnalyzer();
  return seq.map(([base, feel]) => {
    const rms = feel * (0.6 + speed) * jitter();
    const r = liveEstimate(base, { rms, speed, mode, sense, analyzer, fuse, priorDist });
    return summarize(r.post).best;
  });
}
const street = spot({ highway: 'residential', surface: 'asphalt' });
const untaggedStreet = spot({ highway: 'residential' });
const rep = (n, x) => Array.from({ length: n }, () => x);

// 8. A 12-second dirt cut-through the map calls an (untagged) street
let r = ride([...rep(40, [street, PAVE]), ...rep(12, [untaggedStreet, DIRT]), ...rep(20, [street, PAVE])]);
const patch = r.slice(40, 52), firstDirt = patch.findIndex((b) => b !== ROAD_INDEX);
ok(firstDirt >= 0 && firstDirt <= 3 && patch.slice(firstDirt).every((b) => b !== ROAD_INDEX), `a dirt patch mapped as a street shows as dirt after ${firstDirt + 1} s and stays dirt`);
ok(r.slice(56).every((b) => b === ROAD_INDEX), 'back on the street it reads Road again');

// 9. Even ground tagged asphalt turns to dirt if it keeps feeling like dirt (the map can be wrong), but not at once
r = ride([...rep(40, [street, PAVE]), ...rep(15, [street, DIRT])]);
const flip = r.slice(40).findIndex((b) => b !== ROAD_INDEX);
ok(flip >= 3 && flip <= 10, `tagged asphalt that keeps feeling like dirt flips after ${flip + 1} s`);

// 10. One bump on a street doesn't
r = ride([...rep(40, [street, PAVE]), [street, DIRT * 1.5], ...rep(10, [street, PAVE])]);
ok(r.every((b) => b === ROAD_INDEX), 'a single bump (curb, rough crossing) stays Road');
r = ride([...rep(40, [untaggedStreet, PAVE]), [untaggedStreet, DIRT * 1.5], ...rep(10, [untaggedStreet, PAVE])]);
ok(r.every((b) => b === ROAD_INDEX), '…on an untagged street too');

// 11. A smooth untagged trail (the bike-path ride: untagged paths read as Tacky) reads as Road once riding
const path = spot({ highway: 'path' });
ok(summarize(priorDist(path.prior)).best !== ROAD_INDEX, 'without vibration an untagged trail is a dirt guess');
r = ride([...rep(40, [street, PAVE]), ...rep(20, [path, PAVE])]);
const rd = r.slice(40).findIndex((b) => b === ROAD_INDEX);
ok(rd >= 0 && rd <= 4 && r.slice(40 + rd).every((b) => b === ROAD_INDEX), `smooth untagged trail reads Road after ${rd + 1} s`);

// 12. Smooth ground tagged dirt stays dirt (packed or damp dirt is smooth too)
const dirtTrail = spot({ highway: 'path', surface: 'dirt' });
r = ride([...rep(40, [street, PAVE]), ...rep(20, [dirtTrail, PAVE])]);
ok(r.slice(40).every((b) => b !== ROAD_INDEX), 'smooth ground tagged dirt stays dirt');

// 13. Learns from dirt alone too (a ride that starts on a trail)
r = ride([...rep(30, [dirtTrail, DIRT]), ...rep(15, [path, PAVE])]);
ok(r.slice(30).filter((b) => b === ROAD_INDEX).length >= 10, 'starting on dirt, a smooth untagged path still reads Road');

// 14. Walking: steps drown out the ground, so the map decides
r = ride([...rep(40, [street, PAVE]), ...rep(12, [untaggedStreet, DIRT])], 'hike');
ok(r.every((b) => b === ROAD_INDEX), 'hike mode leaves pavement-or-not to the map');

// ---------------------------------------------------------------- surface values
{
  const row = (surface) => surfaceInfo({ highway: 'path', surface });
  ok(row('cobblestone').paved && row('chipseal').paved && row('bricks').paved, 'cobbles, chipseal and brick read as paved');
  ok(!row('mulch').paved && row('shells').known, 'mulch and shells are known, and not paved');
  const mix = row('dirt;gravel');
  ok(mix.known && mix.label === 'Dirt and gravel' && mix.susceptibility > 0.3 && mix.susceptibility < 0.75, `a mix is averaged: ${mix.label}, ${mix.susceptibility}`);
  ok(Math.abs(row('asphalt;dirt').pavedProb - 0.485) < 0.01, 'half asphalt, half dirt: about even');
  ok(!row('constructor').known && !row('something new').known, 'an unknown value reads as untagged');
}

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);

function pc(v) { return Math.round(v * 100) + '%'; }
