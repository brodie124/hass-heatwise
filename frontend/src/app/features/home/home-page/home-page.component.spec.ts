import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { failure, success } from '../../../core/api/api-error';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import { GlobalStateResult } from '../../../core/api/models/commands';
import { GlobalState, RoomOverride, RoomState, Snapshot } from '../../../core/api/models/state';
import { HeatwiseStore } from '../../../core/state/heatwise-store';
import { RoomCommandService } from '../../../core/state/room-command.service';
import { makeGlobalState, makeRoomState, makeSnapshot } from '../../../core/testing/fixtures';
import { UiStateService } from '../../../core/ui-state/ui-state.service';
import { ToastService } from '../../../shared/ui';
import { DIAL_DEBOUNCE_MS } from '../../room/temperature-dial/temperature-dial.component';
import { RoomDetailPageComponent } from '../../room/room-detail-page/room-detail-page.component';
import { HomePageComponent, UNDO_MS } from './home-page.component';

const override = (patch: Partial<RoomOverride> = {}): RoomOverride => ({
  source: 'app',
  sub_source: null,
  label_key: 'manual',
  target: 23,
  end_type: 'until_next_block',
  ends_at: '2026-11-22T22:00:00Z',
  ...patch,
});

function makeApi() {
  return {
    setModeAsync: vi.fn((mode: 'home' | 'off') =>
      Promise.resolve(success<GlobalStateResult>({ global_state: makeGlobalState({ mode }) })),
    ),
    setModeAutoAsync: vi.fn(() =>
      Promise.resolve(
        success<GlobalStateResult>({
          global_state: makeGlobalState({ mode_source: 'presence', reason_text_key: null }),
        }),
      ),
    ),
    resumeAllAsync: vi.fn(() => Promise.resolve(success({ resumed: [
      'r1',
    ] }))),
    setOverrideAsync: vi.fn(() => Promise.resolve(success({ room_state: makeRoomState('r1', 'Living room') }))),
    resumeRoomAsync: vi.fn(() => Promise.resolve(success({ room_state: makeRoomState('r1', 'Living room') }))),
    startBoostAsync: vi.fn(() => Promise.resolve(success({ room_state: makeRoomState('r1', 'Living room') }))),
    getRoomAsync: vi.fn(() =>
      Promise.resolve(success({ room: { override_policy: { type: 'until_next_block' } }, schedule: {}, entities: {} })),
    ),
    getSettingsAsync: vi.fn(() => Promise.resolve(success({ settings: { general: { boost_duration_min: 30 } } }))),
    listRoomsAsync: vi.fn(() => Promise.resolve(success({ rooms: [] }))),
  };
}

interface Setup {
  fixture: ComponentFixture<HomePageComponent>;
  api: ReturnType<typeof makeApi>;
  store: HeatwiseStore;
  ui: UiStateService;
  toast: ToastService;
  el: HTMLElement;
  flush: () => Promise<void>;
}

function configure(api: ReturnType<typeof makeApi>) {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: HeatwiseApiService, useValue: api },
    ],
  });
}

function goLive(snapshot: Partial<Snapshot>): { store: HeatwiseStore; ui: UiStateService } {
  const store = TestBed.inject(HeatwiseStore);
  const ui = TestBed.inject(UiStateService);
  store.applySnapshot(makeSnapshot(snapshot));
  ui.tokensFound();
  ui.socketReady();
  ui.snapshotReceived();
  return { store, ui };
}

async function setup(snapshot: Partial<Snapshot> = {}): Promise<Setup> {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-22T10:30:00Z'));
  const api = makeApi();
  configure(api);
  const { store, ui } = goLive(snapshot);
  const fixture = TestBed.createComponent(HomePageComponent);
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

const rooms = (...states: RoomState[]): Partial<Snapshot> => ({ rooms: states });
const tiles = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLElement>('hw-room-tile'));
const tileOf = (el: HTMLElement, name: string) =>
  tiles(el).find(tile => tile.querySelector('.name')?.textContent === name) as HTMLElement;
const radio = (el: HTMLElement, label: string) =>
  Array.from(el.querySelectorAll<HTMLButtonElement>('[role="radio"]')).find(
    button => button.textContent?.trim() === label,
  ) as HTMLButtonElement;
const settingsLink = (el: HTMLElement) =>
  el.querySelector<HTMLAnchorElement>('hw-large-title a.settings') as HTMLAnchorElement;
const resumeAllButton = (el: HTMLElement) => el.querySelector<HTMLButtonElement>('.resume-all button') ?? undefined;
const text = (tile: HTMLElement, selector: string) => tile.querySelector(selector)?.textContent?.trim();
const chips = (tile: HTMLElement) =>
  Array.from(tile.querySelectorAll('.head hw-chip')).map(chip => chip.textContent?.trim());
const statusText = (tile: HTMLElement) => tile.querySelector('.status .text')?.textContent?.trim();
const zone = (patch: object) => ({ ...makeRoomState('x', 'x').zones[0], ...patch });
const card = (tile: HTMLElement) => tile.querySelector('.card') as HTMLElement;
const isHeating = (tile: HTMLElement) => card(tile).classList.contains('heating');
const isMuted = (tile: HTMLElement) => tile.querySelector('.current')?.classList.contains('muted');

afterEach(() => vi.useRealTimers());

