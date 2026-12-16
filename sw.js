// Shows winter alert notifications. It doesn't store or intercept any pages.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => {
  let m = {};
  try { m = e.data.json(); } catch { /* show the general message below */ }
  e.waitUntil(self.registration.showNotification(m.title || 'Winter alert update', {
    body: m.body || 'Open Driftcast for the details.', tag: m.tag || 'alert', renotify: true, icon: 'icons/icon-192.png',
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(open => {
    const page = open.find(c => c.url.startsWith(self.registration.scope));
    return page ? page.focus() : self.clients.openWindow(self.registration.scope);
  }));
});
