// Two just-for-fun outlooks: snow days and white holidays. Both are this app's own estimates.

// ---------- snow days ----------
// A rule of thumb, not fitted to real closings. It takes snow on the ground plus a big overnight
// total or heavy snow during the 6 to 8 AM bus run, or else bitter cold. Snowier, more northerly
// places are assumed to need more snow.
const SNOWDAY = {
  inches: lat => Math.max(1, Math.min(8, 5 + (lat - 41.4) * 0.6)), // weighted overnight snow for an even chance
  rate: 0.75,    // inches an hour from 6 to 8 AM for an even chance, where 5 inches overnight is even
  ground: 1,     // inches lying at 8 AM for snow to count in full, on the same scale
  chill: -20,    // °F wind chill that makes a cold day likely
  alerts: [[/^Blizzard Warning/, 0.8], [/^Ice Storm Warning/, 0.75], [/^(Winter Storm|Lake Effect Snow|Heavy Snow) Warning/, 0.5],
    [/^(Winter Storm|Blizzard|Lake Effect Snow) Watch/, 0.2], [/^(Winter Weather|Lake Effect Snow) Advisory/, 0.15]], // at least this chance
};
const odds = x => 1 / (1 + Math.exp(-x));

function windChill(tempC, windKmh) { // °F, US National Weather Service formula
  const t = tempC * 9 / 5 + 32, v = windKmh / 1.609;
  return t > 50 || v < 3 ? t : 35.74 + 0.6215 * t - 35.75 * v ** 0.16 + 0.4275 * t * v ** 0.16;
}

// i: day index. evening: cm that fell 6 PM to midnight yesterday, needed when i is today.
function snowDay(days, i, place, alerts, raw, pack, enabled, evening = 0) {
  const d = days[i], weekday = new Date(d.date + 'T12:00Z').getUTCDay(), md = d.date.slice(5);
  if (weekday === 0 || weekday === 6) return { off: 'Weekend' };
  if (md >= '12-24' || md <= '01-01') return { off: 'Winter break for most schools' };
  if (isUS(place) && [0, 1].some(n => holidayOn(new Date(Date.parse(d.date) - n * 86400000).toISOString().slice(0, 10), place)?.name === 'Thanksgiving')) return { off: 'Thanksgiving break' };
  const sum = (day, from, to) => day.perHour.slice(from, to).reduce((s, h) => s + h.snow, 0);
  const before = i ? sum(days[i - 1], 18, 24) : evening;
  const overnight = before + sum(d, 0, 9);
  const weighted = before + sum(d, 0, 4) + sum(d, 4, 9) * 1.4 + sum(d, 9, 15) * 0.3; // the school run counts extra
  const need = SNOWDAY.inches(place.lat) * 2.54, scale = Math.min(1, SNOWDAY.inches(place.lat) / 5);
  const total = odds((weighted - need) / (need * 0.25));

  // Snow rate on the bus run, cm an hour. Each model votes, so one showing a burst still counts.
  // Model hours are labelled by when they end, NWS hours by when they start.
  const even = SNOWDAY.rate * 2.54 * scale, heavy = v => odds((v - even) / (even * 0.2));
  const rates = Object.entries(d.models).filter(([id]) => enabled.has(id)).map(([, m]) => m.hourly.slice(7, 9))
    .filter(v => v.every(x => x != null)).map(v => (v[0] + v[1]) / 2);
  const mean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
  const official = d.lead ? (d.perHour[6].snow + d.perHour[7].snow) / 2 : 0;
  const rate = Math.max(mean(rates), official), burst = Math.max(mean(rates.map(heavy)), heavy(official));

  const ground = pack.depth[i * 24 + 8], lying = Math.min(1, ground / (SNOWDAY.ground * 2.54 * scale));
  const chills = d.perHour.slice(6, 9).filter(h => h.temp != null).map(h => windChill(h.temp, h.wind ?? 0));
  const chill = chills.length ? Math.min(...chills) : null;
  const cold = chill == null ? 0 : odds((SNOWDAY.chill + 3 - chill) / 1.5); // about 90% at -20, 20% at -15
  const at = Date.parse(d.date + 'T06:00Z') - raw.utc_offset_seconds * 1000;
  const live = alerts.filter(a => Date.parse(a.onset || a.effective) <= at + 2 * 3600000 && Date.parse(a.ends || a.expires) >= at);
  // Alerts need snow on the ground too, except for ice.
  const [floor, alert] = live.map(a => [(SNOWDAY.alerts.find(([re]) => re.test(a.event))?.[1] ?? 0) * (/^Ice/.test(a.event) ? 1 : lying), a.event]).sort((a, b) => b[0] - a[0])[0] ?? [0];
  return { chance: Math.min(0.95, Math.max(floor, 1 - (1 - total * lying) * (1 - burst * lying) * (1 - cold))), overnight, rate, ground, chill, alert: floor >= 0.05 ? alert : null, led: !!(d.lead || (i && days[i - 1].lead)) };
}

// ---------- white holidays ----------
// White means at least 1 inch on the ground at sunset or sunrise. The box shows in November until
// Thanksgiving and in December until Christmas. Dates beyond the forecast use past years instead.
const WHITE = 2.54, PAST_YEARS = 30;
const isUS = place => (place.region || '').split(', ').pop() === 'US';

const inFlorida = place => /(^|, )(Florida|FL), US$/.test(place.region || '');

