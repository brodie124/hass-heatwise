import { expect, test } from '../../fixtures/a11y';
import { names, type FocusWalk } from '../../pages/a11y/probe';
import { SCREENS } from '../../pages/a11y/screens';
import { HomeScreen } from '../../pages/home-room/home.page';
import { RoomScreen } from '../../pages/home-room/room.page';
import { SchedulePage } from '../../pages/schedule/schedule.page';
import { RoomManagementPage } from '../../pages/settings-rooms-backup/rooms.page';
import { GeneralPage } from '../../pages/settings-rooms-backup/settings.page';

/** Steps that go back up the page (outside pinned parts and dialogs): the tab order should read top to bottom. */
function orderBreaks(walk: FocusWalk): string[] {
  const out: string[] = [];
  for (let i = 1; i < walk.steps.length; i++) {
    const prev = walk.steps[i - 1];
    const step = walk.steps[i];
    if (prev === undefined || step === undefined || prev.pinned || step.pinned || prev.inDialog || step.inDialog) continue;
    // completely above the previous control: a step back up (a dial taller than the - and + beside it is on their row)
    if (step.docTop + step.height <= prev.docTop + 1) out.push(`${prev.name} (y ${Math.round(prev.docTop)}) -> ${step.name} (y ${Math.round(step.docTop)})`);
  }
  return out;
}

/**
 * @feature Keyboard operation of every screen (IR-22, NFR-503)
 * All functions are reachable by keyboard, the focus ring is visible, the tab order follows the reading order, dialogs and
 * sheets trap focus, Escape closes them and focus returns to what opened them. Runs in every project.
 */
