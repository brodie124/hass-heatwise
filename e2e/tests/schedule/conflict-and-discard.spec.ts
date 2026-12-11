import { expect, STANDARD_DAY, test, week, type Block } from '../../fixtures/schedule';

const MONDAY_MORNING = (target: number): Block[] => [
  { start: '00:00', target: 17 },
  { start: '06:30', target: target },
  { start: '08:00', target: 17 },
  { start: '17:00', target: 21 },
  { start: '22:30', target: 17 },
];

/**
 * @feature S-03 concurrent edits and leaving with unsaved changes (05 § S-03, 04 Conventions revision_conflict, NAV-09, IR-11)
 */
test.describe('S-03 revision conflict', { tag: '@e2e' }, () => {
  /**
   * Two tabs open the same schedule; tab A raises Monday's morning block to 22 °C and saves; tab B lowers it to 20 °C
   * and saves on top of A's change.
   */
  async function conflictBetweenTwoTabs(
    a: import('../../pages/schedule/schedule.page').SchedulePage,
    b: import('../../pages/schedule/schedule.page').SchedulePage,
  ): Promise<void> {
    await a.open();
    await b.open();

    const sheetA = await a.openBlock('06:30', '08:00');
    await sheetA.raise.click();
    await sheetA.raise.click();
    await sheetA.doneButton.click();
    await a.save();

    const sheetB = await b.openBlock('06:30', '08:00');
    await sheetB.lower.click();
    await sheetB.lower.click();
    await sheetB.doneButton.click();
    await b.saveButton.click();
    await expect(b.conflictDialog).toBeVisible();
  }

  test.beforeEach(async ({ serverSchedule }) => {
    await serverSchedule.set(week(STANDARD_DAY));
  });

  /**
   * @scenario Reload after a conflict drops the edits and shows the current schedule
   * @given two tabs that both edited Monday, the first saved
   * @when the second saves and chooses Reload
   * @then it says "This schedule was changed elsewhere" with Reload and Overwrite, then shows the first tab's 22 °C
   * @and the stored schedule is still the first tab's save
   */
  test('Conflict, Reload: the current schedule replaces the draft and the server is untouched (04 revision_conflict, FR-518, S-03)', { tag: '@critical' }, async ({ schedule, openSchedule, serverSchedule }) => {
    const other = await openSchedule();
    await conflictBetweenTwoTabs(schedule, other);
    const afterFirstSave = await serverSchedule.get();
    expect(afterFirstSave.days.mon[1]?.target).toBe(22);

    await expect(other.conflictDialog.getByRole('button', { name: 'Reload' })).toBeVisible();
    await expect(other.conflictDialog.getByRole('button', { name: 'Overwrite' })).toBeVisible();
    await other.conflictDialog.getByRole('button', { name: 'Reload' }).click();

    await expect(other.conflictDialog).toBeHidden();
    await expect(other.shell.toast('Showing the current schedule')).toBeVisible();
    await expect(other.block('06:30', '08:00')).toHaveAttribute('aria-label', /, 22 degrees/);
    await expect(other.unsavedBadge).toBeHidden();
    await expect(other.saveButton).toBeDisabled();
    const stored = await serverSchedule.get();
    expect(stored.revision).toBe(afterFirstSave.revision);
    expect(stored.days.mon[1]?.target).toBe(22);
  });

  /**
   * @scenario Overwrite after a conflict saves the second tab's version
   * @given two tabs that both edited Monday, the first saved
   * @when the second saves and chooses Overwrite
   * @then the second tab's 20 °C is stored with the next revision and the first tab's change is gone
   */
  test('Conflict, Overwrite: the draft is stored over the other change (04 revision_conflict, FR-518, S-03)', { tag: '@critical' }, async ({ schedule, openSchedule, serverSchedule }) => {
    const other = await openSchedule();
    await conflictBetweenTwoTabs(schedule, other);
    const afterFirstSave = await serverSchedule.get();

    await other.conflictDialog.getByRole('button', { name: 'Overwrite' }).click();

    await expect(other.conflictDialog).toBeHidden();
    await expect(other.savedToast).toBeVisible();
    await expect(other.weekOverview).toBeVisible();
    const stored = await serverSchedule.get();
    expect(stored.revision).toBe(afterFirstSave.revision + 1);
    expect(stored.days.mon).toEqual(MONDAY_MORNING(20));
  });

  /**
   * @scenario Keep editing after a conflict, resolve later
   * @given a change made on the server while the draft is open (another administrator or an import)
   * @when the admin saves, chooses "Keep editing" and later uses Resolve in the banner
   * @then the banner stays, the draft is kept, and Resolve opens the choice again
   */
  test('Conflict, Keep editing: the banner stays and Resolve reopens the choice (04 revision_conflict, S-03)', { tag: '@edge' }, async ({ schedule, serverSchedule }) => {
    await schedule.open();
    const sheet = await schedule.openBlock('06:30', '08:00');
    await sheet.raise.click();
    await sheet.doneButton.click();
    // Someone else changes the schedule through the integration while this draft is open.
    await serverSchedule.set(week(MONDAY_MORNING(19)));

    await schedule.saveButton.click();
    await expect(schedule.conflictDialog).toBeVisible();
    await schedule.conflictDialog.getByRole('button', { name: 'Keep editing' }).click();

    await expect(schedule.conflictDialog).toBeHidden();
    await expect(schedule.conflictBanner).toBeVisible();
    await expect(schedule.unsavedBadge).toBeVisible();
    await expect(schedule.block('06:30', '08:00')).toHaveAttribute('aria-label', /, 21\.5 degrees/);
    expect((await serverSchedule.get()).days.mon[1]?.target).toBe(19);

    await schedule.conflictBanner.getByRole('button', { name: 'Resolve' }).click();
    await expect(schedule.conflictDialog).toBeVisible();
  });
});

