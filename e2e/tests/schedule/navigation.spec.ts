import { DAYS, expect, FLAT_DAY, STANDARD_DAY, test, week } from '../../fixtures/schedule';

/**
 * @feature S-03 navigation: Repeat views, the week overview, history and back behaviour (05 § URL routes, NAV-07..NAV-10)
 * The redesigned screen is one route: the Repeat view, the day and the selected period are local state (no history entry
 * per day). The optional `?day=` deep link only chooses the day whose group is shown when the screen first loads.
 */
test.describe('S-03 navigation', { tag: '@e2e' }, () => {
  test.beforeEach(async ({ serverSchedule }) => {
    await serverSchedule.set(week(STANDARD_DAY));
  });

  /**
   * @scenario Repeat is a view derived from the days
   * @given a stored week that is the same every day, then one where only the weekend differs, then one where Saturday and Sunday differ
   * @when the admin opens the schedule
   * @then the Repeat row says Every day, Weekdays & weekend or Each day, and the matching picker (none, a two-segment control, seven day chips) shows
   */
  test('Repeat follows from the days: Same every day, Weekdays & weekend, Different each day (S-03, FR-518)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    await schedule.open();
    await expect(schedule.repeatRow).toContainText('Every day');
    await expect(schedule.dayTitle).toHaveText('Every day');
    await expect(schedule.weekdaysSegment).toHaveCount(0);
    await expect(schedule.dayChip('mon')).toHaveCount(0);

    await serverSchedule.set(week(STANDARD_DAY, { sat: FLAT_DAY, sun: FLAT_DAY }));
    await schedule.open();
    await expect(schedule.repeatRow).toContainText('Weekdays & weekend');
    await expect(schedule.weekdaysSegment).toBeChecked();
    await expect(schedule.dayTitle).toHaveText('Weekdays');
    await schedule.weekendSegment.click();
    await expect(schedule.dayTitle).toHaveText('Weekend');

    await serverSchedule.set(week(STANDARD_DAY, { sun: FLAT_DAY }));
    await schedule.open();
    await expect(schedule.repeatRow).toContainText('Each day');
    for (const day of DAYS) await expect(schedule.dayChip(day)).toBeVisible();
  });

  /**
   * @scenario Choosing a Repeat view never changes the data
   * @given a week that is the same every day
   * @when the admin chooses Different each day, then Weekdays & weekend, then Same every day again
   * @then the pickers change, Save stays disabled and nothing is unsaved
   */
  test('Choosing a Repeat view is view-only: nothing becomes unsaved (S-03, 05 § S-03 Repeat)', { tag: '@critical' }, async ({ schedule }) => {
    await schedule.open();
    await schedule.chooseRepeat('each');
    await expect(schedule.dayChip('mon')).toBeVisible();
    await schedule.chooseRepeat('split');
    await expect(schedule.weekdaysSegment).toBeVisible();
    await schedule.chooseRepeat('all');
    await expect(schedule.dayChip('mon')).toHaveCount(0);
    await expect(schedule.saveButton).toBeDisabled();
    await expect(schedule.unsavedBadge).toBeHidden();
  });

  /**
   * @scenario The week overview lists seven days and a tap opens that day on the same screen
   * @given a week whose Sunday differs (Different each day)
   * @when the admin taps Tuesday in "This week"
   * @then Tuesday's periods show with no new history entry and no ?day= in the URL
   */
  test('The week overview lists seven days; a row opens that day without a history entry (S-03, NAV-10, FR-518)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    await serverSchedule.set(week(STANDARD_DAY, { sun: FLAT_DAY }));
    const { page } = schedule;
    await schedule.open();
    await expect(schedule.subtitle).toHaveText('Study');
    for (const day of DAYS) await expect(schedule.weekRow(day)).toBeVisible();
    await expect(schedule.weekRow('sun')).not.toContainText('Differs'); // Different each day: nothing differs from anything
    // Under a grouped view the row that no longer matches the first day of its group says so (the data are untouched)
    await schedule.chooseRepeat('split');
    await expect(schedule.weekRow('sun')).toContainText('Differs');
    await expect(schedule.weekRow('sat')).not.toContainText('Differs');
    await schedule.chooseRepeat('each');
    await expect(schedule.saveButton).toBeDisabled();

    const before = await page.evaluate(() => history.length);
    await schedule.openDay('sun');
    await expect(schedule.dayTitle).toHaveText('Sunday');
    await expect(schedule.dayChip('sun')).toHaveAttribute('aria-pressed', 'true');
    await expect(schedule.blocks).toHaveCount(1);
    await schedule.weekRow('tue').click();
    await expect(schedule.dayTitle).toHaveText('Tuesday');
    await expect(schedule.blocks).toHaveCount(5);
    await expect(page).toHaveURL(/\/schedule$/);
    expect(await page.evaluate(() => history.length)).toBe(before);
  });

  /**
   * @scenario The ?day= deep link opens that day
   * @given a week whose Sunday differs (Different each day)
   * @when the admin opens the schedule with ?day=sun, ?day=wed, and ?day=nonsense
   * @then the screen opens on Sunday, on Wednesday, and on the default day (today), and shows no history entry for it
   */
  test('The ?day= deep link opens on that day; an unknown value is ignored (S-03, NAV-10)', { tag: '@edge' }, async ({ schedule, serverSchedule }) => {
    await serverSchedule.set(week(STANDARD_DAY, { sun: FLAT_DAY }));
    await schedule.open('sun');
    await expect(schedule.dayChip('sun')).toHaveAttribute('aria-pressed', 'true');
    await expect(schedule.dayTitle).toHaveText('Sunday');
    await schedule.open('wed');
    await expect(schedule.dayChip('wed')).toHaveAttribute('aria-pressed', 'true');
    await expect(schedule.dayTitle).toHaveText('Wednesday');
    await schedule.page.goto(`/heatwise/${schedule.path}?day=nonsense`);
    await schedule.waitUntilReady();
    await expect(schedule.page.getByRole('group', { name: 'Day', exact: true }).locator('[aria-pressed="true"]')).toHaveCount(1);
  });

  /**
   * @scenario A day with no heating is flagged
   * @given a week whose Wednesday is off all day
   * @then its overview row says "No heating"
   */
  test('A day without periods is flagged "No heating" in the week overview (S-03, FR-518)', { tag: '@edge' }, async ({ schedule, serverSchedule }) => {
    await serverSchedule.set(week(STANDARD_DAY, { wed: [{ start: '00:00', target: 'off' }] }));
    await schedule.open();
    await expect(schedule.weekRow('wed')).toContainText('No heating');
    await expect(schedule.weekRow('mon')).not.toContainText('No heating');
  });

  /**
   * @scenario Switching days is local state
   * @given the Different each day view
   * @when the admin picks Wednesday
   * @then the day changes without a history entry or a URL change
   */
  test('Switching days adds no history entry (NAV-10, S-03)', { tag: '@edge' }, async ({ schedule, serverSchedule }) => {
    await serverSchedule.set(week(STANDARD_DAY, { sun: FLAT_DAY }));
    const { page } = schedule;
    await schedule.open();
    await schedule.dayChip('mon').click();
    const before = await page.evaluate(() => history.length);

    await schedule.dayChip('wed').click();
    await expect(schedule.dayChip('wed')).toHaveAttribute('aria-pressed', 'true');
    await expect(schedule.dayChip('mon')).toHaveAttribute('aria-pressed', 'false');
    await expect(page).toHaveURL(/\/schedule$/);
    expect(await page.evaluate(() => history.length)).toBe(before);
  });

  /**
   * @scenario Back from the schedule goes to the room, in one step
   * @given the room opened in-app, then its schedule, then another day picked
   * @when the admin presses the browser Back button once
   * @then the room shows (the day pick added no entry)
   */
  test('Browser Back after picking a day leaves the schedule in one step (NAV-10, S-03)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    await serverSchedule.set(week(STANDARD_DAY, { sun: FLAT_DAY }));
    const { page } = schedule;
    await page.goto(`/heatwise/room/${schedule.roomId}`);
    await page.getByRole('link', { name: /Schedule/ }).first().click();
    await schedule.waitUntilReady();
    await schedule.weekRow('tue').click();

    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/heatwise/room/${schedule.roomId}$`));
  });

  /**
   * @scenario The period sheet pushes a history entry; Back closes the sheet, not the screen
   * @given the schedule
   * @when the admin opens a period and presses the browser Back button
   * @then the sheet closes and the schedule screen stays
   */
  test('Browser Back closes the period sheet instead of leaving the screen (NAV-08, FR-518)', { tag: '@critical' }, async ({ schedule }) => {
    const { page } = schedule;
    await schedule.open();
    const before = await page.evaluate(() => history.length);

    await schedule.openBlock('08:00', '17:00');
    expect(await page.evaluate(() => history.length)).toBe(before + 1);

    await page.goBack();
    await expect(schedule.periodSheet.root).toBeHidden();
    await expect(schedule.strip).toBeVisible();
    await expect(page).toHaveURL(/\/schedule$/);
  });

  /**
   * @scenario The copy sheet is a sheet too (NAV-08)
   * @given the Monday editor
   * @when the admin opens "Copy Monday to other days" and presses Back
   * @then the sheet closes and nothing was copied
   */
  test('Browser Back closes the copy sheet (NAV-08, FR-519)', { tag: '@edge' }, async ({ schedule, serverSchedule }) => {
    await serverSchedule.set(week(STANDARD_DAY, { sun: FLAT_DAY }));
    const { page } = schedule;
    await schedule.open();
    await schedule.dayChip('mon').click();
    await schedule.copyToButton.click();
    await expect(schedule.copySheet.root).toBeVisible();

    await page.goBack();

    await expect(schedule.copySheet.root).toBeHidden();
    await expect(schedule.strip).toBeVisible();
    await expect(schedule.unsavedBadge).toBeHidden();
  });

  /**
   * @scenario The header back arrow goes to the logical parent (the room)
   * @given a deep link straight to the schedule (no in-app history)
   * @when the admin presses the back arrow
   * @then the room detail opens by replacing the entry, so Back does not return to the schedule
   */
  test('Back arrow after a deep link replaces the entry with the room (NAV-07, S-03)', { tag: '@critical' }, async ({ schedule }) => {
    const { page } = schedule;
    await schedule.open();
    const before = await page.evaluate(() => history.length);

    await schedule.shell.backButton.click();

    await expect(page).toHaveURL(new RegExp(`/heatwise/room/${schedule.roomId}$`));
    expect(await page.evaluate(() => history.length)).toBe(before);
  });

  /**
   * @scenario The back arrow after in-app navigation uses the browser history
   * @given the admin opened the room and then its schedule through the Schedule link
   * @when they press the back arrow
   * @then they are on the room again and the schedule entry is gone from the forward history
   */
  test('Back arrow after in-app navigation uses history.back (NAV-07, S-03)', { tag: '@edge' }, async ({ schedule }) => {
    const { page } = schedule;
    await page.goto(`/heatwise/room/${schedule.roomId}`);
    await page.getByRole('link', { name: /Schedule/ }).first().click();
    await schedule.waitUntilReady();
    await expect(page).toHaveURL(/\/schedule$/);
    const before = await page.evaluate(() => history.length);

    await schedule.shell.backButton.click();

    await expect(page).toHaveURL(new RegExp(`/heatwise/room/${schedule.roomId}$`));
    // history.back() keeps the stack length; replacing the entry would too, so the forward entry proves which one ran.
    expect(await page.evaluate(() => history.length)).toBe(before);
    await page.goForward();
    await expect(page).toHaveURL(/\/schedule$/);
  });

  /**
   * @scenario A non-admin sees the schedule read-only
   * @given the signed-in household user (not an administrator)
   * @when they open the Monday editor
   * @then there is no Save, no handle, no Add heating period and no Copy, and the bar's periods are disabled
   */
  test('A non-admin gets the read-only schedule (IR-13, FR-208, P4, S-03)', { tag: '@critical' }, async ({ openSchedule }) => {
    const user = await openSchedule('user');
    await user.open();

    await expect(user.readOnlyHint).toBeVisible();
    await expect(user.saveButton).toHaveCount(0);
    await expect(user.copyToButton).toHaveCount(0);
    await expect(user.handles).toHaveCount(0);
    await expect(user.addPeriodButton).toHaveCount(0);
    await expect(user.blocks).toHaveCount(5);
    await expect(user.blocks.first()).toBeDisabled();
    await expect(user.gaps).toHaveCount(0);
  });
});
