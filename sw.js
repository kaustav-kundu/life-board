// Service worker. It lets the board open with no network.
// Rule: try the network first, and use the saved copy if the network fails.
// It handles only the files of this site. API calls pass through.

const CACHE = 'life-board-v4';
const SHELL = [
  './',
  'index.html',
  'style.css',
  'js/app.js',
  'js/core.js',
  'js/store.js',
  'js/todoist.js',
  'js/remote.js',
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-180.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  // The API and the sign-in pages always go to the network. The store keeps its own copy.
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/cdn-cgi/')) return;
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(event.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(event.request, { ignoreSearch: true }).then((hit) => hit || caches.match('index.html'))),
  );
});
