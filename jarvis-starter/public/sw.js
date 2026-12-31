// ASTINUS Service Worker (v11.0.0-rc.1)
// Caches ONLY static shell assets. Never caches /api/* responses or private user data.
const CACHE_NAME = 'astinus-shell-v11-0-0-rc-1';
const SHELL_ASSETS = [
  '/',
  '/styles.css',
  '/layout.css',
  '/components.css',
  '/api.js',
  '/movia.js',
  '/gui-navigation.js',
  '/chat-draft.js',
  '/view-command.js',
  '/view-food.js',
  '/view-home.js',
  '/agents-hub.js',
  '/agents-kiosk.js',
  '/view-agents.js',
  '/app.js',
  '/manifest.json',
  '/icon.svg',
  '/fonts/cinzel.woff2',
  '/fonts/inter.woff2',
  '/fonts/jetbrains-mono.woff2',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(SHELL_ASSETS)).catch(() => {}),
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(
      keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key)),
    )),
  );
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Never intercept or cache private API endpoints or cross-origin requests.
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  event.respondWith(
    fetch(req)
      .then(response => {
        if (response && response.status === 200 && response.type === 'basic') {
          const clone = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(req, clone)).catch(() => {});
        }
        return response;
      })
      .catch(() => caches.match(req)),
  );
});

self.addEventListener('push', event => {
  let payload = { title: 'ASTINUS', body: 'Ny opdatering fra ASTINUS.' };
  try {
    const data = event.data?.json();
    if (data && typeof data === 'object') payload = { ...payload, ...data };
  } catch {
    const text = event.data?.text();
    if (text) payload.body = text;
  }
  event.waitUntil(
    self.registration.showNotification(String(payload.title || 'ASTINUS'), {
      body: String(payload.body || ''),
      icon: '/icon.svg',
      badge: '/icon.svg',
      data: { url: typeof payload.url === 'string' && payload.url.startsWith('/') ? payload.url : '/?view=home' },
    }),
  );
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const raw = event.notification?.data?.url;
  const target = typeof raw === 'string' && raw.startsWith('/') ? raw : '/?view=home';
  const absoluteTarget = new URL(target, self.location.origin).href;
  event.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of list) {
      if (client.url && new URL(client.url).origin === self.location.origin) {
        if (typeof client.navigate === 'function') {
          await client.navigate(absoluteTarget).catch(() => {});
        }
        return client.focus();
      }
    }
    return self.clients.openWindow(absoluteTarget);
  })());
});
