/** S-05d Presence settings (docs/05 § S-05d, ADR-021): participants, approach zone, auto mode, timeout, live status. */
import { type Locator, type Page } from '@playwright/test';
import { BasePage } from '../base.page';
import { step } from '../../support/step';
import { chooseOption } from '../settings-rooms-backup/controls';

export class PresenceSettingsPage extends BasePage {
  constructor(page: Page) {
    super(page);
  }
  get path(): string {
    return 'settings/presence';
  }
  get ready(): Locator {
    return this.shell.heading.filter({ hasText: 'Presence' });
  }
  get save(): Locator {
    return this.shell.main.getByRole('button', { name: 'Save', exact: true });
  }
  get autoMode(): Locator {
    return this.page.getByRole('switch', { name: 'Switch Home and Away automatically' });
  }
  participant(name: string): Locator {
    return this.page.getByRole('checkbox', { name });
  }
  get zone(): Locator {
    return this.page.getByRole('combobox', { name: 'Approach zone' });
  }
  get timeout(): Locator {
    return this.page.getByRole('spinbutton', { name: 'Approach timeout' });
  }
  /** "House: Away" line of the live status. */
  get houseLine(): Locator {
    return this.shell.main.getByText(/^House: /);
  }
  /** The live status row of a participant. */
  statusRow(name: string): Locator {
    return this.shell.main.locator('ul.status li').filter({ hasText: name });
  }
  @step()
  async chooseZone(option: string): Promise<void> {
    await chooseOption(this.page, this.zone, option);
  }
}
