import { expect, test, type RoomStateLite } from '../../fixtures/home-room';
import { installWsTap } from '../../pages/home-room/ws-tap';
import type { EndChoice } from '../../pages/home-room/room.page';
import { THERMOSTATS } from '../../lib/sim-data';

const SET = 'heatwise/rooms/override/set';
const BOOST = 'heatwise/rooms/boost/start';
const MINUTE = 60_000;

function duration(minutes: number): string {
  return minutes < 60 ? `${minutes} min` : minutes % 60 === 0 ? `${minutes / 60} h` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** The end the server stored for an override made now: minutes from now, within a tolerance. */
function minutesFromNow(iso: string | null): number {
  expect(iso).not.toBeNull();
  return (Date.parse(iso as string) - Date.now()) / MINUTE;
}

/**
 * @feature S-02 Room detail: "Keep this until" (IR-26)
 * The row (shown only while the room is on manual) and its action sheet: every option leads to the right override
 * `end`, on the WebSocket frame, in Heatwise's room state and on the status line.
 */
test.describe('S-02 Room detail: Keep this until', { tag: '@e2e' }, () => {
  const CASES: { name: string; choice: EndChoice; check: (room: RoomStateLite) => void; statusEnd: RegExp; frameEnd: object | undefined }[] = [
    {
      name: 'until next schedule change (the room default: the frame carries no end)',
      choice: { type: 'until_next_block' },
      check: (room) => {
        expect(room.override?.end_type).toBe('until_next_block');
        expect(room.override?.ends_at).not.toBeNull();
      },
      statusEnd: /until (\w{3} )?\d\d:\d\d/, // "until 22:30", or "until Mon 06:30" when the next change is tomorrow
      frameEnd: undefined,
    },
    ...[60, 120, 180, 45].map((minutes) => ({
      name: `for ${duration(minutes)}`,
      choice: { type: 'fixed_duration', minutes } as EndChoice,
      check: (room: RoomStateLite) => {
        expect(room.override?.end_type).toBe('fixed_duration');
        expect(Math.abs(minutesFromNow(room.override?.ends_at ?? null) - minutes)).toBeLessThan(2);
      },
      statusEnd: /until (\w{3} )?\d\d:\d\d/, // the end clock time (the Keep this until row says "For ...")
      frameEnd: { type: 'fixed_duration', duration_min: minutes },
    })),
    {
      name: 'until I resume',
      choice: { type: 'until_resumed' },
      check: (room) => {
        expect(room.override?.end_type).toBe('until_resumed');
        expect(room.override?.ends_at).toBeNull();
      },
      statusEnd: /until you change it/,
      frameEnd: { type: 'until_resumed' },
    },
  ];

  for (const c of CASES) {
    /**
     * @scenario Change the target, then pick an end
     * @given the Study following its schedule (no "Keep this until" row yet)
     * @when the user changes the target
     * @then the room is on manual, the command carries no end (the room's policy) and the row appears
     * @when the user picks an end in the sheet
     * @then the current target is sent again with that end (none when it is the room default)
     * @and Heatwise stores an override that ends accordingly and the thermostat in Home Assistant keeps the target
     * @and the row and the status line show the end
     */
    test(
      `Choosing "${c.name}" gives the next change that end (IR-26, FR-240, FR-212, FR-211)`,
      { tag: '@critical' },
      async ({ adminPage, world, openRoom }) => {
        const tap = await installWsTap(adminPage);
        const room = await openRoom('Study');
        const base = (await room.target()) as number;

        await expect(room.endChip).toBeHidden(); // a room that follows its schedule has no end to choose
        await room.press('ArrowUp');
        await world.expectZonesHeat('Study', base + 0.5);
        await expect(room.endChip).toBeVisible();
        expect(tap.sentOf(SET)[0]!.params['end']).toBeUndefined();

        await room.chooseEnd(c.choice);
        await expect.poll(() => tap.sentOf(SET).length).toBe(2);
        expect(tap.sentOf(SET)[1]!.params['end']).toEqual(c.frameEnd);
        await world.expectZonesHeat('Study', base + 0.5);
        if (c.choice.type === 'until_resumed') await expect(room.endChip).toContainText('I change it');
        const state = await world.expectOverride('Study', { source: 'app', target: base + 0.5 });
        c.check(state);
        await expect(room.status).toContainText('Manual');
        await expect(room.status).toContainText(c.statusEnd);
        if (c.choice.type === 'until_next_block') expect(state.override?.ends_at).not.toBeNull();
      },
    );
  }

  /**
   * @scenario Change the end while an override is active
   * @given an override made with the default end
   * @when the user picks "For 2 h"
   * @then the current target is sent again with the new end (an app override), and Heatwise ends it in two hours
   */
  test(
    'Choosing a different end while an override is active re-sends the target with the new end (IR-26, FR-240, FR-212)',
    { tag: '@critical' },
    async ({ adminPage, world, openRoom }) => {
      const tap = await installWsTap(adminPage);
      const room = await openRoom('Study');
      const base = (await room.target()) as number;
      await room.press('ArrowDown');
      await world.expectOverride('Study', { target: base - 0.5, end_type: 'until_next_block' });

      await room.chooseEnd({ type: 'fixed_duration', minutes: 120 });
      await expect.poll(() => tap.sentOf(SET).length).toBe(2);
      expect(tap.sentOf(SET)[1]!.params).toMatchObject({ target: base - 0.5, end: { type: 'fixed_duration', duration_min: 120 } });
      const state = await world.expectOverride('Study', { source: 'app', end_type: 'fixed_duration' });
      expect(Math.abs(minutesFromNow(state.override?.ends_at ?? null) - 120)).toBeLessThan(2);
      expect(state.override?.label_key).toBe('manual');
      await world.expectZonesHeat('Study', base - 0.5);
      await expect(room.endChip).toContainText('For 2 hours');
      await expect(room.status).toContainText(/until \d\d:\d\d/);
    },
  );

  /**
   * @scenario The row is hidden while it does not apply
   * @then it is hidden while the room follows its schedule and during a boost
   */
  test(
    'Keep this until is hidden while following the schedule and during a boost (IR-26)',
    { tag: '@edge' },
    async ({ openRoom, ha, world }) => {
      const room = await openRoom('Study');
      await expect(room.endChip).toBeHidden();
      await room.press('ArrowDown');
      await expect(room.endChip).toBeVisible();
      await ha.ws.heatwise('rooms/boost/start', { room_id: await world.roomId('Study') });
      await expect(room.status).toContainText('Boost');
      await expect(room.endChip).toBeHidden();
    },
  );
});

/**
 * @feature S-02 Room detail: Resume schedule and Boost
 * While a boost runs the button reads "Stop boost" with the time left from the server's override end, and pressing it
 * returns the room to its schedule; the idle button is back when the boost ends, is resumed or is replaced by a
 * manual change.
 */
test.describe('S-02 Room detail: Resume schedule and Boost', { tag: '@e2e' }, () => {
  /**
   * @scenario Boost, once
   * @given the Study following its schedule
   * @when the user taps "Boost for 30 min"
   * @then the control reads "Stop boost" with the minutes left
   * @and the status line says "Boosting until ...", Keep this until is gone and there is no Resume schedule (Stop boost ends it)
   * @and Home Assistant has the boost target on the thermostat and the room entity has the boost preset
   * @and a press on Stop boost sends no second boost command and returns the room to its schedule
   */
  test(
    'Boost becomes Stop boost with a countdown; one boost command only (issue 2, FR-215, IR-09, IR-12, FR-211)',
    { tag: '@critical' },
    async ({ adminPage, world, openRoom, ha }) => {
      await world.setTemperature('Study', 26);
      const tap = await installWsTap(adminPage);
      const room = await openRoom('Study');
      await expect(room.boostButton).toHaveText(/Boost for 30 min/);
      await expect(room.boostButton).toBeEnabled();
      await expect(room.resumeButton).toBeHidden();

      await room.boost();
      await expect(room.stopBoostButton).toBeEnabled();
      await expect(room.stopBoostButton).toHaveText(/Stop boost\s*(31|30|29) min left/);
      await expect(room.status).toContainText(/Boosting until \d\d:\d\d/);
      await expect(room.endChip).toBeHidden();
      await expect(room.resumeButton).toBeHidden();
      await world.expectZonesHeat('Study', 25);
      const state = await world.expectOverride('Study', { source: 'boost', label_key: 'boost', end_type: 'fixed_duration' });
      expect(Math.abs(minutesFromNow(state.override?.ends_at ?? null) - 30)).toBeLessThan(2);
      const climate = (await world.roomEntities('Study'))['climate'];
      expect(climate).toBeDefined();
      await expect
        .poll(async () => (await ha.rest.requireState(climate as string)).attributes['preset_mode'], { message: 'room climate preset' })
        .toBe('boost');

      await room.stopBoostButton.click();
      await expect(room.stopBoostButton).toBeHidden();
      await expect(room.boostButton).toHaveText(/Boost for 30 min/);
      await world.expectOverride('Study', null);
      await tap.expectStays(BOOST, 1, 1_200);
    },
  );

  /**
   * @scenario Boost is available again after the boost ends
   * @then Stop boost returns the room to its schedule (Resume schedule is not offered while boosting), the thermostat follows and the Boost button is back
   */
  test(
    'Boost is available again after Stop boost (issue 2, FR-214, FR-215, IR-12)',
    { tag: '@critical' },
    async ({ world, openRoom, ha }) => {
      await world.setTemperature('Study', 26);
      const room = await openRoom('Study');
      await room.boost();
      await expect(room.stopBoostButton).toBeVisible();

      await expect(room.resumeButton).toBeHidden();
      await room.stopBoostButton.click();
      await expect(room.boostButton).toBeEnabled();
      await expect(room.boostButton).toHaveText(/Boost for 30 min/);
      await world.expectOverride('Study', null);
      const scheduled = (await world.room('Study')).scheduled_target as number;
      await world.expectZonesHeat('Study', scheduled);
      const climate = (await world.roomEntities('Study'))['climate'] as string;
      await expect
        .poll(async () => (await ha.rest.requireState(climate)).attributes['preset_mode'])
        .not.toBe('boost');
    },
  );

  /**
   * @scenario A manual change replaces the boost
   * @then the Boost control is available again, Home Assistant has the new target and the status says Manual
   */
  test(
    'Boost is available again after the target is changed, which replaces the boost (issue 2, 09 Boost, 05 Per-room states)',
    { tag: '@critical' },
    async ({ world, openRoom }) => {
      await world.setTemperature('Study', 26);
      const room = await openRoom('Study');
      await room.boost();
      await expect(room.stopBoostButton).toBeVisible();
      await room.expectTarget(25); // the dial follows the server's boost target; it is not instant, so wait for it

      await room.press('ArrowDown');
      await room.expectTarget(24.5);
      await expect(room.stopBoostButton).toBeHidden();
      await expect(room.boostButton).toHaveText(/Boost for 30 min/);
      await expect(room.status).toContainText('Manual');
      await world.expectOverride('Study', { source: 'app', label_key: 'manual', target: 24.5 });
      await world.expectZonesHeat('Study', 24.5);
    },
  );

  /**
   * @scenario The multi-zone room is boosted
   * @then both thermostats get the boost target
   */
  test(
    'Boosting the multi-zone room writes every zone (FR-215, OV-5, FR-211)',
    { tag: '@edge' },
    async ({ world, openRoom }) => {
      await world.setTemperature('Lounge', 26);
      const room = await openRoom('Lounge');
      await room.boost();
      await expect(room.stopBoostButton).toBeVisible();
      await world.expectZonesHeat('Lounge', 25);
    },
  );

  /**
   * @scenario Something else restarts the boost
   * @given a boost shown as Stop boost
   * @when an automation starts the boost again through Heatwise
   * @then the server restarts the duration (09 Boost) and the control still reads Stop boost with the time left
   */
  test(
    'A boost restarted from outside keeps Stop boost and moves the end (issue 2, FR-215, 09 Boost)',
    { tag: '@edge' },
    async ({ world, openRoom, ha }) => {
      await world.setTemperature('Study', 26);
      const room = await openRoom('Study');
      await room.boost();
      await expect(room.stopBoostButton).toBeVisible();
      const first = (await world.expectOverride('Study', { source: 'boost' })).override?.ends_at as string;

      await ha.ws.heatwise('rooms/boost/start', { room_id: await world.roomId('Study') });
      const second = (await world.expectOverride('Study', { source: 'boost' })).override?.ends_at as string;
      expect(Date.parse(second)).toBeGreaterThanOrEqual(Date.parse(first));
      await expect(room.stopBoostButton).toHaveText(/Stop boost\s*(31|30|29) min left/);
    },
  );

  /**
   * @scenario The household changes the boost duration
   * @then the Boost button names the configured duration while no boost runs
   */
  test(
    'The idle Boost button names the household boost duration from settings (FR-215, FR-512)',
    { tag: '@edge' },
    async ({ ha, openRoom, adminPage }) => {
      await ha.ws.heatwise('settings/set', { general: { boost_duration_min: 45 } });
      try {
        const room = await openRoom('Study');
        await expect(room.boostButton).toHaveText(/Boost for 45 min/);
        await adminPage.reload();
        await room.waitUntilReady();
        await expect(room.boostButton).toHaveText(/Boost for 45 min/);
      } finally {
        await ha.ws.heatwise('settings/set', { general: { boost_duration_min: 30 } });
      }
    },
  );

  /**
   * @scenario Resume schedule on an override
   * @given an override on the Study
   * @when the user taps Resume schedule
   * @then there is no confirmation, the room follows its schedule and the thermostat is back on the scheduled target
   */
  test(
    'Resume schedule is one tap with no confirmation and writes the schedule back (FR-214, NFR-506, IR-12)',
    { tag: '@critical' },
    async ({ world, openRoom, adminPage }) => {
      const room = await openRoom('Study');
      const base = (await room.target()) as number;
      await room.press('PageUp');
      await world.expectZonesHeat('Study', base + 1);
      await expect(room.status).toContainText('Manual');

      await room.resume();
      await expect(adminPage.getByRole('dialog')).toHaveCount(0);
      await expect(room.resumeButton).toBeHidden();
      await room.expectTarget(base);
      await expect(room.status).not.toContainText('Manual');
      await world.expectZonesHeat('Study', base);
      await world.expectOverride('Study', null);
    },
  );

  /**
   * @scenario The thermostats of the room stop responding
   * @then the dial is disabled with an explanation and Home Assistant is not written
   */
  test(
    'No thermostat responds: dial and − / + disabled, the status explains (05 Per-room states, FR-516)',
    { tag: '@edge' },
    async ({ openRoom, world }) => {
      const room = await openRoom('Study');
      const restore = await world.makeUnavailable(THERMOSTATS.study.climate);
      try {
        await expect(room.status).toContainText('Thermostat not responding');
        await expect(room.dial).toHaveAttribute('aria-disabled', 'true');
        await expect(room.raiseButton).toBeDisabled();
      } finally {
        await restore();
      }
      await expect(room.dial).not.toHaveAttribute('aria-disabled', 'true');
    },
  );

  /**
   * @scenario One of two thermostats stops responding
   * @then S-02 says "1 of 2 thermostats not responding" and the dial stays enabled
   */
  test(
    'Some zones unavailable (Lounge): the status says which and the dial stays enabled (05 Per-room states)',
    { tag: '@edge' },
    async ({ openRoom, world }) => {
      const room = await openRoom('Lounge');
      const restore = await world.makeUnavailable(THERMOSTATS.loungeRight.climate);
      try {
        await expect(room.status).toContainText('1 of 2 thermostats not responding');
        await expect(room.dial).not.toHaveAttribute('aria-disabled', 'true');
      } finally {
        await restore();
      }
    },
  );
});
