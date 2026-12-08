import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { ApiResult, failure, success } from '../../../core/api/api-error';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import { OverrideEnd } from '../../../core/api/models/common';
import { RoomStateResult } from '../../../core/api/models/commands';
import { RoomOverride, RoomState, Snapshot } from '../../../core/api/models/state';
import { HeatwiseStore } from '../../../core/state/heatwise-store';
import { makeRoomState, makeSnapshot } from '../../../core/testing/fixtures';
import { UiStateService } from '../../../core/ui-state/ui-state.service';
import { ToastService } from '../../../shared/ui';
import { DurationPickerComponent } from '../duration-picker/duration-picker.component';
import { DIAL_DEBOUNCE_MS, PENDING_MIN_VISIBLE_MS } from '../temperature-dial/temperature-dial.component';
import { RoomDetailPageComponent } from './room-detail-page.component';

interface Deferred {
  promise: Promise<ApiResult<RoomStateResult>>;
  resolve: (r: ApiResult<RoomStateResult>) => void;
}

function deferred(): Deferred {
  let resolve!: (r: ApiResult<RoomStateResult>) => void;
  const promise = new Promise<ApiResult<RoomStateResult>>(r => (resolve = r));
  return { promise, resolve };
}

const override = (patch: Partial<RoomOverride> = {}): RoomOverride => ({
  source: 'app',
  sub_source: null,
  label_key: 'manual',
  target: 23,
  end_type: 'until_next_block',
  ends_at: '2026-11-22T22:00:00Z',
  ...patch,
});

let roomPolicy: OverrideEnd | null = { type: 'until_next_block' };
let householdDefault: OverrideEnd = { type: 'until_next_block' };

function makeApi() {
  return {
    setOverrideAsync: vi.fn(() => Promise.resolve(success({ room_state: makeRoomState('r1', 'Living room') }))),
    resumeRoomAsync: vi.fn(() => Promise.resolve(success({ room_state: makeRoomState('r1', 'Living room') }))),
    startBoostAsync: vi.fn(() => Promise.resolve(success({ room_state: makeRoomState('r1', 'Living room') }))),
    __end: 0,
    getRoomAsync: vi.fn(() =>
      Promise.resolve(success({ room: { override_policy: roomPolicy }, schedule: {}, entities: {} })),
    ),
    getSettingsAsync: vi.fn(() =>
      Promise.resolve(
        success({ settings: { general: { boost_duration_min: 30, default_override_policy: householdDefault } } }),
      ),
    ),
    listRoomsAsync: vi.fn(() => Promise.resolve(success({ rooms: [] }))),
    restoreRoomAsync: vi.fn(() => Promise.resolve(success({ room: {}, dropped_zones: [] }))),
  };
}

interface Setup {
  fixture: ComponentFixture<RoomDetailPageComponent>;
  api: ReturnType<typeof makeApi>;
  store: HeatwiseStore;
  ui: UiStateService;
  toast: ToastService;
  el: HTMLElement;
  flush: () => Promise<void>;
}

async function setup(
  room: Partial<RoomState> | null = {},
  snapshot: Partial<Snapshot> = {},
  id = 'r1',
): Promise<Setup> {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-22T10:30:00Z'));
  const api = makeApi();
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: HeatwiseApiService, useValue: api },
    ],
  });
  const store = TestBed.inject(HeatwiseStore);
  const ui = TestBed.inject(UiStateService);
  store.applySnapshot(
    makeSnapshot({
      rooms: room === null ? [] : [
        makeRoomState('r1', 'Living room', room),
      ],
      ...snapshot,
    }),
  );
  ui.tokensFound();
  ui.socketReady();
  ui.snapshotReceived();

  const fixture = TestBed.createComponent(RoomDetailPageComponent);
  fixture.componentRef.setInput('id', id);
  const flush = async () => {
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
  };
  fixture.detectChanges();
  await flush();
  return {
    fixture,
    api,
    store,
    ui,
    toast: TestBed.inject(ToastService),
    el: fixture.nativeElement as HTMLElement,
    flush,
  };
}

const dial = (el: HTMLElement) => el.querySelector<HTMLElement>('[role="slider"]') as HTMLElement;
const press = (el: HTMLElement, key: string) =>
  dial(el).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
const button = (el: HTMLElement, text: string) =>
  Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find(candidate =>
    candidate.textContent?.includes(text),
  );
