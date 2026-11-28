import { expect, test } from '../../fixtures/a11y';
import { HomeScreen } from '../../pages/home-room/home.page';
import { installWsTap } from '../../pages/home-room/ws-tap';
import { RoomScreen } from '../../pages/home-room/room.page';

/**
 * @feature Names, values and live regions for screen readers (IR-21, NFR-503)
 * The dial is a slider with a name and a value text, tiles are one announcement each, glyphs and the heating flame carry
 * labels, toasts and banners are live regions and the "Home Assistant unreachable" banner is an assertive alert. Names are
 * viewport-independent but cheap, so they run in every project.
 */
test.describe('Screen reader names and live regions', { tag: '@e2e' }, () => {
  /**
   * @scenario The dial
   * @given the Study room
   * @then it is a slider named "Study target temperature" with min, max, now and a value text "<n> degrees[, status]"
   * @when a manual override is made
   * @then the value text names the override ("22 degrees, manual until ...")
   */
  test('The dial is a named slider with a value text that follows the room (IR-21, NFR-503)', { tag: '@critical' }, async ({ adminPage, ids, scene }) => {
    const room = await new RoomScreen(adminPage, 'Study', ids.Study).goto();
    await expect(room.dial).toHaveAttribute('aria-valuemin', /^\d+(\.\d)?$/);
    await expect(room.dial).toHaveAttribute('aria-valuemax', /^\d+(\.\d)?$/);
    await expect(room.dial).toHaveAttribute('aria-valuenow', /^\d+(\.\d)?$/);
    await expect(room.dial).toHaveAttribute('aria-valuetext', /^\d+(\.\d)? degrees/);

    await scene.manual('Study', 22);
    await expect(room.dial).toHaveAttribute('aria-valuetext', /^22 degrees, [Mm]anual/);
  });

  test('The − and + buttons have names and the dial number is not read twice (IR-21, NFR-503)', { tag: '@edge' }, async ({ adminPage, ids }) => {
    const room = await new RoomScreen(adminPage, 'Study', ids.Study).goto();
    await expect(room.lowerButton).toBeVisible();
    await expect(room.raiseButton).toBeVisible();
    const hidden = await room.dialNumber.evaluate((el) => el.closest('[aria-hidden="true"]') !== null);
    expect(hidden, 'the big number repeats the value text and is hidden from assistive technology').toBe(true);
  });

  /**
   * @scenario Tiles
   * @given a heating room, a manual room and a disabled room
   * @then each tile is one link whose name starts with what it shows and says what the numbers are and the state; the status
   *       glyphs and the flame are images with labels
   */
  test('Tiles: one announcement each with the numbers named, the state glyph and "heating" (IR-21, NFR-503)', { tag: '@critical' }, async ({ adminPage, scene }) => {
    await scene.heating('Study');
    await scene.manual('Lounge', 22);
    await scene.disabled('Bathroom');
    const home = await new HomeScreen(adminPage).goto();
    await home.expectTone('Study', 'heat');
    await expect(home.tile('Study')).toHaveAccessibleName(/^Study \d+\.\d° \d+° ?, Current temperature .* degrees, Target .* degrees, heating$/);
    await expect(home.flame('Study')).toBeVisible();
    await expect(home.tile('Lounge')).toHaveAccessibleName(/^Lounge \d+\.\d° 22°, Current temperature .*, Target 22 degrees, Manual$/);
    await expect(home.glyph('Lounge', 'Manual')).toBeVisible();
    await expect(home.tile('Bathroom')).toHaveAccessibleName(/^Bathroom \d+\.\d° Disabled, .*Disabled$/);
  });

  /**
   * @scenario Live regions
   * @given the app and its toast host and banner slot
   * @then toasts are a polite status region; the unreachable banner is an assertive alert; the reconnecting banner is polite
   */
  test('Banners and toasts are live regions, the unreachable banner is assertive (IR-21, ST-01, ST-02, NFR-503)', { tag: '@critical' }, async ({ adminPage, pages }) => {
    const { connection } = pages(adminPage);
    const tap = await installWsTap(adminPage);
    const home = await new HomeScreen(adminPage).goto();
    await home.shell.waitUntilConnected();
    await expect(adminPage.locator('hw-toast-host [role="status"]')).toHaveAttribute('aria-live', 'polite');

    await tap.dropConnection();
    const reconnecting = connection.shell.reconnectingBanner;
    await expect(reconnecting.or(connection.shell.unreachableBanner).first()).toBeVisible({ timeout: 30_000 });
    if (await reconnecting.isVisible()) {
      await expect(reconnecting.first()).toHaveAttribute('aria-live', 'polite');
    }
    await expect(connection.shell.unreachableBanner).toBeVisible({ timeout: 60_000 });
    const alert = adminPage.getByRole('alert').filter({ hasText: 'Home Assistant unreachable' });
    await expect(alert).toBeVisible();
    await expect(alert).toHaveAttribute('aria-live', 'assertive');
  });

  /**
   * @scenario Every control has a name
   * @then on each screen every button, link, radio, checkbox, switch, slider and combobox has a non-empty accessible name
   *       (axe's name rules run with every screen; this is the same check by role, from the accessibility tree)
   */
  test('Home, Room detail, Schedule and Settings: every control has an accessible name (IR-21, NFR-503)', { tag: '@critical' }, async ({ adminPage, ids }) => {
    const unnamed = async (): Promise<string[]> =>
      adminPage.evaluate(() => {
        const out: string[] = [];
        const roles = 'button, a[href], [role="radio"], [role="checkbox"], [role="switch"], [role="slider"], [role="combobox"], input, select, textarea';
        for (const el of Array.from(document.querySelectorAll(roles))) {
          const style = getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden' || el.closest('[aria-hidden="true"]')) continue;
          const labelled = el.getAttribute('aria-labelledby')?.split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join('').trim();
          const labels = (el as HTMLInputElement).labels === undefined || (el as HTMLInputElement).labels === null ? '' : Array.from((el as HTMLInputElement).labels!).map((l) => l.textContent ?? '').join('').trim();
          const name = (el.getAttribute('aria-label') ?? labelled ?? '') || labels || (el.textContent ?? '').trim() || (el.getAttribute('title') ?? '');
          if (name.trim() === '') out.push(el.outerHTML.slice(0, 100));
        }
        return out;
      });
    for (const path of ['', `room/${ids.Study}`, `room/${ids.Study}/schedule?day=mon`, 'settings', 'settings/rooms']) {
      await adminPage.goto(`/heatwise/${path}`);
      await expect(adminPage.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();
      await expect(adminPage.getByRole('main')).not.toHaveAttribute('aria-busy', 'true');
      expect(await unnamed(), `controls without a name on /${path}`).toEqual([]);
    }
  });
});
