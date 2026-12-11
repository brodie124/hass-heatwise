import type { Locator } from '@playwright/test';
import { expect, test } from '../../fixtures/home-room';
import { THERMOSTATS } from '../../lib/sim-data';

/**
 * @feature S-01 Home: one card per room, chips and a status line per state
 * The tile of every room state that Home Assistant can produce, asserted on the card's warm surface (only
 * while heating), its chips and accessible name (05 § S-01 room-card states), the status line, and on
 * what Home Assistant's thermostats really hold. Rooms are driven through Home Assistant or the UI, never by
 * mocking Heatwise's WebSocket.
 */
test.describe('S-01 Home tiles', { tag: '@e2e' }, () => {
  /**
   * @scenario Every room follows its schedule
   * @given the three seeded rooms, all on their schedule and comfortable
   * @when an admin opens the home screen
   * @then there is one card per room, in order, with no chip and no warm surface
   * @and each card shows the current temperature large and a status line ("Set to 17.0° until 06:30") under it
   * @and the thermostats in Home Assistant hold the scheduled target
   */
  test(
    'Following schedule: plain card, no chip, large temperature and status line, thermostats on the scheduled target (FR-510, FR-516, IR-01, IR-23, TC-05)',
    { tag: '@critical' },
    async ({ home, world }) => {
      await home.goto();
      await expect(home.roomTiles).toHaveCount(3);
      const study = await world.room('Study');
      const target = study.scheduled_target;
      expect(typeof target).toBe('number');

      await home.expectTone('Study', 'neutral');
      await expect(home.statusGlyphs('Study')).toHaveCount(0);
      await expect(home.flame('Study')).toHaveCount(0);
      await expect(home.readoutCurrent('Study')).toHaveText('21.0°');
      await expect(home.readoutTarget('Study')).toHaveText(new RegExp(`^Set to ${(target as number).toFixed(1)}° until \\d\\d:\\d\\d$`));
      await expect(home.tile('Study')).toHaveAccessibleName(new RegExp(`^Study, 21\\.0 degrees, Set to ${(target as number).toFixed(1)}° until .*Open room$`)); // starts with the visible name (WCAG 2.5.3)

      // the current temperature is large, the status line smaller, in one card (the design's room card, 56/300 vs 15)
      const fontSize = (loc: Locator) => loc.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
      expect(await fontSize(home.readoutTarget('Study'))).toBeLessThan(await fontSize(home.readoutCurrent('Study')));
      const current = await home.readoutCurrent('Study').boundingBox();
      const line = await home.readoutTarget('Study').boundingBox();
      expect(line!.y).toBeGreaterThanOrEqual(current!.y + current!.height - 1);

      await world.expectZonesHeat('Study', target as number);
    },
  );

  /**
   * @scenario A room is heating
   * @given the Study's room temperature drops below its target so its valve switches on
   * @then the Study card gets the warm surface and a flame, and its status line says "Heating to ..."
   */
  test(
    'Heating (valve on): warm card, flame, "Heating to" in words (FR-510, FR-516, IR-21, IR-23)',
    { tag: '@critical' },
    async ({ home, ha, world }) => {
      await home.goto();
      await world.setTemperature('Study', 14);
      await expect
        .poll(async () => (await ha.rest.requireState(THERMOSTATS.study.valve)).state, { timeout: 20_000 })
        .toBe('on');

      await home.expectTone('Study', 'heat');
      await expect(home.flame('Study')).toBeVisible();
      await expect(home.tile('Study')).toHaveAccessibleName(/Heating to \d+\.\d° .*Open room$/);
      await expect(home.readoutTarget('Study')).toHaveText(/^Heating to /);
      await expect(home.readoutCurrent('Study')).toHaveText('14.0°');
    },
  );

  /**
   * @scenario A manual override with an end
   * @given an override on the Study created for one hour
   * @then the card shows the Manual chip and the new target, with its own Resume schedule row
   * @and the thermostat in Home Assistant holds the target
   */
  test(
    'Manual override with an end: Manual chip, Resume schedule row, thermostat on the override (FR-510, FR-516, FR-211, IR-21, IR-23)',
    { tag: '@critical' },
    async ({ home, ha, world }) => {
      await home.goto();
      const id = await world.roomId('Study');
      await ha.ws.heatwise('rooms/override/set', { room_id: id, target: 22, end: { type: 'fixed_duration', duration_min: 60 } });

      await expect(home.glyph('Study', 'Manual')).toBeVisible();
      await expect(home.readoutTarget('Study')).toHaveText(/^(Heating to|Set to) 22\.0° until /);
      await expect(home.tile('Study')).toHaveAccessibleName(/, manual, .*Open room$/);
      await expect(home.resumeSchedule('Study')).toBeVisible();
      // "N rooms on manual" with Resume all needs two manual rooms (05 § S-01)
      await expect(home.resumeAll).toBeHidden();
      await world.expectZonesHeat('Study', 22);
    },
  );

  /**
   * @scenario A boost is running
   * @given a boost on the Study whose room is warm enough not to heat
   * @then the card shows the Boost chip and "Boosting until", and the thermostat holds the boost temperature
   */
  test(
    'Boost: Boost chip, "Boosting" status, thermostat on the boost target (FR-510, FR-512, FR-516, IR-21, IR-23)',
    { tag: '@critical' },
    async ({ home, ha, world }) => {
      await world.setTemperature('Study', 26);
      await home.goto();
      await ha.ws.heatwise('rooms/boost/start', { room_id: await world.roomId('Study') });

      await expect(home.glyph('Study', 'Boost')).toBeVisible();
      await expect(home.readoutTarget('Study')).toHaveText(/^Boosting until /);
      await expect(home.tile('Study')).toHaveAccessibleName(/, boost, .*Open room$/);
      await world.expectZonesHeat('Study', 25);
    },
  );

  /**
   * @scenario A room is set to Off
   * @given an Off override on the Study
   * @then the card shows "Off" in the status line, the muted temperature and the Manual chip
   * @and the thermostat in Home Assistant is turned off
   */
  test(
    'Room off: "Off" status line, Manual chip, thermostat turned off (FR-510, FR-516, IR-23)',
    { tag: '@critical' },
    async ({ home, ha, world }) => {
      await home.goto();
      await ha.ws.heatwise('rooms/override/set', { room_id: await world.roomId('Study'), target: 'off' });

      await home.expectTone('Study', 'off');
      await expect(home.readoutTarget('Study')).toHaveText(/^Off/);
      await expect(home.readoutCurrent('Study')).toHaveClass(/muted/);
      await expect(home.glyph('Study', 'Manual')).toBeVisible();
      await expect(home.tile('Study')).toHaveAccessibleName(/, manual, .*Open room$/);
      await world.expectZonesOff('Study');
    },
  );

  /**
   * @scenario The thermostats of a room stop responding
   * @given the Study's only thermostat becomes unavailable in Home Assistant
   * @then its card shows an en dash, a warning icon and "Unavailable since ...", with no chip
   * @and when the thermostat comes back the tile returns to normal
   */
  test(
    'Thermostat unavailable (all zones): en dash and "Unavailable" status (FR-510, FR-516, IR-21, IR-23)',
    { tag: '@edge' },
    async ({ home, world }) => {
      await home.goto();
      const restore = await world.makeUnavailable(THERMOSTATS.study.climate);
      try {
        await expect(home.readoutTarget('Study')).toContainText('Unavailable');
        await expect(home.readoutCurrent('Study')).toHaveText('–');
        await expect(home.tileHost('Study').locator('.status .warning')).toBeVisible();
        await expect(home.statusGlyphs('Study')).toHaveCount(0);
        await home.expectTone('Study', 'neutral');
      } finally {
        await restore();
      }
      await home.expectTone('Study', 'neutral');
      await expect(home.readoutTarget('Study')).not.toContainText('Unavailable');
    },
  );

  /**
   * @scenario One of two thermostats of the multi-zone room stops responding
   * @given the Lounge has two thermostats and one becomes unavailable
   * @then the Lounge card shows no chip and no "Unavailable" (the room still works)
   */
  test(
    'Thermostat unavailable (some zones, Lounge): no chip, not unavailable (FR-510, FR-516, IR-23)',
    { tag: '@edge' },
    async ({ home, world }) => {
      await home.goto();
      const restore = await world.makeUnavailable(THERMOSTATS.loungeRight.climate);
      try {
        await expect
          .poll(async () => (await world.room('Lounge')).zones.map((z) => z.available).join())
          .toBe('true,false');
        await expect(home.statusGlyphs('Lounge')).toHaveCount(0);
        await expect(home.readoutTarget('Lounge')).not.toContainText('Unavailable');
        await expect(home.readoutCurrent('Lounge')).not.toHaveText('–');
      } finally {
        await restore();
      }
    },
  );

  /**
   * @scenario The multi-zone room is overridden
   * @given the Lounge with two thermostats
   * @when an override is set for the Lounge
   * @then both thermostats in Home Assistant receive the target (OV-5, P13)
   */
  test(
    'Multi-zone room (Lounge): the override reaches every zone and the tile shows one target (FR-211, FR-510, OV-5)',
    { tag: '@critical' },
    async ({ home, ha, world }) => {
      await home.goto();
      await ha.ws.heatwise('rooms/override/set', { room_id: await world.roomId('Lounge'), target: 23.5 });
      await expect(home.readoutTarget('Lounge')).toHaveText(/^(Heating to|Set to) 23\.5° /);
      await expect(home.glyph('Lounge', 'Manual')).toBeVisible();
      await world.expectZonesHeat('Lounge', 23.5);
    },
  );

  /**
   * @scenario The room with a tado_homekit zone profile
   * @given the Bathroom (profile tado_homekit)
   * @when it is set to Off and then to a target
   * @then Home Assistant gets hvac mode off, then heat with the target (09 Write sequence: heat before setpoint)
   */
  test(
    'tado_homekit room (Bathroom): Off turns the zone off, a target turns it back to heat with the setpoint (FR-211, FR-510, 09 Write sequence)',
    { tag: '@edge' },
    async ({ home, ha, world }) => {
      await home.goto();
      const id = await world.roomId('Bathroom');
      await ha.ws.heatwise('rooms/override/set', { room_id: id, target: 'off' });
      await expect(home.readoutTarget('Bathroom')).toHaveText(/^Off/);
      await world.expectZonesOff('Bathroom');

      await ha.ws.heatwise('rooms/override/set', { room_id: id, target: 22 });
      await expect(home.readoutTarget('Bathroom')).toHaveText(/^(Heating to|Set to) 22\.0° /);
      await world.expectZonesHeat('Bathroom', 22);
    },
  );

  /**
   * @scenario A reading is older than 60 minutes
   * @given a browser whose clock is 65 minutes ahead of the sensors' last update (a stale reading, 05 § Per-room states)
   * @then the current temperature is muted and the card shows an amber clock with how old the reading is
   */
  test(
    'Reading stale: muted temperature, "N min old" in the card (FR-516, IR-21, IR-23)',
    { tag: '@edge' },
    async ({ home, adminPage }) => {
      await adminPage.addInitScript(() => {
        const offset = 65 * 60 * 1000;
        const real = Date.now.bind(Date);
        Date.now = () => real() + offset;
      });
      await home.goto();
      await expect(home.readoutCurrent('Study')).toHaveClass(/muted/);
      await expect(home.tileHost('Study').locator('.stale')).toContainText(/1 h \d+ min old/);
      await expect(home.tile('Study')).toHaveAccessibleName(/1 h \d+ min.*Open room$/);
    },
  );

  /**
   * @scenario A room is disabled
   * @given an administrator disables the Bathroom
   * @then its card says "Disabled" in the status line and still opens the room
   */
  test(
    'Room disabled: status line says Disabled (FR-510, FR-516, IR-23)',
    { tag: '@edge' },
    async ({ home, ha, world }) => {
      const id = await world.roomId('Bathroom');
      await ha.ws.heatwise('rooms/update', { room_id: id, enabled: false });
      try {
        await home.goto();
        await expect(home.readoutTarget('Bathroom')).toHaveText('Disabled');
        await home.expectTone('Bathroom', 'neutral');
        await expect(home.statusGlyphs('Bathroom')).toHaveCount(0);
        await expect(home.tile('Bathroom')).toHaveAccessibleName(/Disabled.*Open room$/);
      } finally {
        await ha.ws.heatwise('rooms/update', { room_id: id, enabled: true });
      }
    },
  );

  /**
   * @scenario Someone changes a thermostat in Home Assistant directly
   * @given the Study following its schedule
   * @when a Home Assistant user sets the Study thermostat to another target
   * @then after the detection debounce Heatwise holds it as a manual override (labelled "set in Home Assistant")
   * @and the home screen shows the Manual in HA chip and the new target
   */
  test(
    'Entity-originated change becomes a manual override per the room policy (FR-221, FR-222, FR-223, FR-510, 09 External-change detection)',
    { tag: '@critical', annotation: { type: 'slow', description: 'waits for the 10 s detection debounce' } },
    async ({ home, ha, world }) => {
      await home.goto();
      const scheduled = (await world.room('Study')).scheduled_target as number;
      const changed = scheduled - 2; // below the 21 °C room: the valve stays off, so the tint is the manual one
      await ha.rest.setClimateTarget(THERMOSTATS.study.climate, changed);

      await expect(home.glyph('Study', 'Manual in HA')).toBeVisible({ timeout: 30_000 });
      await expect(home.readoutTarget('Study')).toHaveText(new RegExp(`^(Heating to|Set to) ${changed.toFixed(1)}° `));
      const room = await world.expectOverride('Study', { source: 'external', target: changed });
      expect(room.override?.label_key).toBe('manual_in_ha');
      expect(room.override?.end_type).toBe('until_next_block');
    },
  );

});
