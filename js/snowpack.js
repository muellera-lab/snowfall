// Estimated snow on the ground, hour by hour: new snow piles up, settles and melts.
//
// Melt, dry hours:  USDA NRCS National Engineering Handbook 630, ch. 11, degree-day method.
//                   2.74 mm of water per °C above freezing per day, its value for sites with no
//                   local calibration (typical range 1.6–6.0).
// Melt, rainy hours: US Army Corps of Engineers EM 1110-2-1406, open or partly forested sites:
//                   M = (1.33 + 0.239 k v + 0.0126 P) T + 2.3   mm/day, v in km/h, P in mm/day.
// Settling:         density approaches 300 kg/m³ at 1% an hour (Verseghy 1991; used in ISBA).
const DEGREE_DAY = 2.74;
const WIND_EXPOSURE = 0.5;    // k: 1 is open plains, about 0.3 dense forest; a middle value for suburbs
const RAIN_THRESHOLD = 0.25;  // mm/h
const SETTLED = 300, SETTLE_RATE = 0.01;
const OLD_SNOW = 250;         // kg/m³, assumed for snow already lying at the start
const CM_PER_MM = 0.7;        // Open-Meteo's snowfall: 7 cm of snow from 10 mm of water

function meltPerHour(tempC, rain, wind) { // mm of water
  if (tempC <= 0) return 0;
  if (rain < RAIN_THRESHOLD) return DEGREE_DAY * tempC / 24;
  return ((1.33 + 0.239 * WIND_EXPOSURE * wind + 0.0126 * rain * 24) * tempC + 2.3) / 24;
}

// hours: [{ snow, lake (cm), temp (°C), precip (mm), wind (km/h) }], start: cm already lying.
function simulateSnowpack(hours, start) {
  let water = start * OLD_SNOW / 100, density = OLD_SNOW, lakeWater = 0, fallen = start;
  const out = { depth: [], lake: [], fallen: [] };
  for (const h of hours) {
    const added = h.snow / CM_PER_MM;
    if (added > 0) {
      // Average the depths of old and new snow, so depth grows by exactly the new snowfall.
      const depth = water / density + added / (100 / CM_PER_MM);
      water += added; lakeWater += h.lake / CM_PER_MM;
      density = water / depth;
      fallen += h.snow;
    }
    density = SETTLED + (density - SETTLED) * Math.exp(-SETTLE_RATE);
    const melt = Math.min(water, meltPerHour(h.temp, Math.max(0, h.precip - added), h.wind));
    lakeWater *= water > 0 ? 1 - melt / water : 0;
    water -= melt;
    if (water < 0.001) { water = lakeWater = 0; density = 100 / CM_PER_MM; }
    const depth = water / density * 100;
    out.depth.push(depth);
    out.lake.push(water ? depth * Math.min(1, lakeWater / water) : 0);
    out.fallen.push(fallen);
  }
  return out;
}

// Runs the model on the mix and adds the daily results to each day.
function addSnowpack(days, raw, enabled) {
  const H = raw.hourly, on = MODELS.filter(m => enabled.has(m.id));
  const mean = (name, i, models = on) => {
    const v = models.map(m => H[`${name}_${m.id}`]?.[i]).filter(x => x != null);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  };
  const hours = days.flatMap((d, n) => {
    // Hourly values are scaled to add up to the day's total shown elsewhere.
    const all = d.perHour.reduce((s, h) => s + h.snow, 0), lake = d.perHour.reduce((s, h) => s + h.lake, 0);
    return d.perHour.map((h, k) => {
      const i = n * 24 + k;
      h.temp = mean('temperature_2m', i); // also shown in the hourly chart
      h.wind = mean('wind_speed_10m', i);
      const precip = mean('precipitation', i) ?? 0;
      return {
        snow: all ? h.snow / all * (d.snow ?? 0) : (d.snow ?? 0) / 24,
        lake: lake ? h.lake / lake * Math.min(d.lake, d.snow ?? 0) : 0,
        temp: h.temp ?? ((d.hi ?? 0) + (d.lo ?? 0)) / 2,
        // With an NWS amount in place of the mix, keep the models' rain and swap only the snow.
        precip: h.mix == null ? precip : Math.max(0, precip - h.mix / CM_PER_MM) + h.snow / CM_PER_MM,
        wind: h.wind ?? 0,
      };
    });
  });
  const start = on.length ? (mean('snow_depth', 0) ?? mean('snow_depth', 0, MODELS) ?? 0) * 100 : 0;
  const pack = simulateSnowpack(hours, start);
  days.forEach((d, n) => {
    const last = n * 24 + 23, before = n ? pack.depth[last - 24] : start;
    const own = MODELS.map(m => H[`snow_depth_${m.id}`]?.[last]).filter(x => x != null).map(x => x * 100);
    d.ground = {
      depth: pack.depth[last], lost: Math.max(0, before + (d.snow ?? 0) - pack.depth[last]),
      thaw: hours.slice(n * 24, last + 1).filter(h => h.temp > 0).length,
      models: own.length > 1 ? [Math.min(...own), Math.max(...own)] : null,
    };
  });
  return { ...pack, start };
}
