import { THERMOSTATS } from '../../lib/sim-data';
import { expect, test } from '../../fixtures/settings-rooms-backup';
import { expectCleanLayout } from '../../pages/settings-rooms-backup/layout';
import {
  ChooseRoomSheet,
  RoomEditorPage,
  RoomManagementPage,
  SplitRoomPage,
} from '../../pages/settings-rooms-backup/rooms.page';
import { SettingsPage } from '../../pages/settings-rooms-backup/settings.page';

const GARAGE = THERMOSTATS.garage;
const WORKSHOP = THERMOSTATS.workshop;

/**
 * @feature S-06 Room management (docs/05 § S-06, docs/04 § Runtime room changes and § New-device detection)
 * Create, edit, delete, restore, split and reorder rooms and handle new-thermostat prompts. Every journey asserts
 * the server (`heatwise/rooms/*`) and Home Assistant's entities, never only the screen.
 */
test.describe('S-06 Room management', { tag: '@e2e' }, () => {
  /**
   * @scenario Create a room from the prompt of a thermostat that has no area
   * @given Garage and Workshop thermostats belong to no HA area
   * @when the admin opens Manage rooms and chooses Create room "Garage thermostat"
   * @then the room editor is pre-filled with the device name and the thermostat, and Save creates the room
   * @and the room's climate entity exists in Home Assistant, the prompt is gone and the badge count drops
   */
  test('Create a room from a no-area thermostat prompt: server, entity and badge follow (FR-124, FR-113, FR-114, FR-101, FR-109, FR-542, IR-25)', { tag: '@critical' }, async ({ adminPage, ha, world }) => {
    const rooms = new RoomManagementPage(adminPage);
    await rooms.goto();
    await expect(rooms.prompt('New thermostat: Garage thermostat')).toBeVisible();
    await expect(rooms.prompt('New thermostat: Workshop thermostat')).toBeVisible();
    await expect(rooms.prompt('New thermostat: Garage thermostat')).toContainText('This thermostat has no Home Assistant area.');
    await expectCleanLayout(adminPage, 'S-06 Manage rooms with prompts');

    await rooms.prompt('New thermostat: Garage thermostat').getByRole('button', { name: 'Create room "Garage thermostat"' }).click();
    const editor = new RoomEditorPage(adminPage);
    await editor.waitUntilReady();
    await expect(editor.name).toHaveValue('Garage thermostat');
    await editor.expectZonesSelected(['Garage thermostat']);
    await expectCleanLayout(adminPage, 'S-06 Room editor (prefilled from prompt)');
    await editor.save.click();
    await rooms.waitUntilReady();

    const created = await world.room('Garage thermostat');
    expect(created.zones.map((z) => z.entity_id)).toEqual([GARAGE.climate]);
    expect(created.enabled).toBe(true);
    const entities = await world.roomEntities(created.id);
    await expect.poll(async () => (await ha.rest.state(entities['climate'] ?? ''))?.state, { message: 'the new room climate entity in HA' }).toBeTruthy();
    await expect(rooms.roomLink('Garage thermostat')).toBeVisible();
    await expect(rooms.prompt('New thermostat: Garage thermostat')).toHaveCount(0);
    await expect(rooms.prompt('New thermostat: Workshop thermostat')).toBeVisible();
    expect((await world.suggestions()).pending.map((s) => s.entity_id)).toEqual([WORKSHOP.climate]);

    await adminPage.goto('/heatwise/settings');
    await expect(new SettingsPage(adminPage).manageRooms).toHaveText(/1 new thermostat/);
  });

  /**
   * @scenario Create a room with Add room and see the editor refuse bad input
   * @when the admin saves an empty name, a duplicate name that differs by case, and no thermostat
   * @then each problem is shown inline and nothing is created; a valid room is then created with its sensors
   */
  test('Add room validates name and thermostats inline, then creates the room (FR-101, FR-103, FR-104, FR-523, IR-25)', { tag: '@critical' }, async ({ adminPage, world }) => {
    const rooms = new RoomManagementPage(adminPage);
    await rooms.goto();
    const before = (await world.rooms()).length;
    await rooms.addRoom.click();
    const editor = new RoomEditorPage(adminPage);
    await editor.waitUntilReady();
    await expectCleanLayout(adminPage, 'S-06 Room editor (new)');

    await editor.save.click();
    await expect(editor.error('Name')).toContainText('Enter a name for the room.');
    await editor.name.fill('study');
    await editor.zone('Workshop thermostat').check();
    await editor.save.click();
    await expect(editor.error('Name')).toContainText('A room with this name already exists.');
    expect((await world.rooms()).length).toBe(before);

    await editor.name.fill('Workshop');
    await editor.zone('Workshop thermostat').uncheck();
    await editor.save.click();
    await expect(adminPage.getByText('Pick at least one thermostat.')).toBeVisible();
    // The integration's own room climate entities are never offered as zones (FR-104, 05 § S-06).
    await expect(editor.zone('Study study')).toHaveCount(0);
    expect((await world.rooms()).length).toBe(before);

    await editor.zone('Workshop thermostat').check();
    await editor.chooseSensor('temperature', 'Workshop sensor');
    await editor.save.click();
    await rooms.waitUntilReady();
    const created = await world.room('Workshop');
    expect(created.zones.map((z) => z.entity_id)).toEqual([WORKSHOP.climate]);
    expect(created.sensors.temperature).toBe(WORKSHOP.sensor);
    expect(created.sensors.humidity).toBeNull();
    // The thermostat the new room took is no longer offered as a prompt.
    await expect(rooms.prompt('New thermostat: Workshop thermostat')).toHaveCount(0);
  });

  /**
   * @scenario Edit a room: name, hardware profile, write mode, sensors and zones
   * @when the admin renames Lounge, makes the left thermostat a Tado primary, picks another temperature sensor,
   *       and then removes the right thermostat
   * @then the server holds every change and the screen shows it after a reload
   */
  test('Edit a room: rename, profile, primary write mode, sensors and zones persist on the server (FR-101, FR-104, FR-106, FR-107, FR-108, FR-523, IR-25)', { tag: '@critical' }, async ({ adminPage, world }) => {
    const lounge = await world.room('Lounge');
    const editor = new RoomEditorPage(adminPage, lounge.id);
    await editor.goto();
    await expect(editor.save).toBeDisabled();
    await expectCleanLayout(adminPage, 'S-06 Room editor (edit)');

    await editor.name.fill('Living room');
    await editor.expectZonesSelected(['Lounge left thermostat', 'Lounge right thermostat']);
    await expect(editor.writeMode).toContainText('All');
    await editor.zoneProfile('Lounge left thermostat').click();
    await adminPage.getByRole('option', { name: 'Tado (HomeKit)' }).click();
    await editor.chooseWriteMode('Primary only');
    await adminPage.getByRole('combobox', { name: 'Primary thermostat' }).click();
    await adminPage.getByRole('option', { name: /Lounge left thermostat/ }).click();
    await editor.chooseSensor('temperature', 'Lounge right sensor');
    await expectCleanLayout(adminPage, 'S-06 Room editor (edit, primary mode)');
    await editor.save.click();
    await expect(editor.shell.toast('Living room saved')).toBeVisible();
    // Save returns to Manage rooms (S-06); open the room again for the second edit.
    await expect(adminPage).toHaveURL(/\/heatwise\/settings\/rooms$/);
    await new RoomManagementPage(adminPage).waitUntilReady();

    let saved = await world.roomById(lounge.id);
    expect(saved?.name).toBe('Living room');
    expect(saved?.zone_write_mode).toBe('primary');
    expect(saved?.primary_zone).toBe(THERMOSTATS.loungeLeft.climate);
    expect(saved?.zones.find((z) => z.entity_id === THERMOSTATS.loungeLeft.climate)?.profile).toBe('tado_homekit');
    expect(saved?.sensors.temperature).toBe(THERMOSTATS.loungeRight.sensor);
    expect(saved?.revision).toBeGreaterThan(lounge.revision);

    await editor.goto();
    await editor.chooseWriteMode('All');
    await editor.zone('Lounge right thermostat').uncheck();
    await expect(editor.writeMode).toHaveCount(0);
    await editor.save.click();
    await expect(editor.shell.toast('Living room saved')).toBeVisible();
    saved = await world.roomById(lounge.id);
    expect(saved?.zones.map((z) => z.entity_id)).toEqual([THERMOSTATS.loungeLeft.climate]);
    expect(saved?.zone_write_mode).toBe('all');

    await expect(adminPage).toHaveURL(/\/heatwise\/settings\/rooms$/);
    await editor.goto();
    await expect(editor.name).toHaveValue('Living room');
    await editor.expectZonesSelected(['Lounge left thermostat']);
    // The freed thermostat is selectable and nobody else's zone is.
    await expect(editor.zone('Lounge right thermostat')).toBeEnabled();
    await expect(editor.zone('Study thermostat')).toBeDisabled();
  });

  /**
   * @scenario Delete a room (soft delete) and restore it: same UUID, same entities
   * @given Study has a climate entity and the integration's registry entries
   * @when the admin cancels, then confirms the delete dialog
   * @then the room is archived with its dates, its entities are gone from Home Assistant
   * @when the admin restores it
   * @then it is the same room UUID and the same entity unique_ids come back with the same entity ids
   */
  test('Delete archives a room and Restore brings back the same UUID and the same entity unique_ids (FR-101, FR-110, FR-111, FR-522, IR-11, IR-25)', { tag: '@critical' }, async ({ adminPage, ha, world }) => {
    const study = await world.room('Study');
    const entities = await world.roomEntities(study.id);
    const registryBefore = (await world.heatwiseRegistryEntries()).filter((e) => e.unique_id.includes(study.id));
    expect(registryBefore.length).toBeGreaterThan(1);
    const climateId = entities['climate'] ?? '';
    expect(await ha.rest.state(climateId)).not.toBeNull();

    const rooms = new RoomManagementPage(adminPage);
    await rooms.goto();
    const editor = await rooms.openRoom('Study');
    await editor.deleteButton.click();
    await expect(editor.deleteDialog).toContainText('Its entities are removed and its schedule is archived for 30 days. You can restore it until');
    await expectCleanLayout(adminPage, 'S-06 delete confirmation', '[role="alertdialog"]');
    await editor.deleteDialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(editor.deleteDialog).toHaveCount(0);
    expect((await world.roomById(study.id))?.deleted_at).toBeNull();

    await editor.deleteButton.click();
    await editor.deleteDialog.getByRole('button', { name: 'Delete', exact: true }).click();
    await rooms.waitUntilReady();
    await expect(editor.shell.toast('Study deleted')).toBeVisible();

    const archived = await world.roomById(study.id);
    expect(archived?.deleted_at).not.toBeNull();
    await expect.poll(() => ha.rest.state(climateId), { message: 'Study climate entity removed from HA' }).toBeNull();
    expect((await world.heatwiseRegistryEntries()).filter((e) => e.unique_id.includes(study.id))).toEqual([]);
    await expect(rooms.roomLink('Study')).toHaveCount(0);
    await expect(rooms.archivedRow('Study')).toContainText(/Deleted .* expires /);
    await expectCleanLayout(adminPage, 'S-06 Manage rooms with an archived room');

    // The archived room opens in its restore view (05 URL routes) and restores from the list.
    await rooms.archivedRow('Study').getByRole('link').click();
    await expect(editor.shell.banner('This room was deleted on')).toBeVisible();
    await expectCleanLayout(adminPage, 'S-06 Archived room');
    await adminPage.goBack();
    await rooms.restoreButton('Study').click();
    await expect(editor.shell.toast('Study restored')).toBeVisible();

    const restored = await world.roomById(study.id);
    expect(restored?.deleted_at).toBeNull();
    expect(restored?.id).toBe(study.id);
    expect(restored?.zones).toEqual(study.zones);
    const registryAfter = (await world.heatwiseRegistryEntries()).filter((e) => e.unique_id.includes(study.id));
    expect(registryAfter.map((e) => [e.unique_id, e.entity_id]).sort()).toEqual(registryBefore.map((e) => [e.unique_id, e.entity_id]).sort());
    const entitiesAfter = await world.roomEntities(study.id);
    expect(entitiesAfter['climate']).toBe(climateId);
    await expect.poll(async () => (await ha.rest.state(climateId))?.entity_id, { message: 'same climate entity id back in HA' }).toBe(climateId);
    await expect(rooms.roomLink('Study')).toBeVisible();
  });

  /**
   * @scenario Restore when the name or a zone has been taken meanwhile
   * @given Study is archived, another room took the name Study and then another took Study's thermostat
   * @when the admin restores Study
   * @then the name clash is explained and nothing changes; after renaming the clash, the restore drops the zone
   *       that now belongs elsewhere and says so
   */
  test('Restore explains a name clash and drops a thermostat that moved to another room (FR-111, FR-103, FR-104, FR-101)', { tag: '@edge' }, async ({ adminPage, ha, world }) => {
    const study = await world.room('Study');
    await ha.ws.heatwise('rooms/delete', { room_id: study.id });
    const squatter = await ha.ws.heatwise<{ room: { id: string } }>('rooms/create', { name: 'Study', zones: [{ entity_id: GARAGE.climate }] });

    const rooms = new RoomManagementPage(adminPage);
    await rooms.goto();
    await rooms.restoreButton('Study').click();
    await expect(rooms.shell.toast('could not be restored: another room already uses this name')).toBeVisible();
    await rooms.shell.toastDismiss('could not be restored').click();
    expect((await world.roomById(study.id))?.deleted_at).not.toBeNull();

    await ha.ws.heatwise('rooms/update', { room_id: squatter.room.id, name: 'Garage' });
    await ha.ws.heatwise('rooms/update', { room_id: squatter.room.id, zones: [{ entity_id: GARAGE.climate }, { entity_id: THERMOSTATS.study.climate }] });
    await rooms.restoreButton('Study').click();
    await expect(rooms.shell.toast('Study restored without')).toBeVisible();
    const restored = await world.roomById(study.id);
    expect(restored?.deleted_at).toBeNull();
    expect(restored?.zones).toEqual([]);
    expect(restored?.enabled).toBe(false);
    await expect(rooms.activeRegion.getByRole('link', { name: /^Study / })).toContainText('Disabled');
  });

  /**
   * @scenario Split a room: part of it becomes a new room with a copy of the schedule and settings
   * @given Lounge has two thermostats, a humidity sensor and its own schedule
   * @when the admin moves the right thermostat and the humidity sensor to "Lounge annex" and confirms
   * @then both rooms exist with the right zones and sensors, the new room has a copy of the schedule and settings
   * @and both rooms' climate entities exist in Home Assistant
   */
  test('Split moves zones and sensors to a new room that copies the schedule and settings (FR-125, FR-542, FR-101, FR-109, IR-11, IR-25)', { tag: '@critical' }, async ({ adminPage, ha, world }) => {
    const lounge = await world.room('Lounge');
    await ha.ws.heatwise('rooms/update', { room_id: lounge.id, override_policy: { type: 'fixed_duration', duration_min: 75 } });
    const sourceBefore = await world.roomById(lounge.id);
    const split = new SplitRoomPage(adminPage, lounge.id);
    await split.goto();
    await expectCleanLayout(adminPage, 'S-06 Split room');

    // Validation: a name that exists, nothing moved, everything moved.
    await split.newName.fill('Study');
    await split.zone('Lounge right thermostat').check();
    await expect(split.start).toBeDisabled();
    await expect(split.error('Name of the new room')).toContainText('A room with this name already exists.');
    await split.zone('Lounge left thermostat').check();
    await expect(adminPage.getByText('At least one thermostat must stay in this room.')).toBeVisible();
    await split.zone('Lounge left thermostat').uncheck();
    await split.newName.fill('Lounge annex');
    await split.sensor(/Humidity/).check();
    await expect(split.start).toBeEnabled();

    await split.start.click();
    await expect(split.confirmDialog).toContainText('Move 1 thermostat to the new room Lounge annex? It starts with a copy of the schedule and settings of Lounge.');
    await expectCleanLayout(adminPage, 'S-06 split confirmation', '[role="alertdialog"]');
    await split.confirmDialog.getByRole('button', { name: 'Split room' }).click();
    await new RoomManagementPage(adminPage).waitUntilReady().catch(() => undefined);

    await expect.poll(async () => (await world.rooms(false)).some((r) => r.name === 'Lounge annex')).toBe(true);
    const annex = await world.room('Lounge annex');
    const source = await world.roomById(lounge.id);
    expect(source?.zones.map((z) => z.entity_id)).toEqual([THERMOSTATS.loungeLeft.climate]);
    expect(source?.sensors.humidity).toBeNull();
    expect(source?.sensors.temperature).toBe(THERMOSTATS.loungeLeft.sensor);
    expect(annex.zones.map((z) => z.entity_id)).toEqual([THERMOSTATS.loungeRight.climate]);
    expect(annex.sensors.humidity).toBe('sensor.lounge_humidity_sensor');
    expect(annex.id).not.toBe(lounge.id);
    expect(annex.schedule_id).not.toBe(lounge.schedule_id);
    // Settings are copied (04 § Operations, Split room step 2).
    expect(annex.override_policy).toEqual(sourceBefore?.override_policy);
    expect(annex.presence_enabled).toBe(sourceBefore?.presence_enabled);

    const doc = await world.export(false);
    expect(doc.schedules[annex.schedule_id]?.['days']).toEqual(doc.schedules[lounge.schedule_id]?.['days']);
    for (const room of [source, annex]) {
      const entities = await world.roomEntities(room?.id ?? '');
      await expect.poll(async () => (await ha.rest.state(entities['climate'] ?? ''))?.state, { message: `${room?.name} climate entity` }).toBeTruthy();
    }
  });

  /**
   * @scenario Reorder rooms with Move up / Move down; Home follows
   * @when the admin moves Study up
   * @then the order is saved on the server, announced to screen readers, kept after a reload and used by Home
   */
  test('Reorder persists and the Home list follows the new order (FR-101, FR-522, IR-22, IR-25)', { tag: '@critical' }, async ({ adminPage, world }) => {
    const rooms = new RoomManagementPage(adminPage);
    await rooms.goto();
    await expect.poll(() => rooms.activeNames()).toEqual(['Bathroom', 'Lounge', 'Study']);
    await expect(rooms.moveUp('Bathroom')).toBeDisabled();
    await expect(rooms.moveDown('Study')).toBeDisabled();

    await rooms.moveUp('Study').focus();
    await adminPage.keyboard.press('Enter');
    await expect(adminPage.getByText('Study moved to position 2 of 3')).toBeAttached();
    await expect.poll(async () => (await world.activeRooms()).map((r) => r.name)).toEqual(['Bathroom', 'Study', 'Lounge']);

    await adminPage.reload();
    await rooms.waitUntilReady();
    await expect.poll(() => rooms.activeNames()).toEqual(['Bathroom', 'Study', 'Lounge']);

    await adminPage.goto('/heatwise/');
    const tiles = adminPage.getByRole('list', { name: 'Rooms' }).getByRole('link');
    await expect(tiles).toHaveCount(3);
    const names = (await tiles.allInnerTexts()).map((t) => t.split(/\r?\n/)[0] ?? '');
    expect(names.map((n) => /Bathroom|Study|Lounge/.exec(n)?.[0])).toEqual(['Bathroom', 'Study', 'Lounge']);
  });

  /**
   * @scenario Two admins edit the same room (revision conflict)
   * @when the other admin renames Lounge after this admin opened the editor
   * @then Save shows "changed elsewhere": Keep editing leaves the draft, Reload shows the other version,
   *       Overwrite stores this admin's version
   */
  test('A revision conflict on save offers Keep editing, Reload and Overwrite (FR-101, FR-012, IR-11)', { tag: '@edge' }, async ({ adminPage, ha, world }) => {
    const lounge = await world.room('Lounge');
    const editor = new RoomEditorPage(adminPage, lounge.id);
    await editor.goto();

    await ha.ws.heatwise('rooms/update', { room_id: lounge.id, name: 'Lounge (other admin)' });
    await editor.name.fill('Lounge (mine)');
    await editor.save.click();
    await expect(editor.conflictDialog).toBeVisible();
    await expectCleanLayout(adminPage, 'S-06 revision conflict', '[role="alertdialog"]');
    await expect(editor.conflictDialog.getByRole('button', { name: 'Keep editing' })).toBeFocused();
    expect((await world.roomById(lounge.id))?.name).toBe('Lounge (other admin)');

    await editor.conflictDialog.getByRole('button', { name: 'Keep editing' }).click();
    await expect(editor.name).toHaveValue('Lounge (mine)');

    await editor.save.click();
    await editor.conflictDialog.getByRole('button', { name: 'Reload' }).click();
    await expect(editor.name).toHaveValue('Lounge (other admin)');
    expect((await world.roomById(lounge.id))?.name).toBe('Lounge (other admin)');

    await ha.ws.heatwise('rooms/update', { room_id: lounge.id, away_temp: 15 });
    await editor.name.fill('Lounge (mine again)');
    await editor.save.click();
    await editor.conflictDialog.getByRole('button', { name: 'Overwrite' }).click();
    await expect(editor.shell.toast('Lounge (mine again) saved')).toBeVisible();
    expect((await world.roomById(lounge.id))?.name).toBe('Lounge (mine again)');
  });

  /**
   * @scenario Prompts: choose a room, ignore, and a thermostat added to Home Assistant at runtime
   * @given Garage and Workshop are waiting
   * @when the admin adds Garage to Study with Choose room…, ignores Workshop, and a new thermostat "Cellar" appears in HA
   * @then Study gets the second zone, the ignored thermostat is not offered again (also after a reload), and the new
   *       thermostat shows up live as "New thermostat: Cellar"
   * @when Cellar is put into the Study area in HA
   * @then the prompt becomes "New thermostat in Study: add to a room?" with "Add to \"Study\"" and accepting adds it
   */
  test('Prompts: Choose room, Ignore, a runtime thermostat and an area change re-evaluating it (FR-113, FR-114, FR-115, FR-124, FR-542, IR-25)', { tag: '@critical' }, async ({ adminPage, ha, world }) => {
    const rooms = new RoomManagementPage(adminPage);
    await rooms.goto();

    await rooms.prompt('Garage thermostat').getByRole('button', { name: 'Choose room…' }).click();
    const sheet = new ChooseRoomSheet(adminPage);
    await expect(sheet.root).toBeVisible();
    await expectCleanLayout(adminPage, 'S-06 Choose room sheet', '[role="dialog"]');
    await sheet.pick('Study');
    await expect(rooms.shell.toast('Added to Study')).toBeVisible();
    const study = await world.room('Study');
    expect(study.zones.map((z) => z.entity_id)).toEqual([THERMOSTATS.study.climate, GARAGE.climate]);
    await expect(rooms.prompt('Garage thermostat')).toHaveCount(0);

    await rooms.prompt('Workshop thermostat').getByRole('button', { name: 'Ignore' }).click();
    await expect(rooms.shell.toast('Thermostat ignored')).toBeVisible();
    await expect(rooms.promptsRegion).toHaveCount(0);
    expect(await world.suggestions()).toMatchObject({ pending: [], ignored_count: 1 });
    await adminPage.reload();
    await rooms.waitUntilReady();
    await expect(rooms.promptsRegion).toHaveCount(0);
    await adminPage.goto('/heatwise/settings');
    await expect(new SettingsPage(adminPage).newThermostatDot).toHaveCount(0);

    // A thermostat added to Home Assistant while the app is open (detection debounce 5 s, 04 § Event sources).
    await rooms.goto();
    const cellar = await world.addThermostat('Cellar');
    const prompt = rooms.prompt('New thermostat: Cellar');
    await expect(prompt).toBeVisible({ timeout: 30_000 });
    expect((await world.suggestions()).pending).toMatchObject([{ entity_id: cellar.entityId, area_id: null, kind: 'new_room' }]);

    await ha.ws.assignArea(cellar.entityId, 'study');
    await expect
      .poll(async () => (await world.suggestions()).pending, { timeout: 30_000, message: 'the suggestion is re-evaluated in place' })
      .toMatchObject([{ entity_id: cellar.entityId, area_id: 'study', kind: 'add_to_room', target_room_id: study.id }]);
    // STATE-BUG-1 (fixed in p8): the `suggestions` event (pending_count unchanged) reloads the open list, so the prompt changes live,
    // without a reload or a new visit of the screen.
    const inArea = rooms.prompt('New thermostat in Study: add to a room?');
    await expect(inArea).toBeVisible();
    await inArea.getByRole('button', { name: 'Add to "Study"' }).click();
    await expect(rooms.shell.toast('Added to Study')).toBeVisible();
    expect((await world.room('Study')).zones.map((z) => z.entity_id)).toContain(cellar.entityId);
    await expect(rooms.promptsRegion).toHaveCount(0);
  });
});
