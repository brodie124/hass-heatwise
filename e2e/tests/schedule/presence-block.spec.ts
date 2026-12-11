import { expect, STANDARD_DAY, test, week, type Block } from '../../fixtures/schedule';

/** Off outside 07:00-22:00, 21 °C in between: a day with gaps. */
const GAP_DAY: Block[] = [
  { start: '00:00', target: 'off' },
  { start: '07:00', target: 21 },
  { start: '22:00', target: 'off' },
];

/**
 * @feature S-03 per-period "Only when someone's home" (switch in the period sheet)
 * A period follows presence by default; turning the switch off makes the saved block carry `respect_presence: false`.
 * New periods start with the switch on.
 */
test.describe('S-03 period presence setting', { tag: '@e2e' }, () => {
  /**
   * @scenario Make a period ignore presence
   * @given the default periods, all following presence ("When home" on every row)
   * @when the admin opens the 08:00-17:00 period and turns "Only when someone's home" off
   * @then the caption says it heats even when everyone's away and its row loses "When home"
   * @and after Save and a reload the saved block has `respect_presence: false` and the switch is off
   */
  test('Turning "Only when someone\'s home" off persists as an ignores-presence period (FR-518, SCH-8)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    await serverSchedule.set(week(STANDARD_DAY));
    await schedule.open();
    await expect(schedule.presenceIndicators).toHaveCount(5);

    const sheet = await schedule.openBlock('08:00', '17:00');
    await expect(sheet.respectPresenceToggle).toBeChecked();
    await expect(sheet.presenceCaption).toContainText("when everyone's away");
    await expect(sheet.presenceCaption).not.toContainText('even');
    await sheet.respectPresenceToggle.click();
    await expect(sheet.respectPresenceToggle).not.toBeChecked();
    await expect(sheet.presenceCaption).toContainText("even when everyone's away");
    await sheet.doneButton.click();
    await expect(schedule.presenceIndicators).toHaveCount(4);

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
    await expect(schedule.presenceIndicators).toHaveCount(4);
    const again = await schedule.openBlock('08:00', '17:00');
    await expect(again.respectPresenceToggle).not.toBeChecked();
  });

  /**
   * @scenario New periods follow presence by default
   * @given a day that is off before 07:00 and after 22:00
   * @when the admin adds a heating period by tapping the gap and saves
   * @then the new period's sheet has the switch on, and the saved block omits `respect_presence` (true is the default)
   */
  test('A new period defaults to "Only when someone\'s home" on (FR-518, SCH-8, 05 § S-03)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    await serverSchedule.set(week(GAP_DAY));
    await schedule.open();
    await schedule.tapBarAt(3 * 60);
    await expect(schedule.blocks).toHaveCount(2);
    const sheet = await schedule.openBlock('02:00', '04:00');
    await expect(sheet.respectPresenceToggle).toBeChecked();
    await sheet.doneButton.click();

    await schedule.save();
    const added = (await serverSchedule.get()).days.mon.find((b) => b.start === '02:00') as { target: unknown; respect_presence?: boolean } | undefined;
    expect(added?.target).toBe(19);
    expect(added?.respect_presence).toBeUndefined();
  });
});
