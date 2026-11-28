/**
 * Config flow, driven through Home Assistant's own UI (Settings -> Devices & services -> Add integration), as the admin
 * test user, on the test instance only. The Heatwise rooms that result are asserted through the documented WebSocket
 * commands. docs/04 § Config flow; FR-005..FR-010, FR-016, FR-124, FR-011, NFR-003, NFR-005.
 *
 * World: every test starts from a known entry state (removed, or `freshEntry`) and the whole describe block ends with a
 * hard reset (`env:reset` equivalent), because the entry, the rooms and the areas change.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, hardReset, HA_PROJECTS, HA_PROJECT_REASON } from '../../fixtures/ha';
import { IntegrationsPage } from '../../pages/ha/ha-frontend';
import { areaIds, freshEntry, heatwiseEntries, removeHeatwiseEntry, restoreSeedAreas, rooms, suggestions } from '../../pages/ha/support';
import { AREAS, NO_AREA_CLIMATES, THERMOSTATS } from '../../lib/sim-data';

test.describe('Home Assistant config flow', () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(!HA_PROJECTS.includes(testInfo.project.name), HA_PROJECT_REASON);
    testInfo.annotations.push({ type: 'projects', description: HA_PROJECT_REASON });
  });
  test.afterAll(async ({ env }) => {
    await hardReset(env);
  });

  /**
   * Given a Home Assistant without the Heatwise entry, thermostats in areas (Lounge x2, Study, Bathroom) and two without one
   * When the admin adds Heatwise in Settings and submits both steps with every suggested room pre-selected
   * Then the texts are the documented ones, one room per area is created with its zones and sensors, and the two
   *      area-less thermostats are offered as new_room suggestions
   */
  test('FR-005 FR-006 FR-007 FR-008 FR-016 FR-124: the wizard offers one pre-selected room per area and imports them', { tag: ['@e2e', '@critical'] }, async ({ ha, haPage }) => {
    await removeHeatwiseEntry(ha);
    await restoreSeedAreas(ha);
    const p = await haPage('admin');
    const integrations = new IntegrationsPage(p);
    await integrations.open();
    await integrations.startHeatwiseFlow();

    const dialog = integrations.dialog;
    await expect(integrations.setupTitle).toBeVisible();
    await expect(dialog.getByText('Setup prerequisite: Heatwise expects one Home Assistant area per heating room.')).toBeVisible();
    await expect(dialog.getByText('Put levels such as Upstairs and Downstairs in Home Assistant floors, not areas')).toBeVisible();
    await expect(dialog.getByRole('link', { name: 'Tado app settings checklist' })).toHaveAttribute('href', /08-hardware-tado-homekit\.md#tado-app-settings$/);
    await integrations.submit.click();

    // Step 2: one suggestion per area with device names and sensor counts; all pre-selected; the hint; the no-area note.
    await expect(dialog.getByText('Create rooms from your areas')).toBeVisible();
    await expect(dialog.getByText('One area per heating room; levels belong in Home Assistant floors.')).toBeVisible();
    await expect(dialog.getByText('If an area covers several rooms, deselect it and create those rooms in the Heatwise app.')).toBeVisible();
    await expect(dialog.getByText('2 thermostats have no area. The Heatwise app will offer them as new rooms after setup.')).toBeVisible();
    for (const area of ['Bathroom', 'Lounge', 'Study']) await expect(integrations.areaOption(area)).toBeChecked();
    await expect(integrations.areaOption('Lounge')).toHaveAccessibleName(
      'Lounge – Lounge left thermostat, Lounge right thermostat · 1 temperature sensor, 1 humidity sensor, 1 window contact',
    );
    await expect(integrations.areaOption('Study')).toHaveAccessibleName('Study – Study thermostat · 1 temperature sensor');
    await expect(dialog.getByRole('checkbox')).toHaveCount(3);

    await integrations.submit.click();
    await integrations.finishFlow();

    // Home Assistant's real state: one entry, titled Heatwise, loaded, one room per area with zones and area sensors.
    const [entry] = await heatwiseEntries(ha);
    expect(entry).toMatchObject({ title: 'Heatwise', state: 'loaded' });
    await expect.poll(async () => (await rooms(ha)).map((r) => r.name).sort()).toEqual(['Bathroom', 'Lounge', 'Study']);
    const byName = Object.fromEntries((await rooms(ha)).map((r) => [r.name, r]));
    const ids = await areaIds(ha);
    expect(byName['Lounge']!.zones.map((z) => z.entity_id).sort()).toEqual([THERMOSTATS.loungeLeft.climate, THERMOSTATS.loungeRight.climate].sort());
    expect(byName['Lounge']!.area_id).toBe(ids['Lounge']);
    expect(byName['Lounge']!.sensors).toMatchObject({ humidity: 'sensor.lounge_humidity_sensor', window_contacts: ['binary_sensor.lounge_window'] });
    expect(byName['Study']!.zones.map((z) => z.entity_id)).toEqual([THERMOSTATS.study.climate]);
    expect(byName['Bathroom']!.zones.map((z) => z.entity_id)).toEqual([THERMOSTATS.bathroom.climate]);
    // FR-124: climates without an area are suggestions named after their device, not ignored.
    await expect.poll(async () => (await suggestions(ha)).pending.map((s) => s.entity_id).sort()).toEqual([...NO_AREA_CLIMATES].sort());
    const pending = (await suggestions(ha)).pending;
    for (const s of pending) expect(s).toMatchObject({ kind: 'new_room', area_id: null });
    expect(pending.map((s) => s.device_name).sort()).toEqual(['Garage thermostat', 'Workshop thermostat']);
    expect((await suggestions(ha)).ignored_count).toBe(0);
    // The integration shows up in the integrations list with its card.
    await integrations.open();
    await expect(integrations.heatwiseCard()).toBeVisible();
  });

  /**
   * Given the wizard's area step
   * When the admin deselects the Lounge and submits
   * Then only Study and Bathroom become rooms, and the Lounge thermostats are recorded as ignored (not re-suggested)
   */
  test('FR-009 FR-007: a deselected area is not imported and its thermostats are recorded as ignored', { tag: ['@e2e', '@edge'] }, async ({ ha, haPage }) => {
    await removeHeatwiseEntry(ha);
    await restoreSeedAreas(ha);
    const p = await haPage('admin');
    const integrations = new IntegrationsPage(p);
    await integrations.open();
    await integrations.startHeatwiseFlow();
    await integrations.submit.click();
    await integrations.deselectArea('Lounge');
    await integrations.submit.click();
    await integrations.finishFlow();

    await expect.poll(async () => (await rooms(ha)).map((r) => r.name).sort()).toEqual(['Bathroom', 'Study']);
    const s = await suggestions(ha);
    expect(s.ignored_count).toBe(2); // Lounge left + right, reason not_imported
    expect(s.pending.map((x) => x.entity_id).sort()).toEqual([...NO_AREA_CLIMATES].sort());
  });

  /**
   * Given the wizard's area step
   * When the admin deselects every area (allowed) and submits
   * Then the entry exists with no rooms (the app shows its empty state) and every area thermostat is ignored
   */
  test('FR-007 FR-009: deselecting every area is allowed and creates an entry without rooms', { tag: ['@e2e', '@edge'] }, async ({ ha, haPage }) => {
    await removeHeatwiseEntry(ha);
    await restoreSeedAreas(ha);
    const p = await haPage('admin');
    const integrations = new IntegrationsPage(p);
    await integrations.open();
    await integrations.startHeatwiseFlow();
    await integrations.submit.click();
    for (const area of ['Bathroom', 'Lounge', 'Study']) await integrations.deselectArea(area);
    await integrations.submit.click();
    await integrations.finishFlow();

    expect((await heatwiseEntries(ha))[0]).toMatchObject({ state: 'loaded' });
    expect(await rooms(ha)).toEqual([]);
    const s = await suggestions(ha);
    expect(s.ignored_count).toBe(4);
    expect(s.pending.map((x) => x.entity_id).sort()).toEqual([...NO_AREA_CLIMATES].sort());
  });

  /**
   * Given no thermostat has an area (nothing to import)
   * When the admin adds Heatwise
   * Then the second step is skipped (FR-006), the entry is created at once with no rooms, and all six thermostats are offered
   *      as new rooms named after their devices (FR-124)
   */
  test('FR-006 FR-124: with no thermostat in an area the area step is skipped and every thermostat is offered as a new room', { tag: ['@e2e', '@edge'] }, async ({ ha, haPage }) => {
    await removeHeatwiseEntry(ha);
    for (const entities of Object.values(AREAS)) for (const e of entities) await ha.ws.assignArea(e, null);
    const p = await haPage('admin');
    const integrations = new IntegrationsPage(p);
    await integrations.open();
    await integrations.startHeatwiseFlow();
    await expect(integrations.setupTitle).toBeVisible();
    await integrations.submit.click();
    await integrations.finishFlow();
    await expect(integrations.dialog.getByText('Create rooms from your areas')).toHaveCount(0);

    expect(await rooms(ha)).toEqual([]);
    await expect.poll(async () => (await suggestions(ha)).pending.length).toBe(6);
    const pending = (await suggestions(ha)).pending;
    for (const s of pending) expect(s).toMatchObject({ kind: 'new_room', area_id: null });
    expect(pending.map((s) => s.entity_id).sort()).toEqual(Object.values(THERMOSTATS).map((t) => t.climate).sort());
  });

  /**
   * Given Heatwise is already configured
   * When a second config flow is started (REST) and when the admin tries to add it again in the UI
   * Then Home Assistant aborts with single_instance_allowed and no second entry exists
   */
  test('FR-005 FR-002: a second entry is refused with single_instance_allowed', { tag: ['@e2e', '@critical'] }, async ({ ha, haPage }) => {
    await freshEntry(ha);
    const abort = await ha.rest.request<{ type: string; reason: string }>('POST', '/api/config/config_entries/flow', { handler: 'heatwise' });
    expect(abort).toMatchObject({ type: 'abort', reason: 'single_instance_allowed' });

    const p = await haPage('admin');
    const integrations = new IntegrationsPage(p);
    await integrations.open();
    await integrations.startHeatwiseFlow();
    const refusal = p.getByRole('dialog', { name: 'This integration allows only one configuration' });
    await expect(refusal).toBeVisible();
    await expect(p.locator('ha-dialog[open]')).toContainText('Heatwise supports only one configuration. Adding additional ones is not needed.');
    expect(await heatwiseEntries(ha)).toHaveLength(1);
  });

  /**
   * Given the configured entry
   * When the entry is inspected
   * Then it offers neither an options nor a reconfigure flow (no data is edited in HA: OQ-020, NFR-003) and starting an options flow fails
   */
  test('FR-011 NFR-003: there is no options or reconfigure flow', { tag: ['@e2e', '@edge'] }, async ({ ha }) => {
    await freshEntry(ha);
    const [entry] = await heatwiseEntries(ha);
    expect(entry).toMatchObject({ supports_options: false, supports_reconfigure: false });
    await expect(ha.rest.request('POST', '/api/config/config_entries/options/flow', { handler: entry!.entry_id })).rejects.toMatchObject({
      status: expect.any(Number),
    });
  });

  /**
   * Given a configured Heatwise with rooms and a Repairs issue
   * When the entry is deleted in Home Assistant
   * Then the Store file, the entities, the devices, the Repairs issues and the sidebar panel are gone, and no zone is written
   */
  test('NFR-005 FR-004: deleting the entry removes the Store file, entities, devices, issues and the panel and writes no zone', { tag: ['@e2e', '@critical'] }, async ({ ha, haPage, env }) => {
    await freshEntry(ha);
    await ha.ws.heatwise('settings/set', { settings: { general: { new_device_repairs_issue: true } } });
    await expect.poll(async () => (await ha.ws.repairsIssues()).filter((i) => i.domain === 'heatwise').length).toBeGreaterThan(0);
    const storeFile = join(env.inst.configDir, '.storage', 'heatwise');
    expect(existsSync(storeFile)).toBe(true);
    const targetsBefore = await Promise.all(
      Object.values(THERMOSTATS).map((t) => ha.rest.requireState(t.climate).then((s) => [t.climate, s.attributes.temperature] as const)),
    );

    await removeHeatwiseEntry(ha);

    await expect.poll(() => existsSync(storeFile)).toBe(false);
    const reg = await ha.ws.send<{ platform: string }[]>('config/entity_registry/list');
    expect(reg.filter((e) => e.platform === 'heatwise')).toEqual([]);
    const devices = await ha.ws.send<{ identifiers: string[][] }[]>('config/device_registry/list');
    expect(devices.filter((d) => d.identifiers.some((i) => i[0] === 'heatwise'))).toEqual([]);
    expect((await ha.ws.repairsIssues()).filter((i) => i.domain === 'heatwise')).toEqual([]);
    await expect(ha.ws.heatwise('rooms/list')).rejects.toMatchObject({ code: 'not_loaded' });
    for (const [entityId, target] of targetsBefore) expect((await ha.rest.requireState(entityId)).attributes.temperature).toBe(target);
    // The sidebar entry disappears with the panel.
    const p = await haPage('admin');
    const integrations = new IntegrationsPage(p);
    await integrations.open();
    await expect(p.getByRole('navigation').getByRole('link', { name: 'Heatwise' })).toHaveCount(0);
    await expect(integrations.heatwiseCard()).toHaveCount(0);
  });
});
