import { DialogRef } from '@angular/cdk/dialog';
import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { readFileSync } from 'node:fs';
import { WEEKDAYS } from '../../core/api/models/common';
import { ScheduleBlock, ScheduleDays } from '../../core/api/models/config';
import { BottomSheetService, OverlayHistoryService } from '../../shared/ui';
import { BlockSheetComponent, BlockSheetData } from './block-sheet/block-sheet.component';
import { CopyDaysSheetComponent, CopyDaysSheetData } from './copy-days-sheet/copy-days-sheet.component';
import { ScheduleDraft } from './model/schedule-draft';
import { SCHEDULE_LOCALE } from './model/schedule-format.service';
import { MAX_BLOCKS_PER_DAY } from './model/time';

const MONDAY: ScheduleBlock[] = [
  { start: '00:00', target: 17 },
  { start: '06:00', target: 17 },
  { start: '08:00', target: 21 },
];

function week(monday: ScheduleBlock[] = MONDAY): ScheduleDays {
  const days = {} as ScheduleDays;
  for (const day of WEEKDAYS)
    days[day] = monday.map(block => ({ ...block }));

  return days;
}

async function settle(): Promise<void> {
  TestBed.inject(ApplicationRef).tick();
  await new Promise(resolve => setTimeout(resolve, 0));
  TestBed.inject(ApplicationRef).tick();
}

const read = (path: string): string => readFileSync(path, 'utf8');
const sheet = () => document.querySelector<HTMLElement>('.cdk-dialog-container') as HTMLElement;
const texts = (nodes: ArrayLike<Element>): string[] => Array.from(nodes).map(node => node.textContent?.trim() ?? '');

describe('IR-20 / IR-25 block sheet uses the kit field + action row and the sheet action bar (issue 5)', () => {
  let ref: DialogRef<unknown, BlockSheetComponent>;

  async function open(index: number, blocks: ScheduleBlock[] = MONDAY): Promise<void> {
    const data: BlockSheetData = {
      draft: new ScheduleDraft(week(blocks)),
      day: 'mon',
      index,
      min: 5,
      max: 25,
      unit: '°C',
    };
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
  });

  afterEach(async () => {
    ref.close();
    await TestBed.inject(OverlayHistoryService).whenSettled();
  });

  const opener = () => sheet().querySelector('.open-split button') as HTMLButtonElement;

  it('FR-518 shows only a "Split this block…" button on the block screen, no inline split controls', async () => {
    await open(1);
    expect(opener().textContent).toContain('Split this block');
    expect(sheet().querySelector('details')).toBeNull();
    expect(sheet().querySelector('hw-field-action-row')).toBeNull();
    expect(texts(sheet().querySelectorAll('hw-select'))).not.toContain('Split at');
    expect(sheet().querySelector('.split-title')).toBeNull();
  });

  it('switches to a split screen with a title, a back control and the split controls, hiding Done and Delete', async () => {
    await open(1);
    opener().click();
    await settle();
    expect(sheet().querySelector('.split-title')?.textContent).toContain('Split this block');
    expect(sheet().querySelector('hw-field-action-row hw-select')?.textContent).toContain('Split at');
    expect(sheet().querySelector('hw-sheet-action-bar')).toBeNull();
    expect(sheet().querySelector('.open-split')).toBeNull();
    // The dialog keeps its accessible name: the block heading stays in place.
    expect(sheet().querySelector('#hw-block-sheet-title')?.textContent).toContain('Block');
    // Focus moves to the split screen's title.
    expect(document.activeElement).toBe(sheet().querySelector('.split-title'));
  });

  it('Back returns to the block screen without changing anything and refocuses the opener', async () => {
    await open(1);
    opener().click();
    await settle();
    const back = Array.from(sheet().querySelectorAll('.split-head hw-button button')).find(b => b.textContent?.includes('Back')) as HTMLElement;
    back.click();
    await settle();
    expect(sheet().querySelector('.split-title')).toBeNull();
    expect(opener()).not.toBeNull();
    expect(sheet().querySelector('hw-sheet-action-bar')).not.toBeNull();
    expect(document.activeElement).toBe(opener());
  });

  it('puts the "Split at" select and the Split button in one hw-field-action-row, the button in the action slot', async () => {
    await open(1);
    opener().click();
    await settle();
    const row = sheet().querySelector('hw-field-action-row') as HTMLElement;
    expect(row).not.toBeNull();
    expect(row.querySelector('hw-select')?.textContent).toContain('Split at');
    const action = row.querySelector('.action hw-button[hwFieldAction]') as HTMLElement;
    expect(action.textContent?.trim()).toBe('Split');
    expect(action.querySelector('button')?.getAttribute('class') ?? '').not.toContain('danger');
  });

  it('puts Delete in the start slot of one hw-sheet-action-bar and Merge and Done in its end group, primary last', async () => {
    await open(1);
    const bar = sheet().querySelector('hw-sheet-action-bar') as HTMLElement;
    expect(texts(bar.querySelectorAll('.start hw-button'))).toEqual([
      'Delete block',
    ]);
    // Blocks 0 and 1 share the target 17: Merge with previous is offered before Done.
    expect(texts(bar.querySelectorAll('.end hw-button'))).toEqual([
      'Merge with previous',
      'Done',
    ]);
    expect(sheet().querySelectorAll('hw-sheet-action-bar')).toHaveLength(1);
    expect(sheet().querySelector('.footer')).toBeNull();
  });

  it('says why a full day cannot be split: the split button is replaced by the 24-block hint (SCH-1)', async () => {
    const full: ScheduleBlock[] = Array.from({ length: MAX_BLOCKS_PER_DAY }, (_unused, i) => ({
      start: `${String(i).padStart(2, '0')}:00`,
      target: i % 2 === 0 ? 17 : 21,
    }));
    await open(2, full);
    expect(sheet().querySelector('.open-split')).toBeNull();
    expect(sheet().textContent).toContain('A day can have at most 24 blocks.');
  });

  it('adds no one-off offsets: the sheet style has no bottom-alignment or magic margin for the button', () => {
    const css = read('src/app/features/schedule/block-sheet/block-sheet.component.less');
    expect(css).not.toMatch(/align-items:\s*(flex-)?end/);
    expect(css).not.toMatch(/margin-(block-)?(top|start):\s*calc/);
    expect(css).not.toContain('.footer');
  });
});

