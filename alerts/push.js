// Web Push: encrypts a message for one browser (RFC 8291) and signs the request (RFC 8292).
const text = s => new TextEncoder().encode(s);
export const toBytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
export const toText = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const join = (...parts) => {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  return all;
};

// The browsers' own push services. Nothing is ever sent anywhere else.
const SERVICES = /^(fcm\.googleapis\.com|([\w-]+\.)+push\.services\.mozilla\.com|([\w-]+\.)+push\.apple\.com|([\w-]+\.)+notify\.windows\.com)$/;
export function validDevice(d) {
  try {
    const url = new URL(d.endpoint);
    return url.protocol === 'https:' && !url.port && !url.username && SERVICES.test(url.hostname) && d.endpoint.length < 1000
      && toBytes(d.keys.p256dh).length === 65 && toBytes(d.keys.auth).length === 16;
  } catch { return false; }
}

export async function newKeys() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return { private: await crypto.subtle.exportKey('jwk', pair.privateKey), public: toText(await crypto.subtle.exportKey('raw', pair.publicKey)) };
}

async function derive(secret, salt, info, bytes) {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

async function encrypt(device, message) {
  const theirs = toBytes(device.keys.p256dh), curve = { name: 'ECDH', namedCurve: 'P-256' };
  const pair = await crypto.subtle.generateKey(curve, true, ['deriveBits']);
  const ours = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: await crypto.subtle.importKey('raw', theirs, curve, false, []) }, pair.privateKey, 256);
  const secret = await derive(shared, toBytes(device.keys.auth), join(text('WebPush: info\0'), theirs, ours), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', await derive(secret, salt, text('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt']);
  const iv = await derive(secret, salt, text('Content-Encoding: nonce\0'), 12);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, join(text(message), new Uint8Array([2]))));
  return join(salt, new Uint8Array([0, 0, 16, 0, ours.length]), ours, sealed); // record size 4096
}

async function sign(endpoint, keys, contact) {
  const part = o => toText(text(JSON.stringify(o)));
  const body = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contact })}`;
  const key = await crypto.subtle.importKey('jwk', keys.private, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  return `vapid t=${body}.${toText(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, text(body)))}, k=${keys.public}`;
}

// 'sent', 'gone' when the browser has dropped the sign-up, or 'failed' when it's worth another try.
export async function push(device, message, keys, contact) {
  try {
    const r = await fetch(device.endpoint, {
      method: 'POST', body: await encrypt(device, JSON.stringify(message)), signal: AbortSignal.timeout(15000),
      headers: { Authorization: await sign(device.endpoint, keys, contact), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '21600', Urgency: 'high' },
    });
    await r.body?.cancel();
    if (!r.ok) console.log(`Push service answered ${r.status}`);
    return r.ok ? 'sent' : r.status === 404 || r.status === 410 ? 'gone' : 'failed';
  } catch (e) {
    console.log(`Push failed: ${e.name}`);
    return 'failed';
  }
}
