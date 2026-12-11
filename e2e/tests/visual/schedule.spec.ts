import { expect, test } from '../../fixtures/visual';
import { SchedulePage } from '../../pages/schedule/schedule.page';

/**
 * @feature Visual baselines of the schedule editor (S-03, design system v1.1: day bar, period sheet, copy sheet)
 * The Study gets the five-block standard week (night 17, morning 21, day 17, evening 21, night 17); the browser clock is fixed
 * on a Wednesday at 12:00, so "today" and the "now" position are the same in every run.
 */
test.describe('Schedule editor', { tag: ['@e2e', '@visual', '@critical'] }, () => {
  test.beforeEach(async ({ look, ids }) => {
    await look.standardWeek(ids.Study);
  });

  /**
   * @scenario A selected period on the day bar
   * @given the day is open
   * @when the daytime period is selected on the bar
   * @then the bar shows its two handles and the caption names the period
   */
  test('Day bar with a selected period: handles and caption (S-03, FR-518, IR-20)', async ({ shotPage, look, ids }) => {
    const schedule = new SchedulePage(await shotPage(), ids.Study, 'Study');
    await schedule.open();
    await schedule.selectOnBar('08:00', '17:00');
    await look.snap(schedule.page, 'day-bar-selected', { full: true });
  });

  /**
   * @scenario The period sheet and its split row
   * @given the day is open
   * @when the daytime period is opened from the periods list
   * @then the sheet with the temperature stepper, Starts/Ends, presence switch and Split at matches the baseline
   */
  test('Period sheet: stepper, times, presence, split row and actions (S-03, FR-518, IR-26)', async ({ shotPage, look, ids }) => {
    const schedule = new SchedulePage(await shotPage(), ids.Study, 'Study');
    await schedule.open();
    const sheet = await schedule.openBlock('08:00', '17:00');
    await expect(sheet.splitButton).toBeVisible();
    await look.snap(schedule.page, 'period-sheet');
  });

  /**
   * @scenario Unsaved changes
   * @given the day is open
   * @when the daytime period is split
   * @then the "Unsaved changes" state with Save and Undo matches the baseline
   */
  test('Unsaved changes after a split: Save, Undo, badge (S-03, FR-519, FR-520)', async ({ shotPage, look, ids }) => {
    const schedule = new SchedulePage(await shotPage(), ids.Study, 'Study');
    await schedule.open();
    const sheet = await schedule.openBlock('08:00', '17:00');
    await sheet.splitButton.click();
    await sheet.doneButton.click();
    await expect(schedule.unsavedBadge).toBeVisible();
    await look.snap(schedule.page, 'unsaved-after-split', { full: true, mask: [schedule.page.locator('.toast, [role="status"]')] });
  });

  /**
   * @scenario Repeat views
   * @given every day has the same periods
   * @then "Same every day" is shown with the week overview and the periods list
   * @and "Different each day" shows one row per day
   */
  test('Repeat views: same every day and different each day (S-03, FR-518)', async ({ shotPage, look, ids }) => {
    const schedule = new SchedulePage(await shotPage(), ids.Study, 'Study');
    await schedule.open();
    await look.snap(schedule.page, 'repeat-same-every-day', { full: true });
    await schedule.chooseRepeat('each');
    await look.snap(schedule.page, 'repeat-different-each-day', { full: true });
  });

  /**
   * @scenario Copy to other days
   * @given the Different each day view with Monday open
   * @when "Copy to…" is pressed
   * @then the sheet with Weekdays, Weekend and All days matches the baseline
   */
  test('Copy to sheet (S-03, FR-519)', async ({ shotPage, look, ids }) => {
    const schedule = new SchedulePage(await shotPage(), ids.Study, 'Study');
    await schedule.open();
    await schedule.chooseRepeat('each');
    await schedule.dayChip('mon').click();
    await schedule.copyToButton.click();
    await expect(schedule.copySheet.root).toBeVisible();
    await schedule.settled(schedule.copySheet.root);
    await look.snap(schedule.page, 'copy-to-sheet');
  });
});
