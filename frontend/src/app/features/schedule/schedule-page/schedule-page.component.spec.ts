import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRouteSnapshot, RouterStateSnapshot } from '@angular/router';
import { ApiResult, failure, success } from '../../../core/api/api-error';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import { WEEKDAYS } from '../../../core/api/models/common';
import { ScheduleResult } from '../../../core/api/models/commands';
import { Schedule, ScheduleBlock, ScheduleDays, ScheduleDaysInput } from '../../../core/api/models/config';
import { unsavedChangesGuard } from '../../../core/guards/unsaved-changes.guard';
import { NavigationService } from '../../../core/navigation/navigation.service';
import { UnsavedChangesService } from '../../../core/navigation/unsaved-changes.service';
import { HeatwiseStore } from '../../../core/state/heatwise-store';
import { makeRoom } from '../../rooms/testing/room-fixtures';
import { makeRoomState, makeSnapshot } from '../../../core/testing/fixtures';
import { UiStateService } from '../../../core/ui-state/ui-state.service';
import { BottomSheetService, DialogService, ToastService } from '../../../shared/ui';
import { BlockSheetComponent } from '../block-sheet/block-sheet.component';
import { CopyDaysSheetComponent } from '../copy-days-sheet/copy-days-sheet.component';
import { SCHEDULE_LOCALE } from '../model/schedule-format.service';
import { scheduleRoutes } from '../schedule.routes';
import { SchedulePageComponent } from './schedule-page.component';

const DAY: ScheduleBlock[] = [
  { start: '00:00', target: 17 },
  { start: '06:30', target: 21 },
  { start: '08:00', target: 'off' },
  { start: '17:00', target: 21 },
];

function makeDays(): ScheduleDays {
  const days = {} as ScheduleDays;
  for (const day of WEEKDAYS)
    days[day] = DAY.map(block => ({ ...block }));

  return days;
}

