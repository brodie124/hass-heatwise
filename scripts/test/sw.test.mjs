// Service worker tests (docs/05-web-ui.md SW-01..SW-12, docs/11 § UI cache updates).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { renderServiceWorker } from '../build-ui.mjs';
import { ORIGIN, STATIC_DIR, loadWorker } from './helpers.mjs';

const SOURCE = readFileSync(join(STATIC_DIR, 'sw.js'), 'utf8');
const CACHE = 'heatwise-ui-1.0.0-abcd1234';
const PRECACHE = [
  '/heatwise/index.html',
  '/heatwise/manifest.webmanifest',
  '/heatwise/icons/icon.svg',
  '/heatwise/assets/main-AAA.js',
  '/heatwise/assets/styles-BBB.css',
];
const RENDERED = renderServiceWorker(SOURCE, CACHE, PRECACHE);

const url = (path) => `${ORIGIN}${path}`;
const classify = (worker, path, request = {}) =>
  worker.exports.classifyRequest(url(path), { method: 'GET', mode: 'cors', ...request }, ORIGIN);

describe('sw.js route classification (SW-04, SW-05)', () => {
  const worker = loadWorker(RENDERED);
  const { ROUTE } = worker.exports;

  it('treats navigations within /heatwise/ as network-first navigations', () => {
    for (const path of ['/heatwise/', '/heatwise/room/1234', '/heatwise/schedule']) {
      assert.equal(classify(worker, path, { mode: 'navigate' }), ROUTE.NAVIGATE, path);
    }
  });

  it('serves hashed assets cache-first and manifest/icons stale-while-revalidate', () => {
    assert.equal(classify(worker, '/heatwise/assets/main-ABC.js'), ROUTE.ASSET);
    assert.equal(classify(worker, '/heatwise/assets/media/font.woff2'), ROUTE.ASSET);
    assert.equal(classify(worker, '/heatwise/icons/icon-192.png'), ROUTE.STATIC_REVALIDATE);
    assert.equal(classify(worker, '/heatwise/manifest.webmanifest'), ROUTE.STATIC_REVALIDATE);
  });

  it('never handles sw.js itself, even as a navigation (SW-04)', () => {
    assert.equal(classify(worker, '/heatwise/sw.js'), ROUTE.BYPASS);
    assert.equal(classify(worker, '/heatwise/sw.js', { mode: 'navigate' }), ROUTE.BYPASS);
  });

  it('does not intercept /api/*, /auth/*, /.well-known/* (SW-04, SW-05)', () => {
    for (const path of [
      '/api/websocket',
      '/api/heatwise/version',
      '/api/history/period/2026-11-22',
      '/auth/token',
      '/auth/authorize',
      '/auth/oidc/callback',
      '/.well-known/openid-configuration',
    ]) {
      assert.equal(classify(worker, path), ROUTE.BYPASS, path);
      assert.equal(classify(worker, path, { mode: 'navigate' }), ROUTE.BYPASS, `${path} (navigate)`);
    }
  });

  it('does not intercept other origins or paths outside /heatwise/', () => {
    assert.equal(
      worker.exports.classifyRequest('https://auth.example.com/heatwise/assets/x.js', { method: 'GET' }, ORIGIN),
      ROUTE.BYPASS,
    );
    for (const path of ['/', '/lovelace/0', '/heatwise', '/heatwise-panel', '/frontend_latest/app.js']) {
      assert.equal(classify(worker, path, { mode: 'navigate' }), ROUTE.BYPASS, path);
    }
  });

  it('bypasses non-GET, Range requests, panel.js and unknown subresources', () => {
    assert.equal(classify(worker, '/heatwise/assets/main-ABC.js', { method: 'POST' }), ROUTE.BYPASS);
    assert.equal(classify(worker, '/heatwise/assets/video.mp4', { hasRange: true }), ROUTE.BYPASS);
    assert.equal(classify(worker, '/heatwise/panel.js'), ROUTE.BYPASS);
    assert.equal(classify(worker, '/heatwise/panel.js', { mode: 'navigate' }), ROUTE.BYPASS);
    assert.equal(classify(worker, '/heatwise/export.json'), ROUTE.BYPASS);
    assert.equal(worker.exports.classifyRequest('not a url', {}, ORIGIN), ROUTE.BYPASS);
  });
});

