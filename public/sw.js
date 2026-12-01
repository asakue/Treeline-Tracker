const TILE_CACHE_NAME = 'treeline-offline-tiles-v1';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  let url;
  try {
    url = new URL(event.request.url);
  } catch {
    return;
  }

  // Intercept map tile requests for OpenStreetMap, OpenTopoMap, CyclOSM, Carto
  if (
    url.hostname.includes('tile.openstreetmap.org') ||
    url.hostname.includes('tile.opentopomap.org') ||
    url.hostname.includes('tile-cyclosm.openstreetmap.fr') ||
    url.hostname.includes('basemaps.cartocdn.com')
  ) {
    event.respondWith(
      caches
        .open(TILE_CACHE_NAME)
        .then(async (cache) => {
          const cachedResponse = await cache.match(event.request);
          if (cachedResponse) {
            return cachedResponse;
          }
          try {
            const networkResponse = await fetch(event.request);
            if (networkResponse && networkResponse.status === 200) {
              cache.put(event.request, networkResponse.clone()).catch(() => {
                // Ignore CacheStorage quota errors so tile rendering never fails
              });
            }
            return networkResponse;
          } catch {
            return (
              cachedResponse ||
              new Response('', { status: 504, statusText: 'Offline Tile Unavailable' })
            );
          }
        })
        .catch(() =>
          fetch(event.request).catch(
            () => new Response('', { status: 504, statusText: 'Cache Unavailable' })
          )
        )
    );
  }
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || data.type !== 'SHOW_LOW_BATTERY_NOTIFICATION') return;

  const { title, body, critical } = data.payload || {};
  event.waitUntil(
    self.registration
      .showNotification(title || 'Низкий заряд батареи', {
        body: body || 'Рекомендуется подключить внешний аккумулятор на маршруте.',
        icon: '/icon.svg',
        badge: '/icon.svg',
        tag: 'treeline-low-battery',
        renotify: true,
        requireInteraction: Boolean(critical),
        data: { url: '/' },
      })
      .catch(() => {})
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          if ('focus' in client) {
            return client.focus();
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(targetUrl);
        }
        return undefined;
      })
      .catch(() => {})
  );
});