function makeSchedule(revision: number, days: ScheduleDays = makeDays()): Schedule {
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

describe('S-03 schedule editor page', () => {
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
  let nav: {
    replaceQueryParamsAsync: ReturnType<typeof vi.fn>;
    pushQueryParamsAsync: ReturnType<typeof vi.fn>;
    historyBack: ReturnType<typeof vi.fn>;
    goBackAsync: ReturnType<typeof vi.fn>;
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
  }

  const saveButton = () => root.querySelector<HTMLElement>('hw-page-header hw-button');
  const dirtySlot = () => root.querySelector('.dirty-slot') as HTMLElement;
  const handles = () => Array.from(root.querySelectorAll<HTMLElement>('.handle'));
  const press = (element: HTMLElement, key: string) =>
    element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  const clickByText = (text: string): HTMLElement => {
    const control = Array.from(root.querySelectorAll<HTMLElement>('hw-button')).find(
      el => (el.textContent ?? '').trim() === text,
    );
    if (control === undefined)
      throw new Error(`No button "${text}"`);

    (control.querySelector('button') as HTMLElement).click();
    return control;
  };
  const isInactive = (el: HTMLElement | null) => el?.classList.contains('hw-inactive') === true;

  async function editFirstBoundary(): Promise<void> {
    press(handles()[0], 'ArrowRight');
    await settle();
  }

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
    nav = {
      replaceQueryParamsAsync: vi.fn(() => Promise.resolve(true)),
      pushQueryParamsAsync: vi.fn(() => Promise.resolve(true)),
      historyBack: vi.fn(),
      goBackAsync: vi.fn(() => Promise.resolve()),
    };
    sheets = { open: vi.fn(() => ({})), closedAsync: vi.fn(() => Promise.resolve(undefined)) };
    dialogs = {
      open: vi.fn(() => ({})),
      closedAsync: vi.fn(() => Promise.resolve(undefined)),
      confirmAsync: vi.fn(() => Promise.resolve(true)),
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: HeatwiseApiService, useValue: api },
        { provide: NavigationService, useValue: nav },
        { provide: BottomSheetService, useValue: sheets },
        { provide: DialogService, useValue: dialogs },
        { provide: SCHEDULE_LOCALE, useValue: 'en-GB' },
      ],
    });
  });

  describe('FR-518 loading and the week overview', () => {
    it('loads the room schedule (kind room only) and shows seven day strips under the room name', async () => {
      await create();

      expect(api.getScheduleAsync).toHaveBeenCalledWith('r1');
      expect(root.querySelector('h1')?.textContent).toContain('Living room');
      expect(root.querySelectorAll('hw-week-overview hw-day-strip')).toHaveLength(7);
    });

    it('shows a skeleton while loading and a retry after a failed load', async () => {
      api.getScheduleAsync.mockResolvedValueOnce(failure('home_assistant_error'));
      await create();
      expect(root.textContent).toContain('The schedule could not be loaded');

      clickByText('Retry');
      await settle();
      expect(api.getScheduleAsync).toHaveBeenCalledTimes(2);
      expect(root.querySelectorAll('hw-day-strip')).toHaveLength(7);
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

    it("notes HA's time zone when it differs from the device zone (IR-16)", async () => {
      await create();
      const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const other = device === 'Pacific/Auckland' ? 'Europe/Berlin' : 'Pacific/Auckland';
      TestBed.inject(HeatwiseStore).applySnapshot(makeSnapshot({ time_zone: other }));
      await settle();
      expect(root.querySelector('.note')?.textContent).toContain(
        `Times shown in Home Assistant's time zone (${other})`,
      );

      TestBed.inject(HeatwiseStore).applySnapshot(makeSnapshot({ time_zone: device }));
      await settle();
      expect(root.querySelector('.note')).toBeNull();
    });
  });

  describe('NAV-10 day navigation: week -> day pushes, day -> day replaces', () => {
    const openThursday = async () => {
      (root.querySelectorAll('hw-day-strip button.strip')[3] as HTMLElement).click();
      fixture.componentRef.setInput('day', 'thu');
      await settle();
    };

    it('pushes one history entry when a day is opened from the week overview', async () => {
      await create();
      await openThursday();

      expect(nav.pushQueryParamsAsync).toHaveBeenCalledWith({ day: 'thu' });
      expect(nav.replaceQueryParamsAsync).not.toHaveBeenCalled();
      expect(root.querySelector('hw-boundary-strip')).not.toBeNull();
      expect(root.querySelector('.day-title')?.textContent).toContain('Thursday');
    });

    it('pushes only one entry when a week strip is tapped twice before the day view shows', async () => {
      await create();
      const strip = root.querySelectorAll('hw-day-strip button.strip')[3] as HTMLElement;
      strip.click();
      strip.click();

      expect(nav.pushQueryParamsAsync).toHaveBeenCalledTimes(1);
    });

    it('lets the header back arrow in the day view go through the navigation service (history.back when in-app)', async () => {
      await create();
      await openThursday();

      (root.querySelector('hw-page-header hw-icon-button button') as HTMLElement).click();

      expect(nav.goBackAsync).toHaveBeenCalledTimes(1);
    });

    it('replaces when switching days inside the day view', async () => {
      await create();
      await openThursday();

      const wednesday = Array.from(root.querySelectorAll<HTMLElement>('.day-picker button')).find(el =>
        el.textContent?.includes('Wed'),
      ) as HTMLElement;
      wednesday.click();

      expect(nav.replaceQueryParamsAsync).toHaveBeenLastCalledWith({ day: 'wed' });
      expect(nav.pushQueryParamsAsync).toHaveBeenCalledTimes(1);
    });

    it('"All days" pops the pushed entry with history.back instead of pushing another', async () => {
      await create();
      await openThursday();

      clickByText('All days');

      expect(nav.historyBack).toHaveBeenCalledTimes(1);
      expect(nav.replaceQueryParamsAsync).not.toHaveBeenCalled();
      expect(nav.pushQueryParamsAsync).toHaveBeenCalledTimes(1);
    });

    it('"All days" replaces when the day view was opened directly by URL', async () => {
      await create({ day: 'mon' });

      clickByText('All days');

      expect(nav.historyBack).not.toHaveBeenCalled();
      expect(nav.replaceQueryParamsAsync).toHaveBeenLastCalledWith({ day: null });
    });

    it('shows the week view when Back removes ?day= and a later "All days" does not pop again', async () => {
      await create();
      await openThursday();

      fixture.componentRef.setInput('day', undefined);
      await settle();
      expect(root.querySelector('hw-week-overview')).not.toBeNull();

      // Forward again, now without a push of ours: "All days" falls back to replace.
      fixture.componentRef.setInput('day', 'thu');
      await settle();
      clickByText('All days');
      expect(nav.historyBack).not.toHaveBeenCalled();
      expect(nav.replaceQueryParamsAsync).toHaveBeenLastCalledWith({ day: null });
    });

    it('keeps unsaved edits when returning to the week view', async () => {
      await create();
      await openThursday();
      await editFirstBoundary();
      expect(dirtySlot().classList.contains('clean')).toBe(false);

      fixture.componentRef.setInput('day', undefined);
      await settle();
      expect(dirtySlot().classList.contains('clean')).toBe(false);
    });

    it('shows the week overview for an unknown ?day= value', async () => {
      await create({ day: 'someday' });
      expect(root.querySelector('hw-week-overview')).not.toBeNull();
      expect(root.querySelector('hw-boundary-strip')).toBeNull();
    });
  });

  describe('page heading and toolbar', () => {
    it('shows the room name as the heading and "Schedule" as the subtitle, in the week and day view', async () => {
      await create();
      expect(root.querySelector('h1')?.textContent?.trim()).toBe('Living room');
      expect(root.querySelector('.subtitle')?.textContent?.trim()).toBe('Schedule');
      expect(root.textContent).not.toContain('·');
      expect(root.textContent).not.toContain('Week overview');

      fixture.componentRef.setInput('day', 'mon');
      await settle();
      expect(root.querySelector('h1')?.textContent?.trim()).toBe('Living room');
      expect(root.querySelector('.subtitle')?.textContent?.trim()).toBe('Schedule');
      expect(root.querySelector('.day-title')?.textContent).toContain('Monday');
    });

    it('groups Undo and Cancel in one toolbar-actions wrapper', async () => {
      await create({ day: 'mon' });
      const group = root.querySelector('.toolbar .toolbar-actions') as HTMLElement;
      const labels = Array.from(group.querySelectorAll('hw-button')).map(el => el.textContent?.trim());
      expect(labels).toEqual([
        'Undo',
        'Cancel',
      ]);
    });
  });

  describe('FR-518 day editor on the local draft', () => {
    it('opens the block sheet with the block, the room range and the unit when a block is tapped (NAV-08)', async () => {
      await create({ day: 'mon' });

      (root.querySelectorAll('hw-boundary-strip button.block')[1] as HTMLElement).click();

      expect(sheets.open).toHaveBeenCalledTimes(1);
      const [
        component,
        config,
      ] = sheets.open.mock.calls[0] as [unknown, { data: Record<string, unknown> }];
      expect(component).toBe(BlockSheetComponent);
      expect(config.data).toMatchObject({ day: 'mon', index: 1, min: 5, max: 25, unit: '°C' });
    });

    it('passes the room presence setting and away temperature to the block sheet', async () => {
      api.getRoomAsync.mockResolvedValue(
        success({ room: makeRoom('r1', 'Living room', { presence_enabled: true, away_temp: 16 }) }),
      );
      await create({ day: 'mon' });

      (root.querySelectorAll('hw-boundary-strip button.block')[1] as HTMLElement).click();

      const [
        , config,
      ] = sheets.open.mock.calls[0] as [unknown, { data: Record<string, unknown> }];
      expect(config.data).toMatchObject({ presenceEnabled: true, awayTemp: 16 });
      expect(api.getSettingsAsync).not.toHaveBeenCalled();
    });

    it('falls back to the household away default, and reports presence disabled', async () => {
      api.getRoomAsync.mockResolvedValue(
        success({ room: makeRoom('r1', 'Living room', { presence_enabled: false, away_temp: null }) }),
      );
      api.getSettingsAsync.mockResolvedValue(
        success({ settings: { general: { away_temp_default: 15 } } }),
      );
      await create({ day: 'mon' });

      (root.querySelectorAll('hw-boundary-strip button.block')[1] as HTMLElement).click();

      const [
        , config,
      ] = sheets.open.mock.calls[0] as [unknown, { data: Record<string, unknown> }];
      expect(config.data).toMatchObject({ presenceEnabled: false, awayTemp: 15 });
    });

    it('drops the previous room\'s presence data when the page moves to another room, and ignores a late answer', async () => {
      api.getRoomAsync.mockResolvedValue(
        success({ room: makeRoom('r1', 'Living room', { presence_enabled: false, away_temp: 16 }) }),
      );
      await create({ day: 'mon' });
      TestBed.inject(HeatwiseStore).applySnapshot(
        makeSnapshot({
          user: { id: 'u1', is_admin: true, can_control: true },
          rooms: [
            makeRoomState('r1', 'Living room'),
            makeRoomState('r2', 'Study'),
          ],
        }),
      );

      let answerLate: (value: unknown) => void = () => undefined;
      api.getRoomAsync.mockReturnValue(new Promise(resolve => (answerLate = resolve)));
      fixture.componentRef.setInput('id', 'r2');
      await settle();

      (root.querySelectorAll('hw-boundary-strip button.block')[1] as HTMLElement).click();
      const [
        , pending,
      ] = sheets.open.mock.calls[0] as [unknown, { data: Record<string, unknown> }];
      expect(pending.data['presenceEnabled']).toBeUndefined();
      expect(pending.data['awayTemp']).toBeNull();

      // A late answer for the room the page already left must not land.
      fixture.componentRef.setInput('id', 'r1');
      api.getRoomAsync.mockResolvedValue(failure('home_assistant_error'));
      await settle();
      answerLate(success({ room: makeRoom('r2', 'Study', { presence_enabled: false, away_temp: 12 }) }));
      await settle();
      (root.querySelectorAll('hw-boundary-strip button.block')[1] as HTMLElement).click();
      const [
        , after,
      ] = sheets.open.mock.calls[1] as [unknown, { data: Record<string, unknown> }];
      expect(after.data['presenceEnabled']).toBeUndefined();
    });

    it('leaves the presence data undefined when the room cannot be read', async () => {
      await create({ day: 'mon' });

      (root.querySelectorAll('hw-boundary-strip button.block')[1] as HTMLElement).click();

      const [
        , config,
      ] = sheets.open.mock.calls[0] as [unknown, { data: Record<string, unknown> }];
      expect(config.data['presenceEnabled']).toBeUndefined();
    });

    it('moves a boundary by the keyboard in 15-minute steps on the draft, nothing is sent (IR-22)', async () => {
      await create({ day: 'mon' });
      await editFirstBoundary();

      expect(handles()[0].getAttribute('aria-valuetext')).toBe('06:45');
      expect(api.setScheduleAsync).not.toHaveBeenCalled();
      expect(dirtySlot().classList.contains('clean')).toBe(false);
    });

    it('keeps the toolbar and the unsaved indicator rendered in both clean and dirty states so nothing above the strip moves (IR-20)', async () => {
      await create({ day: 'mon' });
      const toolbar = root.querySelector('.toolbar') as HTMLElement;
      expect(toolbar.contains(dirtySlot())).toBe(true);
      expect(dirtySlot().classList.contains('clean')).toBe(true);
      expect(dirtySlot().getAttribute('aria-hidden')).toBe('true');

      await editFirstBoundary();
      expect(root.querySelector('.toolbar')).toBe(toolbar);
      expect(toolbar.contains(dirtySlot())).toBe(true);
      expect(dirtySlot().classList.contains('clean')).toBe(false);
      expect(dirtySlot().textContent).toContain('Unsaved changes');
    });

    it('adds a boundary where the add zone is tapped and splits that block', async () => {
      await create({ day: 'mon' });
      const track = root.querySelector('hw-boundary-strip .track') as HTMLElement;
      track.getBoundingClientRect = () => ({
        left: 0,
        width: 1440,
        top: 0,
        height: 64,
        right: 1440,
        bottom: 64,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      (root.querySelector('.add-zone') as HTMLElement).dispatchEvent(
        new MouseEvent('click', { clientX: 12 * 60, bubbles: true }),
      );
      await settle();

      expect(handles()).toHaveLength(4);
      expect(handles()[2].getAttribute('aria-valuetext')).toBe('12:00');
    });

    it('undoes the last change and Cancel discards all edits after the IR-11 confirmation', async () => {
      await create({ day: 'mon' });
      await editFirstBoundary();
      await editFirstBoundary();
      expect(handles()[0].getAttribute('aria-valuetext')).toBe('07:00');

      clickByText('Undo');
      await settle();
      expect(handles()[0].getAttribute('aria-valuetext')).toBe('06:45');

      clickByText('Cancel');
      await settle();
      expect(dialogs.confirmAsync).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Discard changes?', destructive: true }),
      );
      expect(handles()[0].getAttribute('aria-valuetext')).toBe('06:30');
      expect(dirtySlot().classList.contains('clean')).toBe(true);
    });

    it('copies the day to the chosen days in the draft and offers Undo while nothing else changed (FR-519)', async () => {
      sheets.closedAsync.mockResolvedValueOnce([
        'tue',
        'wed',
      ]);
      await create({ day: 'mon' });
      await editFirstBoundary();

      clickByText('Copy to…');
      await settle();

      expect(sheets.open.mock.calls[0][0]).toBe(CopyDaysSheetComponent);
      const toasts = TestBed.inject(ToastService);
      const copied = toasts.toasts().find(toast => toast.message.startsWith('Copied to'));
      expect(copied?.message).toBe('Copied to Tue, Wed');

      // Tuesday now has Monday's edited boundary.
      nav.replaceQueryParamsAsync.mockClear();
      fixture.componentRef.setInput('day', 'tue');
      await settle();
      expect(handles()[0].getAttribute('aria-valuetext')).toBe('06:45');

      toasts.runAction(copied?.id as number);
      await settle();
      expect(handles()[0].getAttribute('aria-valuetext')).toBe('06:30');
    });
  });

  describe('FR-206 / FR-520 save with expected_revision', () => {
    it('sends the whole schedule with the loaded revision, then shows it saved and returns to the week view', async () => {
      await create({ day: 'mon' });
      await editFirstBoundary();

      expect(isInactive(saveButton())).toBe(false);
      (saveButton()?.querySelector('button') as HTMLElement).click();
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
      expect((days.mon as ScheduleBlock[])[1].start).toBe('06:45');
      expect((days.tue as ScheduleBlock[])[1].start).toBe('06:30');
      expect(api.setScheduleAsync.mock.calls[0]).toHaveLength(3);
      expect(
        TestBed.inject(ToastService)
          .toasts()
          .some(toast => toast.message === 'Schedule saved'),
      ).toBe(true);
      expect(nav.replaceQueryParamsAsync).toHaveBeenLastCalledWith({ day: null });
      expect(TestBed.inject(UnsavedChangesService).isDirty('schedule:r1')).toBe(false);
    });

    it('keeps Save disabled with no changes and while the controls are not live (IR-08, FR-526)', async () => {
      await create({ day: 'mon' });
      expect(isInactive(saveButton())).toBe(true);

      await editFirstBoundary();
      expect(isInactive(saveButton())).toBe(false);

      TestBed.inject(UiStateService).socketDisconnected();
      await settle();
      expect(isInactive(saveButton())).toBe(true);

      await page['saveAsync']();
      expect(api.setScheduleAsync).not.toHaveBeenCalled();
    });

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
      await editFirstBoundary();
      (saveButton()?.querySelector('button') as HTMLElement).click();
      await settle();

      expect(root.textContent).toContain('The schedule was not saved');
      expect(root.textContent).toContain('Monday, block 2: Blocks must start in time order.');
      // The violation of another day is shown next to that day in the week view.
      expect(root.textContent).not.toContain('Tuesday, block 1');
      expect(TestBed.inject(UnsavedChangesService).isDirty('schedule:r1')).toBe(true);
      expect(handles()[0].getAttribute('aria-valuetext')).toBe('06:45');

      fixture.componentRef.setInput('day', undefined);
      await settle();
      expect(root.textContent).toContain('Tuesday, block 1: The first block of a day must start at midnight.');
      const problemDays = Array.from(root.querySelectorAll('hw-day-strip')).map(
        strip => strip.querySelector('.problem') !== null,
      );
      expect(problemDays).toEqual([
        true,
        true,
        false,
        false,
        false,
        false,
        false,
      ]);
    });

    it('drops the violations as soon as the draft is edited again', async () => {
      api.setScheduleAsync.mockResolvedValueOnce(
        failure('invalid_schedule', 'invalid', { violations: [
          { day: 'mon', index: 1, rule: 'SCH-3' },
        ] }),
      );
      await create({ day: 'mon' });
      await editFirstBoundary();
      (saveButton()?.querySelector('button') as HTMLElement).click();
      await settle();
      expect(root.textContent).toContain('The schedule was not saved');

      await editFirstBoundary();
      expect(root.textContent).not.toContain('The schedule was not saved');
    });

    it('shows the server answer for other errors without retrying (IR-14)', async () => {
      api.setScheduleAsync.mockResolvedValueOnce(failure('unauthorized'));
      await create({ day: 'mon' });
      await editFirstBoundary();
      (saveButton()?.querySelector('button') as HTMLElement).click();
      await settle();

      expect(api.setScheduleAsync).toHaveBeenCalledTimes(1);
      expect(
        TestBed.inject(ToastService)
          .toasts()
          .some(toast => toast.message.includes('Home Assistant administrator')),
      ).toBe(true);
    });
  });

  describe('FR-206 / FR-520 revision_conflict: Reload or Overwrite', () => {
    function currentOnServer(): Schedule {
      const days = makeDays();
      days.mon = [
        { start: '00:00', target: 18 },
        { start: '07:00', target: 21 },
      ];
      return makeSchedule(9, days);
    }

    async function conflict(choice: 'reload' | 'overwrite' | undefined): Promise<void> {
      api.setScheduleAsync.mockResolvedValueOnce(
        failure('revision_conflict', 'conflict', { current: currentOnServer() as unknown as Record<string, unknown> }),
      );
      dialogs.closedAsync.mockResolvedValueOnce(choice);
      await create({ day: 'mon' });
      await editFirstBoundary();
      (saveButton()?.querySelector('button') as HTMLElement).click();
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
      expect(handles()).toHaveLength(1);
      expect(handles()[0].getAttribute('aria-valuetext')).toBe('07:00');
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
      expect((days.mon as ScheduleBlock[])[1].start).toBe('06:45');
    });

    it('Keep editing leaves the draft and a "Resolve" banner that reopens the dialog', async () => {
      await conflict(undefined);

      expect(handles()[0].getAttribute('aria-valuetext')).toBe('06:45');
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
      await editFirstBoundary();
      api.getScheduleAsync.mockResolvedValueOnce(ok(makeSchedule(12)));
      (saveButton()?.querySelector('button') as HTMLElement).click();
      await settle();

      expect(api.setScheduleAsync.mock.calls[1][2]).toBe(12);
    });
  });

  describe('NAV-09 / SW-09 unsaved changes', () => {
    it('registers the draft as unsaved so the leave guard, beforeunload and the "updated" reload defer', async () => {
      const unsaved = TestBed.inject(UnsavedChangesService);
      await create({ day: 'mon' });
      expect(unsaved.hasUnsavedChanges()).toBe(false);

      await editFirstBoundary();
      expect(unsaved.isDirty(page.unsavedChangesKey)).toBe(true);
      expect(unsaved.hasUnsavedChanges()).toBe(true);

      clickByText('Undo');
      await settle();
      expect(unsaved.hasUnsavedChanges()).toBe(false);
    });

    it('asks "Discard changes?" on leaving with edits and stays when the user keeps editing', async () => {
      await create({ day: 'mon' });
      await editFirstBoundary();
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
      await editFirstBoundary();
      fixture.destroy();
      expect(TestBed.inject(UnsavedChangesService).hasUnsavedChanges()).toBe(false);
    });

    it('is wired to the unsaved-changes guard on its route', () => {
      expect(scheduleRoutes[0].canDeactivate).toContain(unsavedChangesGuard);
    });
  });

  describe('FR-208 / IR-13 / DF-03 read-only for non-admins', () => {
    it('shows the schedule without handles, Save, Copy, Undo or Cancel and says it is view only', async () => {
      await create({ admin: false, day: 'mon' });

      expect(root.querySelector('hw-boundary-strip')).not.toBeNull();
      expect(handles()).toHaveLength(0);
      expect(root.querySelector('.add-zone')).toBeNull();
      expect(root.querySelectorAll('hw-boundary-strip button')).toHaveLength(0);
      expect(saveButton()).toBeNull();
      const labels = Array.from(root.querySelectorAll('hw-button')).map(el => el.textContent?.trim());
      expect(labels).not.toContain('Copy to…');
      expect(labels).not.toContain('Undo');
      expect(labels).not.toContain('Cancel');
      expect(root.textContent).toContain('View only');
    });

    it('can still browse the days (navigation is not a command)', async () => {
      await create({ admin: false });
      (root.querySelectorAll('hw-day-strip button.strip')[1] as HTMLElement).click();
      expect(nav.pushQueryParamsAsync).toHaveBeenCalledWith({ day: 'tue' });
    });

    it('never sends a command, even if a save is requested directly', async () => {
      await create({ admin: false, day: 'mon' });
      await page['saveAsync']();
      await page['copyAsync']();
      page['openBlock'](0);
      page['onBoundaryMoved']({ index: 1, minutes: 450 });

      expect(api.setScheduleAsync).not.toHaveBeenCalled();
      expect(sheets.open).not.toHaveBeenCalled();
      expect(handles()).toHaveLength(0);
      expect(TestBed.inject(UnsavedChangesService).hasUnsavedChanges()).toBe(false);
    });
  });

  describe('design decision: the fallback schedule is not editable in MVP', () => {
    it('only ever reads and writes the room schedule: no kind parameter, no fallback route or text', async () => {
      await create({ day: 'mon' });
      await editFirstBoundary();
      (saveButton()?.querySelector('button') as HTMLElement).click();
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
