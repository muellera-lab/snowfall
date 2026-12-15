// Two just-for-fun outlooks: snow days and a white Christmas. Both are this app's own estimates.

// ---------- snow days ----------
// A rule of thumb, not fitted to real closings. Snow that falls from the evening before until the
// school run counts most. Snowier, more northerly places are assumed to need more of it.
const SNOWDAY = {
  inches: lat => Math.max(1, Math.min(8, 5 + (lat - 41.4) * 0.6)), // weighted snow for an even chance
  chill: lat => -20 + Math.max(0, 41.4 - lat) * 3,                  // °F wind chill for an even chance
  alerts: [[/^Blizzard Warning/, 0.8], [/^Ice Storm Warning/, 0.75], [/^(Winter Storm|Lake Effect Snow|Heavy Snow) Warning/, 0.5],
    [/^(Winter Storm|Blizzard|Lake Effect Snow) Watch/, 0.2], [/^(Winter Weather|Lake Effect Snow) Advisory/, 0.15]], // at least this chance
};
const odds = x => 1 / (1 + Math.exp(-x));

function windChill(tempC, windKmh) { // °F, US National Weather Service formula
  const t = tempC * 9 / 5 + 32, v = windKmh / 1.609;
  return t > 50 || v < 3 ? t : 35.74 + 0.6215 * t - 35.75 * v ** 0.16 + 0.4275 * t * v ** 0.16;
}

// i: day index. evening: cm that fell 6 PM to midnight yesterday, needed when i is today.
function snowDay(days, i, place, alerts, raw, evening = 0) {
  const d = days[i], weekday = new Date(d.date + 'T12:00Z').getUTCDay(), md = d.date.slice(5);
  if (weekday === 0 || weekday === 6) return { off: 'Weekend' };
  if (md >= '12-24' || md <= '01-01') return { off: 'Winter break for most schools' };
  const sum = (day, from, to) => day.perHour.slice(from, to).reduce((s, h) => s + h.snow, 0);
  const before = i ? sum(days[i - 1], 18, 24) : evening;
  const overnight = before + sum(d, 0, 9);
  const weighted = before + sum(d, 0, 4) + sum(d, 4, 9) * 1.4 + sum(d, 9, 15) * 0.3; // the school run counts extra
  const need = SNOWDAY.inches(place.lat) * 2.54;
  const snow = odds((weighted - need) / (need * 0.25));
  const at7 = d.perHour[7], chill = at7.temp == null ? null : windChill(at7.temp, at7.wind ?? 0);
  const cold = chill == null ? 0 : odds((SNOWDAY.chill(place.lat) - chill) / 4);
  const at = Date.parse(d.date + 'T06:00Z') - raw.utc_offset_seconds * 1000;
  const live = alerts.filter(a => Date.parse(a.onset || a.effective) <= at + 2 * 3600000 && Date.parse(a.ends || a.expires) >= at);
  const [floor, alert] = live.map(a => [SNOWDAY.alerts.find(([re]) => re.test(a.event))?.[1] ?? 0, a.event]).sort((a, b) => b[0] - a[0])[0] ?? [0];
  return { chance: Math.min(0.95, Math.max(floor, 1 - (1 - snow) * (1 - cold))), overnight, chill, alert: floor ? alert : null, led: !!(d.lead || (i && days[i - 1].lead)) };
}

// ---------- white Christmas ----------
// White means at least 1 inch on the ground at 7 AM, the hour US records use.
const WHITE = 2.54;
const HOLIDAYS = { '12-24': 'Christmas Eve', '12-25': 'Christmas Day' };
function whiteChristmas(days, pack, ensemble) {
  return days.flatMap((d, i) => {
    const name = HOLIDAYS[d.date.slice(5)], runs = ensemble?.[`depth ${d.date}`] ?? [];
    return name ? [{ name, date: d.date, i, depth: pack.depth[i * 24 + 7], runs: runs.length,
      chance: runs.length >= 20 ? runs.filter(v => v >= WHITE).length / runs.length : null }] : [];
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
