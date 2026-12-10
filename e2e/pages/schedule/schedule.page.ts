/**
 * S-03 Schedule editor (docs/05 § S-03): week overview, day editor, block sheet, copy sheet, dialogs.
 * Handles are roles and the externalised English strings (frontend/src/app/core/strings/en/schedule.ts).
 */
import { expect, type Locator, type Page } from '@playwright/test';
import { BasePage } from '../base.page';
import { step } from '../../support/step';

export type DayKey = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

export const DAY_NAMES: Record<DayKey, string> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
};

/** "HH:MM" of minutes since midnight (24:00 for the end of the day), as the 24-hour en-GB UI prints it. */
export function clock(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  return `${String(hours).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** The block sheet (bottom sheet), opened by tapping a block or its row. */
export class BlockSheet {
  constructor(readonly page: Page) {}

  get root(): Locator {
    return this.page.getByRole('dialog', { name: /^Block \d/ });
  }

  get heading(): Locator {
    return this.root.getByRole('heading', { level: 2 });
  }

  get temperatureMode(): Locator {
    return this.root.getByRole('radio', { name: 'Temperature' });
  }

  get offMode(): Locator {
    return this.root.getByRole('radio', { name: 'Off' });
  }

  get raise(): Locator {
    return this.root.getByRole('button', { name: 'Raise by 0.5' });
  }

  get lower(): Locator {
    return this.root.getByRole('button', { name: 'Lower by 0.5' });
  }

  /** The target as the stepper prints it ("21 °C"), or "Off". */
  get targetText(): Locator {
    return this.root.locator('hw-stepper .target, p.target');
  }

  get startSelect(): Locator {
    return this.root.getByRole('combobox', { name: 'Start' });
  }

  get endSelect(): Locator {
    return this.root.getByRole('combobox', { name: 'End' });
  }

  /** The quiet "More options" disclosure (collapsed by default); absent for Off blocks. */
  get moreOptions(): Locator {
    return this.root.getByRole('button', { name: 'More options' });
  }

  /** The "Only when someone's home" switch inside the expanded disclosure (on = respect presence, the default). */
  get respectPresenceToggle(): Locator {
    return this.root.getByRole('switch', { name: /Only when someone's home/ });
  }

  /** The "Ignores presence" chip beside "More options"; visible even while collapsed. */
  get ignoresPresenceChip(): Locator {
    return this.root.getByText('Ignores presence', { exact: true });
  }

  /** Expands the disclosure if it is collapsed. */
  async openMoreOptions(): Promise<void> {
    if ((await this.moreOptions.getAttribute('aria-expanded')) !== 'true') await this.moreOptions.click();
    await expect(this.respectPresenceToggle).toBeVisible();
  }

  /** Opens the split screen of the sheet ("Split this block…"); absent when the day is full. */
  get openSplitButton(): Locator {
    return this.root.getByRole('button', { name: 'Split this block…' });
  }

  /** Switches the sheet to the split screen, where the "Split at" select and the Split button live. */
  async openSplit(): Promise<void> {
    await this.openSplitButton.click();
    await expect(this.splitSelect).toBeVisible();
  }

  /** Returns from the split screen to the block screen. */
  async closeSplit(): Promise<void> {
    await this.root.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(this.openSplitButton).toBeVisible();
  }

  get splitSelect(): Locator {
    return this.root.getByRole('combobox', { name: 'Split at' });
  }

  get splitButton(): Locator {
    return this.root.getByRole('button', { name: 'Split', exact: true });
  }

  get mergePrevious(): Locator {
    return this.root.getByRole('button', { name: 'Merge with previous' });
  }

  get mergeNext(): Locator {
    return this.root.getByRole('button', { name: 'Merge with next' });
  }

  get deleteButton(): Locator {
    return this.root.getByRole('button', { name: 'Delete block' });
  }

  get doneButton(): Locator {
    return this.root.getByRole('button', { name: 'Done' });
  }

  /** The bounding box of the control box of a select (its combobox button). */
  async chooseOption(select: Locator, optionName: string): Promise<void> {
    await select.click();
    await this.page.getByRole('option', { name: optionName, exact: true }).click();
  }
}

/** The "Copy to…" sheet. */
export class CopySheet {
  constructor(readonly page: Page) {}

  get root(): Locator {
    return this.page.getByRole('dialog', { name: /^Copy .+ to…$/ });
  }

  get weekdays(): Locator {
    return this.root.getByRole('button', { name: 'Weekdays' });
  }

  get weekend(): Locator {
    return this.root.getByRole('button', { name: 'Weekend' });
  }

  get allDays(): Locator {
    return this.root.getByRole('button', { name: 'All days' });
  }

  day(day: DayKey): Locator {
    return this.root.getByRole('checkbox', { name: DAY_NAMES[day] });
  }

  get copyButton(): Locator {
    return this.root.getByRole('button', { name: 'Copy', exact: true });
  }
}

export class SchedulePage extends BasePage {
  readonly blockSheet: BlockSheet;
  readonly copySheet: CopySheet;

  constructor(
    page: Page,
    readonly roomId: string,
    readonly roomName: string,
  ) {
    super(page);
    this.blockSheet = new BlockSheet(page);
    this.copySheet = new CopySheet(page);
  }

  get path(): string {
    return `room/${this.roomId}/schedule`;
  }

  get ready(): Locator {
    return this.weekOverview.or(this.dayEditor);
  }

  /** Opens the week view, or the day editor for `?day=`. */
  async open(day?: DayKey): Promise<this> {
    await this.page.goto(`/heatwise/${this.path}${day === undefined ? '' : `?day=${day}`}`);
    return this.waitUntilReady();
  }

  // ---- header and toolbar ----

  get heading(): Locator {
    return this.shell.heading;
  }

  get subtitle(): Locator {
    return this.page.locator('hw-page-header .subtitle');
  }

  /** The full day name shown at the top of the day editor. */
  get dayTitle(): Locator {
    return this.page.locator('.day-title');
  }

  get saveButton(): Locator {
    return this.page.getByRole('button', { name: 'Save', exact: true });
  }

  get undoButton(): Locator {
    return this.page.getByRole('button', { name: 'Undo last change' });
  }

  get cancelButton(): Locator {
    return this.page.getByRole('button', { name: 'Cancel', exact: true });
  }

  get unsavedBadge(): Locator {
    return this.page.getByText('Unsaved changes', { exact: true });
  }

  get savedToast(): Locator {
    return this.shell.toast('Schedule saved');
  }

  // ---- week view ----

  get weekOverview(): Locator {
    return this.page.getByRole('region', { name: /^Weekly schedule/ });
  }

  dayStrip(day: DayKey): Locator {
    return this.weekOverview.getByRole('button', { name: new RegExp(`Open ${DAY_NAMES[day]}`) });
  }

  @step()
  async openDay(day: DayKey): Promise<void> {
    await this.dayStrip(day).click();
    await expect(this.dayEditorOf(day)).toBeVisible();
  }

  // ---- day editor ----

  get dayEditor(): Locator {
    return this.page.getByRole('region', { name: / schedule$/ });
  }

  dayEditorOf(day: DayKey): Locator {
    return this.page.getByRole('region', { name: `${DAY_NAMES[day]} schedule` });
  }

  get allDaysButton(): Locator {
    return this.page.getByRole('button', { name: 'All days', exact: true });
  }

  get copyToButton(): Locator {
    return this.page.getByRole('button', { name: 'Copy to…' });
  }

  /** The chip of a day in the day picker (a toggle button: aria-pressed marks the open day). */
  dayChip(day: DayKey): Locator {
    return this.page.getByRole('group', { name: 'Day', exact: true }).getByRole('button', { name: DAY_NAMES[day].slice(0, 3) });
  }

  get strip(): Locator {
    return this.page.locator('hw-boundary-strip');
  }

  get track(): Locator {
    return this.strip.locator('.track');
  }

  /** The boundary between block `n` and block `n + 1` (1-based), a slider. */
  handle(n: number): Locator {
    return this.strip.getByRole('slider', { name: `Boundary between block ${n} and block ${n + 1}` });
  }

  /**
   * The grip tab below the bar that is the pointer hit area of boundary `n`. The slider element itself has
   * `pointer-events: none` (so small blocks stay tappable); pointer drags must start on the tab.
   */
  handleGrip(n: number): Locator {
    return this.handle(n).locator('.tab');
  }

  get handles(): Locator {
    return this.strip.getByRole('slider');
  }

  /** The block button whose time range starts with "HH:MM to HH:MM". */
  block(from: string, to: string): Locator {
    // includeHidden: while a sheet is open the page behind it is aria-hidden, but the strip is still what the user sees.
    return this.strip.getByRole('button', { name: new RegExp(`^${from} to ${to},`), includeHidden: true });
  }

  get blocks(): Locator {
    return this.strip.locator('button.block');
  }

  /** The glyph on blocks that ignore presence (the strip's `.presence-icon`). */
  get presenceIndicators(): Locator {
    return this.strip.locator('.presence-icon');
  }

  /** The "Split at HH:MM" control under the strip. */
  get splitControl(): Locator {
    return this.strip.getByRole('button', { name: /^Split at \d|^A day can have at most/ });
  }

  /** The marker on the strip that shows where the split will go. */
  get splitMarker(): Locator {
    return this.strip.locator('.split-marker');
  }

  /** The time flag above the strip (a boundary being dragged/focused, or "Split at HH:MM"). */
  get readout(): Locator {
    return this.strip.locator('.readout');
  }

  /** The aria-valuetext of every boundary, in order. */
  async boundaryTimes(): Promise<string[]> {
    return this.handles.evaluateAll((nodes) => nodes.map((n) => n.getAttribute('aria-valuetext') ?? ''));
  }

  /** x position (page coordinates) of a time on the strip. */
  async xOf(minutes: number): Promise<number> {
    const box = await this.trackBox();
    return box.x + (box.width * minutes) / 1440;
  }

  async trackBox(): Promise<{ x: number; y: number; width: number; height: number }> {
    const box = await this.track.boundingBox();
    if (box === null) throw new Error('The strip is not laid out');
    return box;
  }

  /** Drags boundary `n` with the pointer to a time (it snaps to the 15-minute grid). */
  @step()
  async dragBoundary(n: number, minutes: number): Promise<void> {
    const grip = this.handleGrip(n);
    await grip.scrollIntoViewIfNeeded();
    const from = await grip.boundingBox();
    if (from === null) throw new Error(`Boundary ${n} is not visible`);
    const startX = from.x + from.width / 2;
    const y = from.y + from.height / 2;
    const targetX = await this.xOf(minutes);
    await this.page.mouse.move(startX, y);
    await this.page.mouse.down();
    const steps = 8;
    for (let i = 1; i <= steps; i++) await this.page.mouse.move(startX + ((targetX - startX) * i) / steps, y);
    await this.page.mouse.up();
  }

  /** Points at a time on the split control (hover), as a mouse user would. */
  async hoverSplitAt(minutes: number): Promise<void> {
    await this.splitControl.scrollIntoViewIfNeeded();
    const control = await this.splitControl.boundingBox();
    if (control === null) throw new Error('The split control is not visible');
    await this.page.mouse.move(await this.xOf(minutes), control.y + control.height / 2);
  }

  @step()
  async splitAt(minutes: number): Promise<void> {
    await this.hoverSplitAt(minutes);
    await this.page.mouse.down();
    await this.page.mouse.up();
  }

  /** The row of a block in the Blocks list under the strip (the route to a block too narrow to tap on the strip). */
  blockRow(from: string, to: string): Locator {
    return this.dayEditor.getByRole('button', { name: new RegExp(`^${from}–${to}`) });
  }

  /** Opens the block sheet of the block "from"-"to" through its row in the Blocks list and waits for it. */
  @step()
  async openBlock(from: string, to: string): Promise<BlockSheet> {
    await this.blockRow(from, to).click();
    await expect(this.blockSheet.root).toBeVisible();
    await this.settled(this.blockSheet.root);
    return this.blockSheet;
  }

  /** Same, by tapping the block on the strip (only possible where the block is wider than its two handle hit areas). */
  @step()
  async tapBlock(from: string, to: string): Promise<BlockSheet> {
    await this.block(from, to).click();
    await expect(this.blockSheet.root).toBeVisible();
    await this.settled(this.blockSheet.root);
    return this.blockSheet;
  }

  /** Waits for the toasts to time out (5 s): at 200 % text a toast can cover the controls under it. */
  async waitForToastsGone(): Promise<void> {
    // The pointer rests where the last click was, often under the new toast, and hovering pauses a toast's timer.
    await this.page.mouse.move(0, 0);
    await expect(this.page.locator('hw-toast-host .toast')).toHaveCount(0, { timeout: 15_000 });
  }

  /** Save: sends the whole schedule; the editor confirms and returns to the week view. */
  @step()
  async save(): Promise<void> {
    await this.saveButton.click();
    await expect(this.savedToast).toBeVisible();
    await expect(this.weekOverview).toBeVisible();
  }

  /** Waits until a sliding sheet stopped moving (its box is the same on two frames in a row). */
  async settled(locator: Locator): Promise<void> {
    let previous = '';
    await expect
      .poll(async () => {
        const now = JSON.stringify(await locator.boundingBox());
        const same = now === previous;
        previous = now;
        return same;
      })
      .toBe(true);
  }

  get violationRows(): Locator {
    return this.dayEditor.getByText(/block \d+: /);
  }

  // ---- banners and dialogs ----

  get invalidBanner(): Locator {
    return this.shell.banner('The schedule was not saved');
  }

  get conflictBanner(): Locator {
    return this.page.getByRole('status').or(this.page.getByRole('alert')).filter({ hasText: 'This schedule was changed elsewhere' });
  }

  get conflictDialog(): Locator {
    return this.page.getByRole('alertdialog', { name: 'This schedule was changed elsewhere' });
  }

  get discardDialog(): Locator {
    return this.page.getByRole('alertdialog', { name: 'Discard changes?' });
  }

  get readOnlyHint(): Locator {
    return this.page.getByText('View only: schedules can be edited by a Home Assistant administrator.').first();
  }

  /** Horizontal overflow of the document and of the schedule screen (IR-25 / issue 1). */
  async overflow(): Promise<{ page: number; offenders: string[] }> {
    return this.page.evaluate(() => {
      const root = document.documentElement;
      const width = root.clientWidth;
      const offenders: string[] = [];
      for (const el of Array.from(document.querySelectorAll('hw-schedule-page *'))) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && (rect.right > width + 0.5 || rect.left < -0.5)) {
          offenders.push(`${el.tagName.toLowerCase()}.${(el as HTMLElement).className}`.slice(0, 80));
        }
      }
      return { page: root.scrollWidth - root.clientWidth, offenders: offenders.slice(0, 8) };
    });
  }
}
