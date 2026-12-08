/** S-02 Room detail (docs/05 § S-02). Minimal page object for the smoke journey; the S-02 package builds its own. */
import { type Locator, type Page } from '@playwright/test';
import { BasePage } from '../base.page';
import { step } from '../../support/step';

export class RoomPage extends BasePage {
  constructor(
    page: Page,
    readonly roomName: string,
  ) {
    super(page);
  }

  get path(): string {
    throw new Error('A room route needs the room id; reach the page through HomePage.openRoom()');
  }

  get ready(): Locator {
    return this.dial;
  }

  override async waitUntilReady(): Promise<this> {
    await super.waitUntilReady();
    return this;
  }

  get roomHeading(): Locator {
    return this.shell.heading.filter({ hasText: this.roomName });
  }

  /** The dial (role slider); its aria-valuetext is the target, e.g. "20.5 degrees". */
  get dial(): Locator {
    return this.page.getByRole('slider', { name: `${this.roomName} target temperature` });
  }

  get raiseButton(): Locator {
    return this.page.getByRole('button', { name: 'Raise the target temperature' });
  }

  get lowerButton(): Locator {
    return this.page.getByRole('button', { name: 'Lower the target temperature' });
  }

  /** Shown inside the dial while a command is in flight (IR-06). */
  get sendingIndicator(): Locator {
    return this.page.getByText('Applying...');
  }

  get resumeButton(): Locator {
    return this.page.getByRole('button', { name: 'Resume schedule' });
  }

  /** The dial's aria-valuetext for a target ("20.5 degrees", optionally followed by the status). */
  targetText(value: number): RegExp {
    return new RegExp(`^${value} degrees`);
  }

  /** One tap on + (0.5 °C step, IR-04); the command is sent 1 s after the last step (IR-03). */
  @step('Raise the target by one step')
  async raiseTarget(): Promise<void> {
    await this.raiseButton.click();
  }

  /**
   * One arrow-key step on the focused dial (IR-22, 0.5 °C, debounced like taps). The smoke journey uses
   * this instead of the +/- buttons because at 200 % text the arc overlaps them (see coverage/harness.md,
   * BUG-H-01), which is a layout bug to track, not a reason to skip the journey in that project.
   */
  @step('Raise the target by one keyboard step')
  async raiseTargetByKeyboard(): Promise<void> {
    await this.dial.focus();
    await this.page.keyboard.press('ArrowUp');
  }

  @step('Lower the target by one keyboard step')
  async lowerTargetByKeyboard(): Promise<void> {
    await this.dial.focus();
    await this.page.keyboard.press('ArrowDown');
  }

  @step('Lower the target by one step')
  async lowerTarget(): Promise<void> {
    await this.lowerButton.click();
  }
}
