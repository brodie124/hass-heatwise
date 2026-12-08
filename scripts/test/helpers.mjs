// Shared test helpers (not a test file): temp-dir fixtures and a fake service worker host.
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const STATIC_DIR = join(REPO_ROOT, 'frontend', 'static');
export const ORIGIN = 'https://ha.test';

export function writeFile(root, relativePath, content) {
  const full = join(root, ...relativePath.split('/'));
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
  return full;
}

export const INDEX_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Heatwise</title>
  <base href="/heatwise/">
  <meta name="theme-color" media="(prefers-color-scheme: light)" content="#F7F5F2">
  <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#17140F">
  <link rel="manifest" href="/heatwise/manifest.webmanifest">
  <link rel="icon" type="image/svg+xml" href="/heatwise/icons/icon.svg">
  <link rel="stylesheet" href="styles-ABC123.css">
  <link rel="modulepreload" href="chunk-DEF456.js">
  <link rel="preload" as="font" href="./media/font-XYZ.woff2" crossorigin>
</head>
<body>
  <app-root></app-root>
  <script src="polyfills-GHI789.js" type="module"></script>
  <script src="main-JKL012.js" type="module"></script>
</body>
</html>
`;

/**
 * Creates a temp repo root with a fake Angular output, the real static files, and a manifest.
 * @returns {{root: string, cleanup: () => void, www: string}}
 */
export function createFixture({ version = '1.0.0', angular = true, extraAngular = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'heatwise-p2-'));
  writeFile(root, 'custom_components/heatwise/manifest.json', JSON.stringify({ domain: 'heatwise', version }, null, 2));
  cpSync(STATIC_DIR, join(root, 'frontend', 'static'), { recursive: true });
  if (angular) {
    const out = 'frontend/dist/heatwise/browser';
    writeFile(root, `${out}/index.html`, INDEX_HTML);
    writeFile(root, `${out}/main-JKL012.js`, 'const UI_VERSION="0.0.0-dev";console.log("main");');
    writeFile(root, `${out}/polyfills-GHI789.js`, 'console.log("polyfills");');
    writeFile(root, `${out}/chunk-DEF456.js`, 'export const x = 1;');
    writeFile(root, `${out}/styles-ABC123.css`, '@font-face{font-family:H;src:url(media/font-XYZ.woff2) format("woff2")}');
    writeFile(root, `${out}/media/font-XYZ.woff2`, 'FONTDATA');
    writeFile(root, `${out}/3rdpartylicenses.txt`, 'licenses');
    for (const [name, content] of Object.entries(extraAngular)) writeFile(root, `${out}/${name}`, content);
  }
  return {
    root,
    www: join(root, 'custom_components', 'heatwise', 'www'),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

// ---------------------------------------------------------------------------------------
// Fake service worker host
// ---------------------------------------------------------------------------------------

const absolute = (value) => new URL(typeof value === 'string' ? value : value.url, ORIGIN).href;

class FakeRequest {
  constructor(input, init = {}) {
    this.url = absolute(input);
    this.method = init.method || 'GET';
    this.mode = init.mode || 'cors';
    this.cache = init.cache || 'default';
    const headers = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    this.headers = { has: (name) => name.toLowerCase() in headers };
  }
}

class FakeCache {
  constructor() {
    this.store = new Map();
  }
  async put(request, response) {
    this.store.set(absolute(request), response);
  }
  async match(request) {
    const hit = this.store.get(absolute(request));
    return hit ? hit.clone() : undefined;
  }
  keysList() {
    return [...this.store.keys()];
  }
}

/**
 * Runs a service worker script inside a vm sandbox with fake Cache Storage, fetch and timers.
 */
export function loadWorker(source, { fetchImpl } = {}) {
  const listeners = {};
  const cacheMap = new Map();
  const calls = { skipWaiting: 0, claim: 0, unregister: 0, fetches: [], timers: [] };
  const cachesApi = {
    async open(name) {
      if (!cacheMap.has(name)) cacheMap.set(name, new FakeCache());
      return cacheMap.get(name);
    },
    async keys() {
      return [...cacheMap.keys()];
    },
    async delete(name) {
      return cacheMap.delete(name);
    },
  };
  const state = { fetchImpl: fetchImpl || (async () => new Response('ok', { status: 200 })) };
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type, fn) => {
      listeners[type] = fn;
    },
    skipWaiting: () => {
      calls.skipWaiting += 1;
      return Promise.resolve();
    },
    clients: {
      claim: () => {
        calls.claim += 1;
        return Promise.resolve();
      },
    },
    registration: {
      unregister: () => {
        calls.unregister += 1;
        return Promise.resolve(true);
      },
    },
  };
  const sandbox = {
    self,
    caches: cachesApi,
    Request: FakeRequest,
    Response,
    URL,
    AbortController,
    Promise,
    Error,
    Object,
    JSON,
    console,
    module: { exports: {} },
    fetch: (request, init) => {
      calls.fetches.push({ url: absolute(request), init, cache: request.cache });
      return state.fetchImpl(request, init);
    },
    setTimeout: (fn, ms) => {
      calls.timers.push({ fn, ms, cleared: false });
      return calls.timers.length - 1;
    },
    clearTimeout: (id) => {
      if (calls.timers[id]) calls.timers[id].cleared = true;
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'sw.js' });

  /** Dispatches an event; returns the settled promises given to waitUntil/respondWith. */
  async function dispatch(type, event = {}) {
    const waits = [];
    const ev = {
      ...event,
      waitUntil: (p) => waits.push(p),
      respondWith: (p) => {
        ev.responded = true;
        waits.push(p);
        ev.response = p;
      },
      responded: false,
    };
    if (!listeners[type]) throw new Error(`no ${type} listener registered`);
    listeners[type](ev);
    await Promise.all(waits);
    return ev;
  }

  return {
    exports: sandbox.module.exports,
    listeners,
    cacheMap,
    calls,
    state,
    dispatch,
    openCache: (name) => cachesApi.open(name),
    makeRequest: (url, init) => new FakeRequest(url, init),
  };
}
