import type { Locator } from '@playwright/test';
import { expect, test } from '../../fixtures/home-room';
import { THERMOSTATS } from '../../lib/sim-data';

/**
 * @feature S-01 Home: one tile per room and one accent per state
 * The tile of every room state that Home Assistant can produce, asserted on the tile's tone (the whole-card tint),
 * the status glyph and its accessible label (05 § S-01 glyph priority table), the inline temperature readout, and on
 * what Home Assistant's thermostats really hold. Rooms are driven through Home Assistant or the UI, never by
 * mocking Heatwise's WebSocket.
 */
test.describe('S-01 Home tiles', { tag: '@e2e' }, () => {
  /**
   * @scenario Every room follows its schedule
   * @given the three seeded rooms, all on their schedule and comfortable
   * @when an admin opens the home screen
   * @then there is one tile per room, in order, with no status glyph and the neutral tint
   * @and each tile shows the current temperature large and the target smaller and bold on the same line
   * @and the thermostats in Home Assistant hold the scheduled target
   */
  test(
    'Following schedule: neutral tile, no glyph, inline readout, thermostats on the scheduled target (FR-510, FR-516, IR-01, IR-23, TC-05)',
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
      await expect(home.readoutTarget('Study')).toHaveText(`${target}°`);
      await expect(home.tile('Study')).toHaveAccessibleName(`Study 21.0° ${target}°, Current temperature 21 degrees, Target ${target} degrees`); // p8: starts with the visible text (WCAG 2.5.3)

      // current is large, target smaller and bold, both on one baseline (design decision, issue 3)
      const current = await home.readoutCurrent('Study').boundingBox();
      const targetBox = await home.readoutTarget('Study').boundingBox();
      expect(current).not.toBeNull();
      expect(targetBox).not.toBeNull();
      const fontSize = (loc: Locator) => loc.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
      expect(await fontSize(home.readoutTarget('Study'))).toBeLessThan(await fontSize(home.readoutCurrent('Study')));
      expect(await home.readoutTarget('Study').evaluate((el) => Number(getComputedStyle(el).fontWeight))).toBeGreaterThanOrEqual(600);
      // same line: the target's text baseline sits within the current numeral's box
      expect(targetBox!.y + targetBox!.height).toBeLessThanOrEqual(current!.y + current!.height + 1);

      await world.expectZonesHeat('Study', target as number);
    },
  );

  /**
   * @scenario A room is heating
   * @given the Study's room temperature drops below its target so its valve switches on
   * @then the Study tile gets the heat tint, a flame labelled "heating" and the tile name says "heating"
   */
  test(
    'Heating (valve on): heat tint, flame with a text alternative (FR-510, FR-516, IR-21, IR-23)',
    { tag: '@critical' },
    async ({ home, ha, world }) => {
      await home.goto();
      await world.setTemperature('Study', 14);
      await expect
        .poll(async () => (await ha.rest.requireState(THERMOSTATS.study.valve)).state, { timeout: 20_000 })
        .toBe('on');

      await home.expectTone('Study', 'heat');
      await expect(home.flame('Study')).toBeVisible();
      await expect(home.tile('Study')).toHaveAccessibleName(/, heating$/);
      await expect(home.readoutCurrent('Study')).toHaveText('14.0°');
    },
  );

  /**
   * @scenario A manual override with an end
   * @given an override on the Study created for one hour
   * @then the tile shows the "Manual" glyph, the manual tint and the new target
   * @and the thermostat in Home Assistant holds the target
   */
  test(
    'Manual override with an end: Manual glyph, manual tint, thermostat on the override (FR-510, FR-516, FR-211, IR-21, IR-23)',
    { tag: '@critical' },
    async ({ home, ha, world }) => {
      await home.goto();
      const id = await world.roomId('Study');
      await ha.ws.heatwise('rooms/override/set', { room_id: id, target: 22, end: { type: 'fixed_duration', duration_min: 60 } });

      await home.expectTone('Study', 'manual');
      await expect(home.glyph('Study', 'Manual')).toBeVisible();
      await expect(home.readoutTarget('Study')).toHaveText('22°');
      await expect(home.tile('Study')).toHaveAccessibleName(/Target 22 degrees, Manual$/);
      await expect(home.resumeAll).toBeVisible();
      await world.expectZonesHeat('Study', 22);
    },
  );

  /**
   * @scenario A boost is running
   * @given a boost on the Study whose room is warm enough not to heat
   * @then the tile shows the "Boost" glyph and the manual tint, and the thermostat holds the boost temperature
   */
  test(
    'Boost: Boost glyph, manual tint, thermostat on the boost target (FR-510, FR-512, FR-516, IR-21, IR-23)',
    { tag: '@critical' },
    async ({ home, ha, world }) => {
      await world.setTemperature('Study', 26);
      await home.goto();
      await ha.ws.heatwise('rooms/boost/start', { room_id: await world.roomId('Study') });

      await home.expectTone('Study', 'manual');
      await expect(home.glyph('Study', 'Boost')).toBeVisible();
      await expect(home.readoutTarget('Study')).toHaveText('25°');
      await expect(home.tile('Study')).toHaveAccessibleName(/Target 25 degrees, Boost$/);
      await world.expectZonesHeat('Study', 25);
    },
  );

  /**
   * @scenario A room is set to Off
   * @given an Off override on the Study
   * @then the tile shows "Off" as the target, the off tint and the manual glyph
   * @and the thermostat in Home Assistant is turned off
   */
  test(
    'Room off: Off target, off tint, thermostat turned off (FR-510, FR-516, IR-23)',
    { tag: '@critical' },
    async ({ home, ha, world }) => {
      await home.goto();
      await ha.ws.heatwise('rooms/override/set', { room_id: await world.roomId('Study'), target: 'off' });

      await home.expectTone('Study', 'off');
      await expect(home.readoutTarget('Study')).toHaveText('Off');
      await expect(home.glyph('Study', 'Manual')).toBeVisible();
      await expect(home.tile('Study')).toHaveAccessibleName(/Target Off, Manual$/);
      await world.expectZonesOff('Study');
    },
  );

  /**
   * @scenario The thermostats of a room stop responding
   * @given the Study's only thermostat becomes unavailable in Home Assistant
   * @then its tile shows the crossed-out plug glyph "Thermostat not responding", is dimmed and uses the alert tint
   * @and when the thermostat comes back the tile returns to normal
   */
  test(
    'Thermostat unavailable (all zones): plug glyph, alert tint, dimmed tile (FR-510, FR-516, IR-21, IR-23)',
    { tag: '@edge' },
    async ({ home, world }) => {
      await home.goto();
      const restore = await world.makeUnavailable(THERMOSTATS.study.climate);
      try {
        await home.expectTone('Study', 'alert');
        await expect(home.glyph('Study', 'Thermostat not responding')).toBeVisible();
        await expect(home.tile('Study')).toHaveAccessibleName(/Thermostat not responding/);
        await expect(home.tileSurface('Study')).toHaveClass(/dimmed/);
      } finally {
        await restore();
      }
      await home.expectTone('Study', 'neutral');
      await expect(home.statusGlyphs('Study')).toHaveCount(0);
    },
  );

  /**
   * @scenario One of two thermostats of the multi-zone room stops responding
   * @given the Lounge has two thermostats and one becomes unavailable
   * @then the Lounge tile shows no glyph and is not dimmed (the room still works)
   */
  test(
    'Thermostat unavailable (some zones, Lounge): no glyph, not dimmed (FR-510, FR-516, IR-23)',
    { tag: '@edge' },
    async ({ home, world }) => {
      await home.goto();
      const restore = await world.makeUnavailable(THERMOSTATS.loungeRight.climate);
      try {
        await expect
          .poll(async () => (await world.room('Lounge')).zones.map((z) => z.available).join())
          .toBe('true,false');
        await expect(home.statusGlyphs('Lounge')).toHaveCount(0);
        await expect(home.tileSurface('Lounge')).not.toHaveClass(/dimmed/);
        await expect(home.glyph('Lounge', 'Thermostat not responding')).toHaveCount(0);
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
      await expect(home.readoutTarget('Lounge')).toHaveText('23.5°');
      await home.expectTone('Lounge', 'manual');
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
      await expect(home.readoutTarget('Bathroom')).toHaveText('Off');
      await world.expectZonesOff('Bathroom');

      await ha.ws.heatwise('rooms/override/set', { room_id: id, target: 22 });
      await expect(home.readoutTarget('Bathroom')).toHaveText('22°');
      await world.expectZonesHeat('Bathroom', 22);
    },
  );

  /**
   * @scenario A reading is older than 60 minutes
   * @given a browser whose clock is 65 minutes ahead of the sensors' last update (a stale reading, 05 § Per-room states)
   * @then the current temperature is dimmed and the tile name says how old the reading is
   */
  test(
    'Reading stale: current temperature dimmed, tile says how old the reading is (FR-516, IR-21, IR-23)',
    { tag: '@edge' },
    async ({ home, adminPage }) => {
      await adminPage.addInitScript(() => {
        const offset = 65 * 60 * 1000;
        const real = Date.now.bind(Date);
        Date.now = () => real() + offset;
      });
      await home.goto();
      await expect(home.readoutCurrent('Study')).toHaveClass(/stale/);
      await expect(home.tile('Study')).toHaveAccessibleName(/Last reading 1 h \d+ min ago$/);
    },
  );

  /**
   * @scenario A room is disabled
   * @given an administrator disables the Bathroom
   * @then its tile is greyed with the stale tint, says "Disabled" instead of a target and still opens the room
   */
  test(
    'Room disabled: greyed tile saying Disabled instead of a target (FR-510, FR-516, IR-23)',
    { tag: '@edge' },
    async ({ home, ha, world }) => {
      const id = await world.roomId('Bathroom');
      await ha.ws.heatwise('rooms/update', { room_id: id, enabled: false });
      try {
        await home.goto();
        await home.expectTone('Bathroom', 'stale');
        await expect(home.tileHost('Bathroom').getByText('Disabled')).toBeVisible();
        await expect(home.readoutTarget('Bathroom')).toHaveCount(0);
        await expect(home.tileSurface('Bathroom')).toHaveClass(/dimmed/);
        await expect(home.tile('Bathroom')).toHaveAccessibleName(/Disabled$/);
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
   * @and the home screen shows the glyph, the manual tint and the new target
   */
  test(
    'Entity-originated change becomes a manual override per the room policy (FR-221, FR-222, FR-223, FR-510, 09 External-change detection)',
    { tag: '@critical', annotation: { type: 'slow', description: 'waits for the 10 s detection debounce' } },
    async ({ home, ha, world }) => {
      await home.goto();
      const scheduled = (await world.room('Study')).scheduled_target as number;
      const changed = scheduled - 2; // below the 21 °C room: the valve stays off, so the tint is the manual one
      await ha.rest.setClimateTarget(THERMOSTATS.study.climate, changed);

      await expect(home.glyph('Study', 'Manual – set in Home Assistant')).toBeVisible({ timeout: 30_000 });
      await home.expectTone('Study', 'manual');
      await expect(home.readoutTarget('Study')).toHaveText(`${changed}°`);
      const room = await world.expectOverride('Study', { source: 'external', target: changed });
      expect(room.override?.label_key).toBe('manual_in_ha');
      expect(room.override?.end_type).toBe('until_next_block');
    },
  );

});
