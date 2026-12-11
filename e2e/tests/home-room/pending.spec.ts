import { expect, test } from '../../fixtures/home-room';
import { installWsTap } from '../../pages/home-room/ws-tap';
import { HomeScreen } from '../../pages/home-room/home.page';
import type { Locator } from '@playwright/test';

const SET = 'heatwise/rooms/override/set';
const BOOST = 'heatwise/rooms/boost/start';
const RESUME = 'heatwise/rooms/override/resume';
const MODE = 'heatwise/mode/set';
const RESUME_ALL = 'heatwise/overrides/resume_all';

const style = (locator: Locator, property: 'animationName' | 'outlineStyle') =>
  locator.evaluate((el, prop) => getComputedStyle(el)[prop], property);

/**
 * @feature Pending state of every control on Home and Room detail (UX issue 6)
 * While a command is in flight the tile, the dial and the mode control show the pending style: a pulsing, dulled version of
 * the colour of the state the command is heading to, with aria-busy and a "Sending…" label (the dial instead says
 * "Applying..." with a spinner in that colour, so a quick reply does not flash the whole control), settling to the confirmed state
 * (or rolling back) when the result arrives. The server reply is delayed with a passthrough tap on the WebSocket
 * (the command still reaches Home Assistant); nothing is mocked.
 */
