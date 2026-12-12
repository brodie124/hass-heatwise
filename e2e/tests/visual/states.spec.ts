import { expect, test } from '../../fixtures/visual';
import { SignedOutPage } from '../../pages/auth-connection/signed-out.page';
import { HomeScreen } from '../../pages/home-room/home.page';
import { RoomScreen } from '../../pages/home-room/room.page';
import { ImportAreasSheet } from '../../pages/settings-rooms-backup/rooms.page';
import { SetupStatesPage } from '../../pages/settings-rooms-backup/setup.page';

/**
 * @feature Visual baselines of the states around the screens (S-08, ST-01..ST-04, SW-09, SW-10, NAV-01..03, FR-524..529)
 * Signed out, error pages, empty and not-set-up states, connection and version banners, a toast and a confirm dialog. The
 * states are reached the way the shell-layout and accessibility specs reach them (storage flags, a refused WebSocket, an
 * answered version endpoint, a disabled config entry), not by waiting for real outages.
 */
test.describe('States', { tag: ['@e2e', '@visual', '@critical'] }, () => {
  /**
   * @scenario The signed-out screen
   * @given a browser that was asked not to start the login on its own
   * @then the signed-out screen matches the baseline
   */
  test('Signed out (AUTH-03, AUTH-04, FR-507)', async ({ page, look }) => {
    await page.clock.setFixedTime(new Date('2026-01-14T12:00:00Z'));
    await page.addInitScript(() => window.sessionStorage.setItem('heatwise.noAutoLogin', '1'));
    await page.goto('/heatwise/');
    await expect(new SignedOutPage(page).heading).toBeVisible();
    await look.snap(page, 'signed-out');
  });

  /**
   * @scenario Pages that explain instead of redirecting
   * @given a signed-in non-admin
   * @when they open an unknown route, an admin route and a room that does not exist
   * @then each explanation matches its baseline
   */
  test('Not found, administrators only, room gone (NAV-01, NAV-02, NAV-03, FR-534)', async ({ shotPage, pages, look }) => {
    const page = await shotPage('user');
    const { errors } = pages(page);
    await errors.open('no/such/page');
    await expect(errors.notFoundHeading).toBeVisible();
    await look.snap(page, 'not-found');
    await errors.open('settings/backup');
    await expect(errors.noAccessHeading).toBeVisible();
    await look.snap(page, 'administrators-only');
    await errors.open('room/00000000-0000-4000-8000-000000000000');
    await expect(errors.roomGoneHeading).toBeVisible();
    await look.snap(page, 'room-gone');
  });

  /**
   * @scenario A read-only Home Assistant user
   * @given the read-only user opens a room
   * @then the disabled dial and the "View only" hint match the baseline
   */
  test('View only: a read-only user sees disabled controls (FR-529, IR-08)', async ({ shotPage, look, ids }) => {
    const page = await shotPage('readonly');
    await new RoomScreen(page, 'Study', ids.Study).goto();
    await expect(page.getByText('View only').first()).toBeVisible();
    await look.snap(page, 'view-only-room');
  });

  /**
   * @scenario No rooms yet
   * @given every room was deleted
   * @then the setup prompt of an admin, the import sheet and the prompt of a non-admin match their baselines
   */
  test('No rooms: admin prompt, import from areas sheet, non-admin prompt (S-08, FR-528, FR-522)', async ({
    shotPage,
    ha,
    world,
    look,
  }) => {
    const deleted = await world.activeRooms();
    for (const room of deleted) await ha.ws.heatwise('rooms/delete', { room_id: room.id });
    try {
      const user = await shotPage('user');
      const userStates = new SetupStatesPage(user);
      await userStates.goto();
      await expect(userStates.noRoomsUser).toBeVisible();
      await look.snap(user, 'no-rooms-user');

      const admin = await shotPage('admin');
      const states = new SetupStatesPage(admin);
      await states.goto();
      await expect(states.noRoomsAdmin).toBeVisible();
      await look.snap(admin, 'no-rooms-admin');
      await states.importFromAreas.click();
      const sheet = new ImportAreasSheet(admin);
      await expect(sheet.root).toBeVisible();
      await look.snap(admin, 'no-rooms-import-sheet');
    } finally {
      for (const room of deleted) await ha.ws.heatwise('rooms/restore', { room_id: room.id });
    }
  });

  /**
   * @scenario Heatwise is not set up
   * @given the Heatwise config entry is disabled
   * @then the "not set up" screen of an admin and the "starting" screen of a non-admin who used the app before
   *       (no config entry access, seen-before flag within the grace period) match their baselines
   */
  test('Not set up (admin) and starting (non-admin) screens (S-08, FR-528)', async ({ shotPage, ha, world, look }) => {
    const user = await shotPage('user');
    const states = new SetupStatesPage(user);
    await states.goto();
    await expect(states.roomList).toBeVisible();
    const entryId = await world.heatwiseEntryId();
    await ha.ws.send('config_entries/disable', { entry_id: entryId, disabled_by: 'user' });
    try {
      await states.hideConfigEntries();
      await user.reload();
      await expect(states.starting).toBeVisible();
      await look.snap(user, 'starting-user');
      const admin = await shotPage('admin');
      const adminStates = new SetupStatesPage(admin);
      await adminStates.goto();
      await expect(adminStates.notSetUp).toBeVisible();
      await look.snap(admin, 'not-set-up-admin');
    } finally {
      await ha.ws.send('config_entries/disable', { entry_id: entryId, disabled_by: null });
    }
    await expect(states.roomList).toBeVisible({ timeout: 60_000 });
  });

  /**
   * @scenario Home Assistant unreachable with cached values
   * @given an admin whose snapshot is cached and whose WebSocket can no longer connect
   * @when the app reloads
   * @then the banner with "Last updated" and Retry above the dimmed tiles matches the baseline
   */
  test('Offline: "Home Assistant unreachable" banner over dimmed cached rooms (FR-524, ST-03, IR-08)', async ({
    shotPage,
    pages,
    look,
  }) => {
    const page = await shotPage();
    const { connection, storage } = pages(page);
    const home = await new HomeScreen(page).goto();
    await home.shell.waitUntilConnected();
    await expect.poll(() => storage.snapshotRecordCount()).toBe(1);
    await page.routeWebSocket(/\/api\/websocket/, (ws) => ws.close());
    await page.reload();
    await expect(connection.shell.unreachableBanner).toBeVisible();
    await expect(home.roomTiles).toHaveCount(3);
    await look.snap(page, 'offline-unreachable');
  });

  /**
   * @scenario Stale connection
   * @given the page was in the background for over a minute while Home Assistant is silent
   * @then the "Updating…" banner over the dimmed rooms matches the baseline
   */
  test('Stale: "Updating…" banner (FR-527, ST-04, IR-08)', async ({ adminPage, pages, freezer, look }) => {
    test.setTimeout(180_000);
    const { connection } = pages(adminPage);
    await connection.installLifecycleControl();
    const home = await new HomeScreen(adminPage).goto();
    await home.shell.waitUntilConnected();
    await freezer.pause();
    try {
      await connection.backgroundFor(61_000);
      await expect(connection.shell.staleBanner).toBeVisible();
      // The clock of this page is the lifecycle control's, so a "Last updated" time (if shown) is the run's: masked.
      await look.snapElement(adminPage, connection.bannerSlot, 'stale-banner', { mask: [adminPage.getByText(/^Last updated /)] });
    } finally {
      await freezer.unpause();
    }
    await expect(connection.shell.staleBanner).toBeHidden({ timeout: 60_000 });
  });

  /**
   * @scenario Version banners
   * @given the server reports a newer, then an older, integration than the UI
   * @then "Reload to update" and "Restart Home Assistant to finish updating Heatwise" match their baselines
   */
  test('Version banners: "Reload to update" and "Restart Home Assistant…" (11 skew, SW-10)', async ({ signInAs, pages, look }) => {
    for (const [reported, banner, name] of [
      ['1.0.1', 'Reload to update', 'banner-reload-to-update'],
      ['0.9.0', 'Restart Home Assistant to finish updating Heatwise', 'banner-restart-home-assistant'],
    ] as const) {
      const page = await signInAs('admin');
      await page.clock.setFixedTime(new Date('2026-01-14T12:00:00Z'));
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
      await look.snap(page, name);
    }
  });

  /**
   * @scenario Update toasts
   * @given a page that was updated and a worker that took over
   * @then the "Updated to 1.0.0" and "Heatwise was updated" toasts with Reload and Dismiss match the baseline
   */
  test('Toasts: "Updated to 1.0.0" and "Heatwise was updated" with Reload (SW-09, IR-21)', async ({ shotPage, pages, look }) => {
    const page = await shotPage();
    const { connection } = pages(page);
    await page.addInitScript(() => window.localStorage.setItem('heating.lastVersion', '0.9.0'));
    await page.goto('/heatwise/');
    await expect(connection.shell.toast('Updated to 1.0.0')).toBeVisible();
    await page.evaluate(() => navigator.serviceWorker.dispatchEvent(new Event('controllerchange')));
    await expect(connection.shell.toast('Heatwise was updated')).toBeVisible();
    await look.snap(page, 'toasts');
  });

  /**
   * @scenario A confirm dialog
   * @given the General settings screen
   * @when the user presses Sign out
   * @then the confirmation naming the consequence matches the baseline
   */
  test('Confirm dialog: Sign out (FR-517, IR-11, IR-22)', async ({ shotPage, pages, look }) => {
    const page = await shotPage();
    const { settings } = pages(page);
    await settings.goto();
    await settings.signOutButton.click();
    await expect(settings.signOutDialog).toBeVisible();
    await look.snap(page, 'confirm-sign-out');
  });
});
