import { DialogRef } from '@angular/cdk/dialog';
import { TestBed } from '@angular/core/testing';
import { Weekday } from '../../core/api/models/common';
import { BottomSheetService, OverlayHistoryService } from '../../shared/ui';
import { BlockSheetComponent, BlockSheetData, BlockSheetResult } from './block-sheet/block-sheet.component';
import { CopyDaysSheetComponent, CopyDaysSheetData } from './copy-days-sheet/copy-days-sheet.component';
import { SCHEDULE_LOCALE } from './model/schedule-format.service';
import { FakePage, button, buttonByText, settle, sheet } from './sheets.testing';

describe('Period edit sheet', () => {
  let page: FakePage;
  let ref: DialogRef<BlockSheetResult, BlockSheetComponent>;
  let result: Promise<BlockSheetResult | undefined>;

  async function open(extra: Partial<BlockSheetData> = {}): Promise<void> {
    const sheets = TestBed.inject(BottomSheetService);
    ref = sheets.open<BlockSheetComponent, BlockSheetResult, BlockSheetData>(BlockSheetComponent, {
      data: page.data(extra),
      ariaLabelledBy: 'hw-block-sheet-title',
    });
    result = sheets.closedAsync(ref);
    await settle();
  }

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [
      { provide: SCHEDULE_LOCALE, useValue: 'en-GB' },
    ] });
    page = new FakePage();
  });

  afterEach(async () => {
    ref.close();
    await TestBed.inject(OverlayHistoryService).whenSettled();
  });

  it('is labelled by its title (the range), has Done and no Cancel, and no Off toggle', async () => {
    await open();
    expect(sheet().getAttribute('aria-labelledby')).toBe('hw-block-sheet-title');
    expect(sheet().querySelector('h2')?.textContent).toContain('08:00 – 17:00');
    expect(buttonByText('Done')).toBeDefined();
    expect(buttonByText('Cancel')).toBeUndefined();
    expect(sheet().textContent).not.toContain('Off');
  });

  it('shows the big temperature and steps it by 0.5 within the room range', async () => {
    await open();
    expect(sheet().querySelector('.temperature')?.textContent?.trim()).toBe('21.0°');
    button('Raise temperature').click();
    await settle();
    expect(page.periods()[1].target).toBe(21.5);
    expect(sheet().querySelector('.temperature')?.textContent?.trim()).toBe('21.5°');
    button('Lower temperature').click();
    button('Lower temperature').click();
    await settle();
    expect(page.periods()[1].target).toBe(20.5);
  });

  it('disables - at the room minimum and + at the maximum, and never reaches Off', async () => {
    page.periods.set([
      { start: 0, end: 60, target: 5.5, respectPresence: true },
    ]);
    page.index.set(0);
    await open();
    button('Lower temperature').click();
    await settle();
    expect(page.periods()[0].target).toBe(5);
    expect(button('Lower temperature').disabled).toBe(true);
    button('Lower temperature').click();
    expect(page.periods()[0].target).toBe(5);

    page.periods.set([
      { start: 0, end: 60, target: 24.5, respectPresence: true },
    ]);
    await settle();
    ref.close();
    await TestBed.inject(OverlayHistoryService).whenSettled();
    await open({ max: 24.5 });
    expect(button('Raise temperature').disabled).toBe(true);
  });

  it('moves start and end by 15 minutes, clamped by the neighbours', async () => {
    await open();
    button('Start 15 minutes later').click();
    await settle();
    expect(page.periods()[1].start).toBe(495);
    expect(button('Start 15 minutes earlier').disabled).toBe(false);
    // The previous period ends at 08:00 and touches: the start can reach it, no further, and the end stops at 17:00 (gap).
    button('End 15 minutes earlier').click();
    await settle();
    expect(page.periods()[1].end).toBe(1005);
    expect(sheet().querySelector('[aria-label="Starts 08:15"]')).not.toBeNull();
    expect(sheet().querySelector('[aria-label="Ends 16:45"]')).not.toBeNull();
  });

  it('disables the steppers at the bounds', async () => {
    page.index.set(0);
    await open();
    // The first period of this fake day starts at 06:00 with free time before it.
    expect(button('Start 15 minutes earlier').disabled).toBe(false);
    // It ends where the next one starts.
    expect(button('End 15 minutes later').disabled).toBe(true);
    // 2 h long: the start may move later.
    expect(button('Start 15 minutes later').disabled).toBe(false);
  });

  describe('Only when someone is home', () => {
    const toggle = () => sheet().querySelector<HTMLButtonElement>('button[role="switch"]');

    it('is on with a caption that mentions the away temperature', async () => {
      await open({ awayTemp: 16 });
      expect(toggle()?.getAttribute('aria-checked')).toBe('true');
      expect(sheet().textContent).toContain("Drops to 16.0° while everyone's away. Heats to 21.0° when someone's home.");
    });

    it('without an away temperature says it turns off', async () => {
      await open();
      expect(sheet().textContent).toContain("Turns off while everyone's away.");
    });

    it('turns off through apply and updates the caption', async () => {
      await open();
      toggle()?.click();
      await settle();
      expect(page.periods()[1].respectPresence).toBe(false);
      expect(toggle()?.getAttribute('aria-checked')).toBe('false');
      expect(sheet().textContent).toContain("Heats to 21.0° even when everyone's away.");
    });

    it('is hidden when presence is disabled for the room', async () => {
      await open({ presenceEnabled: false });
      expect(toggle()).toBeNull();
    });
  });

  describe('merge', () => {
    it('offers both neighbours with their merged range', async () => {
      await open();
      expect(sheet().textContent).toContain('Merge with previous');
      expect(sheet().textContent).toContain('06:00 – 17:00');
      expect(sheet().textContent).toContain('Merge with next');
      expect(sheet().textContent).toContain('08:00 – 22:00');
    });

    it('offers only the existing neighbour', async () => {
      page.index.set(0);
      await open();
      expect(sheet().textContent).not.toContain('Merge with previous');
      expect(sheet().textContent).toContain('Merge with next');
    });

    it('keeps the sheet open on the merged period', async () => {
      await open();
      sheet().querySelectorAll<HTMLButtonElement>('hw-list-row button')[0].click();
      await settle();
      expect(page.periods().length).toBe(2);
      expect(page.index()).toBe(0);
      expect(sheet()).not.toBeNull();
      expect(sheet().querySelector('h2')?.textContent).toContain('06:00 – 17:00');
    });
  });

  it('Delete closes with deleted', async () => {
    await open();
    buttonByText('Delete period')?.click();
    await settle();
    expect(page.periods().length).toBe(2);
    expect(await result).toBe('deleted');
  });

  it('Done closes without a result', async () => {
    await open();
    buttonByText('Done')?.click();
    expect(await result).toBeUndefined();
  });

  it('closes when the selection disappears (undo from outside)', async () => {
    await open();
    page.index.set(null);
    await settle();
    expect(await result).toBeUndefined();
  });

  it('read-only disables every edit', async () => {
    await open({ readOnly: true });
    for (const label of [
      'Lower temperature',
      'Raise temperature',
      'Start 15 minutes later',
      'End 15 minutes earlier',
    ])
      expect(button(label).disabled).toBe(true);

    expect(buttonByText('Split')?.disabled).toBe(true);
    expect(buttonByText('Delete period')?.disabled).toBe(true);
    sheet().querySelector<HTMLButtonElement>('button[role="switch"]')?.click();
    expect(page.applied.length).toBe(0);
  });
});

