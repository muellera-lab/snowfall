// Forecast data: Open-Meteo (models, ensembles, geocoding), NOAA GLERL (lake temps), NWS (alerts).
// Snow amounts are kept in centimetres everywhere and converted only for display.
const DAYS = 15;

const MODELS = [
  { id: 'ncep_nbm_conus', name: 'NBM', note: 'US blend, 2.5 km' },
  { id: 'gfs_seamless', name: 'GFS + HRRR', note: 'US, 3–25 km', upper: 'gfs_seamless' },
  { id: 'gem_seamless', name: 'GEM + HRDPS', note: 'Canada, 2.5–15 km', upper: 'gem_seamless' },
  { id: 'ecmwf_ifs', name: 'ECMWF', note: 'Europe, 9 km', upper: 'ecmwf_ifs025' },
  { id: 'ecmwf_aifs025_single', name: 'ECMWF AI', note: 'Europe, 25 km', upper: 'ecmwf_aifs025_single' },
  { id: 'icon_seamless', name: 'ICON', note: 'Germany, 11 km', upper: 'icon_seamless' },
];
const ENSEMBLES = ['gfs_seamless', 'ecmwf_ifs025', 'gem_global'];

// ---------- cache ----------
const CACHE = 'snow:v2:'; // change when the stored data changes shape
try { Object.keys(localStorage).filter(k => k.startsWith('snow:v1:')).forEach(k => localStorage.removeItem(k)); } catch { /* storage blocked */ }
function cacheGet(key, maxMinutes) {
  try {
    const hit = JSON.parse(localStorage.getItem(CACHE + key));
    if (hit && Date.now() - hit.t < maxMinutes * 60000) return hit.d;
  } catch { /* unreadable cache is the same as no cache */ }
  return null;
}
function cacheSet(key, d) {
  const value = JSON.stringify({ t: Date.now(), d });
  try { localStorage.setItem(CACHE + key, value); } catch {
    // Storage full: drop our own cached data and try once more.
    try {
      Object.keys(localStorage).filter(k => k.startsWith(CACHE)).forEach(k => localStorage.removeItem(k));
      localStorage.setItem(CACHE + key, value);
    } catch { /* run uncached */ }
  }
}

async function getJSON(url) {
  let res;
  try { res = await fetch(url, { signal: AbortSignal.timeout(45000) }); }
  catch { throw new Error('Couldn’t reach the forecast service. Check your connection.'); }
  const body = await res.json().catch(() => null);
  if (res.status === 429) throw new Error('The free forecast service’s request limit was reached. Wait a minute and try again.');
  if (!res.ok || !body || body.error) throw new Error((body && body.reason) || `Forecast service error (${res.status}).`);
  return body;
}

