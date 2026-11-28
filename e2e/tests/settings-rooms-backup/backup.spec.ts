import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { THERMOSTATS } from '../../lib/sim-data';
import { expect, test, type ExportDocument, type World } from '../../fixtures/settings-rooms-backup';
import { BackupPage } from '../../pages/settings-rooms-backup/backup.page';
import { expectCleanLayout } from '../../pages/settings-rooms-backup/layout';

const GARAGE = THERMOSTATS.garage.climate;

type Doc = ExportDocument;
type Rec = Record<string, unknown>;

/** A copy of `source` as a new room (new UUIDs for room and schedule) on `zone`. */
function addRoom(doc: Doc, source: string, name: string, zone: string): { roomId: string; scheduleId: string } {
  const roomId = randomUUID();
  const scheduleId = randomUUID();
  const room = structuredClone(doc.rooms[source]) as Rec;
  Object.assign(room, {
    id: roomId,
    name,
    sort_order: Object.keys(doc.rooms).length,
    area_id: null,
    zones: [{ entity_id: zone, profile: 'generic' }],
    zone_write_mode: 'all',
    primary_zone: null,
    sensors: { temperature: null, humidity: null, window_contacts: [] },
    schedule_id: scheduleId,
    fallback_schedule_id: null,
  });
  const schedule = structuredClone(doc.schedules[String(room['schedule_id'])] ?? doc.schedules[Object.keys(doc.schedules)[0] ?? '']) as Rec;
  doc.rooms[roomId] = room;
  doc.schedules[scheduleId] = { ...schedule, id: scheduleId, room_id: roomId, kind: 'room', deleted_at: null };
  return { roomId, scheduleId };
}

function scheduleOf(doc: Doc, roomId: string): Rec {
  const scheduleId = String((doc.rooms[roomId] as Rec)['schedule_id']);
  return doc.schedules[scheduleId] as Rec;
}

/** Changes Monday's second block of a room's schedule to `target` (in the document). */
function setMondayMorning(doc: Doc, roomId: string, target: number): void {
  const days = scheduleOf(doc, roomId)['days'] as Record<string, { start: string; target: number | string }[]>;
  const monday = days['mon'] ?? [];
  const block = monday.find((b) => b.start === '06:30') ?? monday[1];
  if (block) block.target = target;
}

async function serverState(world: World) {
  return {
    rooms: await world.rooms(true),
    settings: await world.settings(),
    doc: { ...(await world.export(true)), exported_at: '' },
    revision: await world.configRevision(),
  };
}

/**
 * @feature S-09 Export and import (docs/05 § S-09, docs/10 § JSON export format and § Import rules, docs/04 export/import)
 * Download a backup, preview an import without changing anything, re-map missing devices, restore in replace and
 * merge mode, and refuse bad files. The server's own state (`heatwise/rooms/list`, `heatwise/export`, settings,
 * schedules) and Home Assistant's entities are asserted after every import.
 */