describe('room cards (Home.html)', () => {
  it('shows one card per room in the admin-defined order, each linking to its room', async () => {
    const { el } = await setup(
      rooms(
        makeRoomState('11111111-2222', 'Bedroom', { sort_order: 2, current_temperature: 18.1, effective_target: 18 }),
        makeRoomState('a', 'Living room', { sort_order: 1, current_temperature: 20.8, effective_target: 22.5 }),
      ),
    );
    expect(tiles(el).map(tile => text(tile, '.name'))).toEqual([
      'Living room',
      'Bedroom',
    ]);
    expect(text(tileOf(el, 'Living room'), '.current')).toBe('20.8°');
    expect(tileOf(el, 'Bedroom').querySelector('a')?.getAttribute('href')).toBe('/room/11111111-2222');
  });

  it('binds the room name as text only (TC-05)', async () => {
    const { el } = await setup(rooms(makeRoomState('a', '<img src=x onerror=alert(1)>')));
    expect(el.querySelector('img')).toBeNull();
    expect(tileOf(el, '<img src=x onerror=alert(1)>')).toBeDefined();
  });

  it('IR-15: shows °F values with the unit from the snapshot', async () => {
    const { el } = await setup({
      unit: '°F',
      ...rooms(makeRoomState('a', 'Den', { current_temperature: 69.4, effective_target: 71.6, heating: true })),
    });
    expect(text(tileOf(el, 'Den'), '.current')).toBe('69.4°');
    expect(statusText(tileOf(el, 'Den'))).toBe('Heating to 71.6°');
  });

  describe('status line and heating surface', () => {
    it('heating: current below target gives "Heating to X° until HH:MM", the flame and the warm surface', async () => {
      const { el } = await setup(
        rooms(
          makeRoomState('a', 'Study', {
            current_temperature: 20.2,
            effective_target: 21,
            heating: true,
            next_change: { at: '2026-11-22T22:00:00Z', target: 18 },
          }),
        ),
      );
      const tile = tileOf(el, 'Study');
      expect(statusText(tile)).toBe('Heating to 21.0° until 22:00');
      expect(text(tile, '.lead')).toBe('Heating to 21.0°');
      expect(tile.querySelector('.lead')?.getAttribute('data-tone')).toBe('heating');
      expect(tile.querySelector('.flame')).not.toBeNull();
      expect(isHeating(tile)).toBe(true);
      expect(text(tile, '.current')).toBe('20.2°');
      expect(isMuted(tile)).toBe(false);
    });

    it('window open (server says not heating): no warm surface, no flame, "Set to" even though current < target', async () => {
      const { el } = await setup(
        rooms(
          makeRoomState('a', 'Study', {
            current_temperature: 18,
            effective_target: 21,
            heating: false,
            window: { state: 'open', since: '2026-11-22T10:00:00Z' },
          }),
        ),
      );
      const tile = tileOf(el, 'Study');
      expect(statusText(tile)).toBe('Set to 21.0°');
      expect(tile.querySelector('.flame')).toBeNull();
      expect(isHeating(tile)).toBe(false);
    });

    it('a stale heating flag on a room at its target does not heat the card', async () => {
      const { el } = await setup(
        rooms(makeRoomState('a', 'Study', { current_temperature: 21.4, effective_target: 21, heating: true })),
      );
      expect(isHeating(tileOf(el, 'Study'))).toBe(false);
    });

    it('at target: "Set to X° until HH:MM" in primary, no flame, flat surface', async () => {
      const { el } = await setup(
        rooms(
          makeRoomState('a', 'Study', {
            current_temperature: 21.6,
            effective_target: 21.5,
            next_change: { at: '2026-11-22T22:00:00Z', target: 18 },
          }),
        ),
      );
      const tile = tileOf(el, 'Study');
      expect(statusText(tile)).toBe('Set to 21.5° until 22:00');
      expect(tile.querySelector('.lead')?.getAttribute('data-tone')).toBe('primary');
      expect(tile.querySelector('.flame')).toBeNull();
      expect(isHeating(tile)).toBe(false);
    });

    it('uses the 24-hour clock in Home Assistant’s time zone, with the weekday for another day', async () => {
      const { el } = await setup(
        rooms(
          makeRoomState('a', 'Study', {
            current_temperature: 21.6,
            effective_target: 21,
            next_change: { at: '2026-11-23T06:30:00Z', target: 18 },
          }),
        ),
      );
      expect(statusText(tileOf(el, 'Study'))).toBe('Set to 21.0° until Mon 06:30');
    });

    it('a manual change that lasts until resumed says "until you change it"', async () => {
      const { el } = await setup(
        rooms(
          makeRoomState('a', 'Study', {
            current_temperature: 21.6,
            effective_target: 21,
            reason: 'override',
            override: override({ end_type: 'until_resumed', ends_at: null }),
          }),
        ),
      );
      expect(statusText(tileOf(el, 'Study'))).toBe('Set to 21.0° until you change it');
    });

    it('Boost: "Boosting until HH:MM" with the Boost chip', async () => {
      const { el } = await setup(
        rooms(
          makeRoomState('a', 'Study', {
            current_temperature: 20,
            effective_target: 25,
            reason: 'boost',
            override: override({ label_key: 'boost', source: 'boost', target: 25, ends_at: '2026-11-22T11:00:00Z' }),
          }),
        ),
      );
      const tile = tileOf(el, 'Study');
      expect(statusText(tile)).toBe('Boosting until 11:00');
      expect(chips(tile)).toEqual([
        'Boost',
      ]);
    });

    it('Off targets: "Heating off", "Off while everyone’s away", "Off until HH:MM", "Off"', async () => {
      const { el } = await setup(
        rooms(
          makeRoomState('a', 'Global', { reason: 'global_off', effective_target: 'off' }),
          makeRoomState('b', 'Away', { sort_order: 1, reason: 'away', effective_target: 'off' }),
          makeRoomState('c', 'Gap', {
            sort_order: 2,
            effective_target: 'off',
            next_change: { at: '2026-11-22T17:30:00Z', target: 19 },
          }),
          makeRoomState('d', 'Gap forever', { sort_order: 3, effective_target: 'off' }),
        ),
      );
      expect(statusText(tileOf(el, 'Global'))).toBe('Heating off');
      expect(statusText(tileOf(el, 'Away'))).toBe('Off while everyone’s away');
      expect(statusText(tileOf(el, 'Gap'))).toBe('Off until 17:30');
      expect(statusText(tileOf(el, 'Gap forever'))).toBe('Off');
      expect(tileOf(el, 'Gap').querySelector('.lead')?.getAttribute('data-tone')).toBe('tertiary');
      expect(isHeating(tileOf(el, 'Gap'))).toBe(false);
      expect(isMuted(tileOf(el, 'Gap'))).toBe(true);
    });

    it('pending: a pulsing dot and "Setting to X° waiting for the thermostat", never the warm surface', async () => {
      const { el } = await setup(
        rooms(
          makeRoomState('a', 'Office', {
            current_temperature: 19.6,
            effective_target: 21,
            zones: [
              zone({ write_state: 'pending' }),
            ],
          }),
        ),
      );
      const tile = tileOf(el, 'Office');
      expect(statusText(tile)).toBe('Setting to 21.0° waiting for the thermostat');
      expect(tile.querySelector('hw-pending-dot')).not.toBeNull();
      expect(tile.querySelector('.flame')).toBeNull();
      expect(isHeating(tile)).toBe(false);
    });

    it('pending: a command in flight for the room counts too, and settles when it is confirmed', async () => {
      const { el, flush } = await setup(rooms(makeRoomState('a', 'Room', { current_temperature: 20 })));
      const commands = TestBed.inject(RoomCommandService);
      let release!: () => void;
      const sent = commands.submit('a', {
        pendingTone: 'manual',
        send: () =>
          new Promise(resolve => (release = () => resolve(success({ room_state: makeRoomState('a', 'Room') })))),
      });
      await flush();
      expect(statusText(tileOf(el, 'Room'))).toBe('Setting to 21.0° waiting for the thermostat');

      release();
      await sent;
      await flush();
      expect(statusText(tileOf(el, 'Room'))).toBe('Set to 21.0°');
    });

    it('pending: "Setting to" names the target being sent, not the old one', async () => {
      const { el, flush } = await setup(rooms(makeRoomState('a', 'Room', { current_temperature: 20 })));
      const commands = TestBed.inject(RoomCommandService);
      let release!: () => void;
      const sent = commands.submit('a', {
        optimistic: 21.5,
        pendingTone: 'manual',
        send: () =>
          new Promise(resolve => (release = () => resolve(success({ room_state: makeRoomState('a', 'Room') })))),
      });
      await flush();
      expect(statusText(tileOf(el, 'Room'))).toBe('Setting to 21.5° waiting for the thermostat');

      release();
      await sent;
      await flush();
    });

    it('a Resume command in flight does not read "Setting to"', async () => {
      const { el, flush } = await setup(
        rooms(makeRoomState('a', 'Room', { override: override(), reason: 'override', effective_target: 23 })),
      );
      const commands = TestBed.inject(RoomCommandService);
      let release!: () => void;
      const sent = commands.submit('a', {
        pendingTone: 'neutral',
        send: () =>
          new Promise(resolve => (release = () => resolve(success({ room_state: makeRoomState('a', 'Room') })))),
      });
      await flush();
      expect(statusText(tileOf(el, 'Room'))).toBe('Set to 23.0° until 22:00');
      expect(tileOf(el, 'Room').querySelector('hw-pending-dot')).toBeNull();
      release();
      await sent;
    });

    it('unavailable: en dash, tertiary, warning icon, "Unavailable since HH:MM", no humidity or chips, but Resume stays', async () => {
      const { el } = await setup(
        rooms(
          makeRoomState('a', 'Kitchen', {
            reason: 'unavailable',
            current_temperature: null,
            current_temperature_at: '2026-11-22T09:12:00Z',
            humidity: 50,
            override: override(),
            zones: [
              zone({ available: false }),
            ],
          }),
        ),
      );
      const tile = tileOf(el, 'Kitchen');
      expect(text(tile, '.current')).toBe('–');
      expect(isMuted(tile)).toBe(true);
      expect(statusText(tile)).toBe('Unavailable since 09:12');
      expect(tile.querySelector('.lead')?.getAttribute('data-tone')).toBe('warning');
      expect(tile.querySelector('.warning')).not.toBeNull();
      expect(tile.querySelector('hw-humidity')).toBeNull();
      expect(chips(tile)).toEqual([]);
      expect(tile.querySelector('.resume')).not.toBeNull();
      // no aria-label: the name is the visible text (WCAG 2.5.3)
      expect(tile.querySelector('a')?.getAttribute('aria-label')).toBeNull();
      expect(tile.querySelector('a')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Kitchen–Unavailable since 09:12');
    });

    it('an unknown reading on an available room shows an en dash in tertiary', async () => {
      const { el } = await setup(
        rooms(makeRoomState('a', 'Hall', { current_temperature: null, current_temperature_at: null })),
      );
      expect(text(tileOf(el, 'Hall'), '.current')).toBe('–');
      expect(isMuted(tileOf(el, 'Hall'))).toBe(true);
    });

    it('stale: tertiary temperature, and a clock with "N min old" replaces the humidity', async () => {
      const { el } = await setup(
        rooms(
          makeRoomState('a', 'Bedroom', {
            current_temperature: 18.4,
            effective_target: 17,
            current_temperature_at: '2026-11-22T09:16:00Z',
            humidity: 55,
          }),
        ),
      );
      const tile = tileOf(el, 'Bedroom');
      expect(isMuted(tile)).toBe(true);
      expect(text(tile, '.stale')).toBe('1 h 14 min old');
      expect(tile.querySelector('.stale')?.getAttribute('aria-label')).toBe('Reading is 1 h 14 min old');
      expect(tile.querySelector('hw-humidity')).toBeNull();
      expect(tile.querySelector('a')?.textContent).toContain('1 h 14 min old');
    });

    it('a fresh reading shows the humidity with a screen-reader label', async () => {
      const { el } = await setup(rooms(makeRoomState('a', 'Fresh', { humidity: 48 })));
      const tile = tileOf(el, 'Fresh');
      expect(tile.querySelector('.stale')).toBeNull();
      expect(tile.querySelector('hw-humidity')?.textContent?.trim()).toBe('48%');
      expect(tile.querySelector('hw-humidity [role="img"]')?.getAttribute('aria-label')).toBe('48 percent humidity');
    });

    it('shows no humidity when the room reports none', async () => {
      const { el } = await setup(rooms(makeRoomState('a', 'Dry', { humidity: null })));
      expect(tileOf(el, 'Dry').querySelector('hw-humidity')).toBeNull();
    });

    it('disabled: a dimmed card saying "Disabled" that still opens the room', async () => {
      const { el } = await setup(
        rooms(
          makeRoomState('a', 'Spare', {
            enabled: false,
            reason: 'disabled',
            effective_target: null,
            override: override(),
          }),
        ),
      );
      const tile = tileOf(el, 'Spare');
      expect(statusText(tile)).toBe('Disabled');
      expect(tile.querySelector('a')?.classList.contains('dimmed')).toBe(true);
      expect(tile.querySelector('.resume')).toBeNull();
      expect(tile.querySelector('a')?.getAttribute('href')).toBe('/room/a');
    });
  });

  describe('chips', () => {
    it.each([
      [
        'Manual',
        override({ label_key: 'manual' }),
      ],
      [
        'Manual in HA',
        override({ label_key: 'manual_in_ha' }),
      ],
      [
        'Manual on device',
        override({ label_key: 'manual_on_device' }),
      ],
      [
        'Found on device',
        override({ label_key: 'manual_found_on_device' }),
      ],
      [
        'Boost',
        override({ label_key: 'boost', source: 'boost' }),
      ],
    ])('shows the amber "%s" chip after the name', async (label, manual) => {
      const { el } = await setup(rooms(makeRoomState('a', 'Study', { override: manual, reason: 'override' })));
      const tile = tileOf(el, 'Study');
      expect(chips(tile)).toEqual([
        label,
      ]);
      expect(tile.querySelector('.name-chip.manual')).not.toBeNull();
    });

    it('puts the neutral presence chip before the manual chip; "Manual" is never in the status line', async () => {
      const { el } = await setup(
        rooms(
          makeRoomState('a', 'Hallway', {
            reason: 'arriving',
            override: override(),
            current_temperature: 17.5,
            effective_target: 17,
          }),
        ),
      );
      const tile = tileOf(el, 'Hallway');
      expect(chips(tile)).toEqual([
        'Arriving',
        'Manual',
      ]);
      expect(statusText(tile)).toBe('Set to 17.0° until 22:00');
    });

    it('shows "Away" for a room in Away, and no presence chip on an ordinary room', async () => {
      const { el } = await setup(
        rooms(
          makeRoomState('a', 'Study', { reason: 'away', effective_target: 16 }),
          makeRoomState('b', 'Normal', { sort_order: 1 }),
        ),
      );
      expect(chips(tileOf(el, 'Study'))).toEqual([
        'Away',
      ]);
      expect(chips(tileOf(el, 'Normal'))).toEqual([]);
      expect(tileOf(el, 'Study').querySelector('a')?.textContent).toContain('Away');
    });

    it('lets the name truncate with an ellipsis', async () => {
      const { el } = await setup(rooms(makeRoomState('a', 'Study', { override: override(), reason: 'arriving' })));
      const name = tileOf(el, 'Study').querySelector('.name') as HTMLElement;
      expect(getComputedStyle(name).textOverflow).toBe('ellipsis');
    });

    it('Off hides the manual chip but keeps the Resume schedule row', async () => {
      const { el } = await setup(
        rooms(makeRoomState('a', 'Study', { reason: 'global_off', effective_target: 'off', override: override() })),
      );
      expect(chips(tileOf(el, 'Study'))).toEqual([]);
      expect(tileOf(el, 'Study').querySelector('.resume')).not.toBeNull();
    });
  });

  describe('Resume schedule row', () => {
    it('is shown on a manual room and resumes just that room with one tap', async () => {
      const { api, el, flush } = await setup(
        rooms(
          makeRoomState('a', 'Upstairs', { override: override(), reason: 'override' }),
          makeRoomState('b', 'Hall', { sort_order: 1 }),
        ),
      );
      expect(tileOf(el, 'Hall').querySelector('.resume')).toBeNull();
      const row = tileOf(el, 'Upstairs').querySelector('.resume button') as HTMLButtonElement;
      expect(row.textContent?.trim()).toBe('Resume schedule');
      row.click();
      await flush();
      expect(api.resumeRoomAsync).toHaveBeenCalledWith('a');
    });

    it('is a sibling of the link, not inside it, and is disabled while not live', async () => {
      const { api, el, ui, fixture } = await setup(
        rooms(makeRoomState('a', 'Upstairs', { override: override(), reason: 'override' })),
      );
      const tile = tileOf(el, 'Upstairs');
      expect(tile.querySelector('a .resume')).toBeNull();
      ui.socketDisconnected();
      fixture.detectChanges();
      const row = tile.querySelector('.resume button') as HTMLButtonElement;
      expect(row.disabled).toBe(true);
      row.click();
      expect(api.resumeRoomAsync).not.toHaveBeenCalled();
    });

    it('says so with a toast when resuming fails', async () => {
      const { api, el, flush, toast } = await setup(
        rooms(makeRoomState('a', 'Upstairs', { override: override(), reason: 'override' })),
      );
      api.resumeRoomAsync.mockResolvedValue(failure('unknown_error'));
      (tileOf(el, 'Upstairs').querySelector('.resume button') as HTMLButtonElement).click();
      await flush();
      expect(toast.toasts().map(item => item.message)).toEqual([
        'Could not resume the schedule of Upstairs. Try again.',
      ]);
    });
  });

  it('IR-21: one link per card whose name is its visible text, starting with the room name', async () => {
    const { el } = await setup(
      rooms(
        makeRoomState('a', 'Living room', {
          current_temperature: 20.2,
          effective_target: 21,
          heating: true,
          reason: 'override',
          override: override({ label_key: 'manual_on_device', target: 21 }),
        }),
      ),
    );
    const link = tileOf(el, 'Living room').querySelector('a');
    expect(link?.getAttribute('aria-label')).toBeNull();
    expect(link?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Living roomManual on device20.2°Heating to 21.0° until 22:0048%');
  });
});

describe('FR-510 / FR-521 home states', () => {
  it('shows skeleton tiles before any data and no controls are live', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-22T10:30:00Z'));
    configure(makeApi());
    const fixture = TestBed.createComponent(HomePageComponent);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelectorAll('hw-skeleton').length).toBeGreaterThan(0);
    expect(tiles(el)).toHaveLength(0);
    expect(radio(el, 'Home').getAttribute('aria-disabled')).toBe('true');
  });

  it('shows the no-rooms state when there are no rooms (S-08)', async () => {
    const { el } = await setup({ rooms: [] });
    expect(el.querySelector('hw-no-rooms')).not.toBeNull();
  });

  it('does not duplicate the banner slot of the shell', async () => {
    const { el } = await setup(rooms(makeRoomState('a', 'Room')));
    expect(el.querySelector('hw-banner')).toBeNull();
  });

  it('shows the large title "Home" and the Rooms header', async () => {
    const { el } = await setup(rooms(makeRoomState('a', 'Room')));
    expect(el.querySelector('h1')?.textContent?.trim()).toBe('Home');
    expect(el.querySelector('.section-header')?.textContent?.trim()).toBe('Rooms');
  });

  it('FR-302: shows Home, Away and Off in the global mode control', async () => {
    const { el } = await setup(rooms(makeRoomState('a', 'Room')));
    const labels = Array.from(el.querySelectorAll('[role="radio"]')).map(button => button.textContent?.trim());
    expect(labels).toEqual([
      'Home',
      'Away',
      'Off',
    ]);
    expect(radio(el, 'Home').getAttribute('aria-checked')).toBe('true');
  });
});

