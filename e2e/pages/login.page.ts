/**
 * Home Assistant's own login page (served at /auth/authorize, not by Heatwise). The app redirects
 * here when it has no tokens (AUTH-01); signing in returns to /heatwise/?auth_callback=1.
 * Locators verified against HA 2026.11 (frontend login form: labelled textboxes + "Log in").
 */
import { expect, type Locator, type Page } from '@playwright/test';
import { step } from '../support/step';
import type { HaEnv } from '../lib/ha-env';
import type { Role } from '../lib/instance';

export class HaLoginPage {
  constructor(
    readonly page: Page,
    private readonly _env: HaEnv,
  ) {}

  get heading(): Locator {
    return this.page.getByRole('heading', { name: 'Welcome home!' });
  }

  get username(): Locator {
    return this.page.getByRole('textbox', { name: 'Username' });
  }

  get password(): Locator {
    return this.page.getByRole('textbox', { name: 'Password' });
  }

  get logInButton(): Locator {
    return this.page.getByRole('button', { name: 'Log in' });
  }

  /** Visible after a failed attempt. */
  get error(): Locator {
    return this.page.getByRole('alert');
  }

  /** Opens the app signed out and waits for the redirect to HA's login form (AUTH-01). */
  @step('Open Heatwise signed out')
  async openApp(): Promise<void> {
    await this.page.goto('/heatwise/');
    await expect(this.username).toBeVisible();
  }

  /** Types the stored credentials of `role` and submits (the secret never reaches a log or report). */
  @step('Sign in through the Home Assistant login page')
  async signInAs(role: Role): Promise<void> {
    const { username, password } = this._env.credentials(role);
    await this.username.fill(username);
    await this.password.fill(password);
    await this.logInButton.click();
  }
}
