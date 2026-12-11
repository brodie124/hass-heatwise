import { expect, test } from '../../fixtures/home-room';
import { HomeScreen } from '../../pages/home-room/home.page';
import { RoomScreen } from '../../pages/home-room/room.page';
import { installWsTap } from '../../pages/home-room/ws-tap';
import { ROOM_NAMES } from '../../lib/sim-data';

/**
 * @feature S-01 Home: global mode and Resume all
 * The global Home/Off control with its 8 s Undo (IR-10), the contextual "Resume all" row (IR-09), permissions
 * (IR-13) and the disabled state while the connection is not live (IR-08), each checked on the screen and on the
 * thermostats Home Assistant really holds.
 */
test.describe('S-01 Home controls', { tag: '@e2e' }, () => {
  /**
   * @scenario Global Off with Undo
   * @given every room follows its schedule
   * @when the admin chooses Off
   * @then every card says "Heating off" and a "Heating off" toast with Undo appears for 8 s
   * @and every thermostat in Home Assistant, including both Lounge zones, is turned off
   * @when the admin taps Undo
   * @then the mode is Home again and every thermostat is back on its scheduled target
   */
  test(
    'Global Off applies at once, turns every thermostat off, and Undo brings them back (FR-217, FR-517, IR-10, IR-12, IR-23)',
    { tag: '@critical' },
    async ({ home, world }) => {
      await home.goto();
      await home.chooseMode('Off');

      await expect(home.modeOption('Off')).toHaveAttribute('aria-checked', 'true');
      await expect(home.heatingOffToast).toBeVisible();
      await expect(home.undoButton).toBeVisible();
      for (const name of ROOM_NAMES) {
        await home.expectTone(name, 'off');
        await expect(home.readoutTarget(name)).toHaveText('Heating off');
        await world.expectZonesOff(name);
      }
      expect(await world.globalMode()).toBe('off');

      await home.undoButton.click();
      await expect(home.modeOption('Home')).toHaveAttribute('aria-checked', 'true');
      for (const name of ROOM_NAMES) {
        const scheduled = (await world.room(name)).scheduled_target as number;
        await world.expectZonesHeat(name, scheduled);
        await home.expectTone(name, 'neutral');
      }
      expect(await world.globalMode()).toBe('home');
      await expect(home.heatingOffToast).toBeHidden();
    },
  );

  /**
   * @scenario Use automatic hands the mode back to presence
   * @given the mode was set by hand (caption "Set manually")
   * @when the admin taps "Use automatic"
   * @then the caption becomes "Automatic, follows who's home", the action disappears and the mode is Home again
   */
  test(
    'Use automatic ends the manual hold and the caption follows presence (FR-312, IR-09)',
    { tag: '@critical' },
    async ({ home, world }) => {
      await home.goto();
      await home.chooseMode('Off');
      await expect(home.modeCaption).toHaveText('Set manually');
      await expect(home.useAutomatic).toBeVisible();

      await home.useAutomatic.click();

      await expect(home.useAutomatic).toBeHidden();
      await expect(home.modeCaption).toHaveText('Automatic, follows who’s home');
      await expect(home.modeOption('Home')).toHaveAttribute('aria-checked', 'true');
      expect(await world.globalMode()).toBe('home');
    },
  );

  /**
   * @scenario The Undo is offered for 8 seconds only
   * @when the admin chooses Off and does nothing else
   * @then the toast disappears after about 8 s and the heating stays off
   */
  test(
    'The Undo toast goes away after 8 s and Off stays (IR-10)',
    { tag: '@edge', annotation: { type: 'slow', description: 'waits for the 8 s toast' } },
    async ({ home, world, adminPage }) => {
      await home.goto();
      await home.chooseMode('Off');
      await expect(home.heatingOffToast).toBeVisible();
      // A toast pauses its countdown while the pointer rests on it (hover/focus, kit behaviour): on a narrow screen it
      // appears under the pointer that just clicked Off, so move the pointer away first.
      await adminPage.mouse.move(0, 0);
      const shownAt = Date.now();
      await expect(home.heatingOffToast).toBeHidden({ timeout: 15_000 });
      expect(Date.now() - shownAt).toBeGreaterThanOrEqual(7_000);
      await expect(home.modeOption('Off')).toHaveAttribute('aria-checked', 'true');
      expect(await world.globalMode()).toBe('off');
    },
  );

  /**
   * @scenario Global Off clears overrides; Undo restores the mode, not the overrides
   * @given an override on the Study
   * @when the admin chooses Off and taps Undo
   * @then the Study override is gone (FR-217) and the room follows its schedule again
   */
  test(
    'Global Off clears overrides and Undo only restores the previous mode (FR-217, IR-10, 09 Global mode transitions)',
    { tag: '@edge' },
    async ({ home, ha, world }) => {
      await home.goto();
      await ha.ws.heatwise('rooms/override/set', { room_id: await world.roomId('Study'), target: 23 });
      await ha.ws.heatwise('rooms/override/set', { room_id: await world.roomId('Lounge'), target: 24 });
      await expect(home.resumeAll).toBeVisible();

      await home.chooseMode('Off');
      await expect(home.resumeAll).toBeHidden();
      await world.expectOverride('Study', null);
      await world.expectOverride('Lounge', null);

      await home.undoButton.click();
      await expect(home.modeOption('Home')).toHaveAttribute('aria-checked', 'true');
      await expect(home.resumeAll).toBeHidden();
      await home.expectTone('Study', 'neutral');
    },
  );

  /**
   * @scenario Resume all
   * @given an override on one room, then on a second
   * @then the "Resume all" row appears only with the second and says "2 rooms on manual"; one room has its own Resume schedule
   * @when the admin taps it
   * @then both rooms follow their schedule, every thermostat is back on the scheduled target and the row disappears
   */
  test(
    'Resume all appears from 2 manual rooms, resumes every room and writes the schedule back (FR-214, FR-510, IR-09, IR-12)',
    { tag: '@critical' },
    async ({ home, ha, world }) => {
      await home.goto();
      await expect(home.resumeAll).toBeHidden();

      await ha.ws.heatwise('rooms/override/set', { room_id: await world.roomId('Study'), target: 23 });
      await expect(home.resumeSchedule('Study')).toBeVisible();
      await expect(home.resumeAll).toBeHidden();
      await ha.ws.heatwise('rooms/override/set', { room_id: await world.roomId('Lounge'), target: 24 });
      await expect(home.resumeAll).toBeVisible();
      await expect(home.resumeAllHost).toContainText('2 rooms on manual');
      await world.expectZonesHeat('Lounge', 24);

      await home.resumeAll.click();
      await expect(home.resumeAll).toBeHidden();
      for (const name of ['Study', 'Lounge'] as const) {
        await world.expectOverride(name, null);
        await home.expectTone(name, 'neutral');
        await expect(home.statusGlyphs(name)).toHaveCount(0);
        await world.expectZonesHeat(name, (await world.room(name)).scheduled_target as number);
      }
    },
  );

  /**
   * @scenario A non-admin household member controls the heating
   * @given a signed-in HA user without admin rights
   * @then they can switch the global mode, change a room and resume it, and Home Assistant gets every write
   */
  test(
    'Non-admin users can control: global mode, dial and Resume reach Home Assistant (IR-13, FR-529, FR-211, FR-214)',
    { tag: '@critical' },
    async ({ userPage, world }) => {
      const home = new HomeScreen(userPage);
      await home.goto();
      await expect(home.modeOption('Off')).toBeEnabled();

      await home.chooseMode('Off');
      await world.expectZonesOff('Study');
      await home.undoButton.click();
      await expect(home.modeOption('Home')).toHaveAttribute('aria-checked', 'true');
      const scheduled = (await world.room('Study')).scheduled_target as number;
      await world.expectZonesHeat('Study', scheduled);

      await home.openRoom('Study');
      const room = new RoomScreen(userPage, 'Study', await world.roomId('Study'));
      await room.waitUntilReady();
      await expect(room.dial).not.toHaveAttribute('aria-disabled', 'true');
      await room.press('ArrowDown');
      await room.expectTarget(scheduled - 0.5);
      await world.expectZonesHeat('Study', scheduled - 0.5);
      await expect(room.resumeButton).toBeVisible();
      await room.resume();
      await world.expectZonesHeat('Study', scheduled);
    },
  );

  /**
   * @scenario A view-only Home Assistant user
   * @then every control is disabled and the room screen says "View only"
   */
  test(
    'Read-only users see the screens with every control disabled (IR-13, FR-529)',
    { tag: '@edge' },
    async ({ readonlyPage, world }) => {
      const home = new HomeScreen(readonlyPage);
      await home.goto();
      await expect(home.modeOption('Off')).toBeDisabled();
      await expect(home.modeOption('Home')).toBeDisabled();
      await expect(home.tile('Study')).toBeVisible();

      const room = new RoomScreen(readonlyPage, 'Study', await world.roomId('Study'));
      await room.goto();
      await expect(readonlyPage.getByText('View only')).toBeVisible();
      await expect(room.dial).toHaveAttribute('aria-disabled', 'true');
      await expect(room.raiseButton).toBeDisabled();
      await expect(room.lowerButton).toBeDisabled();
      await expect(room.boostButton).toBeDisabled();
    },
  );

  /**
   * @scenario The connection is lost
   * @given the home screen is showing live data
   * @when the browser's connection to Home Assistant is cut
   * @then the "Reconnecting" banner shows and the mode control and "Resume all" are disabled and send nothing
   * @when the network returns
   * @then the controls work again
   */
  test(
    'Controls are disabled while the connection is not live (IR-08, FR-526)',
    { tag: '@edge', annotation: { type: 'limited', description: 'viewport-independent (connection state): desktop-light + m360-light only' } },
    async ({ home, adminPage, ha, world }, testInfo) => {
      test.skip(!['desktop-light', 'm360-light'].includes(testInfo.project.name), 'viewport-independent');
      await ha.ws.heatwise('rooms/override/set', { room_id: await world.roomId('Study'), target: 23 });
      await ha.ws.heatwise('rooms/override/set', { room_id: await world.roomId('Lounge'), target: 24 });
      const tap = await installWsTap(adminPage);
      await home.goto();
      await expect(home.resumeAll).toBeEnabled();

      await tap.dropConnection();
      try {
        await expect(home.shell.reconnectingBanner.or(home.shell.staleBanner).or(home.shell.unreachableBanner).first()).toBeVisible({
          timeout: 30_000,
        });
        await expect(home.modeOption('Off')).toBeDisabled();
        await expect(home.modeOption('Home')).toBeDisabled();
        await expect(home.resumeAll).toBeDisabled();
        await expect(home.resumeSchedule('Study')).toBeDisabled();
      } finally {
        tap.restoreConnection();
      }
      await expect(home.modeOption('Off')).toBeEnabled({ timeout: 60_000 });
      await expect(home.resumeAll).toBeEnabled();
      expect(await world.globalMode()).toBe('home');
    },
  );
});