test.describe('S-09 Backup', { tag: '@e2e' }, () => {
  /**
   * @scenario Download a backup: file name, content type, JSON shape, no secrets
   * @given a room is archived
   * @when the admin downloads a backup without and then with archived rooms
   * @then the file is heatwise-export-<date>.json, typed application/json, matches the integration's export,
   *       follows 10 § JSON export format (no devices, meta, runtime state, learned data or secrets)
   * @and the screen lists in plain words what the file does not contain
   */
  test('Export downloads heatwise-export-<date>.json with the documented shape and no secrets (FR-801, FR-536, FR-803, IM-9, IR-25)', { tag: '@critical' }, async ({ adminPage, ha, world }) => {
    const backup = new BackupPage(adminPage);
    // Capture the blob type of the generated file: a Playwright download does not expose its content type.
    await adminPage.addInitScript(() => {
      const w = window as unknown as { __blobTypes: string[] };
      w.__blobTypes = [];
      const create = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (obj: Blob | MediaSource): string => {
        if (obj instanceof Blob) w.__blobTypes.push(obj.type);
        return create(obj);
      };
    });
    const study = await world.room('Study');
    await ha.ws.heatwise('rooms/delete', { room_id: study.id });
    await backup.goto();
    await expect(backup.excludedItems).toHaveCount(6);
    await expect(backup.excludedItems.first()).toHaveText('Paired phones, their keys and pairing codes.');
    await expectCleanLayout(adminPage, 'S-09 Backup');

    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
    const downloadPromise = adminPage.waitForEvent('download');
    await backup.download.click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe(`heatwise-export-${today}.json`);
    const path = await download.path();
    const text = readFileSync(path, 'utf8');
    const doc = JSON.parse(text) as Doc & Rec;
    expect(await adminPage.evaluate(() => (window as unknown as { __blobTypes: string[] }).__blobTypes)).toContain('application/json');
    await expect(backup.shell.toast(`Saved heatwise-export-${today}.json.`)).toBeVisible();

    // Envelope and parts of 10 § JSON export format; the file is what the integration exports.
    const expected = await world.export(false);
    expect(doc['format']).toBe('heatwise-export');
    expect(doc['format_version']).toBe(1);
    expect(Object.keys(doc).sort()).toEqual(['exported_at', 'exported_by_integration_version', 'format', 'format_version', 'rooms', 'schedules', 'settings']);
    expect({ ...doc, exported_at: '' }).toEqual({ ...expected, exported_at: '' });
    const info = await ha.ws.heatwise<{ integration_version: string; user: { id: string } }>('info');
    expect(doc['exported_by_integration_version']).toBe(info.integration_version);
    expect(Object.values(doc.rooms).map((r) => r['name']).sort()).toEqual(['Bathroom', 'Lounge']);
    expect(text).not.toContain('Study');

    // Excluded by 10 § Explicitly excluded: devices, secrets, users, runtime state, learned data, home location.
    expect(doc.settings['devices']).toBeUndefined();
    expect(JSON.stringify(doc.settings['presence'] ?? {})).not.toContain('"home"');
    for (const room of Object.values(doc.rooms)) {
      for (const field of ['revision', 'created_at', 'updated_at']) expect(room, `room.${field}`).not.toHaveProperty(field);
      expect(room).toHaveProperty('deleted_at', null);
    }
    for (const schedule of Object.values(doc.schedules)) {
      for (const field of ['revision', 'updated_at', 'updated_by_user_id']) expect(schedule, `schedule.${field}`).not.toHaveProperty(field);
    }
    for (const forbidden of ['devices', 'meta', 'global', 'overrides', 'zone_state', 'presence', 'suggestions', 'heating_model', 'mirror']) {
      expect(doc, forbidden).not.toHaveProperty(forbidden);
    }
    expect(text).not.toMatch(/webhook|hmac|pairing|refresh_token|access_token|secret|password|"key"|"kid"/i);
    expect(text).not.toContain(info.user.id);

    // Archived rooms only on request; they keep their deleted_at (10 § Notes).
    await backup.includeArchived.click();
    await expect(backup.includeArchived).toBeChecked();
    const second = adminPage.waitForEvent('download');
    await backup.download.click();
    const withArchived = JSON.parse(readFileSync(await (await second).path(), 'utf8')) as Doc;
    const archivedRoom = withArchived.rooms[study.id] as Rec | undefined;
    expect(archivedRoom?.['name']).toBe('Study');
    expect(archivedRoom?.['deleted_at']).not.toBeNull();
    expect(withArchived.schedules[study.schedule_id]).toBeDefined();
  });

  /**
   * @scenario Import dry run: a summary, and nothing changes on the server
   * @given an export in which Study is renamed, a Spare room is added and the frost temperature differs
   * @when the admin chooses the file in Merge mode and previews it, then cancels
   * @then the preview shows what would change, the integration was asked with dry_run, and rooms, schedules,
   *       settings and the configuration revision are exactly as before
   */
  test('Import dry run shows the integration preview and changes nothing (FR-536, FR-802, FR-803, IM-4, IM-8, IR-25)', { tag: '@critical' }, async ({ adminPage, world }) => {
    const doc = await world.export(false);
    const study = await world.room('Study');
    (doc.rooms[study.id] as Rec)['name'] = 'Study (from file)';
    addRoom(doc, study.id, 'Spare', GARAGE);
    (doc.settings['general'] as Rec)['frost_protection_temp'] = 9;
    const before = await serverState(world);

    const backup = new BackupPage(adminPage);
    await backup.goto();
    await backup.pickFile('household.json', JSON.stringify(doc));
    await expect(adminPage.getByText(/^household\.json \(/)).toBeVisible();
    await backup.chooseMode('Merge');
    await backup.previewButton.click();
    await expect(adminPage.getByRole('heading', { name: 'Preview', exact: true })).toBeVisible();
    await expect(adminPage.getByRole('heading', { name: 'What will change' })).toBeVisible();
    await expect(backup.summary('Rooms added')).toHaveText('1');
    await expect(backup.summary('Rooms updated')).toHaveText('1');
    await expect(backup.confirmMerge).toBeEnabled();
    await expectCleanLayout(adminPage, 'S-09 import preview');

    expect(await serverState(world)).toEqual(before);
    await backup.cancelImport.click();
    await expect(backup.confirmMerge).toHaveCount(0);
    expect(await serverState(world)).toEqual(before);
  });

  /**
   * @scenario Excluded parts of a file are ignored with a warning (IM-3, IM-9)
   * @given a hand-edited file that carries paired devices, a webhook secret and the home location
   * @when the admin previews and merges it
   * @then the preview warns about the ignored fields, and after the import nothing of it exists on the server
   */
  test('Secrets and runtime parts in a file are ignored with a warning and never imported (IM-3, IM-9, FR-803, FR-801)', { tag: '@edge' }, async ({ adminPage, world, env }) => {
    const doc = await world.export(false) as Doc & Rec;
    doc['devices'] = { 'dev-1': { name: 'Mallory phone', webhook_id: 'abc', key: 'topsecret' } };
    doc['meta'] = { instance_id: 'x' };
    doc.settings['devices'] = { default_allowed_actions: ['boost'] };
    ((doc.settings['presence'] ??= {}) as Rec)['rings'] = { home: { latitude: 1, longitude: 2 } };

    const backup = new BackupPage(adminPage);
    await backup.goto();
    await backup.pickFile('hand-edited.json', JSON.stringify(doc));
    await backup.chooseMode('Merge');
    await backup.previewButton.click();
    await expect(backup.warnings).toBeVisible();
    await expect(backup.warnings).toContainText(/devices|meta|home/i);
    await backup.confirmMerge.click();
    await expect(backup.resultBanner).toBeVisible();

    const after = JSON.stringify(await world.export(true));
    expect(after).not.toContain('topsecret');
    expect(after).not.toContain('Mallory');
    // The Store file itself (written immediately by an import) holds nothing of it either.
    const store = readFileSync(join(env.inst.configDir, '.storage', 'heatwise'), 'utf8');
    expect(store).not.toContain('topsecret');
    expect(store).not.toContain('Mallory');
  });

  /**
   * @scenario Re-map devices that do not exist here, then merge
   * @given a file whose rooms use thermostats and a sensor that this Home Assistant does not have
   * @when the admin previews it
   * @then every missing device is listed with candidates and the confirm button waits for a choice for each one
   * @when the admin maps one thermostat to Garage and skips the rest
   * @then the room with the mapped thermostat is imported with it, the room left without thermostats is
   *       imported switched off, and Home Assistant has the new room's climate entity
   */
  test('Import re-mapping: map to a candidate, skip, and a room left without zones is imported disabled (FR-802, IM-5, IM-10, IR-25)', { tag: '@critical' }, async ({ adminPage, ha, world }) => {
    const doc = await world.export(false);
    const study = await world.room('Study');
    const mapped = addRoom(doc, study.id, 'Old study', 'climate.old_study_thermostat');
    (doc.rooms[mapped.roomId] as Rec)['sensors'] = { temperature: 'sensor.old_study_temperature', humidity: null, window_contacts: [] };
    const ghost = addRoom(doc, study.id, 'Ghost room', 'climate.ghost_thermostat');

    const backup = new BackupPage(adminPage);
    await backup.goto();
    await backup.pickFile('rebuild.json', JSON.stringify(doc));
    await backup.chooseMode('Merge');
    await backup.previewButton.click();
    await expect(adminPage.getByRole('heading', { name: 'Some devices were not found' })).toBeVisible();
    const zoneRow = backup.remap(/climate\.old_study_thermostat/);
    const sensorRow = backup.remap(/sensor\.old_study_temperature/);
    const ghostRow = backup.remap(/climate\.ghost_thermostat/);
    await expect(zoneRow).toBeVisible();
    await expect(sensorRow).toBeVisible();
    await expect(ghostRow).toBeVisible();
    await expect(backup.confirmMerge).toBeDisabled();
    await expect(adminPage.getByText('Choose a replacement or skip for 3 more devices.')).toBeVisible();
    await expectCleanLayout(adminPage, 'S-09 import re-mapping');

    // The candidates are the integration's entity ids (04 `remap_required[].candidates`).
    await backup.chooseRemap(/climate\.old_study_thermostat/, 'climate.garage_thermostat');
    await backup.chooseRemap(/sensor\.old_study_temperature/, 'Skip this one');
    await backup.chooseRemap(/climate\.ghost_thermostat/, 'Skip this one');
    await expect(backup.confirmMerge).toBeEnabled();
    await backup.confirmMerge.click();
    await expect(backup.resultBanner).toBeVisible();

    const rooms = await world.activeRooms();
    const old = rooms.find((r) => r.id === mapped.roomId);
    expect(old?.zones.map((z) => z.entity_id)).toEqual([GARAGE]);
    expect(old?.sensors.temperature).toBeNull();
    expect(old?.enabled).toBe(true);
    const disabled = rooms.find((r) => r.id === ghost.roomId);
    expect(disabled?.zones).toEqual([]);
    expect(disabled?.enabled).toBe(false);
    const entities = await world.roomEntities(mapped.roomId);
    await expect.poll(async () => (await ha.rest.state(entities['climate'] ?? ''))?.state, { message: 'the imported room climate entity in HA' }).toBeTruthy();
  });

  /**
   * @scenario Replace everything: the server and Home Assistant end up exactly as the file says
   * @given a file without Lounge, with Study renamed and re-scheduled, a new Spare room and another frost temperature
   * @when the admin previews it, cancels the confirmation, then confirms it
   * @then the confirmation names the consequence and Cancel changes nothing; afterwards the active rooms, Study's schedule
   *       and the frost temperature are the file's, Study kept its UUID and climate entity, Lounge's entity is gone
   *       and the Spare room's entity exists
   */
  test('Replace restores exactly the file after a confirmation: rooms, schedules, settings and entities (FR-802, FR-803, FR-517, IM-6, IM-8, IR-11, IR-25)', { tag: '@critical' }, async ({ adminPage, ha, world }) => {
    const doc = await world.export(false);
    const lounge = await world.room('Lounge');
    const study = await world.room('Study');
    const studyClimate = (await world.roomEntities(study.id))['climate'] ?? '';
    const loungeClimate = (await world.roomEntities(lounge.id))['climate'] ?? '';
    delete doc.rooms[lounge.id];
    delete doc.schedules[lounge.schedule_id];
    (doc.rooms[study.id] as Rec)['name'] = 'Study (replaced)';
    setMondayMorning(doc, study.id, 21.5);
    const spare = addRoom(doc, study.id, 'Spare', GARAGE);
    (doc.settings['general'] as Rec)['frost_protection_temp'] = 9.5;
    const before = await serverState(world);

    const backup = new BackupPage(adminPage);
    await backup.goto();
    await backup.pickFile('replace.json', JSON.stringify(doc));
    await backup.chooseMode('Replace everything');
    await backup.previewButton.click();
    await expect(backup.confirmReplace).toBeEnabled();
    await expectCleanLayout(adminPage, 'S-09 import preview (replace)');
    await backup.confirmReplace.click();
    await expect(backup.confirmDialog).toContainText('Every room and schedule in Heatwise is replaced by the ones in this file');
    await expectCleanLayout(adminPage, 'S-09 replace confirmation', '[role="alertdialog"]');
    await expect(backup.confirmDialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await backup.confirmDialog.getByRole('button', { name: 'Cancel' }).click();
    expect(await serverState(world)).toEqual(before);

    await backup.confirmReplace.click();
    await backup.confirmDialog.getByRole('button', { name: 'Replace rooms and schedules' }).click();
    await expect(backup.resultBanner).toBeVisible();
    await expect(adminPage.getByRole('heading', { name: 'What changed' })).toBeVisible();
    await expectCleanLayout(adminPage, 'S-09 import result');

    const active = await world.activeRooms();
    expect(active.map((r) => r.name).sort()).toEqual(['Bathroom', 'Spare', 'Study (replaced)']);
    expect(active.find((r) => r.id === study.id)?.name).toBe('Study (replaced)');
    expect(active.find((r) => r.id === spare.roomId)?.zones.map((z) => z.entity_id)).toEqual([GARAGE]);
    expect((await world.settings())['general']?.['frost_protection_temp']).toBe(9.5);
    const schedule = await ha.ws.heatwise<{ schedule: { days: Record<string, { start: string; target: number }[]> } }>('schedules/get', { room_id: study.id });
    expect(schedule.schedule.days['mon']?.find((b) => b.start === '06:30')?.target).toBe(21.5);

    expect((await world.roomEntities(study.id))['climate']).toBe(studyClimate);
    await expect.poll(async () => (await ha.rest.state(studyClimate))?.state, { message: 'Study keeps its climate entity' }).toBeTruthy();
    await expect.poll(() => ha.rest.state(loungeClimate), { message: 'Lounge climate entity removed from HA' }).toBeNull();
    const spareClimate = (await world.roomEntities(spare.roomId))['climate'] ?? '';
    await expect.poll(async () => (await ha.rest.state(spareClimate))?.state, { message: 'Spare climate entity in HA' }).toBeTruthy();
  });

  /**
   * @scenario Merge: update by room UUID, add new rooms, leave the others alone
   * @given a file that changes Study (override policy, a Monday block) and adds Spare
   * @when the admin merges it
   * @then Study is updated in place (same UUID), Spare is added, Bathroom and Lounge are untouched
   *       and the result summary names what changed
   */
  test('Merge updates rooms with the same UUID, adds new ones and leaves the rest (FR-802, FR-803, IM-6, IM-10, IR-25)', { tag: '@critical' }, async ({ adminPage, ha, world }) => {
    const doc = await world.export(false);
    const study = await world.room('Study');
    const baseline = await world.rooms(false);
    (doc.rooms[study.id] as Rec)['override_policy'] = { type: 'fixed_duration', duration_min: 45 };
    setMondayMorning(doc, study.id, 22);
    const spare = addRoom(doc, study.id, 'Spare', GARAGE);

    const backup = new BackupPage(adminPage);
    await backup.goto();
    await backup.pickFile('merge.json', JSON.stringify(doc));
    await backup.chooseMode('Merge');
    await backup.previewButton.click();
    await backup.confirmMerge.click();
    await expect(backup.resultBanner).toBeVisible();
    await expect(backup.summary('Rooms added')).toHaveText('1');
    await expect(backup.summary('Rooms updated')).toBeVisible();
    await backup.done.click();
    await expect(backup.chooseFile).toBeVisible();

    const rooms = await world.activeRooms();
    expect(rooms.map((r) => r.name).sort()).toEqual(['Bathroom', 'Lounge', 'Spare', 'Study']);
    expect(rooms.find((r) => r.id === study.id)?.override_policy).toEqual({ type: 'fixed_duration', duration_min: 45 });
    for (const name of ['Bathroom', 'Lounge']) {
      const was = baseline.find((r) => r.name === name);
      const now = rooms.find((r) => r.name === name);
      expect(now?.id).toBe(was?.id);
      expect(now?.zones).toEqual(was?.zones);
    }
    const schedule = await ha.ws.heatwise<{ schedule: { days: Record<string, { start: string; target: number }[]> } }>('schedules/get', { room_id: study.id });
    expect(schedule.schedule.days['mon']?.find((b) => b.start === '06:30')?.target).toBe(22);
    const spareClimate = (await world.roomEntities(spare.roomId))['climate'] ?? '';
    await expect.poll(async () => (await ha.rest.state(spareClimate))?.state, { message: 'Spare climate entity in HA' }).toBeTruthy();
  });

  /**
   * @scenario Files that cannot be imported are refused with a clear message and change nothing
   * @when the admin chooses text that is not JSON, JSON that is not an export, an export from a newer version,
   *       an export with an invalid schedule and a file over the size limit
   * @then each is explained, none is sent as a real import, and the server state is unchanged
   */
  test('Invalid files are refused with a message and change nothing (FR-802, FR-804, IM-2, IM-3, IM-4, IR-25)', { tag: '@edge' }, async ({ adminPage, world }) => {
    const before = await serverState(world);
    const backup = new BackupPage(adminPage);
    await backup.goto();

    await backup.pickFile('notes.json', 'this is not json');
    await expect(adminPage.getByText('This file is not valid JSON.')).toBeVisible();
    await expect(backup.previewButton).toHaveCount(0);

    await backup.pickFile('list.json', '[1, 2, 3]');
    await expect(adminPage.getByText('This file is not a Heatwise export.')).toBeVisible();

    await backup.pickFile('huge.json', Buffer.alloc(1_100_000, 0x20));
    await expect(adminPage.getByText('This file is too large. Heatwise exports are smaller than 1 MB.')).toBeVisible();

    const newer = { ...(await world.export(false)), format_version: 99 };
    await backup.pickFile('newer.json', JSON.stringify(newer));
    await backup.chooseMode('Merge');
    await backup.previewButton.click();
    await expect(backup.problem.filter({ hasText: 'This file was made by a newer version of Heatwise. Update the integration, then try again.' })).toBeVisible();
    await expect(backup.confirmMerge).toHaveCount(0);

    const broken = await world.export(false);
    const study = await world.room('Study');
    const days = scheduleOf(broken, study.id)['days'] as Record<string, { start: string; target: number }[]>;
    days['mon'] = [{ start: '01:00', target: 20 }];
    await backup.pickFile('broken.json', JSON.stringify(broken));
    await backup.chooseMode('Replace everything');
    await backup.previewButton.click();
    await expect(backup.problem.filter({ hasText: 'The file was not accepted.' })).toBeVisible();
    await expect(backup.problem).toContainText('Nothing was changed.');
    await expect(backup.confirmReplace).toHaveCount(0);
    await expectCleanLayout(adminPage, 'S-09 import refused');

    expect(await serverState(world)).toEqual(before);
  });
});
