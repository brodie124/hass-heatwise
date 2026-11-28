import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/visual';
import { PendingScenes } from '../pages/a11y/pending';
import { HomeScreen } from '../pages/home-room/home.page';
import { RoomScreen } from '../pages/home-room/room.page';
import { SchedulePage } from '../pages/schedule/schedule.page';

/**
 * Evidence of the six UX issues in the state where each shows (e2e/evidence/after/<project>/1x-*.png). The "before" set has no
 * picture of these states (it only has the eight plain screens), so these exist in the "after" set only and six-issues.md says so.
 * Not a baseline: nothing is compared (the baselines are tests/visual).
 */
const SET = process.env['HW_EVIDENCE_SET'] ?? 'before';
const OUT = join(__dirname, SET);

async function shot(page: Page, project: string, name: string): Promise<void> {
  await page.mouse.move(0, 0);
  await page.screenshot({ path: join(OUT, project, `${name}.png`), fullPage: true, animations: 'disabled', caret: 'hide' });
}

test.describe('Focused evidence of the UX issues', { tag: ['@e2e', '@critical'] }, () => {
  test.skip(SET === 'before', 'the focused states were not captured before the fixes');

  /**
   * @scenario Tile tones (issue 3)
   * @given a heating, a manual and an Off room
   * @then the tiles show the tint, the flame/glyph and the inline current + smaller bold target
   */
  test('Issue 3: tile tones (S-01, FR-510)', async ({ adminPage, scene }, testInfo) => {
    await scene.heating('Lounge');
    await scene.manual('Study', 22);
    await scene.off('Bathroom');
    const home = await new HomeScreen(adminPage).goto();
    await home.expectTone('Lounge', 'heat');
    await home.expectTone('Study', 'manual');
    await home.expectTone('Bathroom', 'off');
    await shot(adminPage, testInfo.project.name, '09-home-tones');
  });

  /**
   * @scenario Boost active (issue 2)
   * @given a boost on the Study
   * @then Boost is disabled while active and shows the remaining time
   */
  test('Issue 2: boost active (S-02, IR-09)', async ({ adminPage, scene }, testInfo) => {
    await scene.boost('Study');
    const room = await new RoomScreen(adminPage, 'Study', await scene.roomId('Study')).goto();
    await expect(room.boostButton).toBeDisabled();
    await shot(adminPage, testInfo.project.name, '10-room-boost-active');
  });

  /**
   * @scenario Split marker (issue 4)
   * @given Monday of the Study schedule is open
   * @then the pointer at 14:30 names the control "Split at 14:30" and the marker sits on the strip
   */
  test('Issue 4: Split at HH:MM marker (S-03, FR-518)', async ({ adminPage, look, ids }, testInfo) => {
    await look.standardWeek(ids.Study);
    const schedule = new SchedulePage(adminPage, ids.Study, 'Study');
    await schedule.open('mon');
    await schedule.hoverSplitAt(14 * 60 + 30);
    await expect(schedule.splitMarker).toBeVisible();
    await adminPage.screenshot({ path: join(OUT, testInfo.project.name, '11-split-marker.png'), fullPage: true, animations: 'disabled' });
  });

  /**
   * @scenario Split sheet (issue 5)
   * @given the daytime block of Monday
   * @then the block sheet's split row is aligned
   */
  test('Issue 5: block sheet split row (S-03, FR-518)', async ({ adminPage, look, ids }, testInfo) => {
    await look.standardWeek(ids.Study);
    const schedule = new SchedulePage(adminPage, ids.Study, 'Study');
    await schedule.open('mon');
    await schedule.openBlock('08:00', '17:00');
    await shot(adminPage, testInfo.project.name, '12-block-sheet-split-row');
  });

  /**
   * @scenario Pending (issue 6)
   * @given a held override command
   * @then the dial shows the pending state, and with reduced motion its static variant
   */
  test('Issue 6: pending dial, animated and reduced motion (IR-06, IR-24)', async ({ adminPage, scene, ids }, testInfo) => {
    scene.touch();
    const { tap } = await new PendingScenes(adminPage).dial('Study', ids.Study);
    await shot(adminPage, testInfo.project.name, '13-pending-dial');
    await adminPage.emulateMedia({ reducedMotion: 'reduce' });
    await shot(adminPage, testInfo.project.name, '14-pending-dial-reduced-motion');
    tap.release();
  });
});