test.describe('Keyboard walk-through', { tag: '@e2e' }, () => {
  for (const screen of SCREENS) {
    /**
     * @scenario Tab through a screen
     * @given the screen is open
     * @when Tab is pressed from the start of the page until the focus leaves it or comes round
     * @then every control is reached, each shows a focus ring and sits inside the viewport, and the order reads top to bottom
     */
    test(
      `${screen.name}: Tab reaches every control, each with a visible focus ring, in reading order (IR-22, NFR-503, IR-19)`,
      { tag: '@critical' },
      async ({ signInAs, ids, probe }) => {
        const page = await signInAs(screen.role);
        await screen.open(page, ids);
        const walk = await probe(page).walk();
        expect(walk.steps.length, 'the walk found focusable controls').toBeGreaterThan(0);
        expect(walk.ended, 'the walk ends (no focus trap): focus leaves the page or comes round').toBe(true);
        expect(
          walk.steps.filter((s) => !s.ringVisible).map((s) => s.name),
          'controls without a visible focus ring',
        ).toEqual([]);
        expect(
          walk.steps.filter((s) => !s.inViewport).map((s) => s.name),
          'controls focused outside the viewport',
        ).toEqual([]);
        expect(walk.unreached, 'tabbable controls the walk did not reach').toEqual([]);
        expect(orderBreaks(walk), 'tab order going back up the page').toEqual([]);
        test.info().annotations.push({ type: 'tab-order', description: names(walk).join(' | ') });
      },
    );
  }

  /**
   * @scenario The dial and its neighbours in tab order
   * @then Back, the dial, − and +, the duration chip and the actions come in that order
   */
  test('Room detail: the dial is one tab stop, followed by − and + (IR-22, NFR-503)', { tag: '@critical' }, async ({ adminPage, ids, probe }) => {
    await new RoomScreen(adminPage, 'Study', ids.Study).goto();
    const walk = await probe(adminPage).walk();
    const order = names(walk);
    const at = (needle: string): number => order.findIndex((n) => n.includes(needle));
    expect(at('Back'), 'Back first').toBeGreaterThanOrEqual(0);
    expect(at('slider "'), 'the dial').toBeGreaterThan(at('Back'));
    expect(order.filter((n) => n.startsWith('slider')).length, 'the dial is a single tab stop').toBe(1);
    // dial first, then - and + (under the dial on phones and at 200 % text, beside it on wide layouts)
    expect(at('Lower the target temperature')).toBeGreaterThan(at('slider "'));
    expect(at('Raise the target temperature')).toBeGreaterThan(at('Lower the target temperature'));
  });

  /**
   * @scenario The mode control is one tab stop
   * @then the Home | Away | Off radio group takes a single Tab stop and the arrow keys move between its options (IR-22)
   */
  test('Home: the Home | Away | Off control is one tab stop and the arrow keys choose (IR-22, NFR-503)', { tag: '@edge' }, async ({ adminPage, probe, scene }) => {
    scene.touch(); // the global mode is changed through the UI: put it back at the end
    const home = await new HomeScreen(adminPage).goto();
    const walk = await probe(adminPage).walk();
    expect(names(walk).filter((n) => n.startsWith('radio')).length, 'radio stops').toBe(1);
    await home.modeOption('Home').focus();
    await adminPage.keyboard.press('ArrowRight');
    await expect(home.page.getByRole('radio', { name: 'Away' })).toBeFocused();
    await expect(home.page.getByRole('radio', { name: 'Away' })).toBeChecked();
    await expect(home.page.getByRole('radio', { name: 'Away' })).not.toHaveAttribute('aria-disabled', 'true', { timeout: 20_000 });
    await adminPage.keyboard.press('ArrowRight');
    await expect(home.modeOption('Off')).toBeFocused();
    await expect(home.modeOption('Off')).toBeChecked();
    // focus stays on the control while the command is sent (aria-disabled, not disabled), and the control is usable again after it
    await expect(home.modeOption('Off')).toBeFocused();
    await expect(home.modeOption('Off')).not.toHaveAttribute('aria-disabled', 'true', { timeout: 20_000 });
    await adminPage.keyboard.press('ArrowLeft');
    await expect(home.page.getByRole('radio', { name: 'Away' })).toBeFocused();
    await expect(home.page.getByRole('radio', { name: 'Away' })).toBeChecked();
    await expect(home.page.getByRole('radio', { name: 'Away' })).not.toHaveAttribute('aria-disabled', 'true', { timeout: 20_000 });
    await adminPage.keyboard.press('ArrowLeft');
    await expect(home.modeOption('Home')).toBeChecked();
    await expect(home.modeOption('Home')).toBeFocused();
  });

  /**
   * @scenario Dialogs and sheets trap focus
   * @given each dialog or sheet of the app
   * @then Tab and Shift+Tab stay inside, Escape closes it and focus is back on the control that opened it
   */
  test('Sign-out confirmation: focus is trapped, Escape closes it, focus returns to Sign out (IR-22, IR-11, NFR-503)', { tag: '@critical' }, async ({ adminPage, probe }) => {
    await new GeneralPage(adminPage).goto();
    const opener = adminPage.getByRole('button', { name: 'Sign out' });
    await opener.click();
    const dialog = adminPage.getByRole('alertdialog');
    await probe(adminPage).expectFocusTrapped(dialog, opener);
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeVisible();
    await probe(adminPage).expectEscapeRestoresFocus(dialog, opener);
  });

  test('Room detail: the "When should this change end?" sheet traps focus and restores it (IR-22, NFR-503)', { tag: '@critical' }, async ({ adminPage, ids, probe, scene }) => {
    await scene.manual('Study', 22);
    const room = await new RoomScreen(adminPage, 'Study', ids.Study).goto();
    await room.endChip.click();
    await probe(adminPage).expectFocusTrapped(room.endSheet, room.endChip);
    await probe(adminPage).expectEscapeRestoresFocus(room.endSheet, room.endChip);
  });

  test('Schedule: block sheet, copy sheet and discard dialog trap focus (IR-22, NFR-503)', { tag: '@critical' }, async ({ adminPage, ids, probe }) => {
    const schedule = new SchedulePage(adminPage, ids.Study, 'Study');
    await schedule.open();
    const row = schedule.blockRow('06:30', '22:30');
    await row.click();
    await probe(adminPage).expectFocusTrapped(schedule.periodSheet.root, row);
    // Done changes nothing: Escape closes and focus returns to the row
    await probe(adminPage).expectEscapeRestoresFocus(schedule.periodSheet.root, row);

    await schedule.showEachDay();
    await schedule.copyToButton.click();
    await probe(adminPage).expectFocusTrapped(schedule.copySheet.root, schedule.copyToButton);
    await probe(adminPage).expectEscapeRestoresFocus(schedule.copySheet.root, schedule.copyToButton);

    // an unsaved change, then Cancel opens "Discard changes?"
    const sheet = await schedule.openBlock('06:30', '22:30');
    await sheet.raise.click();
    await sheet.doneButton.click();
    await expect(schedule.unsavedBadge).toBeVisible();
    await schedule.cancelButton.click();
    await probe(adminPage).expectFocusTrapped(schedule.discardDialog, schedule.cancelButton);
    await probe(adminPage).expectEscapeRestoresFocus(schedule.discardDialog, schedule.cancelButton);
  });

  test('Manage rooms: the choose-room sheet traps focus and restores it (IR-22, NFR-503)', { tag: '@critical' }, async ({ adminPage, probe }) => {
    const rooms = await new RoomManagementPage(adminPage).goto();
    const opener = rooms.prompt('Garage thermostat').getByRole('button', { name: 'Choose room…' });
    await opener.click();
    const sheet = adminPage.getByRole('dialog');
    await probe(adminPage).expectFocusTrapped(sheet, opener);
    await probe(adminPage).expectEscapeRestoresFocus(sheet, opener);
  });

  /**
   * @scenario The select list
   * @given the Theme select
   * @when it is opened with the keyboard
   * @then the arrow keys move through the options, Enter picks, Escape closes with focus back on the select (IR-22)
   */
  test('General: the Theme select opens with Arrow Down, picks with Enter and closes with Escape (IR-22, NFR-503)', { tag: '@critical' }, async ({ adminPage }) => {
    const general = await new GeneralPage(adminPage).goto();
    await general.theme.focus();
    await adminPage.keyboard.press('ArrowDown');
    const list = adminPage.getByRole('listbox');
    await expect(list).toBeVisible();
    await expect(list).toBeFocused();
    await adminPage.keyboard.press('Escape');
    await expect(list).toHaveCount(0);
    await expect(general.theme).toBeFocused();

    await adminPage.keyboard.press('ArrowDown');
    await adminPage.keyboard.press('ArrowDown');
    await adminPage.keyboard.press('Enter');
    await expect(list).toHaveCount(0);
    await expect(general.theme).toBeFocused();
  });
});