describe('sw.js cache name helpers (SW-02, SW-08)', () => {
  const { exports } = loadWorker(RENDERED);

  it('recognises only heatwise-ui-* names', () => {
    assert.equal(exports.isHeatwiseCacheName('heatwise-ui-1.0.0-aaaa'), true);
    assert.equal(exports.isHeatwiseCacheName('workbox-precache-v2'), false);
    assert.equal(exports.isHeatwiseCacheName('heatwise-data'), false);
  });

  it('selects every other heatwise-ui-* cache and nothing else for deletion', () => {
    const names = ['heatwise-ui-0.9.0-old', CACHE, 'heatwise-ui-1.0.0-other', 'workbox-x', 'ha-frontend'];
    assert.deepEqual([...exports.staleCacheNames(names, CACHE)], ['heatwise-ui-0.9.0-old', 'heatwise-ui-1.0.0-other']);
  });

  it('only caches complete 200 responses', () => {
    assert.equal(exports.isCacheable(new Response('x', { status: 200 })), true);
    assert.equal(exports.isCacheable(new Response('x', { status: 404 })), false);
    assert.equal(exports.isCacheable(new Response('x', { status: 500 })), false);
    assert.equal(exports.isCacheable(null), false);
  });
});

describe('sw.js placeholders', () => {
  it('the source worker is valid JS with both placeholders', () => {
    const worker = loadWorker(SOURCE);
    assert.equal(worker.exports.CACHE_NAME, '__HEATWISE_CACHE_NAME__');
    assert.deepEqual([...worker.exports.PRECACHE_URLS], ['__HEATWISE_PRECACHE__']);
  });

  it('the rendered worker embeds the cache name and the full precache list (SW-02, SW-03)', () => {
    const worker = loadWorker(RENDERED);
    assert.equal(worker.exports.CACHE_NAME, CACHE);
    assert.deepEqual([...worker.exports.PRECACHE_URLS], PRECACHE);
  });
});

