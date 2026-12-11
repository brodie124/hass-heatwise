/**
 * S-02 Room detail (docs/05 § S-02, redesign Room.html): the dial with − / + and the current reading, the status line,
 * "Keep this until" with its action sheet, Resume schedule, Boost / Stop boost and the Schedule row. Strings: core/strings/en/room.ts.
 */
import { expect, type Locator, type Page } from '@playwright/test';
import { BasePage } from '../base.page';
import { step } from '../../support/step';

export type EndChoice =
  | { type: 'until_next_block' }
  | { type: 'until_resumed' }
  | { type: 'fixed_duration'; minutes: number };

export class RoomScreen extends BasePage {
  constructor(
    page: Page,
    readonly roomName: string,
    readonly roomId: string,
  ) {
    super(page);
  }

  get path(): string {
    return `room/${this.roomId}`;
  }

  get ready(): Locator {
    return this.dial;
  }

  get heading(): Locator {
    return this.shell.heading.filter({ hasText: this.roomName });
  }

  // ---- dial ----

  /** The dial (role slider); aria-valuetext is "<value> degrees[, <status>]" or "Off[, <status>]". */
  get dial(): Locator {
    return this.page.getByRole('slider', { name: `${this.roomName} target temperature` });
  }

  /** The element that carries the dial's tone (`data-tone`) around the arc and the − / + buttons. */
  get dialTone(): Locator {
    return this.page.locator('hw-temperature-dial .wrap');
  }

  get raiseButton(): Locator {
    return this.page.getByRole('button', { name: 'Raise the target temperature' });
  }

  get lowerButton(): Locator {
    return this.page.getByRole('button', { name: 'Lower the target temperature' });
  }

  /** The dial's displayed number (e.g. "21.0°" or "Off"), a candidate while dragging. */
  get dialNumber(): Locator {
    return this.page.locator('hw-temperature-dial .number');
  }

  /** The value text without the status ("21 degrees" / "Off"). */
  async targetValueText(): Promise<string> {
    const text = (await this.dial.getAttribute('aria-valuetext')) ?? '';
    return text.split(', ')[0] ?? '';
  }

  /** The dial's target as a number, or 'off'. */
  async target(): Promise<number | 'off'> {
    const text = await this.targetValueText();
    if (text === 'Off') return 'off';
    const value = Number(/^(-?\d+(?:\.\d+)?) degrees$/.exec(text)?.[1]);
    if (Number.isNaN(value)) throw new Error(`cannot read the target from "${text}"`);
    return value;
  }

  /** Waits for the dial to show `value` (number of degrees or 'off'). */
  async expectTarget(value: number | 'off'): Promise<void> {
    await expect(this.dial).toHaveAttribute(
      'aria-valuetext',
      value === 'off' ? /^Off/ : new RegExp(`^${value} degrees`),
    );
  }

  // ---- pending ----

  /** The slider while a command is in flight: it carries `aria-busy` and `data-pending-tone` (IR-06). */
  get pendingDial(): Locator {
    return this.dial;
  }

  /** "Applying..." with a spinner above the numeral while a command is in flight (IR-06). */
  get applyingIndicator(): Locator {
    return this.page.locator('hw-temperature-dial .applying');
  }

  // ---- readings and status ----

  /** "21.6° now" in the dial's centre (class `stale` when the reading is old). */
  get currentTemperature(): Locator {
    return this.page.locator('hw-temperature-dial .now');
  }

  get humidity(): Locator {
    return this.page.locator('hw-temperature-dial hw-humidity');
  }

  /** The status line under the dial (Manual chip, then "Set to 22.0° until 22:00", "Boosting until 13:44", ...). */
  get status(): Locator {
    return this.page.locator('.status');
  }

  // ---- keep this until (IR-26) ----

  /** The "Keep this until" row (shown while the room is manual); its value is the current end. */
  get endChip(): Locator {
    return this.page.locator('hw-duration-picker').getByRole('button');
  }

  /** The action sheet opened by the row. */
  get endSheet(): Locator {
    return this.page.getByRole('dialog').filter({ has: this.page.getByRole('button', { name: 'Custom' }) });
  }

  // ---- actions ----

  get resumeButton(): Locator {
    return this.page.getByRole('button', { name: 'Resume schedule' });
  }

  /** The Boost button: "Boost for 30 min", or "Stop boost 28 min left" while a boost runs. */
  get boostButton(): Locator {
    return this.page.getByRole('button', { name: /^(Boost|Stop boost)/ });
  }

  get stopBoostButton(): Locator {
    return this.page.getByRole('button', { name: /^Stop boost/ });
  }

