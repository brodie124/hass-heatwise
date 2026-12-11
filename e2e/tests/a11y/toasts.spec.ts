import { expect, test } from '../../fixtures/a11y';
import { boxOf, layoutIssues } from '../../pages/home-room/layout';

/**
 * @feature Toasts do not get in the way (IR-20, IR-21, IR-25, NFR-502, NFR-505)
 * The toast host is a polite live region. A toast wraps instead of squeezing its text, a pointer resting where a toast
 * appears does not hold it, and the page keeps room for the toasts that stay so the last controls can be scrolled clear of
 * them. Runs in every project (the text200 project is where it matters most).
 */
test.describe('Toasts', { tag: '@e2e' }, () => {
  /**
   * @scenario A toast that stays, over a long page
   * @given Settings with a toast that has no timeout ("Heatwise was updated", Reload)
   * @when the page is scrolled to its end
   * @then the last row is not covered by the toast (the page reserves the toast's height), the toast wraps inside the
   *       viewport and its buttons are 44 px targets
   */
  test('A toast that stays leaves the end of the page reachable and wraps its text (IR-20, IR-25, KIT-01, KIT-BUG-3)', { tag: '@critical' }, async ({ adminPage, pages }) => {
    const { connection } = pages(adminPage);
    await adminPage.addInitScript(() => window.localStorage.setItem('heating.lastVersion', '0.9.0'));
    await adminPage.goto('/heatwise/settings');
    await expect(connection.shell.toast('Updated to 1.0.0')).toBeVisible();
    await adminPage.evaluate(() => navigator.serviceWorker.dispatchEvent(new Event('controllerchange')));
    const sticky = connection.toastHost.locator('.toast', { hasText: 'Heatwise was updated' });
    await expect(sticky).toBeVisible();
    // let the 5 s toast go, so the stack (and the room the page reserves for it) is settled before measuring
    await expect(connection.toastHost.locator('.toast', { hasText: 'Updated to 1.0.0' })).toHaveCount(0, { timeout: 12_000 });

    expect(await layoutIssues(adminPage, { within: 'hw-toast-host' }), 'toast layout (wrapping, size, inside the viewport)').toEqual([]);
    await adminPage.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect.poll(() => adminPage.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--hw-toast-inset'))).toMatch(/^\d+(\.\d+)?px$/);

    const last = adminPage.getByRole('main').getByRole('link').last();
    await last.scrollIntoViewIfNeeded();
    const rowBox = await boxOf(last);
    const toastBox = await boxOf(connection.toastHost.locator('.host'));
    expect(rowBox.y + rowBox.height, 'the last row ends above the toast stack').toBeLessThanOrEqual(toastBox.y + 1);
    const hit = await adminPage.evaluate(
      ({ x, y }) => document.elementFromPoint(x, y)?.closest('hw-toast-host') !== null,
      { x: rowBox.x + rowBox.width / 2, y: rowBox.y + rowBox.height / 2 },
    );
    expect(hit, 'a click on the last row reaches the row, not the toast').toBe(false);

    // a toast with an action (Reload) has no separate Dismiss: the action is its one control, and a 44 px target
    const reload = sticky.getByRole('button', { name: 'Reload' });
    await expect(reload).toBeVisible();
    expect((await boxOf(reload)).height).toBeGreaterThanOrEqual(43.5);
  });

  /**
   * @scenario A pointer resting where a toast appears
   * @given the pointer rests at the bottom centre of the page
   * @when a toast with the default 5 s timeout appears under it
   * @then it still goes away by itself (hovering it was holding it for ever)
   */
  test('A pointer resting under a new toast does not hold it (schedule KIT-BUG-2, IR-25)', { tag: '@critical' }, async ({ adminPage, pages }) => {
    const { connection } = pages(adminPage);
    const viewport = adminPage.viewportSize()!;
    await adminPage.addInitScript(() => window.localStorage.setItem('heating.lastVersion', '0.9.0'));
    await adminPage.goto('/heatwise/');
    await adminPage.mouse.move(viewport.width / 2, viewport.height - 30);
    await adminPage.reload();
    const toast = connection.shell.toast('Updated to 1.0.0');
    await expect(toast).toBeVisible();
    // no further pointer movement: the pointer only rests where the toast came up
    await expect(toast).toHaveCount(0, { timeout: 12_000 });
  });

  /**
   * @scenario Toasts are announced politely
   * @then the host is a polite status region that exists before any toast, and a toast never takes focus
   */
  test('The toast host is a polite live region and a toast does not take focus (IR-21, NFR-503)', { tag: '@critical' }, async ({ adminPage, pages }) => {
    const { connection } = pages(adminPage);
    await adminPage.goto('/heatwise/');
    await expect(adminPage.locator('hw-toast-host [role="status"]')).toHaveAttribute('aria-live', 'polite');
    await adminPage.getByRole('main').getByRole('link').first().focus();
    const before = await adminPage.evaluate(() => document.activeElement?.outerHTML.slice(0, 80));
    await adminPage.evaluate(() => navigator.serviceWorker.dispatchEvent(new Event('controllerchange')));
    await expect(connection.shell.toast('Heatwise was updated')).toBeVisible();
    expect(await adminPage.evaluate(() => document.activeElement?.outerHTML.slice(0, 80))).toBe(before);
  });
});