const toasts = (toast: ToastService) => toast.toasts().map(item => item.message);

afterEach(() => {
  vi.useRealTimers();
  roomPolicy = { type: 'until_next_block' };
  householdDefault = { type: 'until_next_block' };
});

describe('FR-512 / FR-514 room detail shows the server state', () => {
  it('shows the name as text, the current temperature, humidity, the dial and the status line', async () => {
    const { el } = await setup({
      name: 'Living <b>room</b>',
      current_temperature: 20.8,
      effective_target: 21,
      next_change: { at: '2026-11-22T22:00:00Z', target: 18 },
    });
    expect(el.querySelector('h1')?.textContent).toBe('Living <b>room</b>');
    expect(el.querySelector('b')).toBeNull();
    expect(el.textContent).toContain('20.8°');
    expect(el.textContent).toContain('Humidity 48%');
    expect(dial(el).getAttribute('aria-label')).toBe('Living <b>room</b> target temperature');
    expect(dial(el).getAttribute('aria-valuetext')).toContain('21 degrees, Following schedule');
    expect(el.querySelector('.status')?.textContent).toContain('Following schedule');
    expect(el.querySelector('.status')?.textContent).toContain('then 18°');
  });

  it('IR-01: sends no command from just viewing the room', async () => {
    const { api } = await setup();
    expect(api.setOverrideAsync).not.toHaveBeenCalled();
    expect(api.resumeRoomAsync).not.toHaveBeenCalled();
    expect(api.startBoostAsync).not.toHaveBeenCalled();
  });

  it('links to the schedule and has no History link (Backlog)', async () => {
    const { el } = await setup();
    const hrefs = Array.from(el.querySelectorAll('a')).map(link => link.getAttribute('href'));
    expect(hrefs).toContain('/room/r1/schedule');
    expect(el.textContent).not.toContain('History');
  });

  it('shows the room settings gear to admins only (IR-13)', async () => {
    const admin = await setup();
    expect(button(admin.el, '')?.getAttribute('aria-label')).toBeDefined();
    expect(admin.el.querySelector('[aria-label="Room settings"]')).not.toBeNull();
    TestBed.resetTestingModule();

    const user = await setup({}, { user: { id: 'u', is_admin: false, can_control: true } });
    expect(user.el.querySelector('[aria-label="Room settings"]')).toBeNull();
  });

  it('IR-16: notes the Home Assistant time zone when it differs from the browser', async () => {
    const { el } = await setup({}, { time_zone: 'Pacific/Kiritimati' });
    expect(el.textContent).toContain("Times shown in Home Assistant's time zone (Pacific/Kiritimati)");
  });
});

