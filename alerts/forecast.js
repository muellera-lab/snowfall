// Each day's expected snow, worked out the way the app does: the average of the models (js/lake.js),
// or the local NWS office's amount on days covered by a winter alert (js/nws.js).
import { PLACE, POINT, WINTER } from './changes.js';

// Same models as MODELS in js/data.js.
const MODELS = ['ncep_nbm_conus', 'gfs_seamless', 'gem_seamless', 'ecmwf_ifs', 'ecmwf_aifs025_single', 'icon_seamless'];
const DAYS = 15, HOUR = 3600000;
const BIG = 6, FORGET = 4; // inches: tell about a day over BIG, and again only if it has dropped to FORGET since
const inches = cm => Math.round(cm / 2.54 * 10) / 10;

async function getJSON(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'snowfall-alerts', Accept: 'application/geo+json, application/json' }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`${new URL(url).hostname} answered ${r.status}`);
  return r.json();
}

export function fetchModels() {
  const [lat, lon] = POINT.split(',');
  return getJSON(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&timezone=auto&forecast_days=16&daily=snowfall_sum&hourly=snowfall&models=${MODELS}`);
}

// The winter alerts in force or coming up, with the times the app uses.
export const winterAlerts = features => features.map(f => f.properties)
  .filter(a => a.status === 'Actual' && a.messageType !== 'Cancel' && WINTER.test(a.event))
  .map(a => ({ from: Date.parse(a.onset || a.effective) / HOUR, to: Date.parse(a.ends || a.expires) / HOUR }));

// NWS snow by hour since 1970, in cm. Each update drops past hours, so `before` fills those in.
export async function fetchOfficial(before, now) {
  const { properties: point } = await getJSON(`https://api.weather.gov/points/${POINT}`);
  const { properties: grid } = await getJSON(point.forecastGridData);
  const hours = {};
  for (const { validTime, value } of grid.snowfallAmount?.values ?? []) {
    const [from, span] = validTime.split('/'), [, d = 0, h = 0] = span.match(/^P(?:(\d+)D)?(?:T(\d+)H)?/);
    const start = Math.floor(Date.parse(from) / HOUR), n = d * 24 + +h;
    if (value != null) for (let i = 0; i < n; i++) hours[start + i] = value / 10 / n;
  }
  const first = Math.min(...Object.keys(hours));
  for (const [h, v] of Object.entries(before)) if (+h < first && +h > now / HOUR - 36) hours[h] = v;
  return hours;
}

// [{ date, snow: cm or null }] for the next 15 days.
export function dailySnow(raw, official, alerts, now) {
  const average = a => a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
  return raw.daily.time.slice(0, DAYS).map((date, d) => {
    const used = MODELS.filter(m => raw.daily[`snowfall_sum_${m}`]?.[d] != null);
    const snow = average(used.map(m => raw.daily[`snowfall_sum_${m}`][d]));
    const start = Date.parse(`${date}T00:00Z`) / HOUR - raw.utc_offset_seconds / 3600;
    if (snow == null || !official || !alerts.some(a => a.from < start + 24 && a.to > start)) return { date, snow };
    const hours = Array.from({ length: 24 }, (_, h) => official[Math.floor(start + h)] ?? null);
    // Only hours already past may be missing; those keep the model amounts.
    if (hours.every(v => v == null) || hours.some((v, h) => v == null && start + h + 1 > now / HOUR)) return { date, snow };
    return { date, snow: hours.reduce((s, v, h) => s + (v ?? average(used.map(m => raw.hourly[`snowfall_${m}`]?.[d * 24 + h]).filter(x => x != null)) ?? 0), 0) };
  });
}

// A message for days newly over 6 inches, and the days to remember having told about.
export function bigSnow(days, told) {
  const still = days.filter(d => told.includes(d.date) && !(d.snow != null && inches(d.snow) <= FORGET)).map(d => d.date);
  const fresh = days.filter(d => d.snow != null && inches(d.snow) > BIG && !still.includes(d.date));
  if (!fresh.length) return { message: null, told: still };
  const name = d => new Date(`${d.date}T12:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
  const far = fresh.some(d => days.indexOf(d) > 6) ? ' More than a week out, so it may change a lot.' : '';
  return { told: [...still, ...fresh.map(d => d.date)].sort(),
    message: { title: `Over ${BIG} inches of snow expected in ${PLACE}`, body: `${fresh.map(d => `${name(d)}: ${inches(d.snow)} in`).join('. ')}.${far}`, tag: `big-${fresh[0].date}` } };
}
