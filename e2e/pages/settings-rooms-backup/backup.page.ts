/** S-09 Export and import (docs/05 § S-09, docs/10 § JSON export format). */
import { type Locator, type Page } from '@playwright/test';
import { BasePage } from '../base.page';
import { step } from '../../support/step';
import { chooseOption, dialog } from './controls';

export class BackupPage extends BasePage {
  constructor(page: Page) {
    super(page);
  }
  get path(): string {
    return 'settings/backup';
  }
  get ready(): Locator {
    return this.shell.heading.filter({ hasText: 'Backup' });
  }
  get includeArchived(): Locator {
    return this.page.getByRole('switch', { name: /^Include archived rooms/ });
  }
  get download(): Locator {
    return this.page.getByRole('button', { name: 'Download backup' });
  }
  get excludedItems(): Locator {
    return this.page.getByRole('heading', { name: 'What is not in the file' }).locator('xpath=following-sibling::ul[1]/li');
  }
  get chooseFile(): Locator {
    return this.page.getByRole('button', { name: /^Choose (another )?file…$/ });
  }
  get previewButton(): Locator {
    return this.page.getByRole('button', { name: 'Preview', exact: true });
  }
  get mode(): Locator {
    return this.page.getByRole('combobox', { name: 'How to restore' });
  }
  @step()
  async chooseMode(name: 'Replace everything' | 'Merge'): Promise<void> {
    await chooseOption(this.page, this.mode, name);
  }
  /** The error banner of a rejected file. */
  get problem(): Locator {
    return this.page.getByRole('alert');
  }
  get warnings(): Locator {
    return this.page.getByRole('status').or(this.page.getByRole('alert')).filter({ hasText: 'Warnings' });
  }
  /** The summary value (<dd>) of a label such as "Rooms added". */
  summary(label: string): Locator {
    return this.page.locator('dt', { hasText: label }).locator('xpath=following-sibling::dd[1]');
  }
  remap(labelPart: string | RegExp): Locator {
    return this.page.getByRole('combobox', { name: labelPart });
  }
  get confirmReplace(): Locator {
    return this.page.getByRole('button', { name: 'Replace rooms and schedules' });
  }
  get confirmMerge(): Locator {
    return this.page.getByRole('button', { name: 'Merge into Heatwise' });
  }
  get cancelImport(): Locator {
    return this.page.getByRole('button', { name: 'Cancel', exact: true });
  }
  get confirmDialog(): Locator {
    return dialog(this.page).filter({ has: this.page.getByRole('heading', { name: 'Replace rooms and schedules?' }) });
  }
  get done(): Locator {
    return this.page.getByRole('button', { name: 'Done' });
  }
  get resultBanner(): Locator {
    return this.page.getByRole('status').or(this.page.getByRole('alert')).filter({ hasText: 'The file was restored.' });
  }

  /** Chooses a file through the hidden input behind the kit file button. */
  @step()
  async pickFile(name: string, content: string | Buffer, mimeType = 'application/json'): Promise<void> {
    const chooser = this.page.waitForEvent('filechooser');
    await this.chooseFile.click();
    await (await chooser).setFiles({ name, mimeType, buffer: Buffer.isBuffer(content) ? content : Buffer.from(content) });
  }
  @step()
  async chooseRemap(labelPart: string | RegExp, option: string | RegExp): Promise<void> {
    await chooseOption(this.page, this.remap(labelPart), option);
  }
}
