// Web push handlers (FR-G01, NFR-C02), imported by the generated service worker.
// Payload from the API: { title, body, url, tag }. It never contains scores (FR-G02).
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data ? event.data.text() : '' }; }
  const title = data.title || 'IELTS TeachSecOps';
  event.waitUntil(self.registration.showNotification(title, {
    body: data.body || '',
    tag: data.tag || undefined,
    icon: '/icon.svg',
    badge: '/icon.svg',
    lang: 'vi',
    data: { url: data.url || '/' },
  }));
});

// FR-D01: a notification opens the right screen in one tap, reusing an open window when there is one.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin);
  if (target.origin !== self.location.origin) return; // only open our own app
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin === target.origin && 'focus' in w) {
        await w.focus();
        if ('navigate' in w) await w.navigate(target.href);
        return;
      }
    }
    await self.clients.openWindow(target.href);
  })());
});
