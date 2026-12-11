import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRouteSnapshot, RouterStateSnapshot, provideRouter } from '@angular/router';
import { ApiResult, failure, success } from '../../../core/api/api-error';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import { WEEKDAYS, Weekday } from '../../../core/api/models/common';
import { ScheduleResult } from '../../../core/api/models/commands';
import { Schedule, ScheduleBlock, ScheduleDays, ScheduleDaysInput } from '../../../core/api/models/config';
import { unsavedChangesGuard } from '../../../core/guards/unsaved-changes.guard';
import { UnsavedChangesService } from '../../../core/navigation/unsaved-changes.service';
import { HeatwiseStore } from '../../../core/state/heatwise-store';
import { makeRoomState, makeSnapshot } from '../../../core/testing/fixtures';
import { UiStateService } from '../../../core/ui-state/ui-state.service';
import { BottomSheetService, DialogService, ToastService } from '../../../shared/ui';
import { deletePeriod, mergeWithNext, splitPeriod } from '../model/period-ops';
import { Period, blocksToPeriods, periodsToBlocks } from '../model/periods';
import { SCHEDULE_LOCALE } from '../model/schedule-format.service';
import { scheduleRoutes } from '../schedule.routes';
import { SchedulePageComponent } from './schedule-page.component';
import { BlockSheetData } from '../block-sheet/block-sheet.component';

const PERIOD: Period = { start: 450, end: 1320, target: 21.5, respectPresence: true };

// Every day 07:30-22:00 at 21.5, except Thursday (two periods): Repeat derives to "Each day".
function makeDays(overrides: Partial<Record<Weekday, readonly Period[]>> = {}): ScheduleDays {
  const days = {} as ScheduleDays;
  for (const day of WEEKDAYS)
    days[day] = periodsToBlocks(overrides[day] ?? [
      PERIOD,
    ]);

  return days;
}

const THURSDAY: Period[] = [
  { start: 180, end: 390, target: 21.5, respectPresence: false },
  { start: 1140, end: 1290, target: 21.5, respectPresence: true },
];

function eachDays(): ScheduleDays {
  return makeDays({ thu: THURSDAY });
}

function makeSchedule(revision: number, days: ScheduleDays = eachDays()): Schedule {
  return {
    id: 's1',
    room_id: 'r1',
    kind: 'room',
    days,
    revision,
    updated_at: '2026-11-22T10:00:00Z',
    updated_by_user_id: null,
    deleted_at: null,
  };
}

const ok = (schedule: Schedule): ApiResult<ScheduleResult> => success({ schedule });

