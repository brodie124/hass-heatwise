/**
 * Connection-state view of the running app (docs/05 § UI states): banners, dimming, "Last updated" and the
 * page-lifecycle helpers needed to reach Stale. Component object over a Page; owns no route.
 */
import { expect, type Locator, type Page } from '@playwright/test';
import { AppShell } from '../app-shell';
import { step } from '../../support/step';

export class ConnectionView {
  readonly shell: AppShell;

  constructor(readonly page: Page) {
    this.shell = new AppShell(page);
  }

  /** The sticky banner slot (the shell's single banner, ST-02). */
  get bannerSlot(): Locator {
    return this.page.locator('hw-banner-slot');
  }

  /** The toast host. */
  get toastHost(): Locator {
    return this.page.locator('hw-toast-host');
  }

  /** The Retry action of the Unreachable banner. */
  get retryButton(): Locator {
    return this.shell.unreachableBanner.getByRole('button', { name: 'Retry' });
  }

  /** The "Reload" action of the "Reload to update" banner. */
  get reloadButton(): Locator {
    return this.shell.banner('Reload to update').getByRole('button', { name: 'Reload' });
  }

  /** "Last updated 14:32" text of the shown banner (ST-03). */
  lastUpdated(banner: Locator): Locator {
    return banner.getByText(/^Last updated /);
  }

  /** Not-set-up screen text (S-08). */
  get notSetUpTitle(): Locator {
    return this.page.getByText('Heatwise is not set up in Home Assistant yet.');
  }

  /** The "Starting" loading screen shown while Home Assistant restarts (05 UI states). */
  get startingTitle(): Locator {
    return this.page.getByRole('heading', { name: 'Heatwise is starting…' });
  }

  /** Values are dimmed while the data is not live: the main region's opacity drops below 1 (05 UI states). */
  async expectDimmed(dimmed: boolean): Promise<void> {
    const main = this.shell.main;
    // The screen is marked, not faded: faded text broke 4.5:1 (IR-19); the banner and the status texts carry the state.
    if (dimmed) await expect(main).toHaveClass(/\bdimmed\b/);
    else await expect(main).not.toHaveClass(/\bdimmed\b/);
  }

  /**
   * Before the app starts: lets a test move the page's clock and visibility without touching the app's
   * WebSocket. `__hwHide()` / `__hwShow(skewMs)` flip document.visibilityState and shift Date.now(), which is
   * how a phone that was in the background for a minute looks to the page (ST-04, 05 Stale).
   */
  async installLifecycleControl(): Promise<void> {
    await this.page.addInitScript(() => {
      let skew = 0;
      let hidden = false;
      const realNow = Date.now.bind(Date);
      Date.now = () => realNow() + skew;
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
      const w = window as unknown as Record<string, unknown>;
      w['__hwHide'] = () => {
        hidden = true;
        document.dispatchEvent(new Event('visibilitychange'));
      };
      w['__hwShow'] = (skewMs: number) => {
        skew += skewMs;
        hidden = false;
        document.dispatchEvent(new Event('visibilitychange'));
      };
    });
  }

  /** Lets the page run undisturbed for `ms` (for "nothing else happens" checks such as the reload-loop guard). */
  async observeFor(ms: number): Promise<void> {
    await this.page.evaluate((n) => new Promise<void>((resolve) => setTimeout(resolve, n)), ms);
  }

  @step('Send the page to the background, then bring it back after the given time')
  async backgroundFor(ms: number): Promise<void> {
    await this.page.evaluate(() => (window as unknown as { __hwHide: () => void }).__hwHide());
    await this.page.evaluate((skew) => (window as unknown as { __hwShow: (n: number) => void }).__hwShow(skew), ms);
  }
}
