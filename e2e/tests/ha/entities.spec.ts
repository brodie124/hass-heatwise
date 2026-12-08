/**
 * Heatwise's entities as Home Assistant shows and uses them (docs/04 § Entities, ADR-019; FR-119..FR-122, FR-701, NFR-012,
 * NFR-102, NFR-103, NFR-701): the catalogue, the room climate entity's proxy semantics and attributes, the global mode select,
 * what an HA user, an automation and a script can do with them, and that the simulated thermostats receive the writes.
 * Driven from HA's own more-info dialog and from the REST API; asserted on Heatwise's state AND on the thermostats.
 *
 * Every test leaves Heatwise in mode Home with every room following its schedule (afterEach).
 */
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, HA_PROJECTS, HA_PROJECT_REASON } from '../../fixtures/ha';
import type { HaApi } from '../../fixtures/options';
import { MoreInfoDialog } from '../../pages/ha/ha-frontend';
import {
  callServiceStatus,
  createAutomation,
  createScript,
  expectZonesAt,
  expectZonesOff,
  globalModeEntity,
  heatwiseRegistry,
  restoreFollowingSchedule,
  roomClimate,
  roomEntities,
  zonesOf,
  zoneTarget,
} from '../../pages/ha/entities';
import { rooms } from '../../pages/ha/support';

