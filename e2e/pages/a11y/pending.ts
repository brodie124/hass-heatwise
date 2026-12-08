/**
 * The pending state (IR-06, IR-23, IR-24) as a journey sees it: a command whose result is held by the WebSocket tap, so the
 * kit's `hwPending` style stays on screen until `release()`. Component object; owns no route.
 */
import { expect, type Locator, type Page } from '@playwright/test';
import { step } from '../../support/step';
import { HomeScreen } from '../home-room/home.page';
import { RoomScreen } from '../home-room/room.page';
import { installWsTap, type WsTap } from '../home-room/ws-tap';

export interface PendingView {
  tap: WsTap;
  /** The element that shows the pending state (`.hw-pending`, or the dial with `aria-busy`). */
  host: Locator;
}

export class PendingScenes {
  constructor(readonly page: Page) {}

  /** Home: the Home | Off control while "Off" is being sent. */
  @step('Hold the global mode command and press Off')
  async modeControl(): Promise<PendingView> {
    const tap = await installWsTap(this.page, { hold: ['heatwise/mode/set'] });
    const home = await new HomeScreen(this.page).goto();
    await expect(home.roomTiles).toHaveCount(3);
    await home.chooseMode('Off');
    const host = home.modeControlHost;
    await expect(host).toHaveClass(/hw-pending/);
    return { tap, host };
  }

  /** Room detail: the dial while a new target is being sent ("Applying..." under the numeral, `aria-busy`). */
  @step('Hold the override command and raise the target')
  async dial(roomName: string, roomId: string): Promise<PendingView & { room: RoomScreen }> {
    const tap = await installWsTap(this.page, { hold: ['heatwise/rooms/override/set'] });
    const room = await new RoomScreen(this.page, roomName, roomId).goto();
    await room.raiseButton.click();
    const host = room.dial;
    await expect(host).toHaveAttribute('aria-busy', 'true', { timeout: 10_000 });
    await expect(room.applyingIndicator).toBeVisible();
    return { tap, host, room };
  }
}
