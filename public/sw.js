/* Minimal static-only Service Worker for Pharmacy Staff Workspace PWA.
 *
 * Security & freshness guarantees:
 * - Caches ONLY same-origin static files (/assets/*, /icons/*, /manifest.webmanifest).
 * - NEVER caches API responses (/api/*), HTML documents/navigations, /admin routes,
 *   sign-in pages, Authorization-bearing requests, or signed URLs.
 * - Immediately activates new deployments via skipWaiting() + clients.claim()
 *   and deletes all previous cache versions.
 */

const STATIC_CACHE = 'pharmacy-static-v1';

const STATIC_EXT_RE = /\.(?:js|css|webp|png|jpe?g|svg|woff2?)$/i;
const SIGNED_URL_QUERY_RE = /(?:^|[?&])(?:token|sig|signature|x-amz-[^=]*|x-goog-[^=]*)=/i;

function isStaticAssetRequest(request, url) {
  if (request.method !== 'GET') return false;
  if (url.origin !== self.location.origin) return false;
  if (request.mode === 'navigate') return false;

  const accept = (request.headers.get('accept') || '').toLowerCase();
  if (accept.includes('text/html')) return false;
  if (request.headers.has('authorization')) return false;

  const path = url.pathname;
  if (path === '/sw.js') return false;
  if (path.startsWith('/api/')) return false;
  if (path === '/admin' || path.startsWith('/admin/')) return false;
  if (path.includes('/storage/v1/')) return false;
  if (SIGNED_URL_QUERY_RE.test(url.search)) return false;

  if (path.startsWith('/assets/')) return true;
  if (path.startsWith('/icons/') || path === '/manifest.webmanifest') return true;
  return STATIC_EXT_RE.test(path);
}

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== STATIC_CACHE).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (!isStaticAssetRequest(request, url)) {
    // Always go straight to network for API, HTML, auth, admin, and signed URLs.
    return;
  }

  const isHashedAsset = url.pathname.startsWith('/assets/');

  if (isHashedAsset) {
    // Vite hashes /assets/* filenames on every build, so cache-first is safe and instant.
    event.respondWith(
      caches.open(STATIC_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response && response.status === 200 && response.type === 'basic') {
          cache.put(request, response.clone()).catch(() => {});
        }
        return response;
      })
    );
    return;
  }

  // Network-first for non-hashed static files (/icons/*, /manifest.webmanifest)
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.status === 200 && response.type === 'basic') {
          const copy = response.clone();
          caches
            .open(STATIC_CACHE)
            .then((cache) => cache.put(request, copy))
            .catch(() => {});
        }
        return response;
      })
      .catch(async () => {
        const cache = await caches.open(STATIC_CACHE);
        return cache.match(request);
      })
  );
});
