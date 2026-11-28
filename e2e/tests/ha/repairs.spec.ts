/**
 * Heatwise's Repairs issues in Settings -> Repairs (docs/04 § Repairs, § Issues raised by Heatwise). Each MVP issue that can
 * be provoked against the simulated home is made to appear, its title and text are compared with the documented ones
 * (`translations/en.json`), its fix flow is run where one exists, and the issue must clear. The two slow unavailability issues
 * are in `repairs-unavailable.spec.ts`; the ones that need a thermostat that refuses writes are listed as not covered in
 * `coverage/ha.md` (unit tests cover them).
 *
 * World: each test that changes entities, rooms, settings or the Store calls `world.requireHardReset()`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, HA_PROJECTS, HA_PROJECT_REASON } from '../../fixtures/ha';
import type { HaApi } from '../../fixtures/options';
import { RepairsPage } from '../../pages/ha/ha-frontend';
import { rooms, suggestions } from '../../pages/ha/support';
import { THERMOSTATS } from '../../lib/sim-data';
import { waitUntil } from '../../lib/ha-env';

const issuesOf = async (ha: HaApi) => (await ha.ws.repairsIssues()).filter((i) => i.domain === 'heatwise');
const ids = async (ha: HaApi) => (await issuesOf(ha)).map((i) => i.issue_id);

test.describe('Heatwise Repairs issues in Home Assistant', () => {
  // Every test ends with a hard reset (snapshot restore + Home Assistant start, about 40 s) inside its own time budget.
  test.describe.configure({ timeout: 180_000 });
  test.beforeEach(({}, testInfo) => {
    test.skip(!HA_PROJECTS.includes(testInfo.project.name), HA_PROJECT_REASON);
    testInfo.annotations.push({ type: 'projects', description: HA_PROJECT_REASON });
  });

  /**
   * Given first setup with a tado_homekit zone (Bathroom) in the seed
   * When the admin opens Settings -> Repairs, reads the issue, runs its fix flow and confirms
   * Then "Check the Tado app settings" (WARNING, fixable) lists the five items, Submit acknowledges it and the issue clears; adding
   *      another tado_homekit zone raises it again
   */
  test('FR-013 FR-015: tado_settings_check shows the checklist, confirming clears it, a new tado_homekit zone raises it again', { tag: ['@e2e', '@critical'] }, async ({ ha, haPage, world }) => {
    world.requireHardReset();
    const issue = (await issuesOf(ha)).find((i) => i.issue_id === 'tado_settings_check')!;
    expect(issue).toMatchObject({ severity: 'warning', is_fixable: true });

    const p = await haPage('admin');
    const repairs = new RepairsPage(p);
    await repairs.open();
    await repairs.openIssue('Check the Tado app settings');
    // The fix flow opens on its confirm step: the full checklist, items 1-5 of docs/08 § Tado app settings.
    await expect(repairs.dialog).toContainText('Manual Control on the tado° device = Timer, 2 hours.');
    await expect(repairs.dialog).toContainText('A fallback Smart Schedule in every room, without Off blocks.');
    await expect(repairs.dialog).toContainText('Open Window Detection.');
    await expect(repairs.dialog).toContainText('Geofencing and automatic Home/Away off,');
    await expect(repairs.dialog).toContainText('Early Start off in every room.');
    await repairs.dialog.getByRole('button', { name: 'Submit' }).click();

    await expect.poll(() => ids(ha)).not.toContain('tado_settings_check');
    // A new tado_homekit zone is newer than the acknowledgement: the issue comes back (FR-013).
    await ha.ws.heatwise('rooms/create', { name: 'Garage', zones: [{ entity_id: THERMOSTATS.garage.climate, profile: 'tado_homekit' }] });
    await expect.poll(() => ids(ha)).toContain('tado_settings_check');
  });

  /**
   * Given general.new_device_repairs_issue is off (default) and two thermostats without an area
   * When the setting is switched on, and the admin runs "Create room <device>" on one of them in Settings -> Repairs
   * Then no issue exists while it is off (FR-116); with it on, each suggestion has a fixable issue with the no-area text, the fix creates
   *      a room named after the device with that thermostat, and its issue clears while the other stays
   */
  test('FR-116 FR-124: a thermostat without an area raises "New thermostat" (only when enabled); Create room makes a room named after the device', { tag: ['@e2e', '@critical'] }, async ({ ha, haPage, world }) => {
    world.requireHardReset();
    expect((await ids(ha)).filter((i) => i.startsWith('new_climate_'))).toEqual([]);
    await ha.ws.heatwise('settings/set', { settings: { general: { new_device_repairs_issue: true } } });
    await expect.poll(async () => (await issuesOf(ha)).filter((i) => i.issue_id.startsWith('new_climate_')).length).toBe(2);
    for (const i of (await issuesOf(ha)).filter((x) => x.issue_id.startsWith('new_climate_'))) {
      expect(i).toMatchObject({ severity: 'warning', is_fixable: true, translation_key: 'new_climate_no_area' });
    }

    const p = await haPage('admin');
    const repairs = new RepairsPage(p);
    await repairs.open();
    await repairs.openIssue('New thermostat: Workshop thermostat');
    await expect(repairs.dialog).toContainText('Workshop thermostat (climate.workshop_thermostat) is new and has no area; create a room?');
    await expect(repairs.choice('Create room Workshop thermostat')).toBeVisible();
    await expect(repairs.choice('Ignore')).toBeVisible();
    await repairs.choice('Create room Workshop thermostat').click();

    await expect.poll(async () => (await rooms(ha)).map((r) => r.name)).toContain('Workshop thermostat');
    const room = (await rooms(ha)).find((r) => r.name === 'Workshop thermostat')!;
    expect(room.zones.map((z) => z.entity_id)).toEqual([THERMOSTATS.workshop.climate]);
    await expect.poll(async () => (await issuesOf(ha)).filter((i) => i.issue_id.startsWith('new_climate_')).length).toBe(1);
    expect((await suggestions(ha)).pending.map((s) => s.entity_id)).toEqual([THERMOSTATS.garage.climate]);
  });

  /**
   * Given a thermostat that gets the area of an existing room (Garage -> Study's area)
   * When the admin runs the Repairs fix "Add to Study"
   * Then the issue says it is new and offers adding it to Study, the thermostat becomes a second zone of Study and the issue clears
   */
  test('FR-113 FR-114 FR-116: a thermostat in an existing room\'s area raises "add it to <room>?" and Add to <room> adds it as a zone', { tag: ['@e2e', '@critical'] }, async ({ ha, haPage, world }) => {
    world.requireHardReset();
    await ha.ws.heatwise('settings/set', { settings: { general: { new_device_repairs_issue: true } } });
    const areas = await ha.ws.send<{ area_id: string; name: string }[]>('config/area_registry/list');
    await ha.ws.assignArea(THERMOSTATS.garage.climate, areas.find((a) => a.name === 'Study')!.area_id);
    await expect
      .poll(async () => (await issuesOf(ha)).find((i) => i.translation_key === 'new_climate_add_to_room')?.issue_id ?? null, { timeout: 30_000 })
      .not.toBeNull();

    const p = await haPage('admin');
    const repairs = new RepairsPage(p);
    await repairs.open();
    await repairs.openIssue('New thermostat: Garage thermostat');
    await expect(repairs.dialog).toContainText('Garage thermostat (climate.garage_thermostat) is new; add it to Study?');
    await expect(repairs.choice('Add to Study')).toBeVisible();
    await repairs.choice('Add to Study').click();

    await expect
      .poll(async () => (await rooms(ha)).find((r) => r.name === 'Study')!.zones.map((z) => z.entity_id).sort())
      .toEqual([THERMOSTATS.garage.climate, THERMOSTATS.study.climate].sort());
    await expect.poll(async () => (await issuesOf(ha)).filter((i) => i.translation_key === 'new_climate_add_to_room')).toHaveLength(0);
  });

  /**
   * Given a thermostat that moves into a new area that has no room (Garage -> "Cellar")
   * When the admin runs the fix and chooses Ignore
   * Then the issue offers "Create room Cellar" and Ignore, Ignore records the thermostat as ignored (no suggestion, no issue, no room)
   */
  test('FR-115 FR-116: a thermostat in a new area raises "create a room?"; Ignore records it as ignored and clears the issue', { tag: ['@e2e', '@edge'] }, async ({ ha, haPage, world }) => {
    world.requireHardReset();
    await ha.ws.heatwise('settings/set', { settings: { general: { new_device_repairs_issue: true } } });
    const cellar = await ha.ws.createArea('Cellar');
    await ha.ws.assignArea(THERMOSTATS.garage.climate, cellar);
    await expect
      .poll(async () => (await issuesOf(ha)).find((i) => i.translation_key === 'new_climate_new_room')?.issue_id ?? null, { timeout: 30_000 })
      .not.toBeNull();
    const ignoredBefore = (await suggestions(ha)).ignored_count;

    const p = await haPage('admin');
    const repairs = new RepairsPage(p);
    await repairs.open();
    await repairs.openIssue('New thermostat: Garage thermostat');
    await expect(repairs.dialog).toContainText('Garage thermostat (climate.garage_thermostat) is new in Cellar; create a room?');
    await expect(repairs.choice('Create room Cellar')).toBeVisible();
    await repairs.choice('Ignore').click();

    await expect.poll(async () => (await issuesOf(ha)).filter((i) => i.translation_key === 'new_climate_new_room')).toHaveLength(0);
    const s = await suggestions(ha);
    expect(s.ignored_count).toBe(ignoredBefore + 1);
    expect(s.pending.map((x) => x.entity_id)).not.toContain(THERMOSTATS.garage.climate);
    expect((await rooms(ha)).map((r) => r.name)).not.toContain('Cellar');
  });

  /**
   * Given a Lounge thermostat, the only thermostat of Study and the only one of Bathroom are removed from the entity registry
   * When the admin runs each room's fix: "Remove it from the room" (Lounge), "Remove it from the room" (Study), "Keep waiting" (Bathroom)
   * Then each issue is ERROR and fixable with the room's text; Lounge loses the zone and its issue clears; Study cannot lose its only
   *      zone (abort text); Bathroom's issue is dismissed and the reference is kept
   */
  test('FR-118: zone_missing offers Remove / Keep waiting; a room cannot lose its last zone', { tag: ['@e2e', '@critical'] }, async ({ ha, haPage, world }) => {
    world.requireHardReset();
    const before = Object.fromEntries((await rooms(ha)).map((r) => [r.name, r]));
    for (const entity of [THERMOSTATS.loungeRight.climate, THERMOSTATS.study.climate, THERMOSTATS.bathroom.climate]) {
      await ha.ws.send('config/entity_registry/remove', { entity_id: entity });
    }
    await expect.poll(async () => (await issuesOf(ha)).filter((i) => i.issue_id.startsWith('zone_missing_')).length, { timeout: 30_000 }).toBe(3);
    for (const i of (await issuesOf(ha)).filter((x) => x.issue_id.startsWith('zone_missing_'))) {
      expect(i).toMatchObject({ severity: 'error', is_fixable: true });
    }

    const p = await haPage('admin');
    const repairs = new RepairsPage(p);
    await repairs.open();

    await repairs.openIssue('A device of the room Lounge is missing');
    await expect(repairs.dialog).toContainText('These entities of the room Lounge no longer exist in Home Assistant: climate.lounge_right_thermostat.');
    await expect(repairs.choice('Keep waiting')).toBeVisible();
    await repairs.choice('Remove it from the room').click();
    await expect.poll(async () => (await rooms(ha)).find((r) => r.name === 'Lounge')!.zones.map((z) => z.entity_id)).toEqual([THERMOSTATS.loungeLeft.climate]);
    await expect.poll(async () => ids(ha)).not.toContain(`zone_missing_${before['Lounge']!.id}`);

    await repairs.open();
    await repairs.openIssue('A device of the room Study is missing');
    await repairs.choice('Remove it from the room').click();
    await expect(repairs.dialog).toContainText('Every thermostat of this room is missing, so none can be removed. Delete the room in the Heatwise app instead.');
    await repairs.dialog.getByRole('button', { name: /Close|OK|Finish/ }).first().click();
    expect((await rooms(ha)).find((r) => r.name === 'Study')!.zones).toHaveLength(1);
    expect(await ids(ha)).toContain(`zone_missing_${before['Study']!.id}`);

    await repairs.open();
    await repairs.openIssue('A device of the room Bathroom is missing');
    await repairs.choice('Keep waiting').click();
    await expect(repairs.dialog).toContainText('Heatwise keeps the references and waits for the devices to come back. The issue is dismissed.');
    await expect
      .poll(async () => (await issuesOf(ha)).find((i) => i.issue_id === `zone_missing_${before['Bathroom']!.id}`)?.ignored)
      .toBe(true);
    expect((await rooms(ha)).find((r) => r.name === 'Bathroom')!.zones).toHaveLength(1);
  });

  /**
   * Given a Home Assistant backup/import whose lease settings break the 20-minute margin (interval 110 min, timer 120 min)
   * When it is imported (IM-4: loadable, the margin is only enforced by settings/set)
   * Then Settings -> Repairs shows "Heatwise lease settings are invalid" (ERROR, not fixable) with the values, and fixing the settings clears it
   */
  test('FR-229: lease_config_invalid appears after an import that breaks the margin and clears when the settings are fixed', { tag: ['@e2e', '@edge'] }, async ({ ha, haPage, world }) => {
    world.requireHardReset();
    const doc = await ha.ws.heatwise<{ settings: { lease: { interval_min: number } } }>('export');
    const invalid = JSON.parse(JSON.stringify(doc)) as typeof doc;
    invalid.settings.lease.interval_min = 110;
    await ha.ws.heatwise('import', { document: invalid, mode: 'replace', dry_run: false });
    await expect.poll(async () => ids(ha), { timeout: 30_000 }).toContain('lease_config_invalid');
    const issue = (await issuesOf(ha)).find((i) => i.issue_id === 'lease_config_invalid')!;
    expect(issue).toMatchObject({ severity: 'error', is_fixable: false });

    const p = await haPage('admin');
    const repairs = new RepairsPage(p);
    await repairs.open();
    await repairs.openIssue('Heatwise lease settings are invalid');
    await expect(repairs.dialog).toContainText('The lease renewal interval (110 min) must be at least 20 minutes shorter than the timer (120 min)');
    await repairs.dialog.getByRole('button', { name: /Close|Ignore/ }).first().click();

    await ha.ws.heatwise('settings/set', { settings: { lease: { interval_min: 90 } } });
    await expect.poll(async () => ids(ha)).not.toContain('lease_config_invalid');
  });

  /**
   * Given the Store file is written by a newer Heatwise (data version 99) while Home Assistant is stopped
   * When Home Assistant starts
   * Then Heatwise does not load, shows "Heatwise data is newer than this version" (CRITICAL, not fixable) with both versions in
   *      Repairs, and the file is not touched (04 Store versioning rule 8)
   */
  test('FR-822: store_version_unsupported stops Heatwise, names both versions and leaves the file untouched', { tag: ['@e2e', '@edge'] }, async ({ env, container, haPage, world }) => {
    world.requireHardReset();
    await container.stop();
    const file = join(env.inst.configDir, '.storage', 'heatwise');
    const doc = JSON.parse(readFileSync(file, 'utf8')) as { version: number };
    doc.version = 99;
    const written = JSON.stringify(doc, null, 2);
    writeFileSync(file, written);
    await container.start(false);
    const session = await waitForSession(env);
    try {
      await expect
        .poll(async () => (await session.ws.repairsIssues()).filter((i) => i.domain === 'heatwise').map((i) => i.issue_id), { timeout: 60_000 })
        .toContain('store_version_unsupported');
      const issue = (await session.ws.repairsIssues()).find((i) => i.issue_id === 'store_version_unsupported')!;
      expect(issue).toMatchObject({ severity: 'critical', is_fixable: false });
      await expect(session.ws.heatwise('rooms/list')).rejects.toMatchObject({ code: 'not_loaded' });

      const p = await haPage('admin');
      const repairs = new RepairsPage(p);
      await repairs.open();
      await repairs.openIssue('Heatwise data is newer than this version');
      await expect(repairs.dialog).toContainText('data version 99');
      await expect(repairs.dialog).toContainText('this release supports up to version 1');
      expect(readFileSync(file, 'utf8')).toBe(written);
    } finally {
      session.close();
    }
  });

  /**
   * Given the Store file holds data that fails validation (a temperature range of the wrong type) while Home Assistant is stopped
   * When Home Assistant starts
   * Then Heatwise does not load and Repairs shows "Heatwise could not migrate its data" (CRITICAL, not fixable) with the reason
   */
  test('FR-821: store_migration_failed stops Heatwise on invalid data and says why', { tag: ['@e2e', '@edge'] }, async ({ env, container, haPage, world }) => {
    world.requireHardReset();
    await container.stop();
    const file = join(env.inst.configDir, '.storage', 'heatwise');
    const doc = JSON.parse(readFileSync(file, 'utf8')) as { data: { settings: { general: { temp_min: unknown } } } };
    doc.data.settings.general.temp_min = 'warm';
    writeFileSync(file, JSON.stringify(doc, null, 2));
    await container.start(false);
    const session = await waitForSession(env);
    try {
      await expect
        .poll(async () => (await session.ws.repairsIssues()).filter((i) => i.domain === 'heatwise').map((i) => i.issue_id), { timeout: 60_000 })
        .toContain('store_migration_failed');
      const issue = (await session.ws.repairsIssues()).find((i) => i.issue_id === 'store_migration_failed')!;
      expect(issue).toMatchObject({ severity: 'critical', is_fixable: false });
      await expect(session.ws.heatwise('rooms/list')).rejects.toMatchObject({ code: 'not_loaded' });

      const p = await haPage('admin');
      const repairs = new RepairsPage(p);
      await repairs.open();
      await repairs.openIssue('Heatwise could not migrate its data');
      await expect(repairs.dialog).toContainText('Heatwise stopped because migrating or validating its stored data failed');
    } finally {
      session.close();
    }
  });
});

/** A session as soon as Home Assistant answers (Heatwise may not have loaded: the Store tests expect exactly that). */
async function waitForSession(env: { session: (role?: 'admin') => Promise<{ rest: unknown; ws: { repairsIssues: () => Promise<{ issue_id: string; domain: string; severity: string; is_fixable: boolean }[]>; heatwise: (c: string, p?: Record<string, unknown>) => Promise<unknown> }; close: () => void }> }) {
  return waitUntil('Home Assistant to accept a login', async () => env.session('admin').catch(() => null), 180_000, 2000);
}