describe('FR-513 / FR-515 / IR-06 dial commands: optimistic update, rollback, one in flight', () => {
  it('sends the value 1.0 s after the last step and shows it at once with a sending mark', async () => {
    const { api, el, flush } = await setup();
    const call = deferred();
    api.setOverrideAsync.mockReturnValue(call.promise);

    press(el, 'ArrowUp');
    press(el, 'ArrowUp');
    await vi.advanceTimersByTimeAsync(DIAL_DEBOUNCE_MS - 1);
    expect(api.setOverrideAsync).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await flush();

    expect(api.setOverrideAsync).toHaveBeenCalledTimes(1);
    expect(api.setOverrideAsync).toHaveBeenCalledWith('r1', 22, undefined);
    expect(dial(el).getAttribute('aria-valuetext')).toContain('22 degrees');
    expect(el.textContent).toContain('Applying...');

    call.resolve(
      success({
        room_state: makeRoomState('r1', 'Living room', {
          effective_target: 22,
          reason: 'override',
          override: override({ target: 22 }),
        }),
      }),
    );
    await vi.advanceTimersByTimeAsync(PENDING_MIN_VISIBLE_MS);
    await flush();
    expect(el.textContent).not.toContain('Applying...');
    expect(dial(el).getAttribute('aria-valuetext')).toContain('22 degrees, Manual');
  });

  it('IR-06: rolls back to the last server value and shows "Not sent – Living room is still 21°"', async () => {
    const { api, el, flush, toast } = await setup();
    api.setOverrideAsync.mockResolvedValue(failure<RoomStateResult>('unknown_error'));

    press(el, 'ArrowUp');
    await vi.advanceTimersByTimeAsync(DIAL_DEBOUNCE_MS);
    await flush();

    expect(dial(el).getAttribute('aria-valuetext')).toContain('21 degrees');
    expect(toasts(toast)).toContain('Not sent – Living room is still 21°');
  });

  it('IR-06: a rejected target gets the specific reason as well (04 invalid_target)', async () => {
    const { api, el, flush, toast } = await setup();
    api.setOverrideAsync.mockResolvedValue(failure<RoomStateResult>('invalid_target'));
    press(el, 'ArrowUp');
    await vi.advanceTimersByTimeAsync(DIAL_DEBOUNCE_MS);
    await flush();
    expect(toasts(toast).join(' ')).toContain('That temperature is not allowed for this room.');
  });

  it('IR-06: rolls back after 10 s without a result and never retries automatically', async () => {
    const { api, el, flush, toast } = await setup();
    api.setOverrideAsync.mockReturnValue(new Promise<ApiResult<RoomStateResult>>(() => undefined));
    press(el, 'ArrowUp');
    await vi.advanceTimersByTimeAsync(DIAL_DEBOUNCE_MS);
    await vi.advanceTimersByTimeAsync(10_000);
    await flush();

    expect(api.setOverrideAsync).toHaveBeenCalledTimes(1);
    expect(toasts(toast)).toContain('Not sent – Living room is still 21°');
    expect(dial(el).getAttribute('aria-valuetext')).toContain('21 degrees');
  });

  it('IR-07: only one command is in flight; the latest newer value is sent after it resolves', async () => {
    const { api, el, flush } = await setup();
    const first = deferred();
    const second = deferred();
    api.setOverrideAsync.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    press(el, 'ArrowUp');
    await vi.advanceTimersByTimeAsync(DIAL_DEBOUNCE_MS);
    await flush();
    press(el, 'PageUp');
    await vi.advanceTimersByTimeAsync(DIAL_DEBOUNCE_MS);
    press(el, 'End');
    await vi.advanceTimersByTimeAsync(DIAL_DEBOUNCE_MS);
    await flush();
    expect(api.setOverrideAsync).toHaveBeenCalledTimes(1);
    expect(api.setOverrideAsync).toHaveBeenLastCalledWith('r1', 21.5, undefined);

    first.resolve(success({ room_state: makeRoomState('r1', 'Living room', { effective_target: 21.5 }) }));
    await flush();
    expect(api.setOverrideAsync).toHaveBeenCalledTimes(2);
    expect(api.setOverrideAsync).toHaveBeenLastCalledWith('r1', 25, undefined);
    second.resolve(success({ room_state: makeRoomState('r1', 'Living room', { effective_target: 25 }) }));
    await flush();
  });

  it('IR-05: sets Off from the detent', async () => {
    const { api, el, flush } = await setup({ effective_target: 5, min_target: 5 });
    api.setOverrideAsync.mockResolvedValue(
      success({ room_state: makeRoomState('r1', 'Living room', { effective_target: 'off' }) }),
    );
    press(el, 'ArrowDown');
    await vi.advanceTimersByTimeAsync(DIAL_DEBOUNCE_MS);
    await flush();
    expect(api.setOverrideAsync).toHaveBeenCalledWith('r1', 'off', undefined);
  });
});

