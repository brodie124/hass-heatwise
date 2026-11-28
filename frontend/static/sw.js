/*
 * Heatwise service worker (hand-written; docs/05-web-ui.md § Service worker,
 * docs/11-updates-and-versioning.md § UI cache updates, ADR-020).
 *
 * Served at /heatwise/sw.js with scope /heatwise/. `scripts/build-ui.mjs` copies this
 * file into custom_components/heatwise/www/ and replaces the placeholder string in each of the
 * two constants below (each placeholder appears exactly once, in its constant):
 *   CACHE_NAME      ->  "heatwise-ui-<integration_version>-<build_id>"           (SW-02)
 *   PRECACHE_URLS   ->  the complete precache list, as JS strings                (SW-03)
 *
 * Rules implemented:
 *   SW-02 versioned cache name          SW-03 complete precache on install
 *   SW-04 strategies by request type    SW-05 never cache auth or live data
 *   SW-07 skipWaiting() at the end of install, NO clients.claim()
 *   SW-08 activate deletes other heatwise-ui-* caches only
 *   SW-11 offline start from the cached shell
 * SW-01 (registration), SW-06, SW-09 and SW-10 live in the page code. SW-12 (kill switch)
 * is a separate worker emitted by `node scripts/build-ui.mjs --kill-switch`.
 */
'use strict';

const CACHE_NAME = '__HEATWISE_CACHE_NAME__';
const PRECACHE_URLS = ['__HEATWISE_PRECACHE__'];

const CACHE_PREFIX = 'heatwise-ui-';
const BASE_PATH = '/heatwise/';
const INDEX_URL = '/heatwise/index.html';
const NAVIGATION_TIMEOUT_MS = 4000;

/** Route kinds returned by classifyRequest(). `bypass` means: do not call respondWith. */
const ROUTE = Object.freeze({
  BYPASS: 'bypass',
  NAVIGATE: 'navigate',
  ASSET: 'asset',
  STATIC_REVALIDATE: 'static-revalidate',
});

/** Paths that are never handled, wherever they appear (SW-04, SW-05). */
const BYPASS_PREFIXES = ['/api/', '/auth/', '/.well-known/'];

/**
 * Decide how a request is handled. Pure function: no globals, easy to test.
 *
 * @param {string} urlString absolute request URL
 * @param {{method?: string, mode?: string, hasRange?: boolean}} request request facts
 * @param {string} origin the worker's own origin (self.location.origin)
 * @returns {string} one of ROUTE
 */
function classifyRequest(urlString, request, origin) {
  let url;
  try {
    url = new URL(urlString);
  } catch (_error) {
    return ROUTE.BYPASS;
  }
  // Other origins (Authentik, My Home Assistant, ...) are never intercepted.
  if (url.origin !== origin) return ROUTE.BYPASS;
  // Only plain GETs; never partial (Range) responses.
  if ((request.method || 'GET') !== 'GET' || request.hasRange) return ROUTE.BYPASS;

  const path = url.pathname;
  // Explicit bypass for API, auth and discovery paths (also covers /api/websocket and
  // /api/heatwise/version): they go straight to the network and are never cached.
  for (const prefix of BYPASS_PREFIXES) {
    if (path.startsWith(prefix)) return ROUTE.BYPASS;
  }
  // Anything outside /heatwise/ (including /heatwise without the slash) is not ours.
  if (!path.startsWith(BASE_PATH)) return ROUTE.BYPASS;
  // The browser fetches sw.js itself for update checks; the worker must never serve it.
  if (path === '/heatwise/sw.js') return ROUTE.BYPASS;

  if (path.startsWith('/heatwise/assets/')) return ROUTE.ASSET;
  if (path.startsWith('/heatwise/icons/') || path === '/heatwise/manifest.webmanifest') {
    return ROUTE.STATIC_REVALIDATE;
  }
  if (request.mode === 'navigate') {
    // panel.js is loaded by Home Assistant's own page, not navigated to.
    if (path === '/heatwise/panel.js') return ROUTE.BYPASS;
    return ROUTE.NAVIGATE;
  }
  return ROUTE.BYPASS;
}

