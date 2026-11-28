import { expect, test } from '../../fixtures/a11y';
import { HomeScreen } from '../../pages/home-room/home.page';
import { installWsTap } from '../../pages/home-room/ws-tap';
import { RoomScreen } from '../../pages/home-room/room.page';
import { SchedulePage } from '../../pages/schedule/schedule.page';
import { RoomEditorPage } from '../../pages/settings-rooms-backup/rooms.page';

/**
 * @feature No state by colour alone (IR-23, NFR-504)
 * Every state that is shown by a colour also has an icon or text: tile tones, the selected option of a control, an
 * invalid field, a banner, a disabled dial and the unsaved schedule. Viewport-independent in principle, but cheap and layout
 * dependent in places (labels that hide when they do not fit), so it runs in every project.
 */
test.describe('Not by colour alone', { tag: '@e2e' }, () => {
  /**
   * @scenario Tile tones
   * @given rooms that are heating, manual, off, not responding and disabled
   * @then each tinted tile also shows a glyph with a label, or the text of its state
   */
  test('Tiles: heat has a flame, manual a Manual glyph, off says Off, unavailable has a glyph, disabled says Disabled (IR-23, NFR-504)', { tag: '@critical' }, async ({ adminPage, scene }) => {
    await scene.heating('Study');
    await scene.manual('Lounge', 22);
    await scene.disabled('Bathroom');
    const home = await new HomeScreen(adminPage).goto();
    await home.expectTone('Study', 'heat');
    await expect(home.flame('Study')).toBeVisible();
    await home.expectTone('Lounge', 'manual');
    await expect(home.glyph('Lounge', 'Manual')).toBeVisible();
    await home.expectTone('Bathroom', 'stale');
    await expect(home.tileHost('Bathroom').getByText('Disabled')).toBeVisible();

    await scene.off('Lounge');
    await scene.unavailable('Study');
    await home.expectTone('Lounge', 'off');
    await expect(home.readoutTarget('Lounge')).toHaveText('Off');
    await home.expectTone('Study', 'alert');
    await expect(home.tileHost('Study').getByRole('img', { name: /not responding/i })).toBeVisible();
  });

  /**
   * @scenario Selected options
   * @then the selected segment, a pressed day chip and a switched-on toggle show a check mark besides their colour
   */
  test('Selected segment, pressed day chip and switched-on toggle show a check mark (IR-23, NFR-504)', { tag: '@critical' }, async ({ adminPage, ids }) => {
    const home = await new HomeScreen(adminPage).goto();
    await expect(home.modeOption('Home').locator('hw-icon')).toHaveCount(1);
    await expect(home.modeOption('Off').locator('hw-icon')).toHaveCount(0);

    const schedule = new SchedulePage(adminPage, ids.Study, 'Study');
    await schedule.open('mon');
    await expect(schedule.dayChip('mon')).toHaveAttribute('aria-pressed', 'true');
    await expect(schedule.dayChip('mon').locator('hw-icon')).toHaveCount(1);
    await expect(schedule.dayChip('tue').locator('hw-icon')).toHaveCount(0);

    const editor = await new RoomEditorPage(adminPage, ids.Lounge).goto();
    await expect(editor.enabled).toBeChecked();
    await expect(editor.enabled.locator('hw-icon')).toHaveCount(1);
    await expect(editor.enabled).toContainText(/On/);
  });

  test('Every block of the day strip shows its target as a number, or names it in the Blocks list (IR-23, IR-21, NFR-504)', { tag: '@critical' }, async ({ adminPage, ids }) => {
    const schedule = new SchedulePage(adminPage, ids.Study, 'Study');
    await schedule.open('mon');
    const blocks = schedule.blocks;
    const count = await blocks.count();
    expect(count).toBeGreaterThan(0);
    for (let i = 0; i < count; i++) {
      const block = blocks.nth(i);
      const label = (await block.getAttribute('aria-label')) ?? '';
      expect(label, 'each block has its time range and target in its name').toMatch(/^\d\d:\d\d to \d\d:\d\d, (\d+(\.\d)?°|Off)$/);
    }
    // the Blocks list under the strip prints every block with its number
    await expect(adminPage.getByRole('heading', { name: 'Blocks' })).toBeVisible();
  });

  /**
   * @scenario Errors
   * @given the new-room form submitted empty
   * @then the field shows an error icon and text, never only a red border
   */
  test('An invalid field shows an icon and a message (IR-23, NFR-504)', { tag: '@critical' }, async ({ adminPage }) => {
    const editor = await new RoomEditorPage(adminPage).goto();
    await editor.save.click();
    const error = adminPage.locator('hw-form-field .error').first();
    await expect(error).toBeVisible();
    await expect(error.locator('hw-icon')).toHaveCount(1);
    expect(((await error.innerText()) ?? '').trim().length).toBeGreaterThan(3);
  });

  /**
   * @scenario Banners
   * @given Home Assistant unreachable
   * @then the banner has an icon and text
   */
  test('The unreachable banner has an icon and text (IR-23, FR-524, NFR-504)', { tag: '@critical' }, async ({ adminPage, pages }) => {
    const { connection } = pages(adminPage);
    const tap = await installWsTap(adminPage);
    const home = await new HomeScreen(adminPage).goto();
    await home.shell.waitUntilConnected();
    await tap.dropConnection();
    await expect(connection.shell.unreachableBanner).toBeVisible({ timeout: 60_000 });
    await expect(connection.shell.unreachableBanner.locator('hw-icon').first()).toBeVisible();
    await expect(connection.shell.unreachableBanner).toContainText('Home Assistant unreachable');
    await connection.expectDimmed(true);
  });

  /**
   * @scenario A read-only user
   * @then the dial is disabled and the screen says "View only"
   */
  test('A read-only user sees "View only" besides the disabled dial (IR-23, IR-13, NFR-504)', { tag: '@edge' }, async ({ readonlyPage, ids }) => {
    const room = await new RoomScreen(readonlyPage, 'Study', ids.Study).goto();
    await expect(room.dial).toHaveAttribute('aria-disabled', 'true');
    await expect(readonlyPage.getByText('View only').first()).toBeVisible();
  });
});
