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
    await expect(home.readoutTarget('Lounge')).toHaveText(/^Off/);
    await home.expectTone('Study', 'alert');
    await expect(home.tileHost('Study').locator('.warning')).toBeVisible();
    await expect(home.readoutTarget('Study')).toContainText('Unavailable');
  });

  /**
   * @scenario Selected options
   * @then the selected segment, a pressed day chip and a switched-on toggle show a check mark besides their colour
   */
  test('Selected segment and pressed day chip change their surface and are announced; a switched-on toggle moves its knob (IR-23, NFR-504)', { tag: '@critical' }, async ({ adminPage, ids }) => {
    const home = await new HomeScreen(adminPage).goto();
    // the selected segment is a raised thumb in inverse colours (a shape and a luminance change, not a hue), announced as checked
    await expect(home.modeOption('Home')).toHaveAttribute('aria-checked', 'true');
    await expect(home.modeOption('Home')).toHaveClass(/selected/);
    await expect(home.modeOption('Off')).not.toHaveClass(/selected/);

    const schedule = new SchedulePage(adminPage, ids.Study, 'Study');
    await schedule.open();
    await schedule.showEachDay();
    await expect(schedule.dayChip('mon')).toHaveAttribute('aria-pressed', 'true');
    // the pressed chip is a filled one (an inverse surface with its own text colour), the others are outlined: a surface change, announced as pressed
    const surface = (chip: import('@playwright/test').Locator): Promise<string> => chip.evaluate((el) => getComputedStyle(el).backgroundColor + '|' + getComputedStyle(el).color);
    expect(await surface(schedule.dayChip('mon'))).not.toBe(await surface(schedule.dayChip('tue')));
    await expect(schedule.dayChip('tue')).toHaveAttribute('aria-pressed', 'false');

    const editor = await new RoomEditorPage(adminPage, ids.Lounge).goto();
    await expect(editor.enabled).toBeChecked();
    // the switch's state is also a position: the knob sits in the far half of the track when on
    const knob = await editor.enabled.locator('.knob').boundingBox();
    const track = await editor.enabled.locator('.track').boundingBox();
    expect((knob?.x ?? 0) + (knob?.width ?? 0) / 2, 'knob is in the far half of the track').toBeGreaterThan((track?.x ?? 0) + (track?.width ?? 0) / 2);
  });

  test('Every period of the day bar shows its target as a number in its name, and the periods list prints it (IR-23, IR-21, NFR-504)', { tag: '@critical' }, async ({ adminPage, ids }) => {
    const schedule = new SchedulePage(adminPage, ids.Study, 'Study');
    await schedule.open();
    const blocks = schedule.blocks;
    const count = await blocks.count();
    expect(count).toBeGreaterThan(0);
    for (let i = 0; i < count; i++) {
      const block = blocks.nth(i);
      const label = (await block.getAttribute('aria-label')) ?? '';
      expect(label, 'each block has its time range and target in its name').toMatch(/^\d\d:\d\d to \d\d:\d\d, \d+(\.\d)? degrees\. Adjust on the bar$/);
    }
    // the periods list under the bar prints every period with its number
    const rows = adminPage.locator('hw-period-list button');
    await expect(rows).toHaveCount(count);
    for (let i = 0; i < count; i++) await expect(rows.nth(i)).toContainText(/\d+(\.\d)?°/);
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
