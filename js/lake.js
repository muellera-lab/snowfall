// Lake-effect analysis: traces the low-level wind upwind across the Great Lakes and checks
// the ingredients forecasters use (lake/air temperature contrast, fetch, wind shear).
const LAKES = {
  // Typical mid-month surface temperature (°C), Jan–Dec. Used only if NOAA's live analysis is unavailable.
  S: { name: 'Lake Superior', clim: [2.5, 1, 1, 2, 3, 5, 10, 15, 14, 10, 7, 4.5] },
  M: { name: 'Lake Michigan', clim: [3.5, 2, 2, 3.5, 6, 12, 19, 21.5, 19, 14, 9.5, 6] },
  H: { name: 'Lake Huron', clim: [3, 1.5, 1, 2.5, 5, 10, 17.5, 20.5, 18, 13, 9, 5.5] },
  E: { name: 'Lake Erie', clim: [1.5, 0.5, 1, 5, 11, 18, 23, 24, 21, 15.5, 10.5, 5.5] },
  O: { name: 'Lake Ontario', clim: [3.5, 2, 2, 3.5, 6, 12, 20, 22, 19, 14, 9.5, 6] },
};
const ICE_BELOW = 0.2;      // °C: water this cold is treated as ice-covered
const MAX_INLAND_KM = 160;  // how far lake bands are followed inland
const MIN_FETCH_KM = 60;
const MIN_CONTRAST = 13;    // °C lake minus 850 hPa: the standard lake-effect threshold
const MAX_SHEAR = 60;       // degrees of wind turning between 925 and 700 hPa

const clamp01 = x => Math.max(0, Math.min(1, x));
const rad = d => d * Math.PI / 180;

function waterAt(lat, lon, live) {
  const G = LAKE_GRID;
  const i = Math.round((lat - G.lat0) / G.dlat), j = Math.round((lon - G.lon0) / G.dlon);
  if (i < 0 || j < 0 || i >= G.nlat || j >= G.nlon) return null;
  const id = G.rows[i][j];
  if (id === '.') return null;
  const t = (live && live.temps[i * G.nlon + j]) ?? LAKES[id].clim[new Date().getMonth()];
  return t < ICE_BELOW ? null : { id, t };
}

// Walk upwind until the first lake has been crossed. Short gaps (islands, points) are tolerated.
function traceRay(place, from, live) {
  const STEP = 6, GAP = 24;
  const dLat = STEP * Math.cos(rad(from)) / 111.2;
  let lat = place.lat, lon = place.lon, fetch = 0, sum = 0, inland = null, gap = 0;
  const counts = {};
  for (let km = 0; km < 800; km += STEP) {
    const w = waterAt(lat, lon, live);
    if (w) {
      inland ??= km; gap = 0; fetch += STEP; sum += w.t;
      counts[w.id] = (counts[w.id] || 0) + 1;
    } else if (inland === null) {
      if (km > MAX_INLAND_KM) return null;
    } else {
      gap += STEP;
      if (gap > GAP) {
        if (fetch >= 18) break;                         // the lake has been crossed
        fetch = 0; sum = 0; inland = null; gap = 0;     // only a bay or sliver: keep looking
        for (const k in counts) delete counts[k];
      }
    }
    lat += dLat;
    lon += STEP * Math.sin(rad(from)) / (111.2 * Math.cos(rad(lat)));
  }
  if (!fetch) return null;
  const lake = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
  return { fetch, inland, lake, water: sum / (fetch / STEP) };
}

// Wind is never exactly steady, so average three rays 6° apart. Cached per 3° of direction.
function makeTracer(place, live) {
  const cache = {};
  return dir => {
    const d = (Math.round(dir / 3) * 3 + 360) % 360;
    if (d in cache) return cache[d];
    const rays = [-6, 0, 6].map(o => traceRay(place, d + o, live)).filter(Boolean);
    if (rays.length < 2) return cache[d] = null;
    const mean = k => rays.reduce((s, r) => s + r[k], 0);
    return cache[d] = {
      fetch: mean('fetch') / 3, inland: mean('inland') / rays.length, water: mean('water') / rays.length,
      lake: (rays.find(r => rays.filter(q => q.lake === r.lake).length > 1) || rays[0]).lake,
    };
  };
}

const uv = (speed, dir) => [speed * Math.sin(rad(dir)), speed * Math.cos(rad(dir))];
const dirOf = (x, y) => (Math.atan2(x, y) * 180 / Math.PI + 360) % 360;
const turn = (a, b) => Math.abs((a - b + 540) % 360 - 180);

// One model hour. Returns null when no lake is upwind or data is missing.
function assessHour(h, trace) {
  if ([h.t850, h.s850, h.d850].some(v => v == null)) return null;
  const a = uv(h.s850, h.d850), b = h.s925 != null && h.d925 != null ? uv(h.s925, h.d925) : a;
  const x = (a[0] + b[0]) / 2, y = (a[1] + b[1]) / 2;
  const dir = dirOf(x, y), speed = Math.hypot(x, y);
  const up = trace(dir);
  if (!up) return null;
  const contrast = up.water - h.t850;
  const shear = h.d700 != null ? turn(h.d925 ?? h.d850, h.d700) : 0;
  const active = contrast >= MIN_CONTRAST && up.fetch >= MIN_FETCH_KM && shear <= MAX_SHEAR && speed >= 12;
  // A relative 0–100 index of how favourable the setup is, not a probability.
  const score = 100 * clamp01((contrast - 10) / 10) * clamp01((up.fetch - 30) / 130) *
    clamp01((75 - shear) / 45) * clamp01((speed - 6) / 14) * (1 - 0.6 * clamp01(up.inland / MAX_INLAND_KM));
  return { active, score, contrast, shear, speed, dir, ...up };
}

