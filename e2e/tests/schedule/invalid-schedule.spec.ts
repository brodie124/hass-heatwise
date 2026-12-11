import { expect, test, week, type Block } from '../../fixtures/schedule';

// Targets stay within 5–20 °C so that lowering the highest allowed temperature to 20 °C on the server keeps the
// stored schedule valid.
const MILD_DAY: Block[] = [
  { start: '00:00', target: 17 },
  { start: '06:30', target: 19 },
  { start: '08:00', target: 17 },
  { start: '17:00', target: 19 },
  { start: '22:30', target: 17 },
];

/**
 * @feature S-03 server-side schedule validation (05 § S-03 Validation, 04 invalid_schedule, 09 SCH-5)
 * The editor stops the user from building an invalid schedule, so a server rejection needs a real change on the
 * server: while a draft is open another administrator lowers the highest allowed temperature (`general.temp_max`).
 * The draft was valid against the old range and is not any more. Nothing is mocked: Home Assistant answers
 * `invalid_schedule` with the violations of SCH-5.
 */
test.describe('S-03 invalid schedule', { tag: '@e2e' }, () => {
  /**
   * @scenario A draft that became invalid is rejected by the server and kept
   * @given a draft with Monday's morning block at 24 °C and then the allowed maximum lowered to 20 °C on the server
   * @when the admin saves
   * @then the schedule is not stored, the error is shown next to Monday (banner and the block's violation), the draft is kept
   * @and after lowering the block to 20 °C the violation goes away and Save succeeds
   */
  test('invalid_schedule is shown next to the affected day and the draft is kept (FR-520, 04 invalid_schedule, SCH-5, S-03)', { tag: '@critical' }, async ({ schedule, serverSchedule, ha }) => {
    await serverSchedule.set(week(MILD_DAY));
    const { settings } = await ha.ws.heatwise<{ settings: { general: { temp_max: number; boost_temp: number } } }>('settings/get');
    const { temp_max: oldMax, boost_temp: oldBoost } = settings.general;
    try {
      await schedule.open();
      const sheet = await schedule.openBlock('06:30', '08:00');
      for (let i = 0; i < 10; i++) await sheet.raise.click();
      await expect(sheet.targetText).toHaveText('24.0°');
      await sheet.doneButton.click();
      await expect(schedule.unsavedBadge).toBeVisible();

      // Another administrator lowers the allowed maximum (boost must stay inside the range, so it follows).
      await ha.ws.heatwise('settings/set', { general: { temp_max: 20, boost_temp: 20 } });
      await schedule.saveButton.click();

      await expect(schedule.invalidBanner).toBeVisible();
      // "Same every day" edits all seven days, so every day is rejected once
      await expect(schedule.violationRows).toHaveCount(7);
      await expect(schedule.violationRows.first()).toContainText('Monday, block 2: The temperature is outside the allowed range');
      await expect(schedule.unsavedBadge).toBeVisible();
      await expect(schedule.block('06:30', '08:00')).toHaveAccessibleName(/, 24 degrees/);
      expect((await serverSchedule.get()).days.mon).toEqual(MILD_DAY);

      // The week overview flags the affected day.
      await expect(schedule.weekRow('mon')).toContainText('Has a problem');
      await expect(schedule.weekRow('tue')).toContainText('Has a problem');

      // Editing makes the list stale; a valid draft saves.
      const fix = await schedule.openBlock('06:30', '08:00');
      // The stepper clamps into the room's new range (the first step may land on 20 °C at once), so step until it is there.
      for (let shown = (await fix.targetText.innerText()).trim(); shown !== '20.0°'; shown = (await fix.targetText.innerText()).trim()) {
        await fix.lower.click();
        await expect(fix.targetText).not.toHaveText(shown);
      }
      await expect(fix.targetText).toHaveText('20.0°');
      await fix.doneButton.click();
      await expect(schedule.invalidBanner).toBeHidden();
      await schedule.save();
      expect((await serverSchedule.get()).days.mon[1]?.target).toBe(20);
    } finally {
      await ha.ws.heatwise('settings/set', { general: { temp_max: oldMax, boost_temp: oldBoost } });
    }
  });
});
