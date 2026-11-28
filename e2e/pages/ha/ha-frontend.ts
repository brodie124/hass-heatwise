/**
 * Page objects for Home Assistant's OWN frontend (not Heatwise's UI). HA's UI has no test ids and lives in shadow DOM:
 * Playwright's role/text locators pierce it. Texts are HA's English UI strings and Heatwise's `translations/en.json`
 * (verified against HA 2026.11.2). Nothing here touches Heatwise's app.
 */
import { expect, type Locator, type Page } from '@playwright/test';
import { step } from '../../support/step';

/**
 * The scope of an open HA dialog. HA's dialog slots its header and footer (title, Submit) as light-DOM children of the
 * dialog element, so they are NOT descendants of the inner role=dialog node: scoping to role=dialog would hide them. The
 * texts and controls of HA dialogs used here are unique on their pages, so the page is the scope.
 */
function dialog(page: Page): Locator {
  return page.locator('body');
}

/** Settings -> Devices & services -> Integrations, and the Add-integration flow of Heatwise. */
export class IntegrationsPage {
  constructor(readonly page: Page) {}

  @step('Open Settings -> Devices & services')
  async open(): Promise<void> {
    await this.page.goto('/config/integrations/dashboard');
    await expect(this.page.getByRole('heading', { name: 'Integrations', level: 1 })).toBeVisible();
  }

  get addIntegrationButton(): Locator {
    return this.page.getByRole('button', { name: 'Add integration' });
  }

  get dialog(): Locator {
    return dialog(this.page);
  }

  /** The configured-integration card. */
  heatwiseCard(): Locator {
    return this.page.getByRole('link', { name: /^Heatwise \d+ services?/ });
  }

  /** Add integration -> search "Heatwise" -> pick it. Leaves the "Set up Heatwise" dialog open (step `user`). */
  @step('Add integration -> Heatwise')
  async startHeatwiseFlow(): Promise<void> {
    await this.addIntegrationButton.click();
    await this.page.getByPlaceholder('Search for a brand name').fill('Heatwise');
    await this.page.getByRole('button', { name: 'Heatwise', exact: true }).click();
  }

  get setupTitle(): Locator {
    return this.dialog.getByText('Set up Heatwise');
  }

  get submit(): Locator {
    return this.dialog.getByRole('button', { name: 'Submit' });
  }

  /** The checkbox of one suggested room in the `import_areas` step, by area name. */
  areaOption(area: string): Locator {
    return this.dialog.getByRole('checkbox', { name: new RegExp(`^${area} –`) });
  }

  /** The last dialog of a successful flow ("Name and assign": device names and areas), closed with Finish. */
  get finish(): Locator {
    return this.dialog.getByRole('button', { name: 'Finish' });
  }

  @step('Deselect a suggested area')
  async deselectArea(area: string): Promise<void> {
    // The native input sits under HA's check icon (it intercepts the pointer), the icon is part of the same label.
    await this.areaOption(area).click({ force: true });
    await expect(this.areaOption(area)).not.toBeChecked();
  }

  /** Submit the area step and finish the flow: the entry exists once the naming dialog is shown. */
  @step('Finish the flow')
  async finishFlow(): Promise<void> {
    await expect(this.finish).toBeVisible();
    await this.finish.click();
    await expect(this.finish).toHaveCount(0);
  }
}

/** Settings -> Repairs and the repair dialogs. */
export class RepairsPage {
  constructor(readonly page: Page) {}

  @step('Open Settings -> Repairs')
  async open(): Promise<void> {
    await this.page.goto('/config/repairs');
    await expect(this.page.getByRole('heading', { name: /repair/i, level: 2 })).toBeVisible();
  }

  get list(): Locator {
    return this.page.getByRole('list', { name: 'Repairs' });
  }

  /** A row of the repairs list, by its title text. */
  issue(title: string | RegExp): Locator {
    return this.list.getByRole('button', { name: title });
  }

  /** The open repair dialog: its text is light DOM of the ha-dialog (scoping by role=dialog would miss it). */
  get dialog(): Locator {
    return this.page.locator('ha-dialog[open]').last();
  }

  @step('Open a repair')
  async openIssue(title: string | RegExp): Promise<void> {
    await this.issue(title).click();
    // The ha-dialog host has no box of its own (its content is slotted), so it counts as attached, not visible.
    await expect(this.dialog).toBeAttached();
  }

  /** A button / menu choice of the open repair dialog. */
  choice(name: string | RegExp): Locator {
    return this.dialog.getByText(name, { exact: typeof name === 'string' });
  }
}

/** Heatwise's sidebar entry and the link-only panel it opens (FR-509). */
export class PanelPage {
  constructor(readonly page: Page) {}

  get sidebarEntry(): Locator {
    return this.page.locator('a[href="/heatwise-panel"]');
  }

  /** On a narrow screen HA hides the sidebar behind the "Sidebar toggle" button; open it so the entry can be seen. */
  @step('Open the sidebar if it is collapsed')
  async revealSidebar(): Promise<void> {
    if (await this.sidebarEntry.isVisible()) return;
    await this.page.getByRole('button', { name: 'Sidebar toggle' }).click();
  }

  @step('Open the Heatwise panel')
  async open(): Promise<void> {
    await this.page.goto('/heatwise-panel');
  }

  get heading(): Locator {
    return this.page.getByRole('heading', { name: 'Heatwise', level: 1 });
  }

  get explanation(): Locator {
    return this.page.getByText('Heatwise opens in its own tab.');
  }

  get openLink(): Locator {
    return this.page.getByRole('link', { name: 'Open Heatwise' });
  }
}

/** The HA "more-info" dialog of an entity (opened through `?more-info-entity-id=`). */
export class MoreInfoDialog {
  constructor(readonly page: Page) {}

  @step('Open the more-info dialog of an entity')
  async open(entityId: string): Promise<void> {
    await this.page.goto(`/?more-info-entity-id=${entityId}`);
    // The first load of HA's frontend in a fresh browser takes a while; a real dialog node is the signal.
    await expect(this.page.getByRole('dialog')).toBeVisible({ timeout: 45_000 });
  }

  get dialog(): Locator {
    return dialog(this.page);
  }

  get increase(): Locator {
    return this.dialog.getByRole('button', { name: 'Increase temperature' });
  }

  get decrease(): Locator {
    return this.dialog.getByRole('button', { name: 'Decrease temperature' });
  }

  /** Mode / Preset / select dropdown: a button named after the row ("Mode Auto"), choices are menu items. */
  @step('Choose a value in a more-info dropdown')
  async choose(row: 'Mode' | 'Preset', value: string): Promise<void> {
    await this.page.getByRole('button', { name: new RegExp(`^${row} `) }).click();
    // On a narrow screen the menu animates in and re-renders while it opens ("element is not stable" / detached): dispatch the
    // click on the item once it exists instead of waiting for a stable box.
    const item = this.page.getByRole('menuitem', { name: value, exact: true });
    await expect(item).toBeAttached();
    await item.dispatchEvent('click');
  }

  get targetSlider(): Locator {
    return this.dialog.getByRole('slider', { name: 'Target temperature' });
  }
}
