/**
 * Small helpers for the kit controls the S-05..S-09 screens share. The kit select is a combobox button that
 * opens a CDK listbox in an overlay, so choosing a value is "click combobox, click option".
 */
import { type Locator, type Page } from '@playwright/test';

/**
 * Picks `option` (accessible name) in the kit select `combobox`.
 *
 * A pointer click is used whenever the option is on screen. When it is not (KIT-BUG-2 in
 * coverage/settings-rooms-backup.md: at 200 % text the listbox overlay can open partly outside the viewport) the
 * keyboard does the same job (IR-22: arrow keys move the active option, Enter picks it).
 */
export async function chooseOption(page: Page, combobox: Locator, option: string | RegExp): Promise<void> {
  await combobox.click();
  // A string matches the start of the name: "Use household default (currently: Until next schedule change)" contains
  // the plain option's name, and some options carry a hint after their label.
  const name = typeof option === 'string' ? new RegExp(`^${option.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) : option;
  const target = page.getByRole('option', { name });
  await target.waitFor();
  const onScreen = await target.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= window.innerHeight && r.left >= 0 && r.right <= window.innerWidth;
  });
  if (onScreen) {
    await target.click();
    return;
  }
  const options = page.getByRole('option');
  const count = await options.count();
  const names = await options.allInnerTexts();
  const wanted = await target.innerText();
  const index = Math.max(0, names.findIndex((n) => n === wanted));
  // The listbox opens with the selected option active; step from the top for a deterministic position.
  await page.keyboard.press('Home');
  for (let i = 0; i < Math.min(index, count - 1); i++) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
}

/** The inline error of the kit form field labelled `label` (kit `hw-form-field`, class `error`). */
export function fieldError(page: Page, label: string): Locator {
  return page
    .locator('hw-form-field')
    .filter({ has: page.locator('label', { hasText: label }) })
    .locator('.error');
}

/** The confirmation dialog (IR-11) and the bottom sheets. */
export function dialog(page: Page): Locator {
  return page.getByRole('alertdialog').or(page.getByRole('dialog'));
}
