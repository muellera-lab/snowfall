// Phone notifications for winter alerts. This page only signs the device up and shows a code;
// the messages are sent by alerts.py, run by GitHub on a schedule.
const ALERT_PUBLIC_KEY = 'BKMIQMyIC9QyHADB2oElpLLa5LlP8iJDnCzT6k3F1ufps_UaVNhCsLmZ1sGlKyBzJx8V5DpU5NsZzz5i6hkVy3A';
const ALERT_SECRETS = 'https://github.com/muellera-lab/snowfall/settings/secrets/actions/new';
const canPush = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

const toBytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const alertCode = subscription => btoa(JSON.stringify(subscription)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// The code for this device, signing it up first if needed.
async function signUp() {
  if (await Notification.requestPermission() !== 'granted') throw new Error('Notifications are blocked for this site. Allow them in your browser’s site settings, then try again.');
  await navigator.serviceWorker.register('sw.js');
  const { pushManager } = await navigator.serviceWorker.ready;
  const current = await pushManager.getSubscription();
  return alertCode(current ?? await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(ALERT_PUBLIC_KEY) }));
}

// 'off', 'on', or 'changed' when the browser has replaced or dropped a code that was copied earlier.
async function alertStatus() {
  const copied = saved('alertcode', '');
  if (!canPush || !copied) return 'off';
  const registration = await navigator.serviceWorker.getRegistration();
  const current = await registration?.pushManager.getSubscription();
  return current && Notification.permission === 'granted' && alertCode(current) === copied ? 'on' : 'changed';
}
