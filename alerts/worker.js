// SnowFall's phone alert service, run by Cloudflare. It keeps the list of signed-up devices, checks
// the National Weather Service every 5 minutes and the snow forecast every hour, and notifies those
// devices when a winter alert changes or a day is expected to get over 6 inches.
import { DurableObject } from 'cloudflare:workers';
import { PLACE, POINT, compare, readAlerts } from './changes.js';
import { bigSnow, dailySnow, fetchModels, fetchOfficial, winterAlerts } from './forecast.js';
import { newKeys, push, validDevice } from './push.js';

const SITE = 'https://muellera-lab.github.io'; // also the contact that push services ask for
const ORIGINS = [SITE, 'http://localhost:8642'];
const MOST_DEVICES = 100;
const SENDS = 40;           // per check: Cloudflare's free plan allows 50 outgoing requests, and checking uses up to 4
const KEEP = 6 * 3600000;   // how long to keep retrying a message
const FORECAST = 58 * 60000; // time between forecast checks, just under the hour so a late start doesn't skip one

const service = env => env.ALERTS.get(env.ALERTS.idFromName('main'));

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin'), path = new URL(request.url).pathname;
    const headers = { 'Cache-Control': 'no-store', Vary: 'Origin' };
    if (ORIGINS.includes(origin)) {
      Object.assign(headers, { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type' });
    }
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    const reply = ([status, body]) => Response.json(body, { status, headers });
    if (request.method === 'GET' && path === '/key') return reply([200, { key: await service(env).publicKey() }]);
    if (request.method === 'GET' && path === '/') return reply([200, await service(env).status()]);
    if (request.method !== 'POST' || !['/on', '/off'].includes(path)) return reply([404, { error: 'Not found' }]);
    if (!ORIGINS.includes(origin)) return reply([403, { error: 'Use SnowFall to change alerts' }]);
    const body = await request.text();
    let device = null;
    try { if (body.length < 4000) device = JSON.parse(body); } catch { /* rejected below */ }
    if (!validDevice(device)) return reply([400, { error: 'Not a valid device' }]);
    return reply(await service(env)[path === '/on' ? 'turnOn' : 'turnOff'](device));
  },
  async scheduled(event, env) { await service(env).check(); },
};

// One copy of this holds everything: the signing key, the devices, the last alerts seen and unsent messages.
// Cloudflare hands it its storage and calls these methods from the worker above.
export class Alerts extends DurableObject {
  get store() { return this.ctx.storage; }

  // Made once, on first use. The private half never leaves this object.
  async keys() {
    return this.ctx.blockConcurrencyWhile(async () => {
      let keys = await this.store.get('keys');
      if (!keys) await this.store.put('keys', keys = await newKeys());
      return keys;
    });
  }
  async publicKey() { return (await this.keys()).public; }

  async status() {
    return { place: PLACE, lastCheck: await this.store.get('checked') ?? null, lastForecast: (await this.store.get('forecast'))?.at ?? null,
      over6: (await this.store.get('forecast'))?.told ?? [], alerts: Object.values(await this.store.get('seen') ?? {}).map(a => a.event),
      devices: (await this.store.list({ prefix: 'device:' })).size, waiting: (await this.store.get('queue') ?? []).length };
  }

  // A device is kept only if a first notification really goes through.
  async turnOn({ endpoint, keys }) {
    const id = `device:${endpoint}`, device = { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
    if (!await this.store.get(id)) {
      if ((await this.store.list({ prefix: 'device:' })).size >= MOST_DEVICES) return [503, { error: 'Full' }];
      const hello = { title: 'SnowFall alerts are on', body: `You’ll hear about changes to ${PLACE}’s winter alerts, and days expecting over 6 inches of snow.`, tag: 'hello' };
      if (await push(device, hello, await this.keys(), SITE) !== 'sent') return [502, { error: 'Not delivered' }];
    }
    await this.store.put(id, device);
    return [200, { on: true }];
  }

  async turnOff({ endpoint }) {
    await this.store.delete(`device:${endpoint}`);
    return [200, { on: false }];
  }

  async check() {
    const now = Date.now();
    const queue = (await this.store.get('queue') ?? []).filter(q => now - q.at < KEEP);
    const devices = [...(await this.store.list({ prefix: 'device:' })).keys()];
    const tell = messages => { for (const message of messages) queue.push(...devices.map(id => ({ id, message, at: now }))); };
    let features = null;
    try {
      const r = await fetch(`https://api.weather.gov/alerts/active?point=${POINT}`, {
        headers: { 'User-Agent': 'driftcast-alerts', Accept: 'application/geo+json' }, signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error(`status ${r.status}`);
      const found = (await r.json()).features;
      const { messages, remember } = compare(await this.store.get('seen') ?? {}, readAlerts(found, now), now);
      tell(messages);
      await this.store.put({ seen: remember, queue, checked: new Date(now).toISOString() }); // saved together
      features = found;
    } catch (e) {
      console.log(`NWS not available: ${e.message}`); // the next check catches up
    }
    const last = await this.store.get('forecast') ?? { at: null, told: [], official: {} };
    if (features && now - (Date.parse(last.at) || 0) > FORECAST) {
      try {
        const raw = await fetchModels(), alerts = winterAlerts(features);
        const official = alerts.length ? await fetchOfficial(last.official, now) : null;
        const { message, told } = bigSnow(dailySnow(raw, official, alerts, now), last.told);
        if (message) tell([message]);
        await this.store.put({ queue, forecast: { at: new Date(now).toISOString(), told, official: official ?? {} } });
      } catch (e) {
        console.log(`Forecast not available: ${e.message}`); // tried again in 5 minutes
      }
    }
    if (!queue.length) return;
    const keys = await this.keys(), later = queue.slice(SENDS);
    const results = await Promise.all(queue.slice(0, SENDS).map(async q => {
      const device = await this.store.get(q.id);
      const result = device ? await push(device, q.message, keys, SITE) : 'gone';
      if (result === 'gone') await this.store.delete(q.id);
      return result === 'failed' ? q : null;
    }));
    await this.store.put('queue', [...later, ...results.filter(Boolean)]);
  }
}
