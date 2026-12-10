// Service worker: precaches the app shell so Step Runner runs offline.
// Bump V on every release; the page offers a reload when a new one waits.

const V = '3';
const CACHE = `step-runner-v${V}`;

const SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './adapters.js',
  './native.js',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  '../core/data/content.json',
  '../core/schema.js',
  '../core/units.js',
  '../core/timer.js',
  '../core/session.js',
  '../core/recommend.js',
  '../core/storage.js',
  '../core/platform.js'
];

self.addEventListener('install', (event) => {
  // cache: 'reload' skips the browser's HTTP cache, so a new version never
  // stores files left over from the previous one.
  event.waitUntil(caches.open(CACHE).then((cache) =>
    cache.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' })))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k.startsWith('step-runner-v') && k !== CACHE).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

// Cache first for the shell; anything else same-origin goes to the network.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(
    caches.open(CACHE)
      .then((cache) => cache.match(req, { ignoreSearch: true }))
      .then((hit) => hit || fetch(req))
  );
});