describe('IR-13 settings link and alert dot', () => {
  const dot = (el: HTMLElement) => el.querySelector('[data-testid="settings-alert-dot"]');

  it('links to the settings and shows the dot for an admin with pending suggestions, naming it', async () => {
    const { el } = await setup({ pending_suggestions: 2, ...rooms(makeRoomState('a', 'Room')) });
    expect(settingsLink(el).getAttribute('href')).toBe('/settings');
    expect(dot(el)).not.toBeNull();
    expect(settingsLink(el).getAttribute('aria-label')).toBe('Settings, 1 alert');
  });

  it('shows the dot for an admin after a data reset', async () => {
    const { el } = await setup({ data_reset: { at: '2026-11-22T09:00:00Z', reason: 'corruption' } });
    expect(dot(el)).not.toBeNull();
  });

  it('shows the dot for an admin with an admin notice', async () => {
    const { el } = await setup({ notices: [
      { id: 'tado_settings', severity: 'warning' },
    ] });
    expect(dot(el)).not.toBeNull();
  });

  it('shows no dot for an admin with nothing pending', async () => {
    const { el } = await setup();
    expect(dot(el)).toBeNull();
    expect(settingsLink(el).getAttribute('aria-label')).toBe('Settings');
  });

  it('never shows the dot to a non-admin, even with pending items', async () => {
    const { el } = await setup({
      pending_suggestions: 2,
      data_reset: { at: '2026-11-22T09:00:00Z', reason: 'corruption' },
      user: { id: 'u', is_admin: false, can_control: true },
    });
    expect(dot(el)).toBeNull();
    expect(settingsLink(el).getAttribute('aria-label')).toBe('Settings');
  });
});

