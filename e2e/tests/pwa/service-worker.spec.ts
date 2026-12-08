import { expect, test } from '../../fixtures/pwa';
import { ConnectionView } from '../../pages/auth-connection/connection.page';
import { HomePage } from '../../pages/smoke/home.page';

/** The precache list the build wrote into the served worker (build-ui.mjs, SW-03). */
function precacheOf(swSource: string): string[] {
  const match = /const PRECACHE_URLS = (\[[\s\S]*?\]);/.exec(swSource);
  expect(match, 'sw.js has a PRECACHE_URLS list').not.toBeNull();
  // The build writes one URL per line with a trailing comma, which JSON does not allow.
  return JSON.parse(match![1]!.replace(/,\s*\]$/, ']')) as string[];
}

/**
 * @feature Service worker (05 § Service worker, 11 § UI cache updates)
 * The worker is checked in a real Chromium with real service-worker support: registration, scope, precache,
 * what it never touches, activation policy, cleanup, the update toast and the "updated to" notice.
 */
test.describe('Service worker', { tag: '@e2e' }, () => {
  /**
   * @scenario Registration and scope
   * @given a signed-in admin opens the app for the first time in a fresh browser
   * @when the app has started
   * @then exactly one worker is registered for scope /heatwise/ with script /heatwise/sw.js and it activates
   * @and (skipWaiting without clients.claim) the page that registered it is not controlled until the next load
   */
  test(
    'The app registers /heatwise/sw.js for scope /heatwise/ and does not claim the open page (SW-01, SW-07, FR-503)',
    { tag: '@critical' },
    async ({ adminPage, sw }) => {
      const probe = sw(adminPage);
      await adminPage.goto('/heatwise/');
      await new HomePage(adminPage).waitUntilReady();
      await probe.waitForActive();
      const registrations = await probe.registrations();
      expect(registrations).toHaveLength(1);
      expect(new URL(registrations[0]!.scope).pathname).toBe('/heatwise/');
      expect(new URL(registrations[0]!.scriptURL).pathname).toBe('/heatwise/sw.js');
      expect(registrations[0]!.waiting, 'skipWaiting: nothing waits').toBeNull();
      expect(await probe.controllerScript(), 'no clients.claim(): the registering page stays uncontrolled').toBeNull();

      await adminPage.reload();
      await expect.poll(() => probe.controllerScript()).toMatch(/\/heatwise\/sw\.js$/);
    },
  );

  /**
   * @scenario The cache name carries the version and a build hash
   * @given the worker is active
   * @when Cache Storage is listed
   * @then there is one heatwise-ui-<integration_version>-<build_id> cache
   */
  test(
    'The cache is named heatwise-ui-<integration version>-<build id> (SW-02, 11 rule 1)',
    { tag: '@edge' },
    async ({ adminPage, sw, runtime }) => {
      await adminPage.goto('/heatwise/');
      const probe = sw(adminPage);
      await probe.reloadUntilControlled();
      const name = await probe.heatwiseCacheName();
      expect(name).toMatch(/^heatwise-ui-\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?-[0-9a-f]{8}$/);
      expect(runtime.read('sw.js'), 'the served worker embeds the same name').toContain(`"${name}"`);
    },
  );

  /**
   * @scenario The precache is complete
   * @given the worker installed
   * @when its cache is read
   * @then it holds index.html, the manifest, every icon and every JS/CSS asset of the build and nothing else
   * @and every file the shell references is in it, so a page left open never needs a chunk that is gone
   */
  test(
    'The install precaches the complete app shell: index, manifest, icons and all assets (SW-03, FR-503, TC-02)',
    { tag: '@critical' },
    async ({ adminPage, sw, runtime }) => {
      await adminPage.goto('/heatwise/');
      const probe = sw(adminPage);
      await probe.waitForActive();
      const cached = await probe.cacheEntries(await probe.heatwiseCacheName());
      const expected = runtime
        .list()
        .filter((f) => f === 'index.html' || f === 'manifest.webmanifest' || f.startsWith('icons/') || (f.startsWith('assets/') && !f.endsWith('.map')))
        .map((f) => `/heatwise/${f}`);
      expect(cached.sort()).toEqual(expected.sort());
      expect(precacheOf(runtime.read('sw.js')).sort()).toEqual(expected.sort());

      const index = runtime.read('index.html');
      const referenced = [...index.matchAll(/(?:src|href)="([^"]+)"/g)]
        .map((m) => m[1]!)
        .filter((u) => !u.startsWith('http') && !u.startsWith('#'))
        .map((u) => new URL(u, 'http://x/heatwise/').pathname)
        .filter((u) => u !== '/heatwise/');
      for (const url of referenced) expect(cached, `${url} is referenced by index.html`).toContain(url);
      expect(index, 'no third party in the shell (TC-03)').not.toMatch(/(?:src|href)="https?:\/\//);
    },
  );

  /**
   * @scenario The worker serves the shell and assets but never touches API, auth or WebSocket traffic
   * @given a controlled page of a signed-in session
   * @when the app loads and the page asks the version endpoint, the OAuth discovery document and the token endpoint
   * @then the shell, assets and icons come from the worker, the three others come from the network
   * @and Cache Storage holds no /api/, /auth/ or /.well-known/ entry, and the version endpoint is no-store
   */
  test(
    'The worker never intercepts or caches /api/, /auth/ or /.well-known/ and serves the shell and assets itself (SW-04, SW-05, NFR-512, NFR-013)',
    { tag: '@critical' },
    async ({ adminPage, sw }) => {
      const probe = sw(adminPage);
      await adminPage.goto('/heatwise/');
      await probe.reloadUntilControlled();

      const fromWorker = new Map<string, boolean>();
      adminPage.on('response', (res) => fromWorker.set(new URL(res.url()).pathname, res.fromServiceWorker()));
      await adminPage.reload();
      await new HomePage(adminPage).waitUntilReady();
      await new HomePage(adminPage).shell.waitUntilConnected();

      const paths = [...fromWorker.keys()];
      const asset = paths.find((p) => p.startsWith('/heatwise/assets/') && p.endsWith('.js'));
      expect(asset, 'a script asset was requested').toBeDefined();
      expect(fromWorker.get(asset!), 'hashed assets come from the worker (cache first)').toBe(true);
      expect(fromWorker.get('/heatwise/'), 'the navigation goes through the worker (network first)').toBe(true);
      expect(fromWorker.get('/api/heatwise/version'), 'the version endpoint is network only').toBe(false);

      const probes = await adminPage.evaluate(async () => {
        const urls: [string, RequestInit][] = [
          ['/api/heatwise/version', { cache: 'no-store' }],
          ['/.well-known/oauth-authorization-server', {}],
          ['/auth/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: 'x', client_id: location.origin + '/heatwise/' }) }],
        ];
        const out: { url: string; status: number; cacheControl: string | null }[] = [];
        for (const [url, init] of urls) {
          const res = await fetch(url, init);
          out.push({ url, status: res.status, cacheControl: res.headers.get('cache-control') });
        }
        return out;
      });
      const version = probes.find((p) => p.url === '/api/heatwise/version')!;
      expect(version.status).toBe(200);
      expect(version.cacheControl).toBe('no-store');

      const names = await probe.cacheNames();
      for (const name of names) {
        for (const entry of await probe.cacheEntries(name)) {
          expect(entry, `${name} holds no live or auth data`).not.toMatch(/^\/(api|auth|\.well-known)\//);
          expect(entry.startsWith('/heatwise/'), `${entry} is inside the app scope`).toBe(true);
        }
      }
    },
  );

  /**
   * @scenario A new build arrives while a page is open
   * @given a controlled page that has been running for a while, a foreign cache and an old heatwise cache
   * @when the served worker changes (a new build) and the page comes back after more than an hour in the background
   * @then the app asks for the update (SW-06), the new worker activates at once (skipWaiting) and the page shows
   *       "Heatwise was updated" with Reload, without reloading by itself (no clients.claim of a running UI, SW-07)
   * @and the old heatwise cache is deleted, the foreign one is kept (SW-08), and Reload loads the new worker
   */
  test(
    'A new build installs, activates at once, tells the open page with a Reload toast and cleans old caches (SW-06, SW-07, SW-08, SW-09, FR-813, FR-814, FR-816, 11 rules 3-4)',
    { tag: '@critical' },
    async ({ adminPage, sw, guard, runtime }) => {
      const probe = sw(adminPage);
      const view = new ConnectionView(adminPage);
      await view.installLifecycleControl();
      await adminPage.goto('/heatwise/');
      await probe.reloadUntilControlled();
      const oldName = await probe.heatwiseCacheName();
      await adminPage.evaluate(async () => {
        await caches.open('ha-foreign-cache');
        await caches.open('heatwise-ui-0.0.1-aaaa0000');
        (window as unknown as Record<string, unknown>)['__marker'] = 'old-page';
      });

      guard.remember('sw.js');
      runtime.bumpServiceWorker('e2e-update');

      await view.backgroundFor(61 * 60_000 + 1000);

      await test.step('Then the toast offers Reload and the running page was not reloaded', async () => {
        const toast = view.shell.toast('Heatwise was updated');
        await expect(toast).toBeVisible({ timeout: 30_000 });
        await expect(toast.getByRole('button', { name: 'Reload' })).toBeVisible();
        expect(await adminPage.evaluate(() => (window as unknown as Record<string, unknown>)['__marker'])).toBe('old-page');
      });

      await test.step('And the old cache is gone, foreign caches stay, and nothing waits (SW-07, SW-08)', async () => {
        await expect
          .poll(async () => (await probe.cacheNames()).filter((n) => n.startsWith('heatwise-ui-')))
          .toEqual([`${oldName}-e2e-update`]);
        expect(await probe.cacheNames()).toContain('ha-foreign-cache');
        const reg = await probe.appRegistration();
        expect(reg?.active).toBe('activated');
        expect(reg?.waiting).toBeNull();
      });

      await test.step('When the user presses Reload the new version loads', async () => {
        await view.shell.toast('Heatwise was updated').getByRole('button', { name: 'Reload' }).click();
        await new HomePage(adminPage).waitUntilReady();
        expect(await adminPage.evaluate(() => (window as unknown as Record<string, unknown>)['__marker'])).toBeUndefined();
        expect(await probe.controllerScript()).toMatch(/\/heatwise\/sw\.js$/);
        expect(await probe.heatwiseCacheName()).toBe(`${oldName}-e2e-update`);
      });
    },
  );

  /**
   * @scenario "Updated to x" is announced once after a version change
   * @given the stored last version differs from the running UI
   * @when the app starts, then starts again
   * @then the first start shows "Updated to <running version>" and the second does not
   */
  test(
    'The app announces "Updated to <version>" once after a version change (SW-09, FR-816)',
    { tag: '@edge' },
    async ({ adminPage }) => {
      const view = new ConnectionView(adminPage);
      await adminPage.addInitScript(() => {
        if (window.localStorage.getItem('heating.lastVersion') === null) window.localStorage.setItem('heating.lastVersion', '0.9.0');
      });
      await adminPage.goto('/heatwise/');
      // The build stamps the UI with the integration's computed version (11), so the version endpoint names what the UI shows.
      const version = await adminPage.evaluate(
        async () => ((await (await fetch('/api/heatwise/version', { cache: 'no-store' })).json()) as { integration_version: string }).integration_version,
      );
      expect(version).toMatch(/^\d+\.\d+\.\d+/);
      await expect(view.shell.toast(`Updated to ${version}`)).toBeVisible();
      expect(await adminPage.evaluate(() => window.localStorage.getItem('heating.lastVersion'))).toBe(version);
      await adminPage.reload();
      await new HomePage(adminPage).waitUntilReady();
      await expect(view.shell.toast(`Updated to ${version}`)).toHaveCount(0);
    },
  );

  /**
   * @scenario Static files that decide updates are not cached for long
   * @given the integration serves the app
   * @when sw.js, index.html and the manifest are requested, and a hashed asset
   * @then the first three are no-cache and the asset is cached long (04 § Static UI serving, SW-01, 11 rule 2)
   */
  test(
    'sw.js, index.html and the manifest are served no-cache; hashed assets are cached long (SW-01, 11 rule 2)',
    { tag: '@edge' },
    async ({ page, runtime }) => {
      for (const path of ['/heatwise/sw.js', '/heatwise/', '/heatwise/manifest.webmanifest', '/heatwise/room/x']) {
        const res = await page.request.get(path);
        expect(res.status(), path).toBe(200);
        expect(res.headers()['cache-control'], path).toBe('no-cache');
      }
      const sw = await page.request.get('/heatwise/sw.js');
      expect(sw.headers()['content-type']).toMatch(/javascript/);
      const asset = runtime.list().find((f) => f.startsWith('assets/') && f.endsWith('.js'))!;
      const res = await page.request.get(`/heatwise/${asset}`);
      expect(res.headers()['cache-control']).toMatch(/max-age=\d{6,}/);
      expect((await page.request.get('/heatwise/assets/missing-file.js')).status(), 'missing assets 404, never the shell').toBe(404);
    },
  );
});
