/** The SignedOut screen (docs/05 § UI states, AUTH-03/04): shown after sign-out or an auth error. */
import { type Locator, type Page } from '@playwright/test';
import { BasePage } from '../base.page';

export class SignedOutPage extends BasePage {
  constructor(page: Page) {
    super(page);
  }

  get path(): string {
    return '';
  }

  get ready(): Locator {
    return this.heading;
  }

  get heading(): Locator {
    return this.page.getByRole('heading', { name: 'You were signed out' });
  }

  get signInButton(): Locator {
    return this.page.getByRole('button', { name: 'Sign in' });
  }

  get otherTabMessage(): Locator {
    return this.page.getByText('You signed out in another tab.');
  }

  get stableConnectionHint(): Locator {
    return this.page.getByText('If sign-in fails, try again on a stable connection.');
  }

  get breakGlassHint(): Locator {
    return this.page.getByText('Authentik down? Choose the other login option on the next page.');
  }
}