describe('IR-26 duration picker sends the chosen end', () => {
  const choose = async (s: Setup, end: OverrideEnd) => {
    const picker = s.fixture.debugElement.query(By.directive(DurationPickerComponent));
    (picker.componentInstance as DurationPickerComponent).choiceChange.emit(end);
    await s.flush();
  };

  it('omits `end` while the chip is at the room default and starts at the policy', async () => {
    const s = await setup();
    expect(s.el.querySelector('hw-duration-picker')?.textContent).toContain('Until next change');
    press(s.el, 'ArrowUp');
    await vi.advanceTimersByTimeAsync(DIAL_DEBOUNCE_MS);
    expect(s.api.setOverrideAsync).toHaveBeenCalledWith('r1', 21.5, undefined);
  });

  it('shows the time of the next change in the chip when the policy is until next block', async () => {
    const { el } = await setup({ next_change: { at: '2026-11-22T22:00:00Z', target: 18 } });
    expect(el.querySelector('hw-duration-picker')?.textContent).toMatch(/Until \d{1,2}:\d{2}/);
  });
  const ends: [string, OverrideEnd][] = [
    [
      'until resumed',
      { type: 'until_resumed' },
    ],
    [
      'a fixed duration',
      { type: 'fixed_duration', duration_min: 90 },
    ],
  ];
  it.each(ends)('sends `end` for %s with the next change', async (_name, end) => {
    const s = await setup();
    await choose(s, end);
    expect(s.api.setOverrideAsync).not.toHaveBeenCalled();

    press(s.el, 'ArrowUp');
    await vi.advanceTimersByTimeAsync(DIAL_DEBOUNCE_MS);
    expect(s.api.setOverrideAsync).toHaveBeenCalledWith('r1', 21.5, end);
  });

  it('FR-218: a room using the household default resolves it for the chip', async () => {
    roomPolicy = null;
    householdDefault = { type: 'until_resumed' };
    const s = await setup();
    expect(s.el.querySelector('hw-duration-picker')?.textContent).toContain('Until I resume');
  });

  it('picking the room default again omits `end`', async () => {
    const s = await setup();
    await choose(s, { type: 'until_resumed' });
    await choose(s, { type: 'until_next_block' });
    press(s.el, 'ArrowUp');
    await vi.advanceTimersByTimeAsync(DIAL_DEBOUNCE_MS);
    expect(s.api.setOverrideAsync).toHaveBeenCalledWith('r1', 21.5, undefined);
  });

  it('shows the active override end in the chip and re-sends the current target with a new end', async () => {
    const s = await setup({
      reason: 'override',
      effective_target: 23,
      override: override({ target: 23, end_type: 'until_resumed', ends_at: null }),
    });
    expect(s.el.querySelector('hw-duration-picker')?.textContent).toContain('Until I resume');
    s.api.setOverrideAsync.mockResolvedValue(
      success({
        room_state: makeRoomState('r1', 'Living room', {
          effective_target: 23,
          override: override({ end_type: 'fixed_duration', ends_at: '2026-11-22T12:00:00Z' }),
        }),
      }),
    );

    await choose(s, { type: 'fixed_duration', duration_min: 120 });
    expect(s.api.setOverrideAsync).toHaveBeenCalledTimes(1);
    expect(s.api.setOverrideAsync).toHaveBeenCalledWith('r1', 23, { type: 'fixed_duration', duration_min: 120 });
  });

  it('hides the picker while boost is active and while the dial is disabled', async () => {
    const boost = await setup({
      reason: 'boost',
      override: override({ source: 'boost', label_key: 'boost', end_type: 'fixed_duration' }),
    });
    expect(boost.el.querySelector('hw-duration-picker')).toBeNull();
    TestBed.resetTestingModule();

    const disabled = await setup({ enabled: false, reason: 'disabled' });
    expect(disabled.el.querySelector('hw-duration-picker')).toBeNull();
  });
});

describe('NFR-506 / FR-512 Resume schedule and Boost', () => {
  it('shows Resume schedule only while an override is active', async () => {
    const plain = await setup();
    expect(button(plain.el, 'Resume schedule')).toBeUndefined();
    TestBed.resetTestingModule();

    const manual = await setup({ reason: 'override', override: override() });
    expect(button(manual.el, 'Resume schedule')).toBeDefined();
  });

  it('NFR-506: Resume schedule is one tap and needs no confirmation', async () => {
    const s = await setup({ reason: 'override', override: override() });
    s.api.resumeRoomAsync.mockResolvedValue(success({ room_state: makeRoomState('r1', 'Living room') }));
    (button(s.el, 'Resume schedule') as HTMLButtonElement).click();
    await s.flush();

    expect(s.api.resumeRoomAsync).toHaveBeenCalledTimes(1);
    expect(s.api.resumeRoomAsync).toHaveBeenCalledWith('r1');
    expect(document.querySelector('.cdk-dialog-container')).toBeNull();
    expect(s.el.querySelector('hw-button')).not.toBeNull();
  });

  it('IR-06: a failed resume shows a toast and sends nothing again', async () => {
    const s = await setup({ reason: 'override', override: override() });
    s.api.resumeRoomAsync.mockResolvedValue(failure<RoomStateResult>('unknown_error'));
    (button(s.el, 'Resume schedule') as HTMLButtonElement).click();
    await s.flush();
    expect(toasts(s.toast)).toContain('Not sent – Living room is still on manual');
    expect(s.api.resumeRoomAsync).toHaveBeenCalledTimes(1);
  });

  it('starts a boost in one tap, labelled with the household boost duration', async () => {
    const s = await setup();
    expect(button(s.el, 'Boost 30 min')).toBeDefined();
    s.api.startBoostAsync.mockResolvedValue(success({ room_state: makeRoomState('r1', 'Living room') }));
    (button(s.el, 'Boost 30 min') as HTMLButtonElement).click();
    await s.flush();
    expect(s.api.startBoostAsync).toHaveBeenCalledWith('r1');
  });

  it('shows the boost time left, the boost glyph and Resume schedule', async () => {
    const s = await setup({
      reason: 'boost',
      effective_target: 25,
      override: override({
        source: 'boost',
        label_key: 'boost',
        end_type: 'fixed_duration',
        ends_at: '2026-11-22T10:54:00Z',
      }),
    });
    expect(s.el.querySelector('.status')?.textContent).toMatch(/Boost · 2[34] min left/);
    expect(button(s.el, 'Resume schedule')).toBeDefined();
  });
});

