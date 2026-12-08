/**
 * Navigation helpers for the "before" evidence run (e2e/evidence/before.spec.ts): one small page object
 * per screen group, enough to reach each screen the way a user does.
 */
import { type Locator, type Page } from '@playwright/test';
import { BasePage } from '../base.page';
import { HomePage } from '../smoke/home.page';
import { step } from '../../support/step';

/** Any route below /heatwise/ whose readiness is "a heading named `heading` is visible" (not every screen has an h1, see coverage/harness.md BUG-H-02). */
export class RoutePage extends BasePage {
  constructor(
    page: Page,
    private readonly _path: string,
    private readonly _heading: string | RegExp,
  ) {
    super(page);
  }

  get path(): string {
    return this._path;
  }

  get ready(): Locator {
    return this.shell.main.getByRole('heading', { name: this._heading });
  }
}

/** S-03 schedule editor reached from a room (week overview -> day editor -> block sheet). */
export class SchedulePage extends BasePage {
  constructor(
    page: Page,
    readonly roomName: string,
  ) {
    super(page);
  }

  get path(): string {
    throw new Error('The schedule route needs the room id; reach it through RoomNavigation.openSchedule()');
  }

  get ready(): Locator {
    // Heading is the room name with a "Schedule" subtitle line below it (the room detail has the same heading, not the subtitle).
    return this.page
      .locator('hw-page-header')
      .filter({ has: this.page.locator('h1', { hasText: this.roomName }) })
      .locator('.subtitle', { hasText: /^Schedule$/ });
  }

  get weekOverview(): Locator {
    return this.page.getByRole('region', { name: /^Weekly schedule/ });
  }

  dayStrip(day: string): Locator {
    return this.page.getByRole('button', { name: new RegExp(`Open ${day}`) });
  }

  /** The day editor region ("Monday schedule"); the day picker is a group of chips since the Issue 1 fix (it was a radio group). */
  get dayEditor(): Locator {
    return this.page.getByRole('region', { name: / schedule$/ });
  }

  /** The block buttons of the day editor's "Blocks" list (names like "06:30–22:30 20°"; en-GB or en-US times). */
  get blockButtons(): Locator {
    return this.dayEditor.getByRole('button', { name: /\d.*–.*\d/ });
  }

  get blockSheet(): Locator {
    return this.page.getByRole('dialog', { name: /^Block / });
  }

  @step()
  async openDay(day: string): Promise<void> {
    await this.dayStrip(day).click();
    await this.dayEditor.waitFor();
  }

  @step()
  async openBlock(index: number): Promise<void> {
    await this.blockButtons.nth(index).click();
    await this.blockSheet.waitFor();
  }
}

export class RoomNavigation {
  constructor(private readonly _page: Page) {}

  /** Home -> room detail -> its schedule link. */
  @step()
  async openSchedule(roomName: string): Promise<SchedulePage> {
    const home = await new HomePage(this._page).goto();
    const room = await home.openRoom(roomName);
    await room.page.getByRole('link', { name: 'Schedule' }).click();
    return new SchedulePage(this._page, roomName).waitUntilReady();
  }
}
