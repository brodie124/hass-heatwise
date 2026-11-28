/** S-05 Settings: index, general, household defaults, Tado manual-control timer and room settings (docs/05 § S-05). */
import { type Locator, type Page } from '@playwright/test';
import { BasePage } from '../base.page';
import { step } from '../../support/step';
import { chooseOption, fieldError } from './controls';

function startsWith(name: string): RegExp {
  return new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
}

export class SettingsPage extends BasePage {
  constructor(page: Page) {
    super(page);
  }
  get path(): string {
    return 'settings';
  }
  get ready(): Locator {
    return this.shell.heading.filter({ hasText: 'Settings' });
  }
  section(name: string): Locator {
    return this.page.getByRole('region', { name, exact: true });
  }
  /** A row link of the index; `name` is matched at the start of the accessible name. */
  row(name: string): Locator {
    return this.page.getByRole('link', { name: startsWith(name) });
  }
  get roomRows(): Locator {
    return this.section('Manual changes per room').getByRole('link').filter({ hasNotText: /^Manage rooms/ });
  }
  get manageRooms(): Locator {
    return this.row('Manage rooms');
  }
  get newThermostatDot(): Locator {
    return this.manageRooms.getByRole('img', { name: 'New thermostat found' });
  }
  get adminOnlyNote(): Locator {
    return this.shell.main.getByText('More settings are available to Home Assistant administrators.');
  }
}

export class GeneralPage extends BasePage {
  constructor(page: Page) {
    super(page);
  }
  get path(): string {
    return 'settings/general';
  }
  get ready(): Locator {
    return this.shell.heading.filter({ hasText: 'General' });
  }
  get theme(): Locator {
    return this.page.getByRole('combobox', { name: 'Theme' });
  }
  @step()
  async chooseTheme(name: 'System' | 'Light' | 'Dark'): Promise<void> {
    await chooseOption(this.page, this.theme, name);
  }
  /** The value (<dd>) of an About term, e.g. "Integration version". */
  about(term: string): Locator {
    return this.shell.main.locator('dt', { hasText: term }).locator('xpath=following-sibling::dd[1]');
  }
  get signOut(): Locator {
    return this.page.getByRole('button', { name: 'Sign out of Heatwise' });
  }
}

/** Shared by the form pages: Save button, inline errors, banners. */
abstract class SettingsFormPage extends BasePage {
  get save(): Locator {
    return this.shell.main.getByRole('button', { name: 'Save', exact: true });
  }
  error(label: string): Locator {
    return fieldError(this.page, label);
  }
  get serverRejected(): Locator {
    return this.page.getByRole('alert').filter({ hasText: 'The server did not accept these settings.' });
  }
}

export class HouseholdDefaultsPage extends SettingsFormPage {
  constructor(page: Page) {
    super(page);
  }
  get path(): string {
    return 'settings/defaults';
  }
  get ready(): Locator {
    return this.shell.heading.filter({ hasText: 'Household defaults' });
  }
  get frost(): Locator {
    return this.page.getByRole('spinbutton', { name: 'Frost protection temperature' });
  }
  get boostTemp(): Locator {
    return this.page.getByRole('spinbutton', { name: 'Boost temperature' });
  }
  get boostDuration(): Locator {
    return this.page.getByRole('spinbutton', { name: 'Boost duration' });
  }
  get policy(): Locator {
    return this.page.getByRole('combobox', { name: 'Default override policy' });
  }
  get policyDuration(): Locator {
    return this.page.getByRole('spinbutton', { name: 'Duration', exact: true });
  }
  @step()
  async choosePolicy(option: string): Promise<void> {
    await chooseOption(this.page, this.policy, option);
  }
}

export class LeaseSettingsPage extends SettingsFormPage {
  constructor(page: Page) {
    super(page);
  }
  get path(): string {
    return 'settings/lease';
  }
  get ready(): Locator {
    return this.shell.heading.filter({ hasText: 'Tado manual-control timer' });
  }
  get mode(): Locator {
    return this.page.getByRole('combobox', { name: 'How Heatwise keeps control' });
  }
  field(label: string): Locator {
    return this.page.getByRole('spinbutton', { name: label });
  }
  @step()
  async chooseMode(option: string): Promise<void> {
    await chooseOption(this.page, this.mode, option);
  }
}

export class RoomSettingsPage extends SettingsFormPage {
  constructor(
    page: Page,
    readonly roomId: string,
    readonly roomName: string,
  ) {
    super(page);
  }
  get path(): string {
    return `settings/room/${this.roomId}`;
  }
  get ready(): Locator {
    return this.shell.heading.filter({ hasText: `${this.roomName} settings` });
  }
  get policy(): Locator {
    return this.page.getByRole('combobox', { name: 'When a room is changed by hand' });
  }
  get duration(): Locator {
    return this.page.getByRole('spinbutton', { name: 'Duration', exact: true });
  }
  get conflictBanner(): Locator {
    return this.page.getByRole('status').or(this.page.getByRole('alert')).filter({ hasText: 'This room was changed elsewhere.' });
  }
  get showLatest(): Locator {
    return this.page.getByRole('button', { name: 'Show latest' });
  }
  @step()
  async choosePolicy(option: string): Promise<void> {
    await chooseOption(this.page, this.policy, option);
  }
}
