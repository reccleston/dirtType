// Offline check of the snow flag (js/roadwx.js, js/model.js): snow lying on a trail counts on mild days too,
// and paved roads still only count right after fresh snow. Made-up weather; no network.
// node tools/snow-check.mjs

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };

const { surfaceInfo } = await import('../js/osm.js');
const { prior, hasHazard } = await import('../js/model.js');
const { Series } = await import('../js/weather.js');

let fails = 0;
const ok = (cond, msg) => { console.log((cond ? 'ok   ' : 'FAIL ') + msg); if (!cond) fails++; };

const N = 72, T0 = Date.UTC(2026, 0, 10), NOON = T0 + 60 * 3600e3;
/** Three days of steady weather. Defaults: a mild, bright, dry day with soil that isn't frozen. */
function weather({ air = 5, depth = 0, snowfall = 0, soil = 3 } = {}) {
  const c = (v) => Array(N).fill(v);
  return new Series(Array.from({ length: N }, (_, k) => T0 + k * 3600e3), {
    precipitation: c(0), soil_moisture_0_to_1cm: c(0.25), soil_moisture_1_to_3cm: c(0.25), soil_moisture_3_to_9cm: c(0.25),
    soil_temperature_0cm: c(soil), soil_temperature_6cm: c(soil), temperature_2m: c(air), et0_fao_evapotranspiration: c(0),
    cloud_cover: c(30), wind_speed_10m: c(5), shortwave_radiation: c(300), dew_point_2m: c(air - 6),
    snowfall: c(snowfall), snow_depth: c(depth), weather_code: c(1),
  }, 100);
}
const dirt = surfaceInfo({ highway: 'path', surface: 'dirt' });
const gravel = surfaceInfo({ highway: 'track', surface: 'gravel' });
const road = surfaceInfo({ highway: 'residential', surface: 'asphalt' });
const at = (surface, w) => prior({ surface, soil: null, wxSeries: weather(w), time: NOON, slopePct: 5, ctx: { elevation: 100 } });
const snowy = (p) => hasHazard(p.hazard) && p.hazard.kind === 'snow';

const mild = at(dirt, { depth: 0.2 });
ok(snowy(mild), 'dirt, 20 cm of snow, 5 °C: snow is flagged');
ok(mild.ice.ts <= 0, 'the surface under that snow is not said to be above freezing');
ok(snowy(at(gravel, { depth: 0.2 })), 'gravel, 20 cm of snow, 5 °C: snow is flagged');
ok(snowy(at(dirt, { depth: 0.2, air: -4 })), 'dirt, 20 cm of snow, -4 °C: still flagged');
ok(!hasHazard(at(dirt, { depth: 0 }).hazard), 'dirt, no snow, 5 °C: nothing flagged');
ok(!hasHazard(at(dirt, { depth: 0.02 }).hazard), 'dirt, 2 cm left on a mild day: nothing flagged');
ok(at(dirt, { depth: 0 }).ice.ts > 1, 'bare dirt keeps its own surface temperature');
ok(!hasHazard(at(road, { depth: 0.2 }).hazard), 'paved road, 20 cm beside it, 5 °C: nothing flagged (plowed)');
ok(at(dirt, { depth: 0.2 }).mean === at(dirt, { depth: 0 }).mean, 'the ground type (Firm to Sloppy) is not changed by the snow flag');

console.log(fails ? `\n${fails} failed` : '\nAll good');
process.exit(fails ? 1 : 0);
