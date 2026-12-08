import { expect, test } from '../../fixtures/settings-rooms-backup';
import { trackCommands } from '../../pages/settings-rooms-backup/commands';
import { expectCleanLayout } from '../../pages/settings-rooms-backup/layout';
import {
  GeneralPage,
  HouseholdDefaultsPage,
  LeaseSettingsPage,
  RoomSettingsPage,
  SettingsPage,
} from '../../pages/settings-rooms-backup/settings.page';

/**
 * @feature S-05 Settings (docs/05 § S-05, docs/04 § settings object)
 * The settings index, the general page, household defaults, the Tado manual-control timer and per-room override policy.
 * Every journey that saves asserts the server's own answer (`heatwise/settings/get`, `heatwise/rooms/get`).
 */
test.describe('S-05 Settings', { tag: '@e2e' }, () => {
  /**
   * @scenario The admin sees every MVP settings section and the new-thermostat badge
   * @given the seed home with two thermostats that belong to no area
   * @when the admin opens Settings
   * @then General, one row per room with its override policy, Manage rooms with a badge, the household rows
   *       and no Phase 2/3 rows are shown
   * @and nothing overflows at this viewport
   */
  test('Admin sees the MVP sections, the rooms with their policy and the dot badge (FR-521, FR-522, FR-113, FR-124, IR-13, IR-25)', { tag: '@critical' }, async ({ adminPage, world }) => {
    const settings = new SettingsPage(adminPage);
    await settings.goto();

    await expect(settings.section('General').getByRole('link')).toHaveCount(2);
    await expect(settings.row('Appearance')).toHaveText(/System/);
    await expect(settings.row('About')).toHaveText(/v?1\.0\.0/);

    const rooms = await world.activeRooms();
    await expect(settings.roomRows).toHaveCount(rooms.length);
    // A room without its own policy follows the household default (FR-218).
    for (const room of rooms)
      await expect(settings.row(room.name)).toHaveText(/Household default · Until next schedule change|Manual: next block/);

    // Two area-less thermostats are waiting: badge with the count and a labelled dot (04 § New-device detection).
    await expect(settings.manageRooms).toHaveText(/2 new thermostats/);
    await expect(settings.newThermostatDot).toBeVisible();

    await expect(settings.row('Defaults (frost, boost, override)')).toBeVisible();
    await expect(settings.row('Tado manual-control timer')).toHaveText(/Re-sends the same temperature/);
    await expect(settings.row('Backup (export / import)')).toBeVisible();
    // Presence (HA persons, ADR-021) is in the build and listed for admins; paired phones and the Tado fallback editor are not (design decision).
    await expect(settings.row('Presence')).toBeVisible();
    await expect(settings.row('Paired phones')).toHaveCount(0);
    await expectCleanLayout(adminPage, 'S-05 Settings index');

    // Design decision (MVP build): the Tado fallback editor of S-05b is hidden, so its route does not exist.
    await adminPage.goto(`/heatwise/settings/room/${rooms[0]?.id}/fallback`);
    await expect(adminPage.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  });

  /**
   * @scenario Non-admins see no admin sections and cannot open admin routes
   * @given a non-admin user and an HA read-only user
   * @when each opens Settings and then an admin route directly
   * @then only General and the administrators note are shown, and the admin route explains itself (NAV-03)
   */
  test('Non-admin and read-only users see only General plus the admin note, admin routes explain themselves (FR-521, FR-102, IR-13, IR-14, NAV-03)', { tag: '@critical' }, async ({ userPage, readonlyPage, world }) => {
    const room = (await world.activeRooms())[0]!;
    for (const page of [userPage, readonlyPage]) {
      const settings = new SettingsPage(page);
      await settings.goto();
      await expect(settings.section('General').getByRole('link')).toHaveCount(2);
      await expect(settings.adminOnlyNote).toBeVisible();
      await expect(settings.section('Manual changes per room')).toHaveCount(0);
      await expect(settings.section('Household')).toHaveCount(0);
      await expect(settings.manageRooms).toHaveCount(0);
      await expectCleanLayout(page, 'S-05 Settings (non-admin)');

      for (const route of ['settings/defaults', 'settings/lease', 'settings/backup', 'settings/rooms', `settings/room/${room.id}`]) {
        await page.goto(`/heatwise/${route}`);
        await expect(page.getByText('Only Home Assistant administrators can open this page')).toBeVisible();
        await expect(page.getByRole('link', { name: /Home/ }).first()).toBeVisible();
      }
    }
  });

  /**
   * @scenario General page: theme, About and sign out
   * @when the admin picks the Dark theme, reads About and signs out
   * @then the theme is kept on this device, About shows the versions the integration reports
   * @and sign-out asks for confirmation (IR-11) and returns to the signed-out screen
   */
  test('General shows the app, integration and API versions, keeps the theme and signs out after confirmation (FR-533, FR-004, FR-508, IR-11)', { tag: '@critical' }, async ({ adminPage, ha }) => {
    const info = await ha.ws.heatwise<{ integration_version: string; api_version: number }>('info');
    const general = new GeneralPage(adminPage);
    await general.goto();

    await expect(general.about('App version')).toHaveText(info.integration_version);
    await expect(general.about('Integration version')).toHaveText(info.integration_version);
    await expect(general.about('API version')).toHaveText(String(info.api_version));
    await expect(general.about('Home Assistant address')).toHaveText(ha.origin);
    await expect(adminPage.getByText('To remove Heatwise, delete its integration in Home Assistant first')).toBeVisible();

    await general.chooseTheme('Dark');
    await expect(general.theme).toContainText('Dark');
    await expect(adminPage.locator('html')).toHaveAttribute('data-theme', 'dark');
    await adminPage.reload();
    await general.waitUntilReady();
    await expect(general.theme).toContainText('Dark');
    await general.chooseTheme('System');
    await expectCleanLayout(adminPage, 'S-05a General');

    await general.signOut.click();
    const confirm = adminPage.getByRole('alertdialog');
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm).toHaveCount(0);
    await expect(general.signOut).toBeVisible();
    await general.signOut.click();
    await adminPage.getByRole('alertdialog').getByRole('button', { name: 'Sign out' }).click();
    await expect(general.shell.signInButton).toBeVisible();
  });

  /**
   * @scenario Household defaults: a valid save reaches the server
   * @when the admin changes the frost temperature, the boost and the default override policy and saves
   * @then `heatwise/settings/get` returns the new values and a toast confirms
   */
  test('Household defaults save frost, boost and the default override policy (FR-011, FR-012, FR-241, FR-215, FR-218, IR-25)', { tag: '@critical' }, async ({ adminPage, world }) => {
    const defaults = new HouseholdDefaultsPage(adminPage);
    await defaults.goto();
    await expectCleanLayout(adminPage, 'S-05c Household defaults');

    await defaults.frost.fill('11.5');
    await defaults.boostTemp.fill('23');
    await defaults.boostDuration.fill('45');
    await defaults.choosePolicy('For a set time');
    await defaults.policyDuration.fill('90');
    await expectCleanLayout(adminPage, 'S-05c Household defaults (fixed duration)');
    await defaults.save.click();
    await expect(defaults.shell.toast('Household defaults saved.')).toBeVisible();

    const general = (await world.settings())['general']!;
    expect(general['frost_protection_temp']).toBe(11.5);
    expect(general['boost_temp']).toBe(23);
    expect(general['boost_duration_min']).toBe(45);
    expect(general['default_override_policy']).toEqual({ type: 'fixed_duration', duration_min: 90 });

    // The same values come back after a reload (the form shows the server's state).
    await adminPage.reload();
    await defaults.waitUntilReady();
    await expect(defaults.frost).toHaveValue('11.5');
    await expect(defaults.boostDuration).toHaveValue('45');
    await expect(defaults.policy).toContainText('For a set time');
  });

  /**
   * @scenario Invalid household defaults are shown inline and nothing is sent
   * @when the admin enters a frost temperature of 13, a half-minute boost duration and a boost above the range
   * @then each field shows its own error, Save does not send `heatwise/settings/set`, the server is unchanged
   */
  test('Out-of-range household defaults show inline errors and send nothing (FR-012, FR-241, IR-25)', { tag: '@edge' }, async ({ adminPage, world }) => {
    const before = await world.settings();
    const commands = trackCommands(adminPage);
    const defaults = new HouseholdDefaultsPage(adminPage);
    await defaults.goto();

    await defaults.frost.fill('13');
    await defaults.boostTemp.fill('31');
    await defaults.boostDuration.fill('4');
    await defaults.frost.blur();
    await expect(defaults.error('Frost protection temperature')).toContainText('Enter a value from 5');
    await expect(defaults.error('Boost temperature')).toContainText('Enter a value from');
    await expect(defaults.error('Boost duration')).toContainText('Enter a whole number of minutes from 5 to 180.');
    await expectCleanLayout(adminPage, 'S-05c Household defaults (errors)');

    await defaults.frost.fill('10.3');
    await expect(defaults.error('Frost protection temperature')).toContainText('Use steps of 0.5.');

    // Save is either disabled or refuses: both mean "nothing is sent" (FR-012 is the server's second line).
    if (await defaults.save.isEnabled()) await defaults.save.click();
    expect(commands.sent('heatwise/settings/set')).toHaveLength(0);
    expect(await world.settings()).toEqual(before);
  });

  /**
   * @scenario The server rejects a value the form accepted
   * @given the form was opened while the boost range was 5-25 °C
   * @when another admin lowers `general.temp_max` to 20 and this admin saves a boost of 24
   * @then the server answers `invalid_setting` and the page shows the rejection, nothing is saved
   */
  test('A server-side invalid_setting is displayed and keeps the form (FR-012, FR-011)', { tag: '@edge' }, async ({ adminPage, ha, world }) => {
    const defaults = new HouseholdDefaultsPage(adminPage);
    await defaults.goto();
    await expect(defaults.boostTemp).toHaveValue('25');

    await ha.ws.heatwise('settings/set', { general: { temp_max: 20, boost_temp: 20 } });
    await defaults.boostTemp.fill('24');
    await defaults.save.click();

    await expect(adminPage.getByText(/Not accepted|Rejected|did not accept/).first()).toBeVisible();
    await expect(defaults.boostTemp).toHaveValue('24');
    const general = (await world.settings())['general']!;
    expect(general['boost_temp']).toBe(20); // the rejected 24 was not saved
    expect(general['temp_max']).toBe(20);
    await expectCleanLayout(adminPage, 'S-05c Household defaults (server rejection)');
  });

  /**
   * @scenario Tado manual-control timer settings: modes, dependent fields, validation and save
   * @when the admin switches to Renew (nudge), shortens the timer and saves, then breaks the interval rule
   * @then the server holds the new timer settings; the interval and jitter rules are refused inline
   */
  test('Tado manual-control timer settings save valid values and refuse interval and jitter violations (FR-227, FR-228, FR-229, FR-012, IR-25)', { tag: '@critical' }, async ({ adminPage, world }) => {
    const commands = trackCommands(adminPage);
    const lease = new LeaseSettingsPage(adminPage);
    await lease.goto();
    await expect(lease.mode).toContainText('Re-send the same temperature (recommended)');
    await expect(adminPage.getByText('The timer length below must match')).toBeVisible();
    await expect(lease.save).toBeDisabled();
    await expectCleanLayout(adminPage, 'S-05e Tado manual-control timer');

    await lease.chooseMode('Briefly nudge, then restore');
    await expect(lease.field('Nudge size')).toBeVisible();
    await expect(lease.field('Nudge hold time')).toBeVisible();
    await expectCleanLayout(adminPage, 'S-05e Tado manual-control timer (nudge)');
    await lease.chooseMode('Match the Tado schedule (no re-sends)');
    await expect(lease.field('Delay after a schedule change')).toBeVisible();
    await expect(adminPage.getByText('Every room’s Tado fallback schedule must have exactly the same block boundaries')).toBeVisible();
    await expectCleanLayout(adminPage, 'S-05e Tado manual-control timer (aligned)');
    await lease.chooseMode('Briefly nudge, then restore');

    // Invalid first: interval must stay 20 minutes below the timer, interval - jitter >= 25.
    await lease.field('Timer set in the Tado app').fill('100');
    await lease.field('Re-send every').fill('90');
    await lease.field('Re-send every').blur();
    await expect(lease.error('Re-send every')).toBeVisible();
    await lease.field('Re-send every').fill('35');
    await lease.field('Random spread between thermostats').fill('15');
    await lease.field('Random spread between thermostats').blur();
    await expect(adminPage.getByText('The re-send interval minus the random spread must be at least 25 minutes.')).toBeVisible();
    await expect(lease.save).toBeDisabled();
    expect(commands.sent('heatwise/settings/set')).toHaveLength(0);

    await lease.field('Random spread between thermostats').fill('5');
    await lease.field('Nudge size').fill('0.8');
    await lease.field('Nudge hold time').fill('10');
    await lease.save.click();
    await expect(lease.shell.toast('Tado timer settings saved.')).toBeVisible();

    const saved = (await world.settings())['lease'];
    expect(saved).toMatchObject({ mode: 'renew_nudge', timer_min: 100, interval_min: 35, jitter_min: 5, nudge_delta_c: 0.8, nudge_hold_s: 10 });
    await adminPage.goto('/heatwise/settings');
    await expect(new SettingsPage(adminPage).row('Tado manual-control timer')).toHaveText(/Nudges, then restores/);
  });

  /**
   * @scenario Per-room override policy and a concurrent change
   * @when the admin sets Lounge to "Until I resume", while another admin changes Lounge's policy first
   * @then the stale save is refused with "changed elsewhere", Show latest loads the other value, and a retry saves
   */
  test('Room settings save the override policy and handle a revision conflict (FR-218, FR-101, FR-012, IR-14)', { tag: '@critical' }, async ({ adminPage, ha, world }) => {
    const lounge = await world.room('Lounge');
    const page = new RoomSettingsPage(adminPage, lounge.id, lounge.name);
    await page.goto();
    await expectCleanLayout(adminPage, 'S-05b Room settings');

    await page.choosePolicy('Until I resume');
    await page.save.click();
    await expect(page.shell.toast('Room settings saved.')).toBeVisible();
    expect((await world.room('Lounge')).override_policy.type).toBe('until_resumed');

    // Someone else changes the same room while this page still shows revision N.
    await ha.ws.heatwise('rooms/update', { room_id: lounge.id, override_policy: { type: 'fixed_duration', duration_min: 60 } });
    await page.choosePolicy('Until next schedule change');
    await page.save.click();
    await expect(page.conflictBanner).toBeVisible();
    expect((await world.room('Lounge')).override_policy).toMatchObject({ type: 'fixed_duration', duration_min: 60 });

    await page.showLatest.click();
    await expect(page.policy).toContainText('For a set time');
    await page.choosePolicy('Until next schedule change');
    await page.save.click();
    await expect(page.shell.toast('Room settings saved.')).toBeVisible();
    expect((await world.room('Lounge')).override_policy.type).toBe('until_next_block');
  });
});
