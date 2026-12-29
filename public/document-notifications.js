// This worker handles opt-in notifications only. It never intercepts or caches document requests.
self.addEventListener('push', event => {
  let item;
  try { item = event.data?.json(); } catch { return; }
  if (!/^[1-9]\d{0,18}$/.test(item?.id || '') || typeof item.category !== 'string' || typeof item.actor !== 'string') return;
  const label = item.version > 1 ? '새 버전' : '새 자료';
  const clean = value => value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 64);
  event.waitUntil(self.registration.showNotification(clean(item.category) + ' · ' + label, {
    body: (clean(item.actor) || '팀원') + '님이 자료를 올렸습니다.',
    icon: '/portal-192.png', lang: 'ko', tag: 'document-' + item.id, data: { id: item.id },
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const id = event.notification.data?.id;
  if (!/^[1-9]\d{0,18}$/.test(id || '')) return;
  // Leave an open tab alone in case it contains a draft.
  event.waitUntil(self.clients.openWindow(new URL('/?view=files&document=' + id, self.location.origin).href));
});
