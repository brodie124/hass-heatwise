/** S-05a Settings → General (docs/05 § S-05): About versions and the Sign out action (AUTH-05, IR-11). */
import { type Locator, type Page } from '@playwright/test';
import { BasePage } from '../base.page';
import { step } from '../../support/step';

export class GeneralSettingsPage extends BasePage {
  constructor(page: Page) {
    super(page);
  }

  get path(): string {
    return 'settings/general';
  }

  get ready(): Locator {
    return this.shell.heading.filter({ hasText: 'General' });
  }

  get signOutButton(): Locator {
    return this.page.getByRole('button', { name: 'Sign out of Heatwise' });
  }

  /** The IR-11 confirmation dialog. */
  get signOutDialog(): Locator {
    return this.page.getByRole('alertdialog', { name: 'Sign out of Heatwise?' });
  }

  get signOutConfirm(): Locator {
    return this.signOutDialog.getByRole('button', { name: 'Sign out', exact: true });
  }

  get signOutCancel(): Locator {
    return this.signOutDialog.getByRole('button', { name: 'Cancel' });
  }

  /** The value shown next to an About label ("App version", "Integration version", ...). */
  aboutValue(label: string): Locator {
    return this.page.locator('dt', { hasText: label }).locator('xpath=following-sibling::dd[1]');
  }

  /** Presses Sign out and confirms the dialog (AUTH-05, IR-11). */
  @step('Sign out (confirm the dialog)')
  async signOut(): Promise<void> {
    await this.signOutButton.click();
    await this.signOutConfirm.click();
  }
}
