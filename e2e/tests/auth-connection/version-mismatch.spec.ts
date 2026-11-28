import { expect, test } from '../../fixtures/auth-connection';
import { HomePage } from '../../pages/smoke/home.page';

/** The built UI embeds this version (frontend/src/app/core/version.ts, equal to the integration's, 11). */
const UI_VERSION = '1.0.0';

/**
 * Real version skew: the integration version of the RUNTIME COPY is edited and Home Assistant restarted, so
 * /api/heatwise/version and the server-side guard (`ui_version_mismatch`) really report another version. The
 * restart makes these tests slow and viewport independent: desktop-light and m360-light only.
 */
const LIMITED_PROJECTS = ['desktop-light', 'm360-light'];

test.describe('Version mismatch (UI cache updates, 11)', { tag: '@e2e' }, () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(
      !LIMITED_PROJECTS.includes(testInfo.project.name),
      'Restarts the shared Home Assistant with another integration version (slow, viewport independent): desktop-light and m360-light only',
    );
  });

  /**
   * @scenario The UI is older than the restarted integration (a stale cached UI)
   * @given a connected admin whose UI is 1.0.0
   * @when Home Assistant restarts as integration 1.0.1 (the UI files on disk are unchanged)
   * @then the app shows "Updating Heatwise…", then "Reload to update" with a Reload button, read-only, and does not reload in a loop
   * @when a new service worker is available (a rebuilt UI) and the user presses Reload
   * @then the app updates its worker and reloads at most once more, then keeps the banner (loop guard)
   * @and a UI that believes the versions are equal is still refused by the server guard (ui_version_mismatch)
   */
  test(
    'UI older than the integration: forced update attempt, Reload to update banner, read-only and a single reload (11 rules 5-7, SW-10, FR-814, FR-815, FR-526)',
    { tag: '@critical' },
    async ({ adminPage, pages, container, guard, runtime, signInAs, sw }) => {
      test.setTimeout(480_000);
      const { connection } = pages(adminPage);
      let loads = 0;
      adminPage.on('load', () => {
        loads += 1; // real document loads only (in-app routing does not fire `load`)
      });
      const home = await new HomePage(adminPage).goto();
      // A page controlled by the worker, like a returning user's: the forced update then has a real worker to ask.
      await sw(adminPage).reloadUntilControlled();
      const room = await home.openRoom('Study');
      await expect(room.dial).not.toHaveAttribute('aria-disabled', 'true');
      loads = 0;

      guard.setIntegrationVersion('1.0.1');
      const restarting = container.restart();

      await test.step('When HA restarts with the newer integration, the app tries to update first (SW-10)', async () => {
        await expect(connection.shell.banner('Updating Heatwise…')).toBeVisible({ timeout: 150_000 });
        await restarting;
      });

      await test.step('Then, with no newer bundle to fetch, "Reload to update" shows and the UI is read-only (11 rule 5)', async () => {
        await expect(connection.shell.banner('Reload to update')).toBeVisible({ timeout: 30_000 });
        await expect(connection.reloadButton).toBeVisible();
        await expect(room.dial).toHaveAttribute('aria-disabled', 'true');
        expect(loads, 'a mismatch with nothing to fetch does not reload').toBe(0);
      });

      await test.step('And the version endpoint really reports the newer integration', async () => {
        const body = await adminPage.evaluate(async () => (await fetch('/api/heatwise/version', { cache: 'no-store' })).json() as Promise<{ integration_version: string }>);
        expect(body.integration_version).toBe('1.0.1');
      });

      await test.step('When a new worker is available and the user presses Reload, at most one more automatic reload happens (SW-10 loop guard, 11 rule 6)', async () => {
        guard.remember('sw.js');
        runtime.bumpServiceWorker('e2e-new');
        loads = 0;
        await connection.reloadButton.click();
        await expect(connection.shell.banner('Reload to update')).toBeVisible({ timeout: 60_000 });
        const settled = loads;
        expect(settled, 'the button reload plus at most one forced-update reload').toBeLessThanOrEqual(2);
        // A loop would keep counting: wait longer than the forced-update window and compare.
        await expect(connection.shell.banner('Reload to update')).toBeVisible();
        await connection.observeFor(12_000);
        expect(loads, 'no reload loop').toBe(settled);
        const flag = await adminPage.evaluate(() => sessionStorage.getItem('heatwise.reloadedFor'));
        expect(flag, 'reload remembered per integration version').toBe('1.0.1');
      });

      await test.step('And the server guard refuses a UI that was told the versions are equal (11 rule 7, 04 UI version guard)', async () => {
        const fresh = await signInAs('admin');
        await fresh.route('**/api/heatwise/version', (route) =>
          route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: { 'cache-control': 'no-store' },
            body: JSON.stringify({ integration_version: UI_VERSION, api_version: 1, min_client_api_version: 1 }),
          }),
        );
        await fresh.goto('/heatwise/');
        const view = pages(fresh).connection;
        await expect(view.shell.banner(/Reload to update|Updating Heatwise…/)).toBeVisible({ timeout: 60_000 });
        await expect(view.shell.banner('Reload to update')).toBeVisible({ timeout: 60_000 });
        // The subscription was refused by the server: no room data reached the UI.
        await expect(new HomePage(fresh).roomTiles).toHaveCount(0);
      });
    },
  );

  /**
   * @scenario The UI is newer than the running integration (update installed, restart pending)
   * @given a connected admin whose UI is 1.0.0
   * @when Home Assistant restarts as integration 0.9.0
   * @then the app tries to update, then shows "Restart Home Assistant to finish updating Heatwise", read-only, without a reload loop
   */
  test(
    'UI newer than the integration: Restart Home Assistant banner, read-only, no reload loop (11 skew before restart, OQ-023, SW-10, FR-814, FR-526)',
    { tag: '@critical' },
    async ({ adminPage, pages, container, guard, sw }) => {
      test.setTimeout(360_000);
      const { connection } = pages(adminPage);
      let loads = 0;
      adminPage.on('load', () => {
        loads += 1; // real document loads only (in-app routing does not fire `load`)
      });
      const home = await new HomePage(adminPage).goto();
      await sw(adminPage).reloadUntilControlled();
      const room = await home.openRoom('Study');
      loads = 0;

      guard.setIntegrationVersion('0.9.0');
      const restarting = container.restart();
      await expect(connection.shell.banner('Updating Heatwise…')).toBeVisible({ timeout: 150_000 });
      await restarting;

      await expect(connection.shell.banner('Restart Home Assistant to finish updating Heatwise')).toBeVisible({ timeout: 30_000 });
      await expect(connection.shell.banner('Reload to update')).toHaveCount(0);
      await expect(room.dial).toHaveAttribute('aria-disabled', 'true');
      await connection.observeFor(12_000);
      expect(loads, 'skew before restart never reloads').toBe(0);
    },
  );
});
