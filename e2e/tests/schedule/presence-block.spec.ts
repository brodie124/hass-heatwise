import { expect, STANDARD_DAY, test, week } from '../../fixtures/schedule';

/**
 * @feature S-03 per-block "only when someone's home" (More options in the block sheet)
 * A block ignores presence when the admin turns the switch off; the saved block carries `respect_presence: false`.
 */
test.describe('S-03 block presence setting', { tag: '@e2e' }, () => {
  test.beforeEach(async ({ serverSchedule }) => {
    await serverSchedule.set(week(STANDARD_DAY));
  });

  /**
   * @scenario Make a block ignore presence
   * @given the Monday editor with the default blocks
   * @when the admin opens the 08:00–17:00 block, expands More options and turns "Only when someone's home" off
   * @then the sheet shows the "Ignores presence" chip, and after Save and a reload the chip and the strip glyph persist
   */
  test('Turning "Only when someone\'s home" off persists as an ignores-presence block', async ({ schedule, serverSchedule }) => {
    await schedule.open('mon');
    await expect(schedule.presenceIndicators).toHaveCount(0);

    const sheet = await schedule.openBlock('08:00', '17:00');
    await expect(sheet.moreOptions).toHaveAttribute('aria-expanded', 'false');
    await expect(sheet.ignoresPresenceChip).toBeHidden();

    await sheet.openMoreOptions();
    await expect(sheet.respectPresenceToggle).toBeChecked();
    await sheet.respectPresenceToggle.click();
    await expect(sheet.ignoresPresenceChip).toBeVisible();
    await sheet.doneButton.click();
    await expect(schedule.presenceIndicators).toHaveCount(1);

    await schedule.save();
    const saved = await serverSchedule.get();
    expect(saved.days.mon.map((block) => (block as { respect_presence?: boolean }).respect_presence)).toEqual([
      undefined,
      undefined,
      false,
      undefined,
      undefined,
    ]);

    await schedule.page.reload();
    await expect(schedule.presenceIndicators).toHaveCount(1);
    const again = await schedule.openBlock('08:00', '17:00');
    await expect(again.ignoresPresenceChip).toBeVisible();
    await again.openMoreOptions();
    await expect(again.respectPresenceToggle).not.toBeChecked();
  });
});
