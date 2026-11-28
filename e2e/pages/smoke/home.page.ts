/** S-01 Home (docs/05 § S-01). Minimal page object for the smoke journey; the S-01 package builds its own. */
import { type Locator, type Page } from '@playwright/test';
import { BasePage } from '../base.page';
import { step } from '../../support/step';
import { RoomPage } from './room.page';

export class HomePage extends BasePage {
  constructor(page: Page) {
    super(page);
  }

  get path(): string {
    return '';
  }

  get ready(): Locator {
    return this.shell.heading.filter({ hasText: 'Heatwise' });
  }

  get roomList(): Locator {
    return this.page.getByRole('list', { name: 'Rooms' });
  }

  get roomTiles(): Locator {
    return this.roomList.getByRole('listitem');
  }

  /** The tile (a link) of a room; its accessible name starts with the room name. */
  roomTile(roomName: string): Locator {
    return this.roomList.getByRole('link', { name: new RegExp(`^${roomName}[ ,]`) });
  }

  @step()
  async openRoom(roomName: string): Promise<RoomPage> {
    await this.roomTile(roomName).click();
    return new RoomPage(this.page, roomName).waitUntilReady();
  }
}
