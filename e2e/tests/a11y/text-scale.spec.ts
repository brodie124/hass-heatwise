import { expect, test } from '../../fixtures/a11y';
import { SCREENS } from '../../pages/a11y/screens';
import { boxOf, documentOverflows, layoutIssues } from '../../pages/home-room/layout';
import { RoomScreen } from '../../pages/home-room/room.page';
import { RoomEditorPage } from '../../pages/settings-rooms-backup/rooms.page';
import { GeneralPage } from '../../pages/settings-rooms-backup/settings.page';

/**
 * @feature 200 % text size (IR-25, NFR-505)
 * Every screen, dialog, sheet and open list with the text at 200 % (root font size 200 %): no content lost, no sideways
 * scrolling, nothing clipped or broken inside a word, every control still 44 px and inside the viewport. The `text200` project
 * does this at 360 px in light; the 200 % set here runs in every project, so it also covers 390 / 412 px, the desktop width
 * and the dark theme.
 */
test.describe('200 % text', { tag: '@e2e' }, () => {
  test.use({ textScale: 2 });

  for (const screen of SCREENS) {
    test(`${screen.name}: no overflow, clipping or broken words, targets stay 44 px (IR-25, NFR-505, IR-20)`, { tag: '@critical' }, async ({ signInAs, ids, probe }) => {
      const page = await signInAs(screen.role);
      await screen.open(page, ids);
      await probe(page).settle();
      const overflow = await documentOverflows(page);
      expect(overflow.scrollWidth, 'document scrollWidth').toBeLessThanOrEqual(overflow.clientWidth);
      const issues = await layoutIssues(page, { within: 'main' });
      // - UX-1 (coverage/a11y.md): a narrow strip block lies under the 44 px boundary handles; the Blocks list is its control
      // - a URL (the About value "http://localhost:8136") has no break opportunity: it wraps inside, there is nothing better
      const accepted = (i: (typeof issues)[number]): boolean =>
        (i.kind === 'small-target' && /^button\.(block|segment) "\d\d:\d\d to \d\d:\d\d, /.test(i.element)) ||
        (i.kind === 'broken-word' && /^dd "https?:\/\//.test(i.element));
      const rest = issues.filter((i) => !accepted(i));
      if (rest.length < issues.length) test.info().annotations.push({ type: 'open-finding', description: 'UX-1 (strip blocks under the handles) and URLs wrapping inside' });
      expect(rest).toEqual([]);
    });
  }

  test('Sign-out confirmation: both answers stay reachable without scrolling the dialog (IR-25, IR-11, NFR-505)', { tag: '@critical' }, async ({ adminPage, probe }) => {
    await new GeneralPage(adminPage).goto();
    await adminPage.getByRole('button', { name: 'Sign out' }).click();
    const dialog = adminPage.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await probe(adminPage).settle();
    // the action row is pinned (sticky) to the bottom of the dialog: in view at the top of its scroll and at the bottom
    for (const name of ['Cancel', 'Sign out']) await expect(dialog.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
    await dialog.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    for (const name of ['Cancel', 'Sign out']) await expect(dialog.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
    expect(await layoutIssues(adminPage, { within: '[role="alertdialog"]' })).toEqual([]);
  });

  test('Keep this until sheet: its slider and buttons fit the viewport and stay reachable (IR-25, IR-26, NFR-505)', { tag: '@critical' }, async ({ adminPage, ids, probe, scene }) => {
    await scene.manual('Study', 22);
    const room = await new RoomScreen(adminPage, 'Study', ids.Study).goto();
    await room.endChip.click();
    await expect(room.endSheet).toBeVisible();
    await probe(adminPage).settle();
    expect(await layoutIssues(adminPage, { within: '[role="dialog"]' })).toEqual([]);
    await expect(room.endSlider).toBeVisible();
    await expect(room.endSheet.getByRole('button', { name: 'Apply' })).toBeVisible();
  });

  /**
   * @scenario The select list at 200 % text
   * @given the new-room form
   * @when the temperature sensor list is opened
   * @then the whole list is inside the viewport (it scrolls inside itself) and every option, the last one included, can be
   *       picked with a pointer
   */
  test('Select: the list opens inside the viewport and every option can be clicked (settings KIT-BUG-2, IR-25, NFR-505)', { tag: '@critical' }, async ({ adminPage }) => {
    const editor = await new RoomEditorPage(adminPage).goto();
    await editor.temperatureSensor.click();
    const list = adminPage.getByRole('listbox');
    await expect(list).toBeVisible();
    const viewport = adminPage.viewportSize()!;
    const box = await boxOf(list);
    expect(box.x, 'list left').toBeGreaterThanOrEqual(-0.5);
    expect(box.y, 'list top').toBeGreaterThanOrEqual(-0.5);
    expect(box.x + box.width, 'list right').toBeLessThanOrEqual(viewport.width + 0.5);
    expect(box.y + box.height, 'list bottom').toBeLessThanOrEqual(viewport.height + 0.5);

    const options = adminPage.getByRole('option');
    const last = options.last();
    const name = (await last.innerText()).split('\n')[0] ?? '';
    await last.scrollIntoViewIfNeeded();
    await last.click();
    await expect(list).toHaveCount(0);
    await expect(editor.temperatureSensor).toContainText(name.trim());
  });

  test('Select: the "Workshop sensor" option of the temperature list is clickable (settings KIT-BUG-2, IR-25)', { tag: '@edge' }, async ({ adminPage }) => {
    const editor = await new RoomEditorPage(adminPage).goto();
    await editor.temperatureSensor.click();
    const option = adminPage.getByRole('option', { name: /Workshop sensor/ });
    await expect(option).toBeVisible();
    await option.click();
    await expect(editor.temperatureSensor).toContainText('Workshop sensor');
  });
});
