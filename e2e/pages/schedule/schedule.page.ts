/**
 * S-03 Schedule editor (docs/05 § S-03, redesign v1.1): Repeat, day/group picker, 24-hour bar, periods list, week
 * overview, period sheet, copy sheet, dialogs.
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

export type RepeatKind = 'all' | 'split' | 'each';

const REPEAT_LABELS: Record<RepeatKind, string> = {
  all: 'Same every day',
  split: 'Weekdays & weekend',
  each: 'Different each day',
};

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

  /** The 24-hour bar is on screen (the screen is loaded). */
  get ready(): Locator {
    return this.strip;
  }

  /** Opens the screen; `day` (`?day=`) picks the day or group shown first. */
  async open(day?: DayKey): Promise<this> {
    await this.page.goto(`/heatwise/${this.path}${day === undefined ? '' : `?day=${day}`}`);
    return this.waitUntilReady();
  }

  // ---- nav bar, title and subtitle ----

  /** The large title ("Schedule"). */
  get heading(): Locator {
    return this.shell.heading;
  }

  /** Room name / "Unsaved changes" / "Schedule saved". */
  get subtitle(): Locator {
    return this.page.locator('hw-schedule-page .subtitle');
  }

  /** The nav bar's back link or button ("Back to <room name>"). */
  get backButton(): Locator {
    return this.page.locator('hw-nav-bar .back');
  }

  /** Back with unsaved changes opens the Discard alert (there is no separate Cancel button any more). */
  get cancelButton(): Locator {
    return this.backButton;
  }

  get saveButton(): Locator {
    return this.page.getByRole('button', { name: 'Save', exact: true });
  }

  get undoButton(): Locator {
    return this.page.getByRole('button', { name: 'Undo last change' });
  }

  get unsavedBadge(): Locator {
    return this.page.getByText('Unsaved changes', { exact: true });
  }

  /** Saving is confirmed by the subtitle now; there is no toast. */
  get savedToast(): Locator {
    return this.page.getByText('Schedule saved', { exact: true });
  }

  // ---- Repeat and day / group picker ----

  get repeatRow(): Locator {
    return this.page.getByRole('button', { name: /^Repeat/ });
  }

  /** The Repeat popover: pick one of the three options. Repeat is view-only (never dirty). */
  @step()
  async chooseRepeat(kind: RepeatKind): Promise<void> {
    await this.repeatRow.click();
    await this.page.getByRole('menuitemradio', { name: new RegExp(`^${REPEAT_LABELS[kind]}`) }).click();
  }

  /** The chip of a day in the Each day picker (a toggle button: aria-pressed marks the open day). */
  dayChip(day: DayKey): Locator {
    return this.page
      .getByRole('group', { name: 'Day', exact: true })
      .getByRole('button', { name: new RegExp(`^${DAY_NAMES[day]}`) });
  }

  /** The "Weekdays" / "Weekend" segment of the Weekdays & weekend picker. */
  get weekdaysSegment(): Locator {
    return this.page.getByRole('radio', { name: /^Weekdays/ });
  }

  get weekendSegment(): Locator {
    return this.page.getByRole('radio', { name: /^Weekend/ });
  }

  /** The title of the periods list: "Monday", "Weekdays", "Weekend" or "Every day". */
  get dayTitle(): Locator {
    return this.page.locator('hw-schedule-page hw-list-group .header');
  }

  // ---- week overview ("This week") ----

  get weekOverview(): Locator {
    return this.page.locator('hw-week-overview');
  }

  /** The row of a day in "This week" (its name starts with the full day name). */
  weekRow(day: DayKey): Locator {
    return this.weekOverview.getByRole('button', { name: new RegExp(`^${DAY_NAMES[day]},`) });
  }

  dayStrip(day: DayKey): Locator {
    return this.weekRow(day);
  }

  /** Opens a day (or its Repeat group) from "This week". */
  @step()
  async openDay(day: DayKey): Promise<void> {
    await this.weekRow(day).click();
    await expect(this.dayEditor).toBeVisible();
  }

  // ---- day editor: 24-hour bar and periods list ----

  get dayEditor(): Locator {
    return this.strip;
  }

  /** The editor shows `day` (Each day: its title is the day name). */
  dayEditorOf(day: DayKey): Locator {
    return this.page.locator('hw-schedule-page hw-list-group .header', { hasText: DAY_NAMES[day] });
  }

  get allDaysButton(): Locator {
    // Gone with the redesign (no week/day views); kept so older page-object users compile.
    return this.page.getByRole('button', { name: 'All days', exact: true });
  }

  /** "Copy Monday to other days" (Each day only). */
  get copyToButton(): Locator {
    return this.page.getByRole('button', { name: /^Copy .+ to other days$/ });
  }

  get addPeriodButton(): Locator {
    return this.page.getByRole('button', { name: 'Add heating period' });
  }

  get strip(): Locator {
    return this.page.locator('hw-day-bar');
  }

  get track(): Locator {
    return this.strip.locator('.track');
  }

  /** The two drag handles of the selected period: sliders "Start time" and "End time". */
  get handles(): Locator {
    return this.strip.getByRole('slider');
  }

  /** Handle `n` (1 = start, 2 = end) of the selected period. */
  handle(n: number): Locator {
    return this.handles.nth(n - 1);
  }

  handleGrip(n: number): Locator {
    return this.handle(n);
  }

  /** The bar segment of the period "from"-"to" (tapping it selects the period). */
  block(from: string, to: string): Locator {
    // includeHidden: while a sheet is open the page behind it is aria-hidden, but the bar is still what the user sees.
    return this.strip.getByRole('button', { name: new RegExp(`^${from} to ${to},`), includeHidden: true });
  }

  get blocks(): Locator {
    return this.strip.locator('button.segment');
  }

  /** An empty part of the bar (gap) that adds a period when tapped. */
  get gaps(): Locator {
    return this.strip.locator('button.gap');
  }

  /** The "When home" marker on list rows of periods that only heat when someone is home. */
  get presenceIndicators(): Locator {
    return this.page.locator('hw-period-list .home');
  }

  /** The caption under the bar: the hint, or the selected range with "Edit period". */
  get barCaption(): Locator {
    return this.page.locator('.bar-caption');
  }

  get editPeriodButton(): Locator {
    return this.page.getByRole('button', { name: 'Edit period' });
  }

  /** The footer of the periods list ("Heating is off outside these times, ..."). */
  get listFooter(): Locator {
    return this.page.locator('hw-schedule-page hw-list-group .footer');
  }

  // Removed with the redesign: splitting happens in the period sheet. The locators stay so old specs compile.
  get splitControl(): Locator {
    return this.strip.getByRole('button', { name: /^Split at \d/ });
  }

  get splitMarker(): Locator {
    return this.strip.locator('.split-marker');
  }

  get readout(): Locator {
    return this.strip.locator('.readout');
  }

  /** Removed with the redesign (no split control on the bar): kept so older specs compile; wave 3 rewrites them. */
  async hoverSplitAt(minutes: number): Promise<void> {
    await this.page.mouse.move(await this.xOf(minutes), (await this.trackBox()).y);
  }

  async splitAt(minutes: number): Promise<void> {
    await this.tapBarAt(minutes);
  }

  /** The aria-valuetext of the handles of the selected period, in order. */
  async boundaryTimes(): Promise<string[]> {
    return this.handles.evaluateAll((nodes) => nodes.map((n) => n.getAttribute('aria-valuetext') ?? ''));
  }

  /** x position (page coordinates) of a time on the bar. */
  async xOf(minutes: number): Promise<number> {
    const box = await this.trackBox();
    return box.x + (box.width * minutes) / 1440;
  }

  async trackBox(): Promise<{ x: number; y: number; width: number; height: number }> {
    const box = await this.track.boundingBox();
    if (box === null) throw new Error('The bar is not laid out');
    return box;
  }

  /** Drags handle `n` (1 = start, 2 = end) of the selected period with the pointer to a time (15-minute grid). */
  @step()
  async dragBoundary(n: number, minutes: number): Promise<void> {
    const grip = this.handle(n);
    await grip.scrollIntoViewIfNeeded();
    const from = await grip.boundingBox();
    if (from === null) throw new Error(`Handle ${n} is not visible`);
    const startX = from.x + from.width / 2;
    const y = from.y + from.height / 2;
    const targetX = await this.xOf(minutes);
    await this.page.mouse.move(startX, y);
    await this.page.mouse.down();
    const steps = 8;
    for (let i = 1; i <= steps; i++) await this.page.mouse.move(startX + ((targetX - startX) * i) / steps, y);
    await this.page.mouse.up();
  }

  /** Taps the bar at a time (a gap there adds a period; a period there selects it). */
  @step()
  async tapBarAt(minutes: number): Promise<void> {
    const box = await this.trackBox();
    await this.page.mouse.click(await this.xOf(minutes), box.y + box.height / 2);
  }

  /** Selects the period "from"-"to" on the bar (two handles appear). */
  @step()
  async selectOnBar(from: string, to: string): Promise<void> {
    if ((await this.block(from, to).getAttribute('aria-pressed')) !== 'true') await this.block(from, to).click();
    await expect(this.handles).toHaveCount(2);
  }

  /** The row of a period in the periods list (the route to a period too narrow to tap on the bar). */
  blockRow(from: string, to: string): Locator {
    return this.page.locator('hw-period-list').getByRole('button', { name: new RegExp(`^${from} to ${to},`) });
  }

  /** Opens the period sheet of "from"-"to" through its list row and waits for it. */
  @step()
  async openBlock(from: string, to: string): Promise<BlockSheet> {
    await this.blockRow(from, to).click();
    await expect(this.blockSheet.root).toBeVisible();
    await this.settled(this.blockSheet.root);
    return this.blockSheet;
  }

  /** Same through the bar: select the period, then "Edit period". */
  @step()
  async tapBlock(from: string, to: string): Promise<BlockSheet> {
    await this.selectOnBar(from, to);
    await this.editPeriodButton.click();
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

  /** Save: sends the whole schedule; the subtitle confirms and the screen stays where it is. */
  @step()
  async save(): Promise<void> {
    await this.saveButton.click();
    await expect(this.subtitle).toHaveText('Schedule saved');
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
    return this.page.locator('hw-schedule-page').getByText(/block \d+: /);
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