const lakeLevel = s => s >= 55 ? 'High' : s >= 30 ? 'Moderate' : s >= 12 ? 'Low' : 'None';

// ---------- combine models into days ----------
function analyse(raw, ensemble, live, place, enabled) {
  const { hourly: H, daily: D } = raw;
  const trace = makeTracer(place, live);
  const nearLake = Array.from({ length: 36 }, (_, i) => trace(i * 10)).some(r => r && r.fetch >= MIN_FETCH_KM);
  const on = MODELS.filter(m => enabled.has(m.id));
  const avg = a => a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;

  // Lake setup for each model hour. This uses every model with upper-air data, mixed in or not.
  const uppers = [...new Set(MODELS.map(m => m.upper).filter(Boolean))];
  const setup = {};
  for (const u of uppers) {
    const g = v => H[`${v}_${u}`] || [];
    setup[u] = H.time.map((_, i) => nearLake ? assessHour({
      t850: g('temperature_850hPa')[i], s850: g('wind_speed_850hPa')[i], d850: g('wind_direction_850hPa')[i],
      s925: g('wind_speed_925hPa')[i], d925: g('wind_direction_925hPa')[i], d700: g('wind_direction_700hPa')[i],
    }, trace) : null);
  }
  const hasUpper = (u, i) => H[`temperature_850hPa_${u}`]?.[i] != null;
  const hours = H.time.map((t, i) => {
    const avail = uppers.filter(u => hasUpper(u, i));
    const hits = avail.map(u => setup[u][i]).filter(Boolean);
    return {
      share: avail.length ? hits.filter(s => s.active).length / avail.length : 0,
      score: avail.length ? hits.reduce((s, h) => s + h.score, 0) / avail.length : 0, hits,
    };
  });
  const lakeShare = (m, i) => m.upper && hasUpper(m.upper, i) ? (setup[m.upper][i]?.active ? 1 : 0) : hours[i].share;

  return D.time.slice(0, DAYS).map((date, d) => {
    const models = {};
    for (const m of MODELS) {
      const total = D[`snowfall_sum_${m.id}`]?.[d];
      if (total == null) continue;
      let all = 0, lake = 0;
      const hourly = [];
      for (let i = d * 24; i < d * 24 + 24; i++) {
        const v = H[`snowfall_${m.id}`]?.[i];
        hourly.push(v ?? null);
        if (v) { all += v; lake += v * lakeShare(m, i); }
      }
      models[m.id] = { total, lake: all ? total * lake / all : 0, hourly };
    }
    const used = on.filter(m => models[m.id]);
    const daily = k => avg(on.map(m => D[`${k}_${m.id}`]?.[d]).filter(v => v != null));
    const perHour = Array.from({ length: 24 }, (_, h) => {
      const have = used.filter(m => models[m.id].hourly[h] != null);
      return {
        snow: avg(have.map(m => models[m.id].hourly[h])) ?? 0,
        lake: avg(have.map(m => models[m.id].hourly[h] * lakeShare(m, d * 24 + h))) ?? 0,
        score: hours[d * 24 + h].score, share: hours[d * 24 + h].share,
      };
    });
    const smooth = perHour.map((_, h) => avg(perHour.slice(Math.max(0, h - 1), h + 2).map(x => x.score)));
    const peak = smooth.indexOf(Math.max(...smooth));
    const hits = hours[d * 24 + peak].hits.sort((a, b) => b.score - a.score);
    const main = hits[0] && hits.filter(h => h.lake === hits[0].lake);
    const members = (ensemble?.[date] || []).slice().sort((a, b) => a - b);
    const q = p => members[Math.round(p * (members.length - 1))];
    return {
      date, models, perHour, used: used.length,
      snow: avg(used.map(m => models[m.id].total)), lake: avg(used.map(m => models[m.id].lake)) ?? 0,
      hi: daily('temperature_2m_max'), lo: daily('temperature_2m_min'),
      code: D.weather_code_ecmwf_ifs?.[d] ?? D.weather_code_gfs_seamless?.[d],
      ens: members.length >= 20 ? { lo: q(0.1), hi: q(0.9), members } : null,
      setup: {
        nearLake, peak, score: smooth[peak], level: lakeLevel(smooth[peak]),
        detail: main && {
          lake: main[0].lake, models: main.length,
          dir: dirOf(main.reduce((s, h) => s + uv(h.speed, h.dir)[0], 0), main.reduce((s, h) => s + uv(h.speed, h.dir)[1], 0)),
          ...Object.fromEntries(['fetch', 'water', 'contrast', 'shear', 'speed'].map(k => [k, avg(main.map(h => h[k]))])),
        },
      },
    };
  });
}
