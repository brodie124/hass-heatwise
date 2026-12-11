/**
 * S-01 Home (docs/05 § S-01, redesign Home.html): large title, global mode control with its caption, "N rooms on
 * manual" with Resume all (from two manual rooms), one card per room (name, chips, current temperature, status line,
 * humidity, Resume schedule row).
 * The UI has no test ids: handles are roles, the externalised English strings (core/strings/en/home.ts) and the
 * card's own classes (`.card` with `data-heating`, `.current`, `.status`, `.lead`, `.chip`, `.stale`, `.resume`).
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
    return this.shell.heading.filter({ hasText: /^Home$/ });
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

  /** The 13 pt line under the control ("Set manually", "Automatic, follows who's home", ...). */
  get modeCaption(): Locator {
    return this.modeControlHost.locator('.caption-text');
  }

  /** "Use automatic" at the right of the caption row; present only while the caption says "Set manually" (IR-09). */
  get useAutomatic(): Locator {
    return this.page.getByRole('button', { name: 'Use automatic' });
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
    return this.page.locator('.resume-all');
  }

  // ---- tiles ----

  get roomList(): Locator {
    return this.page.getByRole('list', { name: 'Rooms' });
  }

  get roomTiles(): Locator {
    return this.roomList.getByRole('listitem');
  }

  /** The `hw-room-tile` element of a room. */
  tileHost(roomName: string): Locator {
    return this.roomList.locator('hw-room-tile').filter({ has: this.page.locator('.name', { hasText: new RegExp(`^${roomName}$`) }) });
  }

  /** The card surface inside the room tile (`data-heating` is "true" while the warm heating surface is shown). */
  tileCard(roomName: string): Locator {
    return this.tileHost(roomName).locator('.card');
  }

  /** The tile surface (a link): its accessible name is the one announcement per tile (IR-21). */
  tile(roomName: string): Locator {
    return this.tileHost(roomName).getByRole('link');
  }

  /** The large current temperature ("20.8°", or an en dash when unknown or unavailable). */
  readout(roomName: string): Locator {
    return this.tileHost(roomName).locator('.current');
  }

  readoutCurrent(roomName: string): Locator {
    return this.readout(roomName);
  }

  /** The status line ("Heating to 21.0° until 22:00", "Set to 21.0°", "Heating off", "Unavailable since 09:12", ...). */
  readoutTarget(roomName: string): Locator {
    return this.statusLine(roomName);
  }

  statusLine(roomName: string): Locator {
    return this.tileHost(roomName).locator('.status .text');
  }

  /** A chip in the name row by its label ("Manual", "Manual on device", "Found on device", "Manual in HA", "Boost", "Arriving", "Away"). */
  glyph(roomName: string, label: string): Locator {
    return this.tileHost(roomName).locator('.head hw-chip').filter({ hasText: new RegExp(`^\\s*${label}\\s*$`) });
  }

  /** The heating flame in the status line. */
  flame(roomName: string): Locator {
    return this.tileHost(roomName).locator('.status .flame');
  }

  /** Every Manual / Boost chip. */
  statusGlyphs(roomName: string): Locator {
    return this.tileHost(roomName).locator('.head hw-chip.manual');
  }

  /** The "Resume schedule" row of a manual room. */
  resumeSchedule(roomName: string): Locator {
    return this.tileHost(roomName).getByRole('button', { name: `Resume schedule for ${roomName}` });
  }

  /** Heating state of the card: the warm surface shows only while the room is heating (current below target). */
  @step()
  async expectTone(roomName: string, tone: TileTone): Promise<void> {
    await expect(this.tileCard(roomName)).toHaveAttribute('data-heating', tone === 'heat' ? 'true' : 'false');
  }

  /** The card surface. */
  tileSurface(roomName: string): Locator {
    return this.tileCard(roomName);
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
