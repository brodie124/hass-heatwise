/** S-06 Room management: list, prompts, editor, split (docs/05 § S-06). */
import { expect, type Locator, type Page } from '@playwright/test';
import { BasePage } from '../base.page';
import { step } from '../../support/step';
import { chooseOption, dialog, fieldError } from './controls';

export class RoomManagementPage extends BasePage {
  constructor(page: Page) {
    super(page);
  }
  get path(): string {
    return 'settings/rooms';
  }
  get ready(): Locator {
    return this.shell.heading.filter({ hasText: 'Manage rooms' });
  }
  get addRoom(): Locator {
    return this.page.getByRole('button', { name: 'Add room' });
  }
  get importFromAreas(): Locator {
    return this.page.getByRole('button', { name: 'Import from areas' });
  }
  get promptsRegion(): Locator {
    return this.page.getByRole('region', { name: /new thermostats? needs? a room/i });
  }
  /** The card of one prompt, found by its heading text. */
  prompt(title: string | RegExp): Locator {
    return this.promptsRegion.locator('hw-suggestion-card').filter({ has: this.page.getByRole('heading', { name: title }) });
  }
  get activeRegion(): Locator {
    return this.page.getByRole('region', { name: 'Rooms', exact: true });
  }
  get activeRooms(): Locator {
    return this.activeRegion.getByRole('listitem');
  }
  roomLink(name: string): Locator {
    return this.activeRegion.getByRole('link', { name: new RegExp(`^${name} `) });
  }
  get archivedRegion(): Locator {
    return this.page.getByRole('region', { name: 'Archived rooms' });
  }
  archivedRow(name: string): Locator {
    return this.archivedRegion.getByRole('listitem').filter({ hasText: name });
  }
  restoreButton(name: string): Locator {
    return this.page.getByRole('button', { name: `Restore ${name}` });
  }
  moveUp(name: string): Locator {
    return this.page.getByRole('button', { name: `Move ${name} up` });
  }
  moveDown(name: string): Locator {
    return this.page.getByRole('button', { name: `Move ${name} down` });
  }
  /** Names of the active rooms in list order. */
  async activeNames(): Promise<string[]> {
    const links = await this.activeRegion.getByRole('link').allInnerTexts();
    return links.map((t) => (t.split(/\r?\n/)[0] ?? '').trim());
  }
  @step()
  async openRoom(name: string): Promise<RoomEditorPage> {
    await this.roomLink(name).click();
    const editor = new RoomEditorPage(this.page);
    await editor.waitUntilReady();
    return editor;
  }
}

export class ImportAreasSheet {
  constructor(readonly page: Page) {}
  get root(): Locator {
    return this.page.getByRole('dialog').filter({ has: this.page.getByRole('heading', { name: 'Import from areas' }) });
  }
  row(area: string): Locator {
    return this.root.getByRole('checkbox', { name: new RegExp(`^${area}`) });
  }
  get rows(): Locator {
    return this.root.getByRole('checkbox');
  }
  get confirm(): Locator {
    return this.root.getByRole('button', { name: /^Create \d+ rooms?$/ });
  }
  get none(): Locator {
    return this.root.getByText('No Home Assistant areas with thermostats are waiting to become rooms.');
  }
}

export class ChooseRoomSheet {
  constructor(readonly page: Page) {}
  get root(): Locator {
    return this.page.getByRole('dialog').filter({ has: this.page.getByRole('heading', { name: 'Choose a room' }) });
  }
  get room(): Locator {
    return this.root.getByRole('combobox', { name: 'Room' });
  }
  get confirm(): Locator {
    return this.root.getByRole('button', { name: 'Add thermostat' });
  }
  @step()
  async pick(roomName: string): Promise<void> {
    await chooseOption(this.page, this.room, roomName);
    await this.confirm.click();
  }
}