// Today's date (YYYY-MM-DD) in a time zone. A forecast saved before midnight starts on the wrong day.
const todayIn = timeZone => new Date().toLocaleDateString('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });

// ---------- point forecast ----------
async function fetchPoint(place, maxAge = 30) {
  const key = `point:${place.lat.toFixed(3)},${place.lon.toFixed(3)}`;
  const cached = cacheGet(key, maxAge);
  if (cached && cached.daily.time[0] === todayIn(cached.timezone)) return cached;
  const ids = [...new Set(MODELS.flatMap(m => [m.id, m.upper]).filter(Boolean))];
  const base = `latitude=${place.lat}&longitude=${place.lon}&timezone=auto&forecast_days=16`;
  const raw = await getJSON(`https://api.open-meteo.com/v1/forecast?${base}&models=${ids}` +
    '&daily=snowfall_sum,temperature_2m_max,temperature_2m_min,weather_code' +
    '&hourly=snowfall,temperature_2m,precipitation,wind_speed_10m,snow_depth,temperature_850hPa,temperature_925hPa,wind_speed_850hPa,wind_direction_850hPa,' +
    'wind_speed_925hPa,wind_direction_925hPa,wind_direction_700hPa');
  raw.fetched = Date.now();
  cacheSet(key, raw);
  return raw;
}

// Temperature right now, in °C.
async function fetchNow(place, maxAge = 10) {
  const key = `now:${place.lat.toFixed(3)},${place.lon.toFixed(3)}`;
  const cached = cacheGet(key, maxAge);
  if (cached) return cached;
  const { current, hourly } = await getJSON(`https://api.open-meteo.com/v1/forecast?latitude=${place.lat}&longitude=${place.lon}` +
    '&timezone=auto&current=temperature_2m,apparent_temperature&hourly=snowfall&past_days=1&forecast_days=1');
  const now = { temp: current.temperature_2m, feels: current.apparent_temperature, date: current.time.slice(0, 10),
    evening: hourly.snowfall.slice(18, 24).reduce((s, v) => s + (v ?? 0), 0) }; // yesterday from 6 PM
  cacheSet(key, now);
  return now;
}

// All ensemble members' daily snowfall: members[day] = [cm, ...]
async function fetchEnsemble(place, maxAge = 120) {
  const key = `ens3:${place.lat.toFixed(3)},${place.lon.toFixed(3)}`;
  const cached = cacheGet(key, maxAge);
  if (cached) return cached;
  const holidayNear = [0, 1].some(k => inSeason(new Date(Date.now() + k * 15 * 86400000).toISOString().slice(0, 10), place).length); // snow depth is only needed then
  const results = await Promise.allSettled(ENSEMBLES.map(m => getJSON(
    `https://ensemble-api.open-meteo.com/v1/ensemble?latitude=${place.lat}&longitude=${place.lon}` +
    `&timezone=auto&forecast_days=16&daily=snowfall_sum${holidayNear ? '&hourly=snow_depth' : ''}&models=${m}`)));
  const byDate = {};
  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    const { time: hours = [], ...depths } = r.value.hourly ?? {};
    for (const holiday of [...new Set(hours.map(t => t.slice(0, 10)))].map(date => holidayOn(date, place)).filter(Boolean)) {
      const i = hours.indexOf(sunHour(holiday, place, r.value.utc_offset_seconds));
      if (i >= 0) (byDate[`depth ${holiday.date}`] ??= []).push(...Object.values(depths).map(v => v[i]).filter(v => v != null).map(v => v * 100));
    }
    const { time, ...series } = r.value.daily;
    for (const values of Object.values(series)) {
      values.forEach((v, i) => { if (v != null) (byDate[time[i]] ??= []).push(v); });
    }
  }
  if (results.every(r => r.status === 'fulfilled')) cacheSet(key, byDate);
  return byDate;
}

// ---------- map grid ----------
// One request returns every model for every grid cell, so switching model is instant.
const GRID = { nx: 18, ny: 14 };
async function fetchGrid(place, scope, timezone, maxAge = 180) {
  const [dLat, dLon] = scope === 'region' ? [0.75, 1] : [0.3, 0.4];
  const snap = (v, d) => Math.round(v / d) * d;
  const lat0 = Math.max(-85, Math.min(85 - dLat * GRID.ny, snap(place.lat, dLat) - dLat * (GRID.ny - 1) / 2));
  const lon0 = snap(place.lon, dLon) - dLon * (GRID.nx - 1) / 2;
  const key = `grid:${lat0.toFixed(2)},${lon0.toFixed(2)},${scope},${timezone}`;
  const cached = cacheGet(key, maxAge);
  if (cached && cached.time[0] === todayIn(timezone)) return cached;
  const lats = [], lons = [];
  for (let y = 0; y < GRID.ny; y++) for (let x = 0; x < GRID.nx; x++) {
    lats.push((lat0 + y * dLat).toFixed(2));
    lons.push(((lon0 + x * dLon + 540) % 360 - 180).toFixed(2));
  }
  const cells = await getJSON(`https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}` +
    `&daily=snowfall_sum&forecast_days=16&timezone=${encodeURIComponent(timezone)}&models=${MODELS.map(m => m.id)}`);
  const grid = { lat0, lon0, dLat, dLon, ...GRID, time: cells[0].daily.time, models: {} };
  for (const m of MODELS) {
    grid.models[m.id] = grid.time.map((_, d) => cells.map(c => c.daily[`snowfall_sum_${m.id}`]?.[d] ?? null));
  }
  cacheSet(key, grid);
  return grid;
}

