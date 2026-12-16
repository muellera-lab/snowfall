// Reads National Weather Service winter alerts and describes what changed since the last check.
export const PLACE = 'Solon', POINT = '41.3898,-81.4412', ZONE = 'America/New_York';
// Same alerts as WINTER_ALERT in js/nws.js.
export const WINTER = /^(Winter Storm|Winter Weather|Blizzard|Lake Effect Snow|Heavy Snow|Ice Storm)\b/;
const WORDS = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
const NUMBER = `(?:\\d+(?:\\.\\d+)?|${WORDS.join('|')})`;

// The sentence giving the snowfall, and its amounts in inches, such as '3 to 6'.
function amount(description) {
  const text = (description || '').split(/\s+/).join(' ').trim();
  const what = text.match(/\* WHAT\.\.\.(.*?)(?= \* [A-Z]|$)/)?.[1] ?? '';
  const sentence = what.split(/(?<=\.)\s+/).find(s => /accumulation/i.test(s)) ?? '';
  const value = n => String(WORDS.includes(n.toLowerCase()) ? WORDS.indexOf(n.toLowerCase()) : +n);
  const found = [...sentence.matchAll(new RegExp(`(${NUMBER})(?:\\s*(?:to|and|-)\\s*(${NUMBER}))?\\s+inch`, 'gi'))];
  return { sentence, inches: found.map(m => [m[1], m[2]].filter(Boolean).map(value).join(' to ')).join(' and ') };
}

// Current winter alerts by event, keyed by the NWS's own event number.
export function readAlerts(features, now) {
  const alerts = {};
  for (const p of features.map(f => f.properties).sort((a, b) => Date.parse(a.sent) - Date.parse(b.sent))) {
    if (p.status !== 'Actual' || p.messageType === 'Cancel' || !WINTER.test(p.event)) continue;
    if (p.ends && Date.parse(p.ends) <= now) continue;
    const vtec = (p.parameters?.VTEC ?? []).map(v => v.replace(/^\/|\/$/g, '').split('.'));
    const code = vtec.find(v => v.length === 7 && !['CAN', 'EXP', 'UPG'].includes(v[1]));
    if (vtec.length && !code) continue;
    // A start of all zeros means the event is under way; `onset` then just repeats the issue time.
    const begun = !!code?.[6].startsWith('000000T0000Z');
    alerts[code ? code.slice(2, 6).join('.') : `${p.event}|${p.senderName}`] =
      { event: p.event, starts: begun ? null : p.onset ?? null, ends: p.ends ?? null, ...amount(p.description) };
  }
  return alerts;
}

function clock(iso) {
  const part = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: ZONE, weekday: 'short', hour: 'numeric', minute: '2-digit', hour12: true })
    .formatToParts(new Date(iso)).map(p => [p.type, p.value]));
  return `${part.weekday} ${part.hour}${part.minute === '00' ? '' : `:${part.minute}`} ${part.dayPeriod}`;
}
const when = a => [a.starts && `from ${clock(a.starts)}`, a.ends && `until ${clock(a.ends)}`].filter(Boolean).join(' ');
const capital = s => s.slice(0, 1).toUpperCase() + s.slice(1);
const sameTime = (a, b) => (a ? Date.parse(a) : null) === (b ? Date.parse(b) : null);

// Messages for what changed, and the alerts to remember for next time.
export function compare(before, current, now) {
  const messages = [], remember = { ...current };
  const say = (tag, title, ...lines) => messages.push({ title: `${title} for ${PLACE}`, body: lines.filter(Boolean).join(' '), tag });
  const gone = Object.entries(before).filter(([k]) => !(k in current));
  const fresh = Object.keys(current).filter(k => !(k in before));
  for (const key of fresh) {
    const a = current[key], replaced = [...new Set(gone.map(([, g]) => g.event))].filter(e => e !== a.event).sort();
    say(key, a.event, replaced.length && `Replaces the ${replaced.join(' and ')}.`, when(a) && `${capital(when(a))}.`, a.sentence);
  }
  for (const [key, a] of Object.entries(current)) {
    const old = before[key], lines = [];
    if (!old) continue;
    if (a.inches !== old.inches) {
      lines.push(a.inches && old.inches ? `Was ${old.inches} in. Now: ${a.sentence}` : a.sentence || 'It no longer gives a snowfall amount.');
    }
    const started = !a.starts || (old.starts && Date.parse(old.starts) <= now);
    const moved = old.starts && !started && !sameTime(a.starts, old.starts);
    if (moved || !sameTime(a.ends, old.ends)) lines.push(`Now ${when(a)}, was ${when(old)}.`);
    if (lines.length) say(key, `${a.event} changed`, ...lines);
  }
  if (!fresh.length) { // otherwise the new alert took its place
    for (const [key, a] of gone) {
      if (a.ends && Date.parse(a.ends) <= now + 30 * 60000) continue; // ended on time
      if (a.missing) say(key, `${a.event} ended early`, `It was due to run ${when(a)}.`);
      else remember[key] = { ...a, missing: true }; // wait for a second check, in case the NWS feed dropped it for a moment
    }
  }
  return { messages, remember };
}