describe('S-03 schedule editor page (redesign v1.1)', () => {
  let fixture: ComponentFixture<SchedulePageComponent>;
  let root: HTMLElement;
  let page: SchedulePageComponent;
  let api: {
    getRoomAsync: ReturnType<typeof vi.fn>;
    getSettingsAsync: ReturnType<typeof vi.fn>;
    getScheduleAsync: ReturnType<typeof vi.fn<(roomId: string) => Promise<ApiResult<ScheduleResult>>>>;
    setScheduleAsync: ReturnType<
      typeof vi.fn<(roomId: string, days: ScheduleDaysInput, revision?: number) => Promise<ApiResult<ScheduleResult>>>
    >;
  };
  let sheets: { open: ReturnType<typeof vi.fn>; closedAsync: ReturnType<typeof vi.fn> };
  let dialogs: {
    open: ReturnType<typeof vi.fn>;
    closedAsync: ReturnType<typeof vi.fn>;
    confirmAsync: ReturnType<typeof vi.fn>;
  };

  async function settle(): Promise<void> {
    fixture.detectChanges();
    // Let the chained promises of save -> error -> dialog -> reload run.
    await new Promise(resolve => setTimeout(resolve, 0));
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function create(options: { admin?: boolean; day?: string; live?: boolean } = {}): Promise<void> {
    const store = TestBed.inject(HeatwiseStore);
    store.applySnapshot(
      makeSnapshot({
        user: { id: 'u1', is_admin: options.admin ?? true, can_control: true },
        rooms: [
          makeRoomState('r1', 'Living room'),
        ],
      }),
    );
    if (options.live ?? true)
      TestBed.inject(UiStateService).snapshotReceived();

    fixture = TestBed.createComponent(SchedulePageComponent);
    page = fixture.componentInstance;
    root = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('id', 'r1');
    if (options.day !== undefined)
      fixture.componentRef.setInput('day', options.day);

    await settle();
    // jsdom has no layout: a 1440 px wide track makes one pixel one minute.
    mockTrack();
  }

  function mockTrack(): void {
    const track = root.querySelector<HTMLElement>('hw-day-bar .track');
    if (track !== null)
      track.getBoundingClientRect = () =>
        ({
          left: 0,
          right: 1440,
          width: 1440,
          top: 0,
          bottom: 40,
          height: 40,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        });
  }

  const saveButton = () => root.querySelector<HTMLButtonElement>('hw-nav-bar button.action');
  const undoButton = () => root.querySelector<HTMLButtonElement>('hw-nav-bar hw-icon-button button');
  const backControl = () => root.querySelector<HTMLElement>('hw-nav-bar .back');
  const subtitle = () => root.querySelector('.subtitle');
  const segments = () => Array.from(root.querySelectorAll<HTMLButtonElement>('hw-day-bar .segment'));
  const gapButtons = () => Array.from(root.querySelectorAll<HTMLButtonElement>('hw-day-bar .gap'));
  const handles = () => Array.from(root.querySelectorAll<HTMLElement>('hw-day-bar [role="slider"]'));
  const rows = () => Array.from(root.querySelectorAll<HTMLElement>('hw-period-list .row'));
  const chips = () => Array.from(root.querySelectorAll<HTMLElement>('hw-day-chip button'));
  const footer = () => root.querySelector('hw-list-group .footer')?.textContent?.trim();
  const press = (element: HTMLElement, key: string) =>
    element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  const pointer = (element: HTMLElement, type: string, clientX = 0) =>
    element.dispatchEvent(new MouseEvent(type, { clientX, bubbles: true, cancelable: true }));
  const rowByText = (text: string): HTMLElement => {
    const row = Array.from(root.querySelectorAll<HTMLElement>('hw-list-row button')).find(el =>
      (el.textContent ?? '').includes(text),
    );
    if (row === undefined)
      throw new Error(`No row "${text}"`);

    return row;
  };
  const clickByText = (text: string): void => {
    const control = Array.from(root.querySelectorAll<HTMLElement>('hw-button button')).find(
      el => (el.textContent ?? '').trim() === text,
    );
    if (control === undefined)
      throw new Error(`No button "${text}"`);

    control.click();
  };
  const toasts = () => TestBed.inject(ToastService).toasts();
  const periodsOf = (days: ScheduleDaysInput, day: Weekday): Period[] => blocksToPeriods(days[day] as ScheduleBlock[]);

  // Edits Monday: select its period, then nudge the start handle one step earlier.
  async function editMonday(): Promise<void> {
    segments()[0].click();
    await settle();
    press(handles()[0], 'ArrowLeft');
    await settle();
  }

  // The sheet "stays open": closedAsync never resolves unless a test says so.
  function holdSheetOpen(): void {
    sheets.closedAsync.mockReturnValue(new Promise(() => undefined));
  }

  const sheetData = (): BlockSheetData => sheets.open.mock.calls[0][1].data as BlockSheetData;

  beforeEach(() => {
    api = {
      getScheduleAsync: vi.fn<(roomId: string) => Promise<ApiResult<ScheduleResult>>>(() =>
        Promise.resolve(ok(makeSchedule(7))),
      ),
      getRoomAsync: vi.fn((_roomId: string) => Promise.resolve(failure('home_assistant_error'))),
      getSettingsAsync: vi.fn(() => Promise.resolve(failure('home_assistant_error'))),
      setScheduleAsync: vi.fn<
        (roomId: string, days: ScheduleDaysInput, revision?: number) => Promise<ApiResult<ScheduleResult>>
      >(() => Promise.resolve(ok(makeSchedule(8)))),
    };
    sheets = { open: vi.fn(() => ({})), closedAsync: vi.fn(() => Promise.resolve(undefined)) };
    dialogs = {
      open: vi.fn(() => ({})),
      closedAsync: vi.fn(() => Promise.resolve(undefined)),
      confirmAsync: vi.fn(() => Promise.resolve(true)),
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: HeatwiseApiService, useValue: api },
        { provide: BottomSheetService, useValue: sheets },
        { provide: DialogService, useValue: dialogs },
        { provide: SCHEDULE_LOCALE, useValue: 'en-GB' },
      ],
    });
  });

  describe('loading and the screen frame', () => {
    it('loads the room schedule (kind room only) and shows the nav bar, large title and subtitle', async () => {
      await create({ day: 'mon' });

      expect(api.getScheduleAsync).toHaveBeenCalledWith('r1');
      expect(root.querySelector('h1')?.textContent).toContain('Schedule');
      expect(backControl()?.textContent).toContain('Living room');
      expect(subtitle()?.textContent?.trim()).toBe('Living room');
      expect(subtitle()?.classList.contains('unsaved')).toBe(false);
    });

    it('shows a retry after a failed load', async () => {
      api.getScheduleAsync.mockResolvedValueOnce(failure('home_assistant_error'));
      await create();
      expect(root.textContent).toContain('The schedule could not be loaded');

      clickByText('Retry');
      await settle();
      expect(api.getScheduleAsync).toHaveBeenCalledTimes(2);
      expect(root.querySelector('hw-day-bar')).not.toBeNull();
    });

    it('explains a room that no longer exists', async () => {
      api.getScheduleAsync.mockResolvedValueOnce(failure('room_not_found'));
      await create();
      expect(root.textContent).toContain('This room no longer exists');
    });

    it('does not load or send anything until the controls are live (IR-08)', async () => {
      await create({ live: false });
      expect(api.getScheduleAsync).not.toHaveBeenCalled();

      TestBed.inject(UiStateService).snapshotReceived();
      await settle();
      expect(api.getScheduleAsync).toHaveBeenCalledTimes(1);
    });
  });

  describe('Repeat (view-only) and day / group selection', () => {
    it('derives the initial Repeat from the data: Each day, Weekdays & weekend', async () => {
      await create({ day: 'mon' });
      expect(root.querySelector('hw-list-row .value')?.textContent?.trim()).toBe('Each day');
      fixture.destroy();
      TestBed.resetTestingModule();

      api.getScheduleAsync.mockResolvedValue(
        ok(makeSchedule(7, makeDays({ sat: [
          { ...PERIOD, start: 510 },
        ], sun: [
          { ...PERIOD, start: 510 },
        ] }))),
      );
      TestBed.configureTestingModule({
        providers: [
          provideRouter([]),
          { provide: HeatwiseApiService, useValue: api },
          { provide: BottomSheetService, useValue: sheets },
          { provide: DialogService, useValue: dialogs },
          { provide: SCHEDULE_LOCALE, useValue: 'en-GB' },
        ],
      });
      await create({ day: 'mon' });
      expect(root.querySelector('hw-list-row .value')?.textContent?.trim()).toBe('Weekdays & weekend');
      expect(root.querySelector('hw-segmented-control')).not.toBeNull();
      expect(chips()).toHaveLength(0);
    });

    it('derives Every day for a uniform week', async () => {
      api.getScheduleAsync.mockResolvedValue(ok(makeSchedule(7, makeDays())));
      await create();
      expect(root.querySelector('hw-list-row .value')?.textContent?.trim()).toBe('Every day');
    });

    it('offers the three Repeat choices with a sub-line each', async () => {
      await create({ day: 'mon' });
      const items = page['repeatItems']();
      expect(items.map(item => [
        item.label,
        item.detail,
      ])).toEqual([
        [
          'Same every day',
          'One schedule for the whole week',
        ],
        [
          'Weekdays & weekend',
          'Mon–Fri, then Sat–Sun',
        ],
        [
          'Different each day',
          'Set every day separately',
        ],
      ]);
    });

    it('changing Repeat only changes the view: not dirty, nothing to undo, no data conversion', async () => {
      await create({ day: 'mon' });
      const before = JSON.stringify(page['draft']()?.days());

      page['chooseRepeat']('all');
      await settle();
      expect(root.querySelector('hw-list-row .value')?.textContent?.trim()).toBe('Every day');
      expect(chips()).toHaveLength(0);
      expect(root.querySelector('hw-segmented-control')).toBeNull();
      expect(page['groupLabel']()).toBe('Every day');

      page['chooseRepeat']('split');
      await settle();
      expect(root.querySelector('hw-segmented-control')).not.toBeNull();

      expect(JSON.stringify(page['draft']()?.days())).toBe(before);
      expect(page['isDirty']()).toBe(false);
      expect(saveButton()?.disabled).toBe(true);
      expect(undoButton()?.disabled).toBe(true);
      expect(subtitle()?.textContent?.trim()).toBe('Living room');
    });

    it('shows seven day chips (M T W T F S S) with the selected one pressed, and switches day', async () => {
      await create({ day: 'mon' });
      expect(chips().map(chip => chip.textContent?.trim())).toEqual([
        'M',
        'T',
        'W',
        'T',
        'F',
        'S',
        'S',
      ]);
      expect(chips().map(chip => chip.getAttribute('aria-pressed'))).toEqual([
        'true',
        'false',
        'false',
        'false',
        'false',
        'false',
        'false',
      ]);
      expect(rows()).toHaveLength(1);

      chips()[3].click();
      await settle();
      expect(chips()[3].getAttribute('aria-pressed')).toBe('true');
      expect(rows()).toHaveLength(2);
      expect(root.querySelector('hw-list-group .header')?.textContent?.trim()).toBe('Thursday');
    });

    it('marks today on its chip', async () => {
      await create({ day: 'mon' });
      expect(chips().filter(chip => (chip.getAttribute('aria-label') ?? '').endsWith('today'))).toHaveLength(1);
    });

    it('Weekdays & weekend: a segmented control picks the group, and a group edit writes to every day of it', async () => {
      api.getScheduleAsync.mockResolvedValue(
        ok(makeSchedule(7, makeDays({ sat: [
          { ...PERIOD, start: 510 },
        ], sun: [
          { ...PERIOD, start: 510 },
        ] }))),
      );
      await create({ day: 'mon' });
      const options = () => Array.from(root.querySelectorAll<HTMLElement>('hw-segmented-control [role="radio"]'));
      expect(options().map(option => option.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
        'Weekdays Mon–Fri',
        'Weekend Sat–Sun',
      ]);

      options()[1].click();
      await settle();
      expect(rows()[0].querySelector('.range')?.textContent).toBe('08:30 – 22:00');

      segments()[0].click();
      await settle();
      press(handles()[1], 'ArrowRight');
      await settle();
      expect(rows()[0].querySelector('.range')?.textContent).toBe('08:30 – 22:15');
      const days = page['draft']()?.days() as ScheduleDays;
      expect(periodsOf(days, 'sat')[0].end).toBe(1335);
      expect(periodsOf(days, 'sun')[0].end).toBe(1335);
      expect(periodsOf(days, 'fri')[0].end).toBe(1320);
    });

    it('Every day: an edit writes all seven days', async () => {
      api.getScheduleAsync.mockResolvedValue(ok(makeSchedule(7, makeDays())));
      await create();
      segments()[0].click();
      await settle();
      press(handles()[0], 'ArrowRight');
      await settle();

      const days = page['draft']()?.days() as ScheduleDays;
      expect(WEEKDAYS.every(day => periodsOf(days, day)[0].start === 465)).toBe(true);
    });

    it('says "These days currently differ" when a group does and editing makes them all match', async () => {
      api.getScheduleAsync.mockResolvedValue(ok(makeSchedule(7, makeDays({ tue: [
        { ...PERIOD, end: 1200 },
      ] }))));
      await create({ day: 'mon' });
      page['chooseRepeat']('split');
      await settle();
      expect(footer()).toBe(
        'These days currently differ. Editing here makes them all match. Heating is off outside these times, 14 h 30 min a day.',
      );

      segments()[0].click();
      await settle();
      press(handles()[0], 'ArrowRight');
      await settle();
      expect(footer()).toBe('Heating is off outside these times, 14 h 15 min a day.');
      const days = page['draft']()?.days() as ScheduleDays;
      expect(periodsOf(days, 'tue')).toEqual(periodsOf(days, 'mon'));
    });

    it('tapping a day in "This week" opens that day (or its group)', async () => {
      await create({ day: 'mon' });
      const thursday = Array.from(root.querySelectorAll<HTMLElement>('hw-week-overview .row'))[3];
      thursday.click();
      await settle();
      expect(chips()[3].getAttribute('aria-pressed')).toBe('true');
    });

    it('honours ?day= for the first group shown', async () => {
      await create({ day: 'thu' });
      expect(chips()[3].getAttribute('aria-pressed')).toBe('true');
    });
  });

  describe('24-hour bar: selecting, dragging, keyboard and tap to add', () => {
    it('tapping a period selects it (two handles and an Edit period button) and tapping again clears it', async () => {
      await create({ day: 'mon' });
      expect(root.querySelector('.bar-caption')?.textContent).toContain(
        'Tap a period to adjust it, or a gap to add one',
      );

      segments()[0].click();
      await settle();
      expect(handles()).toHaveLength(2);
      expect(root.querySelector('.bar-caption')?.textContent).toContain('07:30 – 22:00');
      expect(root.querySelector('.bar-caption')?.textContent).toContain('Drag the ends to adjust');
      expect(root.querySelector('.bar-caption hw-button')?.textContent?.trim()).toBe('Edit period');
      expect(sheets.open).not.toHaveBeenCalled();

      segments()[0].click();
      await settle();
      expect(handles()).toHaveLength(0);
    });

    it('"Edit period" opens the sheet on the selected period', async () => {
      await create({ day: 'mon' });
      holdSheetOpen();
      segments()[0].click();
      await settle();
      clickByText('Edit period');
      await settle();
      expect(sheets.open).toHaveBeenCalledTimes(1);
      expect(sheetData().index()).toBe(0);
    });

    it('dragging an edge moves it in 15-minute steps and the whole drag is ONE undo step', async () => {
      await create({ day: 'mon' });
      segments()[0].click();
      await settle();
      const start = handles()[0];
      pointer(start, 'pointerdown', 450);
      pointer(start, 'pointermove', 420);
      pointer(start, 'pointermove', 392);
      await settle();
      expect(rows()[0].querySelector('.range')?.textContent).toBe('06:30 – 22:00');
      pointer(handles()[0], 'pointermove', 360);
      pointer(handles()[0], 'pointerup', 360);
      await settle();

      expect(rows()[0].querySelector('.range')?.textContent).toBe('06:00 – 22:00');
      expect(page['isDirty']()).toBe(true);
      undoButton()?.click();
      await settle();
      expect(rows()[0].querySelector('.range')?.textContent).toBe('07:30 – 22:00');
      expect(undoButton()?.disabled).toBe(true);
      expect(page['isDirty']()).toBe(false);
    });

    it('a drag that changes nothing records no undo step', async () => {
      await create({ day: 'mon' });
      segments()[0].click();
      await settle();
      const start = handles()[0];
      pointer(start, 'pointerdown', 450);
      pointer(start, 'pointermove', 450);
      pointer(start, 'pointerup', 450);
      await settle();
      expect(undoButton()?.disabled).toBe(true);
    });

    it('stops at the neighbouring period and at 15 minutes of length', async () => {
      await create({ day: 'thu' });
      segments()[1].click();
      await settle();
      pointer(handles()[0], 'pointerdown', 1140);
      pointer(handles()[0], 'pointermove', 100);
      pointer(handles()[0], 'pointerup', 100);
      await settle();
      expect(rows()[1].querySelector('.range')?.textContent).toBe('06:30 – 21:30');

      pointer(handles()[1], 'pointerdown', 1290);
      pointer(handles()[1], 'pointermove', 0);
      pointer(handles()[1], 'pointerup', 0);
      await settle();
      expect(rows()[1].querySelector('.range')?.textContent).toBe('06:30 – 06:45');
    });

    it('arrow keys on a handle move 15 minutes and every press is one undo step', async () => {
      await create({ day: 'mon' });
      await editMonday();
      press(handles()[0], 'ArrowLeft');
      await settle();
      expect(handles()[0].getAttribute('aria-valuetext')).toBe('07:00');

      undoButton()?.click();
      await settle();
      expect(undoButton()?.disabled).toBe(false);
      expect(rows()[0].querySelector('.range')?.textContent).toBe('07:15 – 22:00');
    });

    it('tapping a gap adds a 2 h period at 19° centred there, selects it and does not open the sheet', async () => {
      await create({ day: 'mon' });
      gapButtons()[1].dispatchEvent(new MouseEvent('click', { clientX: 1380, detail: 1, bubbles: true }));
      await settle();

      expect(sheets.open).not.toHaveBeenCalled();
      expect(rows()).toHaveLength(2);
      expect(rows()[1].querySelector('.temperature')?.textContent).toBe('19.0°');
      expect(handles()).toHaveLength(2);
      expect(rows()[1].textContent).toContain('When home');
      expect(page['isDirty']()).toBe(true);
    });

    it('ignores a tap on a gap that is too small', async () => {
      api.getScheduleAsync.mockResolvedValue(
        ok(makeSchedule(7, makeDays({ mon: [
          { ...PERIOD, start: 15, end: 1425 },
        ] }))),
      );
      await create({ day: 'mon' });
      gapButtons()[0].click();
      await settle();
      expect(rows()).toHaveLength(1);
      expect(page['isDirty']()).toBe(false);
    });

    it('shows the now line only on the bar of today', async () => {
      await create();
      const today = page['today']();
      const todayChip = chips()[WEEKDAYS.indexOf(today)];
      expect(todayChip.getAttribute('aria-pressed')).toBe('true');
      expect(root.querySelector('hw-day-bar .now')).not.toBeNull();

      chips()[(WEEKDAYS.indexOf(today) + 1) % 7].click();
      await settle();
      expect(root.querySelector('hw-day-bar .now')).toBeNull();
    });
  });

  describe('periods list, Add, Copy and the footer', () => {
    it('lists two-line rows and the footer with the heating total (no middots)', async () => {
      await create({ day: 'mon' });
      expect(rows()).toHaveLength(1);
      expect(rows()[0].querySelector('.range')?.textContent).toBe('07:30 – 22:00');
      expect(rows()[0].textContent).toContain('14 h 30 min');
      expect(rows()[0].textContent).toContain('When home');
      expect(rows()[0].querySelector('.temperature')?.textContent).toBe('21.5°');
      expect(footer()).toBe('Heating is off outside these times, 14 h 30 min a day.');
      expect(footer()).not.toContain('·');
    });

    it('says "Off all day" and "Add a period to heat this room." for an empty day', async () => {
      api.getScheduleAsync.mockResolvedValue(ok(makeSchedule(7, makeDays({ mon: [] }))));
      await create({ day: 'mon' });
      expect(root.querySelector('hw-period-list')?.textContent).toContain('Off all day');
      expect(footer()).toBe('Add a period to heat this room.');
    });

    it('tapping a row selects the period and opens the sheet with the contract data', async () => {
      await create({ day: 'thu' });
      holdSheetOpen();
      rows()[1].click();
      await settle();

      expect(sheets.open).toHaveBeenCalledTimes(1);
      const data = sheetData();
      expect(data.index()).toBe(1);
      expect(data.periods()).toHaveLength(2);
      expect(data.min).toBe(5);
      expect(data.max).toBe(25);
      expect(data.readOnly).toBe(false);
      expect(handles()).toHaveLength(2);
    });

    it('"Add heating period" puts 2 h at 19° in the largest gap and opens the sheet on the new period', async () => {
      await create({ day: 'mon' });
      holdSheetOpen();
      rowByText('Add heating period').click();
      await settle();

      expect(rows()).toHaveLength(2);
      expect(rows()[0].querySelector('.range')?.textContent).toBe('02:45 – 04:45');
      expect(rows()[0].querySelector('.temperature')?.textContent).toBe('19.0°');
      expect(sheets.open).toHaveBeenCalledTimes(1);
      expect(sheetData().index()).toBe(0);
      // The bar had no selection, so it gets none either.
      expect(handles()).toHaveLength(0);
      expect(undoButton()?.disabled).toBe(false);
    });

    it('"Add heating period" with no room left does nothing', async () => {
      api.getScheduleAsync.mockResolvedValue(
        ok(makeSchedule(7, makeDays({ mon: [
          { ...PERIOD, start: 15, end: 1425 },
        ] }))),
      );
      await create({ day: 'mon' });
      rowByText('Add heating period').click();
      await settle();
      expect(sheets.open).not.toHaveBeenCalled();
      expect(page['isDirty']()).toBe(false);
    });

    it('shows "Copy Monday to other days" only for Each day', async () => {
      await create({ day: 'mon' });
      expect(root.textContent).toContain('Copy Monday to other days');
      page['chooseRepeat']('all');
      await settle();
      expect(root.textContent).not.toContain('to other days');
    });

    it('copies the day to the chosen days as one undo step and shows "Copied to N days" with Undo', async () => {
      await create({ day: 'thu' });
      sheets.closedAsync.mockResolvedValueOnce([
        'mon',
        'tue',
      ]);
      rowByText('Copy Thursday to other days').click();
      await settle();

      expect(sheets.open.mock.calls[0][1].data).toEqual({ source: 'thu' });
      const days = page['draft']()?.days() as ScheduleDays;
      expect(periodsOf(days, 'mon')).toEqual(THURSDAY);
      expect(periodsOf(days, 'tue')).toEqual(THURSDAY);
      expect(periodsOf(days, 'wed')).toEqual([
        PERIOD,
      ]);
      const toast = toasts().find(t => t.message === 'Copied to 2 days');
      expect(toast?.action?.label).toBe('Undo');
      expect(toast?.durationMs).toBe(5000);

      toast?.action?.handler();
      await settle();
      expect(periodsOf(page['draft']()?.days() as ScheduleDays, 'mon')).toEqual([
        PERIOD,
      ]);
      expect(page['isDirty']()).toBe(false);
    });

    it('does nothing when the copy sheet is cancelled or no day was chosen', async () => {
      await create({ day: 'thu' });
      rowByText('Copy Thursday to other days').click();
      await settle();
      sheets.closedAsync.mockResolvedValueOnce([]);
      rowByText('Copy Thursday to other days').click();
      await settle();
      expect(page['isDirty']()).toBe(false);
      expect(toasts()).toHaveLength(0);
    });
  });

  describe('period sheet contract', () => {
    it('apply() runs an edit on the group, records one undo step and moves the selection', async () => {
      await create({ day: 'mon' });
      holdSheetOpen();
      rows()[0].click();
      await settle();
      const data = sheetData();

      expect(data.apply(periods => splitPeriod(periods, 0))).toBe(true);
      await settle();
      expect(data.periods()).toHaveLength(2);
      expect(data.index()).toBe(0);
      expect(rows()).toHaveLength(2);

      expect(data.apply(periods => mergeWithNext(periods, 0))).toBe(true);
      await settle();
      expect(data.periods()).toHaveLength(1);
      expect(data.apply(() => null)).toBe(false);

      // Two edits, two steps.
      undoButton()?.click();
      await settle();
      expect(rows()).toHaveLength(2);
      undoButton()?.click();
      await settle();
      expect(rows()).toHaveLength(1);
      expect(page['isDirty']()).toBe(false);
    });

    it('apply() on a Repeat group writes every day of it', async () => {
      api.getScheduleAsync.mockResolvedValue(ok(makeSchedule(7, makeDays())));
      await create();
      holdSheetOpen();
      rows()[0].click();
      await settle();
      sheetData().apply(periods => splitPeriod(periods, 0));
      const days = page['draft']()?.days() as ScheduleDays;
      expect(WEEKDAYS.every(day => periodsOf(days, day).length === 2)).toBe(true);
    });

    it('a sheet that closed with "deleted" shows the "Period deleted" toast and its Undo brings the period back', async () => {
      await create({ day: 'mon' });
      let closeSheet: (result: 'deleted') => void = () => undefined;
      sheets.closedAsync.mockReturnValueOnce(
        new Promise(resolve => {
          closeSheet = resolve;
        }),
      );
      rows()[0].click();
      await settle();
      sheetData().apply(periods => deletePeriod(periods, 0));
      closeSheet('deleted');
      await settle();

      expect(root.querySelectorAll('hw-period-list button')).toHaveLength(0);
      expect(root.textContent).toContain('Off all day');
      const toast = toasts().find(t => t.message === 'Period deleted');
      expect(toast?.action?.label).toBe('Undo');
      expect(handles()).toHaveLength(0);

      toast?.action?.handler();
      await settle();
      expect(rows()).toHaveLength(1);
      expect(page['isDirty']()).toBe(false);
    });

    it('new periods (tap on a gap, Add heating period) default to "Only when someone\u2019s home" on', async () => {
      await create({ day: 'mon' });
      holdSheetOpen();
      gapButtons()[1].dispatchEvent(new MouseEvent('click', { clientX: 1380, detail: 1, bubbles: true }));
      await settle();
      rowByText('Add heating period').click();
      await settle();

      const days = page['draft']()?.days() as ScheduleDays;
      const periods = periodsOf(days, 'mon');
      expect(periods).toHaveLength(3);
      expect(periods.filter(period => period.target === 19).every(period => period.respectPresence)).toBe(true);
      expect(periods.filter(period => period.target === 19)).toHaveLength(2);
      expect(
        (days.mon).every(block => block.respect_presence !== false),
      ).toBe(true);
    });

    it('passes the room presence settings to the sheet, falling back to the settings away temperature', async () => {
      api.getRoomAsync.mockResolvedValue(
        success({ room: { away_temp: null, presence_enabled: true } } as never),
      );
      api.getSettingsAsync.mockResolvedValue(
        success({ settings: { general: { away_temp_default: 16 } } } as never),
      );
      await create({ day: 'mon' });
      holdSheetOpen();
      rows()[0].click();
      await settle();

      expect(sheetData().presenceEnabled).toBe(true);
      expect(sheetData().awayTemp).toBe(16);
    });

    it('prefers the room away temperature and does not read the settings', async () => {
      api.getRoomAsync.mockResolvedValue(
        success({ room: { away_temp: 14.5, presence_enabled: false } } as never),
      );
      await create({ day: 'mon' });
      holdSheetOpen();
      rows()[0].click();
      await settle();

      expect(sheetData().presenceEnabled).toBe(false);
      expect(sheetData().awayTemp).toBe(14.5);
      expect(api.getSettingsAsync).not.toHaveBeenCalled();
    });

    it('an undo from outside sets the sheet index to null', async () => {
      await create({ day: 'mon' });
      holdSheetOpen();
      rows()[0].click();
      await settle();
      sheetData().apply(periods => splitPeriod(periods, 0));
      await settle();
      undoButton()?.click();
      await settle();
      expect(sheetData().index()).toBeNull();
    });
  });

  describe('Undo, Save and Discard', () => {
    it('Undo is an icon button, enabled only with something to undo, and undoes one step', async () => {
      await create({ day: 'mon' });
      expect(undoButton()?.getAttribute('aria-label')).toBe('Undo last change');
      expect(undoButton()?.disabled).toBe(true);

      await editMonday();
      expect(undoButton()?.disabled).toBe(false);
      undoButton()?.click();
      await settle();
      expect(undoButton()?.disabled).toBe(true);
      expect(handles()).toHaveLength(0);
    });

    it('Save is enabled only when something changed, and sends the blocks of all seven days with the revision', async () => {
      await create({ day: 'mon' });
      expect(saveButton()?.textContent?.trim()).toBe('Save');
      expect(saveButton()?.disabled).toBe(true);

      await editMonday();
      expect(saveButton()?.disabled).toBe(false);
      expect(subtitle()?.textContent?.trim()).toBe('Unsaved changes');
      expect(subtitle()?.classList.contains('unsaved')).toBe(true);

      saveButton()?.click();
      await settle();
      expect(api.setScheduleAsync).toHaveBeenCalledTimes(1);
      const [
        roomId,
        days,
        revision,
      ] = api.setScheduleAsync.mock.calls[0];
      expect(roomId).toBe('r1');
      expect(revision).toBe(7);
      expect(Object.keys(days).sort()).toEqual([
        ...WEEKDAYS,
      ].sort());
      expect(days.mon).toEqual([
        { start: '00:00', target: 'off' },
        { start: '07:15', target: 21.5 },
        { start: '22:00', target: 'off' },
      ]);
      expect(days.tue).toEqual(periodsToBlocks([
        PERIOD,
      ]));
      expect(api.setScheduleAsync.mock.calls[0]).toHaveLength(3);
    });

    it('after a save the history is cleared, the subtitle says "Schedule saved" and nothing stays unsaved', async () => {
      await create({ day: 'mon' });
      await editMonday();
      saveButton()?.click();
      await settle();

      expect(subtitle()?.textContent?.trim()).toBe('Schedule saved');
      expect(undoButton()?.disabled).toBe(true);
      expect(saveButton()?.disabled).toBe(true);
      expect(handles()).toHaveLength(0);
      expect(TestBed.inject(UnsavedChangesService).isDirty('schedule:r1')).toBe(false);
      // The next edit takes the subtitle back to "Unsaved changes".
      segments()[0].click();
      await settle();
      press(handles()[0], 'ArrowLeft');
      await settle();
      expect(subtitle()?.textContent?.trim()).toBe('Unsaved changes');
    });

    it('keeps Save disabled while the controls are not live (IR-08, FR-526) and never sends then', async () => {
      await create({ day: 'mon' });
      await editMonday();
      TestBed.inject(UiStateService).socketDisconnected();
      await settle();
      expect(saveButton()?.disabled).toBe(true);

      await page['saveAsync']();
      expect(api.setScheduleAsync).not.toHaveBeenCalled();
    });

    it('Back with unsaved changes opens the Discard alert; Keep editing leaves everything as it is', async () => {
      await create({ day: 'mon' });
      await editMonday();
      expect(backControl()?.tagName).toBe('BUTTON');
      dialogs.confirmAsync.mockResolvedValueOnce(false);
      backControl()?.click();
      await settle();

      expect(dialogs.confirmAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Discard changes?',
          message: 'Your edits to the Living room schedule haven’t been saved.',
          cancelLabel: 'Keep editing',
          destructive: true,
        }),
      );
      expect(page['isDirty']()).toBe(true);
    });

    it('Discard restores the saved data, clears the history and stays on the screen', async () => {
      await create({ day: 'mon' });
      await editMonday();
      backControl()?.click();
      await settle();

      expect(page['isDirty']()).toBe(false);
      expect(rows()[0].querySelector('.range')?.textContent).toBe('07:30 – 22:00');
      expect(undoButton()?.disabled).toBe(true);
      expect(handles()).toHaveLength(0);
      expect(root.querySelector('hw-day-bar')).not.toBeNull();
    });

    it('Back on a clean screen is a plain link to the room and asks nothing', async () => {
      await create({ day: 'mon' });
      expect(backControl()?.tagName).toBe('A');
      expect(backControl()?.getAttribute('href')).toContain('r1');
      await page['backAsync']();
      expect(dialogs.confirmAsync).not.toHaveBeenCalled();
    });
  });

  describe('save errors: invalid schedule and conflicts', () => {
    it('keeps the draft and names the day and block on invalid_schedule (FR-202, FR-520)', async () => {
      api.setScheduleAsync.mockResolvedValueOnce(
        failure('invalid_schedule', 'invalid', {
          violations: [
            { day: 'mon', index: 1, rule: 'SCH-3' },
            { day: 'tue', index: 0, rule: 'SCH-2' },
          ],
        }),
      );
      await create({ day: 'mon' });
      await editMonday();
      saveButton()?.click();
      await settle();

      expect(root.textContent).toContain('The schedule was not saved');
      expect(root.textContent).toContain('Monday, block 2: Blocks must start in time order.');
      // The violation of another day shows next to that day only.
      expect(root.textContent).not.toContain('Tuesday, block 1');
      expect(TestBed.inject(UnsavedChangesService).isDirty('schedule:r1')).toBe(true);
      expect(rows()[0].querySelector('.range')?.textContent).toBe('07:15 – 22:00');

      chips()[1].click();
      await settle();
      expect(root.textContent).toContain('Tuesday, block 1: The first block of a day must start at midnight.');
      const flags = Array.from(root.querySelectorAll('hw-week-overview .flag')).map(flag => flag.textContent?.trim());
      expect(flags.slice(0, 3)).toEqual([
        'Has a problem',
        'Has a problem',
        '',
      ]);
    });

    it('drops the violations as soon as the draft is edited again', async () => {
      api.setScheduleAsync.mockResolvedValueOnce(
        failure('invalid_schedule', 'invalid', { violations: [
          { day: 'mon', index: 1, rule: 'SCH-3' },
        ] }),
      );
      await create({ day: 'mon' });
      await editMonday();
      saveButton()?.click();
      await settle();
      expect(root.textContent).toContain('The schedule was not saved');

      press(handles()[0], 'ArrowLeft');
      await settle();
      expect(root.textContent).not.toContain('The schedule was not saved');
    });

    it('shows the server answer for other errors without retrying (IR-14)', async () => {
      api.setScheduleAsync.mockResolvedValueOnce(failure('unauthorized'));
      await create({ day: 'mon' });
      await editMonday();
      saveButton()?.click();
      await settle();

      expect(api.setScheduleAsync).toHaveBeenCalledTimes(1);
      expect(toasts().some(toast => toast.message.includes('Home Assistant administrator'))).toBe(true);
    });

    function currentOnServer(): Schedule {
      const days = eachDays();
      days.mon = periodsToBlocks([
        { ...PERIOD, start: 420 },
      ]);
      return makeSchedule(9, days);
    }

    async function conflict(choice: 'reload' | 'overwrite' | undefined): Promise<void> {
      api.setScheduleAsync.mockResolvedValueOnce(
        failure('revision_conflict', 'conflict', { current: currentOnServer() as unknown as Record<string, unknown> }),
      );
      dialogs.closedAsync.mockResolvedValueOnce(choice);
      await create({ day: 'mon' });
      await editMonday();
      saveButton()?.click();
      await settle();
    }

    it('offers Reload and Overwrite in a dialog that names what happened', async () => {
      await conflict(undefined);
      expect(dialogs.open).toHaveBeenCalledTimes(1);
      expect(root.textContent).toContain('This schedule was changed elsewhere');
    });

    it('Reload replaces the draft with the server current schedule and sends nothing more', async () => {
      await conflict('reload');

      expect(api.setScheduleAsync).toHaveBeenCalledTimes(1);
      expect(rows()[0].querySelector('.range')?.textContent).toBe('07:00 – 22:00');
      expect(TestBed.inject(UnsavedChangesService).isDirty('schedule:r1')).toBe(false);
      expect(root.textContent).not.toContain('Resolve');
    });

    it('Overwrite sends the same draft again with the current revision from data.current', async () => {
      await conflict('overwrite');

      expect(api.setScheduleAsync).toHaveBeenCalledTimes(2);
      const [
        , days,
        revision,
      ] = api.setScheduleAsync.mock.calls[1];
      expect(revision).toBe(9);
      expect(periodsOf(days, 'mon')[0].start).toBe(435);
    });

    it('Keep editing leaves the draft and a "Resolve" banner that reopens the dialog', async () => {
      await conflict(undefined);

      expect(rows()[0].querySelector('.range')?.textContent).toBe('07:15 – 22:00');
      expect(root.querySelector('hw-banner')?.textContent).toContain('This schedule was changed elsewhere');

      dialogs.closedAsync.mockResolvedValueOnce('reload');
      const resolve = Array.from(root.querySelectorAll<HTMLElement>('hw-banner button')).find(el =>
        (el.textContent ?? '').includes('Resolve'),
      ) as HTMLElement;
      resolve.click();
      await settle();
      expect(dialogs.open).toHaveBeenCalledTimes(2);
    });

    it('fetches the current schedule when the error carries no data.current', async () => {
      api.setScheduleAsync.mockResolvedValueOnce(failure('revision_conflict'));
      dialogs.closedAsync.mockResolvedValueOnce('overwrite');
      await create({ day: 'mon' });
      await editMonday();
      api.getScheduleAsync.mockResolvedValueOnce(ok(makeSchedule(12)));
      saveButton()?.click();
      await settle();

      expect(api.setScheduleAsync.mock.calls[1][2]).toBe(12);
    });
  });

  describe('NAV-09 / SW-09 unsaved changes', () => {
    it('registers the draft as unsaved so the leave guard, beforeunload and the "updated" reload defer', async () => {
      const unsaved = TestBed.inject(UnsavedChangesService);
      await create({ day: 'mon' });
      expect(unsaved.hasUnsavedChanges()).toBe(false);

      await editMonday();
      expect(unsaved.isDirty(page.unsavedChangesKey)).toBe(true);

      undoButton()?.click();
      await settle();
      expect(unsaved.hasUnsavedChanges()).toBe(false);
    });

    it('asks "Discard changes?" on leaving with edits and stays when the user keeps editing', async () => {
      await create({ day: 'mon' });
      await editMonday();
      dialogs.confirmAsync.mockResolvedValueOnce(false);

      const stay = await TestBed.runInInjectionContext(() =>
        unsavedChangesGuard(page, {} as ActivatedRouteSnapshot, {} as RouterStateSnapshot, {} as RouterStateSnapshot),
      );

      expect(stay).toBe(false);
      expect(dialogs.confirmAsync).toHaveBeenCalledWith(expect.objectContaining({ title: 'Discard changes?' }));
      expect(TestBed.inject(UnsavedChangesService).isDirty('schedule:r1')).toBe(true);
    });

    it('lets the user leave without a question when nothing changed', async () => {
      await create({ day: 'mon' });
      const leave = await TestBed.runInInjectionContext(() =>
        unsavedChangesGuard(page, {} as ActivatedRouteSnapshot, {} as RouterStateSnapshot, {} as RouterStateSnapshot),
      );
      expect(leave).toBe(true);
      expect(dialogs.confirmAsync).not.toHaveBeenCalled();
    });

    it('clears the registry when the page is destroyed', async () => {
      await create({ day: 'mon' });
      await editMonday();
      fixture.destroy();
      expect(TestBed.inject(UnsavedChangesService).hasUnsavedChanges()).toBe(false);
    });

    it('is wired to the unsaved-changes guard on its route', () => {
      expect(scheduleRoutes[0].canDeactivate).toContain(unsavedChangesGuard);
    });
  });

  describe('FR-208 / IR-13 / DF-03 read-only for non-admins', () => {
    it('shows the schedule without handles, Save, Undo, Add or Copy and says it is view only', async () => {
      await create({ admin: false, day: 'mon' });

      expect(root.querySelector('hw-day-bar')).not.toBeNull();
      expect(handles()).toHaveLength(0);
      expect(segments().every(segment => segment.disabled)).toBe(true);
      expect(saveButton()).toBeNull();
      expect(undoButton()).toBeNull();
      expect(root.querySelectorAll('hw-period-list button')).toHaveLength(0);
      expect(root.textContent).not.toContain('Add heating period');
      expect(root.textContent).not.toContain('to other days');
      expect(root.textContent).toContain('View only');
    });

    it('can still look at other days (navigation is not a command)', async () => {
      await create({ admin: false, day: 'mon' });
      chips()[3].click();
      await settle();
      expect(rows()).toHaveLength(2);
    });

    it('never sends a command, even if edits or a save are requested directly', async () => {
      await create({ admin: false, day: 'mon' });
      await page['saveAsync']();
      await page['copyAsync']();
      page['selectPeriod'](0);
      page['tapGap'](100);
      page['addPeriod']();
      page['onEdgeNudged']({ index: 0, edge: 'start', minutes: 435 });

      expect(api.setScheduleAsync).not.toHaveBeenCalled();
      expect(sheets.open).not.toHaveBeenCalled();
      expect(TestBed.inject(UnsavedChangesService).hasUnsavedChanges()).toBe(false);
    });
  });

  describe('design decision: the fallback schedule is not editable in MVP', () => {
    it('only ever reads and writes the room schedule: no kind parameter, no fallback route or text', async () => {
      await create({ day: 'mon' });
      await editMonday();
      saveButton()?.click();
      await settle();

      expect(api.getScheduleAsync.mock.calls.every(call => call.length === 1)).toBe(true);
      expect(api.setScheduleAsync.mock.calls.every(call => call.length === 3)).toBe(true);
      expect(scheduleRoutes.map(route => route.path)).toEqual([
        'room/:id/schedule',
      ]);
      expect((root.textContent ?? '').toLowerCase()).not.toContain('fallback');
    });
  });
});
