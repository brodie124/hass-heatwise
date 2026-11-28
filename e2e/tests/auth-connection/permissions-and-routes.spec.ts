import { HaWsError } from '../../lib/ha-ws';
import { expect, test } from '../../fixtures/auth-connection';
import { HomePage } from '../../pages/smoke/home.page';

const ADMIN_ROUTES = [
  'settings/defaults',
  'settings/lease',
  'settings/rooms',
  'settings/rooms/new',
  'settings/backup',
] as const;

/**
 * @feature Roles and routes
 * Non-admins get control only (IR-13); admin-only pages say so instead of redirecting (NAV-03); unknown routes and
 * rooms are explained (NAV-01, NAV-02); the server is the enforcement point (IR-14, NFR-011).
 */
test.describe('Roles and routes', { tag: '@e2e' }, () => {
  /**
   * @scenario A non-admin sees no admin-only entries in Settings
   * @given a signed-in Home Assistant user who is not an administrator
   * @when they open Settings
   * @then the admin sections (rooms, defaults, lease, backup) are hidden and a note explains it
   */
  test(
    'Non-admin Settings hide the admin-only entries (IR-13, FR-521, FR-529)',
    { tag: '@critical' },
    async ({ userPage, adminPage }) => {
      await userPage.goto('/heatwise/settings');
      await expect(userPage.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
      await expect(userPage.getByText('More settings are available to Home Assistant administrators.')).toBeVisible();
      for (const entry of ['Manage rooms', 'Defaults (frost, boost, override)', 'Backup (export / import)']) {
        await expect(userPage.getByText(entry)).toHaveCount(0);
      }

      await test.step('Control: the admin sees them (so the hiding is role based)', async () => {
        await adminPage.goto('/heatwise/settings');
        // attached, not visible: at 200 % text the Settings rows are squeezed by the list-row kit (OBS-P3-03), which
        // is the settings package's layout check, not a role check.
        await expect(adminPage.getByText('Manage rooms')).toBeAttached();
        await expect(adminPage.getByText('Backup (export / import)')).toBeAttached();
      });
    },
  );

  /**
   * @scenario A non-admin opens an admin route directly
   * @given a signed-in non-admin
   * @when they open each admin URL
   * @then the page says only administrators can open it, with a link to Home, and nothing redirects silently
   */
  for (const route of ADMIN_ROUTES) {
    test(
      `Non-admin opening /${route} sees the administrators-only page (NAV-03, IR-13, FR-534)`,
      { tag: '@critical' },
      async ({ userPage, pages }) => {
        const { errors } = pages(userPage);
        await errors.open(route);
        await expect(errors.noAccessHeading).toBeVisible();
        await expect(errors.noAccessReason).toBeVisible();
        await expect(errors.noAccessMessage).toBeVisible();
        expect(new URL(userPage.url()).pathname, 'no silent redirect').toBe('/heatwise/no-access');
        await errors.backToHome.click();
        await new HomePage(userPage).waitUntilReady();
        expect(new URL(userPage.url()).pathname).toBe('/heatwise/');
      },
    );
  }

  /**
   * @scenario The server refuses admin commands from a non-admin
   * @given a non-admin session
   * @when it sends heatwise/settings/set (admin tier)
   * @then Home Assistant answers `unauthorized` (the UI hiding is not the enforcement)
   */
  test(
    'The server rejects an admin command from a non-admin with unauthorized (IR-14, NFR-011)',
    { tag: '@edge' },
    async ({ ha }) => {
      const user = await ha.as('user');
      const error = await user.ws.heatwise('settings/set', { general: {} }).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(HaWsError);
      expect((error as HaWsError).code).toBe('unauthorized');
    },
  );

  /**
   * @scenario Unknown routes are explained
   * @given a signed-in admin
   * @when they open an unknown URL
   * @then "Page not found" is shown with a link to Home and the URL is unchanged
   */
  test('Unknown routes show Page not found with a link to Home (NAV-01, FR-534)', { tag: '@critical' }, async ({ adminPage, pages }) => {
    const { errors } = pages(adminPage);
    await errors.open('no/such/page');
    await expect(errors.notFoundHeading).toBeVisible();
    expect(new URL(adminPage.url()).pathname, 'no silent redirect').toBe('/heatwise/no/such/page');
    await errors.backToHome.click();
    await new HomePage(adminPage).waitUntilReady();
  });

  /**
   * @scenario An unknown room UUID is explained
   * @given a signed-in admin
   * @when they open /heatwise/room/<unknown uuid>
   * @then "This room no longer exists" is shown with a link to Home
   */
  test('An unknown room UUID says the room no longer exists (NAV-02, FR-534)', { tag: '@edge' }, async ({ adminPage, pages }) => {
    const { errors } = pages(adminPage);
    await errors.open('room/00000000-0000-4000-8000-000000000000');
    await expect(errors.roomGoneHeading).toBeVisible();
    await expect(errors.backToHome).toBeVisible();
  });

  /**
   * @scenario A non-admin controls a room; a read-only user sees "View only" with disabled controls
   * @given the Study room
   * @when a non-admin and an HA read-only user open it
   * @then the non-admin's dial is enabled and the read-only user's is disabled with "View only"
   */
  test(
    'Non-admins can control a room and read-only users see View only with disabled controls (IR-13, FR-529)',
    { tag: '@critical' },
    async ({ userPage, readonlyPage }) => {
      const userRoom = await new HomePage(userPage).goto().then((home) => home.openRoom('Study'));
      await expect(userRoom.dial).not.toHaveAttribute('aria-disabled', 'true');
      await expect(userPage.getByText('View only')).toHaveCount(0);

      const readonlyRoom = await new HomePage(readonlyPage).goto().then((home) => home.openRoom('Study'));
      await expect(readonlyPage.getByText('View only')).toBeVisible();
      await expect(readonlyRoom.dial).toHaveAttribute('aria-disabled', 'true');
    },
  );
});
