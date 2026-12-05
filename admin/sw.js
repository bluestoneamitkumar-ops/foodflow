'use strict';

// Phase 2d (BUG-24): the offline shell is the real list of files the POS loads, and the cache is
// versioned so an update replaces the old copy. Change CACHE_NAME whenever this list changes.
const CACHE_NAME = 'foodflow-admin-shell-v4';
const SHELL_ASSETS = [
  '/admin/',
  '/admin/index.html',
  '/admin/admin.css',
  '/admin/saas-modern.css',
  '/admin/foodflow-ui.css',
  '/admin/foodflow-pro.css',
  '/app/ff-theme.css',
  '/app/ff-contrast.js',
  '/admin/admin.js',
  '/admin/offline-pos.js',
  '/admin/login-roles.js',
  '/admin/ff-readable.css',
  '/admin/saas-ui.js',
  '/admin/platform-console.js',
  '/admin/foodflow-ui.js',
  '/admin/foodflow-pro.js',
  '/admin/menu-look.js'
];

self.addEventListener('install', (event) => {
  // One missing file must not stop the rest from being cached
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => Promise.all(SHELL_ASSETS.map(u => cache.add(u).catch(() => { })))).catch(() => { })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME && /admin/.test(k)).map(k => caches.delete(k))))
      .catch(() => { })
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws') || event.request.method !== 'GET') {
    return;
  }
  const shellFile = url.origin === self.location.origin && (url.pathname.startsWith('/admin/') || url.pathname === '/app/ff-theme.css' || url.pathname === '/app/ff-contrast.js');
  event.respondWith(
    fetch(event.request)
      .then(res => {
        if (res.ok && shellFile) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(event.request, clone)).catch(() => { });
        }
        return res;
      })
      // Offline: the exact URL first, then the same file without its ?v= version
      .catch(() => caches.match(event.request).then(hit => hit || caches.match(event.request, { ignoreSearch: true })))
  );
});
