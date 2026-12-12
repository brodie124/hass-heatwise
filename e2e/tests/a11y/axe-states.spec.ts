import { expect, test } from '../../fixtures/a11y';
import { SignedOutPage } from '../../pages/auth-connection/signed-out.page';
import { HomeScreen } from '../../pages/home-room/home.page';
import { installWsTap } from '../../pages/home-room/ws-tap';
import { ImportAreasSheet } from '../../pages/settings-rooms-backup/rooms.page';
import { SetupStatesPage } from '../../pages/settings-rooms-backup/setup.page';

/**
 * @feature axe-core over the states around the screens (IR-19, IR-21, IR-23, NFR-501, NFR-503, NFR-504)
 * Signed out, error pages, connection banners, empty and not-set-up states, toasts. WCAG A and AA plus best practices, nothing
 * disabled, light and dark and every viewport through the projects.
 */
test.describe('axe on states', { tag: '@e2e' }, () => {
  /**
   * @scenario Signed-out screen
   * @given a browser without tokens that was asked not to start the login on its own
   * @then axe finds no violation
   */
  test('Signed-out screen (AUTH-03, IR-19, NFR-501, NFR-503)', { tag: '@critical' }, async ({ page, probe }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('heatwise.noAutoLogin', '1'));
    await page.goto('/heatwise/');
    await expect(new SignedOutPage(page).heading).toBeVisible();
    await probe(page).expectAxeClean();
  });

  test('Error pages: not found, administrators only, room gone (NAV-01, NAV-02, NAV-03, IR-19, NFR-501)', { tag: '@critical' }, async ({ userPage, pages, probe }) => {
    const { errors } = pages(userPage);
    await errors.open('no/such/page');
    await expect(errors.notFoundHeading).toBeVisible();
    await probe(userPage).expectAxeClean();

    await errors.open('settings/backup');
    await expect(errors.noAccessHeading).toBeVisible();
    await probe(userPage).expectAxeClean();

    await errors.open('room/00000000-0000-4000-8000-000000000000');
    await expect(errors.roomGoneHeading).toBeVisible();
    await probe(userPage).expectAxeClean();
  });

  /**
   * @scenario Connection banners
   * @given the app is open with a cached snapshot
   * @when the WebSocket is cut (Reconnecting) and later refused on reload (Unreachable, dimmed cached values)
   * @then axe finds no violation with the banner and the dimmed screen
   */
  test('Banners: Reconnecting, then Unreachable with dimmed cached rooms (ST-01, ST-02, ST-03, IR-08, IR-19, NFR-501)', { tag: '@critical' }, async ({ adminPage, pages, probe }) => {
    const { connection, storage } = pages(adminPage);
    const tap = await installWsTap(adminPage);
    const home = await new HomeScreen(adminPage).goto();
    await home.shell.waitUntilConnected();
    await expect.poll(() => storage.snapshotRecordCount()).toBe(1);

    await tap.dropConnection();
    await expect(connection.shell.reconnectingBanner.or(connection.shell.unreachableBanner)).toBeVisible({ timeout: 30_000 });
    await probe(adminPage).expectAxeClean();

    // every reconnect is still refused by the tap: the reload ends Unreachable, with the cached rooms dimmed
    await adminPage.reload();
    await expect(connection.shell.unreachableBanner).toBeVisible();
    await expect(home.roomTiles).toHaveCount(3);
    await probe(adminPage).expectAxeClean();
  });

  test('Banners: "Reload to update" and "Restart Home Assistant to finish updating" (11 skew, SW-10, IR-19, NFR-501)', { tag: '@edge' }, async ({ signInAs, pages, probe }) => {
    for (const [reported, banner] of [
      ['1.0.1', 'Reload to update'],
      ['0.9.0', 'Restart Home Assistant to finish updating Heatwise'],
    ] as const) {
      const page = await signInAs('admin');
      await page.addInitScript((version) => window.sessionStorage.setItem('heatwise.reloadedFor', version), reported);
      await page.route('**/api/heatwise/version', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'cache-control': 'no-store' },
          body: JSON.stringify({ integration_version: reported, api_version: 1, min_client_api_version: 1 }),
        }),
      );
      await page.goto('/heatwise/');
      await expect(pages(page).connection.shell.banner(banner)).toBeVisible();
      await probe(page).expectAxeClean();
    }
  });

  test('Banner: Stale ("Updating…") after a long time in the background while Home Assistant is silent (ST-04, IR-19, NFR-501)', { tag: '@edge' }, async ({ adminPage, pages, probe, freezer }) => {
    test.setTimeout(180_000);
    const { connection } = pages(adminPage);
    await connection.installLifecycleControl();
    const home = await new HomeScreen(adminPage).goto();
    await home.shell.waitUntilConnected();
    await freezer.pause();
    await connection.backgroundFor(61_000);
    await expect(connection.shell.staleBanner).toBeVisible();
    await probe(adminPage).expectAxeClean();
    await freezer.unpause();
    await expect(connection.shell.staleBanner).toBeHidden({ timeout: 60_000 });
  });

  /**
   * @scenario Empty states
   * @given every room deleted
   * @then the setup prompts of an admin and of a non-admin, and the import sheet, pass axe
   */
  test('No rooms: admin and non-admin prompts and the import-from-areas sheet (FR-528, IR-13, IR-19, NFR-501)', { tag: '@critical' }, async ({ adminPage, userPage, ha, world, probe }) => {
    for (const room of await world.activeRooms()) await ha.ws.heatwise('rooms/delete', { room_id: room.id });
    const user = new SetupStatesPage(userPage);
    await user.goto();
    await expect(user.noRoomsUser).toBeVisible();
    await probe(userPage).expectAxeClean();

    const admin = new SetupStatesPage(adminPage);
    await admin.goto();
    await expect(admin.noRoomsAdmin).toBeVisible();
    await probe(adminPage).expectAxeClean();
    await admin.importFromAreas.click();
    const sheet = new ImportAreasSheet(adminPage);
    await expect(sheet.root).toBeVisible();
    await probe(adminPage).expectAxeClean();
  });

  test('Heatwise not loaded: the starting screen for a known non-admin and the setup screen for an admin (FR-528, IR-19, NFR-501)', { tag: '@critical' }, async ({ adminPage, userPage, ha, world, probe }) => {
    const states = new SetupStatesPage(userPage);
    await states.goto();
    await expect(states.roomList).toBeVisible();
    const entryId = await world.heatwiseEntryId();
    await ha.ws.send('config_entries/disable', { entry_id: entryId, disabled_by: 'user' });
    try {
      await states.hideConfigEntries();
      await userPage.reload();
      // A non-admin cannot read the config entry, but this browser saw Heatwise load: the calm starting screen.
      await expect(states.starting).toBeVisible();
      await probe(userPage).expectAxeClean();

      await new SetupStatesPage(adminPage).goto();
      await expect(new SetupStatesPage(adminPage).notSetUp).toBeVisible();
      await probe(adminPage).expectAxeClean();
    } finally {
      await ha.ws.send('config_entries/disable', { entry_id: entryId, disabled_by: null });
    }
    await expect(states.roomList).toBeVisible({ timeout: 60_000 });
  });

  /**
   * @scenario Toasts
   * @given a page that was updated and a worker that took over
   * @then the toasts with their Reload and Dismiss buttons pass axe
   */
  test('Toasts: "Updated to 1.0.0" and "Heatwise was updated" with Reload (SW-09, IR-21, IR-19, NFR-501)', { tag: '@edge' }, async ({ adminPage, pages, probe }) => {
    const { connection } = pages(adminPage);
    await adminPage.addInitScript(() => window.localStorage.setItem('heating.lastVersion', '0.9.0'));
    await adminPage.goto('/heatwise/');
    await expect(connection.shell.toast('Updated to 1.0.0')).toBeVisible();
    await adminPage.evaluate(() => navigator.serviceWorker.dispatchEvent(new Event('controllerchange')));
    await expect(connection.shell.toast('Heatwise was updated')).toBeVisible();
    await probe(adminPage).expectAxeClean();
  });
});
