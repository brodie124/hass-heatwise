/** S-08 Setup and empty states (docs/05 § S-08): the screens shown instead of Home. */
import { type Locator, type Page } from '@playwright/test';
import { BasePage } from '../base.page';

export class SetupStatesPage extends BasePage {
  constructor(page: Page) {
    super(page);
  }
  get path(): string {
    return '';
  }
  /** Ready when any of the S-08 headings (or the room list) is shown. */
  get ready(): Locator {
    return this.notSetUp.or(this.starting).or(this.noRoomsAdmin).or(this.noRoomsUser).or(this.notSetUpUser).or(this.roomList);
  }
  get roomList(): Locator {
    return this.page.getByRole('list', { name: 'Rooms' });
  }

  // ---- not set up / not loaded ----
  get notSetUp(): Locator {
    return this.page.getByRole('heading', { name: 'Heatwise is not set up in Home Assistant yet.' });
  }
  get notSetUpUser(): Locator {
    return this.page.getByRole('heading', { name: 'Heatwise is not set up yet. Ask a Home Assistant administrator.' });
  }
  /** The calm "starting" screen: shown instead of not-set-up while Heatwise is expected back (no set-up button). */
  get starting(): Locator {
    return this.page.getByRole('heading', { name: 'Heatwise is starting…' });
  }
  get setUpButton(): Locator {
    return this.page.getByRole('button', { name: 'Set up Heatwise' });
  }

  // ---- no rooms ----
  get noRoomsAdmin(): Locator {
    return this.page.getByRole('heading', { name: 'Add your first room' });
  }
  get noRoomsUser(): Locator {
    return this.page.getByRole('heading', { name: 'No rooms yet. Ask a Home Assistant administrator to add them.' });
  }
  get areaHint(): Locator {
    return this.page.getByText('One Home Assistant area per heating room; levels such as Upstairs belong in HA floors.');
  }
  get importFromAreas(): Locator {
    return this.page.getByRole('button', { name: 'Import from areas' });
  }
  get createRoom(): Locator {
    return this.page.getByRole('button', { name: 'Create room', exact: true });
  }
  get newThermostatsRow(): Locator {
    return this.page.getByRole('link', { name: /^New thermostats/ });
  }

  // ---- data reset (the banner belongs to the shell, the actions to S-08/S-09) ----
  get dataResetBanner(): Locator {
    return this.shell.dataResetBanner;
  }
  get repairBanner(): Locator {
    return this.shell.banner('Heating setup is being repaired');
  }
  get openBackup(): Locator {
    return this.dataResetBanner.getByRole('button', { name: 'Open backup' });
  }
  get acknowledge(): Locator {
    return this.dataResetBanner.getByRole('button', { name: 'Dismiss' });
  }
}
