import { DialogRef } from '@angular/cdk/dialog';
import { TestBed } from '@angular/core/testing';
import { BottomSheetService, OverlayHistoryService } from '../../shared/ui';
import { BlockSheetComponent, BlockSheetData, BlockSheetResult } from './block-sheet/block-sheet.component';
import { Period } from './model/periods';
import { SCHEDULE_LOCALE } from './model/schedule-format.service';
import { FakePage, button, buttonByText, settle, sheet } from './sheets.testing';

describe('Period edit sheet: Split at', () => {
  let page: FakePage;
  let ref: DialogRef<BlockSheetResult, BlockSheetComponent>;

  async function open(periods: Period[], index = 0): Promise<void> {
    page = new FakePage();
    page.periods.set(periods);
    page.index.set(index);
    ref = TestBed.inject(BottomSheetService).open<BlockSheetComponent, BlockSheetResult, BlockSheetData>(
      BlockSheetComponent,
      { data: page.data(), ariaLabelledBy: 'hw-block-sheet-title' },
    );
    await settle();
  }

  const time = () => sheet().querySelector('.split-row .time')?.textContent?.trim();

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [
      { provide: SCHEDULE_LOCALE, useValue: 'en-GB' },
    ] });
  });

  afterEach(async () => {
    ref.close();
    await TestBed.inject(OverlayHistoryService).whenSettled();
  });

  it('defaults to the midpoint and steps 15 minutes, stopping 15 minutes from each end', async () => {
    await open([
      { start: 480, end: 600, target: 20, respectPresence: true },
    ]);
    expect(time()).toBe('09:00');
    button('Split 15 minutes later').click();
    await settle();
    expect(time()).toBe('09:15');
    button('Split 15 minutes later').click();
    button('Split 15 minutes later').click();
    await settle();
    expect(time()).toBe('09:45');
    expect(button('Split 15 minutes later').disabled).toBe(true);
    for (let i = 0; i < 6; i++)
      button('Split 15 minutes earlier').click();
    await settle();
    expect(time()).toBe('08:15');
    expect(button('Split 15 minutes earlier').disabled).toBe(true);
  });

  it('splits at the chosen time and keeps the first half selected', async () => {
    await open([
      { start: 480, end: 600, target: 20, respectPresence: false },
    ], 0);
    button('Split 15 minutes later').click();
    await settle();
    buttonByText('Split')?.click();
    await settle();
    expect(page.periods().map(p => [
      p.start,
      p.end,
    ])).toEqual([
      [
        480,
        555,
      ],
      [
        555,
        600,
      ],
    ]);
    expect(page.periods().every(p => p.target === 20 && !p.respectPresence)).toBe(true);
    expect(page.index()).toBe(0);
    expect(sheet().querySelector('h2')?.textContent).toContain('08:00 – 09:15');
  });

  it('is disabled for a period shorter than 30 minutes', async () => {
    await open([
      { start: 480, end: 495, target: 20, respectPresence: true },
    ]);
    expect(time()).toBe('–');
    expect(buttonByText('Split')?.disabled).toBe(true);
    expect(button('Split 15 minutes later').disabled).toBe(true);
  });
});
