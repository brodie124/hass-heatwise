import { DAYS, expect, STANDARD_DAY, test, week } from '../../fixtures/schedule';
import { DAY_NAMES, type DayKey } from '../../pages/schedule/schedule.page';

/**
 * @feature S-03 navigation: week view, ?day= deep links, history and back behaviour (05 § URL routes, NAV-07..NAV-10)
 */
test.describe('S-03 navigation', { tag: '@e2e' }, () => {
  test.beforeEach(async ({ serverSchedule }) => {
    await serverSchedule.set(week(STANDARD_DAY));
  });

  /**
   * @scenario The week view shows seven day strips and a tap opens the day editor
   * @given an admin opens /heatwise/room/<id>/schedule
   * @when they choose Tuesday
   * @then the URL gets ?day=tue (one pushed history entry) and the Tuesday editor shows the five blocks
   */
  test('Week view lists seven days and opens the day editor with one history entry (S-03, NAV-10, FR-518)', { tag: '@critical' }, async ({ schedule }) => {
    const { page } = schedule;
    await schedule.open();
    await expect(schedule.subtitle).toHaveText('Schedule');
    for (const day of DAYS) await expect(schedule.dayStrip(day)).toBeVisible();
    await expect(schedule.saveButton).toBeDisabled();

    const before = await page.evaluate(() => history.length);
    await schedule.openDay('tue');

    await expect(page).toHaveURL(/\/schedule\?day=tue$/);
    await expect(schedule.subtitle).toHaveText('Schedule');
    await expect(schedule.dayTitle).toHaveText('Tuesday');
    await expect(schedule.blocks).toHaveCount(5);
    await expect(schedule.handles).toHaveCount(4);
    expect(await page.evaluate(() => history.length)).toBe(before + 1);
  });

  /**
   * @scenario ?day=mon…sun opens the matching day editor
   * @given a deep link per weekday
   * @when the admin opens each
   * @then that day's editor shows, its chip is pressed and an unknown ?day= shows the week
   */
  test('?day=mon…sun deep links open that day editor, an unknown day opens the week (05 URL routes, FR-518)', { tag: '@critical' }, async ({ schedule }) => {
    const { page } = schedule;
    for (const day of DAYS as readonly DayKey[]) {
      await schedule.open(day);
      await expect(schedule.dayEditorOf(day)).toBeVisible();
      await expect(schedule.dayTitle).toHaveText(DAY_NAMES[day]);
      await expect(schedule.dayChip(day)).toHaveAttribute('aria-pressed', 'true');
    }

    await page.goto(`/heatwise/${schedule.path}?day=someday`);
    await schedule.waitUntilReady();
    await expect(schedule.weekOverview).toBeVisible();
    await expect(schedule.handles).toHaveCount(0);
  });

  /**
   * @scenario Switching days replaces; All days pops the entry pushed by opening the day
   * @given the week view, then Monday opened from it
   * @when the admin picks Wednesday and then All days
   * @then the day changes without a new entry, the week returns, and the history keeps the length it had in the day view
   */
  test('Switching days replaces, All days pops the pushed entry (NAV-10, S-03)', { tag: '@edge' }, async ({ schedule }) => {
    const { page } = schedule;
    await schedule.open();
    await schedule.openDay('mon');
    const before = await page.evaluate(() => history.length);

    await schedule.dayChip('wed').click();
    await expect(page).toHaveURL(/day=wed$/);
    await expect(schedule.dayChip('wed')).toHaveAttribute('aria-pressed', 'true');
    await expect(schedule.dayChip('mon')).toHaveAttribute('aria-pressed', 'false');
    expect(await page.evaluate(() => history.length)).toBe(before);

    await schedule.allDaysButton.click();
    await expect(schedule.weekOverview).toBeVisible();
    await expect(page).toHaveURL(/\/schedule$/);
    // history.back(): the stack does not grow, and the day entry is still there to go forward to.
    expect(await page.evaluate(() => history.length)).toBe(before);
  });

  /**
   * @scenario Back from a day opened from the week returns to the week; a further Back leaves
   * @given the room opened in-app, then its schedule week view, then Tuesday
   * @when the admin presses the browser Back button twice
   * @then the first lands on the week view, the second on the room
   */
  test('Browser Back from a day returns to the week, a second Back leaves (NAV-10, S-03)', { tag: '@critical' }, async ({ schedule }) => {
    const { page } = schedule;
    await page.goto(`/heatwise/room/${schedule.roomId}`);
    await page.getByRole('link', { name: /Schedule/ }).first().click();
    await schedule.waitUntilReady();
    await schedule.openDay('tue');

    await page.goBack();
    await expect(schedule.weekOverview).toBeVisible();
    await expect(page).toHaveURL(/\/schedule$/);

    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/heatwise/room/${schedule.roomId}$`));
  });

  /**
   * @scenario The header back arrow in a day opened from the week returns to the week first
   * @given the room opened in-app, then its schedule, then Tuesday
   * @when the admin presses the header back arrow
   * @then the week view shows (not the room)
   */
  test('Header back arrow in a day opened from the week returns to the week (NAV-07, NAV-10, S-03)', { tag: '@edge' }, async ({ schedule }) => {
    const { page } = schedule;
    await page.goto(`/heatwise/room/${schedule.roomId}`);
    await page.getByRole('link', { name: /Schedule/ }).first().click();
    await schedule.waitUntilReady();
    await schedule.openDay('tue');

    await schedule.shell.backButton.click();

    await expect(schedule.weekOverview).toBeVisible();
    await expect(page).toHaveURL(/\/schedule$/);
  });

  /**
   * @scenario The block sheet pushes a history entry; Back closes the sheet, not the screen
   * @given the Monday editor
   * @when the admin opens a block and presses the browser Back button
   * @then the sheet closes and the schedule screen stays
   */
  test('Browser Back closes the block sheet instead of leaving the screen (NAV-08, FR-518)', { tag: '@critical' }, async ({ schedule }) => {
    const { page } = schedule;
    await schedule.open('mon');
    const before = await page.evaluate(() => history.length);

    await schedule.openBlock('08:00', '17:00');
    expect(await page.evaluate(() => history.length)).toBe(before + 1);

    await page.goBack();
    await expect(schedule.blockSheet.root).toBeHidden();
    await expect(schedule.dayEditorOf('mon')).toBeVisible();
    await expect(page).toHaveURL(/\/schedule\?day=mon$/);
  });

  /**
   * @scenario The copy sheet is a sheet too (NAV-08)
   * @given the Monday editor
   * @when the admin opens "Copy to…" and presses Back
   * @then the sheet closes and nothing was copied
   */
  test('Browser Back closes the copy sheet (NAV-08, FR-519)', { tag: '@edge' }, async ({ schedule }) => {
    const { page } = schedule;
    await schedule.open('mon');
    await schedule.copyToButton.click();
    await expect(schedule.copySheet.root).toBeVisible();

    await page.goBack();

    await expect(schedule.copySheet.root).toBeHidden();
    await expect(schedule.dayEditorOf('mon')).toBeVisible();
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
   * @then there is no Save, no boundary handle, no split control and no Copy, and blocks are not buttons
   */
  test('A non-admin gets the read-only schedule (IR-13, FR-208, P4, S-03)', { tag: '@critical' }, async ({ openSchedule }) => {
    const user = await openSchedule('user');
    await user.open('mon');

    await expect(user.readOnlyHint).toBeVisible();
    await expect(user.saveButton).toHaveCount(0);
    await expect(user.copyToButton).toHaveCount(0);
    await expect(user.handles).toHaveCount(0);
    await expect(user.splitControl).toHaveCount(0);
    await expect(user.blocks).toHaveCount(0);
    await expect(user.strip.getByRole('img')).toHaveCount(5);
  });
});
