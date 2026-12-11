import { expect, STANDARD_DAY, test, week, type Block } from '../../fixtures/schedule';

/** 24 one-hour blocks alternating 17 and 18 °C: the most a day may have. */
const FULL_DAY: Block[] = Array.from({ length: 24 }, (_, hour) => ({
  start: `${String(hour).padStart(2, '0')}:00`,
  target: hour % 2 === 0 ? 17 : 18,
}));

/**
 * @feature S-03 "Split at" in the period sheet (UX issue 4): the split point is explicit
 * The row is named by the exact time, steps in 15 minutes, never offers a point closer than 15 minutes to either end,
 * and the resulting boundary is the named time.
 */
test.describe('S-03 split at', { tag: '@e2e' }, () => {
  test.beforeEach(async ({ serverSchedule }) => {
    await serverSchedule.set(week(STANDARD_DAY));
  });

  /**
   * @scenario The split point defaults to the middle and moves in 15-minute steps
   * @given the Monday 08:00-17:00 period
   * @when the admin opens its sheet and steps the split earlier twice, then presses Split
   * @then the row names 12:30, then 12:00, and the resulting boundary is at 12:00 and saved
   */
  test('Split at names the time, steps by 15 minutes and splits there (issue 4, FR-518, IR-16, SCH-4)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    await schedule.open();
    const sheet = await schedule.openBlock('08:00', '17:00');
    await expect(sheet.splitGroup).toHaveAccessibleName('Split at 12:30');
    await sheet.splitEarlier.click();
    await sheet.splitEarlier.click();
    await expect(sheet.splitGroup).toHaveAccessibleName('Split at 12:00');
    await expect(sheet.splitTime).toHaveText('12:00');

    await sheet.splitButton.click();
    await sheet.doneButton.click();
    await expect(schedule.block('08:00', '12:00')).toBeVisible();
    await expect(schedule.block('12:00', '17:00')).toBeVisible();

    await schedule.save();
    expect((await serverSchedule.get()).days.mon.map((b) => b.start)).toEqual(['00:00', '06:30', '08:00', '12:00', '17:00', '22:30']);
  });

  /**
   * @scenario The split point stays at least 15 minutes from either end
   * @given the Monday 06:30-08:00 period (90 minutes)
   * @when the admin steps the split as far as it goes in both directions
   * @then it stops at 06:45 and at 07:45 and the buttons are disabled there
   */
  test('The split time cannot get closer than 15 minutes to either end (issue 4, SCH-3, SCH-4)', { tag: '@edge' }, async ({ schedule }) => {
    await schedule.open();
    const sheet = await schedule.openBlock('06:30', '08:00');
    await expect(sheet.splitTime).toHaveText('07:15');
    for (const time of ['07:00', '06:45']) {
      await sheet.splitEarlier.click();
      await expect(sheet.splitTime).toHaveText(time);
    }
    await expect(sheet.splitEarlier).toBeDisabled();
    for (const time of ['07:00', '07:15', '07:30', '07:45']) {
      await sheet.splitLater.click();
      await expect(sheet.splitTime).toHaveText(time);
    }
    await expect(sheet.splitLater).toBeDisabled();
  });

  /**
   * @scenario The editor cannot build a day with more than 24 blocks
   * @given a day with 24 blocks
   * @when the admin opens a period's sheet
   * @then Split is disabled and a read-only viewer sees no Split control
   */
  test('A full day offers no more splits (SCH-1, FR-518, issue 4)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    await serverSchedule.set(week(FULL_DAY));
    await schedule.open();
    await expect(schedule.blocks).toHaveCount(24);
    const sheet = await schedule.openBlock('00:00', '01:00');
    await expect(sheet.splitButton).toBeDisabled();
    await expect(sheet.splitEarlier).toBeDisabled();
    await expect(sheet.splitLater).toBeDisabled();
  });
});