// ---------- lake temperatures ----------
// js/lake-temps.js is refreshed by serve.py. An old file is ignored in favour of seasonal averages.
function loadLakeTemps() {
  if (typeof LAKE_TEMPS === 'undefined') return null;
  const temps = LAKE_TEMPS.csv.split(',').map(t => t === '' ? null : +t);
  const ageDays = (Date.now() - Date.parse(LAKE_TEMPS.date)) / 86400000;
  return temps.length === LAKE_GRID.nlat * LAKE_GRID.nlon && ageDays < 14 ? { date: LAKE_TEMPS.date, temps } : null;
}

// ---------- alerts and place search ----------
// Returns a list of alerts, or null when the service couldn't be reached.
// Points outside NWS coverage are refused with a 400 or 404, which means no alerts.
async function fetchAlerts(place) {
  try {
    const res = await fetch(`https://api.weather.gov/alerts/active?point=${place.lat.toFixed(3)},${place.lon.toFixed(3)}`,
      { signal: AbortSignal.timeout(20000), cache: 'no-store' });
    if (res.status === 400 || res.status === 404) return [];
    if (!res.ok) return null;
    const rank = ['Extreme', 'Severe', 'Moderate', 'Minor'];
    const order = a => (rank.indexOf(a.severity) + 5) % 5;
    return (await res.json()).features.map(f => f.properties)
      .filter(a => a.status === 'Actual' && a.messageType !== 'Cancel').sort((x, y) => order(x) - order(y));
  } catch { return null; }
}

const plain = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f.]/g, '').toLowerCase().trim();

// The place search knows "Alta, Utah" and "Alta, UT", but not "Alta Utah" or a half-typed "Alta, Uta".
// When it finds nothing, look up the town alone and match the rest against the start of its state or country.
async function searchPlaces(q) {
  const ask = async (name, count) => (await getJSON(`https://geocoding-api.open-meteo.com/v1/search?count=${count}&name=${encodeURIComponent(name)}`)).results || [];
  q = q.replace(/\s+/g, ' ').replace(/[\s,]+$/, '').trim();
  const comma = q.indexOf(','), words = q.split(' ');
  const splits = comma > 0 ? [[q.slice(0, comma), q.slice(comma + 1)]] // town, region
    : [1, 2].filter(n => words.length > n).map(n => [words.slice(0, -n).join(' '), words.slice(-n).join(' ')]);
  let hits = [], town = comma > 0 ? splits[0][0] : q;
  if (comma < 0 && splits[0]?.[1].length === 2) { // "Aspen CO" is a town and state, unless no town there has that name
    hits = await ask(splits[0].join(', '), 20);
    if (hits.some(r => plain(r.name) === plain(splits[0][0]))) town = splits[0][0]; else hits = [];
  }
  if (!hits.length) hits = await ask(q, 20);
  for (const [name, rest] of splits) {
    if (hits.length) break;
    town = name.trim();
    const region = plain(rest.split(',')[0]);
    if (town.length < 2) continue;
    if (comma < 0) hits = await ask(`${town}, ${region}`, 20);
    if (hits.length) break;
    const all = await ask(town, 100), starts = v => plain(v).startsWith(region);
    hits = [...all.filter(r => starts(r.admin1)), ...all.filter(r => !starts(r.admin1) && (starts(r.country) || starts(r.country_code)))];
  }
  const exact = r => plain(r.name) === plain(town); // "Alta" before "Altay"
  return [...hits.filter(exact), ...hits.filter(r => !exact(r))].slice(0, 8).map(r => ({
    name: r.name, region: [r.admin1, r.country_code].filter(Boolean).join(', '),
    lat: +r.latitude.toFixed(4), lon: +r.longitude.toFixed(4),
  }));
}