function holidays(year, place) {
  const firstDay = new Date(Date.UTC(year, 10, 1)).getUTCDay(), thursday = 22 + (11 - firstDay) % 7; // fourth Thursday
  return [...(isUS(place) ? [{ name: 'Thanksgiving', date: `${year}-11-${thursday}`, event: 'sunset' }] : []),
    { name: 'Christmas Eve', date: `${year}-12-24`, event: 'sunset' }, { name: 'Christmas Day', date: `${year}-12-25`, event: 'sunrise' }];
}
const holidayOn = (date, place) => holidays(+date.slice(0, 4), place).find(h => h.date === date);
// The holidays still to come this month.
const inSeason = (today, place) => holidays(+today.slice(0, 4), place).filter(h => h.date.slice(0, 7) === today.slice(0, 7) && h.date >= today);

// A time zone's offset on a date, in seconds: early November's clocks may change before Thanksgiving.
function offsetOn(date, timeZone) {
  const noon = Date.parse(date + 'T12:00Z');
  return (Date.parse(new Date(noon).toLocaleString('sv-SE', { timeZone }).replace(' ', 'T') + 'Z') - noon) / 1000;
}

// Local clock time, in hours, of the holiday's sunset or sunrise. Standard solar formulas, good to a few minutes.
function holidaySun({ date, event }, place, offsetSeconds) {
  const rad = Math.PI / 180, day = (Date.parse(date + 'T12:00Z') - Date.UTC(+date.slice(0, 4), 0, 0)) / 86400000;
  const b = 2 * Math.PI * (day - 81) / 364;
  const equation = 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b); // minutes
  const tilt = -23.44 * Math.cos(2 * Math.PI * (day + 10) / 365) * rad, lat = place.lat * rad;
  const cos = (Math.sin(-0.833 * rad) - Math.sin(lat) * Math.sin(tilt)) / (Math.cos(lat) * Math.cos(tilt));
  const half = Math.acos(Math.max(-1, Math.min(1, cos))) / rad / 15; // the far north has no sunrise: use noon
  const noon = 12 - place.lon / 15 - equation / 60 + offsetSeconds / 3600;
  return Math.max(0, Math.min(23, event === 'sunset' ? noon + half : noon - half));
}
const sunHour = (holiday, place, offsetSeconds) => `${holiday.date}T${String(Math.round(holidaySun(holiday, place, offsetSeconds))).padStart(2, '0')}:00`;

// Snow on the ground here at each holiday in season, past years, in cm: { name: [depth, ...] }. One small request per
// year, the first time a place is opened that month; kept for the rest of the season.
async function fetchWhiteHistory(place, today, timeZone) {
  if (!inSeason(today, place).length || (inFlorida(place) && today.slice(5, 7) === '12')) return null;
  const month = today.slice(0, 7), year = +today.slice(0, 4), key = `white2:${place.lat.toFixed(3)},${place.lon.toFixed(3)},${month}`;
  const cached = cacheGet(key, 60 * 24 * 40);
  if (cached) return cached;
  const years = Array.from({ length: PAST_YEARS }, (_, i) => year - 1 - i), out = {};
  let done = 0;
  const worker = async () => {
    for (let y; (y = years.shift());) {
      const list = holidays(y, place).filter(h => h.date.slice(5, 7) === month.slice(5));
      const url = `https://archive-api.open-meteo.com/v1/archive?latitude=${place.lat}&longitude=${place.lon}&timezone=auto` +
        `&start_date=${list[0].date}&end_date=${list.at(-1).date}&hourly=snow_depth&models=era5_land`;
      const hourly = await getJSON(url).catch(() => new Promise(r => setTimeout(r, 1500)).then(() => getJSON(url))).then(r => r.hourly, () => null);
      if (!hourly) continue;
      done++;
      for (const h of list) {
        const depth = hourly.snow_depth[hourly.time.indexOf(sunHour(h, place, offsetOn(h.date, timeZone)))];
        if (depth != null) (out[h.name] ??= []).push(+(depth * 100).toFixed(1));
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]); // the archive limits simultaneous requests
  if (done < PAST_YEARS * 0.8) throw new Error('Too few past years arrived');
  cacheSet(key, out);
  return out;
}

function whiteHolidays(days, pack, ensemble, history, place, timeZone) {
  const at = (list, p) => list[Math.round(p * (list.length - 1))], sorted = list => (list ?? []).slice().sort((a, b) => a - b);
  return inSeason(days[0].date, place).map(h => {
    const i = days.findIndex(d => d.date === h.date), runs = sorted(ensemble?.[`depth ${h.date}`]), past = sorted(history?.[h.name]);
    const sun = holidaySun(h, place, offsetOn(h.date, timeZone)), known = past.length >= 20;
    return { ...h, i, sun, years: past.length,
      depth: i < 0 ? null : pack.depth[i * 24 + Math.round(sun)],
      range: i >= 0 && runs.length >= 20 ? [at(runs, 0.1), at(runs, 0.9)] : null, // middle 80% of ensemble runs
      usual: known ? at(past, 0.5) : null, whiteYears: known ? past.filter(v => v >= WHITE).length : null };
  });
}

// ---------- model agreement ----------
// How closely the ticked models agree on a day: the spread next to the average amount. The extra
// half inch keeps tiny differences between tiny amounts from looking like disagreement.
function agreement(totals) {
  if (totals.length < 3) return null;
  const mean = totals.reduce((a, b) => a + b, 0) / totals.length;
  const sd = Math.sqrt(totals.reduce((s, v) => s + (v - mean) ** 2, 0) / totals.length), r = sd / (mean + 1.27);
  return r < 0.25 ? 'Strong' : r < 0.45 ? 'Fair' : 'Weak';
}