describe('FR-517 / IR-10 global mode with an 8 s Undo', () => {
  it('changes the mode at once, with no confirmation, and shows "Heating off" with Undo for 8 s', async () => {
    const { api, el, flush, toast, store } = await setup();
    radio(el, 'Off').click();
    await flush();

    expect(api.setModeAsync).toHaveBeenCalledWith('off');
    expect(store.global()?.mode).toBe('off');
    expect(radio(el, 'Off').getAttribute('aria-checked')).toBe('true');
    expect(document.querySelector('.cdk-dialog-container')).toBeNull();
    const shown = toast.toasts();
    expect(shown).toHaveLength(1);
    expect(shown[0].message).toBe('Heating off');
    expect(shown[0].action?.label).toBe('Undo');
    expect(shown[0].durationMs).toBe(UNDO_MS);
    expect(UNDO_MS).toBe(8000);

    await vi.advanceTimersByTimeAsync(UNDO_MS - 1);
    expect(toast.toasts()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(toast.toasts()).toHaveLength(0);
  });

  it('Undo restores the previous global mode and shows no second Undo', async () => {
    const { api, el, flush, toast, store } = await setup();
    radio(el, 'Off').click();
    await flush();
    toast.runAction(toast.toasts()[0].id);
    await flush();

    expect(api.setModeAsync).toHaveBeenLastCalledWith('home');
    expect(store.global()?.mode).toBe('home');
    expect(toast.toasts()).toHaveLength(0);
  });

  it('choosing Home again applies at once without any toast', async () => {
    const { api, el, flush, toast } = await setup({ global: makeGlobalState({ mode: 'off' }) });
    radio(el, 'Home').click();
    await flush();
    expect(api.setModeAsync).toHaveBeenCalledWith('home');
    expect(toast.toasts()).toHaveLength(0);
  });

  it('IR-06: rolls the control back and says so when the change fails', async () => {
    const { api, el, flush, toast, store } = await setup();
    api.setModeAsync.mockResolvedValue(failure<GlobalStateResult>('unknown_error'));
    radio(el, 'Off').click();
    await flush();

    expect(store.global()?.mode).toBe('home');
    expect(radio(el, 'Home').getAttribute('aria-checked')).toBe('true');
    expect(toast.toasts().map(item => item.message)).toEqual([
      'Mode not changed, it is still Home',
    ]);
  });

  it('IR-08: the control is disabled and sends nothing while not live', async () => {
    const { api, el, ui, fixture } = await setup();
    ui.socketDisconnected();
    fixture.detectChanges();
    expect(radio(el, 'Off').getAttribute('aria-disabled')).toBe('true');
    radio(el, 'Off').click();
    expect(api.setModeAsync).not.toHaveBeenCalled();
  });

  it('FR-529: a read-only HA user cannot change the mode', async () => {
    const { el } = await setup({ user: { id: 'u', is_admin: false, can_control: false } });
    expect(radio(el, 'Off').getAttribute('aria-disabled')).toBe('true');
  });

  it('keeps one mode change in flight at a time', async () => {
    const { api, el, flush } = await setup();
    let release!: (state: GlobalState) => void;
    api.setModeAsync.mockImplementationOnce(
      () => new Promise(resolve => (release = state => resolve(success({ global_state: state })))),
    );
    radio(el, 'Off').click();
    await flush();
    expect(radio(el, 'Home').getAttribute('aria-disabled')).toBe('true');
    release(makeGlobalState({ mode: 'off' }));
    await flush();
    expect(api.setModeAsync).toHaveBeenCalledTimes(1);
  });
});

describe('mode control caption', () => {
  const caption = (el: HTMLElement) => el.querySelector('.caption-text')?.textContent?.trim() ?? null;

  it.each([
    [
      'everyone_away',
      'presence',
      'Everyone’s away',
    ],
    [
      'someone_arriving',
      'presence',
      'Someone is on the way home, following schedule',
    ],
    [
      'set_manually',
      'manual',
      'Set manually',
    ],
  ])('FR-311: reason_text_key %s is the caption under the control (not a banner)', async (key, source, expected) => {
    const { el } = await setup({
      global: makeGlobalState({ mode: 'away', mode_source: source as 'manual' | 'presence', reason_text_key: key }),
      ...rooms(makeRoomState('a', 'Room')),
    });
    expect(caption(el)).toBe(expected);
    expect(el.querySelector('hw-segmented-control .caption')).not.toBeNull();
    expect(el.querySelector('hw-banner')).toBeNull();
  });

  it('falls back to "Set manually", "Automatic, follows who’s home" and the arriving wording', async () => {
    const manual = await setup(rooms(makeRoomState('a', 'Room')));
    expect(caption(manual.el)).toBe('Set manually');
    TestBed.resetTestingModule();

    const automatic = await setup({
      global: makeGlobalState({ mode_source: 'presence', reason_text_key: null }),
      ...rooms(makeRoomState('a', 'Room')),
    });
    expect(caption(automatic.el)).toBe('Automatic, follows who’s home');
    TestBed.resetTestingModule();

    const arriving = await setup({
      global: makeGlobalState({ mode_source: 'presence', house_presence: 'arriving', reason_text_key: null }),
      ...rooms(makeRoomState('a', 'Room')),
    });
    expect(caption(arriving.el)).toBe('Someone is on the way home');
  });

  describe('Use automatic (FR-312)', () => {
    const action = (el: HTMLElement) => el.querySelector<HTMLButtonElement>('.caption-action');

    it('is offered at the right of the caption exactly while the caption says "Set manually"', async () => {
      const { el, store, fixture } = await setup(rooms(makeRoomState('a', 'Room')));
      expect(caption(el)).toBe('Set manually');
      expect(action(el)?.textContent?.trim()).toBe('Use automatic');

      store.applyGlobalState(makeGlobalState({ mode_source: 'presence', reason_text_key: null }));
      fixture.detectChanges();
      expect(action(el)).toBeNull();
    });

    it('is hidden for the automatic captions', async () => {
      const { el } = await setup({
        global: makeGlobalState({ mode: 'away', mode_source: 'presence', reason_text_key: 'everyone_away' }),
        ...rooms(makeRoomState('a', 'Room')),
      });
      expect(action(el)).toBeNull();
    });

    it('calls heatwise/mode/auto, then shows the automatic caption and no action', async () => {
      const { el, api, flush } = await setup(rooms(makeRoomState('a', 'Room')));
      (action(el) as HTMLButtonElement).click();
      await flush();

      expect(api.setModeAutoAsync).toHaveBeenCalledTimes(1);
      expect(api.setModeAsync).not.toHaveBeenCalled();
      expect(caption(el)).toBe('Automatic, follows who’s home');
      expect(action(el)).toBeNull();
    });

    it('pulses the control and ignores a second tap while the command is in flight', async () => {
      const { el, api, flush } = await setup(rooms(makeRoomState('a', 'Room')));
      let release: (value: unknown) => void = () => undefined;
      api.setModeAutoAsync.mockImplementationOnce(
        () => new Promise(resolve => void (release = resolve)) as never,
      );
      (action(el) as HTMLButtonElement).click();
      await flush();
      expect((el.querySelector('hw-segmented-control') as HTMLElement).classList.contains('hw-pending')).toBe(true);
      (action(el) as HTMLButtonElement).click();
      await flush();
      expect(api.setModeAutoAsync).toHaveBeenCalledTimes(1);

      release(success<GlobalStateResult>({ global_state: makeGlobalState({ mode_source: 'presence' }) }));
      await flush();
      expect((el.querySelector('hw-segmented-control') as HTMLElement).classList.contains('hw-pending')).toBe(false);
    });

    it('keeps the manual caption and shows an error toast when the command fails', async () => {
      const { el, api, toast, flush } = await setup(rooms(makeRoomState('a', 'Room')));
      api.setModeAutoAsync.mockResolvedValueOnce(failure('unknown_error'));
      (action(el) as HTMLButtonElement).click();
      await flush();

      expect(caption(el)).toBe('Set manually');
      expect(action(el)).not.toBeNull();
      expect(toast.toasts().map(t => t.message)).toEqual([
        'Could not switch to automatic. Try again.',
      ]);
    });

    it('is not offered to a read-only user', async () => {
      const { el } = await setup({
        user: { id: 'u', is_admin: false, can_control: false },
        ...rooms(makeRoomState('a', 'Room')),
      });
      expect(caption(el)).toBe('Set manually');
      expect(action(el)).toBeNull();
    });
  });
});

describe('FR-510 / IR-09 "N rooms on manual" and Resume all', () => {
  const manual = (id: string, name: string, order = 0, patch: Partial<RoomState> = {}) =>
    makeRoomState(id, name, { sort_order: order, override: override(), reason: 'override', ...patch });

  it('is hidden with no manual room and with a single one (that card has its own Resume schedule)', async () => {
    const none = await setup(rooms(makeRoomState('a', 'Room')));
    expect(resumeAllButton(none.el)).toBeUndefined();
    TestBed.resetTestingModule();

    const one = await setup(rooms(manual('a', 'One')));
    expect(resumeAllButton(one.el)).toBeUndefined();
    expect(one.el.querySelector('.resume')).not.toBeNull();
  });

  it('appears from two manual rooms on, counts them, and sits between the Rooms header and the cards', async () => {
    const { el, store, fixture } = await setup(
      rooms(manual('a', 'One'), manual('b', 'Two', 1), makeRoomState('c', 'Three', { sort_order: 2 })),
    );
    expect(resumeAllButton(el)).toBeDefined();
    expect(el.querySelector('.count')?.textContent?.trim()).toBe('2 rooms on manual');
    expect(el.querySelector('.section-header + .resume-all + .rooms')).not.toBeNull();
    expect(el.querySelectorAll('hw-room-tile .resume')).toHaveLength(2);

    store.applyRoomState(makeRoomState('b', 'Two', { sort_order: 1 }));
    fixture.detectChanges();
    expect(resumeAllButton(el)).toBeUndefined();
  });

  it('counts rooms by the Resume schedule rule: Off and unavailable rooms count, disabled rooms do not', async () => {
    const { el } = await setup(
      rooms(
        manual('a', 'One', 0, { reason: 'global_off', effective_target: 'off' }),
        manual('b', 'Two', 1, { reason: 'unavailable', zones: [
          zone({ available: false }),
        ] }),
        manual('c', 'Three', 2, { enabled: false, reason: 'disabled' }),
      ),
    );
    expect(el.querySelector('.count')?.textContent?.trim()).toBe('2 rooms on manual');
    expect(el.querySelectorAll('hw-room-tile .resume')).toHaveLength(2);
  });

  it('a single unavailable manual room can still be resumed from its own card', async () => {
    const { api, el, flush } = await setup(
      rooms(manual('a', 'One', 0, { reason: 'unavailable', zones: [
        zone({ available: false }),
      ] })),
    );
    expect(resumeAllButton(el)).toBeUndefined();
    (el.querySelector('hw-room-tile .resume button') as HTMLButtonElement).click();
    await flush();
    expect(api.resumeRoomAsync).toHaveBeenCalledWith('a');
  });

  it('IR-12: resumes with one tap and no confirmation', async () => {
    const { api, el, flush } = await setup(rooms(manual('a', 'One'), manual('b', 'Two', 1)));
    (resumeAllButton(el) as HTMLButtonElement).click();
    await flush();
    expect(api.resumeAllAsync).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.cdk-dialog-container')).toBeNull();
  });

  it('reports a failure with a toast', async () => {
    const { api, el, flush, toast } = await setup(rooms(manual('a', 'One'), manual('b', 'Two', 1)));
    api.resumeAllAsync.mockResolvedValue(failure('unknown_error'));
    (resumeAllButton(el) as HTMLButtonElement).click();
    await flush();
    expect(toast.toasts().map(item => item.message)).toEqual([
      'Could not resume the schedules. Try again.',
    ]);
  });

  it('IR-08: is disabled while not live', async () => {
    const { api, el, ui, fixture } = await setup(rooms(manual('a', 'One'), manual('b', 'Two', 1)));
    ui.socketDisconnected();
    fixture.detectChanges();
    expect((resumeAllButton(el) as HTMLButtonElement).disabled).toBe(true);
    (resumeAllButton(el) as HTMLButtonElement).click();
    expect(api.resumeAllAsync).not.toHaveBeenCalled();
  });

  it('pulses its row while the command is in flight', async () => {
    const { api, el, flush } = await setup(rooms(manual('a', 'One'), manual('b', 'Two', 1)));
    let release!: () => void;
    api.resumeAllAsync.mockImplementationOnce(
      () => new Promise(resolve => (release = () => resolve(success({ resumed: [
        'a',
        'b',
      ] })))),
    );
    resumeAllButton(el)?.click();
    await flush();
    const row = el.querySelector('.resume-all') as HTMLElement;
    expect(row.classList.contains('hw-pending')).toBe(true);
    release();
    await flush();
    expect(row.classList.contains('hw-pending')).toBe(false);
  });
});

describe('NFR-506 an override is at most two interactions from Home, Resume is one tap from room detail', () => {
  async function harness(snapshot: Partial<Snapshot>) {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-22T10:30:00Z'));
    const api = makeApi();
    TestBed.configureTestingModule({
      providers: [
        provideRouter(
          [
            { path: '', component: HomePageComponent },
            { path: 'room/:id', component: RoomDetailPageComponent },
          ],
          withComponentInputBinding(),
        ),
        { provide: HeatwiseApiService, useValue: api },
      ],
    });
    goLive(snapshot);
    const routed = await RouterTestingHarness.create();
    await routed.navigateByUrl('/');
    await vi.advanceTimersByTimeAsync(0);
    routed.detectChanges();
    const el = routed.fixture.nativeElement as HTMLElement;
    const flush = async () => {
      await vi.advanceTimersByTimeAsync(0);
      routed.detectChanges();
    };
    return { api, el, routed, flush };
  }

  it('Home -> tile (1) -> dial step (2) sends the override', async () => {
    const h = await harness(rooms(makeRoomState('r1', 'Living room')));
    let interactions = 0;

    (h.el.querySelector('hw-room-tile a') as HTMLAnchorElement).click();
    interactions++;
    await vi.advanceTimersByTimeAsync(0);
    await h.flush();
    expect(h.el.querySelector('[role="slider"]')).not.toBeNull();

    (h.el.querySelector('[role="slider"]') as HTMLElement).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }),
    );
    interactions++;
    await vi.advanceTimersByTimeAsync(DIAL_DEBOUNCE_MS);
    await h.flush();

    expect(h.api.setOverrideAsync).toHaveBeenCalledWith('r1', 21.5, undefined);
    expect(interactions).toBe(2);
  });

  it('Home -> tile (1) -> Resume schedule (2) resumes the room', async () => {
    const h = await harness(rooms(makeRoomState('r1', 'Living room', { reason: 'override', override: override() })));
    let interactions = 0;

    (h.el.querySelector('hw-room-tile a') as HTMLAnchorElement).click();
    interactions++;
    await vi.advanceTimersByTimeAsync(0);
    await h.flush();

    const resume = Array.from(h.el.querySelectorAll<HTMLButtonElement>('button')).find(button =>
      button.textContent?.includes('Resume schedule'),
    ) as HTMLButtonElement;
    resume.click();
    interactions++;
    await h.flush();

    expect(h.api.resumeRoomAsync).toHaveBeenCalledWith('r1');
    expect(interactions).toBe(2);
  });

  it('Resume schedule on a manual card is a single tap', async () => {
    const h = await harness(rooms(makeRoomState('r1', 'Living room', { reason: 'override', override: override() })));
    (h.el.querySelector('hw-room-tile .resume button') as HTMLButtonElement).click();
    await h.flush();
    expect(h.api.resumeRoomAsync).toHaveBeenCalledWith('r1');
  });
});

