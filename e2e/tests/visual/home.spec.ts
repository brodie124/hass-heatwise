import { expect, test } from '../../fixtures/visual';
import { PendingScenes } from '../../pages/a11y/pending';
import { HomeScreen } from '../../pages/home-room/home.page';

/**
 * @feature Visual baselines of Home: every tile tone, pending and boost (UX issue 3 "B Tint", issue 6 pending, S-01)
 * Tones are produced by the simulated home itself (a cold room with the valve on, an override, an Off override, a thermostat
 * that stops answering, a disabled room, a boost). Remaining times come from the server's clock and are masked.
 */
test.describe('Home', { tag: ['@e2e', '@visual', '@critical'] }, () => {
  /**
   * @scenario Heating, manual and off tiles
   * @given the Lounge is cold with its valve open, the Study has a manual override and the Bathroom is turned off
   * @when Home is open
   * @then the tint, flame and glyphs match the baseline, and "Resume all" is offered
   */
  test('Tones: heat, manual, off with "Resume all" (S-01, FR-510, FR-516, IR-09, IR-23)', async ({ shotPage, scene, look }) => {
    await scene.heating('Lounge');
    await scene.manual('Study', 22);
    await scene.off('Bathroom');
    const page = await shotPage();
    const home = await new HomeScreen(page).goto();
    await home.expectTone('Lounge', 'heat');
    await home.expectTone('Study', 'manual');
    await home.expectTone('Bathroom', 'off');
    await expect(home.resumeAll).toBeVisible();
    await look.snap(page, 'tones-heat-manual-off', { full: true });
  });

  /**
   * @scenario Boost, alert and disabled tiles
   * @given the Lounge is boosted, the Study thermostat does not answer and the Bathroom is disabled
   * @when Home is open
   * @then the manual-tinted boost tile, the alert tile and the greyed disabled tile match the baseline
   */
  test('Tones: boost, alert (thermostat not responding), disabled (S-01, FR-516, IR-23)', async ({ shotPage, scene, look }) => {
    await scene.boost('Lounge');
    await scene.unavailable('Study');
    await scene.disabled('Bathroom');
    const page = await shotPage();
    const home = await new HomeScreen(page).goto();
    await home.expectTone('Lounge', 'manual');
    await home.expectTone('Study', 'alert');
    await home.expectTone('Bathroom', 'stale');
    // "Unavailable since 09:12" comes from the server's clock: masked
    await look.snap(page, 'tones-boost-alert-disabled', { full: true, mask: [home.statusLine('Study')] });
  });

  /**
   * @scenario The global mode is Off
   * @given the household turned the heating off
   * @when Home is open
   * @then the Off segment and every tile's off tone match the baseline
   */
  test('Global Off: every room off (S-01, FR-510, FR-517)', async ({ shotPage, ha, scene, look }) => {
    scene.touch();
    await ha.ws.heatwise('mode/set', { mode: 'off' });
    const page = await shotPage();
    const home = await new HomeScreen(page).goto();
    await expect(home.modeOption('Off')).toBeChecked();
    await look.snap(page, 'global-off', { full: true });
  });

  /**
   * @scenario The mode command is pending
   * @given a held "mode" command
   * @when the user chooses Off
   * @then the control shows the pending style (pulse reset to its first frame), and with reduced motion the static variant
   */
  test('Pending: the Home | Off control while the command is out, with and without motion (IR-06, IR-23, IR-24, NFR-504)', async ({
    shotPage,
    scene,
    look,
  }) => {
    scene.touch();
    const page = await shotPage();
    const { tap, host } = await new PendingScenes(page).modeControl();
    await look.snapElement(page, host, 'pending-mode-control');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await look.snapElement(page, host, 'pending-mode-control-reduced-motion');
    tap.release();
  });
});
