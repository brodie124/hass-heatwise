import { expect, test } from '../../fixtures/smoke';
import { HomePage } from '../../pages/smoke/home.page';
import { THERMOSTATS } from '../../lib/sim-data';

/**
 * @feature Smoke journey
 * The end-to-end path every other journey builds on: a real sign-in, the room list, and one
 * control action that reaches Home Assistant.
 */
test.describe('Smoke journey', { tag: '@e2e' }, () => {
  /**
   * @scenario Admin signs in, sees the rooms and changes a room's target
   * @given the household has rooms and the admin is signed out
   * @when the admin signs in through the Home Assistant login page and raises the Study target by one step
   * @then Heatwise shows the new target for that room
   * @and the room's thermostat in Home Assistant received the same target
   */
  test(
    'Admin signs in, sees the rooms and changes a room target (AUTH-01, FR-123, FR-211, FR-105, IR-01, IR-03, IR-04, IR-06)',
    { tag: '@critical' },
    async ({ page, loginPage, ha }) => {
      const study = THERMOSTATS.study;
      let expected = 0;

      await test.step('Given the admin is signed out, the app sends them to the Home Assistant login (AUTH-01)', async () => {
        await loginPage.openApp();
        await expect(loginPage.heading).toBeVisible();
      });

      await test.step('When they sign in, the home screen lists the rooms (FR-123)', async () => {
        await loginPage.signInAs('admin');
        const home = new HomePage(page);
        await home.waitUntilReady();
        await expect(home.roomTiles).toHaveCount(3);
        for (const room of ['Bathroom', 'Lounge', 'Study']) {
          await expect(home.roomTile(room)).toBeVisible();
        }

        const roomPage = await home.openRoom('Study');
        await expect(roomPage.roomHeading).toBeVisible();

        // The baseline is what the UI shows (Heatwise's effective target), not the thermostat's own
        // value: after a reset they may differ until the room is written (see coverage/harness.md).
        const shown = await roomPage.dial.getAttribute('aria-valuetext');
        const before = Number(/^(\d+(?:\.\d+)?) degrees/.exec(shown ?? '')?.[1]);
        expect(before, `dial text "${shown}" starts with a number`).not.toBeNaN();
        // Stay inside the 5-25 °C range whatever earlier runs left behind.
        const delta = before + 0.5 <= 25 ? 0.5 : -0.5;
        expected = before + delta;

        if (delta > 0) await roomPage.raiseTargetByKeyboard();
        else await roomPage.lowerTargetByKeyboard();

        await test.step('Then the UI shows the new target (IR-06)', async () => {
          await expect(roomPage.dial).toHaveAttribute('aria-valuetext', roomPage.targetText(expected));
        });
      });

      await test.step('And the thermostat in Home Assistant received it (FR-105, FR-211)', async () => {
        await expect
          .poll(async () => (await ha.rest.requireState(study.climate)).attributes.temperature, {
            message: `${study.climate} target in Home Assistant`,
          })
          .toBe(expected);
      });
    },
  );
});
