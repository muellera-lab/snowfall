const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const saved = (k, fallback) => { try { return JSON.parse(localStorage.getItem('snow:' + k)) ?? fallback; } catch { return fallback; } };
const save = (k, v) => { try { localStorage.setItem('snow:' + k, JSON.stringify(v)); } catch { /* private mode */ } };

// The app opens here. Reloading a tab keeps whichever place it was showing.
const HOME = { name: 'Solon', region: 'Ohio, US', lat: 41.3898, lon: -81.4412 };
const samePlace = (a, b) => a.lat === b.lat && a.lon === b.lon;
const lastPlace = () => { try { return JSON.parse(sessionStorage.getItem('snow:place')); } catch { return null; } };
const state = {
  place: lastPlace() || HOME, recents: saved('recents', []), unit: saved('unit', 'in'),
  off: new Set(saved('off', [])), scope: saved('scope', 'local'),
  sum: 'day', mapModel: 'mix', day: 0, open: null,
  raw: null, now: null, ens: null, live: loadLakeTemps(), alerts: undefined, knownAlerts: [], nws: null, white: null, days: [], grid: null, load: 0, gridLoad: 0, timer: null,
};

// ---------- formatting ----------
const toUnit = cm => state.unit === 'in' ? cm / 2.54 : cm;
function num(cm) {
  const v = toUnit(cm);
  return v <= 0.005 ? '0' : v < 0.1 ? '<0.1' : v < 10 ? v.toFixed(1) : String(Math.round(v));
}
const amt = cm => `${num(cm)} ${state.unit}`;
const dateOf = iso => new Date(iso + 'T12:00:00Z');
const fmtDate = (iso, o) => dateOf(iso).toLocaleDateString('en-US', { timeZone: 'UTC', ...o });
const dayName = (d, style = 'long') => d === 0 ? 'Today' : fmtDate(state.days[d].date, { weekday: style });
const hour = h => `${h % 12 || 12} ${h % 24 < 12 ? 'AM' : 'PM'}`;
const temp = c => c == null ? '–' : `${Math.round(state.unit === 'in' ? c * 9 / 5 + 32 : c)}°`;
const tempDiff = c => state.unit === 'in' ? `${Math.round(c * 9 / 5)}°F` : `${Math.round(c)}°C`;
const tempUnit = c => `${temp(c)}${state.unit === 'in' ? 'F' : 'C'}`;
const dist = km => state.unit === 'in' ? `${Math.round(km / 1.609)} mi` : `${Math.round(km)} km`;
const speed = k => state.unit === 'in' ? `${Math.round(k / 1.609)} mph` : `${Math.round(k)} km/h`;
const compass = d => ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'][Math.round(d / 22.5) % 16];
const part = h => h < 5 ? 'overnight' : h < 12 ? 'in the morning' : h < 17 ? 'in the afternoon' : 'in the evening';
const list = a => a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a.at(-1)}`;
const enabled = () => new Set(MODELS.filter(m => !state.off.has(m.id)).map(m => m.id));
const NOTABLE = 0.5; // cm: a day's snow worth talking about

function icon(day) {
  const cloud = '<path d="M7 17h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 10.5 3.3 3.3 0 0 0 7 17z"/>';
  const flakes = '<path d="M8 20.5v.01M12 22v.01M16 20.5v.01"/>';
  const drops = '<path d="M8 19.5l-.7 2M12.5 19.5l-.7 2M17 19.5l-.7 2"/>';
  const sun = '<circle cx="12" cy="12" r="4.2"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4l1.4-1.4M17 7l1.4-1.4"/>';
  const c = day.code ?? 3;
  const [name, body] = day.snow >= NOTABLE || [71, 73, 75, 77, 85, 86].includes(c) ? ['Snow', cloud + flakes]
    : c >= 51 ? ['Rain or mix', cloud + drops] : c <= 1 ? ['Mostly clear', sun] : ['Cloudy', cloud];
  return `<svg class="icon" viewBox="0 0 24 24" role="img" aria-label="${name}">${body}</svg>`;
}

// ---------- rendering ----------
function renderHero() {
  const total = state.days.reduce((s, d) => s + (d.snow ?? 0), 0);
  const lake = state.days.reduce((s, d) => s + d.lake, 0);
  const first = state.days.findIndex(d => d.snow >= NOTABLE);
  const big = state.days.reduce((b, d, i) => (d.snow ?? 0) > (state.days[b].snow ?? 0) ? i : b, 0);
  const when = d => d === 0 ? 'today' : d === 1 ? 'tomorrow' : fmtDate(state.days[d].date, { weekday: 'long', month: 'short', day: 'numeric' });
  let text;
  if (!enabled().size) text = 'Tick at least one model below to see a forecast.';
  else if (first < 0) text = 'No meaningful snow in the forecast for the next 15 days.';
  else {
    text = first === 0 ? 'Snow today. ' : `The next snow arrives ${when(first)}. `;
    text += big === first ? `That’s also the snowiest day, at ${amt(state.days[big].snow)}.` : `The snowiest day looks like ${when(big)}, at ${amt(state.days[big].snow)}.`;
    if (big > 7) text += ' That far out, expect the timing and amount to change.';
  }
  const led = state.days.map((d, i) => d.lead ? i : -1).filter(i => i >= 0);
  if (led.length) {
    const sum = k => led.reduce((s, i) => s + state.days[i][k], 0);
    text += ` National Weather Service amounts lead ${led.length > 2 ? `${when(led[0])} through ${when(led.at(-1))}` : list(led.map(when))} (${list([...new Set(led.map(i => state.days[i].lead))])}): ${amt(sum('nws'))}, against ${amt(sum('mix'))} from the models.`;
  }
  const near = state.days[0].setup.nearLake;
  const ground = enabled().size ? groundText() : '';
  $('#hero').innerHTML = `
    <div class="herotop">
      <h1>${esc(state.place.name)} <span>${esc(state.place.region)}</span></h1>
      <div class="now">
        ${state.now?.temp != null ? `<b aria-label="${temp(state.now.temp)} now">${temp(state.now.temp)}</b><span>Now, feels like ${temp(state.now.feels)}</span>` : ''}
        <span class="hilo">Today’s high <strong>${temp(state.days[0].hi)}</strong> low <strong>${temp(state.days[0].lo)}</strong></span>
      </div>
    </div>
    <div class="figures">
      <div class="total"><b>${num(total)}</b><span>${state.unit}</span><p>of snow in the next 15 days</p></div>
      ${near ? `<div class="lakefig"><b>${num(lake)}</b><span>${state.unit}</span><p><i class="key lake"></i>of it in lake-effect setups</p></div>` : ''}
    </div>
    <p class="summary">${esc(text)}${near ? '' : ' Lake-effect tracking covers places downwind of the Great Lakes, so it’s off here.'}</p>
    ${ground ? `<p class="summary">${ground}</p>` : ''}
    <p class="driftkey"><span><i class="key ground"></i>On the ground (estimate)</span><span><i class="dash"></i>All the snow that falls</span></p>
    <p class="updated">Updated ${new Date(state.raw.fetched).toLocaleString('en-US', { ...(new Date(state.raw.fetched).toDateString() === new Date().toDateString() ? {} : { month: 'short', day: 'numeric' }), hour: 'numeric', minute: '2-digit' })}</p>`;
  renderScene();
}

// One sentence on how the snow on the ground builds, melts and rebuilds.
function groundText() {
  const depth = state.days.map(d => d.ground.depth), last = DAYS - 1, BARE = 0.25; // cm
  const on = i => i ? fmtDate(state.days[i].date, { weekday: 'short', month: 'short', day: 'numeric' }) : 'today';
  const peak = depth.indexOf(Math.max(...depth)), end = `<strong>${amt(depth[last])} on the ground</strong>`;
  if (depth[peak] < BARE) return state.days.some(d => d.snow >= NOTABLE) ? 'Little or none of it should last on the ground.' : '';
  if (peak === last || depth[peak] - depth[last] < 0.5) return `After melting and settling, expect about ${end} by ${on(last)}.`;
  const bare = depth.findIndex((v, i) => i > peak && v < BARE);
  if (bare < 0) return `After melting and settling, expect about ${end} by ${on(last)}, down from ${amt(depth[peak])} on ${on(peak)}.`;
  const gone = `Snow on the ground should peak near <strong>${amt(depth[peak])}</strong> ${peak ? `on ${on(peak)}` : 'today'}, then mostly melt by ${on(bare)}`;
  return depth[last] >= BARE ? `${gone}. By ${on(last)}, expect about ${end}.` : `${gone}.`;
}

let sceneKey = '';
// Snow on the ground at one hour, shown at that point on the drift.
function showDriftTip(h) {
  const n = state.pack?.depth.length;
  if (!n || !enabled().size) return hideDriftTip();
  h = Math.max(0, Math.min(n - 1, h));
  const box = $('#drifttip'), text = box.querySelector('p'), x = (h + 0.5) / n * Scene.W;
  const depth = num(state.pack.depth[h]);
  text.innerHTML = `<strong>${depth === '0' ? 'No snow' : `${depth} ${state.unit}`} on the ground</strong>${fmtDate(state.days[Math.floor(h / 24)].date, { weekday: 'short', month: 'short', day: 'numeric' })}, ${hour(h % 24)}`;
  box.hidden = false;
  box.style.transform = `translate(${x}px, ${Scene.surface(x)}px)`;
  const half = text.offsetWidth / 2; // keep the whole label on screen
  text.style.left = `${Math.max(half + 6, Math.min(Scene.W - half - 6, x)) - x}px`;
}
function hideDriftTip() { $('#drifttip').hidden = true; }
function renderScene() {
  const hourNow = new Date(Date.now() + state.raw.utc_offset_seconds * 1000).getUTCHours();
  const days = state.days.map(d => ({ snow: d.snow ?? 0, lake: Math.min(d.lake, d.snow ?? 0), dir: d.setup.detail?.dir ?? null,
    iguanas: inFlorida(state.place) && d.lo != null && d.lo * 1.8 + 32 < 45 })); // when iguanas start dropping out of trees
  const key = `${state.place.lat},${state.place.lon}`, data = JSON.stringify([key, hourNow, days, state.pack]);
  if (data !== Scene.data) Scene.set(days, state.pack, hourNow, key !== sceneKey);
  Scene.data = data; sceneKey = key;
  hideDriftTip();
  $('#drift').innerHTML = state.days.map((d, i) => `
    <button type="button" data-drift="${i}" class="${i === state.day ? 'sel' : ''}" aria-label="${fmtDate(d.date, { weekday: 'long', month: 'long', day: 'numeric' })}: ${d.snow == null ? 'no data' : `${amt(d.snow)} of new snow, ${amt(d.ground.depth)} on the ground`}. Show details.">
      ${toUnit(d.snow ?? 0) >= 0.1 ? `<b style="--h:${Scene.lineAt(i).toFixed(0)}px">+${num(d.snow)}</b>` : ''}
      <span>${i ? `${fmtDate(d.date, { weekday: 'short' })}` : 'Now'}</span><small>${dateOf(d.date).getUTCDate()}</small>
    </button>`).join('');
}

// NWS text is hard-wrapped at about 70 characters. Rejoin lines, keeping paragraphs and bullets.
const unwrap = t => String(t ?? '').replace(/([^\n])\n(?=[^\n*\-•])/g, '$1 ').trim();

// Days expecting more than 6 inches. alerts/forecast.js sends the matching notification.
function renderBigSnow() {
  const big = state.days.map((d, i) => [d, i]).filter(([d]) => d.snow != null && Math.round(d.snow / 2.54 * 10) / 10 > 6);
  $('#bigsnow').innerHTML = big.length ? `<section class="alert big"><h2>Over ${state.unit === 'in' ? '6 in' : '15 cm'} of snow expected</h2>
    <ul>${big.map(([d, i]) => `<li><span>${i === 0 ? 'Today' : fmtDate(d.date, { weekday: 'long', month: 'short', day: 'numeric' })}</span> <b>${amt(d.snow)}</b></li>`).join('')}</ul>
    <p class="src">From this app’s forecast, not an official alert.${big.some(([, i]) => i > 6) ? ' More than a week out it may change a lot.' : ''}</p></section>` : '';
}

function renderAlerts() {
  const box = $('#alerts'), country = (state.place.region || '').split(', ').pop();
  const open = new Set([...box.querySelectorAll('details[open]')].map(d => d.dataset.id));
  const when = iso => new Date(iso).toLocaleString('en-US', { timeZone: state.raw.timezone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  if (state.alerts === undefined) box.innerHTML = '<p class="note">Checking National Weather Service alerts…</p>';
  else if (state.alerts === null) box.innerHTML = '<p class="alert">Couldn’t load National Weather Service alerts. Refresh to try again, or check <a href="https://www.weather.gov/">weather.gov</a>.</p>';
  else if (!state.alerts.length) box.innerHTML = country === 'US' ? '<p class="note">No active National Weather Service alerts here.</p>'
    : country ? '' : '<p class="note">No active National Weather Service alerts here. Alerts cover the US only.</p>';
  else box.innerHTML = '<h2>Weather alerts</h2>' + state.alerts.map(a => `
    <details class="alert" data-id="${esc(a.id)}" ${open.has(a.id) ? 'open' : ''}>
      <summary><b>${esc(a.event)}</b> <span>${a.ends || a.expires ? `until ${esc(when(a.ends || a.expires))}` : ''}</span>${WINTER_ALERT.test(a.event) && alertAmount(a) ? `<span class="accum">${esc(alertAmount(a))}</span>` : ''}</summary>
      ${a.headline ? `<p><b>${esc(a.headline)}</b></p>` : ''}
      <p>${esc(unwrap(a.description))}</p>
      ${a.instruction ? `<h3>What to do</h3><p>${esc(unwrap(a.instruction))}</p>` : ''}
      <p class="src">${esc(a.senderName)} · ${esc(a.areaDesc)}</p>
    </details>`).join('');
}

const percent = p => p < 0.05 ? '<5%' : p > 0.95 ? '>95%' : `${Math.round(p * 20) * 5}%`;
function renderOutlook() {
  const cards = [], country = (state.place.region || '').split(', ').pop();
  const clock = h => { const m = Math.round(h * 60); return `${Math.floor(m / 60) % 12 || 12}:${String(m % 60).padStart(2, '0')} ${m < 720 ? 'AM' : 'PM'}`; };
  const entry = (name, value, small, cls = '') => `<div class="${cls}"><dt>${name}</dt><dd>${value}</dd><small>${small}</small></div>`;
  if (enabled().size && (country === 'US' || country === 'CA')) {
    const hourNow = new Date(Date.now() + state.raw.utc_offset_seconds * 1000).getUTCHours(), first = hourNow < 7 ? 0 : 1;
    const days = [first, first + 1].map(i => {
      const s = snowDay(state.days, i, state.place, state.knownAlerts, state.raw, state.pack, enabled(), state.now?.evening);
      const name = i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : fmtDate(state.days[i].date, { weekday: 'long' });
      if (s.off) return entry(name, 'No school', s.off);
      const why = [`${amt(s.overnight)} overnight${s.led && s.overnight > 0.1 ? ' (NWS)' : ''}`];
      if (s.rate >= 0.127) why.push(`${amt(s.rate)} an hour at 6–8 AM`);
      why.push(s.ground >= 0.127 ? `${amt(s.ground)} on the ground` : 'bare ground');
      if (s.chill != null && s.chill <= 0) why.push(`wind chill ${tempUnit((s.chill - 32) / 1.8)}`);
      if (s.alert) why.push(esc(s.alert));
      return entry(name, percent(s.chance), why.join(', '));
    });
    cards.push(`<section class="card"><h2>Snow day chance</h2><dl>${days.join('')}</dl><p class="note">It takes snow on the ground plus a big overnight total or heavy snow during the 6–8 AM bus run, or a wind chill near ${tempUnit((SNOWDAY.chill - 32) / 1.8)}. A rough guess: your district decides.</p></section>`);
  }
  const white = enabled().size ? whiteHolidays(state.days, state.pack, state.ens, state.white, state.place, state.raw.timezone) : [];
  if (white.length) {
    const xmas = white[0].event === 'sunrise' || white.length > 1, inch = state.unit === 'in' ? '1 in' : '2.5 cm';
    const near = white.filter(w => w.i >= 0), far = white.filter(w => w.i < 0);
    const boxes = white.map(w => {
      const at = `at ${w.event}, ${clock(w.sun)}`, cls = w.name === 'Christmas Eve' ? 'eve' : '', ever = w.usual == null ? '' : `White in ${w.whiteYears} of the past ${w.years} years.`;
      if (w.i < 0) return entry(w.name, w.usual == null ? '–' : amt(w.usual), w.usual == null ? (state.white ? 'Past years aren’t available right now.' : 'Checking past years…')
        : `Typical ${at}. ${ever}`, cls);
      const verdict = w.depth >= WHITE * 0.95 ? 'White' : w.depth >= 0.25 ? 'Some snow, but not white' : 'Not white'; // 0.95 in shows as 1.0
      return entry(w.name, amt(w.depth), `<b>${verdict}</b> ${at}. ${w.range ? `Likely range ${num(w.range[0])}–${amt(w.range[1])}. ` : ''}${ever}`, cls);
    });
    const notes = [`White means at least ${inch} on the ground.`];
    if (near.length) notes.push(`${near.length < white.length ? `${near[0].name} is` : white.length > 1 ? 'These are' : 'This is'} the app’s own estimate after melting and settling. The likely range comes from coarser ensemble runs, so the estimate can fall outside it.${near[0].i > 5 ? ' This far out it will change a lot.' : ''}`);
    if (far.length) notes.push(`${far.length < white.length ? far[0].name : 'This'} is too far ahead to forecast, so ${far.length < white.length ? 'it shows' : 'you’re seeing'} the typical amount here over past years. The forecast takes over about two weeks before.`);
    const art = xmas ? '<path d="M12 1.5l1.2 2.6 2.8.3-2.1 1.9.6 2.8-2.5-1.4-2.5 1.4.6-2.8-2.1-1.9 2.8-.3z" fill="#e0a100"/><path d="M12 7l4.5 6h-2.5l4 5H6l4-5H7.5z" fill="#1d8a57"/><path d="M10.8 18h2.4v4h-2.4z" fill="#8a5a3b"/>'
      : '<path d="M11 8c0-3 1-5 3.5-5.5l.7 1.8C13.6 5 13 6 13 8z" fill="#4c8a3f"/><ellipse cx="7.5" cy="14.5" rx="5" ry="6.5" fill="#d9711c"/><ellipse cx="16.5" cy="14.5" rx="5" ry="6.5" fill="#d9711c"/><ellipse cx="12" cy="14.5" rx="4.2" ry="7" fill="#ee8a2f"/>';
    const body = xmas && inFlorida(state.place) ? '<p class="dream">Dream on!</p>' : `<dl>${boxes.join('')}</dl><p class="note">${notes.join(' ')}</p>`;
    cards.push(`<section class="card white"><h2><svg viewBox="0 0 24 24" aria-hidden="true">${art}</svg>White ${xmas ? 'Christmas' : 'Thanksgiving'}?</h2>${body}</section>`);
  }
  $('#outlook').innerHTML = cards.join('');
  $('#outlook').hidden = !cards.length;
}

function renderDays() {
  const max = Math.max(state.unit === 'in' ? 5.08 : 5, ...state.days.map(d => Math.max(d.snow ?? 0, d.ens?.hi ?? 0)));
  const pct = v => (v / max * 100).toFixed(2) + '%';
  const near = state.days[0].setup.nearLake;
  $('#day-legend').innerHTML = `<span><i class="key snow"></i>Snow, ${state.days.some(d => d.lead) ? 'NWS or ' : ''}model mix</span>` +
    (near ? `<span><i class="key lake"></i>Lake-effect part</span>` : '') + `<span><i class="key range"></i>Likely range</span>`;
  $('#days').innerHTML = state.days.map((d, i) => {
    const open = state.open === i, s = d.setup;
    const chance = d.ens ? d.ens.members.filter(v => v >= (state.unit === 'in' ? 2.54 : 2)).length / d.ens.members.length : null;
    const lake = Math.min(d.lake, d.snow ?? 0);
    const sub = [];
    if (d.lead) sub.push(`<span class="lk">NWS forecast</span>, models ${amt(d.mix)}`);
    else if (d.nws != null && Math.max(d.nws, d.mix ?? 0) >= 0.25) sub.push(`NWS ${amt(d.nws)}`);
    if (!d.lead && chance != null && chance >= 0.05) sub.push(`${Math.round(chance * 20) * 5}% chance of ${state.unit === 'in' ? '1 in' : '2 cm'}+`);
    const holiday = holidayOn(d.date, state.place);
    if (holiday) sub.unshift(`<span class="lk">${holiday.name}</span>`);
    if (s.level !== 'None') sub.push(`<span class="lk">${s.level} lake-effect potential</span>`);
    return `<li class="${open ? 'open' : ''} ${state.day === i ? 'sel' : ''}">
      <button type="button" class="day" data-day="${i}" aria-expanded="${open}">
        <span class="when"><b>${dayName(i, 'short')}</b><small>${fmtDate(d.date, { month: 'short', day: 'numeric' })}</small></span>
        ${icon(d)}
        <span class="temps"><span><small>High</small> ${temp(d.hi)}</span><span><small>Low</small> ${temp(d.lo)}</span></span>
        <span class="track"><span class="barline">
          ${d.ens && d.ens.hi > 0.2 ? `<i class="rng" style="left:${pct(d.ens.lo)};width:${pct(d.ens.hi - d.ens.lo)}"></i>` : ''}
          ${d.snow > 0.1 ? `<i class="fill" style="width:${pct(d.snow)}"><i class="lakefill" style="width:${(lake / d.snow * 100).toFixed(1)}%"></i></i>` : ''}
        </span><small>${sub.join(' · ') || '&nbsp;'}</small></span>
        <span class="amount">${d.snow == null ? '–' : num(d.snow)}<small>${d.snow == null ? '' : state.unit}</small></span>
      </button>
      ${open ? detail(d, i) : ''}
    </li>`;
  }).join('');
}

function detail(d, i) {
  const top = Math.max(0.1, ...d.perHour.map(h => h.snow));
  const unit = state.unit, s = d.setup, x = s.detail;
  const tip = (h, n) => [`${hour(n)}:`, h.temp == null ? '' : `${tempUnit(h.temp)},`, num(h.snow) === '0' ? 'no snow' : `${amt(h.snow)} of snow`,
    h.lake > 0.01 ? `(${amt(h.lake)} lake effect)` : ''].filter(Boolean).join(' ');
  const bars = d.perHour.map((h, n) => `<span class="hr" tabindex="0" style="--p:${(n / 23).toFixed(2)}" data-tip="${tip(h, n)}">
      <i style="height:${(h.snow / top * 100).toFixed(1)}%"><i style="height:${h.snow ? Math.min(100, h.lake / h.snow * 100).toFixed(1) : 0}%"></i></i></span>`).join('');
  const snowy = d.perHour.some(h => h.snow > 0.01);
  const voters = d.used ? MODELS.filter(m => !state.off.has(m.id) && d.models[m.id]).map(m => [m.name, d.models[m.id].total]).sort((a, b) => b[1] - a[1]) : [];
  const totals = voters.map(v => v[1]), agree = agreement(totals), most = Math.max(0.25, d.nws ?? 0, ...totals);
  const snowing = totals.filter(v => v >= 0.254).length, inch = totals.filter(v => v >= 2.54).length;
  const verdict = !agree ? `<h3>Too few models to compare</h3><p>${totals.length === 1 ? 'Only one ticked model reaches' : `Only ${totals.length} ticked models reach`} this day.</p>`
    : `<h3>${agree} model agreement</h3><p>${snowing === 0 ? `All ${totals.length} models have little or no snow.` : `${snowing === totals.length ? `All ${totals.length}` : `${snowing} of ${totals.length}`} models have snow${state.unit === 'in' ? `, and ${inch === totals.length ? 'all' : inch || 'none'} ${inch === 1 ? 'has' : 'have'} an inch or more` : ''}.`}</p>`;
  const row = ([name, v], cls = '') => `<div class="${cls}"><dt>${name}</dt><dd><i style="width:${(v / most * 100).toFixed(1)}%"></i></dd><dd>${num(v)}</dd></div>`;
  const votes = voters.length ? `<div class="votes">${verdict}<dl>${d.nws != null ? row(['NWS', d.nws], 'official') : ''}${voters.map(v => row(v)).join('')}</dl></div>` : '';
  const facts = [];
  if (d.lead) facts.push(`This day uses the National Weather Service forecast of ${amt(d.nws)} because of the ${esc(d.lead)}. The model mix has ${amt(d.mix)}.`);
  else if (d.nws != null) facts.push(`The National Weather Service forecast has ${amt(d.nws)}.`);
  if (d.ens) facts.push(`Across ${d.ens.members.length} ensemble runs, the likely range is ${num(d.ens.lo)}–${amt(d.ens.hi)}.`);
  if (d.ground.depth > 0.1 || d.ground.lost > 0.1) {
    facts.push(`On the ground by midnight: about ${amt(d.ground.depth)}${d.ground.lost > 0.1 ? `, after ${amt(d.ground.lost)} is lost to settling${d.ground.thaw ? ` and ${d.ground.thaw} hour${d.ground.thaw > 1 ? 's' : ''} above freezing` : ''}` : ''}.`);
    if (d.ground.models) facts.push(`The weather models’ own estimates run from ${amt(d.ground.models[0])} to ${amt(d.ground.models[1])}.`);
  }
  if (i === 0) facts.push('Today’s total covers the whole day, including hours already past.');
  let lakeText = '';
  if (s.nearLake) {
    lakeText = x && s.level !== 'None' ? `
      <h3><i class="key lake"></i>${s.level} lake-effect potential, peaking ${part(s.peak)}</h3>
      <p>${compass(x.dir)} wind at ${speed(x.speed)} crosses ${dist(x.fetch)} of ${LAKES[x.lake].name}.${d.mix < NOTABLE * 2 ? ' The models still show little snow here: the air may be too dry, or the band may land nearby.' : ''}</p>
      <dl><div><dt>Lake water</dt><dd>${tempUnit(x.water)}</dd></div>
        <div><dt>Air ~5,000 ft up</dt><dd>${tempUnit(x.water - x.contrast)}</dd></div>
        <div><dt>Contrast</dt><dd>${tempDiff(x.contrast)}</dd></div>
        <div><dt>Wind turning with height</dt><dd>${Math.round(x.shear)}°</dd></div></dl>
      <p class="note">Bands need a contrast of about ${tempDiff(MIN_CONTRAST)} and little wind turning (under 30° is best). Coarse models often under-forecast the heaviest bands.</p>`
      : `<h3>No lake-effect setup</h3><p>${x ? (x.contrast < MIN_CONTRAST ? `Air aloft isn’t cold enough relative to ${LAKES[x.lake].name}.` : `Wind or fetch across ${LAKES[x.lake].name} doesn’t line up.`) : 'The wind isn’t blowing here from across a lake.'}</p>`;
  }
  return `<div class="detail">
    ${snowy ? `<div class="hours" role="img" aria-label="Hourly snowfall, peaking at ${amt(top)} per hour">${bars}</div>
      <div class="ticks"><span>12 AM</span><span>6 AM</span><span>12 PM</span><span>6 PM</span><span>12 AM</span></div>
      <p class="note">${d.lead ? 'Hourly snowfall, from NWS amounts for each 6 hours' : 'Hourly snowfall in the mix'}. Tallest bar: ${num(top)} ${unit} per hour. Point to or tap an hour for its temperature.</p>` : '<p>No snow in the forecast this day.</p>'}
    <p>${facts.join(' ')}</p>${votes}${lakeText}</div>`;
}

function renderModels() {
  const ink = cm => {
    const b = binOf(cm, state.unit);
    if (b < 0) return '';
    const dark = darkQuery.matches;
    return `style="background:${ramp()[b]};color:${(dark ? b >= 3 : b <= 2) ? '#101418' : '#fff'}"`;
  };
  const cell = (cm, i) => cm == null ? `<td class="na ${state.day === i ? 'sel' : ''}" title="Beyond this model’s range">·</td>`
    : `<td class="${state.day === i ? 'sel' : ''}" ${ink(cm)}>${num(cm)}</td>`;
  const total = vals => {
    const have = vals.filter(v => v != null);
    return `<td class="tot">${have.length ? num(have.reduce((a, b) => a + b, 0)) : '–'}${have.length && have.length < vals.length ? `<small>${have.length} days</small>` : ''}</td>`;
  };
  const mix = state.days.map(d => d.mix), nws = state.days.map(d => d.nws), off = state.off.has('nws');
  $('#models').innerHTML = `
    <thead><tr><th scope="col">Snow, ${state.unit}</th>${state.days.map((d, i) => `<th scope="col" class="${state.day === i ? 'sel' : ''}">
      <button type="button" data-pick="${i}" aria-label="Show ${fmtDate(d.date, { weekday: 'long', month: 'long', day: 'numeric' })} on the map">${i ? fmtDate(d.date, { weekday: 'short' }) : 'Today'}<small>${dateOf(d.date).getUTCDate()}</small></button></th>`).join('')}<th scope="col">Total</th></tr></thead>
    <tbody>${nws.some(v => v != null) ? `<tr class="${off ? 'off' : ''}"><th scope="row"><label><input type="checkbox" data-model="nws" ${off ? '' : 'checked'}><span>NWS forecast<small>used during winter alerts</small></span></label></th>${nws.map((v, i) => state.days[i].lead ? cell(v, i).replace('class="', 'title="Used for this day" class="lead ') : cell(v, i)).join('')}${total(nws)}</tr>` : ''}
    <tr class="mix"><th scope="row">Mix<small>average of ticked models</small></th>${mix.map(cell).join('')}${total(mix)}</tr>
    ${state.days[0].setup.nearLake ? `<tr class="lakerow"><th scope="row"><span><i class="key lake"></i>Lake-effect part</span></th>${state.days.map((d, i) => `<td class="${state.day === i ? 'sel' : ''}">${d.snow == null ? '·' : num(d.lake)}</td>`).join('')}${total(state.days.map(d => d.snow == null ? null : d.lake))}</tr>` : ''}
    <tr class="lakerow"><th scope="row">On the ground<small>at midnight, estimated</small></th>${state.days.map((d, i) => `<td class="${state.day === i ? 'sel' : ''}">${d.snow == null ? '·' : num(d.ground.depth)}</td>`).join('')}<td></td></tr>
    ${MODELS.map(m => {
      const vals = state.days.map(d => d.models[m.id]?.total ?? null);
      return `<tr class="${state.off.has(m.id) ? 'off' : ''}"><th scope="row"><label><input type="checkbox" data-model="${m.id}" ${state.off.has(m.id) ? '' : 'checked'}><span>${m.name}<small>${m.note}</small></span></label></th>${vals.map(cell).join('')}${total(vals)}</tr>`;
    }).join('')}</tbody>`;
}

function renderFoot() {
  const t = new Date(state.raw.fetched).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  $('#foot').innerHTML = `
    <p>Snow day chances are a rule of thumb, not fitted to real school closings. They weigh overnight snow from 6 PM, the snow rate during the 6–8 AM bus run, snow on the ground, wind chill, NWS alerts and how far north a place is. NWS amounts come in 6-hour blocks that hide short bursts, so the models’ hourly rates count too. They don’t know school calendars, apart from weekends and the main holidays.
    Model agreement compares the spread between the ticked models with their average.</p>
    <p>Likely range is the middle 80% of GFS, ECMWF and GEM ensemble runs. It can sit below the mix because those runs are coarser and miss narrow lake bands.
    The lake-effect part is snow that falls while the wind, fetch and temperature contrast favour lake effect; it can include some ordinary storm snow.
    During a winter advisory, watch or warning, the local National Weather Service office’s snowfall forecast replaces the model mix on the days the alert covers. It comes in 6-hour amounts, spread evenly over the hours. The map always shows the models.
    Snow on the ground is this app’s estimate, run hour by hour with the models’ temperature, rain and wind. It uses the USDA degree-day melt rate, the US Army Corps of Engineers rain-on-snow formula and a standard settling rate. It leaves out sunshine, drifting, shoveling and warm ground, which melts early-season snow faster.
    ${state.live ? `Lake temperatures: NOAA analysis for ${fmtDate(state.live.date, { month: 'short', day: 'numeric' })}.` : 'Lake temperatures: seasonal averages, because no recent NOAA analysis is available.'}</p>
    <p>Updated ${t}. Data from <a href="https://open-meteo.com/">Open-Meteo</a> (CC BY 4.0), <a href="https://coastwatch.glerl.noaa.gov/">NOAA GLERL</a> and the <a href="https://www.weather.gov/">National Weather Service</a>. ${canPush ? 'The bell turns on notifications for Solon; they can be late. ' : ''}For travel and safety decisions, rely on official forecasts and warnings.</p>`;
}

function renderControls() {
  for (const k of ['unit', 'scope', 'sum']) document.querySelectorAll(`[data-${k}]`).forEach(b => b.setAttribute('aria-pressed', b.dataset[k] === state[k]));
  $('#recents').innerHTML = state.recents.map((p, i) => `<button type="button" data-recent="${i}" ${samePlace(p, state.place) ? 'aria-current="true"' : ''}>${esc(p.name)}</button>`).join('');
  $('#mapmodel').innerHTML = `<option value="mix">Model mix</option>` + MODELS.map(m => `<option value="${m.id}">${m.name}</option>`).join('');
  $('#mapmodel').value = state.mapModel;
  $('#ramp').innerHTML = ramp().map((c, i) => `<span><i style="background:${c}"></i>${BREAKS[state.unit][i]}${i === 7 ? '+ ' + state.unit : ''}</span>`).join('');
  $('#play').textContent = state.timer ? 'Pause' : 'Play';
  $('#play').setAttribute('aria-label', state.timer ? 'Pause the map' : 'Play the map day by day');
}

function renderAll() {
  if (!state.raw) return;
  state.days = analyse(state.raw, state.ens, state.live, state.place, enabled());
  addNws(state.days, state.raw, state.nws, state.knownAlerts, !state.off.has('nws'));
  state.pack = addSnowpack(state.days, state.raw, enabled());
  // Today's range can't exclude the temperature it is right now.
  const today = state.days[0], now = state.now;
  if (now?.temp != null && now.date === today.date && today.hi != null) {
    today.hi = Math.max(today.hi, now.temp); today.lo = Math.min(today.lo, now.temp);
  }
  renderHero(); renderBigSnow(); renderOutlook(); renderDays(); renderModels(); renderFoot(); renderControls(); renderMap();
}

// ---------- map ----------
function gridField(day) {
  const { models, time, nx, ny } = state.grid, ids = state.mapModel === 'mix' ? [...enabled()] : [state.mapModel];
  const d = time.indexOf(state.days[day].date);
  const sets = ids.map(id => models[id][d]).filter(v => v && v.some(x => x != null));
  if (!sets.length) return null;
  return Array.from({ length: nx * ny }, (_, i) => {
    let s = 0, n = 0;
    for (const v of sets) if (v[i] != null) { s += v[i]; n++; }
    return n ? s / n : null;
  });
}

function renderMap() {
  $('#slider').value = state.day;
  if (!state.days.length) return;
  const label = fmtDate(state.days[state.day].date, { weekday: 'short', month: 'short', day: 'numeric' });
  $('#mapday').textContent = state.sum === 'total' && state.day ? `Through ${label}` : label;
  $('#slider').setAttribute('aria-valuetext', label);
  if (!state.grid || !SnowMap.map) return;
  let field = null, missing = false;
  if (state.sum === 'day') field = gridField(state.day);
  else {
    for (let d = 0; d <= state.day; d++) {
      const f = gridField(d);
      if (!f) { missing = true; continue; }
      field = field ? field.map((v, i) => v == null && f[i] == null ? null : (v ?? 0) + (f[i] ?? 0)) : f;
    }
  }
  SnowMap.format = cm => esc(amt(cm));
  SnowMap.draw(field || [], state.unit);
  const name = state.mapModel === 'mix' ? 'The mix' : MODELS.find(m => m.id === state.mapModel).name;
  $('#mapnote').textContent = !field ? `${name} has no data for this day. Pick another model or an earlier day.`
    : missing ? `${name} doesn’t reach this far, so the total stops at its last day.`
    : field.every(v => v == null || binOf(v, state.unit) < 0) ? 'No measurable snow in this area.' : 'Hover over or tap the map for amounts.';
}

async function loadMap(maxAge) {
  const token = ++state.gridLoad;
  if (!SnowMap.init()) { $('#mapnote').textContent = 'The map library didn’t load. Check your connection and reload.'; return; }
  $('#map').classList.add('loading');
  $('#mapnote').textContent = 'Loading map…';
  try {
    const grid = await fetchGrid(state.place, state.scope, state.raw.timezone, maxAge);
    if (token !== state.gridLoad) return;
    state.grid = grid;
    SnowMap.setGrid(grid, state.place);
    renderMap();
  } catch (e) {
    if (token !== state.gridLoad) return;
    state.grid = null;
    SnowMap.clear();
    $('#mapnote').innerHTML = `${esc(e.message)} <button type="button" class="link" id="retrymap">Retry map</button>`;
  }
  if (token === state.gridLoad) $('#map').classList.remove('loading');
}

function selectDay(d) {
  state.day = d;
  document.querySelectorAll('#days > li').forEach((li, i) => li.classList.toggle('sel', i === d));
  document.querySelectorAll('#drift button').forEach((b, i) => b.classList.toggle('sel', i === d));
  renderModels(); renderMap();
}
function stop() { clearInterval(state.timer); state.timer = null; renderControls(); }

// ---------- loading ----------
function setAlerts(alerts) {
  state.alerts = alerts;
  if (alerts) state.knownAlerts = alerts; // after a failed check, keep using the last known ones
  renderAlerts();
}
// refresh: refetch the same place, keeping what's on screen until new data arrives.
async function load(place, refresh = false) {
  const token = ++state.load;
  stop();
  if (!refresh) Object.assign(state, { place, now: null, ens: null, alerts: undefined, knownAlerts: [], nws: null, white: null, day: 0, open: null });
  $('#refresh').disabled = true;
  $('#status').textContent = refresh ? 'Refreshing…' : `Loading ${place.name}…`;
  if (!refresh) document.querySelectorAll('#content, #hero, #drift').forEach(x => x.classList.add('loading'));
  // These fill in as they arrive; the forecast works without them.
  const add = (promise, key, render) => promise.then(v => { if (token === state.load) { state[key] = v; if (state.raw) render(); } }).catch(() => {});
  const official = Promise.all([fetchAlerts(place), fetchNws(place, refresh ? 10 : undefined).catch(() => undefined)]);
  const addOfficial = ([alerts, nws]) => {
    if (token !== state.load) return;
    if (nws !== undefined) state.nws = nws;
    if (!place.region && nws?.near) place.region = nws.near; // Use my location gives only coordinates
    setAlerts(alerts); renderAll();
  };
  let raw;
  try { raw = await fetchPoint(place, refresh ? 1 : undefined); } catch (e) {
    if (token !== state.load) return;
    $('#refresh').disabled = false;
    if (refresh) {
      $('#status').textContent = `${e.message} Still showing the earlier forecast.`;
      official.then(addOfficial);
      return;
    }
    state.raw = null; $('#content').hidden = true;
    hideDriftTip(); $('#hero').innerHTML = $('#drift').innerHTML = ''; Scene.data = sceneKey = ''; Scene.set([], null, new Date().getHours());
    $('#status').innerHTML = `${esc(e.message)} <button type="button" class="link" id="retry">Retry</button>`;
    return;
  }
  // Give the NWS a moment, so the numbers don't change just after they appear.
  const early = await Promise.race([official, new Promise(r => setTimeout(r, 2000))]);
  if (token !== state.load) return;
  if (refresh && raw.daily.time[0] !== state.raw.daily.time[0]) Object.assign(state, { day: 0, open: null }); // past midnight
  state.raw = raw;
  if (!refresh) state.grid = null;
  state.recents = [HOME, ...[place, ...state.recents.filter(p => !samePlace(p, place))].filter(p => !samePlace(p, HOME))].slice(0, 6);
  try { sessionStorage.setItem('snow:place', JSON.stringify(place)); } catch { /* private mode */ }
  save('recents', state.recents);
  $('#refresh').disabled = false;
  $('#status').textContent = '';
  $('#content').hidden = false;
  document.querySelectorAll('#content, #hero, #drift').forEach(x => x.classList.remove('loading'));
  document.title = `SnowFall: ${place.name} snow forecast`;
  if (early) addOfficial(early); else { renderAll(); renderAlerts(); official.then(addOfficial); }
  // A map costs about 300 API calls, so a refresh reuses one less than 30 minutes old.
  loadMap(refresh ? 30 : undefined);
  add(fetchNow(place, refresh ? 1 : undefined), 'now', renderAll);
  add(fetchEnsemble(place, refresh ? 10 : undefined), 'ens', renderAll);
  add(fetchWhiteHistory(place, raw.daily.time[0], raw.timezone).catch(() => state.white ?? {}), 'white', renderOutlook);
}

// ---------- events ----------
let found = [], searchToken = 0, searchTimer;
function showResults(html) { $('#results').innerHTML = html; $('#results').hidden = !html; }
async function runSearch() {
  const q = $('#q').value.trim(), token = ++searchToken;
  if (q.length < 2) { found = []; return showResults(''); }
  try {
    const r = await searchPlaces(q);
    if (token !== searchToken) return;
    found = r;
    showResults(r.length ? r.map((p, i) => `<li><button type="button" data-found="${i}">${esc(p.name)} <small>${esc(p.region)}</small></button></li>`).join('') : '<li class="none">No places found. Check the spelling, or try the town name alone.</li>');
  } catch (e) { if (token === searchToken) showResults(`<li class="none">${esc(e.message)}</li>`); }
}
// On phones the search box is tucked behind a magnifying glass.
function toggleSearch(open) {
  const bar = $('.bar');
  if (bar.classList.contains('searching') === open) return;
  bar.classList.toggle('searching', open);
  $('#opensearch').setAttribute('aria-expanded', open);
  if (open) $('#q').focus();
  else { searchToken++; clearTimeout(searchTimer); found = []; $('#q').value = ''; showResults(''); }
}
function choose(p) { toggleSearch(false); searchToken++; clearTimeout(searchTimer); found = []; $('#q').value = ''; showResults(''); load(p); }

$('#q').addEventListener('input', () => { clearTimeout(searchTimer); found = []; searchToken++; searchTimer = setTimeout(runSearch, 250); });
$('#search').addEventListener('submit', async e => { e.preventDefault(); clearTimeout(searchTimer); if (!found.length) await runSearch(); if (found.length) choose(found[0]); });
$('#q').addEventListener('keydown', e => { if (e.key !== 'Escape') return;
  showResults('');
  if ($('.bar').classList.contains('searching')) { toggleSearch(false); $('#opensearch').focus(); }
});
$('#opensearch').addEventListener('click', () => toggleSearch(true));
$('#closesearch').addEventListener('click', () => { toggleSearch(false); $('#opensearch').focus(); });
$('#locate').addEventListener('click', () => {
  if (!navigator.geolocation) { $('#status').textContent = 'This browser can’t share your location. Search for your town instead.'; return; }
  $('#status').textContent = 'Finding your location…';
  navigator.geolocation.getCurrentPosition(
    p => choose({ name: 'My location', region: '', lat: +p.coords.latitude.toFixed(3), lon: +p.coords.longitude.toFixed(3) }),
    () => { $('#status').textContent = 'Your location isn’t available. Allow location access, or search for your town.'; },
    { timeout: 15000, maximumAge: 600000 });
});
$('#slider').addEventListener('input', e => { if (state.timer) stop(); selectDay(+e.target.value); });
$('#play').addEventListener('click', () => {
  if (state.timer) return stop();
  state.timer = setInterval(() => selectDay((state.day + 1) % DAYS), 900);
  renderControls();
});
$('#mapmodel').addEventListener('change', e => { state.mapModel = e.target.value; renderMap(); });
document.addEventListener('change', e => {
  const id = e.target.dataset?.model;
  if (!id) return;
  e.target.checked ? state.off.delete(id) : state.off.add(id);
  save('off', [...state.off]);
  renderAll();
  $(`[data-model="${id}"]`).focus();
});
document.addEventListener('click', e => {
  if (!e.target.closest('.bar')) toggleSearch(false);
  if (!e.target.closest('#search')) showResults('');
  const b = e.target.closest('button');
  if (!b) return;
  const { drift, day, pick, unit, scope, sum, recent, found: f } = b.dataset;
  if (drift != null) {
    if (state.timer) stop();
    state.open = state.day = +drift;
    renderDays(); selectDay(+drift);
    $(`[data-day="${drift}"]`).closest('li').scrollIntoView({ block: 'center', behavior: Scene.calm.matches ? 'auto' : 'smooth' });
  } else if (day != null) {
    if (state.timer) stop();
    state.open = state.open === +day ? null : +day; state.day = +day;
    renderDays(); selectDay(+day);
    $(`[data-day="${day}"]`).focus();
  } else if (pick != null) { if (state.timer) stop(); selectDay(+pick); $(`[data-pick="${pick}"]`).focus(); }
  else if (unit) { state.unit = unit; save('unit', unit); renderControls(); renderAll(); }
  else if (scope && scope !== state.scope) { state.scope = scope; save('scope', scope); renderControls(); loadMap(); }
  else if (sum) { state.sum = sum; renderControls(); renderMap(); }
  else if (recent != null) choose(state.recents[recent]);
  else if (f != null) choose(found[f]);
  else if (b.id === 'refresh') load(state.place, state.raw != null);
  else if (b.id === 'retry') load(state.place);
  else if (b.id === 'retrymap') loadMap();
});
darkQuery.addEventListener('change', renderAll);
// A home-screen app can stay open for days, so check the forecast whenever the page comes back,
// the connection returns, or midnight passes with the page on screen.
const dayChanged = () => state.raw.daily.time[0] !== todayIn(state.raw.timezone);
const busy = () => $('#refresh').disabled; // a forecast is already on its way
function wake() {
  if (document.hidden || busy()) return;
  if (!state.raw) return load(state.place);
  if (dayChanged() || Date.now() - state.raw.fetched > 3600000) return load(state.place, true);
  const token = state.load; // alerts and temperature change quickly, so always recheck them
  fetchNow(state.place).then(v => { if (token === state.load) { state.now = v; renderAll(); } }).catch(() => {});
  Promise.all([fetchAlerts(state.place), fetchNws(state.place).catch(() => undefined)]).then(([alerts, nws]) => {
    if (token !== state.load) return;
    if (nws !== undefined) state.nws = nws;
    setAlerts(alerts); renderAll();
  });
}
document.addEventListener('visibilitychange', wake);
window.addEventListener('online', wake);
window.addEventListener('pageshow', e => { if (e.persisted) wake(); }); // restored by the back button
setInterval(() => { if (!document.hidden && !busy() && state.raw && dayChanged()) load(state.place, true); }, 60000);

for (const type of ['pointerdown', 'pointermove']) $('#drift').addEventListener(type, e => {
  const r = $('#drift').getBoundingClientRect();
  if (state.pack) showDriftTip(Math.floor((e.clientX - r.left) / r.width * state.pack.depth.length));
});
for (const type of ['pointerleave', 'pointercancel', 'focusout']) $('#drift').addEventListener(type, hideDriftTip);
$('#drift').addEventListener('focusin', e => { // keyboard: the depth at the end of that day
  if (e.target.matches(':focus-visible')) showDriftTip(+e.target.dataset.drift * 24 + 23);
});

// ---------- phone alerts ----------
const alertsOn = () => !!saved('alertson', 0) && Notification.permission === 'granted';
function renderBell() {
  const bell = $('#bell');
  bell.hidden = !canPush;
  if (bell.hidden) return;
  bell.setAttribute('aria-pressed', alertsOn());
  bell.title = `Snow notifications for Solon are ${alertsOn() ? 'on' : 'off'}`;
}
$('#bell').addEventListener('click', async () => {
  const bell = $('#bell'), status = $('#status'), off = alertsOn();
  let message;
  bell.disabled = true; status.textContent = `Turning notifications ${off ? 'off' : 'on'}…`;
  try {
    await (off ? turnOffAlerts() : turnOnAlerts());
    message = off ? 'Notifications are off.' : 'Notifications are on for Solon’s winter alerts and days over 6 inches.';
  } catch (error) {
    message = error.message === 'blocked' ? 'Notifications are blocked. Allow them for this site in your browser’s settings, then try again.' : 'Notifications didn’t change. Try again in a minute.';
  }
  bell.disabled = false; status.textContent = message; renderBell();
  setTimeout(() => { if (status.textContent === message) status.textContent = ''; }, 8000);
});
renderBell();
renewAlerts();

Scene.init();
renderControls();
load(state.place);
