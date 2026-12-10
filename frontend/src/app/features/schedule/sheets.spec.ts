import { DialogRef } from '@angular/cdk/dialog';
import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Weekday, WEEKDAYS } from '../../core/api/models/common';
import { ScheduleBlock, ScheduleDays } from '../../core/api/models/config';
import { BottomSheetService, OverlayHistoryService } from '../../shared/ui';
import { BlockSheetComponent, BlockSheetData } from './block-sheet/block-sheet.component';
import { CopyDaysSheetComponent, CopyDaysSheetData } from './copy-days-sheet/copy-days-sheet.component';
import { ScheduleDraft } from './model/schedule-draft';
import { SCHEDULE_LOCALE } from './model/schedule-format.service';

const MONDAY: ScheduleBlock[] = [
  { start: '00:00', target: 17 },
  { start: '06:00', target: 17 },
  { start: '08:00', target: 21 },
  { start: '17:00', target: 'off' },
];

function week(): ScheduleDays {
  const days = {} as ScheduleDays;
  for (const day of WEEKDAYS)
    days[day] = MONDAY.map(block => ({ ...block }));

  return days;
}

async function settle(): Promise<void> {
  TestBed.inject(ApplicationRef).tick();
  await new Promise(resolve => setTimeout(resolve, 0));
  TestBed.inject(ApplicationRef).tick();
}

const sheet = () => document.querySelector<HTMLElement>('.cdk-dialog-container');

function click(selector: string): void {
  (document.querySelector(selector) as HTMLElement).click();
}

function buttonWithText(text: string): HTMLElement | undefined {
  return Array.from(document.querySelectorAll<HTMLElement>('hw-button, hw-icon-button, hw-chip, button.segment')).find(
    el => (el.textContent ?? '').trim().includes(text) || el.querySelector(`[aria-label="${text}"]`) !== null,
  );
}

function press(label: string): void {
  const target = buttonWithText(label);
  if (target === undefined)
    throw new Error(`No control "${label}"`);

  (target.querySelector('button') ?? target).click();
}

