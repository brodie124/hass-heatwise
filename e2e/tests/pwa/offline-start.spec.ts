import { expect, test } from '../../fixtures/auth-connection';
import { OfflineStart } from '../../pages/pwa/offline-start.page';
import { HomePage } from '../../pages/smoke/home.page';

/**
 * Stops the real Home Assistant (slow, viewport independent): desktop-light and m360-light only. The same
 * Unreachable-with-cache layout is checked in every project by shell-layout.spec.ts.
 */
const LIMITED_PROJECTS = ['desktop-light', 'm360-light'];

test.describe('Offline start (SW-11, NFR-510)', { tag: '@e2e' }, () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(
      !LIMITED_PROJECTS.includes(testInfo.project.name),
      'Stops the shared Home Assistant (slow, viewport independent): desktop-light and m360-light only',
    );
  });

  /**
   * @scenario The app starts from its cache while Home Assistant is down
   * @given a signed-in admin whose browser has the worker controlling the app and a cached snapshot
   * @when Home Assistant is stopped and the app is reloaded
   * @then the shell starts from the worker and shows the cached rooms with "Home Assistant unreachable" in under 2 s
   * @and the values are read-only (a room's dial is disabled), deep links start too, and the user is still signed in
   * @when Home Assistant is started again
   * @then the app recovers by itself
   */
  test(
    'With HA stopped the cached shell starts in under 2 s (fast failure) or after the 4 s navigation timeout (black hole) and shows last-known values read-only (SW-11, SW-04, NFR-510, FR-524, FR-525, 11 rule 8, ST-01)',
    { tag: '@critical' },
    async ({ adminPage, pages, sw, container }, testInfo) => {
      test.setTimeout(300_000);
      const { storage, connection } = pages(adminPage);
      const offline = new OfflineStart(adminPage);
      await offline.installProbe();

      const home = await new HomePage(adminPage).goto();
      await home.shell.waitUntilConnected();
      await sw(adminPage).reloadUntilControlled();
      await home.shell.waitUntilConnected();
      await expect.poll(() => storage.snapshotRecordCount(), { message: 'snapshot cached' }).toBe(1);
      const tilesBefore = await home.roomTiles.count();
      expect(tilesBefore).toBe(3);

      await container.stop();

      await test.step('When HA is down and the network black-holes, the worker falls back to the shell no later than its 4 s navigation timeout plus start-up (SW-04)', async () => {
        // In container mode the stopped HA does not answer at all (no refusal), like a powered-off host on a LAN:
        // the worker waits for its navigation timeout (SW-04: network first, 4 s) before it serves the cached shell.
        // Natively the connection is refused at once and the same step takes milliseconds.
        const startedAt = Date.now();
        await adminPage.reload();
        await expect(home.roomTiles).toHaveCount(tilesBefore);
        const wallClockMs = Date.now() - startedAt;
        const times = await offline.times(60_000);
        testInfo.annotations.push({ type: 'offline-start-black-hole', description: JSON.stringify({ ...times, wallClockMs }) });
        console.log(`[offline-start] ${testInfo.project.name} (HA stopped, not answering or refusing): cached tiles after ${times.tilesMs?.toFixed(0)} ms, Unreachable banner after ${times.bannerMs?.toFixed(0)} ms, wall clock to tiles ${wallClockMs} ms`);
        expect(times.tilesMs, 'cached room tiles').not.toBeNull();
        expect(times.tilesMs!, 'SW-04 navigation timeout 4 s + start-up').toBeLessThan(6000);
      });

      await test.step('When the app is reloaded with the connection failing at once, it starts from the worker in under 2 s (SW-11, NFR-510)', async () => {
        // Real Home Assistant is still stopped; the browser context is also offline, so the worker's network fetch
        // fails immediately instead of timing out. This is the "no network" start of SW-11.
        await adminPage.context().setOffline(true);
        const startedAt = Date.now();
        await adminPage.reload();
        await expect(connection.shell.unreachableBanner).toBeVisible();
        const wallClockMs = Date.now() - startedAt;
        const times = await offline.times();
        testInfo.annotations.push({ type: 'offline-start-ms', description: JSON.stringify({ ...times, wallClockMs }) });
        console.log(`[offline-start] ${testInfo.project.name} (HA stopped, fast failure): unreachable banner after ${times.bannerMs?.toFixed(0)} ms, cached tiles after ${times.tilesMs?.toFixed(0)} ms (read at ${times.readAtMs.toFixed(0)} ms), wall clock reload to visible banner ${wallClockMs} ms`);
        expect(wallClockMs, 'reload until the banner is visible, measured by the runner').toBeLessThan(2000);
        expect(times.bannerMs, 'Unreachable banner').toBeLessThan(2000);
        expect(times.tilesMs, 'cached room tiles').not.toBeNull();
        expect(times.tilesMs!, 'cached room tiles').toBeLessThan(2000);
      });

      await test.step('Then last-known values are shown read-only behind the unreachable banner (FR-524, ST-03)', async () => {
        await expect(connection.shell.unreachableBanner).toBeVisible();
        await expect(connection.lastUpdated(connection.shell.unreachableBanner)).toBeVisible();
        await expect(home.roomTiles).toHaveCount(tilesBefore);
        await connection.expectDimmed(true);
        const room = await home.openRoom('Study');
        await expect(room.dial).toHaveAttribute('aria-disabled', 'true');
        expect(await storage.tokenShape(), 'still signed in (ST-01)').toMatchObject({ present: true, hasRefreshToken: true });
      });

      await test.step('And a deep link also starts from the cached shell', async () => {
        await adminPage.goto('/heatwise/settings/general');
        await expect(connection.shell.heading).toHaveText('General');
        await expect(connection.shell.unreachableBanner).toBeVisible();
      });

      await test.step('When Home Assistant is back the app recovers without signing in again', async () => {
        await adminPage.context().setOffline(false);
        await container.start();
        await expect(connection.shell.unreachableBanner).toBeHidden({ timeout: 120_000 });
        await connection.shell.waitUntilConnected();
        await adminPage.goto('/heatwise/');
        await expect(home.roomTiles).toHaveCount(3);
      });
    },
  );
});
