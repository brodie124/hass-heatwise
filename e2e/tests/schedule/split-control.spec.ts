import { expect, STANDARD_DAY, test, week } from '../../fixtures/schedule';

/**
 * @feature S-03 "Split at HH:MM" (UX issue 4): the split point is explicit
 * The control under the strip is named by the exact time, a marker on the strip shows where the boundary goes, and the
 * same control works with the keyboard and a screen reader. The marker position, the name and the resulting boundary
 * all have to agree.
 */
test.describe('S-03 split control', { tag: '@e2e' }, () => {
  test.beforeEach(async ({ serverSchedule }) => {
    await serverSchedule.set(week(STANDARD_DAY));
  });

  /** Horizontal centre of the marker, in page coordinates. */
  async function markerCentre(marker: import('@playwright/test').Locator): Promise<number> {
    const box = await marker.boundingBox();
    if (box === null) throw new Error('The split marker is not visible');
    return box.x + box.width / 2;
  }

  /**
   * @scenario The pointer names and marks the split point
   * @given the Monday editor
   * @when the admin points at 14:30 on the split control
   * @then the control reads "Split at 14:30" and the marker on the strip sits exactly at 14:30
   * @and pressing there adds the boundary at 14:30 and the saved schedule has it
   */
  test('The marker follows the pointer and the boundary lands at the named time (issue 4, FR-518, IR-16, SCH-4)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    await schedule.open('mon');
    await expect(schedule.splitControl).toHaveAccessibleName('Split at 12:00');
    await expect(schedule.splitMarker).toBeHidden();

    // 14:32 is between two grid times: the name and the marker use 14:30.
    await schedule.hoverSplitAt(14 * 60 + 32);
    await expect(schedule.splitControl).toHaveAccessibleName('Split at 14:30');
    await expect(schedule.splitMarker).toBeVisible();
    await expect(schedule.readout).toHaveText('Split at 14:30');
    expect(Math.abs((await markerCentre(schedule.splitMarker)) - (await schedule.xOf(14 * 60 + 30)))).toBeLessThanOrEqual(1);

    await schedule.hoverSplitAt(9 * 60 + 15);
    await expect(schedule.splitControl).toHaveAccessibleName('Split at 09:15');
    expect(Math.abs((await markerCentre(schedule.splitMarker)) - (await schedule.xOf(9 * 60 + 15)))).toBeLessThanOrEqual(1);

    await schedule.splitAt(14 * 60 + 30);
    await expect(schedule.blocks).toHaveCount(6);
    expect(await schedule.boundaryTimes()).toEqual(['06:30', '08:00', '14:30', '17:00', '22:30']);
    await expect(schedule.block('08:00', '14:30')).toBeVisible();
    await expect(schedule.block('14:30', '17:00')).toBeVisible();

    // The pointer leaves: the marker goes, the control keeps naming the last time.
    await schedule.page.mouse.move(0, 0);
    await expect(schedule.splitMarker).toBeHidden();

    await schedule.save();
    expect((await serverSchedule.get()).days.mon.map((b) => b.start)).toEqual(['00:00', '06:30', '08:00', '14:30', '17:00', '22:30']);
  });

  /**
   * @scenario The split point never lands on an existing boundary
   * @given a boundary at 06:30
   * @when the admin points at exactly 06:30
   * @then the control names the neighbouring free time instead
   */
  test('The split time snaps away from an existing boundary (issue 4, SCH-3)', { tag: '@edge' }, async ({ schedule }) => {
    await schedule.open('mon');
    await schedule.hoverSplitAt(6 * 60 + 30);
    await expect(schedule.splitControl).toHaveAccessibleName('Split at 06:15');
  });

  /**
   * @scenario Keyboard and screen-reader path
   * @given the Monday editor and keyboard focus on the last boundary
   * @when the admin presses Tab to the split control, moves the time with the arrow keys and presses Enter
   * @then the control is named "Split at HH:MM" and described, the marker shows at that time, a live region announces
   *       each time and the addition, and the saved schedule has the boundary
   */
  test('The split control works with the keyboard and announces the time (issue 4, IR-21, IR-22, FR-518)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    await schedule.open('mon');
    await schedule.handle(4).focus();
    await schedule.page.keyboard.press('Tab');
    await expect(schedule.splitControl).toBeFocused();
    await expect(schedule.splitControl).toHaveAccessibleName('Split at 12:00');
    await expect(schedule.splitControl).toHaveAccessibleDescription(/arrow keys/);
    await expect(schedule.splitMarker).toBeVisible();
    expect(Math.abs((await markerCentre(schedule.splitMarker)) - (await schedule.xOf(720)))).toBeLessThanOrEqual(1);

    const announcement = schedule.strip.getByRole('status');
    await schedule.page.keyboard.press('ArrowRight');
    await expect(schedule.splitControl).toHaveAccessibleName('Split at 12:15');
    await expect(announcement).toHaveText('Split at 12:15');
    expect(Math.abs((await markerCentre(schedule.splitMarker)) - (await schedule.xOf(735)))).toBeLessThanOrEqual(1);
    await schedule.page.keyboard.press('PageDown');
    await expect(schedule.splitControl).toHaveAccessibleName('Split at 11:15');
    await schedule.page.keyboard.press('PageUp');
    await expect(schedule.splitControl).toHaveAccessibleName('Split at 12:15');

    await schedule.page.keyboard.press('Enter');
    await expect(announcement).toHaveText('Boundary added at 12:15');
    expect(await schedule.boundaryTimes()).toEqual(['06:30', '08:00', '12:15', '17:00', '22:30']);
    await expect(schedule.block('08:00', '12:15')).toBeVisible();
    await expect(schedule.block('12:15', '17:00')).toBeVisible();

    await schedule.save();
    expect((await serverSchedule.get()).days.mon.map((b) => b.start)).toEqual(['00:00', '06:30', '08:00', '12:15', '17:00', '22:30']);
  });

  /**
   * @scenario The keyboard reaches the first and last possible time
   * @given keyboard focus on the split control
   * @when the admin presses Home, End and the arrow keys at the ends
   * @then the time stops at 00:15 and 23:45 (00:00 and 24:00 cannot take a boundary)
   */
  test('Home and End reach the first and last split time and stop there (issue 4, IR-22, SCH-2)', { tag: '@edge' }, async ({ schedule }) => {
    await schedule.open('mon');
    await schedule.handle(4).focus();
    await schedule.page.keyboard.press('Tab');
    await expect(schedule.splitControl).toBeFocused();

    await schedule.page.keyboard.press('Home');
    await expect(schedule.splitControl).toHaveAccessibleName('Split at 00:15');
    await schedule.page.keyboard.press('ArrowLeft');
    await expect(schedule.splitControl).toHaveAccessibleName('Split at 00:15');
    await schedule.page.keyboard.press('End');
    await expect(schedule.splitControl).toHaveAccessibleName('Split at 23:45');
    await schedule.page.keyboard.press('ArrowRight');
    await expect(schedule.splitControl).toHaveAccessibleName('Split at 23:45');
    await schedule.page.keyboard.press('ArrowLeft');
    await expect(schedule.splitControl).toHaveAccessibleName('Split at 23:30');
  });

  /**
   * @scenario The editor cannot build a day with more than 24 blocks
   * @given a day with five blocks
   * @when the admin keeps pressing Enter on the split control until the day is full
   * @then at 24 blocks the control is disabled and says why, and Save stores the 24-block day
   */
  test('A full day offers no more splits and 24 blocks are accepted (SCH-1, FR-518, issue 4)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    await schedule.open('mon');
    await schedule.handle(4).focus();
    await schedule.page.keyboard.press('Tab');
    await expect(schedule.splitControl).toBeFocused();
    for (let blocks = 5; blocks < 24; blocks++) {
      await schedule.page.keyboard.press('Enter');
      await expect(schedule.blocks).toHaveCount(blocks + 1);
    }

    await expect(schedule.splitControl).toBeDisabled();
    await expect(schedule.splitControl).toHaveText('A day can have at most 24 blocks.');
    // The block sheet agrees: no split offered in any block.
    await schedule.blocks.first().click();
    const sheet = schedule.blockSheet;
    await expect(sheet.root).toBeVisible();
    await expect(sheet.openSplitButton).toBeHidden();
    await expect(sheet.root).toContainText('A day can have at most 24 blocks.');
    await sheet.doneButton.click();

    await schedule.save();
    const saved = await serverSchedule.get();
    expect(saved.days.mon).toHaveLength(24);
    expect(new Set(saved.days.mon.map((b) => b.start)).size).toBe(24);
  });
});
