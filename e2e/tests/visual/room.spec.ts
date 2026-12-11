import type { Page } from '@playwright/test';
import { expect, test } from '../../fixtures/visual';
import { PendingScenes } from '../../pages/a11y/pending';
import { RoomScreen } from '../../pages/home-room/room.page';

/**
 * @feature Visual baselines of Room detail: dial in each state, duration picker, boost, pending (UX issues 2, 3, 6; S-02)
 * Anything derived from the server's clock ("until 22:00", "24 min left") is masked; the rest is fixed by the `look` fixture.
 */
test.describe('Room detail', { tag: ['@e2e', '@visual', '@critical'] }, () => {
  async function open(page: Page, id: string): Promise<RoomScreen> {
    return new RoomScreen(page, 'Study', id).goto();
  }

  /**
   * @scenario Following the schedule while the room is heating
   * @given the Study is colder than its target with the valve open
   * @when its detail is open
   * @then the heat-tinted dial and the flame match the baseline
   */
  test('Dial: heating (S-02, FR-512, IR-23)', async ({ shotPage, scene, look, ids }) => {
    await scene.heating('Study');
    const room = await open(await shotPage(), ids.Study);
    await expect(room.dialTone).toHaveAttribute('data-tone', 'heat');
    await look.snap(room.page, 'dial-heating');
  });

  /**
   * @scenario A manual override
   * @given the Study has an override for an hour
   * @when its detail is open
   * @then the manual dial, the status line and "Resume schedule" match the baseline (times masked)
   */
  test('Dial: manual override with Resume schedule (S-02, FR-512, FR-516, IR-09)', async ({ shotPage, scene, look, ids }) => {
    await scene.manual('Study', 22);
    const room = await open(await shotPage(), ids.Study);
    await expect(room.resumeButton).toBeVisible();
    await look.snap(room.page, 'dial-manual', { mask: [room.status, room.endChip] });
  });

  /**
   * @scenario The room is turned off
   * @given the Study has an Off override
   * @when its detail is open
   * @then the Off dial matches the baseline
   */
  test('Dial: Off (S-02, FR-512, IR-05)', async ({ shotPage, scene, look, ids }) => {
    await scene.off('Study');
    const room = await open(await shotPage(), ids.Study);
    await room.expectTarget('off');
    await look.snap(room.page, 'dial-off', { mask: [room.status, room.endChip] });
  });

  /**
   * @scenario Boost is active (UX issue 2)
   * @given a boost on the Study
   * @when its detail is open
   * @then the button reads "Stop boost" with the remaining time (masked), and Keep this until and Resume schedule are hidden
   */
  test('Boost active: Stop boost with the remaining time, no Keep this until (issue 2, S-02, IR-09, IR-26)', async ({
    shotPage,
    scene,
    look,
    ids,
  }) => {
    await scene.boost('Study');
    const endsAt = (await scene.world.room('Study')).override?.ends_at;
    if (endsAt === null || endsAt === undefined) throw new Error('the boost has no end');
    // 28 min left on the page's clock whatever the server's time of day is
    const room = await open(await shotPage('admin', { now: look.nowFor(endsAt, 28) }), ids.Study);
    await expect(room.stopBoostButton).toBeEnabled();
    await expect(room.endChip).toHaveCount(0);
    await look.snap(room.page, 'boost-active', { mask: [room.status] });
  });

  /**
   * @scenario The thermostat does not answer
   * @given the Study thermostat is unavailable
   * @when its detail is open
   * @then the alert state matches the baseline
   */
  test('Dial: thermostat not responding (S-02, FR-516, IR-23)', async ({ shotPage, scene, look, ids }) => {
    await scene.unavailable('Study');
    const room = await open(await shotPage(), ids.Study);
    await expect(room.page.getByRole('main')).toContainText('not responding');
    await look.snap(room.page, 'dial-unavailable');
  });

  /**
   * @scenario The "Keep this until" sheet
   * @given the Study is on a manual change (until the next schedule change)
   * @when the user opens the "Keep this until" row
   * @then the action sheet with its choices and Custom matches the baseline
   */
  test('Keep this until sheet (S-02, FR-541, IR-26)', async ({ shotPage, scene, look, ids }) => {
    await scene.manual('Study', 22);
    const room = await open(await shotPage(), ids.Study);
    await room.endChip.click();
    await expect(room.endSheet).toBeVisible();
    // the end times come from the server's clock: masked
    await look.snap(room.page, 'keep-this-until', { mask: [room.status, room.endChip, room.endSheet.locator('.detail')] });
  });

  /**
   * @scenario The target command is pending
   * @given a held override command
   * @when the user raises the target
   * @then the dial shows "Applying..." with a spinner under the numeral, and with reduced motion a static spinner arc
   */
  test('Pending: the dial while the command is out, with and without motion (IR-06, IR-24, NFR-504)', async ({
    shotPage,
    scene,
    look,
    ids,
  }) => {
    scene.touch();
    const page = await shotPage();
    const { tap } = await new PendingScenes(page).dial('Study', ids.Study);
    await look.snap(page, 'dial-pending');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await look.snap(page, 'dial-pending-reduced-motion');
    tap.release();
  });
});
