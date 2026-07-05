/// <reference lib="webworker" />
export {};

declare global {
  interface ServiceWorkerGlobalScope {
    // Replaced at build time by vite-plugin-pwa (injectManifest) with the
    // precache list of the built app shell.
    __WB_MANIFEST: Array<{ url: string; revision: string | null }>;
  }
}

// In the WebWorker lib `self` is typed as WorkerGlobalScope; narrow it to the
// service-worker scope so the SW event/lifecycle APIs are correctly typed.
const sw = self as unknown as ServiceWorkerGlobalScope;

const CACHE = 'transportcare-shell-v1';
const OFFLINE_URL = '/offline.html';

// The app shell (hashed JS/CSS/HTML) injected by the build, plus the offline
// fallback page so it is always available when the network is gone.
// NOTE: reference `self.__WB_MANIFEST` literally — workbox-build searches the
// compiled output for exactly this token as its manifest injection point.
const manifest = (self as unknown as ServiceWorkerGlobalScope).__WB_MANIFEST;
const PRECACHE_URLS = [OFFLINE_URL, ...manifest.map((entry) => entry.url)];

sw.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll([...new Set(PRECACHE_URLS)])),
  );
  // Take over as soon as the new shell is cached.
  sw.skipWaiting();
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)),
      );
      await sw.clients.claim();
    })(),
  );
});

sw.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  // Page navigations: network-first so the live app is always served when
  // online; on failure show the friendly offline page (never the browser
  // error / dinosaur). This app is online-only by design.
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          return await fetch(request);
        } catch {
          const cache = await caches.open(CACHE);
          const offline = await cache.match(OFFLINE_URL);
          return offline ?? Response.error();
        }
      })(),
    );
    return;
  }

  // Same-origin static assets (the app shell): cache-first for fast startup,
  // filling the cache on the first successful network fetch.
  const url = new URL(request.url);
  if (url.origin === sw.location.origin) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        const cached = await cache.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response.ok) await cache.put(request, response.clone());
        return response;
      })(),
    );
  }
});
