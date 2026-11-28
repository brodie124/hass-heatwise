/**
 * S-01 Home (docs/05 § S-01): global mode control, "Resume all" row, one tile per room.
 * The UI has no test ids: handles are roles, the externalised English strings (core/strings/en/home.ts) and the
 * kit's own state attributes (`data-tone` on the tile surface, `hw-pending` / `data-pending-tone` / `aria-busy`
 * from the pending directive), which are the observable contract of the tint and the pending style.
 */
import { expect, type Locator, type Page } from '@playwright/test';
import { BasePage } from '../base.page';
import { step } from '../../support/step';

export type TileTone = 'neutral' | 'heat' | 'cool' | 'comfort' | 'off' | 'manual' | 'alert' | 'stale';

export class HomeScreen extends BasePage {
  constructor(page: Page) {
    super(page);
  }

  get path(): string {
    return '';
  }

  get ready(): Locator {
    return this.shell.heading.filter({ hasText: 'Heatwise' });
  }

  // ---- global mode ----

  get modeControl(): Locator {
    return this.page.getByRole('radiogroup', { name: 'Heating mode' });
  }

  modeOption(mode: 'Home' | 'Off'): Locator {
    return this.modeControl.getByRole('radio', { name: mode });
  }

  /** The control element itself (the kit pending directive sits on `hw-segmented-control`). */
  get modeControlHost(): Locator {
    return this.page.locator('hw-segmented-control').first();
  }

  /** "Heating off" toast with its Undo (IR-10). */
  get heatingOffToast(): Locator {
    return this.shell.toast('Heating off');
  }

  get undoButton(): Locator {
    return this.heatingOffToast.getByRole('button', { name: 'Undo' });
  }

  // ---- Resume all ----

  get resumeAll(): Locator {
    return this.page.getByRole('button', { name: /Resume all/ });
  }

  get resumeAllHost(): Locator {
    return this.page.locator('hw-list-row').filter({ hasText: 'Resume all' });
  }

  // ---- tiles ----

  get roomList(): Locator {
    return this.page.getByRole('list', { name: 'Rooms' });
  }

  get roomTiles(): Locator {
    return this.roomList.getByRole('listitem');
  }

  /** The `hw-room-tile` element of a room (carries the kit's pending state). */
  tileHost(roomName: string): Locator {
    return this.roomList.locator('hw-room-tile').filter({ has: this.page.locator('.name', { hasText: new RegExp(`^${roomName}$`) }) });
  }

  /** The kit tile (`hw-tile`) inside the room tile: it carries the pending state (`hw-pending`, `data-pending-tone`). */
  tileCard(roomName: string): Locator {
    return this.tileHost(roomName).locator('hw-tile');
  }

  /** The tile surface (a link): its accessible name is the one announcement per tile (IR-21). */
  tile(roomName: string): Locator {
    return this.tileHost(roomName).getByRole('link');
  }

  /** The inline readout (current large, target smaller and bold on one baseline). */
  readout(roomName: string): Locator {
    return this.tileHost(roomName).locator('hw-temperature-readout');
  }

  readoutCurrent(roomName: string): Locator {
    return this.readout(roomName).locator('.current');
  }

  readoutTarget(roomName: string): Locator {
    return this.readout(roomName).locator('.target');
  }

  /** The status glyph of a tile by its accessible label ("Manual", "Boost", "Thermostat not responding", ...). */
  glyph(roomName: string, label: string): Locator {
    return this.tileHost(roomName).getByRole('img', { name: label, exact: true });
  }

  /** The heating flame (accessible label "heating", IR-21). */
  flame(roomName: string): Locator {
    return this.glyph(roomName, 'heating');
  }

  /** Every status glyph except the flame. */
  statusGlyphs(roomName: string): Locator {
    return this.tileHost(roomName).locator('.glyph');
  }

  @step()
  async expectTone(roomName: string, tone: TileTone): Promise<void> {
    await expect(this.tileSurface(roomName)).toHaveAttribute('data-tone', tone);
  }

  /** The tinted card inside `hw-tile`. */
  tileSurface(roomName: string): Locator {
    return this.tileHost(roomName).locator('.tile');
  }

  @step()
  async openRoom(roomName: string): Promise<void> {
    await this.tile(roomName).click();
  }

  @step()
  async chooseMode(mode: 'Home' | 'Off'): Promise<void> {
    await this.modeOption(mode).click();
  }
}