describe('sw.js lifecycle', () => {
  it('install precaches everything, then skipWaiting; never clients.claim (SW-03, SW-07)', async () => {
    const worker = loadWorker(RENDERED);
    await worker.dispatch('install');
    const cache = worker.cacheMap.get(CACHE);
    assert.ok(cache, 'cache created');
    assert.deepEqual(cache.keysList().sort(), PRECACHE.map(url).sort());
    assert.equal(worker.calls.skipWaiting, 1);
    // Precache bypasses the HTTP cache, so the shell is exactly what is on disk.
    assert.ok(worker.calls.fetches.every((f) => f.cache === 'reload'));
    await worker.dispatch('activate');
    assert.equal(worker.calls.claim, 0, 'clients.claim() must never be called');
    assert.equal(/clients\s*\.\s*claim/.test(SOURCE.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')), false);
  });

  it('a failed precache fails the install and never calls skipWaiting (SW-03, SW-07)', async () => {
    const worker = loadWorker(RENDERED, {
      fetchImpl: async (request) =>
        request.url.endsWith('main-AAA.js') ? new Response('nope', { status: 404 }) : new Response('ok'),
    });
    await assert.rejects(worker.dispatch('install'), /precache failed/);
    assert.equal(worker.calls.skipWaiting, 0);
  });

  it('activate deletes other heatwise-ui-* caches only (SW-08)', async () => {
    const worker = loadWorker(RENDERED);
    for (const name of ['heatwise-ui-0.9.0-old', CACHE, 'workbox-precache', 'ha-frontend-cache']) {
      await worker.openCache(name);
    }
    await worker.dispatch('activate');
    assert.deepEqual([...worker.cacheMap.keys()].sort(), ['ha-frontend-cache', CACHE, 'workbox-precache']);
  });
});

describe('sw.js fetch handling', () => {
  async function installed(options) {
    const worker = loadWorker(RENDERED, options);
    await worker.dispatch('install');
    worker.calls.fetches.length = 0;
    return worker;
  }

  it('does not call respondWith for /api/*, /auth/*, other origins and itself (SW-04)', async () => {
    const worker = await installed();
    for (const target of [
      url('/api/websocket'),
      url('/api/heatwise/version'),
      url('/auth/token'),
      url('/.well-known/openid-configuration'),
      url('/heatwise/sw.js'),
      'https://auth.example.com/heatwise/assets/x.js',
    ]) {
      const ev = await worker.dispatch('fetch', { request: worker.makeRequest(target, { mode: 'navigate' }) });
      assert.equal(ev.responded, false, target);
    }
    assert.equal(worker.calls.fetches.length, 0);
  });

  it('never stores API, token or version responses in Cache Storage (SW-05)', async () => {
    const worker = await installed();
    const before = worker.cacheMap.get(CACHE).keysList().sort();
    for (const target of ['/api/heatwise/version', '/auth/token', '/api/history/period/x']) {
      await worker.dispatch('fetch', { request: worker.makeRequest(url(target)) });
    }
    assert.deepEqual(worker.cacheMap.get(CACHE).keysList().sort(), before);
  });

  it('navigation is network-first and returns the live page when HA answers (SW-04)', async () => {
    const worker = await installed({ fetchImpl: async () => new Response('LIVE', { status: 200 }) });
    const ev = await worker.dispatch('fetch', { request: worker.makeRequest(url('/heatwise/'), { mode: 'navigate' }) });
    assert.equal(await (await ev.response).text(), 'LIVE');
  });

  it('navigation falls back to the cached index on network failure (SW-04, SW-11)', async () => {
    const worker = await installed({ fetchImpl: async () => new Response('SHELL', { status: 200 }) });
    worker.state.fetchImpl = async () => {
      throw new TypeError('offline');
    };
    const ev = await worker.dispatch('fetch', {
      request: worker.makeRequest(url('/heatwise/room/abc'), { mode: 'navigate' }),
    });
    assert.equal(await (await ev.response).text(), 'SHELL');
  });

  it('navigation falls back to the cached index on a 5xx from a proxy during an HA restart', async () => {
    const worker = await installed({ fetchImpl: async () => new Response('SHELL', { status: 200 }) });
    worker.state.fetchImpl = async () => new Response('bad gateway', { status: 502 });
    const ev = await worker.dispatch('fetch', { request: worker.makeRequest(url('/heatwise/'), { mode: 'navigate' }) });
    assert.equal(await (await ev.response).text(), 'SHELL');
  });

  it('navigation aborts the network after 4 s and serves the cached index (SW-04)', async () => {
    const worker = await installed({ fetchImpl: async () => new Response('SHELL', { status: 200 }) });
    worker.state.fetchImpl = (_request, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    const ev = {
      request: worker.makeRequest(url('/heatwise/'), { mode: 'navigate' }),
      waitUntil() {},
      respondWith(p) {
        this.response = p;
      },
    };
    worker.listeners.fetch(ev);
    const timer = worker.calls.timers.at(-1);
    assert.equal(timer.ms, 4000);
    timer.fn();
    assert.equal(await (await ev.response).text(), 'SHELL');
  });

  it('serves a 503 when offline and the shell is not cached', async () => {
    const worker = loadWorker(RENDERED, {
      fetchImpl: async () => {
        throw new TypeError('offline');
      },
    });
    const ev = await worker.dispatch('fetch', { request: worker.makeRequest(url('/heatwise/'), { mode: 'navigate' }) });
    assert.equal((await ev.response).status, 503);
  });

  it('assets are cache-first and cache misses are stored (SW-04)', async () => {
    const worker = await installed({ fetchImpl: async () => new Response('NETWORK', { status: 200 }) });
    // Precached asset: cache wins, no network call.
    let ev = await worker.dispatch('fetch', { request: worker.makeRequest(url('/heatwise/assets/main-AAA.js')) });
    assert.equal(await (await ev.response).text(), 'NETWORK'); // value stored during install
    assert.equal(worker.calls.fetches.length, 0);
    // Miss: fetched and then cached; a 404 is not cached.
    worker.state.fetchImpl = async () => new Response('NEW', { status: 200 });
    ev = await worker.dispatch('fetch', { request: worker.makeRequest(url('/heatwise/assets/late-CCC.js')) });
    assert.equal(await (await ev.response).text(), 'NEW');
    assert.ok(worker.cacheMap.get(CACHE).keysList().includes(url('/heatwise/assets/late-CCC.js')));
    worker.state.fetchImpl = async () => new Response('gone', { status: 404 });
    await worker.dispatch('fetch', { request: worker.makeRequest(url('/heatwise/assets/gone-DDD.js')) });
    assert.equal(worker.cacheMap.get(CACHE).keysList().includes(url('/heatwise/assets/gone-DDD.js')), false);
  });

  it('manifest and icons are stale-while-revalidate (SW-04)', async () => {
    const worker = await installed({ fetchImpl: async () => new Response('OLD', { status: 200 }) });
    worker.state.fetchImpl = async () => new Response('FRESH', { status: 200 });
    const ev = await worker.dispatch('fetch', { request: worker.makeRequest(url('/heatwise/manifest.webmanifest')) });
    assert.equal(await (await ev.response).text(), 'OLD', 'cached copy returned immediately');
    assert.equal(worker.calls.fetches.length, 1, 'and refreshed in the background');
    const refreshed = await worker.cacheMap.get(CACHE).match(url('/heatwise/manifest.webmanifest'));
    assert.equal(await refreshed.text(), 'FRESH');
  });
});

describe('sw.js source hygiene', () => {
  const code = SOURCE.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  it('uses no third-party hosts or WebSocket (TC-03, SW-05)', () => {
    assert.equal(/https?:\/\//.test(code), false);
    assert.equal(/WebSocket/.test(code), false);
  });
  it('registers install, activate and fetch only', () => {
    const types = [...code.matchAll(/addEventListener\('(\w+)'/g)].map((m) => m[1]).sort();
    assert.deepEqual(types, ['activate', 'fetch', 'install']);
  });
});
