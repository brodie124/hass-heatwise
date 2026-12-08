/** Away temperature fields: household default (S-05c) and per room with the presence toggle (S-05b). */
import { type Locator } from '@playwright/test';
import { HouseholdDefaultsPage, RoomSettingsPage } from '../settings-rooms-backup/settings.page';

export class AwayDefaultPage extends HouseholdDefaultsPage {
  get awayDefault(): Locator {
    return this.page.getByRole('spinbutton', { name: 'Default away temperature' });
  }
}

export class RoomAwayPage extends RoomSettingsPage {
  get awayTemp(): Locator {
    return this.page.getByRole('spinbutton', { name: 'Away temperature' });
  }
  get followPresence(): Locator {
    return this.page.getByRole('switch', { name: 'Follow presence' });
  }
}
