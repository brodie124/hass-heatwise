import { DAYS, expect, FLAT_DAY, STANDARD_DAY, test, WEEKDAYS, WEEKEND, week, type Block } from '../../fixtures/schedule';
import type { DayKey } from '../../pages/schedule/schedule.page';

const starts = (blocks: Block[]): string[] => blocks.map((b) => b.start);
const targets = (blocks: Block[]): Array<number | 'off'> => blocks.map((b) => b.target);

/** Off outside 07:00-22:00 (stored as off blocks), 21 °C in between: a day with gaps. */
const GAP_DAY: Block[] = [
  { start: '00:00', target: 'off' },
  { start: '07:00', target: 21 },
  { start: '22:00', target: 'off' },
];

/**
 * @feature S-03 day bar and period sheet (05 § S-03, 09 SCH-1..SCH-7)
 * Every operation edits the local draft; Save sends the whole schedule and the saved schedule is read back from
 * Home Assistant (`heatwise/schedules/get`), so the UI and the integration are asserted together. Off is the gap
 * between periods and is stored as off blocks.
 */
test.describe('S-03 day bar and period sheet', { tag: '@e2e' }, () => {
  test.beforeEach(async ({ serverSchedule }) => {
    await serverSchedule.set(week(STANDARD_DAY));
  });

  /**
   * @scenario Drag a handle of the selected period with the pointer
   * @given the 17:00-22:30 period selected on the bar (same every day)
   * @when the admin drags its start handle to 18:05, then past its neighbours in both directions
   * @then it snaps to 18:00, stops at the end of the previous period and 15 minutes before its own end
   * @and Save stores the gap as an off block; the other days are unchanged
   */
  test('Dragging a handle snaps to 15 minutes and stops at the neighbours (FR-518, SCH-3, SCH-4, IR-20)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    await schedule.open();
    await schedule.selectOnBar('17:00', '22:30');
    const start = schedule.handle(1);
    await expect(start).toHaveAttribute('aria-valuetext', '17:00');
    await expect(schedule.barCaption).toContainText('17:00');

    await start.scrollIntoViewIfNeeded();
    const box = await start.boundingBox();
    if (box === null) throw new Error('no handle');
    const y = box.y + box.height / 2;
    await schedule.page.mouse.move(box.x + box.width / 2, y);
    await schedule.page.mouse.down();
    // 18:05 is between two grid times: it snaps to 18:00.
    await schedule.page.mouse.move(await schedule.xOf(18 * 60 + 5), y, { steps: 6 });
    await expect(start).toHaveAttribute('aria-valuetext', '18:00');
    await schedule.page.mouse.move(await schedule.xOf(1440), y, { steps: 6 });
    await expect(start).toHaveAttribute('aria-valuetext', '22:15');
    await schedule.page.mouse.move(await schedule.xOf(0), y, { steps: 6 });
    await expect(start).toHaveAttribute('aria-valuetext', '17:00');
    await schedule.page.mouse.move(await schedule.xOf(18 * 60 + 5), y, { steps: 6 });
    await schedule.page.mouse.up();

    expect(await schedule.boundaryTimes()).toEqual(['18:00', '22:30']);
    await expect(schedule.saveButton).toBeEnabled();

    await schedule.save();
    const saved = await serverSchedule.get();
    expect(starts(saved.days.mon)).toEqual(['00:00', '06:30', '08:00', '17:00', '18:00', '22:30']);
    expect(targets(saved.days.mon)).toEqual([17, 21, 17, 'off', 21, 17]);
    expect(saved.days.tue).toEqual(saved.days.mon);
  });

  /**
   * @scenario Move a handle with the keyboard
   * @given the 06:30-08:00 period selected
   * @when the admin focuses its start handle and uses the arrow keys
   * @then it moves in 15-minute steps and stops at the previous period and 15 minutes before its own end
   */
  test('The arrow keys move a handle in 15-minute steps and stop at its neighbours (IR-22, FR-518, SCH-3)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    await schedule.open();
    await schedule.selectOnBar('06:30', '08:00');
    const handle = schedule.handle(1);
    await handle.focus();

    await handle.press('ArrowRight');
    await expect(handle).toHaveAttribute('aria-valuetext', '06:45');
    await handle.press('ArrowLeft');
    await expect(handle).toHaveAttribute('aria-valuetext', '06:30');
    await handle.press('ArrowLeft');
    await expect(handle).toHaveAttribute('aria-valuetext', '06:30');
    // one key at a time and the value asserted after each (rapid presses can outrun change detection)
    for (const time of ['06:45', '07:00', '07:15', '07:30', '07:45', '07:45']) {
      await handle.press('ArrowRight');
      await expect(handle).toHaveAttribute('aria-valuetext', time);
    }
    await handle.press('ArrowLeft');
    await expect(handle).toHaveAttribute('aria-valuetext', '07:30');

    await schedule.save();
    const mon = (await serverSchedule.get()).days.mon;
    expect(starts(mon)).toEqual(['00:00', '06:30', '07:30', '08:00', '17:00', '22:30']);
    expect(targets(mon)).toEqual([17, 'off', 21, 17, 21, 17]);
  });

  /**
   * @scenario The ends of the day cannot move
   * @given the first and the last period
   * @when the admin looks at their handles and sheets
   * @then the first start and the last end stay on the day's edges and their steppers are disabled
   */
  test('00:00 and 24:00 are fixed: the first start and the last end cannot be moved (FR-518, SCH-2)', { tag: '@edge' }, async ({ schedule }) => {
    await schedule.open();
    await schedule.selectOnBar('00:00', '06:30');
    const first = schedule.handle(1);
    await first.focus();
    await first.press('ArrowLeft');
    await expect(first).toHaveAttribute('aria-valuetext', '00:00');

    const sheet = await schedule.openBlock('00:00', '06:30');
    await expect(sheet.startEarlier).toBeDisabled();
    await sheet.doneButton.click();
    await expect(sheet.root).toBeHidden();

    const last = await schedule.openBlock('22:30', '24:00');
    await expect(last.endLater).toBeDisabled();
    await expect(last.endTime).toHaveText('24:00');
  });

  /**
   * @scenario Select a period on the bar and open its sheet
   * @given the Monday editor
   * @when the admin taps the 08:00-17:00 period, then "Edit period"
   * @then the period is selected with two handles, its sheet opens, and Done closes it
   */
  test('Tapping a period selects it and "Edit period" opens its sheet (FR-518, S-03, NAV-08)', { tag: '@critical' }, async ({ schedule }) => {
    await schedule.open();
    const sheet = await schedule.tapBlock('08:00', '17:00');
    await expect(sheet.heading).toHaveText('08:00 – 17:00');
    await expect(schedule.block('08:00', '17:00')).toHaveAttribute('aria-pressed', 'true');
    await sheet.doneButton.click();
    await expect(sheet.root).toBeHidden();

    const narrow = await schedule.openBlock('06:30', '08:00');
    await expect(narrow.heading).toHaveText('06:30 – 08:00');
  });

  /**
   * @scenario A tap on a gap adds a period
   * @given a day that is off before 07:00 and after 22:00
   * @when the admin taps the empty bar at 03:00
   * @then a 2-hour period at 19° is added there and the list gets a row for it
   * @and "Add heating period" fits another one into the largest remaining gap
   */
  test('A gap on the bar adds a 2-hour period at 19° and "Add heating period" fills the largest gap (FR-518, S-03)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    await serverSchedule.set(week(GAP_DAY));
    await schedule.open();
    await expect(schedule.blocks).toHaveCount(1);
    await expect(schedule.gaps).toHaveCount(2);

    await schedule.tapBarAt(3 * 60);
    await expect(schedule.blocks).toHaveCount(2);
    await expect(schedule.block('02:00', '04:00')).toHaveAttribute('aria-label', /^02:00 to 04:00, 19 degrees/);

    // the new period opens in its sheet, centred in the largest gap (04:00-07:00)
    await schedule.addPeriodButton.click();
    await expect(schedule.periodSheet.root).toBeVisible();
    await expect(schedule.periodSheet.heading).toHaveText('04:30 – 06:30');
    await schedule.periodSheet.doneButton.click();
    await expect(schedule.periodSheet.root).toBeHidden();
    await expect(schedule.blocks).toHaveCount(3);
    await schedule.save();
    const mon = (await serverSchedule.get()).days.mon;
    expect(mon.filter((b) => b.target === 19)).toHaveLength(2);
    expect(mon.at(-1)).toEqual({ start: '22:00', target: 'off' });
  });

  /**
   * @scenario Split a period in the sheet; Merge joins neighbours explicitly
   * @given the Monday 08:00-17:00 period
   * @when the admin splits it at the middle, then merges the first half with the next period
   * @then both halves keep the temperature as separate periods and nothing is merged by itself
   */
  test('Split at adds a boundary and neighbours stay separate until a Merge row is pressed (FR-518, SCH-7, S-03)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    await schedule.open();
    const sheet = await schedule.openBlock('08:00', '17:00');
    await expect(sheet.splitTime).toHaveText('12:30');
    await sheet.splitEarlier.click();
    await expect(sheet.splitTime).toHaveText('12:15');
    await sheet.splitLater.click();
    await sheet.splitButton.click();
    await sheet.doneButton.click();
    await expect(sheet.root).toBeHidden();
    await expect(schedule.blocks).toHaveCount(6);
    await expect(schedule.block('08:00', '12:30')).toBeVisible();
    await expect(schedule.block('12:30', '17:00')).toBeVisible();

    const second = await schedule.openBlock('12:30', '17:00');
    await expect(second.mergePrevious).toBeVisible();
    await expect(second.mergePrevious).toContainText('08:00 – 17:00');
    await second.mergePrevious.click();
    // the sheet stays open on the merged period
    await expect(second.heading).toHaveText('08:00 – 17:00');
    await second.doneButton.click();
    await expect(second.root).toBeHidden();
    await expect(schedule.blocks).toHaveCount(5);
    await expect(schedule.block('08:00', '17:00')).toBeVisible();

    const first = await schedule.openBlock('00:00', '06:30');
    await expect(first.mergePrevious).toBeHidden();
    await expect(first.mergeNext).toBeVisible();
    await first.doneButton.click();

    // split and merged back is the stored schedule again: nothing to save
    await expect(schedule.saveButton).toBeDisabled();
    expect(starts((await serverSchedule.get()).days.mon)).toEqual(['00:00', '06:30', '08:00', '17:00', '22:30']);
  });

  /**
   * @scenario Delete leaves a gap, and Undo brings the period back
   * @given the Monday editor
   * @when the admin deletes the 08:00-17:00 period, then uses the toast's Undo, then deletes it again and saves
   * @then Off shows as a gap and is stored as an off block; the neighbours do not grow
   */
  test('Delete period leaves a gap that is stored as an off block; the toast Undo restores it (FR-518, SCH-2, S-03)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    await schedule.open();
    const middle = await schedule.openBlock('08:00', '17:00');
    await middle.deleteButton.click();
    await expect(middle.root).toBeHidden();
    await expect(schedule.blocks).toHaveCount(4);
    await expect(schedule.gaps).toHaveCount(1);
    await schedule.shell.toast('Period deleted').getByRole('button', { name: 'Undo' }).click();
    await expect(schedule.blocks).toHaveCount(5);
    await expect(schedule.gaps).toHaveCount(0);
    await schedule.waitForToastsGone();

    const again = await schedule.openBlock('08:00', '17:00');
    await again.deleteButton.click();
    await expect(schedule.blocks).toHaveCount(4);
    await schedule.save();
    const saved = await serverSchedule.get();
    expect(starts(saved.days.mon)).toEqual(['00:00', '06:30', '08:00', '17:00', '22:30']);
    expect(targets(saved.days.mon)).toEqual([17, 21, 'off', 21, 17]);
  });

  /**
   * @scenario The period sheet edits the temperature and the times
   * @given the Monday 06:30-08:00 period
   * @when the admin raises the target, lowers it again and moves the start and end
   * @then the bar follows each change, the sheet has no Off control, and the saved schedule has the final values
   */
  test('Period sheet: − / + and the start and end steppers edit the draft; there is no Off toggle (FR-518, IR-04, IR-05, SCH-5, SCH-6)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    await schedule.open();
    const sheet = await schedule.openBlock('06:30', '08:00');
    await expect(sheet.targetText).toHaveText('21.0°');
    await expect(sheet.root.getByRole('radio')).toHaveCount(0);
    await expect(sheet.root.getByRole('button', { name: 'Off' })).toHaveCount(0);

    await sheet.raise.click();
    await sheet.raise.click();
    await expect(sheet.targetText).toHaveText('22.0°');
    await expect(sheet.bandName).toHaveText('Warm');
    await expect(schedule.block('06:30', '08:00')).toHaveAttribute('aria-label', /, 22 degrees/);
    await sheet.lower.click();
    await expect(sheet.targetText).toHaveText('21.5°');
    await sheet.raise.click();

    await sheet.startLater.click();
    await expect(sheet.startTime).toHaveText('06:45');
    await sheet.endEarlier.click();
    await expect(sheet.endTime).toHaveText('07:45');
    await expect(schedule.block('06:45', '07:45')).toBeVisible();
    await expect(schedule.gaps).toHaveCount(2);

    await sheet.doneButton.click();
    await schedule.save();
    const saved = await serverSchedule.get();
    expect(saved.days.mon).toEqual([
      { start: '00:00', target: 17 },
      { start: '06:30', target: 'off' },
      { start: '06:45', target: 22 },
      { start: '07:45', target: 'off' },
      { start: '08:00', target: 17 },
      { start: '17:00', target: 21 },
      { start: '22:30', target: 17 },
    ]);
  });

  /**
   * @scenario The stepper stays inside the room's range
   * @given a period raised to the room maximum
   * @when the admin raises it further
   * @then Raise is disabled at the maximum (IR-05)
   */
  test('The temperature stepper stops at the room range (IR-04, IR-05, SCH-5)', { tag: '@edge' }, async ({ schedule }) => {
    await schedule.open();
    const sheet = await schedule.openBlock('06:30', '08:00');
    // 21 → 25 °C (the Study range is 5–25 °C) in eight steps.
    for (let i = 0; i < 8; i++) await sheet.raise.click();
    await expect(sheet.targetText).toHaveText('25.0°');
    await expect(sheet.raise).toBeDisabled();
  });

  /**
   * @scenario Copy a day to other days with a shortcut (Different each day only)
   * @given a week whose Sunday differs, so the view is "Different each day", and Monday's morning period at 22 °C in the draft
   * @when the admin chooses "Copy Monday to other days" and a shortcut, then saves
   * @then a toast names the number of days and the saved schedule has the copy on exactly those days
   */
  for (const [chip, label, targetDays] of [
    ['weekdays', 'Weekdays', WEEKDAYS.filter((d) => d !== 'mon')],
    ['weekend', 'Weekend', WEEKEND],
    ['allDays', 'All days', DAYS.filter((d) => d !== 'mon')],
  ] as const) {
    test(`Copy to "${label}" replaces those days in the draft and Save stores them (FR-519, S-03)`, { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
      await serverSchedule.set(week(STANDARD_DAY, { sun: FLAT_DAY }));
      await schedule.open();
      await schedule.dayChip('mon').click();
      const period = await schedule.openBlock('06:30', '08:00');
      await period.raise.click();
      await period.raise.click();
      await period.doneButton.click();

      await schedule.copyToButton.click();
      const copy = schedule.copySheet;
      await expect(copy.copyButton).toBeDisabled();
      await expect(copy.copyButton).toHaveText('Choose days');
      await copy[chip].click();
      await expect(copy[chip]).toHaveAttribute('aria-pressed', 'true');
      await expect(copy.day('mon')).toBeDisabled();
      for (const day of DAYS) {
        if (day === 'mon') continue;
        if ((targetDays as readonly DayKey[]).includes(day)) await expect(copy.day(day)).toBeChecked();
        else await expect(copy.day(day)).not.toBeChecked();
      }
      await expect(copy.copyButton).toHaveText(`Copy to ${targetDays.length} ${targetDays.length === 1 ? 'day' : 'days'}`);
      await copy.copyButton.click();
      await expect(copy.root).toBeHidden();
      await expect(schedule.shell.toast(/^Copied to /)).toContainText(`Copied to ${targetDays.length} ${targetDays.length === 1 ? 'day' : 'days'}`);
      await schedule.waitForToastsGone();

      await schedule.dayChip(targetDays[0] as DayKey).click();
      await expect(schedule.block('06:30', '08:00')).toHaveAttribute('aria-label', /, 22 degrees/);

      await schedule.save();
      const saved = await serverSchedule.get();
      for (const day of DAYS) {
        const copied = day === 'mon' || (targetDays as readonly DayKey[]).includes(day);
        if (day === 'sun' && !copied) expect(saved.days.sun).toEqual(FLAT_DAY);
        else expect(saved.days[day][1]?.target, `${day} morning target`).toBe(copied ? 22 : 21);
      }
    });
  }

  /**
   * @scenario A copy can be undone until saved
   * @given a copy of Monday to the weekend in the draft
   * @when the admin presses Undo in the toast, copies again and uses the nav bar's Undo
   * @then the weekend is back to its saved periods each time, nothing reached the server, and after Save there is nothing to undo
   */
  test('A copy can be undone until the schedule is saved (FR-519, S-03)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    await serverSchedule.set(week(STANDARD_DAY, { sun: FLAT_DAY }));
    await schedule.open();
    await schedule.dayChip('mon').click();
    const period = await schedule.openBlock('06:30', '08:00');
    await period.raise.click();
    await period.doneButton.click();
    const copyToWeekend = async (): Promise<void> => {
      await schedule.copyToButton.click();
      await schedule.copySheet.weekend.click();
      await schedule.copySheet.copyButton.click();
      await expect(schedule.copySheet.root).toBeHidden();
    };

    await copyToWeekend();
    await schedule.shell.toast(/^Copied to /).getByRole('button', { name: 'Undo' }).click();
    await schedule.waitForToastsGone();
    await schedule.dayChip('sat').click();
    await expect(schedule.block('06:30', '08:00')).toHaveAttribute('aria-label', /, 21 degrees/);
    await schedule.dayChip('mon').click();

    await copyToWeekend();
    await schedule.waitForToastsGone();
    await schedule.undoButton.click();
    await schedule.dayChip('sat').click();
    await expect(schedule.block('06:30', '08:00')).toHaveAttribute('aria-label', /, 21 degrees/);
    expect((await serverSchedule.get()).days.sat[1]?.target).toBe(21);

    await schedule.dayChip('mon').click();
    await copyToWeekend();
    await schedule.waitForToastsGone();
    await schedule.save();
    await expect(schedule.saveButton).toBeDisabled();
    await expect(schedule.undoButton).toBeDisabled();
    expect((await serverSchedule.get()).days.sat[1]?.target).toBe(21.5);
  });
});
