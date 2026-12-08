import { DAYS, expect, STANDARD_DAY, test, WEEKDAYS, WEEKEND, week, type Block } from '../../fixtures/schedule';
import type { DayKey } from '../../pages/schedule/schedule.page';

const starts = (blocks: Block[]): string[] => blocks.map((b) => b.start);
const targets = (blocks: Block[]): Array<number | 'off'> => blocks.map((b) => b.target);

/**
 * @feature S-03 day editor operations (05 § S-03, 09 SCH-1..SCH-7)
 * Every operation edits the local draft; Save sends the whole schedule and the saved schedule is read back from
 * Home Assistant (`heatwise/schedules/get`), so the UI and the integration are asserted together.
 */
test.describe('S-03 day editor', { tag: '@e2e' }, () => {
  test.beforeEach(async ({ serverSchedule }) => {
    await serverSchedule.set(week(STANDARD_DAY));
  });

  /**
   * @scenario Drag a boundary with the pointer
   * @given the Monday editor (boundaries 06:30, 08:00, 17:00, 22:30)
   * @when the admin drags the 17:00 boundary to 18:05, then past its neighbours in both directions
   * @then it snaps to 18:00, stops 15 minutes before the next boundary and 15 minutes after the previous one
   * @and Save stores the moved boundary; 00:00 and 24:00 never move
   *
   * The 17:00 boundary is used because it is far enough from its neighbours for its 48 px hit area to be the
   * topmost one at every width (06:30 and 08:00 are only 20 px apart at 360 px, see coverage/schedule.md).
   */
  test('Dragging a boundary snaps to 15 minutes and cannot cross a neighbour (FR-518, SCH-3, SCH-4, IR-20)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    await schedule.open('mon');
    await expect(schedule.handles).toHaveCount(4);

    // The slider has pointer-events: none; the grip tab below the bar is what the pointer grabs.
    await schedule.handleGrip(3).scrollIntoViewIfNeeded();
    const box = await schedule.handleGrip(3).boundingBox();
    if (box === null) throw new Error('no handle grip');
    const y = box.y + box.height / 2;
    await schedule.page.mouse.move(box.x + box.width / 2, y);
    await schedule.page.mouse.down();
    // 18:05 is between two grid times: it snaps to 18:00.
    await schedule.page.mouse.move(await schedule.xOf(18 * 60 + 5), y, { steps: 6 });
    await expect(schedule.readout).toHaveText('18:00');
    await expect(schedule.handle(3)).toHaveAttribute('aria-valuetext', '18:00');

    await schedule.page.mouse.move(await schedule.xOf(1440), y, { steps: 6 });
    await expect(schedule.handle(3)).toHaveAttribute('aria-valuetext', '22:15');
    await schedule.page.mouse.move(await schedule.xOf(0), y, { steps: 6 });
    await expect(schedule.handle(3)).toHaveAttribute('aria-valuetext', '08:15');
    await schedule.page.mouse.move(await schedule.xOf(18 * 60 + 5), y, { steps: 6 });
    await schedule.page.mouse.up();

    expect(await schedule.boundaryTimes()).toEqual(['06:30', '08:00', '18:00', '22:30']);
    await expect(schedule.unsavedBadge).toBeVisible();

    await schedule.save();
    const saved = await serverSchedule.get();
    expect(starts(saved.days.mon)).toEqual(['00:00', '06:30', '08:00', '18:00', '22:30']);
    expect(targets(saved.days.mon)).toEqual([17, 21, 17, 21, 17]);
    expect(starts(saved.days.tue)).toEqual(starts(STANDARD_DAY));
  });

  /**
   * @scenario Move a boundary with the keyboard
   * @given the Monday editor
   * @when the admin focuses the first boundary and uses the arrow, Page and Home/End keys
   * @then it moves in 15-minute steps, an hour per Page key and stops at the neighbours
   */
  test('The keyboard moves a boundary in 15-minute steps and stops at its neighbours (IR-22, FR-518, SCH-3)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    await schedule.open('mon');
    const handle = schedule.handle(1);
    await handle.focus();
    await expect(schedule.readout).toHaveText('06:30');

    await handle.press('ArrowRight');
    await expect(handle).toHaveAttribute('aria-valuetext', '06:45');
    await handle.press('ArrowLeft');
    await expect(handle).toHaveAttribute('aria-valuetext', '06:30');
    await handle.press('ArrowLeft');
    await expect(handle).toHaveAttribute('aria-valuetext', '06:15');
    await handle.press('PageUp');
    await expect(handle).toHaveAttribute('aria-valuetext', '07:15');
    await handle.press('End');
    await expect(handle).toHaveAttribute('aria-valuetext', '07:45');
    await handle.press('ArrowRight');
    await expect(handle).toHaveAttribute('aria-valuetext', '07:45');
    await handle.press('Home');
    await expect(handle).toHaveAttribute('aria-valuetext', '00:15');
    await handle.press('ArrowLeft');
    await expect(handle).toHaveAttribute('aria-valuetext', '00:15');
    await handle.press('End');
    await expect(handle).toHaveAttribute('aria-valuetext', '07:45');
    await handle.press('PageDown');
    await expect(handle).toHaveAttribute('aria-valuetext', '06:45');

    await schedule.save();
    expect(starts((await serverSchedule.get()).days.mon)).toEqual(['00:00', '06:45', '08:00', '17:00', '22:30']);
  });

  /**
   * @scenario The fixed ends cannot move
   * @given the Monday editor
   * @when the admin looks at the boundaries and the first and last block sheets
   * @then there is no handle at 00:00 or 24:00 and the first start and last end are fixed
   */
  test('00:00 and 24:00 are fixed: no handle, disabled start/end fields (FR-518, SCH-2)', { tag: '@edge' }, async ({ schedule }) => {
    await schedule.open('mon');
    expect(await schedule.boundaryTimes()).not.toContain('00:00');
    expect(await schedule.boundaryTimes()).not.toContain('24:00');

    const first = await schedule.openBlock('00:00', '06:30');
    await expect(first.startSelect).toBeDisabled();
    await expect(first.endSelect).toBeEnabled();
    await first.doneButton.click();
    await expect(first.root).toBeHidden();

    const last = await schedule.openBlock('22:30', '24:00');
    await expect(last.endSelect).toBeDisabled();
    await expect(last.startSelect).toBeEnabled();
    await expect(last.startSelect).toContainText('22:30');
  });

  /**
   * @scenario Tap a block on the strip
   * @given the Monday editor
   * @when the admin taps the wide 08:00–17:00 block on the strip
   * @then its sheet opens, and Done closes it
   *
   * The 06:30–08:00 block is narrower than its two 48 px boundary hit areas (IR-20): it cannot be tapped on the strip
   * (see coverage/schedule.md, open finding); its row in the Blocks list below the strip always can.
   */
  test('Tapping a block on the strip opens its sheet (FR-518, S-03, NAV-08)', { tag: '@critical' }, async ({ schedule }) => {
    await schedule.open('mon');
    const sheet = await schedule.tapBlock('08:00', '17:00');
    await expect(sheet.heading).toHaveText('Block 08:00–17:00');
    await expect(schedule.block('08:00', '17:00')).toHaveClass(/selected/);
    await sheet.doneButton.click();
    await expect(sheet.root).toBeHidden();
    await expect(schedule.block('08:00', '17:00')).not.toHaveClass(/selected/);

    const narrow = await schedule.openBlock('06:30', '08:00');
    await expect(narrow.heading).toHaveText('Block 06:30–08:00');
  });

  /**
   * @scenario Split a block, and the halves are not merged silently
   * @given the Monday 08:00–17:00 block
   * @when the admin splits it in the block sheet (at the middle, then at a chosen time)
   * @then each split adds a boundary, both halves keep the temperature and stay separate blocks
   * @and Merge is an explicit action that joins neighbours with the same target, and Save stores the result
   */
  test('Split adds a boundary and equal neighbours stay separate until Merge is pressed (FR-518, SCH-7, S-03)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    await schedule.open('mon');
    const sheet = await schedule.openBlock('08:00', '17:00');

    await sheet.openSplit();
    await expect(sheet.splitSelect).toContainText('12:30');
    await sheet.splitButton.click();
    // Split returns to the block screen, now on the first half.
    await expect(sheet.heading).toHaveText('Block 08:00–12:30');
    await expect(schedule.blocks).toHaveCount(6);
    await expect(schedule.block('08:00', '12:30')).toBeVisible();
    await expect(schedule.block('12:30', '17:00')).toBeVisible();
    // Both halves are 17 and still two blocks: the sheet offers to merge them, nothing merged by itself.
    await expect(sheet.mergeNext).toBeVisible();
    await expect(sheet.mergePrevious).toBeHidden();

    await sheet.openSplit();
    await sheet.chooseOption(sheet.splitSelect, '10:00');
    await sheet.splitButton.click();
    await expect(schedule.blocks).toHaveCount(7);
    await expect(schedule.block('08:00', '10:00')).toBeVisible();
    await expect(schedule.block('10:00', '12:30')).toBeVisible();

    await sheet.mergeNext.click();
    await expect(sheet.root).toBeHidden();
    await expect(schedule.blocks).toHaveCount(6);
    await expect(schedule.block('08:00', '12:30')).toBeVisible();

    await schedule.save();
    const saved = await serverSchedule.get();
    expect(starts(saved.days.mon)).toEqual(['00:00', '06:30', '08:00', '12:30', '17:00', '22:30']);
    expect(targets(saved.days.mon)).toEqual([17, 21, 17, 17, 21, 17]);
  });

  /**
   * @scenario Delete merges a block into the previous one; the first block merges into the next
   * @given the Monday editor
   * @when the admin deletes the 08:00–17:00 block, undoes, then deletes the first block
   * @then the previous block grows to take the time, and the next block starts at 00:00 when the first is deleted
   */
  test('Delete merges into the previous block, the first block into the next (FR-518, SCH-2, S-03)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    await schedule.open('mon');

    const middle = await schedule.openBlock('08:00', '17:00');
    await middle.deleteButton.click();
    await expect(middle.root).toBeHidden();
    await expect(schedule.blocks).toHaveCount(4);
    await expect(schedule.block('06:30', '17:00')).toHaveAttribute('aria-label', /^06:30 to 17:00, 21°$/);

    await schedule.undoButton.click();
    await expect(schedule.blocks).toHaveCount(5);

    const first = await schedule.openBlock('00:00', '06:30');
    await first.deleteButton.click();
    await expect(first.root).toBeHidden();
    await expect(schedule.blocks).toHaveCount(4);
    await expect(schedule.block('00:00', '08:00')).toHaveAttribute('aria-label', /^00:00 to 08:00, 21°$/);

    await schedule.save();
    const saved = await serverSchedule.get();
    expect(starts(saved.days.mon)).toEqual(['00:00', '08:00', '17:00', '22:30']);
    expect(targets(saved.days.mon)).toEqual([21, 17, 21, 17]);
  });

  /**
   * @scenario The block sheet edits the temperature and the times
   * @given the Monday 06:30–08:00 block
   * @when the admin raises the target twice, switches to Off and back, and sets start and end from the fields
   * @then the strip follows each change and the saved schedule has the final values
   */
  test('Block sheet: stepper, Off and start/end fields edit the draft (FR-518, IR-04, IR-05, SCH-5, SCH-6)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    await schedule.open('mon');
    const sheet = await schedule.openBlock('06:30', '08:00');
    await expect(sheet.targetText).toHaveText('21 °C');

    await sheet.raise.click();
    await sheet.raise.click();
    await expect(sheet.targetText).toHaveText('22 °C');
    await expect(schedule.block('06:30', '08:00')).toHaveAttribute('aria-label', /, 22°$/);
    await sheet.lower.click();
    await expect(sheet.targetText).toHaveText('21.5 °C');
    await sheet.raise.click();

    await sheet.offMode.click();
    await expect(sheet.targetText).toHaveText('Off');
    await expect(schedule.block('06:30', '08:00')).toHaveAttribute('aria-label', /, Off$/);
    await expect(sheet.raise).toBeHidden();
    await sheet.temperatureMode.click();
    await expect(sheet.targetText).toHaveText('22 °C');

    await sheet.chooseOption(sheet.startSelect, '06:45');
    await expect(schedule.block('06:45', '08:00')).toBeVisible();
    await expect(schedule.block('00:00', '06:45')).toBeVisible();
    await sheet.chooseOption(sheet.endSelect, '07:30');
    await expect(schedule.block('06:45', '07:30')).toBeVisible();
    await expect(schedule.block('07:30', '17:00')).toBeVisible();

    await sheet.doneButton.click();
    await schedule.save();
    const saved = await serverSchedule.get();
    expect(saved.days.mon).toEqual([
      { start: '00:00', target: 17 },
      { start: '06:45', target: 22 },
      { start: '07:30', target: 17 },
      { start: '17:00', target: 21 },
      { start: '22:30', target: 17 },
    ]);
  });

  /**
   * @scenario The stepper stays inside the room's range
   * @given a block raised to the room maximum
   * @when the admin raises it further
   * @then Raise is disabled at the maximum (IR-05)
   */
  test('The temperature stepper stops at the room range (IR-04, IR-05, SCH-5)', { tag: '@edge' }, async ({ schedule }) => {
    await schedule.open('mon');
    const sheet = await schedule.openBlock('06:30', '08:00');
    // 21 → 25 °C (the Study range is 5–25 °C) in eight steps.
    for (let i = 0; i < 8; i++) await sheet.raise.click();
    await expect(sheet.targetText).toHaveText('25 °C');
    await expect(sheet.raise).toBeDisabled();
  });

  for (const [chip, label, targetDays] of [
    ['weekdays', 'Weekdays', WEEKDAYS.filter((d) => d !== 'mon')],
    ['weekend', 'Weekend', WEEKEND],
    ['allDays', 'All days', DAYS.filter((d) => d !== 'mon')],
  ] as const) {
    /**
     * @scenario Copy a day to other days with a shortcut
     * @given Monday's morning block raised to 22 °C in the draft
     * @when the admin chooses "Copy to…" and the shortcut, then saves
     * @then a toast names the days, the draft shows the copy and the saved schedule has it on exactly those days
     */
    test(`Copy to "${label}" replaces those days in the draft and Save stores them (FR-519, S-03)`, { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
      await schedule.open('mon');
      const block = await schedule.openBlock('06:30', '08:00');
      await block.raise.click();
      await block.raise.click();
      await block.doneButton.click();

      await schedule.copyToButton.click();
      const copy = schedule.copySheet;
      await copy[chip].click();
      await expect(copy[chip]).toHaveAttribute('aria-pressed', 'true');
      for (const day of DAYS) {
        if (day === 'mon') continue;
        if ((targetDays as readonly DayKey[]).includes(day)) await expect(copy.day(day)).toBeChecked();
        else await expect(copy.day(day)).not.toBeChecked();
      }
      await copy.copyButton.click();
      await expect(copy.root).toBeHidden();
      const names = targetDays.map((d) => d.charAt(0).toUpperCase() + d.slice(1)).join(', ');
      await expect(schedule.shell.toast(/^Copied to /)).toContainText(`Copied to ${names}`);
      await schedule.waitForToastsGone();

      await schedule.dayChip(targetDays[0] as DayKey).click();
      await expect(schedule.block('06:30', '08:00')).toHaveAttribute('aria-label', /, 22°$/);

      await schedule.save();
      const saved = await serverSchedule.get();
      for (const day of DAYS) {
        const expected = day === 'mon' || (targetDays as readonly DayKey[]).includes(day) ? 22 : 21;
        expect(saved.days[day][1]?.target, `${day} morning target`).toBe(expected);
      }
    });
  }

  /**
   * @scenario A copy can be undone until saved
   * @given a copy of Monday to the weekend in the draft
   * @when the admin presses Undo in the toast, copies again and uses the toolbar Undo
   * @then the weekend is back to its saved blocks each time, nothing reached the server, and after Save there is nothing to undo
   */
  test('A copy can be undone until the schedule is saved (FR-519, S-03)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    await schedule.open('mon');
    const block = await schedule.openBlock('06:30', '08:00');
    await block.raise.click();
    await block.doneButton.click();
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
    await expect(schedule.block('06:30', '08:00')).toHaveAttribute('aria-label', /, 21°$/);
    await schedule.dayChip('mon').click();

    await copyToWeekend();
    await schedule.waitForToastsGone();
    await schedule.undoButton.click();
    await schedule.dayChip('sat').click();
    await expect(schedule.block('06:30', '08:00')).toHaveAttribute('aria-label', /, 21°$/);
    expect((await serverSchedule.get()).days.sat[1]?.target).toBe(21);

    await schedule.dayChip('mon').click();
    await copyToWeekend();
    await schedule.waitForToastsGone();
    await schedule.save();
    await expect(schedule.saveButton).toBeDisabled();
    expect((await serverSchedule.get()).days.sat[1]?.target).toBe(21.5);
  });
});