describe('FR-516 per-room states on room detail', () => {
  it.each([
    [
      'Manual – set on device',
      'manual_on_device',
    ],
    [
      'Manual – set in Home Assistant',
      'manual_in_ha',
    ],
    [
      'Manual – found on device',
      'manual_found_on_device',
    ],
  ] as const)('labels the override "%s"', async (text, labelKey) => {
    const { el } = await setup({ reason: 'override', override: override({ label_key: labelKey }) });
    expect(el.querySelector('.status')?.textContent).toContain(text);
    expect(el.querySelector('.status')?.textContent).toContain('until');
  });

  it('disables everything for a disabled room and explains why', async () => {
    const { el } = await setup({ enabled: false, reason: 'disabled' });
    expect(el.querySelector('.status')?.textContent).toContain('This room is disabled');
    expect(dial(el).getAttribute('aria-disabled')).toBe('true');
    expect(button(el, 'Boost')?.disabled).toBe(true);
  });

  it('disables the dial when no thermostat responds and says so', async () => {
    const zone = { ...makeRoomState('r1', 'A').zones[0], available: false };
    const { el } = await setup({ reason: 'unavailable', zones: [
      zone,
    ], effective_target: null });
    expect(el.querySelector('.status')?.textContent).toContain('Thermostat not responding');
    expect(dial(el).getAttribute('aria-disabled')).toBe('true');
  });

  it('keeps the dial enabled when only some thermostats are unavailable', async () => {
    const good = makeRoomState('r1', 'A').zones[0];
    const { el } = await setup({ zones: [
      { ...good, available: false },
      good,
    ] });
    expect(el.querySelector('.status')?.textContent).toContain('1 of 2 thermostats not responding');
    expect(dial(el).getAttribute('aria-disabled')).toBeNull();
  });

  it('keeps the dial enabled under global Off and says so (09 D1)', async () => {
    const { el } = await setup({ reason: 'global_off', effective_target: 'off' });
    expect(el.querySelector('.status')?.textContent).toContain('Heating is off for the whole home');
    expect(dial(el).getAttribute('aria-disabled')).toBeNull();
    expect(dial(el).getAttribute('aria-valuenow')).toBe('0');
  });

  it('dims a stale reading and says how old it is', async () => {
    const { el } = await setup({ current_temperature_at: '2026-11-22T09:00:00Z' });
    expect(el.querySelector('.current.stale')).not.toBeNull();
    expect(el.querySelector('.status')?.textContent).toContain('Last reading 1 h 30 min ago');
  });
});