/** True for cache names created by any Heatwise UI version. */
function isHeatwiseCacheName(name) {
  return typeof name === 'string' && name.startsWith(CACHE_PREFIX);
}

/** Cache names that activate must delete: other heatwise-ui-* caches, never foreign ones (SW-08). */
function staleCacheNames(allNames, ownName) {
  return allNames.filter((name) => isHeatwiseCacheName(name) && name !== ownName);
}

/** Only complete, successful responses are stored. */
function isCacheable(response) {
  return Boolean(response) && response.status === 200 && response.type !== 'opaque';
}

// ---------------------------------------------------------------------------------------
// Worker behaviour (only runs inside a service worker; helpers above are unit-tested).
// ---------------------------------------------------------------------------------------

async function precacheAll() {
  const cache = await caches.open(CACHE_NAME);
  await Promise.all(
    PRECACHE_URLS.map(async (url) => {
      // `reload` bypasses the HTTP cache so the shell is exactly what is on disk now.
      const response = await fetch(new Request(url, { cache: 'reload' }));
      if (!response.ok) {
        throw new Error(`Heatwise precache failed: ${url} -> ${response.status}`);
      }
      await cache.put(url, response);
    }),
  );
}

function offlineResponse() {
  return new Response('Heatwise is offline and has no cached copy of this page.', {
    status: 503,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

/** SW-04: network-first with a 4 s timeout, then the precached shell (SW-11). */
async function handleNavigation(request) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NAVIGATION_TIMEOUT_MS);
  try {
    const response = await fetch(request, { signal: controller.signal });
    // A reverse proxy answers 502/503/504 while HA restarts: serve the shell instead.
    if (response.status >= 500) throw new Error(`server error ${response.status}`);
    return response;
  } catch (_error) {
    const cache = await caches.open(CACHE_NAME);
    return (await cache.match(INDEX_URL)) || offlineResponse();
  } finally {
    clearTimeout(timer);
  }
}

/** SW-04: hashed assets are immutable, so the cache wins. */
async function handleAsset(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (isCacheable(response)) await cache.put(request, response.clone());
  return response;
}

/** SW-04: manifest and icons are served from the cache and refreshed in the background. */
async function handleStaticRevalidate(event) {
  const request = event.request;
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  const refresh = fetch(request).then(async (response) => {
    if (isCacheable(response)) await cache.put(request, response.clone());
    return response;
  });
  if (cached) {
    event.waitUntil(refresh.catch(() => undefined));
    return cached;
  }
  return refresh;
}

self.addEventListener('install', (event) => {
  // SW-03 complete precache; SW-07 skipWaiting() only after the precache succeeded.
  event.waitUntil(precacheAll().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  // SW-08 delete older heatwise-ui-* caches only. No clients.claim() (SW-07): open pages keep
  // running their fully loaded old version, the new worker controls the next load.
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(staleCacheNames(names, CACHE_NAME).map((n) => caches.delete(n)))),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const route = classifyRequest(
    request.url,
    {
      method: request.method,
      mode: request.mode,
      hasRange: request.headers.has('range'),
    },
    self.location.origin,
  );
  switch (route) {
    case ROUTE.NAVIGATE:
      event.respondWith(handleNavigation(request));
      break;
    case ROUTE.ASSET:
      event.respondWith(handleAsset(request));
      break;
    case ROUTE.STATIC_REVALIDATE:
      event.respondWith(handleStaticRevalidate(event));
      break;
    default:
      // Not intercepted: no respondWith, so the request goes straight to the network.
      break;
  }
});

// Test hook: the worker global has no `module`, so nothing is exported in production.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ROUTE,
    CACHE_NAME,
    PRECACHE_URLS,
    classifyRequest,
    isHeatwiseCacheName,
    staleCacheNames,
    isCacheable,
  };
}
