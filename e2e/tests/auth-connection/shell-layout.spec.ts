import { expect, test } from '../../fixtures/auth-connection';
import { LayoutProbe } from '../../pages/auth-connection/layout';
import { HomePage } from '../../pages/smoke/home.page';

/**
 * @feature App shell layout (UX issue 1: mobile layout; IR-25, NFR-505, NFR-502)
 * At 360, 390 and 412 px wide, at 200 % text and on the desktop the shell screens must not scroll sideways, clip
 * text, leave the viewport or hold controls smaller than 44 px. The probe lists every offender by name.
 * No screenshot baselines here (the visual package owns them).
 *
 * States that need no outage are reached through the app's own code paths: pre-seeded browser storage (the
 * "signed out" flag, the "already reloaded" guard, the last seen version), the server's version endpoint answered
 * with another version (a faster additional route than a real restart, which version-mismatch.spec.ts does), and
 * a refused WebSocket for "Home Assistant unreachable" with a cached snapshot (the real outage is in
 * connection-states.spec.ts and offline-start.spec.ts).
 */
test.describe('App shell layout', { tag: '@e2e' }, () => {
  /**
   * @scenario The signed-out screen
   * @given the user signed out (or was signed out) in this tab
   * @when the screen is shown
   * @then heading, Sign in and both hints fit the viewport without sideways scrolling
   */
  test('Signed-out screen fits the viewport (AUTH-03, AUTH-04, NFR-505, IR-25)', { tag: '@critical' }, async ({ page, pages }) => {
    await page.addInitScript(() => window.sessionStorage.setItem('heatwise.noAutoLogin', '1'));
    await page.goto('/heatwise/');
    const { signedOut } = pages(page);
    await expect(signedOut.heading).toBeVisible();
    await expect(signedOut.signInButton).toBeInViewport();
    await expect(signedOut.stableConnectionHint).toBeVisible();
    await expect(signedOut.breakGlassHint).toBeVisible();
    expect(await new LayoutProbe(page).problems()).toEqual([]);
  });

  /**
   * @scenario Not found and administrators-only pages
   * @given a signed-in non-admin
   * @when they open an unknown route and an admin route
   * @then both pages and their Back to Home link fit and the link is a 44 px target
   */
  test('Not-found and administrators-only pages fit the viewport (NAV-01, NAV-03, NFR-505, NFR-502)', { tag: '@critical' }, async ({ userPage, pages }) => {
    const { errors } = pages(userPage);
    const probe = new LayoutProbe(userPage);
    await errors.open('no/such/page');
    await expect(errors.notFoundHeading).toBeVisible();
    await expect(errors.backToHome).toBeInViewport();
    expect(await probe.problems()).toEqual([]);

    await errors.open('settings/backup');
    await expect(errors.noAccessHeading).toBeVisible();
    await expect(errors.backToHome).toBeInViewport();
    expect(await probe.problems()).toEqual([]);
  });

  /**
   * @scenario Version banners
   * @given the server's version endpoint reports a newer, then an older, integration and the forced-update attempt was used up
   * @when the app starts
   * @then "Reload to update" (with its Reload button) and the long "Restart Home Assistant…" text wrap inside the viewport
   */
  test('Version-mismatch banners wrap inside the viewport (11 skew, SW-10, NFR-505, IR-25)', { tag: '@critical' }, async ({ signInAs, pages }) => {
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
      const { connection } = pages(page);
      await expect(connection.shell.banner(banner)).toBeVisible();
      if (banner === 'Reload to update') await expect(connection.reloadButton).toBeInViewport();
      expect(await new LayoutProbe(page).problems({ scope: connection.bannerSlot }), banner).toEqual([]);
    }
  });

  /**
   * @scenario Home Assistant unreachable with cached values
   * @given an admin whose snapshot is cached and whose WebSocket can no longer connect
   * @when the app reloads
   * @then the banner (text, Last updated, Retry) and the dimmed tiles fit the viewport and Retry is reachable
   */
  test('Unreachable banner with cached rooms fits the viewport (FR-524, ST-03, NFR-505, IR-25)', { tag: '@critical' }, async ({ adminPage, pages }) => {
    const { connection, storage } = pages(adminPage);
    const home = await new HomePage(adminPage).goto();
    await home.shell.waitUntilConnected();
    await expect.poll(() => storage.snapshotRecordCount()).toBe(1);

    await adminPage.routeWebSocket(/\/api\/websocket/, (ws) => ws.close());
    await adminPage.reload();
    await expect(connection.shell.unreachableBanner).toBeVisible();
    await expect(connection.lastUpdated(connection.shell.unreachableBanner)).toBeVisible();
    await expect(connection.retryButton).toBeInViewport();
    await expect(home.roomTiles).toHaveCount(3);
    // The banner is the shell's; the dimmed screen below is checked for sideways overflow only (its own package owns its controls).
    expect(await new LayoutProbe(adminPage).problems({ scope: connection.bannerSlot })).toEqual([]);
  });

  /**
   * @scenario Toasts
   * @given a page that was updated (last seen version differs) and a worker that took over
   * @when the app shows "Updated to 1.0.0" and "Heatwise was updated · Reload"
   * @then the toast host fits the viewport and its Reload and Dismiss buttons are 44 px targets
   */
  test('Update toasts fit the viewport (SW-09, NFR-505, NFR-502)', { tag: '@edge' }, async ({ adminPage, pages }) => {
    const { connection } = pages(adminPage);
    await adminPage.addInitScript(() => window.localStorage.setItem('heating.lastVersion', '0.9.0'));
    await adminPage.goto('/heatwise/');
    await expect(connection.shell.toast('Updated to 1.0.0')).toBeVisible();
    // The page's own controllerchange handler produces the second toast.
    await adminPage.evaluate(() => navigator.serviceWorker.dispatchEvent(new Event('controllerchange')));
    await expect(connection.shell.toast('Heatwise was updated')).toBeVisible();
    expect(await new LayoutProbe(adminPage).problems({ scope: connection.toastHost })).toEqual([]);
  });

  /**
   * @scenario The sign-out confirmation
   * @given the General settings screen
   * @when the user presses Sign out
   * @then the confirmation dialog fits the viewport and both buttons are reachable 44 px targets
   */
  test('Sign-out confirmation dialog fits the viewport (IR-11, NFR-505, NFR-502)', { tag: '@edge' }, async ({ adminPage, pages }) => {
    const { settings } = pages(adminPage);
    await settings.goto();
    await settings.signOutButton.click();
    await expect(settings.signOutDialog).toBeVisible();
    // At 200 % text the dialog is taller than the phone: it scrolls inside itself (overflow: auto), so both
    // buttons must be reachable by scrolling the dialog, never cut off.
    await settings.signOutConfirm.scrollIntoViewIfNeeded();
    await expect(settings.signOutConfirm).toBeInViewport();
    await settings.signOutCancel.scrollIntoViewIfNeeded();
    await expect(settings.signOutCancel).toBeInViewport();
    expect(await new LayoutProbe(adminPage).problems({ scope: settings.signOutDialog })).toEqual([]);
    await settings.signOutCancel.click();
  });
});