describe('FR-526 / IR-08 / FR-529 controls are disabled unless live', () => {
  it.each([
    [
      'reconnecting',
      (ui: UiStateService) => ui.socketDisconnected(),
    ],
    [
      'unreachable',
      (ui: UiStateService) => ui.connectFailed(),
    ],
    [
      'stale',
      (ui: UiStateService) => ui.visibilityChanged(true, 120_000),
    ],
  ])('disables the dial, picker, Resume and Boost while %s and sends nothing', async (_name, change) => {
    const s = await setup({ reason: 'override', override: override() });
    change(s.ui);
    s.fixture.detectChanges();
    await s.flush();

    expect(dial(s.el).getAttribute('aria-disabled')).toBe('true');
    expect(s.el.querySelector('hw-duration-picker')).toBeNull();
    expect((button(s.el, 'Resume schedule') as HTMLButtonElement).disabled).toBe(true);
    expect((button(s.el, 'Boost') as HTMLButtonElement).disabled).toBe(true);
    press(s.el, 'ArrowUp');
    await vi.advanceTimersByTimeAsync(DIAL_DEBOUNCE_MS);
    expect(s.api.setOverrideAsync).not.toHaveBeenCalled();
  });

  it('IR-08: a step made just before the connection drops is never sent late', async () => {
    const s = await setup();
    press(s.el, 'ArrowUp');
    s.ui.socketDisconnected();
    s.fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(DIAL_DEBOUNCE_MS);
    expect(s.api.setOverrideAsync).not.toHaveBeenCalled();
  });

  it('shows "View only" and disables controls for a read-only HA user', async () => {
    const s = await setup(
      { reason: 'override', override: override() },
      {
        user: { id: 'u', is_admin: false, can_control: false },
      },
    );
    expect(s.el.textContent).toContain('View only');
    expect(dial(s.el).getAttribute('aria-disabled')).toBe('true');
    expect((button(s.el, 'Resume schedule') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('NAV-02 / FR-534 unknown and archived rooms', () => {
  it('shows "This room no longer exists" with a way home for an unknown id', async () => {
    const { el, api } = await setup(null, {}, 'does-not-exist');
    expect(el.textContent).toContain('This room no longer exists');
    // NAV-02: a real link to Home, not a button.
    expect(el.querySelector('hw-link-button a')?.getAttribute('href')).toBe('/');
    expect(el.querySelector('[role="slider"]')).toBeNull();
    expect(api.setOverrideAsync).not.toHaveBeenCalled();
  });

  it('looks archived rooms up only for admins and offers Restore', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-22T10:30:00Z'));
    const api = makeApi();
    api.listRoomsAsync.mockResolvedValue(
      success({ rooms: [
        { id: 'gone', name: 'Bedroom', deleted_at: '2026-11-01T00:00:00Z' },
      ] }) as never,
    );
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: HeatwiseApiService, useValue: api },
      ],
    });
    TestBed.inject(HeatwiseStore).applySnapshot(makeSnapshot({ rooms: [] }));
    const ui = TestBed.inject(UiStateService);
    ui.tokensFound();
    ui.socketReady();
    ui.snapshotReceived();
    const fixture = TestBed.createComponent(RoomDetailPageComponent);
    fixture.componentRef.setInput('id', 'gone');
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;

    expect(api.listRoomsAsync).toHaveBeenCalledWith(true);
    expect(el.textContent).toContain('Bedroom was deleted');
    (button(el, 'Restore') as HTMLButtonElement).click();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.restoreRoomAsync).toHaveBeenCalledWith('gone');
  });

  it('does not list archived rooms for a non-admin: "no longer exists" only', async () => {
    const { el, api } = await setup(null, { user: { id: 'u', is_admin: false, can_control: true } }, 'gone');
    expect(api.listRoomsAsync).not.toHaveBeenCalled();
    expect(el.textContent).toContain('This room no longer exists');
    expect(button(el, 'Restore')).toBeUndefined();
  });

  it('shows a skeleton, not "no longer exists", before any data has arrived', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-22T10:30:00Z'));
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: HeatwiseApiService, useValue: makeApi() },
      ],
    });
    const fixture = TestBed.createComponent(RoomDetailPageComponent);
    fixture.componentRef.setInput('id', 'r1');
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('no longer exists');
    expect((fixture.nativeElement as HTMLElement).querySelector('hw-skeleton')).not.toBeNull();
  });
});

const boostOverride = (endsAt = '2026-11-22T10:54:00Z') =>
  override({ source: 'boost', label_key: 'boost', end_type: 'fixed_duration', ends_at: endsAt, target: 25 });
const boosting = (endsAt?: string): Partial<RoomState> => ({
  reason: 'boost',
  effective_target: 25,
  override: boostOverride(endsAt),
});
const boostButton = (el: HTMLElement) => button(el, 'Boost') as HTMLButtonElement;

