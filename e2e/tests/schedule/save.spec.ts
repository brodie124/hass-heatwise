import { expect, FLAT_DAY, STANDARD_DAY, STUDY, test, today, week } from '../../fixtures/schedule';

/**
 * @feature S-03 Save: the whole schedule goes to Home Assistant and the room follows it (05 § S-03, 04 schedules/set, 09 Schedule edits)
 */
test.describe('S-03 save', { tag: '@e2e' }, () => {
  /**
   * @scenario Save sends the whole schedule in one command
   * @given a stored week and an editor with one handle moved on Monday
   * @when the admin saves
   * @then the subtitle says "Schedule saved" and nothing is left to save
   * @and the stored schedule has all seven days, only Monday changed, and the revision went up by one
   */
  test('Save stores the whole schedule once and confirms it (FR-518, FR-519, SCH-1, S-03)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    const before = await serverSchedule.set(week(STANDARD_DAY));
    await schedule.open();
    await expect(schedule.saveButton).toBeDisabled();

    // The 08:00-17:00 period's start handle: moving it later leaves a gap (Off) after the morning period.
    await schedule.selectOnBar('06:30', '08:00');
    await schedule.handle(2).focus();
    await schedule.handle(2).press('ArrowLeft');
    await expect(schedule.unsavedBadge).toBeVisible();
    await expect(schedule.saveButton).toBeEnabled();
    await schedule.save();

    await expect(schedule.weekOverview).toBeVisible();
    await expect(schedule.saveButton).toBeDisabled();
    await expect(schedule.unsavedBadge).toBeHidden();
    const saved = await serverSchedule.get();
    expect(saved.revision).toBe(before.revision + 1);
    expect(Object.keys(saved.days).sort()).toEqual(['fri', 'mon', 'sat', 'sun', 'thu', 'tue', 'wed']);
    // "Same every day" edits all seven days together (Repeat is a view, 05 § S-03): the gap is stored as an off block on each.
    const expected = [
      { start: '00:00', target: 17 },
      { start: '06:30', target: 21 },
      { start: '07:45', target: 'off' },
      { start: '08:00', target: 17 },
      { start: '17:00', target: 21 },
      { start: '22:30', target: 17 },
    ];
    expect(saved.days.mon).toEqual(expected);
    expect(saved.days.tue).toEqual(expected);
    expect(saved.days.sun).toEqual(expected);
  });

  /**
   * @scenario Editing the current block moves the room's thermostat target
   * @given the Study follows a schedule that is 20 °C all day and its thermostat is at 20 °C
   * @when the admin raises today's block to 22.5 °C and saves
   * @then the schedule in Home Assistant has 22.5 °C and the Study's `climate` zone target follows
   * @and the room's scheduled and effective target are 22.5 °C by the schedule
   */
  test('Saving an edit to the current block moves the zone target in Home Assistant (FR-518, FR-231, 09 Schedule edits)', { tag: '@critical' }, async ({ schedule, serverSchedule, ha }) => {
    await serverSchedule.set(week(FLAT_DAY));
    // A fresh instance starts with an override the integration created at startup ("manual found on device": the
    // seeded thermostat was not at the schedule's target, 09 Override semantics, ADR-017). It lasts until the next block and
    // would keep the zone at its target whatever the schedule says, so the test first hands the room back to it.
    await ha.ws.heatwise('rooms/override/resume', { room_id: serverSchedule.roomId });
    await expect.poll(async () => (await serverSchedule.state()).override, { timeout: 30_000, message: 'no override: the schedule drives the room' }).toBeNull();
    await expect.poll(async () => (await ha.rest.requireState(STUDY.climate)).attributes.temperature, { timeout: 30_000, message: 'the zone follows the baseline schedule' }).toBe(20);

    const zone = (await ha.rest.config()).time_zone;
    await schedule.open();
    const sheet = await schedule.openBlock('00:00', '24:00');
    for (let i = 0; i < 5; i++) await sheet.raise.click();
    await expect(sheet.targetText).toHaveText('22.5°');
    await sheet.doneButton.click();
    await schedule.save();

    expect((await serverSchedule.get()).days[today(zone)]).toEqual([{ start: '00:00', target: 22.5 }]);
    // Waits on state, not time: the integration's own view first (an engine decision), then the zone it wrote to. If the
    // zone ever stays behind, the failure shows both, which tells a missed engine write from a slow thermostat.
    await expect.poll(async () => (await serverSchedule.state()).effective_target, { timeout: 30_000, message: 'the integration computes the saved block as the target' }).toBe(22.5);
    await expect.poll(async () => (await ha.rest.requireState(STUDY.climate)).attributes.temperature, {
      timeout: 30_000,
      message: 'the zone target follows the saved block',
    }).toBe(22.5);
    const state = await serverSchedule.state();
    expect(state.scheduled_target).toBe(22.5);
    expect(state.effective_target).toBe(22.5);
    expect(state.reason).toBe('schedule');
  });

  /**
   * @scenario An active override outlives a schedule edit
   * @given an app override of 23 °C that lasts until resumed
   * @when the admin changes the current block to 22 °C and saves
   * @then the schedule changes, the override stays and the zone keeps 23 °C
   * @and resuming the schedule moves the zone to the saved 22 °C
   */
  test('A schedule edit does not end an until-resumed override; resuming applies it (FR-518, 09 Schedule edits, 09 Override semantics)', { tag: '@critical' }, async ({ schedule, serverSchedule, ha }) => {
    await serverSchedule.set(week(FLAT_DAY));
    await expect.poll(async () => (await ha.rest.requireState(STUDY.climate)).attributes.temperature, { timeout: 30_000 }).toBe(20);
    await ha.ws.heatwise('rooms/override/set', { room_id: serverSchedule.roomId, target: 23, end: { type: 'until_resumed' } });
    try {
      await expect.poll(async () => (await ha.rest.requireState(STUDY.climate)).attributes.temperature, { timeout: 30_000, message: 'the override reaches the zone' }).toBe(23);

      const zone = (await ha.rest.config()).time_zone;
      await schedule.open();
      const sheet = await schedule.openBlock('00:00', '24:00');
      for (let i = 0; i < 4; i++) await sheet.raise.click();
      await expect(sheet.targetText).toHaveText('22.0°');
      await sheet.doneButton.click();
      await schedule.save();

      await expect.poll(async () => (await serverSchedule.state()).scheduled_target, { timeout: 30_000, message: 'the engine took the new schedule' }).toBe(22);
      const during = await serverSchedule.state();
      expect(during.override?.target).toBe(23);
      expect(during.effective_target).toBe(23);
      expect(during.reason).toBe('override');
      expect((await ha.rest.requireState(STUDY.climate)).attributes.temperature).toBe(23);
    } finally {
      await ha.ws.heatwise('rooms/override/resume', { room_id: serverSchedule.roomId });
    }

    await expect.poll(async () => (await ha.rest.requireState(STUDY.climate)).attributes.temperature, { timeout: 30_000, message: 'resuming applies the edited schedule' }).toBe(22);
    expect((await serverSchedule.state()).override).toBeNull();
  });
});
