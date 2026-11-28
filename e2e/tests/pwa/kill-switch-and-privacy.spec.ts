import { expect, test } from '../../fixtures/pwa';
import { buildKillSwitchWorker } from '../../fixtures/pwa';
import { HomePage } from '../../pages/smoke/home.page';

/**
 * @feature Kill switch (SW-12) and no third-party requests (TC-03, NFR-509)
 */
test.describe('Kill switch and third-party requests', { tag: '@e2e' }, () => {
  /**
   * @scenario A release ships a broken worker and the next release replaces it with the kill switch
   * @given a controlled page with a heatwise cache
   * @when the served sw.js becomes the kill-switch worker (node scripts/build-ui.mjs --kill-switch) and the browser updates it
   * @then the worker deletes every heatwise-ui-* cache and unregisters itself without reloading the open page
   * @and after a reload the app runs without a worker (still connected), and once the normal worker is served again it registers and caches again
   */
  test(
    'The kill-switch worker deletes the caches and unregisters itself, and the app recovers when a fixed worker ships (SW-12, FR-503, 11 rule 3)',
    { tag: '@critical' },
    async ({ adminPage, sw, guard }) => {
      const probe = sw(adminPage);
      await adminPage.goto('/heatwise/');
      await probe.reloadUntilControlled();
      await probe.heatwiseCacheName();
      await adminPage.evaluate(() => {
        (window as unknown as Record<string, unknown>)['__marker'] = 'running-page';
      });

      const killSwitch = buildKillSwitchWorker('1.0.0');
      expect(killSwitch).toContain('KILL SWITCH (SW-12)');
      guard.writeWww('sw.js', killSwitch);
      await adminPage.evaluate(async () => {
        await (await navigator.serviceWorker.getRegistration('/heatwise/'))?.update();
      });

      await test.step('Then caches are deleted and the worker unregisters itself (SW-12)', async () => {
        await expect.poll(async () => (await probe.cacheNames()).filter((n) => n.startsWith('heatwise-ui-'))).toEqual([]);
        await expect.poll(() => probe.appRegistration(), { timeout: 20_000 }).toBeUndefined();
        expect(await adminPage.evaluate(() => (window as unknown as Record<string, unknown>)['__marker']), 'the open page is not reloaded').toBe('running-page');
      });

      await test.step('And the app keeps working without a worker after a reload', async () => {
        await adminPage.reload();
        const home = new HomePage(adminPage);
        await home.waitUntilReady();
        await home.shell.waitUntilConnected();
        await expect(home.roomTiles).toHaveCount(3);
        // The app registers /heatwise/sw.js on every start; while the kill switch is served it removes itself again.
        await expect.poll(() => probe.appRegistration(), { timeout: 20_000 }).toBeUndefined();
        expect((await probe.cacheNames()).filter((n) => n.startsWith('heatwise-ui-'))).toEqual([]);
      });

      await test.step('When a fixed release ships the normal worker, the app registers and caches again', async () => {
        await guard.restore();
        await adminPage.reload();
        await probe.waitForActive();
        await expect.poll(async () => (await probe.cacheNames()).filter((n) => n.startsWith('heatwise-ui-')).length).toBe(1);
        await probe.reloadUntilControlled();
      });
    },
  );

  /**
   * @scenario The app makes no request to another origin
   * @given a signed-in admin with a cold browser
   * @when they use Home, a room, Settings, General and an unknown route
   * @then every request of the page and of its worker goes to the app's own origin (no CDN, font, analytics or QR/chart service)
   */
  test(
    'No third-party network requests while using the app (TC-03, NFR-509)',
    { tag: '@critical' },
    async ({ adminPage, env }) => {
      const appHost = new URL(env.inst.origin).host;
      const urls: string[] = [];
      adminPage.context().on('request', (request) => urls.push(request.url()));

      const home = await new HomePage(adminPage).goto();
      await home.shell.waitUntilConnected();
      const room = await home.openRoom('Study');
      await expect(room.dial).toBeVisible();
      for (const path of ['/heatwise/settings', '/heatwise/settings/general', '/heatwise/settings/rooms', '/heatwise/no/such/page']) {
        await adminPage.goto(path);
        await expect(adminPage.getByRole('main')).toBeVisible();
      }
      await adminPage.reload();

      expect(urls.length).toBeGreaterThan(5);
      const foreign = urls.filter((u) => {
        const url = new URL(u);
        return !['data:', 'blob:', 'about:'].includes(url.protocol) && url.host !== appHost;
      });
      expect(foreign, 'requests to other hosts').toEqual([]);
    },
  );
});