describe('FR-512 / IR-09 / issue 2 Boost while a boost runs', () => {
  it('is available with the household duration while no boost runs', async () => {
    const { el } = await setup();
    expect(boostButton(el).textContent).toContain('Boost 30 min');
    expect(boostButton(el).disabled).toBe(false);
  });

  it('is disabled and shows the time left from the server end while a boost is active', async () => {
    const { el, api } = await setup(boosting());
    expect(boostButton(el).textContent).toContain('Boost · 24 min left');
    expect(boostButton(el).disabled).toBe(true);
    boostButton(el).click();
    expect(api.startBoostAsync).not.toHaveBeenCalled();
  });

  it('counts the time left down as the clock advances', async () => {
    const { el, fixture } = await setup(boosting());
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    fixture.detectChanges();
    expect(boostButton(el).textContent).toContain('Boost · 14 min left');
  });

  it('shows a plain "Boost" without a time when the server sends no end', async () => {
    const { el } = await setup({ reason: 'boost', override: { ...boostOverride(), ends_at: null } });
    expect(boostButton(el).textContent?.trim()).toBe('Boost');
    expect(boostButton(el).disabled).toBe(true);
  });

  it('is available again after Resume schedule', async () => {
    const { el, api, flush } = await setup(boosting());
    api.resumeRoomAsync.mockResolvedValue(success({ room_state: makeRoomState('r1', 'Living room') }));
    (button(el, 'Resume schedule') as HTMLButtonElement).click();
    await flush();
    expect(boostButton(el).disabled).toBe(false);
    expect(boostButton(el).textContent).toContain('Boost 30 min');
  });

  it('is available again when the boost ends on the server', async () => {
    const { el, store, flush } = await setup(boosting());
    store.applyRoomState(makeRoomState('r1', 'Living room'));
    await flush();
    expect(boostButton(el).disabled).toBe(false);
  });

  it('is available again when the target is changed (a manual change replaces the boost)', async () => {
    const { el, api, flush } = await setup(boosting());
    api.setOverrideAsync.mockResolvedValue(
      success({
        room_state: makeRoomState('r1', 'Living room', {
          reason: 'override',
          effective_target: 24.5,
          override: override({ target: 24.5 }),
        }),
      }),
    );
    press(el, 'ArrowDown');
    await vi.advanceTimersByTimeAsync(DIAL_DEBOUNCE_MS);
    await flush();
    expect(api.setOverrideAsync).toHaveBeenCalledWith('r1', 24.5, undefined);
    expect(boostButton(el).disabled).toBe(false);
    expect(boostButton(el).textContent).toContain('Boost 30 min');
  });

  it('cannot be pressed twice while the start command is in flight', async () => {
    const { el, api, flush } = await setup();
    const call = deferred();
    api.startBoostAsync.mockReturnValue(call.promise);
    boostButton(el).click();
    await flush();
    boostButton(el).click();
    await flush();
    expect(api.startBoostAsync).toHaveBeenCalledTimes(1);
    call.resolve(success({ room_state: makeRoomState('r1', 'Living room', boosting()) }));
    await flush();
    expect(boostButton(el).disabled).toBe(true);
    expect(boostButton(el).textContent).toContain('Boost · 24 min left');
  });
});