describe('FR-518 block sheet (NAV-08: opened as a history-pushing sheet)', () => {
  let draft: ScheduleDraft;
  let ref: DialogRef<unknown, BlockSheetComponent>;

  async function open(
    index: number,
    day: Weekday = 'mon',
    min = 5,
    max = 25,
    extra: Partial<BlockSheetData> = {},
  ): Promise<void> {
    const data: BlockSheetData = { draft, day, index, min, max, unit: '°C', ...extra };
    ref = TestBed.inject(BottomSheetService).open<BlockSheetComponent, unknown, BlockSheetData>(BlockSheetComponent, {
      data,
      ariaLabelledBy: 'hw-block-sheet-title',
    });
    await settle();
  }

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [
      { provide: SCHEDULE_LOCALE, useValue: 'en-GB' },
    ] });
    draft = new ScheduleDraft(week());
  });

  afterEach(async () => {
    ref.close();
    await TestBed.inject(OverlayHistoryService).whenSettled();
  });

  it('shows the block time range as the sheet title and the target with its unit', async () => {
    await open(2);
    expect(sheet()?.querySelector('h2')?.textContent).toContain('Block 08:00–17:00');
    expect(sheet()?.querySelector('.target')?.textContent?.trim()).toBe('21 °C');
    expect(sheet()?.getAttribute('aria-labelledby')).toBe('hw-block-sheet-title');
  });

  describe('respect presence (More options)', () => {
    const more = () => sheet()?.querySelector<HTMLButtonElement>('.more button') ?? null;
    const chip = () => sheet()?.querySelector('.presence-chip') ?? null;
    const body = () => sheet()?.querySelector<HTMLElement>('.more-body') ?? null;

    it('is collapsed by default, with no chip for a default block', async () => {
      await open(2, 'mon', 5, 25, { awayTemp: 16 });
      expect(more()?.textContent).toContain('More options');
      expect(more()?.getAttribute('aria-expanded')).toBe('false');
      expect(body()?.hidden).toBe(true);
      expect(chip()).toBeNull();
    });

    it('expands to the toggle and an away-temperature hint', async () => {
      await open(2, 'mon', 5, 25, { awayTemp: 16 });
      more()?.click();
      await settle();
      expect(more()?.getAttribute('aria-expanded')).toBe('true');
      expect(body()?.hidden).toBe(false);
      expect(body()?.textContent).toContain("Only when someone's home");
      expect(body()?.textContent).toContain("Drops to 16 °C while everyone's away");
    });

    it('turns presence off in the draft, shows the chip while collapsed and omits the key again when turned on', async () => {
      await open(2);
      more()?.click();
      await settle();
      body()?.querySelector<HTMLElement>('button')?.click();
      await settle();
      expect(draft.days().mon[2].respect_presence).toBe(false);
      expect(draft.isDirty()).toBe(true);
      expect(body()?.textContent).toContain("Heats to 21 °C even when everyone's away");

      more()?.click();
      await settle();
      expect(chip()?.textContent).toContain('Ignores presence');

      more()?.click();
      await settle();
      body()?.querySelector<HTMLElement>('button')?.click();
      await settle();
      expect('respect_presence' in draft.days().mon[2]).toBe(false);
      expect(draft.isDirty()).toBe(false);
      expect(chip()).toBeNull();
    });

    it('shows the chip for a block that already ignores presence, still collapsed', async () => {
      draft.setRespectPresence('mon', 2, false);
      await open(2);
      expect(chip()).not.toBeNull();
      expect(more()?.getAttribute('aria-expanded')).toBe('false');
    });

    it('is hidden for an Off block and for a room with presence disabled', async () => {
      await open(3);
      expect(more()).toBeNull();
      ref.close();
      await TestBed.inject(OverlayHistoryService).whenSettled();

      await open(2, 'mon', 5, 25, { presenceEnabled: false });
      expect(more()).toBeNull();
      expect(chip()).toBeNull();
    });
  });

  it('steps the target by 0.5 with the + and − buttons, writing to the draft only (IR-04)', async () => {
    await open(2);

    press('Raise by 0.5');
    await settle();
    expect(draft.days().mon[2].target).toBe(21.5);
    expect(sheet()?.querySelector('.target')?.textContent?.trim()).toBe('21.5 °C');

    press('Lower by 0.5');
    press('Lower by 0.5');
    await settle();
    expect(draft.days().mon[2].target).toBe(20.5);
    expect(draft.isDirty()).toBe(true);
  });

  it('stops at the room range: + is disabled at the maximum (IR-05)', async () => {
    await open(2, 'mon', 5, 21);
    const plus = buttonWithText('Raise by 0.5') as HTMLElement;
    expect(plus.classList.contains('hw-inactive')).toBe(true);
    press('Raise by 0.5');
    expect(draft.days().mon[2].target).toBe(21);
  });

  it('switches a block to Off and back to the last temperature', async () => {
    await open(2);

    press('Off');
    await settle();
    expect(draft.days().mon[2].target).toBe('off');
    expect(sheet()?.querySelector('.target')?.textContent?.trim()).toBe('Off');
    expect(buttonWithText('Raise by 0.5')).toBeUndefined();

    press('Temperature');
    await settle();
    expect(draft.days().mon[2].target).toBe(21);
  });

  it('splits the block in the middle on the grid and keeps editing the first half', async () => {
    await open(2);

    press('Split this block');
    await settle();
    press('Split');
    await settle();

    expect(draft.days().mon.map(block => block.start)).toEqual([
      '00:00',
      '06:00',
      '08:00',
      '12:30',
      '17:00',
    ]);
    expect(draft.days().mon[3].target).toBe(21);
    expect(sheet()?.querySelector('h2')?.textContent).toContain('Block 08:00–12:30');
    // Split returns to the block screen, on the first half.
    expect(buttonWithText('Done')).toBeDefined();
    expect(sheet()?.querySelector('.split-title')).toBeNull();
  });

  it('offers Merge only next to a block with the same target, and merges on request', async () => {
    await open(1);
    expect(buttonWithText('Merge with previous')).toBeDefined();
    expect(buttonWithText('Merge with next')).toBeUndefined();

    press('Merge with previous');
    await settle();

    expect(draft.days().mon.map(block => block.start)).toEqual([
      '00:00',
      '08:00',
      '17:00',
    ]);
    expect(sheet()).toBeNull();
  });

  it('deletes a block into the previous one and closes the sheet', async () => {
    await open(2);
    press('Delete block');
    await settle();
    expect(draft.days().mon.map(block => block.start)).toEqual([
      '00:00',
      '06:00',
      '17:00',
    ]);
    expect(sheet()).toBeNull();
  });

  it('fixes the first start and the last end, and lists only grid times that keep the neighbours valid', async () => {
    await open(0);
    const first = ref.componentInstance as unknown as { startFixed(): boolean; endOptions(): { value: number }[] };
    expect(first.startFixed()).toBe(true);
    expect(first.endOptions()[0].value).toBe(15);
    expect(first.endOptions()[first.endOptions().length - 1].value).toBe(465);
  });

  it('moves the start and end through the time fields (keyboard alternative to dragging)', async () => {
    await open(2);
    const instance = ref.componentInstance as unknown as { setStart(v: number): void; setEnd(v: number): void };

    instance.setStart(450);
    expect(draft.days().mon[2].start).toBe('07:30');
    instance.setEnd(1000);
    expect(draft.days().mon[3].start).toBe('16:40'.replace('16:40', '16:45'));
  });
});

