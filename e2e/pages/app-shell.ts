/**
 * The app shell every screen shares (frontend/src/app/app.component.html): header, banner slot,
 * toast host, connection state. Component object: wraps a Page, owns no route.
 *
 * The UI has no test ids; handles are roles and the externalised English strings
 * (frontend/src/app/core/strings/en/shell.ts), as the project house style prefers.
 */
import { expect, type Locator, type Page } from '@playwright/test';

export class AppShell {
  constructor(readonly page: Page) {}

  /** The screen's main region. aria-busy="true" while the app is loading its data. */
  get main(): Locator {
    return this.page.getByRole('main');
  }

  /** The page header's <h1> (room name, "Settings", ...). */
  get heading(): Locator {
    return this.main.getByRole('heading', { level: 1 });
  }

  /** The header's Back button on inner screens. */
  get backButton(): Locator {
    // The redesigned nav bar (hw-nav-bar) carries a back link or button labelled "Back to <previous title>".
    return this.page.locator('hw-nav-bar .back').or(this.main.getByRole('button', { name: 'Back' })).first();
  }

  /** The progress bar shown while the UI state is "loading". */
  get loadingBar(): Locator {
    return this.page.getByRole('progressbar', { name: 'Loading rooms' });
  }

  // ---- banners (05 § UI states; strings: shell.banner.*) ----

  /** Any banner (role status or alert) containing `text`. */
  banner(text: string | RegExp): Locator {
    return this.page.getByRole('status').or(this.page.getByRole('alert')).filter({ hasText: text });
  }

  get reconnectingBanner(): Locator {
    return this.banner('Reconnecting…');
  }

  get staleBanner(): Locator {
    return this.banner('Updating…');
  }

  get unreachableBanner(): Locator {
    return this.banner('Home Assistant unreachable');
  }

  get adminNoticeBanner(): Locator {
    return this.banner(/Check a few settings in the tado° app|could not load its saved data|thermostat in one of your rooms is unavailable|new thermostat needs a room|could not keep a thermostat under control|could not send settings to a thermostat|has a notice for administrators/);
  }

  get dataResetBanner(): Locator {
    return this.banner(/Your Heatwise data was reset/);
  }

  get versionBanner(): Locator {
    return this.banner(/Updating Heatwise…|Restart Home Assistant to finish updating Heatwise|Reload to update|Heatwise was updated/);
  }

  get signedOutBanner(): Locator {
    return this.banner('You were signed out');
  }

  // ---- toasts ----

  /** A toast whose message contains `text` (the toast host is a polite live region). */
  toast(text: string | RegExp): Locator {
    return this.page.getByRole('status').filter({ hasText: text });
  }

  /** Dismiss button of the toast containing `text`. */
  toastDismiss(text: string | RegExp): Locator {
    return this.toast(text).getByRole('button', { name: 'Dismiss' });
  }

  // ---- states ----

  /** The signed-out screen's primary button. */
  get signInButton(): Locator {
    return this.page.getByRole('button', { name: 'Sign in' });
  }

  /** Readiness helper: the app finished loading and shows a screen (not splash, not loading). */
  async waitUntilConnected(): Promise<void> {
    await expect(this.main).toBeVisible();
    await expect(this.main).toHaveAttribute('aria-busy', 'false');
    await expect(this.loadingBar).toHaveCount(0);
  }
}
