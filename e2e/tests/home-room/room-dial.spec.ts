import { expect, test } from '../../fixtures/home-room';
import { installWsTap } from '../../pages/home-room/ws-tap';
import { THERMOSTATS } from '../../lib/sim-data';

const SET = 'heatwise/rooms/override/set';

/**
 * @feature S-02 Room detail: the dial
 * Pointer drag (release-to-commit), keyboard, − / + with the 1.0 s debounce, the 0.5 °C step, the optimistic value and
 * one command in flight per room, each checked on the screen, on the WebSocket frames the page sent and on what the
 * `climate.*` zone entities in Home Assistant really received (target, hvac mode, every zone of a multi-zone room).
 */
test.describe('S-02 Room detail: the dial', { tag: '@e2e' }, () => {
  /**
   * @scenario Drag the dial
   * @given the Study following its schedule
   * @when the user presses on the arc and drags to another value
   * @then the dial shows the candidate value and nothing is sent yet (IR-02)
   * @when the user releases
   * @then exactly one command is sent, on the 0.5 °C step, and the thermostat in Home Assistant gets that target
   */
  test(
    'Dragging the dial sends nothing until release, then one command on the 0.5 step (IR-02, IR-04, FR-513, FR-211)',
    { tag: '@critical' },
    async ({ adminPage, world, openRoom, ha }) => {
      const tap = await installWsTap(adminPage);
      const room = await openRoom('Study');
      const before = await room.target();
      const shownBefore = await room.dialNumber.textContent();

      await room.dragTo(0.8);
      await expect(room.dialNumber).not.toHaveText(shownBefore ?? '');
      const candidate = (await room.dialNumber.textContent()) ?? '';
      expect(candidate).toMatch(/^\d+\.\d°$/);
      await tap.expectStays(SET, 0, 1_500); // longer than the 1.0 s step debounce: a drag must not use it
      expect((await ha.rest.requireState(THERMOSTATS.study.climate)).attributes.temperature).toBe(before);

      await room.release();
      await expect.poll(() => tap.sentOf(SET).length).toBe(1);
      const sent = tap.sentOf(SET)[0]!.params['target'] as number;
      expect(sent).not.toBe(before);
      expect((sent * 2) % 1).toBe(0); // 0.5 °C step
      expect(`${sent.toFixed(1)}°`).toBe(candidate);
      await room.expectTarget(sent);
      await world.expectZonesHeat('Study', sent);
      expect(tap.sentOf(SET)).toHaveLength(1);
    },
  );

  /**
   * @scenario Drag across the whole arc
   * @then the value never leaves the room's range and Off is the lowest detent
   */
  test(
    'Dragging to the start of the arc selects Off, to the end the room maximum (IR-05, IR-02)',
    { tag: '@edge' },
    async ({ adminPage, world, openRoom }) => {
      const tap = await installWsTap(adminPage);
      const room = await openRoom('Study');

      await room.dragTo(1);
      await expect(room.dialNumber).toHaveText('25.0°');
      await room.release();
      await world.expectZonesHeat('Study', 25);

      await room.dragTo(0);
      await expect(room.dialNumber).toHaveText('Off');
      await room.release();
      await world.expectZonesOff('Study');
      await room.expectTarget('off');
      expect(tap.sentOf(SET).map((c) => c.params['target'])).toEqual([25, 'off']);
    },
  );

  /**
   * @scenario Keyboard
   * @given the dial has focus
   * @then arrows move by one 0.5 step, Page Up/Down by 1 °C, Home to the minimum, End to the maximum, and the room's
   *       thermostat in Home Assistant follows every committed value
   */
  test(
    'Keyboard: arrows 0.5, Page Up/Down 1 degree, Home/End minimum and maximum, one command per burst (IR-22, IR-03, IR-04, FR-513)',
    { tag: '@critical' },
    async ({ adminPage, world, openRoom }) => {
      const tap = await installWsTap(adminPage);
      const room = await openRoom('Study');
      const start = await room.target();
      expect(typeof start).toBe('number');
      const base = start as number;

      await room.press('ArrowUp', 'ArrowUp', 'ArrowUp');
      await room.expectTarget(base + 1.5);
      await world.expectZonesHeat('Study', base + 1.5);
      expect(tap.sentOf(SET)).toHaveLength(1);

      await room.press('PageDown');
      await world.expectZonesHeat('Study', base + 0.5);
      await room.press('PageUp', 'ArrowDown');
      await world.expectZonesHeat('Study', base + 1);

      await room.press('End');
      await room.expectTarget(25);
      await world.expectZonesHeat('Study', 25);

      // The room minimum is 5 °C; the frost floor (10 °C by default, FR-241) raises what is written and shown.
      await room.press('Home');
      await world.expectZonesHeat('Study', 10);
      await room.expectTarget(10);
      await expect(room.status).toContainText('Manual'); // the override stays; its effective target is the floor

      await room.setOffByKeyboard();
      await room.expectTarget('off');
      await world.expectZonesOff('Study');
      expect(tap.sentOf(SET).map((c) => c.params['target'])).toEqual([base + 1.5, base + 0.5, base + 1, 25, 5, 'off']);
    },
  );

  /**
   * @scenario Rapid taps on + and −
   * @when the user taps + four times quickly
   * @then the screen follows at once, ONE command is sent 1.0 s after the last tap, and Home Assistant gets
   *       the final value (not the intermediate ones)
   */
  test(
    '− / + taps are coalesced: one command 1.0 s after the last tap, Home Assistant sees only the final value (IR-03, IR-04, FR-513)',
    { tag: '@critical' },
    async ({ adminPage, world, openRoom, ha }) => {
      const tap = await installWsTap(adminPage);
      const room = await openRoom('Study');
      const base = (await room.target()) as number;
      const writes: (number | null | undefined)[] = [];
      const unsubscribe = await ha.ws.subscribe('subscribe_trigger', { trigger: { platform: 'state', entity_id: THERMOSTATS.study.climate, attribute: 'temperature' } }, (event) => {
        const to = (event as { variables?: { trigger?: { to_state?: { attributes?: { temperature?: number } } } } }).variables?.trigger?.to_state;
        writes.push(to?.attributes?.temperature);
      });

      await room.tapRaise(4);
      const lastTap = Date.now();
      await room.expectTarget(base + 2); // optimistic: the screen moves at once
      expect(tap.sentOf(SET)).toHaveLength(0);

      await expect.poll(() => tap.sentOf(SET).length).toBe(1);
      expect(tap.sentOf(SET)[0]!.at - lastTap).toBeGreaterThanOrEqual(800); // 1.0 s after the last tap (click + CI jitter)
      expect(tap.sentOf(SET)[0]!.params['target']).toBe(base + 2);
      await world.expectZonesHeat('Study', base + 2);
      await tap.expectStays(SET, 1, 1_200);
      await unsubscribe();
      expect(writes).toEqual([base + 2]);

      // and the same going down
      await room.tapLower(3);
      await world.expectZonesHeat('Study', base + 0.5);
      expect(tap.sentOf(SET)).toHaveLength(2);
    },
  );

  /**
   * @scenario The multi-zone room
   * @given the Lounge with two thermostats
   * @when the user raises the target and then turns the room Off
   * @then both thermostats in Home Assistant receive the target, and later both are turned off
   */
  test(
    'Multi-zone room (Lounge): the dial writes every zone, Off turns every zone off (OV-5, FR-211, FR-203)',
    { tag: '@critical' },
    async ({ world, openRoom }) => {
      const room = await openRoom('Lounge');
      const base = (await room.target()) as number;
      await room.press('PageUp');
      await world.expectZonesHeat('Lounge', base + 1);
      await expect(room.status).toContainText('Manual');

      await room.setOffByKeyboard();
      await world.expectZonesOff('Lounge');
      await expect(room.status).toContainText('Manual');
    },
  );

  /**
   * @scenario The tado_homekit room
   * @given the Bathroom, whose zone profile is tado_homekit
   * @when the user sets Off and then a target
   * @then Home Assistant gets hvac mode off and then heat + the setpoint (heat is sent before the setpoint)
   */
  test(
    'tado_homekit room (Bathroom): Off then a target brings the zone back to heat with the setpoint (FR-236, FR-203, FR-211)',
    { tag: '@edge' },
    async ({ world, openRoom }) => {
      const room = await openRoom('Bathroom');
      await room.setOffByKeyboard();
      await world.expectZonesOff('Bathroom');

      await room.press('End');
      await room.expectTarget(25);
      await world.expectZonesHeat('Bathroom', 25);
      await room.press('PageDown');
      await world.expectZonesHeat('Bathroom', 24);
    },
  );

  /**
   * @scenario One command in flight per room
   * @given the result of the first command is delayed
   * @when the user makes a second change
   * @then the second command is not sent until the first has its result, and then only the latest value is sent
   */
  test(
    'One command in flight per room: a newer value waits for the previous result, then only the latest is sent (IR-07, IR-06, FR-515)',
    { tag: '@edge' },
    async ({ adminPage, world, openRoom }) => {
      const tap = await installWsTap(adminPage, { hold: [SET] });
      const room = await openRoom('Study');
      const base = (await room.target()) as number;

      await room.press('ArrowUp');
      await expect.poll(() => tap.sentOf(SET).length).toBe(1);
      await room.press('ArrowUp'); // base + 1 while the first (base + 0.5) is still unanswered
      await room.press('ArrowUp'); // and base + 1.5: only the latest may be sent
      await tap.expectStays(SET, 1, 1_600);
      await room.expectTarget(base + 1.5);

      tap.release();
      await expect.poll(() => tap.sentOf(SET).length).toBe(2);
      expect(tap.sentOf(SET).map((c) => c.params['target'])).toEqual([base + 0.5, base + 1.5]);
      await world.expectZonesHeat('Study', base + 1.5);
      await room.expectTarget(base + 1.5);
    },
  );

  /**
   * @scenario The connection is lost while the room is open
   * @then the dial, − / +, Resume and Boost are disabled, key presses send nothing and Home Assistant is untouched
   */
  test(
    'Controls are disabled when not live and key presses send nothing (IR-08, FR-526)',
    { tag: '@edge', annotation: { type: 'limited', description: 'viewport-independent (connection state): desktop-light + m360-light only' } },
    async ({ adminPage, world, openRoom, ha }, testInfo) => {
      test.skip(!['desktop-light', 'm360-light'].includes(testInfo.project.name), 'viewport-independent');
      await ha.ws.heatwise('rooms/override/set', { room_id: await world.roomId('Study'), target: 23 });
      const tap = await installWsTap(adminPage);
      const room = await openRoom('Study');
      await expect(room.resumeButton).toBeEnabled();

      await tap.dropConnection();
      try {
        await expect(room.shell.reconnectingBanner.or(room.shell.staleBanner).or(room.shell.unreachableBanner).first()).toBeVisible({ timeout: 30_000 });
        await expect(room.dial).toHaveAttribute('aria-disabled', 'true');
        await expect(room.raiseButton).toBeDisabled();
        await expect(room.lowerButton).toBeDisabled();
        await expect(room.resumeButton).toBeDisabled();
        await expect(room.boostButton).toBeDisabled();
        await room.dial.focus();
        await adminPage.keyboard.press('ArrowUp');
        await tap.expectStays(SET, 0, 1_500);
      } finally {
        tap.restoreConnection();
      }
      await expect(room.resumeButton).toBeEnabled({ timeout: 60_000 });
      await world.expectZonesHeat('Study', 23);
    },
  );

  /**
   * @scenario Someone changes the room's thermostat in Home Assistant
   * @when a Home Assistant user sets the Study thermostat directly
   * @then after the debounce S-02 shows "Manual – set in Home Assistant" with the end per the room policy, and the dial shows the new target
   */
  test(
    'Entity-originated change shows as a manual override on S-02 per the room policy (FR-221, FR-222, FR-223, FR-516, 09 External-change detection)',
    { tag: '@critical', annotation: { type: 'slow', description: 'waits for the 10 s detection debounce' } },
    async ({ world, openRoom, ha }) => {
      const room = await openRoom('Study');
      const scheduled = (await room.target()) as number;
      await ha.rest.setClimateTarget(THERMOSTATS.study.climate, scheduled - 2);

      await expect(room.status).toContainText('Manual – set in Home Assistant', { timeout: 30_000 });
      await room.expectTarget(scheduled - 2);
      await expect(room.resumeButton).toBeVisible();
      const state = await world.expectOverride('Study', { source: 'external', target: scheduled - 2 });
      expect(state.override?.end_type).toBe('until_next_block'); // the room policy (default)
      await expect(room.status).toContainText('until');
    },
  );
});
