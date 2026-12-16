// Phone notifications for winter alerts. This page signs the device up; alerts/worker.js, run by
// Cloudflare, does the checking and sending. With no address here, the app doesn't offer alerts.
const ALERT_SERVICE = 'https://snowfall.andreas-71d.workers.dev';
const canPush = !!ALERT_SERVICE && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

const toBytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
async function askService(path, body) {
  const r = await fetch(ALERT_SERVICE + path, { signal: AbortSignal.timeout(30000),
    ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
  if (!r.ok) throw new Error(`Alert service answered ${r.status}`);
  return r.json();
}

async function turnOnAlerts() {
  if (await Notification.requestPermission() !== 'granted') throw new Error('blocked');
  const { key } = await askService('/key');
  await navigator.serviceWorker.register('sw.js');
  const { pushManager } = await navigator.serviceWorker.ready;
  let device = await pushManager.getSubscription();
  const signedWith = device?.options.applicationServerKey;
  if (device && String(new Uint8Array(signedWith ?? [])) !== String(toBytes(key))) { // signed up with another key
    await device.unsubscribe();
    device = null;
  }
  device ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(key) });
  await askService('/on', device);
  save('alertson', Date.now());
}

async function turnOffAlerts() {
  const registration = await navigator.serviceWorker.getRegistration();
  const device = await registration?.pushManager.getSubscription();
  if (device) {
    await askService('/off', device).catch(() => {}); // once unsubscribed here, the service drops it anyway
    await device.unsubscribe();
  }
  save('alertson', 0);
}

// Browsers sometimes replace a sign-up, so renew it quietly once a day.
async function renewAlerts() {
  const last = saved('alertson', 0);
  if (canPush && last && Notification.permission === 'granted' && Date.now() - last > 86400000) await turnOnAlerts().catch(() => {});
}
