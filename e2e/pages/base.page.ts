/**
 * Base class of every page object (extension point: later packages add `e2e/pages/<group>/*.page.ts`
 * that extend BasePage and never edit it).
 *
 * Contract (docs: e2e/README.md § Page objects):
 *  - `path` is the app route below /heatwise/ without a leading slash ('' = home, 'room/<id>', 'settings').
 *  - `ready` is the one locator whose visibility means "this screen finished rendering".
 *  - goto() navigates and waits for `ready`; it is the only assertion a page object makes.
 *  - Specs assert; page objects expose named locators and user-intent methods.
 */
import { expect, type Locator, type Page } from '@playwright/test';
import { AppShell } from './app-shell';

export const APP_BASE = '/heatwise/';

export abstract class BasePage {
  readonly shell: AppShell;

  protected constructor(readonly page: Page) {
    this.shell = new AppShell(page);
  }

  /** Route below /heatwise/ (no leading slash). */
  abstract get path(): string;

  /** Visible when the screen is rendered (usually its heading). */
  abstract get ready(): Locator;

  async goto(): Promise<this> {
    await this.page.goto(`${APP_BASE}${this.path}`);
    await this.waitUntilReady();
    return this;
  }

  /** Waits for the screen after an in-app navigation (a click that routes). */
  async waitUntilReady(): Promise<this> {
    await expect(this.ready).toBeVisible();
    return this;
  }
}