test.describe('S-03 discard guard', { tag: '@e2e' }, () => {
  test.beforeEach(async ({ serverSchedule }) => {
    await serverSchedule.set(week(STANDARD_DAY));
  });

  async function makeUnsavedEdit(schedule: import('../../pages/schedule/schedule.page').SchedulePage): Promise<void> {
    await schedule.open();
    await schedule.selectOnBar('06:30', '08:00');
    await schedule.handle(1).focus();
    await schedule.handle(1).press('ArrowRight');
    await expect(schedule.unsavedBadge).toBeVisible();
  }

  /**
   * @scenario The back arrow asks first; Discard restores the saved schedule on the same screen
   * @given unsaved edits
   * @when the admin presses the header back arrow and chooses Discard
   * @then "Discard changes?" appears, the schedule screen shows the stored schedule again (the prototype's Discard does not
   *       navigate, design-spec open point 3) and nothing was saved; the back arrow is then a plain link to the room
   */
  test('The back arrow asks "Discard changes?"; Discard restores the stored schedule and the arrow then leaves (NAV-09, IR-11, FR-520, S-03)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    const { page } = schedule;
    await makeUnsavedEdit(schedule);

    await schedule.shell.backButton.click();
    await expect(schedule.discardDialog).toBeVisible();
    await schedule.discardDialog.getByRole('button', { name: 'Discard' }).click();

    await expect(schedule.discardDialog).toBeHidden();
    await expect(page).toHaveURL(/\/schedule$/);
    await expect(schedule.unsavedBadge).toBeHidden();
    await expect(schedule.saveButton).toBeDisabled();
    await expect(schedule.block('06:30', '08:00')).toBeVisible();
    expect((await serverSchedule.get()).days.mon).toEqual(STANDARD_DAY);

    await schedule.shell.backButton.click();
    await expect(page).toHaveURL(new RegExp(`/heatwise/room/${schedule.roomId}$`));
  });

  /**
   * @scenario Keep editing stays on the screen with the draft
   * @given unsaved edits
   * @when the admin presses the back arrow and chooses Keep editing
   * @then the dialog closes, the screen and the draft stay
   */
  test('The back arrow, then Keep editing: the screen and the draft stay (NAV-09, IR-11, FR-520, S-03)', { tag: '@critical' }, async ({ schedule }) => {
    const { page } = schedule;
    await makeUnsavedEdit(schedule);

    await schedule.shell.backButton.click();
    await expect(schedule.discardDialog).toBeVisible();
    await schedule.discardDialog.getByRole('button', { name: 'Keep editing' }).click();

    await expect(schedule.discardDialog).toBeHidden();
    await expect(page).toHaveURL(/\/schedule$/);
    await expect(schedule.handle(1)).toHaveAttribute('aria-valuetext', '06:45');
    await expect(schedule.unsavedBadge).toBeVisible();
  });

  /**
   * @scenario Changing one's mind: Keep editing first, discarding afterwards
   * @given unsaved edits and a first back arrow answered with Keep editing
   * @when the admin presses the back arrow again and chooses Discard
   * @then the stored schedule is shown again and the back arrow leaves to the room
   *
   * Guards NAV-BUG-1: the pop of the dialog's own history entry must not reach the router and cancel the navigation.
   */
  test('Back arrow, Keep editing, back arrow again, Discard, then the arrow leaves the screen (NAV-07, NAV-09, IR-11, S-03)', { tag: '@edge' }, async ({ schedule }) => {
    const { page } = schedule;
    await makeUnsavedEdit(schedule);

    await schedule.shell.backButton.click();
    await schedule.discardDialog.getByRole('button', { name: 'Keep editing' }).click();
    await expect(schedule.discardDialog).toBeHidden();
    await schedule.shell.backButton.click();
    await expect(schedule.discardDialog).toBeVisible();
    await schedule.discardDialog.getByRole('button', { name: 'Discard' }).click();
    await expect(schedule.unsavedBadge).toBeHidden();

    await schedule.shell.backButton.click();
    await expect(page).toHaveURL(new RegExp(`/heatwise/room/${schedule.roomId}$`));
  });

  async function openFromRoomAndEdit(schedule: import('../../pages/schedule/schedule.page').SchedulePage): Promise<void> {
    const { page } = schedule;
    await page.goto(`/heatwise/room/${schedule.roomId}`);
    await page.getByRole('link', { name: /Schedule/ }).first().click();
    await schedule.waitUntilReady();
    await schedule.selectOnBar('06:30', '08:00');
    await schedule.handle(1).focus();
    await schedule.handle(1).press('ArrowRight');
    await expect(schedule.unsavedBadge).toBeVisible();
  }

  /**
   * @scenario Leaving by the browser Back button asks first; Discard leaves
   * @given a day editor opened from the room, with unsaved edits
   * @when the admin presses the browser Back button and chooses Discard
   * @then "Discard changes?" appears and the schedule screen is left; nothing was saved
   */
  test('Browser Back asks "Discard changes?" and Discard leaves (NAV-09, IR-11, FR-520, S-03)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    const { page } = schedule;
    await openFromRoomAndEdit(schedule);

    // One Back leaves the schedule, so it hits the guard at once (the day is not a history entry any more).
    await page.goBack();
    await expect(schedule.discardDialog).toBeVisible();
    await schedule.discardDialog.getByRole('button', { name: 'Discard' }).click();

    await expect(page).not.toHaveURL(/\/schedule/);
    expect((await serverSchedule.get()).days.mon).toEqual(STANDARD_DAY);
  });

  /**
   * @scenario Browser Back, then Keep editing
   * @given a day editor opened from the room, with unsaved edits
   * @when the admin presses the browser Back button and chooses Keep editing
   * @then the dialog closes and the screen and the draft stay
   *
   * Guards NAV-BUG-2 (fixed): closing the dialog with Keep editing used to hand the router the pop of its entry, which ran
   * the guard again and opened the dialog a second time.
   */
  test('Browser Back, then Keep editing closes the dialog and stays (NAV-08, NAV-09, IR-11, S-03)', { tag: '@critical' }, async ({ schedule }) => {
    const { page } = schedule;
    await openFromRoomAndEdit(schedule);

    await page.goBack();
    await expect(schedule.discardDialog).toBeVisible();
    await schedule.discardDialog.getByRole('button', { name: 'Keep editing' }).click();

    await expect(schedule.discardDialog).toBeHidden();
    await expect(page).toHaveURL(/\/schedule$/);
    await schedule.selectOnBar('06:45', '08:00');
    await expect(schedule.unsavedBadge).toBeVisible();
  });

  /**
   * @scenario Undo steps back through the edits
   * @given an unsaved handle move
   * @when the admin presses Undo in the nav bar
   * @then the bar shows the stored schedule again and there is nothing to save
   */
  test('Undo takes back the unsaved edit and Save is disabled again (FR-519, FR-520, S-03)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    await makeUnsavedEdit(schedule);

    await schedule.undoButton.click();

    // the stored schedule is back (06:30 to 08:00 exists again) and the selection is cleared
    await expect(schedule.block('06:30', '08:00')).toBeVisible();
    await expect(schedule.unsavedBadge).toBeHidden();
    await expect(schedule.saveButton).toBeDisabled();
    await expect(schedule.undoButton).toBeDisabled();
    expect((await serverSchedule.get()).days.mon).toEqual(STANDARD_DAY);
  });

  /**
   * @scenario Reloading or closing the tab with unsaved edits asks the browser to confirm
   * @given unsaved edits
   * @when the tab is closed
   * @then the browser shows its "leave site?" prompt (beforeunload)
   */
  test('Closing the tab with unsaved edits raises the beforeunload prompt (NAV-09, IR-11, S-03)', { tag: '@edge' }, async ({ schedule }) => {
    const { page } = schedule;
    await makeUnsavedEdit(schedule);
    const prompted = page.waitForEvent('dialog', { predicate: (d) => d.type() === 'beforeunload' });

    await page.close({ runBeforeUnload: true });

    const dialog = await prompted;
    expect(dialog.type()).toBe('beforeunload');
    await dialog.dismiss();
  });
});
