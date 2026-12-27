'use strict';
/* 手機 App 的離線快取。
   有網路時一律先抓網站上的最新版（所以更新後重開 App 就是新版），抓不到才用手機裡的快取。
   記帳資料不在這裡，存在 localStorage，更新程式不會動到。 */
const CACHE = 'ledger-app';
const FILES = ['./', 'index.html', 'app.js', 'phone.js', 'style.css', 'groups.json', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 4000);  // 網路太慢就先用快取
    try {
      const res = await fetch(req.url, { cache: 'no-cache', signal: ctrl.signal });
      if (res.ok) await cache.put(req.url, res.clone());
      return res;
    } catch {
      return (await cache.match(req.url, { ignoreSearch: true }))
        || (req.mode === 'navigate' && await cache.match('./'))
        || Response.error();
    } finally {
      clearTimeout(timer);
    }
  })());
});
