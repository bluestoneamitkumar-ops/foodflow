'use strict';

const CACHE_NAME = 'townside-saas-admin-v1';
const SHELL_ASSETS = [
  '/admin/',
  '/admin/index.html',
  '/admin/admin.css',
  '/admin/saas-modern.css',
  '/admin/offline-pos.js',
  '/admin/saas-ui.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(SHELL_ASSETS)).catch(() => { })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws') || event.request.method !== 'GET') {
    return;
  }
  event.respondWith(
    fetch(event.request)
      .then(res => {
        if (res.ok && url.pathname.startsWith('/admin/')) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(event.request, clone)).catch(() => { });
        }
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});