/** The room editor (new and edit): the same screen with a different heading. */
export class RoomEditorPage extends BasePage {
  constructor(
    page: Page,
    private readonly _roomId: string | null = null,
  ) {
    super(page);
  }
  get path(): string {
    return this._roomId === null ? 'settings/rooms/new' : `settings/rooms/${this._roomId}`;
  }
  get ready(): Locator {
    return this.shell.heading.filter({ hasText: /^(New room|Edit room|Archived room)$/ });
  }
  get name(): Locator {
    return this.page.getByRole('textbox', { name: 'Name' });
  }
  get area(): Locator {
    return this.page.getByRole('combobox', { name: 'Home Assistant area' });
  }
  get enabled(): Locator {
    return this.page.getByRole('switch', { name: /^Room enabled/ });
  }
  get save(): Locator {
    return this.shell.main.getByRole('button', { name: 'Save', exact: true });
  }
  zone(name: string): Locator {
    return this.page.getByRole('group', { name: 'Thermostats' }).getByRole('checkbox', { name: new RegExp(`^${name}`) });
  }
  zoneProfile(zoneName: string): Locator {
    return this.page.getByRole('combobox', { name: `Hardware profile for ${zoneName}` });
  }
  get writeMode(): Locator {
    return this.page.getByRole('combobox', { name: 'Write to thermostats' });
  }
  @step()
  async chooseWriteMode(option: 'All' | 'Primary only'): Promise<void> {
    await chooseOption(this.page, this.writeMode, option);
  }
  get temperatureSensor(): Locator {
    return this.page.getByRole('combobox', { name: 'Temperature (display only)' });
  }
  get humiditySensor(): Locator {
    return this.page.getByRole('combobox', { name: 'Humidity' });
  }
  get splitButton(): Locator {
    return this.page.getByRole('button', { name: 'Split room' });
  }
  get deleteButton(): Locator {
    return this.page.getByRole('button', { name: 'Delete room' });
  }
  get restoreButton(): Locator {
    return this.page.getByRole('button', { name: 'Restore', exact: true });
  }
  error(label: string): Locator {
    return fieldError(this.page, label);
  }
  get conflictDialog(): Locator {
    return dialog(this.page).filter({ has: this.page.getByRole('heading', { name: 'This room was changed elsewhere' }) });
  }
  get deleteDialog(): Locator {
    return dialog(this.page).filter({ has: this.page.getByRole('heading', { name: /^Delete .+\?$/ }) });
  }
  @step()
  async chooseSensor(which: 'temperature' | 'humidity', option: string): Promise<void> {
    await chooseOption(this.page, which === 'temperature' ? this.temperatureSensor : this.humiditySensor, option);
  }
  @step()
  async chooseArea(option: string): Promise<void> {
    await chooseOption(this.page, this.area, option);
  }
  async expectZonesSelected(names: string[]): Promise<void> {
    const boxes = this.page.getByRole('group', { name: 'Thermostats' }).getByRole('checkbox', { checked: true });
    await expect(boxes).toHaveCount(names.length);
    for (const n of names) await expect(this.zone(n)).toBeChecked();
  }
}

export class SplitRoomPage extends BasePage {
  constructor(
    page: Page,
    private readonly _roomId: string,
  ) {
    super(page);
  }
  get path(): string {
    return `settings/rooms/${this._roomId}/split`;
  }
  get ready(): Locator {
    return this.shell.heading.filter({ hasText: 'Split room' });
  }
  get newName(): Locator {
    return this.page.getByRole('textbox', { name: 'Name of the new room' });
  }
  zone(name: string): Locator {
    return this.page.getByRole('list', { name: 'Thermostats to move' }).getByRole('checkbox', { name: new RegExp(`^${name}`) });
  }
  sensor(name: RegExp): Locator {
    return this.page.getByRole('list', { name: 'Sensors to move' }).getByRole('checkbox', { name });
  }
  get start(): Locator {
    return this.shell.main.getByRole('button', { name: 'Split room', exact: true });
  }
  error(label: string): Locator {
    return fieldError(this.page, label);
  }
  get confirmDialog(): Locator {
    return dialog(this.page).filter({ has: this.page.getByRole('heading', { name: 'Split room?' }) });
  }
}
