/** S-01 Home as far as presence is concerned: the Home | Away | Off control, its caption and the per-tile note. */
import { type Locator, type Page } from '@playwright/test';
import { HomeScreen } from '../home-room/home.page';
import { step } from '../../support/step';

export class PresenceHomeScreen extends HomeScreen {
  constructor(page: Page) {
    super(page);
  }
  mode(mode: 'Home' | 'Away' | 'Off'): Locator {
    return this.modeControl.getByRole('radio', { name: mode });
  }
  /** One-line reason under the control ("Everyone's away", "Set manually", ...). */
  get caption(): Locator {
    return this.page.locator('hw-segmented-control .caption-text');
  }
  /** The "Away" / "Arriving" chip in a room tile's header row. */
  presenceNote(roomName: string): Locator {
    return this.tileHost(roomName).locator('.head .presence');
  }
  @step()
  async chooseAway(): Promise<void> {
    await this.mode('Away').click();
  }
}