  get scheduleLink(): Locator {
    return this.page.getByRole('link', { name: /^Schedule/ });
  }

  // ---- interactions ----

  /** One keyboard key on the focused dial (IR-22); the command is sent 1 s after the last step (IR-03). */
  @step()
  async press(...keys: string[]): Promise<void> {
    await this.dial.focus();
    for (const key of keys) await this.page.keyboard.press(key);
  }

  /** Moves the dial to Off with the keyboard: Home (minimum) then one step below. */
  @step('Set the dial to Off with the keyboard')
  async setOffByKeyboard(): Promise<void> {
    await this.press('Home', 'ArrowDown');
  }

  /** Taps + `times` times as fast as possible (IR-03: one command 1 s after the last tap). */
  @step()
  async tapRaise(times: number): Promise<void> {
    for (let i = 0; i < times; i++) await this.raiseButton.click({ delay: 0 });
  }

  @step()
  async tapLower(times: number): Promise<void> {
    for (let i = 0; i < times; i++) await this.lowerButton.click({ delay: 0 });
  }

  /** Screen position on the arc for a fraction 0..1 of the 270° sweep (135° = start, lower left). */
  async pointOnArc(fraction: number): Promise<{ x: number; y: number }> {
    // Mouse coordinates are viewport coordinates: at 200 % text the dial sits below the fold, so bring it on screen first.
    await this.dial.scrollIntoViewIfNeeded();
    const box = await this.dial.boundingBox();
    if (box === null) throw new Error('the dial is not visible');
    const radius = box.width * 0.4;
    const degrees = 135 + 270 * fraction;
    const radians = (degrees * Math.PI) / 180;
    return {
      x: box.x + box.width / 2 + Math.cos(radians) * radius,
      y: box.y + box.height / 2 + Math.sin(radians) * radius,
    };
  }

  /**
   * Drags the dial to a fraction of the arc and returns before releasing, so the caller can assert that nothing
   * was sent yet (IR-02). Call {@link release} to commit.
   */
  @step()
  async dragTo(fraction: number): Promise<void> {
    const start = await this.pointOnArc(0.5);
    const end = await this.pointOnArc(fraction);
    await this.page.mouse.move(start.x, start.y);
    await this.page.mouse.down();
    await this.page.mouse.move((start.x + end.x) / 2, (start.y + end.y) / 2, { steps: 4 });
    await this.page.mouse.move(end.x, end.y, { steps: 4 });
  }

  @step()
  async release(): Promise<void> {
    await this.page.mouse.up();
  }

  @step()
  async resume(): Promise<void> {
    await this.resumeButton.click();
  }

  @step()
  async boost(): Promise<void> {
    await this.boostButton.click();
  }

  /** Opens "Keep this until" and applies a choice (IR-26); a fixed duration uses Custom and its − / + stepper. */
  @step()
  async chooseEnd(choice: EndChoice): Promise<void> {
    await this.endChip.click();
    const sheet = this.endSheet;
    await expect(sheet).toBeVisible();
    switch (choice.type) {
      case 'until_next_block':
        await sheet.getByRole('button', { name: /^Next schedule change/ }).click();
        break;
      case 'until_resumed':
        await sheet.getByRole('button', { name: /^I change it/ }).click();
        break;
      case 'fixed_duration':
        if (choice.minutes === 60) await sheet.getByRole('button', { name: /^For 1 hour/ }).click();
        else if (choice.minutes === 120) await sheet.getByRole('button', { name: /^For 2 hours/ }).click();
        else {
          await this.stepCustom(sheet, choice.minutes);
          await sheet.getByRole('button', { name: /^Custom/ }).click();
        }
        break;
    }
    await expect(sheet).toBeHidden();
  }

  /** Steps the Custom length from its start (2 h 30 min) to `minutes`: 5 min steps below 1 h, 15 min from 1 h. */
  private async stepCustom(sheet: Locator, minutes: number): Promise<void> {
    const step = (current: number, dir: 1 | -1): number => {
      const size = (dir > 0 ? current < 60 : current <= 60) ? 5 : 15;
      return Math.max(5, Math.min(720, current + dir * size));
    };
    let current = 150;
    const dir = minutes > current ? 1 : -1;
    while (current !== minutes) {
      const next = step(current, dir);
      if ((dir > 0 && next > minutes) || (dir < 0 && next < minutes) || next === current)
        throw new Error(`${minutes} min is not a Custom stop`);
      await sheet.getByRole('button', { name: dir > 0 ? 'Longer' : 'Shorter' }).click();
      current = next;
    }
  }
}