describe('FR-513 / FR-515 / IR-06 / IR-23 pending state of the dial (issue 6)', () => {
  const dialEl = (el: HTMLElement) => dial(el);
  const busy = (el: HTMLElement) => dialEl(el).getAttribute('aria-busy') === 'true';

  it('a target change shows "Applying..." in the manual tone and settles on the confirmed state', async () => {
    const { api, el, flush } = await setup();
    const call = deferred();
    api.setOverrideAsync.mockReturnValue(call.promise);
    expect(busy(el)).toBe(false);

    press(el, 'ArrowUp');
    await vi.advanceTimersByTimeAsync(DIAL_DEBOUNCE_MS);
    await flush();
    expect(busy(el)).toBe(true);
    expect(dialEl(el).getAttribute('data-pending-tone')).toBe('manual');
    expect(dialEl(el).getAttribute('aria-busy')).toBe('true');

    call.resolve(
      success({
        room_state: makeRoomState('r1', 'Living room', {
          reason: 'override',
          effective_target: 21.5,
          override: override({ target: 21.5 }),
        }),
      }),
    );
    await vi.advanceTimersByTimeAsync(PENDING_MIN_VISIBLE_MS);
    await flush();
    expect(busy(el)).toBe(false);
  });

  it('Off heads for the off tone', async () => {
    const { api, el, flush } = await setup();
    api.setOverrideAsync.mockReturnValue(new Promise(() => undefined));
    press(el, 'Home');
    await vi.advanceTimersByTimeAsync(DIAL_DEBOUNCE_MS);
    await flush();
    expect(api.setOverrideAsync).toHaveBeenCalledWith('r1', 5, undefined);
    press(el, 'ArrowDown');
    await vi.advanceTimersByTimeAsync(DIAL_DEBOUNCE_MS);
    await flush();
    expect(api.setOverrideAsync).toHaveBeenCalledTimes(1);
    expect(dialEl(el).getAttribute('data-pending-tone')).toBe('off');
  });

  it('Resume heads for the neutral (schedule) tone', async () => {
    const { api, el, flush } = await setup({ reason: 'override', override: override() });
    const call = deferred();
    api.resumeRoomAsync.mockReturnValue(call.promise);
    (button(el, 'Resume schedule') as HTMLButtonElement).click();
    await flush();
    expect(dialEl(el).getAttribute('data-pending-tone')).toBe('neutral');
    call.resolve(success({ room_state: makeRoomState('r1', 'Living room') }));
    await vi.advanceTimersByTimeAsync(PENDING_MIN_VISIBLE_MS);
    await flush();
    expect(busy(el)).toBe(false);
  });

  it('Boost heads for the manual tone', async () => {
    const { api, el, flush } = await setup();
    api.startBoostAsync.mockReturnValue(new Promise(() => undefined));
    boostButton(el).click();
    await flush();
    expect(dialEl(el).getAttribute('data-pending-tone')).toBe('manual');
  });

  it('a new end from the duration sheet re-sends the target and shows it applying in the manual tone', async () => {
    const { api, el, fixture, flush } = await setup({ reason: 'override', override: override() });
    const call = deferred();
    api.setOverrideAsync.mockReturnValue(call.promise);
    const picker = fixture.debugElement.query(By.directive(DurationPickerComponent));
    (picker.componentInstance as DurationPickerComponent).choiceChange.emit({ type: 'until_resumed' });
    await flush();
    expect(api.setOverrideAsync).toHaveBeenCalledWith('r1', 21, { type: 'until_resumed' });
    expect(dialEl(el).getAttribute('data-pending-tone')).toBe('manual');
  });

  it('IR-06: rolls the dial back to idle and shows the toast when the command fails', async () => {
    const { api, el, flush, toast } = await setup();
    api.setOverrideAsync.mockResolvedValue(failure<RoomStateResult>('unknown_error'));
    press(el, 'ArrowUp');
    await vi.advanceTimersByTimeAsync(DIAL_DEBOUNCE_MS);
    await vi.advanceTimersByTimeAsync(PENDING_MIN_VISIBLE_MS);
    await flush();
    expect(busy(el)).toBe(false);
    expect(toasts(toast)).toContain('Not sent – Living room is still 21°');
  });
});

describe('IR-23 the dial and the tile share one tone per state (issue 3)', () => {
  it.each([
    [
      'neutral',
      {},
      'neutral',
    ],
    [
      'heat',
      { heating: true },
      'heat',
    ],
    [
      'off',
      { effective_target: 'off', reason: 'global_off' },
      'off',
    ],
    [
      'manual',
      { reason: 'override', override: override() },
      'manual',
    ],
    [
      'boost',
      boosting(),
      'manual',
    ],
    [
      'stale (disabled room)',
      { enabled: false, reason: 'disabled' },
      'stale',
    ],
    [
      'alert (no thermostat responds)',
      { reason: 'unavailable' },
      'alert',
    ],
  ] as const)('%s', async (_name, patch, tone) => {
    const { el } = await setup(patch);
    expect(el.querySelector('.wrap')?.getAttribute('data-tone')).toBe(tone);
  });

  it('shows the dial as stale while controls are not live', async () => {
    const { el, ui, fixture } = await setup({ heating: true });
    ui.socketDisconnected();
    fixture.detectChanges();
    expect(el.querySelector('.wrap')?.getAttribute('data-tone')).toBe('stale');
  });
});