describe('FR-515 / IR-06 / IR-23 pending state on the mode control', () => {
  it('the mode control shows the new mode at once, pulses in its tone and settles on the server state', async () => {
    const { api, el, flush, store } = await setup();
    let release!: (state: GlobalState) => void;
    api.setModeAsync.mockImplementationOnce(
      () => new Promise(resolve => (release = state => resolve(success({ global_state: state })))),
    );
    const control = el.querySelector('hw-segmented-control') as HTMLElement;
    expect(control.classList.contains('hw-pending')).toBe(false);

    radio(el, 'Off').click();
    await flush();
    expect(radio(el, 'Off').getAttribute('aria-checked')).toBe('true');
    expect(control.classList.contains('hw-pending')).toBe(true);
    expect(control.getAttribute('data-pending-tone')).toBe('off');
    expect(store.global()?.mode).toBe('home');

    release(makeGlobalState({ mode: 'off' }));
    await flush();
    expect(control.classList.contains('hw-pending')).toBe(false);
    expect(store.global()?.mode).toBe('off');
  });

  it('Home heads for the comfort tone', async () => {
    const { api, el, flush } = await setup({ global: makeGlobalState({ mode: 'off' }) });
    api.setModeAsync.mockImplementationOnce(() => new Promise(() => undefined));
    radio(el, 'Home').click();
    await flush();
    expect((el.querySelector('hw-segmented-control') as HTMLElement).getAttribute('data-pending-tone')).toBe('comfort');
  });

  it('IR-06: a failed mode change settles back to the unchanged mode with a toast', async () => {
    const { api, el, flush, toast } = await setup();
    api.setModeAsync.mockResolvedValue(failure<GlobalStateResult>('unknown_error'));
    radio(el, 'Off').click();
    await flush();
    expect((el.querySelector('hw-segmented-control') as HTMLElement).classList.contains('hw-pending')).toBe(false);
    expect(radio(el, 'Home').getAttribute('aria-checked')).toBe('true');
    expect(toast.toasts()).toHaveLength(1);
  });
});

