import { expect, test } from '../../fixtures/visual';
import { SchedulePage } from '../../pages/schedule/schedule.page';

/**
 * @feature Visual baselines of the schedule editor (S-03, UX issue 4 "Split at HH:MM", UX issue 5 split drawer alignment)
 * The Study gets the five-block standard week (night 17, morning 21, day 17, evening 21, night 17); the browser clock is fixed
 * on a Wednesday at 12:00, so "today" and the "now" position are the same in every run.
 */
test.describe('Schedule editor', { tag: ['@e2e', '@visual', '@critical'] }, () => {
  test.beforeEach(async ({ look, ids }) => {
    await look.standardWeek(ids.Study);
  });

  /**
   * @scenario The split marker (UX issue 4)
   * @given Monday is open
   * @when the pointer points at 14:30 on the split control
   * @then the control reads "Split at 14:30" and the marker sits at 14:30 on the strip
   */
  test('Split at HH:MM: marker on the strip and named control (issue 4, FR-518, IR-16, IR-21)', async ({ shotPage, ids }) => {
    const schedule = new SchedulePage(await shotPage(), ids.Study, 'Study');
    await schedule.open('mon');
    await schedule.hoverSplitAt(14 * 60 + 30);
    await expect(schedule.splitControl).toHaveAccessibleName('Split at 14:30');
    await expect(schedule.splitMarker).toBeVisible();
    // The picture keeps the pointer where it is: it is what the marker follows.
    await expect(schedule.page).toHaveScreenshot('split-marker.png', {
      fullPage: true,
      maskColor: '#ff00ff',
    });
  });

  /**
   * @scenario The block sheet and its split controls (UX issue 5)
   * @given Monday is open
   * @when the daytime block is opened from the Blocks list
   * @then the sheet with the stepper, the start/end fields and "Split this block…" matches the baseline
   * @and its split screen (Split at, Split, Back) matches the baseline
   */
  test('Block sheet: stepper, times, split row and actions aligned (issue 5, S-03, FR-518, IR-26)', async ({ shotPage, look, ids }) => {
    const schedule = new SchedulePage(await shotPage(), ids.Study, 'Study');
    await schedule.open('mon');
    const sheet = await schedule.openBlock('08:00', '17:00');
    await expect(sheet.openSplitButton).toBeVisible();
    await look.snap(schedule.page, 'block-sheet');
    await sheet.openSplit();
    await expect(sheet.splitButton).toBeVisible();
    await look.snap(schedule.page, 'block-sheet-split');
  });

  /**
   * @scenario Unsaved changes
   * @given Monday is open
   * @when a boundary is added by pressing on the split control
   * @then the "Unsaved changes" state with Save and Undo matches the baseline
   */
  test('Unsaved changes after a split: Save, Undo, badge (S-03, FR-519, FR-520)', async ({ shotPage, look, ids }) => {
    const schedule = new SchedulePage(await shotPage(), ids.Study, 'Study');
    await schedule.open('mon');
    await schedule.splitAt(14 * 60 + 30);
    await expect(schedule.unsavedBadge).toBeVisible();
    await schedule.page.mouse.move(0, 0);
    await look.snap(schedule.page, 'unsaved-after-split', { full: true });
  });

  /**
   * @scenario Copy to other days
   * @given Monday is open
   * @when "Copy to…" is pressed
   * @then the sheet with Weekdays, Weekend and All days matches the baseline
   */
  test('Copy to sheet (S-03, FR-519)', async ({ shotPage, look, ids }) => {
    const schedule = new SchedulePage(await shotPage(), ids.Study, 'Study');
    await schedule.open('mon');
    await schedule.copyToButton.click();
    await expect(schedule.copySheet.root).toBeVisible();
    await schedule.settled(schedule.copySheet.root);
    await look.snap(schedule.page, 'copy-to-sheet');
  });
});