describe('IR-20 / IR-25 copy-to sheet uses the sheet action bar (issue 5)', () => {
  let ref: DialogRef<unknown, CopyDaysSheetComponent>;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [
      { provide: SCHEDULE_LOCALE, useValue: 'en-GB' },
    ] });
  });

  afterEach(async () => {
    ref.close();
    await TestBed.inject(OverlayHistoryService).whenSettled();
  });

  it('shows Copy in the end group of a hw-sheet-action-bar, disabled until a day is chosen', async () => {
    ref = TestBed.inject(BottomSheetService).open<CopyDaysSheetComponent, unknown, CopyDaysSheetData>(
      CopyDaysSheetComponent,
      { data: { source: 'mon' }, ariaLabelledBy: 'hw-copy-sheet-title' },
    );
    await settle();

    const bar = sheet().querySelector('hw-sheet-action-bar') as HTMLElement;
    expect(texts(bar.querySelectorAll('.end hw-button'))).toEqual([
      'Copy',
    ]);
    expect(bar.querySelector('.end button')?.hasAttribute('disabled')).toBe(true);
    expect(sheet().querySelector('.footer')).toBeNull();
    expect(sheet().textContent).toContain('Choose at least one day.');
  });

  it('IR-20 keeps the "Choose at least one day." hint element in the DOM when days are selected, with no text (no layout shift)', async () => {
    ref = TestBed.inject(BottomSheetService).open<CopyDaysSheetComponent, unknown, CopyDaysSheetData>(
      CopyDaysSheetComponent,
      { data: { source: 'mon' }, ariaLabelledBy: 'hw-copy-sheet-title' },
    );
    await settle();
    const hint = sheet().querySelector('.hint') as HTMLElement;
    expect(hint.getAttribute('aria-live')).toBe('polite');
    expect(hint.textContent?.trim()).toBe('Choose at least one day.');

    (sheet().querySelector('hw-checkbox input') as HTMLElement).click();
    await settle();
    expect(sheet().querySelector('.hint')).toBe(hint);
    expect(hint.textContent?.trim()).toBe('');
    expect(read('src/app/features/schedule/copy-days-sheet/copy-days-sheet.component.less')).toContain('min-height');
  });
});

describe('IR-25 / IR-23 strips: labels hide by container width, the day picker wraps (issue 1)', () => {
  it('hides a block label with a container query instead of clipping it (strip and week strip)', () => {
    for (const file of [
      'src/app/features/schedule/boundary-strip/boundary-strip.component.less',
      'src/app/features/schedule/day-strip/day-strip.component.less',
    ]) {
      const css = read(file);
      expect(css).toContain('container-type: inline-size');
      expect(css).toMatch(/@container \(max-width: [\d.]+rem\)\s*\{\s*\.value\s*\{\s*display: none/);
    }
  });

  it('lays the seven day chips out at natural width and wraps them onto rows: no overflow, no squeezed label ("Mo/n" at 360 px)', () => {
    const css = read('src/app/features/schedule/schedule-page/schedule-page.component.less');
    expect(css).toMatch(/\.day-picker\s*\{[^}]*display: flex[^}]*flex-wrap: wrap/);
    expect(css).not.toMatch(/\.day-picker\s*\{[^}]*grid-template-columns/);
  });

  it('shifts the time flag by its own percentage and caps its width, so it cannot clip at the strip ends', () => {
    const css = read('src/app/features/schedule/boundary-strip/boundary-strip.component.less');
    expect(css).toMatch(/\.readout\s*\{[^}]*max-width: 100%/);
    expect(css).not.toMatch(/\.readout\s*\{[^}]*transform: translateX\(-50%\)/);
    expect(read('src/app/features/schedule/boundary-strip/boundary-strip.component.html')).toContain(
      "'translateX(-' + readout.percent + '%)'",
    );
  });
});