describe('FR-519 copy-to sheet: Weekdays, Weekend and All days shortcuts', () => {
  let ref: DialogRef<Weekday[], CopyDaysSheetComponent>;

  async function open(source: Weekday): Promise<void> {
    const data: CopyDaysSheetData = { source };
    const service = TestBed.inject(BottomSheetService);
    ref = service.open<CopyDaysSheetComponent, Weekday[], CopyDaysSheetData>(CopyDaysSheetComponent, {
      data,
      ariaLabelledBy: 'hw-copy-sheet-title',
    });
    await settle();
  }

  const checked = () =>
    Array.from(document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
      .map((input, i) => (input.checked ? i : -1))
      .filter(i => i >= 0);
  const names = () => Array.from(document.querySelectorAll('hw-checkbox')).map(el => el.textContent?.trim());

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [
      { provide: SCHEDULE_LOCALE, useValue: 'en-GB' },
    ] });
  });

  afterEach(async () => {
    ref.close();
    await TestBed.inject(OverlayHistoryService).whenSettled();
  });

  it('lists the other six days and never the source day', async () => {
    await open('tue');
    expect(names()).toEqual([
      'Monday',
      'Wednesday',
      'Thursday',
      'Friday',
      'Saturday',
      'Sunday',
    ]);
    expect(sheet()?.querySelector('h2')?.textContent).toContain('Copy Tuesday to…');
  });

  it('Weekdays selects Monday to Friday except the source', async () => {
    await open('tue');
    click('.shortcut-weekdays button');
    await settle();
    expect(checked()).toEqual([
      0,
      1,
      2,
      3,
    ]);
  });

  it('Weekend selects Saturday and Sunday and All days selects every other day', async () => {
    await open('tue');
    click('.shortcut-weekend button');
    await settle();
    expect(checked()).toEqual([
      4,
      5,
    ]);

    click('.shortcut-all button');
    await settle();
    expect(checked()).toEqual([
      0,
      1,
      2,
      3,
      4,
      5,
    ]);
  });

  it('keeps Copy disabled until a day is chosen and closes with the chosen days', async () => {
    await open('tue');
    const copy = buttonWithText('Copy') as HTMLElement;
    expect(copy.classList.contains('hw-inactive')).toBe(true);

    (document.querySelectorAll('hw-checkbox input')[1] as HTMLInputElement).click();
    await settle();
    expect(copy.classList.contains('hw-inactive')).toBe(false);

    const closed = TestBed.inject(BottomSheetService).closedAsync(ref);
    (copy.querySelector('button') as HTMLElement).click();
    const result = await closed;
    expect(result).toEqual([
      'wed',
    ]);
  });
});
