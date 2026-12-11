/** Not-found (NAV-01) and administrators-only (NAV-03) pages, plus the room-gone empty state (NAV-02). */
import { type Locator, type Page } from '@playwright/test';
import { APP_BASE } from '../base.page';
import { AppShell } from '../app-shell';

export class ErrorPages {
  readonly shell: AppShell;

  constructor(readonly page: Page) {
    this.shell = new AppShell(page);
  }

  async open(path: string): Promise<void> {
    await this.page.goto(`${APP_BASE}${path}`);
  }

  get notFoundHeading(): Locator {
    // The screen's own level-1 heading (BUG-H-02): found through the shell's h1 locator.
    return this.shell.heading.filter({ hasText: 'Page not found' });
  }

  get noAccessHeading(): Locator {
    return this.shell.heading.filter({ hasText: 'No access' });
  }

  /** The explanation heading under the h1 ("Administrators only"). */
  get noAccessReason(): Locator {
    return this.page.getByRole('heading', { name: 'Administrators only' });
  }

  get noAccessMessage(): Locator {
    return this.page.getByText('Only Home Assistant administrators can open this page');
  }

  get backToHome(): Locator {
    return this.shell.main.getByRole('link', { name: 'Back to Home' }).filter({ hasText: 'Back to Home' });
  }

  get roomGoneHeading(): Locator {
    return this.page.getByText('This room no longer exists');
  }
}