describe('Copy days sheet', () => {
  let ref: DialogRef<Weekday[], CopyDaysSheetComponent>;
  let result: Promise<Weekday[] | undefined>;

  async function open(source: Weekday = 'mon'): Promise<void> {
    const sheets = TestBed.inject(BottomSheetService);
    ref = sheets.open<CopyDaysSheetComponent, Weekday[], CopyDaysSheetData>(CopyDaysSheetComponent, {
      data: { source },
      ariaLabelledBy: 'hw-copy-sheet-title',
    });
    result = sheets.closedAsync(ref);
    await settle();
  }

  const rows = () => Array.from(sheet().querySelectorAll<HTMLElement>('hw-checkbox'));
  const input = (name: string) =>
    rows().find(r => r.textContent?.includes(name))?.querySelector('input') as HTMLInputElement;
  const pill = (text: string) => buttonByText(text) as HTMLButtonElement;
  const confirm = () => sheet().querySelector<HTMLButtonElement>('hw-button.confirm button') as HTMLButtonElement;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [
      { provide: SCHEDULE_LOCALE, useValue: 'en-GB' },
    ] });
  });

  afterEach(async () => {
    ref.close();
    await TestBed.inject(OverlayHistoryService).whenSettled();
  });

  it('is titled and has Cancel, three pills and seven day rows with the source ticked and greyed', async () => {
    await open();
    expect(sheet().querySelector('h2')?.textContent).toContain('Copy Monday to…');
    expect(buttonByText('Cancel')).toBeDefined();
    expect(rows().length).toBe(7);
    expect(input('Monday').disabled).toBe(true);
    expect(input('Monday').checked).toBe(true);
    expect(rows()[0].textContent).toContain('Copying from');
    expect(input('Tuesday').checked).toBe(false);
  });

  it('shows Choose days, disabled, until a day is picked, then the count', async () => {
    await open();
    expect(confirm().textContent?.trim()).toBe('Choose days');
    expect(confirm().disabled).toBe(true);
    input('Tuesday').click();
    await settle();
    expect(confirm().textContent?.trim()).toBe('Copy to 1 day');
    input('Friday').click();
    await settle();
    expect(confirm().textContent?.trim()).toBe('Copy to 2 days');
  });

  it('shortcuts select their days without the source and show as pressed', async () => {
    await open();
    pill('Weekdays').click();
    await settle();
    expect(pill('Weekdays').getAttribute('aria-pressed')).toBe('true');
    expect(input('Monday').checked).toBe(true);
    expect(confirm().textContent?.trim()).toBe('Copy to 4 days');
    pill('All days').click();
    await settle();
    expect(confirm().textContent?.trim()).toBe('Copy to 6 days');
    expect(pill('All days').getAttribute('aria-pressed')).toBe('true');
    expect(pill('Weekdays').getAttribute('aria-pressed')).toBe('false');
    pill('All days').click();
    await settle();
    expect(confirm().textContent?.trim()).toBe('Choose days');
  });

  it('closes with the chosen days, never the source', async () => {
    await open();
    pill('All days').click();
    await settle();
    confirm().click();
    expect(await result).toEqual([
      'tue',
      'wed',
      'thu',
      'fri',
      'sat',
      'sun',
    ]);
  });

  it('Cancel closes with nothing', async () => {
    await open();
    pill('Weekend').click();
    await settle();
    buttonByText('Cancel')?.click();
    expect(await result).toBeUndefined();
  });
});
