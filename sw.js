/* رفيق — عامل الخدمة: يخزّن هيكل التطبيق والخط ليعمل بلا إنترنت */
const CACHE = 'rafiq-v7';
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './extract.js',
  './icon.svg',
  './icon-maskable.svg',
  './manifest.webmanifest',
  './cairo-arabic.woff2',
  './cairo-latin.woff2'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // الصفحة نفسها: الشبكة أولًا حتى تظهر النسخة الجديدة فورًا، والمخزون عند انقطاع الشبكة
  if (req.mode === 'navigate' || (url.origin === location.origin && /\/$|\/index\.html$/.test(url.pathname))) {
    e.respondWith(
      fetch(req).then((res) => {
        if (res && res.ok) caches.open(CACHE).then((c) => c.put(req, res.clone()));
        return res;
      }).catch(() => caches.match(req).then((hit) => hit || caches.match('./index.html')))
    );
    return;
  }

  // بقية ملفات نفس الأصل: أعطِ النسخة المخزنة فورًا وحدّثها في الخلفية
  if (url.origin === location.origin) {
    e.respondWith(
      caches.match(req).then((hit) => {
        const net = fetch(req).then((res) => {
          if (res && res.ok) caches.open(CACHE).then((c) => c.put(req, res.clone()));
          return res;
        }).catch(() => hit);
        return hit || net;
      })
    );
  }
});