test.describe('Heatwise entities in Home Assistant', () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(!HA_PROJECTS.includes(testInfo.project.name), HA_PROJECT_REASON);
    testInfo.annotations.push({ type: 'projects', description: HA_PROJECT_REASON });
  });
  test.afterEach(async ({ env, ha }) => {
    // A fresh session: a test that restarted Home Assistant leaves the `ha` fixture's WebSocket closed.
    const s = await env.session('admin');
    try {
      await restoreFollowingSchedule({ ...ha, rest: s.rest, ws: s.ws } as HaApi);
    } finally {
      s.close();
    }
  });

  /**
   * Given a configured Heatwise with three rooms
   * When the entity and device registries are read
   * Then every documented MVP entity exists once per room (climate, three statistics sensors, override and heating binary sensors,
   *      a humidity sensor that is disabled by default), one hub select, nothing from P2/P3, ids derived from UUIDs, rooms on
   *      service devices that follow the room's area
   */
  test('FR-119 FR-120 FR-121 FR-122 FR-701 NFR-102 NFR-103: the MVP entity catalogue, devices and unique ids', { tag: ['@e2e', '@critical'] }, async ({ ha }) => {
    const all = await rooms(ha);
    expect(all).toHaveLength(3);
    const reg = await heatwiseRegistry(ha);
    // 3 rooms x 7 entities + the hub's mode select, Away switch and (disabled) house presence sensor (04 Entity catalogue, ADR-021).
    expect(reg).toHaveLength(3 * 7 + 3);
    const devices = await ha.ws.send<{ id: string; name: string; area_id: string | null; entry_type: string; identifiers: string[][] }[]>('config/device_registry/list');
    const heatwiseDevices = devices.filter((d) => d.identifiers.some((i) => i[0] === 'heatwise'));
    expect(heatwiseDevices).toHaveLength(4);
    for (const d of heatwiseDevices) expect(d.entry_type).toBe('service');

    for (const room of all) {
      const e = await roomEntities(ha, room.name);
      const mine = reg.filter((x) => x.unique_id === room.id || x.unique_id.startsWith(`${room.id}_`));
      expect(mine.map((x) => x.unique_id).sort()).toEqual(
        [room.id, ...['temperature', 'target', 'heating_demand', 'humidity', 'override', 'heating'].map((s) => `${room.id}_${s}`)].sort(),
      );
      expect(e.climate.startsWith('climate.')).toBe(true);
      expect(e.override.startsWith('binary_sensor.')).toBe(true);
      expect(e.heating.startsWith('binary_sensor.')).toBe(true);
      for (const s of [e.temperature, e.target, e.heatingDemand, e.humidity]) expect(s.startsWith('sensor.')).toBe(true);
      // The humidity sensor is the one entity that is off by default (04 catalogue: Could).
      expect(mine.find((x) => x.unique_id === `${room.id}_humidity`)!.disabled_by).toBe('integration');
      for (const x of mine.filter((m) => !m.unique_id.endsWith('_humidity'))) expect(x.disabled_by).toBeNull();
      // One service device per room, named like the room, in the room's area (04 Devices).
      const device = heatwiseDevices.find((d) => d.identifiers.some((i) => i[1] === room.id));
      expect(device, `device of ${room.name}`).toBeTruthy();
      expect(device!.name).toBe(room.name);
      expect(device!.area_id).toBe(room.area_id);
      expect(new Set(mine.map((x) => x.device_id))).toEqual(new Set([device!.id]));
      // unique_ids never contain the integration or the domain and are UUID-based (NFR-102).
      for (const x of mine) expect(x.unique_id).toMatch(/^[0-9a-f-]{36}(_[a-z_]+)?$/);
    }

    const select = reg.filter((x) => x.entity_id.startsWith('select.'));
    expect(select).toHaveLength(1);
    expect(select[0]!.unique_id).toMatch(/^[0-9a-f-]{36}_mode$/);
    const hub = heatwiseDevices.find((d) => d.id === select[0]!.device_id)!;
    expect(hub.name).toBe('Heatwise');
    expect(hub.area_id).toBeNull();
    // Geofencing (ADR-021): the global Away switch and the house presence sensor (disabled by default) sit on the hub too.
    const away = reg.filter((x) => x.entity_id.startsWith('switch.'));
    expect(away).toHaveLength(1);
    expect(away[0]!.unique_id).toMatch(/_away$/);
    expect(away[0]!.device_id).toBe(select[0]!.device_id);
    expect(away[0]!.disabled_by).toBeNull();
    const presence = reg.filter((x) => x.unique_id.endsWith('_house_presence'));
    expect(presence).toHaveLength(1);
    expect(presence[0]!.entity_id.startsWith('sensor.')).toBe(true);
    expect(presence[0]!.disabled_by).toBe('integration');
    expect(presence[0]!.device_id).toBe(select[0]!.device_id);
    // Not in the MVP (P2 presence tracker, P3 window sensor): nothing of the kind exists.
    expect(reg.filter((x) => /^device_tracker\./.test(x.entity_id))).toEqual([]);
    expect(reg.filter((x) => x.entity_id.includes('window'))).toEqual([]);
  });

  /**
   * Given the default state (following the schedule)
   * When the room climate entity and its statistics sensors are read
   * Then the attributes are exactly the documented small set, the target is the scheduled one, and the sensors agree
   */
  test('FR-120 FR-701 NFR-701: the room climate entity follows the documented attributes and the statistics sensors agree', { tag: ['@e2e', '@critical'] }, async ({ ha }) => {
    const e = await roomEntities(ha, 'Lounge');
    const state = await ha.rest.requireState(e.climate);
    expect(state.state).toBe('auto');
    const a = state.attributes as Record<string, unknown>;
    expect(Object.keys(a).sort()).toEqual(
      [
        'hvac_modes', 'min_temp', 'max_temp', 'target_temp_step', 'preset_modes', 'current_temperature', 'temperature_unit',
        'temperature', 'hvac_action', 'preset_mode', 'reason', 'override_source', 'override_ends_at', 'scheduled_target',
        'next_change_at', 'next_change_target', 'friendly_name', 'supported_features',
      ].sort(),
    );
    expect(a['hvac_modes']).toEqual(['auto', 'heat', 'off']);
    expect(a['preset_modes']).toEqual(['none', 'boost']);
    expect(a['target_temp_step']).toBe(0.5);
    expect(a['min_temp']).toBe(5);
    expect(a['max_temp']).toBe(25);
    expect(a['preset_mode']).toBe('none');
    expect(a['reason']).toBe('schedule');
    expect(a['override_source']).toBeNull();
    expect(a['override_ends_at']).toBeNull();
    expect(a['friendly_name']).toBe('Lounge');
    // target temperature (1) + preset (16) + turn off (128) + turn on (256)
    expect(a['supported_features']).toBe(401);
    expect(a['temperature']).toBe(a['scheduled_target']);
    expect(['heating', 'idle']).toContain(a['hvac_action']);

    // Statistics sensors (FR-701): measurement state class; target equals the climate target; demand in %.
    const target = await ha.rest.requireState(e.target);
    expect(target.attributes).toMatchObject({ state_class: 'measurement', device_class: 'temperature', unit_of_measurement: '°C' });
    expect(Number(target.state)).toBe(a['temperature']);
    const temp = await ha.rest.requireState(e.temperature);
    expect(temp.attributes).toMatchObject({ state_class: 'measurement', device_class: 'temperature', unit_of_measurement: '°C' });
    expect(Number(temp.state)).toBe(a['current_temperature']);
    const demand = await ha.rest.requireState(e.heatingDemand);
    expect(demand.attributes).toMatchObject({ state_class: 'measurement', unit_of_measurement: '%' });
    expect(Number(demand.state)).toBeGreaterThanOrEqual(0);
    expect(Number(demand.state)).toBeLessThanOrEqual(100);
    expect((await ha.rest.requireState(e.override)).state).toBe('off');
    expect((await ha.rest.requireState(e.heating)).attributes['device_class']).toBe('heat');
    // The humidity sensor is disabled by default: no state.
    expect(await ha.rest.state(e.humidity)).toBeNull();
  });

  /**
   * Given the Study room following its schedule
   * When the admin raises the target in Home Assistant's own more-info dialog (Increase temperature), then chooses Mode Off,
   *      then Mode Auto
   * Then each step is an override / resume in Heatwise (source entity, label by the room policy), the Study thermostat gets
   *      the write with the ADMIN as the context's user (NFR-012), the override binary sensor follows, and Auto resumes the schedule
   */
  test('FR-120 FR-122 NFR-012: the HA more-info dialog drives the room (target, Off, Auto) and the thermostat receives each write', { tag: ['@e2e', '@critical'] }, async ({ ha, haPage }) => {
    const e = await roomEntities(ha, 'Study');
    const zones = zonesOf(e.room);
    const before = await roomClimate(ha, e.climate);
    const scheduled = before.scheduledTarget!;
    const admin = (await ha.ws.heatwise<{ user: { id: string } }>('info')).user.id;

    const p = await haPage('admin');
    const info = new MoreInfoDialog(p);
    await info.open(e.climate);
    await expect(info.increase).toBeVisible();
    await info.increase.click();

    const raised = scheduled + 0.5;
    await expect.poll(async () => (await roomClimate(ha, e.climate)).target, { timeout: 20_000 }).toBe(raised);
    const afterUp = await roomClimate(ha, e.climate);
    expect(afterUp).toMatchObject({ state: 'heat', overrideSource: 'entity', reason: 'override', preset: 'none' });
    expect(afterUp.overrideEndsAt).not.toBeNull();
    expect((await ha.rest.requireState(e.override)).state).toBe('on');
    await expectZonesAt(ha, zones, raised);
    expect((await zoneTarget(ha, zones[0]!)).userId).toBe(admin);

    await info.choose('Mode', 'Off');
    await expect.poll(async () => (await roomClimate(ha, e.climate)).state, { timeout: 20_000 }).toBe('off');
    const afterOff = await roomClimate(ha, e.climate);
    expect(afterOff).toMatchObject({ action: 'off', target: null, overrideSource: 'entity' });
    await expectZonesOff(ha, zones);
    expect((await ha.rest.requireState(e.target)).state).toBe('unknown'); // 04: unknown while the target is Off
    await expect.poll(async () => Number((await ha.rest.requireState(e.heatingDemand)).state)).toBe(0);

    await info.choose('Mode', 'Auto');
    await expect.poll(async () => (await roomClimate(ha, e.climate)).state, { timeout: 20_000 }).toBe('auto');
    expect(await roomClimate(ha, e.climate)).toMatchObject({ target: scheduled, overrideSource: null, reason: 'schedule' });
    expect((await ha.rest.requireState(e.override)).state).toBe('off');
    await expectZonesAt(ha, zones, scheduled);
  });

  /**
   * Given the two-thermostat Lounge
   * When the services of the proxy table are called on the room entity (set_temperature, hvac_mode heat/off/auto, turn_off/turn_on,
   *      preset boost/none)
   * Then each one maps to its documented engine action, both thermostats follow, and the entity state / attributes say so
   */
  test('FR-120 FR-122: every service of the proxy table maps to its engine action and both Lounge thermostats follow', { tag: ['@e2e', '@critical'] }, async ({ ha }) => {
    const e = await roomEntities(ha, 'Lounge');
    const zones = zonesOf(e.room);
    const call = (service: string, data: Record<string, unknown> = {}) => ha.rest.callService('climate', service, { entity_id: e.climate, ...data });
    const scheduled = (await roomClimate(ha, e.climate)).scheduledTarget!;
    const boostTemp = (await ha.ws.heatwise<{ settings: { general: { boost_temp: number } } }>('settings/get')).settings.general.boost_temp;

    await call('set_temperature', { temperature: 22 });
    await expect.poll(async () => (await roomClimate(ha, e.climate)).state, { timeout: 20_000 }).toBe('heat');
    expect(await roomClimate(ha, e.climate)).toMatchObject({ target: 22, overrideSource: 'entity', reason: 'override' });
    await expectZonesAt(ha, zones, 22);

    // heat while a numeric override runs: no-op (04).
    await call('set_hvac_mode', { hvac_mode: 'heat' });
    expect(await roomClimate(ha, e.climate)).toMatchObject({ state: 'heat', target: 22 });

    await call('turn_off');
    await expect.poll(async () => (await roomClimate(ha, e.climate)).state, { timeout: 20_000 }).toBe('off');
    await expectZonesOff(ha, zones);

    // heat out of an Off override: back to the scheduled numeric target as a new override (04).
    await call('turn_on');
    await expect.poll(async () => (await roomClimate(ha, e.climate)).state, { timeout: 20_000 }).toBe('heat');
    expect((await roomClimate(ha, e.climate)).target).toBe(scheduled);
    await expectZonesAt(ha, zones, scheduled);

    await call('set_hvac_mode', { hvac_mode: 'auto' });
    await expect.poll(async () => (await roomClimate(ha, e.climate)).state, { timeout: 20_000 }).toBe('auto');
    expect((await ha.rest.requireState(e.override)).state).toBe('off');

    await call('set_preset_mode', { preset_mode: 'boost' });
    await expect.poll(async () => (await roomClimate(ha, e.climate)).preset, { timeout: 20_000 }).toBe('boost');
    expect(await roomClimate(ha, e.climate)).toMatchObject({ state: 'heat', overrideSource: 'boost', reason: 'boost', target: boostTemp });
    await expectZonesAt(ha, zones, boostTemp);

    await call('set_preset_mode', { preset_mode: 'none' }); // resumes only while a boost runs
    await expect.poll(async () => (await roomClimate(ha, e.climate)).preset, { timeout: 20_000 }).toBe('none');
    expect(await roomClimate(ha, e.climate)).toMatchObject({ state: 'auto', target: scheduled, overrideSource: null });
    await expectZonesAt(ha, zones, scheduled);
  });

  /**
   * Given the room entity's documented range 5-25 °C on a 0.5 step
   * When a target outside the range or off the step is requested
   * Then Home Assistant / Heatwise refuse it (HTTP 400) and neither Heatwise nor the thermostats change
   */
  test('FR-237 FR-120: a target outside the range or off the 0.5 step is refused and nothing is written', { tag: ['@e2e', '@edge'] }, async ({ ha }) => {
    const e = await roomEntities(ha, 'Study');
    const before = await roomClimate(ha, e.climate);
    for (const temperature of [30, 4, 20.3]) {
      expect(await callServiceStatus(await ha.as('admin'), 'climate', 'set_temperature', { entity_id: e.climate, temperature }), `temperature ${temperature}`).toBe(400);
    }
    const after = await roomClimate(ha, e.climate);
    expect(after).toMatchObject({ state: 'auto', target: before.target, overrideSource: null });
    expect((await zoneTarget(ha, zonesOf(e.room)[0]!)).target).toBe(before.scheduledTarget);
  });

  /**
   * Given an automation and a script created through HA's config API (the editors' API)
   * When the automation's event is fired and the script is run
   * Then the room entity changes as for a user (override, source entity, then Auto), the thermostat receives the writes, and
   *      the writes carry no user (automation context)
   */
  test('FR-120 FR-123 NFR-012: an automation and a script drive the room entity and the thermostat receives the writes', { tag: ['@e2e', '@critical'] }, async ({ ha: dead, env, container, world }) => {
    test.setTimeout(240_000); // a Home Assistant restart plus the hard reset afterwards
    // The e2e configuration.yaml has default_config but no `automation: !include` / `script: !include` (HARNESS-NOTE in
    // coverage/ha.md), so HA's editor API would write files nobody loads. Add the two includes to the runtime copy and
    // restart; the world is hard-reset afterwards.
    world.requireHardReset();
    for (const [file, empty] of [['automations.yaml', '[]\n'], ['scripts.yaml', '{}\n']] as const) {
      if (!existsSync(join(env.inst.configDir, file))) writeFileSync(join(env.inst.configDir, file), empty);
    }
    appendFileSync(join(env.inst.configDir, 'configuration.yaml'), '\nautomation: !include automations.yaml\nscript: !include scripts.yaml\n');
    await container.restart();
    const session = await env.session('admin');
    const ha = { ...dead, rest: session.rest, ws: session.ws } as HaApi;
    const e = await roomEntities(ha, 'Study');
    const zones = zonesOf(e.room);
    const scheduled = (await roomClimate(ha, e.climate)).scheduledTarget!;
    await createAutomation(ha, 'heatwise_e2e_ha', {
      alias: 'Heatwise e2e: set the Study',
      description: '',
      mode: 'single',
      triggers: [{ trigger: 'event', event_type: 'heatwise_e2e_go' }],
      conditions: [],
      actions: [{ action: 'climate.set_temperature', target: { entity_id: e.climate }, data: { temperature: 21.5 } }],
    });
    await createScript(ha, 'heatwise_e2e_ha', {
      alias: 'Heatwise e2e: Study back to the schedule',
      mode: 'single',
      sequence: [{ action: 'climate.set_hvac_mode', target: { entity_id: e.climate }, data: { hvac_mode: 'auto' } }],
    });

    // The automation exists once HA has reloaded it (the config API reloads automatically).
    await expect.poll(async () => (await ha.rest.states()).some((s) => s.entity_id.startsWith('automation.') && s.attributes['id'] === 'heatwise_e2e_ha'), { timeout: 20_000 }).toBe(true);
    await ha.rest.request('POST', '/api/events/heatwise_e2e_go', {});
    await expect.poll(async () => (await roomClimate(ha, e.climate)).target, { timeout: 20_000 }).toBe(21.5);
    expect(await roomClimate(ha, e.climate)).toMatchObject({ state: 'heat', overrideSource: 'entity', reason: 'override' });
    await expectZonesAt(ha, zones, 21.5);
    expect((await zoneTarget(ha, zones[0]!)).userId).toBeNull();

    await expect.poll(async () => ha.rest.state('script.heatwise_e2e_ha'), { timeout: 20_000 }).not.toBeNull();
    await ha.rest.callService('script', 'turn_on', { entity_id: 'script.heatwise_e2e_ha' });
    await expect.poll(async () => (await roomClimate(ha, e.climate)).state, { timeout: 20_000 }).toBe('auto');
    expect((await roomClimate(ha, e.climate)).target).toBe(scheduled);
    await expectZonesAt(ha, zones, scheduled);
  });

  /**
   * Given a non-admin user and a read-only user
   * When each calls climate.set_temperature on a room entity through Home Assistant's service API
   * Then the non-admin may (control tier; the write carries THEIR user id), the read-only user is refused and nothing changes
   */
  test('FR-120 NFR-011 NFR-012: a non-admin may control the room entity, a read-only user may not', { tag: ['@e2e', '@critical'] }, async ({ ha }) => {
    const e = await roomEntities(ha, 'Study');
    const zones = zonesOf(e.room);
    const user = await ha.as('user');
    const readonly = await ha.as('readonly');
    const userId = (await user.ws.heatwise<{ user: { id: string } }>('info')).user.id;

    const denied = await callServiceStatus(readonly, 'climate', 'set_temperature', { entity_id: e.climate, temperature: 23 });
    expect([401, 403]).toContain(denied);
    expect(await roomClimate(ha, e.climate)).toMatchObject({ state: 'auto', overrideSource: null });

    expect(await callServiceStatus(user, 'climate', 'set_temperature', { entity_id: e.climate, temperature: 23 })).toBe(200);
    await expect.poll(async () => (await roomClimate(ha, e.climate)).target, { timeout: 20_000 }).toBe(23);
    await expectZonesAt(ha, zones, 23);
    expect((await zoneTarget(ha, zones[0]!)).userId).toBe(userId);
  });

  /**
   * Given a Boost running in the Study and an override in the Lounge
   * When the admin chooses Off in the global mode select in Home Assistant's own more-info dialog
   * Then the select shows Off and offers only Home and Off (Away is P2), every override is cleared (FR-217), every room entity reads
   *      hvac_mode auto, hvac_action off, target null (accepted current behaviour, docs/04 Room climate entity), every thermostat is
   *      switched off, a "heat" request is refused, and choosing Home brings the schedule back
   */
  test('FR-121 FR-217 FR-301: the global mode select drives all rooms; with Off the room entities read auto / off / no target', { tag: ['@e2e', '@critical'] }, async ({ ha, haPage }) => {
    const study = await roomEntities(ha, 'Study');
    const lounge = await roomEntities(ha, 'Lounge');
    const select = await globalModeEntity(ha);
    const selectState = await ha.rest.requireState(select);
    expect(selectState.state).toBe('home');
    expect(selectState.attributes['options']).toEqual(['home', 'away', 'off']);

    await ha.rest.callService('climate', 'set_preset_mode', { entity_id: study.climate, preset_mode: 'boost' });
    await ha.rest.callService('climate', 'set_temperature', { entity_id: lounge.climate, temperature: 22 });
    await expect.poll(async () => (await roomClimate(ha, study.climate)).preset).toBe('boost');
    await expect.poll(async () => (await roomClimate(ha, lounge.climate)).target).toBe(22);

    const p = await haPage('admin');
    const info = new MoreInfoDialog(p);
    await info.open(select);
    await info.choose('Mode', 'Off');
    await expect.poll(async () => (await ha.rest.requireState(select)).state, { timeout: 20_000 }).toBe('off');

    for (const e of [study, lounge, await roomEntities(ha, 'Bathroom')]) {
      await expect.poll(async () => (await roomClimate(ha, e.climate)).action, { timeout: 20_000 }).toBe('off');
      const c = await roomClimate(ha, e.climate);
      expect(c).toMatchObject({ state: 'auto', target: null, reason: 'global_off', overrideSource: null, preset: 'none' });
      expect((await ha.rest.requireState(e.override)).state).toBe('off');
      expect((await ha.rest.requireState(e.target)).state).toBe('unknown');
      await expectZonesOff(ha, zonesOf(e.room));
      await expect.poll(async () => Number((await ha.rest.requireState(e.heatingDemand)).state), { timeout: 20_000 }).toBe(0);
    }
    expect(await callServiceStatus(await ha.as('admin'), 'climate', 'set_hvac_mode', { entity_id: study.climate, hvac_mode: 'heat' })).toBe(400);

    await info.choose('Mode', 'Home');
    await expect.poll(async () => (await ha.rest.requireState(select)).state, { timeout: 20_000 }).toBe('home');
    for (const e of [study, lounge]) {
      const c = await roomClimate(ha, e.climate);
      expect(c).toMatchObject({ state: 'auto', overrideSource: null });
      await expectZonesAt(ha, zonesOf(e.room), c.scheduledTarget!);
    }
  });
});
