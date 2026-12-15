// The local National Weather Service office's own snowfall forecast, from its forecast grid.
// Amounts come in blocks of up to 6 hours and reach about a week ahead. During a winter
// advisory, watch or warning they replace the model mix on the days the alert covers.
const WINTER_ALERT = /^(Winter Storm|Winter Weather|Blizzard|Lake Effect Snow|Heavy Snow|Ice Storm)\b/;
const HOUR = 3600000;

// { hours: { hour since 1970: cm }, near: 'near Solon, OH, US' }, or null outside NWS coverage. Throws if it can't be reached.
async function fetchNws(place, maxAge = 30) {
  const at = `${place.lat.toFixed(3)},${place.lon.toFixed(3)}`, key = `nws:${at}`;
  const cached = cacheGet(key, maxAge);
  if (cached) return cached.hours ? cached : null;
  const get = async url => {
    const res = await fetch(url, { signal: AbortSignal.timeout(20000), cache: 'no-cache' });
    if (res.status === 400 || res.status === 404) return null;
    if (!res.ok) throw new Error(`NWS error ${res.status}`);
    return (await res.json()).properties;
  };
  let grid = cacheGet(`nwsgrid2:${at}`, 1440);
  if (!grid) {
    const point = await get(`https://api.weather.gov/points/${at}`), town = point?.relativeLocation?.properties;
    grid = point?.forecastGridData && { url: point.forecastGridData, near: town ? `near ${town.city}, ${town.state}, US` : '' };
    if (!grid) { cacheSet(key, {}); return null; }
    cacheSet(`nwsgrid2:${at}`, grid);
  }
  const values = (await get(grid.url))?.snowfallAmount?.values;
  if (!values?.length) return { hours: {}, near: grid.near };
  const hours = {};
  for (const { validTime, value } of values) {
    const [from, span] = validTime.split('/'), [, d = 0, h = 0] = span.match(/^P(?:(\d+)D)?(?:T(\d+)H)?/);
    const start = Math.floor(Date.parse(from) / HOUR), n = d * 24 + +h;
    if (value != null) for (let i = 0; i < n; i++) hours[start + i] = value / 10 / n; // mm to cm, spread evenly
  }
  // Each update drops the hours already past. Keep the last forecast seen for them, so today's total holds.
  const first = Math.min(...Object.keys(hours)), before = cacheGet(key, 2880)?.hours ?? {};
  for (const [h, v] of Object.entries(before)) if (+h < first && +h > Date.now() / HOUR - 36) hours[h] = v;
  const nws = { hours, near: grid.near };
  cacheSet(key, nws);
  return nws;
}

// Adds d.nws (cm, or null) and d.mix to each day. Where a winter alert applies, d.lead names it
// and the day's snow becomes the NWS amount. Call before addSnowpack.
function addNws(days, raw, nws, alerts, allowed) {
  const dayStart = i => Date.parse(`${raw.daily.time[i]}T00:00Z`) / HOUR - raw.utc_offset_seconds / 3600;
  const winter = (alerts ?? []).filter(a => WINTER_ALERT.test(a.event));
  days.forEach((d, i) => {
    d.mix = d.snow; d.nws = d.lead = null;
    if (!nws) return;
    const start = dayStart(i), official = d.perHour.map((_, h) => nws.hours[Math.floor(start + h)] ?? null);
    // Only hours already past may be missing; those keep the model amounts.
    if (official.every(v => v == null) || official.some((v, h) => v == null && start + h + 1 > Date.now() / HOUR)) return;
    const hourly = official.map((v, h) => v ?? d.perHour[h].snow);
    d.nws = hourly.reduce((a, b) => a + b, 0);
    const alert = winter.find(a => Date.parse(a.onset || a.effective) / HOUR < start + 24 && Date.parse(a.ends || a.expires) / HOUR > start);
    if (!alert || !allowed || d.snow == null) return;
    d.lead = alert.event;
    d.perHour.forEach((h, n) => {
      const share = h.snow > 0 ? h.lake / h.snow : h.share;
      h.mix = h.snow; h.snow = hourly[n]; h.lake = hourly[n] * share;
    });
    d.snow = d.nws;
    d.lake = d.perHour.reduce((s, h) => s + h.lake, 0);
  });
}

// The sentence in an alert that gives the snowfall, word for word.
function alertAmount(alert) {
  const what = (alert.description || '').replace(/\s+/g, ' ').match(/\* WHAT\.\.\.(.*?)(?= \* [A-Z]|$)/)?.[1] ?? '';
  return what.split(/(?<=\.)\s+/).find(s => /accumulation/i.test(s)) ?? '';
}