test.describe('Pending state', { tag: '@e2e' }, () => {
  /**
   * @scenario A new target is in flight
   * @given the result of the command is delayed
   * @when the user changes the target
   * @then the dial is busy and says "Applying..." (spinner in the manual tone) while the screen already shows the new value
   * @when the user goes back to Home meanwhile
   * @then the room's tile pulses too (and only that tile)
   * @when the result arrives
   * @then both settle on the confirmed state: no pending style, the Manual chip, the new target
   */
  test(
    'Setpoint: dial says Applying... and the tile pulses in the manual tone while in flight, then settle (IR-06, IR-23, FR-515, issue 6)',
    { tag: '@critical' },
    async ({ adminPage, openRoom, world }) => {
      const tap = await installWsTap(adminPage, { hold: [SET] });
      const room = await openRoom('Study');
      const base = (await room.target()) as number;

      await room.press('ArrowUp');
      await expect.poll(() => tap.heldCount).toBeGreaterThan(0);
      await room.expectTarget(base + 0.5); // optimistic
      await expect(room.pendingDial).toHaveAttribute('data-pending-tone', 'manual');
      await expect(room.pendingDial).toHaveAttribute('aria-busy', 'true');
      await expect(room.applyingIndicator).toHaveText('Applying...');
      await expect(room.pendingDial, 'no pulsing disc behind the dial').not.toHaveClass(/hw-pending/);

      await room.shell.backButton.click();
      const home = new HomeScreen(adminPage);
      await home.waitUntilReady();
      await expect(home.tileCard('Study').locator('hw-pending-dot')).toBeVisible();
      await expect(home.tileCard('Lounge').locator('hw-pending-dot')).toHaveCount(0);
      await expect(home.readoutTarget('Study')).toContainText(`Setting to ${(base + 0.5).toFixed(1)}°`);
      await expect(home.readoutTarget('Study')).toContainText('waiting for the thermostat');

      tap.release();
      await expect(home.tileCard('Study').locator('hw-pending-dot')).toHaveCount(0);
      await expect(home.glyph('Study', 'Manual')).toBeVisible();
      await expect(home.readoutTarget('Study')).toHaveText(new RegExp(`^(Heating to|Set to) ${(base + 0.5).toFixed(1)}°`));
      await world.expectZonesHeat('Study', base + 0.5);
    },
  );

  /**
   * @scenario Off is in flight
   * @then the dial and the tile pulse in the off tone
   */
  test(
    'Off: the dial and the tile head for the off tone (IR-06, IR-23, issue 6)',
    { tag: '@critical' },
    async ({ adminPage, openRoom, world }) => {
      const tap = await installWsTap(adminPage, { hold: [SET] });
      const room = await openRoom('Study');
      await room.setOffByKeyboard();
      await expect.poll(() => tap.heldCount).toBeGreaterThan(0);
      await expect(room.pendingDial).toHaveAttribute('data-pending-tone', 'off');
      await expect(room.dialNumber).toHaveText('Off');

      await room.shell.backButton.click();
      const home = new HomeScreen(adminPage);
      await expect(home.tileCard('Study').locator('hw-pending-dot')).toHaveCount(0);

      tap.release();
      await home.expectTone('Study', 'off');
      await expect(home.readoutTarget('Study')).toHaveText(/^Off/);
      await world.expectZonesOff('Study');
    },
  );

  /**
   * @scenario Boost is in flight
   * @then the dial pulses in the manual tone, the Boost control shows its busy state, and then the time left
   */
  test(
    'Boost: pending in the manual tone, then the control shows the time left (IR-06, IR-23, issue 2, issue 6)',
    { tag: '@critical' },
    async ({ adminPage, openRoom, world }) => {
      await world.setTemperature('Study', 26);
      const tap = await installWsTap(adminPage, { hold: [BOOST] });
      const room = await openRoom('Study');
      await room.boost();
      await expect.poll(() => tap.heldCount).toBeGreaterThan(0);
      await expect(room.pendingDial).toHaveAttribute('data-pending-tone', 'manual');
      await expect(room.boostButton).toBeDisabled();

      tap.release();
      await expect(room.pendingDial).not.toHaveAttribute('aria-busy', 'true');
      await expect(room.stopBoostButton).toHaveText(/Stop boost\s*(31|30|29) min left/);
      await world.expectZonesHeat('Study', 25);
    },
  );

  /**
   * @scenario Resume is in flight
   * @then the dial pulses in the neutral (schedule) tone and settles back to following the schedule
   */
  test(
    'Resume: pending in the neutral tone, then the schedule (IR-06, IR-23, FR-214, issue 6)',
    { tag: '@critical' },
    async ({ adminPage, openRoom, world, ha }) => {
      await ha.ws.heatwise('rooms/override/set', { room_id: await world.roomId('Study'), target: 23 });
      const tap = await installWsTap(adminPage, { hold: [RESUME] });
      const room = await openRoom('Study');
      await expect(room.resumeButton).toBeVisible();
      await room.resume();
      await expect.poll(() => tap.heldCount).toBeGreaterThan(0);
      await expect(room.pendingDial).toHaveAttribute('data-pending-tone', 'neutral');

      await room.shell.backButton.click();
      const home = new HomeScreen(adminPage);
      await expect(home.tileCard('Study').locator('hw-pending-dot')).toHaveCount(0);

      tap.release();
      await home.expectTone('Study', 'neutral');
      await world.expectOverride('Study', null);
    },
  );

  /**
   * @scenario A new end is in flight
   * @given an override is active and the user picks another end in the duration sheet
   * @then the dial pulses in the manual tone until the result arrives
   */
  test(
    'Duration change: the re-sent target is pending in the manual tone (IR-26, IR-06, IR-23, issue 6)',
    { tag: '@edge' },
    async ({ adminPage, openRoom, world, ha }) => {
      await ha.ws.heatwise('rooms/override/set', { room_id: await world.roomId('Study'), target: 23 });
      const tap = await installWsTap(adminPage, { hold: [SET] });
      const room = await openRoom('Study');
      await room.chooseEnd({ type: 'until_resumed' });
      await expect.poll(() => tap.heldCount).toBeGreaterThan(0);
      await expect(room.pendingDial).toHaveAttribute('data-pending-tone', 'manual');
      tap.release();
      await expect(room.pendingDial).not.toHaveAttribute('aria-busy', 'true');
      await expect(room.status).toContainText('until you change it');
    },
  );

  /**
   * @scenario The global mode is in flight
   * @then the mode control shows the new mode at once and pulses in that mode's tone; the Undo is offered only once the server confirmed
   */
  test(
    'Global mode: the control pulses in the target mode tone, then settles and offers Undo (IR-06, IR-10, IR-23, issue 6)',
    { tag: '@critical' },
    async ({ adminPage, home, world }) => {
      const tap = await installWsTap(adminPage, { hold: [MODE] });
      await home.goto();
      await home.chooseMode('Off');
      await expect.poll(() => tap.heldCount).toBeGreaterThan(0);
      await expect(home.modeOption('Off')).toHaveAttribute('aria-checked', 'true');
      await expect(home.modeControlHost).toHaveClass(/hw-pending/);
      await expect(home.modeControlHost).toHaveAttribute('data-pending-tone', 'off');
      await expect(home.modeControlHost).toHaveAttribute('aria-busy', 'true');
      await expect(home.modeOption('Home')).toBeDisabled(); // one change at a time
      await expect(home.heatingOffToast).toBeHidden();

      tap.release();
      await expect(home.modeControlHost).not.toHaveClass(/hw-pending/);
      await expect(home.heatingOffToast).toBeVisible();
      await expect(home.modeOption('Off')).toHaveAttribute('aria-checked', 'true');
      await world.expectZonesOff('Study');

      // and back to Home heads for the comfort tone
      tap.holdAgain();
      await home.undoButton.click();
      await expect.poll(() => tap.heldCount).toBeGreaterThan(0);
      await expect(home.modeControlHost).toHaveAttribute('data-pending-tone', 'comfort');
      tap.release();
      await expect(home.modeControlHost).not.toHaveClass(/hw-pending/);
      await expect(home.modeOption('Home')).toHaveAttribute('aria-checked', 'true');
    },
  );

  /**
   * @scenario Resume all is in flight
   * @then the row pulses and settles when the rooms are resumed
   */
  test(
    'Resume all: the row pulses while in flight, then disappears (IR-06, IR-09, issue 6)',
    { tag: '@edge' },
    async ({ adminPage, home, world, ha }) => {
      await ha.ws.heatwise('rooms/override/set', { room_id: await world.roomId('Study'), target: 23 });
      await ha.ws.heatwise('rooms/override/set', { room_id: await world.roomId('Lounge'), target: 24 });
      const tap = await installWsTap(adminPage, { hold: [RESUME_ALL] });
      await home.goto();
      await home.resumeAll.click();
      await expect.poll(() => tap.heldCount).toBeGreaterThan(0);
      await expect(home.resumeAllHost).toHaveClass(/hw-pending/);
      await expect(home.resumeAllHost).toHaveAttribute('aria-busy', 'true');
      tap.release();
      await expect(home.resumeAll).toBeHidden();
      await world.expectOverride('Study', null);
      await world.expectOverride('Lounge', null);
    },
  );

  /**
   * @scenario Reduced motion
   * @given the user prefers reduced motion
   * @then the pending style does not animate; a dashed outline and a visible "Sending…" label say the state without colour or motion
   * @and with motion allowed the same elements pulse and the label is only for assistive technology
   */
  test(
    'Reduced motion: no animation, a dashed outline and a visible Sending… label on tile and mode control, a static Applying... on the dial (IR-24, IR-23, issue 6)',
    { tag: '@critical' },
    async ({ adminPage, openRoom, home }) => {
      const tap = await installWsTap(adminPage, { hold: [SET, MODE] });

      // motion allowed: the dial's spinner turns; "Applying..." is always visible
      await adminPage.emulateMedia({ reducedMotion: 'no-preference' });
      const room = await openRoom('Study');
      await room.press('ArrowUp');
      await expect.poll(() => tap.heldCount).toBeGreaterThan(0);
      const spinner = room.applyingIndicator.locator('hw-spinner svg');
      // Angular scopes the keyframes name to the component, so match the end of it.
      expect(await style(spinner, 'animationName')).toMatch(/hw-spin$/);
      await expect(room.applyingIndicator).toBeVisible();

      // reduced motion: a static spinner arc and the same visible label (the emulation applies live)
      await adminPage.emulateMedia({ reducedMotion: 'reduce' });
      expect(await style(spinner, 'animationName')).toBe('none');
      await expect(room.applyingIndicator).toHaveText('Applying...');

      await room.shell.backButton.click();
      await home.waitUntilReady();
      // the tile's pending dot stays (the text says "Setting to ... waiting for the thermostat") but does not pulse
      const dot = home.tileCard('Study').locator('hw-pending-dot .dot');
      await expect(dot).toBeVisible();
      expect(await style(dot, 'animationName')).toBe('none');
      await expect(home.readoutTarget('Study')).toContainText('waiting for the thermostat');

      tap.release();
      await expect(home.tileCard('Study').locator('hw-pending-dot')).toHaveCount(0);

      tap.holdAgain();
      await home.chooseMode('Off');
      await expect.poll(() => tap.heldCount).toBeGreaterThan(0);
      expect(await style(home.modeControlHost, 'animationName')).toBe('none');
      expect(await style(home.modeControlHost, 'outlineStyle')).toBe('dashed');
      await expect(home.modeControlHost.locator('.hw-pending-label')).toBeVisible();
      tap.release();
      await expect(home.modeControlHost).not.toHaveClass(/hw-pending/);
    },
  );

  /**
   * @scenario A command never reaches Home Assistant
   * @given the frames of the commands are lost on the way
   * @then after 10 s the dial, the tile and the mode control return to the last server state and a toast says "Not sent – …"
   * @and Home Assistant never received anything
   */
  test(
    'Timeout rolls back: dial, Resume, Boost and the mode control return to the server state with a toast after 10 s (IR-06, FR-515, issue 6)',
    {
      tag: '@edge',
      annotation: { type: 'limited', description: 'each rollback waits for the 10 s command timeout; viewport-independent: desktop-light + m360-light only' },
    },
    async ({ adminPage, openRoom, home, world, ha }, testInfo) => {
      test.skip(!['desktop-light', 'm360-light'].includes(testInfo.project.name), 'viewport-independent, 4 x 10 s');
      test.setTimeout(120_000);
      await ha.ws.heatwise('rooms/override/set', { room_id: await world.roomId('Study'), target: 23 });
      const tap = await installWsTap(adminPage, { drop: [SET, BOOST, RESUME, MODE] });
      const room = await openRoom('Study');
      await expect(room.resumeButton).toBeVisible();

      // a new target
      await room.press('ArrowUp');
      await expect(room.pendingDial).toHaveAttribute('aria-busy', 'true');
      await room.expectTarget(23.5);
      await expect(room.pendingDial).not.toHaveAttribute('aria-busy', 'true', { timeout: 15_000 });
      await room.expectTarget(23);
      await expect(room.shell.toast('Not sent – Study is still 23°')).toBeVisible();

      // Boost
      await room.boost();
      await expect(room.pendingDial).toHaveAttribute('aria-busy', 'true');
      await expect(room.pendingDial).not.toHaveAttribute('aria-busy', 'true', { timeout: 15_000 });
      await expect(room.shell.toast('Not sent – Study was not boosted')).toBeVisible();
      await expect(room.boostButton).toBeEnabled();

      // Resume
      await room.resume();
      await expect(room.pendingDial).toHaveAttribute('data-pending-tone', 'neutral');
      await expect(room.pendingDial).not.toHaveAttribute('aria-busy', 'true', { timeout: 15_000 });
      await expect(room.shell.toast('Not sent – Study is still on manual')).toBeVisible();
      await expect(room.resumeButton).toBeVisible();

      // global mode
      await room.shell.backButton.click();
      await home.waitUntilReady();
      await home.chooseMode('Off');
      await expect(home.modeControlHost).toHaveClass(/hw-pending/);
      await expect(home.modeControlHost).not.toHaveClass(/hw-pending/, { timeout: 15_000 });
      await expect(home.modeOption('Home')).toHaveAttribute('aria-checked', 'true');
      await expect(home.shell.toast('Mode not changed, it is still Home')).toBeVisible();

      // nothing reached Home Assistant: the override of the first step is untouched
      expect(tap.sentOf(SET)).toHaveLength(1);
      expect(await world.globalMode()).toBe('home');
      await world.expectOverride('Study', { target: 23 });
      await world.expectZonesHeat('Study', 23);
    },
  );
});