describe('FR-302 Away segment', () => {
  it('FR-302: choosing Away sends mode/set away with no confirmation and no Undo', async () => {
    const { el, api, toast, flush } = await setup(rooms(makeRoomState('a', 'Room')));
    const shown: unknown[] = [];
    vi.spyOn(toast, 'show').mockImplementation(options => void shown.push(options) as never);

    radio(el, 'Away').click();
    await flush();

    expect(api.setModeAsync).toHaveBeenCalledWith('away');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(shown).toEqual([]);
  });

  it('FR-302: the control shows the server\'s Away mode', async () => {
    const { el } = await setup({ global: makeGlobalState({ mode: 'away', mode_source: 'manual' }), ...rooms(makeRoomState('a', 'Room')) });

    expect(radio(el, 'Away').getAttribute('aria-checked')).toBe('true');
  });

  it('IR-10: Off from Away offers an Undo that restores Away', async () => {
    const { el, api, toast, flush } = await setup({
      global: makeGlobalState({ mode: 'away' }),
      ...rooms(makeRoomState('a', 'Room')),
    });
    const shown: { action?: { handler: () => void } }[] = [];
    vi.spyOn(toast, 'show').mockImplementation(options => void shown.push(options) as never);

    radio(el, 'Off').click();
    await flush();
    shown[0].action?.handler();
    await flush();

    expect(api.setModeAsync.mock.calls.map(call => call[0])).toEqual([
      'off',
      'away',
    ]);
  });
});
