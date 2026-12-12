import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { THERMOSTATS } from '../../lib/sim-data';
import { expect, test } from '../../fixtures/settings-rooms-backup';
import { BackupPage } from '../../pages/settings-rooms-backup/backup.page';
import { expectCleanLayout } from '../../pages/settings-rooms-backup/layout';
import { ImportAreasSheet, RoomEditorPage } from '../../pages/settings-rooms-backup/rooms.page';
import { SetupStatesPage } from '../../pages/settings-rooms-backup/setup.page';
import { HaWsError } from '../../lib/ha-ws';

/** Narrow HA-restarting tests to two projects, with the reason recorded in the report. */
const RESTART_PROJECTS = ['desktop-light', 'm360-light'];

/**
 * @feature S-08 Setup and empty states (docs/05 § S-08, docs/04 § Store mechanics, docs/10 § R-3/R-4)
 * Heatwise not set up, no rooms, and the data-reset notice, each with its documented actions for admins and
 * for non-admins. The states are produced through Home Assistant (disabling or removing the config entry,
 * corrupting the Store file while HA is stopped), never by mocking Heatwise's answers.
 */
test.describe('S-08 Setup and empty states', { tag: '@e2e' }, () => {
  /**
   * @scenario No rooms: admins can import from areas or create a room, non-admins are told to ask
   * @given every room was deleted (soft delete) so the household has no rooms
   * @when an admin and a non-admin open Home
   * @then the admin sees "Add your first room", the one-area-per-room hint, Import from areas, Create room
   *       and a row for the two new-thermostat prompts; the non-admin sees the ask-an-administrator text
   * @when the admin imports from areas
   * @then the three areas become rooms with their thermostats and sensors, and Home lists them
   */
  test('No rooms: admin imports from areas or creates a room, non-admin is told to ask (FR-528, FR-007, FR-008, FR-016, FR-124, FR-542, IR-13, IR-25)', { tag: '@critical' }, async ({ adminPage, userPage, ha, world }) => {
    for (const room of await world.activeRooms()) await ha.ws.heatwise('rooms/delete', { room_id: room.id });
    expect(await world.activeRooms()).toEqual([]);

    const user = new SetupStatesPage(userPage);
    await user.goto();
    await expect(user.noRoomsUser).toBeVisible();
    await expect(user.importFromAreas).toHaveCount(0);
    await expect(user.createRoom).toHaveCount(0);
    await expectCleanLayout(userPage, 'S-08 no rooms (non-admin)', 'hw-no-rooms');

    const admin = new SetupStatesPage(adminPage);
    await admin.goto();
    await expect(admin.noRoomsAdmin).toBeVisible();
    await expect(admin.areaHint).toBeVisible();
    await expect(admin.newThermostatsRow).toContainText('2 thermostats are waiting');
    await expectCleanLayout(adminPage, 'S-08 no rooms (admin)', 'hw-no-rooms');

    // Create room opens the editor, and Back returns here without creating anything.
    await admin.createRoom.click();
    await new RoomEditorPage(adminPage).waitUntilReady();
    await adminPage.goBack();
    await admin.noRoomsAdmin.waitFor();

    await admin.importFromAreas.click();
    const sheet = new ImportAreasSheet(adminPage);
    await expect(sheet.root).toBeVisible();
    await expect(sheet.rows).toHaveCount(3);
    await expect(sheet.row('Lounge')).toHaveAccessibleName(/Lounge left thermostat, Lounge right thermostat/);
    await expect(sheet.root).toContainText('One area per heating room; levels such as Upstairs belong in HA floors.');
    await expect(sheet.row('Lounge')).toBeChecked();
    await expectCleanLayout(adminPage, 'S-08 import from areas', '[role="dialog"]');
    await sheet.row('Bathroom').uncheck();
    await expect(sheet.confirm).toHaveText('Create 2 rooms');
    await sheet.row('Bathroom').check();
    await sheet.confirm.click();
    await expect(admin.roomList.getByRole('listitem')).toHaveCount(3);

    const rooms = await world.activeRooms();
    expect(rooms.map((r) => r.name).sort()).toEqual(['Bathroom', 'Lounge', 'Study']);
    const lounge = rooms.find((r) => r.name === 'Lounge');
    expect(lounge?.zones.map((z) => z.entity_id).sort()).toEqual([THERMOSTATS.loungeLeft.climate, THERMOSTATS.loungeRight.climate]);
    expect(lounge?.sensors.humidity).toBe('sensor.lounge_humidity_sensor');
    // New rooms, new identities: the soft-deleted rooms keep theirs in the archive.
    expect(rooms.map((r) => r.id)).not.toContain((await world.rooms(true)).find((r) => r.deleted_at !== null)?.id);
    for (const room of rooms) {
      const entities = await world.roomEntities(room.id);
      expect(await ha.rest.state(entities['climate'] ?? ''), `${room.name} climate entity`).not.toBeNull();
    }
  });

  /**
   * @scenario Heatwise is not loaded: the setup screen, its action and the automatic recovery
   * @given the Heatwise config entry is disabled in Home Assistant (the integration is not loaded)
   * @when an admin opens the app
   * @then "Heatwise is not set up in Home Assistant yet." with the Set up button that opens the My Home Assistant
   *       config-flow link for domain heatwise in a new window
   * @when the entry is enabled again
   * @then the screen checks again by itself and Home appears without a reload
   */
  test('Not loaded: admin sees the setup screen with the config-flow link and the app recovers by itself (FR-528, FR-006, NAV-01, IR-13, IR-25)', { tag: '@critical' }, async ({ adminPage, ha, world }) => {
    const entryId = await world.heatwiseEntryId();
    await ha.ws.send('config_entries/disable', { entry_id: entryId, disabled_by: 'user' });
    try {
      await adminPage.context().route('https://my.home-assistant.io/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<title>stub</title>' }));
      const states = new SetupStatesPage(adminPage);
      await states.goto();
      await expect(states.notSetUp).toBeVisible();
      await expect(adminPage.getByText('If Home Assistant has just started, this page checks again every few seconds.')).toBeVisible();
      await expectCleanLayout(adminPage, 'S-08 not set up (admin)');

      const popup = adminPage.waitForEvent('popup');
      await states.setUpButton.click();
      const opened = await popup;
      expect(opened.url()).toBe('https://my.home-assistant.io/redirect/config_flow_start/?domain=heatwise');
      await opened.close();
    } finally {
      await ha.ws.send('config_entries/disable', { entry_id: entryId, disabled_by: null });
    }
    await expect(new SetupStatesPage(adminPage).roomList).toBeVisible({ timeout: 60_000 });
    expect(await world.activeRooms()).toHaveLength(3);
  });

  /**
   * @scenario Not loaded, seen by a non-admin who used the app before
   * @given a non-admin opened the app while Heatwise was loaded, then the integration is disabled
   * @when they reload
   * @then the non-admin is refused the config entry list (simulated: `hideConfigEntries`), but this browser has seen Heatwise loaded
   *       and the grace period has not passed, so the calm "Heatwise is starting…" screen shows: no set-up button, no
   *       not-set-up text
   */
  test('Not loaded: a known non-admin sees the starting screen within the grace period (FR-528, IR-13)', { tag: '@edge' }, async ({ userPage, ha, world }) => {
    const states = new SetupStatesPage(userPage);
    await states.goto();
    await expect(states.roomList).toBeVisible();
    const entryId = await world.heatwiseEntryId();
    await ha.ws.send('config_entries/disable', { entry_id: entryId, disabled_by: 'user' });
    try {
      await states.hideConfigEntries();
      await userPage.reload();
      await expect(states.starting).toBeVisible();
      await expect(states.setUpButton).toHaveCount(0);
      await expect(states.notSetUpUser).toHaveCount(0);
      await expectCleanLayout(userPage, 'S-08 starting (non-admin)');
    } finally {
      await ha.ws.send('config_entries/disable', { entry_id: entryId, disabled_by: null });
    }
    await expect(states.roomList).toBeVisible({ timeout: 60_000 });
  });

  /**
   * @scenario The config entry was removed (integration "not set up")
   * @given the Heatwise config entry is deleted in Home Assistant
   * @when an admin opens the app
   * @then the same "not set up" screen is shown, and the heatwise commands answer not_loaded
   */
  test('Entry removed: the not-set-up screen is shown and the commands answer not_loaded (FR-528, FR-006, NAV-01)', { tag: '@edge' }, async ({ adminPage, ha, world }, testInfo) => {
    test.skip(!RESTART_PROJECTS.includes(testInfo.project.name), 'Removes the config entry and needs env:reset afterwards; the screen is the same as "not loaded", covered in every project above');
    world.requireHardReset();
    const entryId = await world.heatwiseEntryId();
    await ha.rest.request('DELETE', `/api/config/config_entries/entry/${entryId}`);
    await expect
      .poll(async () => {
        try {
          await ha.ws.heatwise('info');
          return 'loaded';
        } catch (e) {
          return e instanceof HaWsError ? e.code : 'other';
        }
      }, { message: 'the heatwise commands after the entry was removed' })
      .toBe('not_loaded');

    const states = new SetupStatesPage(adminPage);
    await states.goto();
    await expect(states.notSetUp).toBeVisible();
    await expect(states.setUpButton).toBeVisible();
    await expectCleanLayout(adminPage, 'S-08 entry removed');
  });

  /**
   * @scenario The Store was corrupt: data-reset notice, no silent re-seed, rebuild from the JSON export
   * @given a JSON export of the household was taken, then the Store file is corrupted while HA is stopped
   * @when HA starts again and the admin and a non-admin open the app
   * @then the integration started empty without re-creating rooms from areas, the admin sees the data-reset banner
   *       with Open backup and a dismiss, the non-admin sees "Heating setup is being repaired", Home shows "Add your first room"
   * @when the admin restores the export from Backup (replace)
   * @then the rooms are back with their original UUIDs and climate entities, and dismissing the banner clears the notice
   */
  test('Data reset after a corrupt Store: banner by role, nothing re-seeded, rebuild from the export (FR-805, FR-528, FR-802, FR-111, R-3, R-4, IR-11)', { tag: '@critical' }, async ({ signInAs, ha, world, container, env }, testInfo) => {
    test.skip(!RESTART_PROJECTS.includes(testInfo.project.name), 'Stops and restarts Home Assistant (about 40 s); the layout of the banner is project-independent and checked in the other S-08 journeys');
    world.requireHardReset();
    const before = await world.export(false);
    const rooms = await world.activeRooms();
    const climateByRoom = new Map<string, string>();
    for (const room of rooms) climateByRoom.set(room.id, (await world.roomEntities(room.id))['climate'] ?? '');

    await container.stop();
    writeFileSync(join(env.inst.configDir, '.storage', 'heatwise'), '{ this is not json');
    await container.start();

    await world.reconnect();
    const admin = await signInAs('admin');
    const user = await signInAs('user');
    const adminStates = new SetupStatesPage(admin);
    const userStates = new SetupStatesPage(user);
    await adminStates.goto();
    await userStates.goto();

    // Server: empty data, not re-seeded from areas, the notice is set (04 § Store mechanics).
    const opened = await ha.as('admin');
    expect((await opened.ws.heatwise<{ rooms: unknown[] }>('rooms/list', { include_archived: true })).rooms).toEqual([]);
    expect((await opened.ws.heatwise<{ data_reset: { reason: string } | null }>('state/get')).data_reset).toMatchObject({ reason: 'corrupt' });

    await expect(adminStates.noRoomsAdmin).toBeVisible();
    await expect(adminStates.dataResetBanner).toBeVisible();
    await expect(adminStates.openBackup).toBeVisible();
    await expect(adminStates.acknowledge).toBeVisible();
    await expectCleanLayout(admin, 'S-08 data reset (admin)');
    await expect(userStates.repairBanner).toBeVisible();
    await expect(userStates.dataResetBanner).toHaveCount(0);
    await expect(userStates.noRoomsUser).toBeVisible();
    await expectCleanLayout(user, 'S-08 data reset (non-admin)');

    // R-3: rebuild from the JSON export through S-09.
    await adminStates.openBackup.click();
    const backup = new BackupPage(admin);
    await backup.waitUntilReady();
    await backup.pickFile('heatwise-export.json', JSON.stringify(before));
    await backup.chooseMode('Replace everything');
    await backup.previewButton.click();
    await backup.confirmReplace.click();
    await backup.confirmDialog.getByRole('button', { name: 'Replace rooms and schedules' }).click();
    await expect(backup.resultBanner).toBeVisible();

    const restored = await world.activeRooms();
    expect(restored.map((r) => r.id).sort()).toEqual(rooms.map((r) => r.id).sort());
    for (const room of restored) {
      expect((await world.roomEntities(room.id))['climate']).toBe(climateByRoom.get(room.id));
      await expect.poll(async () => (await ha.rest.state(climateByRoom.get(room.id) ?? ''))?.state, { message: `${room.name} climate entity in HA` }).toBeTruthy();
    }

    await adminStates.acknowledge.click();
    await expect(adminStates.dataResetBanner).toHaveCount(0);
    expect((await opened.ws.heatwise<{ data_reset: unknown }>('state/get')).data_reset).toBeNull();
    await user.reload();
    await expect(userStates.repairBanner).toHaveCount(0);
  });
});
