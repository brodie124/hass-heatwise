import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { failure, success } from '../../../core/api/api-error';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import { GlobalStateResult, RoomStateResult } from '../../../core/api/models/commands';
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
const settingsButton = (el: HTMLElement) =>
  el.querySelector<HTMLButtonElement>('hw-page-header hw-icon-button button') as HTMLButtonElement;
const resumeAllRow = (el: HTMLElement) =>
  Array.from(el.querySelectorAll<HTMLButtonElement>('hw-list-row button')).find(button =>
    button.textContent?.includes('Resume all'),
  );
const glyphLabels = (tile: HTMLElement) =>
  Array.from(tile.querySelectorAll('hw-icon[role="img"], svg[role="img"]')).map(icon =>
    icon.getAttribute('aria-label'),
  );

afterEach(() => vi.useRealTimers());

describe('FR-510 room tiles', () => {
  it('shows one tile per room in the admin-defined order with name, current temperature and target', async () => {
    const { el } = await setup(
      rooms(
        makeRoomState('b', 'Bedroom', { sort_order: 2, current_temperature: 18.1, effective_target: 18 }),
        makeRoomState('a', 'Living room', { sort_order: 1, current_temperature: 20.8, effective_target: 22.5 }),
      ),
    );
    expect(tiles(el).map(tile => tile.querySelector('.name')?.textContent)).toEqual([
      'Living room',
      'Bedroom',
    ]);
    expect(tileOf(el, 'Living room').querySelector('.current')?.textContent?.trim()).toBe('20.8°');
    expect(tileOf(el, 'Living room').querySelector('.target')?.textContent?.trim()).toBe('22.5°');
    expect(tileOf(el, 'Bedroom').querySelector('.target')?.textContent?.trim()).toBe('18°');
  });

  it('binds the room name as text only (TC-05)', async () => {
    const { el } = await setup(rooms(makeRoomState('a', '<img src=x onerror=alert(1)>')));
    expect(el.querySelector('img')).toBeNull();
    expect(tileOf(el, '<img src=x onerror=alert(1)>')).toBeDefined();
  });

  it('shows "—" for an unknown temperature and "Off" for an Off target', async () => {
    const { el } = await setup(
      rooms(makeRoomState('a', 'Office', { current_temperature: null, effective_target: 'off', reason: 'schedule' })),
    );
    expect(tileOf(el, 'Office').querySelector('.current')?.textContent?.trim()).toBe('—');
    expect(tileOf(el, 'Office').querySelector('.target')?.textContent?.trim()).toBe('Off');
  });

  it('shows the heating flame only while the room reports heating, with a text alternative (IR-21)', async () => {
    const { el } = await setup(
      rooms(
        makeRoomState('a', 'Heating', { heating: true }),
        makeRoomState('b', 'Idle', { heating: false, sort_order: 1 }),
      ),
    );
    expect(glyphLabels(tileOf(el, 'Heating'))).toContain('heating');
    expect(glyphLabels(tileOf(el, 'Idle'))).not.toContain('heating');
  });

  it('IR-15: shows °F targets rounded for display', async () => {
    const { el } = await setup({
      unit: '°F',
      ...rooms(makeRoomState('a', 'Den', { current_temperature: 69.4, effective_target: 71.6 })),
    });
    expect(tileOf(el, 'Den').querySelector('.current')?.textContent?.trim()).toBe('69.4°');
    expect(tileOf(el, 'Den').querySelector('.target')?.textContent?.trim()).toBe('72°');
  });

  it('every tile links to its room (NAV-06: only the UUID in the route)', async () => {
    const { el } = await setup(rooms(makeRoomState('11111111-2222', 'Living room')));
    expect(tileOf(el, 'Living room').querySelector('a')?.getAttribute('href')).toBe('/room/11111111-2222');
  });
});

describe('FR-516 per-room states on tiles (05 § S-01 glyph table)', () => {
  const zone = (available: boolean) => ({ ...makeRoomState('x', 'x').zones[0], available });

  it.each([
    [
      'Manual',
      override({ label_key: 'manual' }),
    ],
    [
      'Manual – set in Home Assistant',
      override({ label_key: 'manual_in_ha' }),
    ],
    [
      'Manual – set on device',
      override({ label_key: 'manual_on_device' }),
    ],
    [
      'Manual – found on device',
      override({ label_key: 'manual_found_on_device' }),
    ],
    [
      'Boost',
      override({ label_key: 'boost', source: 'boost' }),
    ],
  ] as const)('shows the "%s" glyph with its accessible label', async (label, ov) => {
    const { el } = await setup(
      rooms(makeRoomState('a', 'Room', { reason: ov.label_key === 'boost' ? 'boost' : 'override', override: ov })),
    );
    expect(glyphLabels(tileOf(el, 'Room'))).toContain(label);
    expect(tileOf(el, 'Room').querySelector('a')?.getAttribute('aria-label')).toContain(label);
  });

  it('shows at most one glyph: on-device wins over manual and boost', async () => {
    const { el } = await setup(
      rooms(
        makeRoomState('a', 'Room', {
          reason: 'manual_on_device',
          override: override({ label_key: 'manual_on_device' }),
        }),
      ),
    );
    expect(glyphLabels(tileOf(el, 'Room')).filter(label => label !== 'heating')).toEqual([
      'Manual – set on device',
    ]);
  });

  it('shows no glyph while following the schedule', async () => {
    const { el } = await setup(rooms(makeRoomState('a', 'Room')));
    expect(glyphLabels(tileOf(el, 'Room'))).toEqual([]);
  });

  it('unavailable: glyph, dimmed tile, last value, and the label "Thermostat not responding"', async () => {
    const { el } = await setup(
      rooms(makeRoomState('a', 'Office', { reason: 'unavailable', zones: [
        zone(false),
      ], current_temperature: null })),
    );
    const tile = tileOf(el, 'Office');
    expect(glyphLabels(tile)).toContain('Thermostat not responding');
    expect(tile.querySelector('.tile.dimmed')).not.toBeNull();
    expect(tile.querySelector('.current')?.textContent?.trim()).toBe('—');
  });

  it('shows no glyph when only some thermostats are unavailable', async () => {
    const { el } = await setup(rooms(makeRoomState('a', 'Room', { zones: [
      zone(false),
      zone(true),
    ] })));
    expect(glyphLabels(tileOf(el, 'Room'))).toEqual([]);
  });

  it('disabled: greyed tile saying "Disabled" instead of a target, still opens the room', async () => {
    const { el } = await setup(rooms(makeRoomState('a', 'Spare', { enabled: false, reason: 'disabled' })));
    const tile = tileOf(el, 'Spare');
    expect(tile.querySelector('.note')?.textContent?.trim()).toBe('Disabled');
    expect(tile.querySelector('.target')).toBeNull();
    expect(tile.querySelector('.tile.dimmed')).not.toBeNull();
    expect(tile.querySelector('a')?.getAttribute('href')).toBe('/room/a');
  });

  it('stale reading: the current temperature is dimmed and the tile name says how old it is', async () => {
    const { el } = await setup(rooms(makeRoomState('a', 'Room', { current_temperature_at: '2026-11-22T09:00:00Z' })));
    const tile = tileOf(el, 'Room');
    expect(tile.querySelector('.current.stale')).not.toBeNull();
    expect(tile.querySelector('a')?.getAttribute('aria-label')).toContain('Last reading 1 h 30 min ago');
  });

  it('a fresh reading is not dimmed', async () => {
    const { el } = await setup(rooms(makeRoomState('a', 'Room', { current_temperature_at: '2026-11-22T10:20:00Z' })));
    expect(tileOf(el, 'Room').querySelector('.current.stale')).toBeNull();
  });

  it('IR-21: one announcement per tile with name, temperatures, state and heating', async () => {
    const { el } = await setup(
      rooms(makeRoomState('a', 'Living room', { heating: true, override: override(), reason: 'override' })),
    );
    expect(tileOf(el, 'Living room').querySelector('a')?.getAttribute('aria-label')).toBe(
      'Living room 20.8° 21°, Current temperature 20.8 degrees, Target 21 degrees, Manual, heating',
    );
  });

  it('IR-21 / WCAG 2.5.3: the tile name starts with the text the tile shows (axe label-content-name-mismatch)', async () => {
    const { el } = await setup(rooms(makeRoomState('a', 'Study', { current_temperature: 21 })));
    const name = tileOf(el, 'Study').querySelector('a')?.getAttribute('aria-label') ?? '';
    const shown = (tileOf(el, 'Study').querySelector('.name')?.textContent ?? '').trim();
    const current = (tileOf(el, 'Study').querySelector('.current')?.textContent ?? '').trim();
    const target = (tileOf(el, 'Study').querySelector('.target')?.textContent ?? '').trim();
    expect(name.startsWith(`${shown} ${current} ${target}`)).toBe(true);
  });

  it('P3 states (window, preheat) are not shown', async () => {
    const { el } = await setup(
      rooms(
        makeRoomState('a', 'Room', {
          reason: 'window',
          window: { state: 'open', since: '2026-11-22T09:00:00Z' },
        }),
      ),
    );
    expect(glyphLabels(tileOf(el, 'Room'))).toEqual([]);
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

describe('IR-13 settings icon and admin dot', () => {
  it('shows a dot for an admin with pending suggestions and names it', async () => {
    const { el } = await setup({ pending_suggestions: 2, ...rooms(makeRoomState('a', 'Room')) });
    expect(el.querySelector('.dot')).not.toBeNull();
    expect(settingsButton(el).getAttribute('aria-label')).toBe('Settings, needs attention');
  });

  it('shows a dot for an admin after a data reset', async () => {
    const { el } = await setup({ data_reset: { at: '2026-11-22T09:00:00Z', reason: 'corruption' } });
    expect(el.querySelector('.dot')).not.toBeNull();
  });

  it('shows a dot for an admin with an admin notice, which the Home banner no longer repeats', async () => {
    const { el } = await setup({ notices: [
      { id: 'tado_settings', severity: 'warning' },
    ] });
    expect(el.querySelector('.dot')).not.toBeNull();
  });

  it('shows no dot for an admin with nothing pending', async () => {
    const { el } = await setup();
    expect(el.querySelector('.dot')).toBeNull();
    expect(settingsButton(el).getAttribute('aria-label')).toBe('Settings');
  });

  it('never shows the dot to a non-admin, even with pending items', async () => {
    const { el } = await setup({
      pending_suggestions: 2,
      data_reset: { at: '2026-11-22T09:00:00Z', reason: 'corruption' },
      user: { id: 'u', is_admin: false, can_control: true },
    });
    expect(el.querySelector('.dot')).toBeNull();
    expect(settingsButton(el).getAttribute('aria-label')).toBe('Settings');
  });
});

describe('FR-517 / IR-10 global mode with an 8 s Undo', () => {
  it('changes the mode at once, with no confirmation, and shows "Heating off · Undo" for 8 s', async () => {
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
      'Mode not changed – it is still Home',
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

describe('FR-510 / IR-09 Resume all', () => {
  it('is hidden while no room has an override', async () => {
    const { el } = await setup(rooms(makeRoomState('a', 'Room')));
    expect(resumeAllRow(el)).toBeUndefined();
  });

  it('appears while any room has an override and counts the rooms', async () => {
    const { el, store, fixture } = await setup(
      rooms(
        makeRoomState('a', 'One', { override: override(), reason: 'override' }),
        makeRoomState('b', 'Two', { sort_order: 1, override: override(), reason: 'override' }),
        makeRoomState('c', 'Three', { sort_order: 2 }),
      ),
    );
    expect(resumeAllRow(el)).toBeDefined();
    expect(el.textContent).toContain('2 rooms on manual');

    store.applyRoomState(makeRoomState('b', 'Two', { sort_order: 1 }));
    fixture.detectChanges();
    expect(el.textContent).toContain('1 room on manual');

    store.applyRoomState(makeRoomState('a', 'One'));
    fixture.detectChanges();
    expect(resumeAllRow(el)).toBeUndefined();
  });

  it('IR-12: resumes with one tap and no confirmation', async () => {
    const { api, el, flush } = await setup(
      rooms(makeRoomState('a', 'One', { override: override(), reason: 'override' })),
    );
    (resumeAllRow(el) as HTMLButtonElement).click();
    await flush();
    expect(api.resumeAllAsync).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.cdk-dialog-container')).toBeNull();
  });

  it('reports a failure with a toast', async () => {
    const { api, el, flush, toast } = await setup(
      rooms(makeRoomState('a', 'One', { override: override(), reason: 'override' })),
    );
    api.resumeAllAsync.mockResolvedValue(failure('unknown_error'));
    (resumeAllRow(el) as HTMLButtonElement).click();
    await flush();
    expect(toast.toasts().map(item => item.message)).toEqual([
      'Could not resume the schedules. Try again.',
    ]);
  });

  it('IR-08: is disabled while not live', async () => {
    const { api, el, ui, fixture } = await setup(
      rooms(makeRoomState('a', 'One', { override: override(), reason: 'override' })),
    );
    ui.socketDisconnected();
    fixture.detectChanges();
    expect((resumeAllRow(el) as HTMLButtonElement).disabled).toBe(true);
    (resumeAllRow(el) as HTMLButtonElement).click();
    expect(api.resumeAllAsync).not.toHaveBeenCalled();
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

  it('Resume all on Home is a single tap', async () => {
    const h = await harness(rooms(makeRoomState('r1', 'Living room', { reason: 'override', override: override() })));
    const row = Array.from(h.el.querySelectorAll<HTMLButtonElement>('hw-list-row button')).find(button =>
      button.textContent?.includes('Resume all'),
    ) as HTMLButtonElement;
    row.click();
    await h.flush();
    expect(h.api.resumeAllAsync).toHaveBeenCalledTimes(1);
  });
});

describe('IR-23 / issue 3 tile tint and inline readout', () => {
  const toneOf = (el: HTMLElement, name: string) => tileOf(el, name).querySelector('.tile')?.getAttribute('data-tone');

  it('shows current and target in one readout on the same line, no separate target line', async () => {
    const { el } = await setup(
      rooms(makeRoomState('a', 'Living room', { current_temperature: 20.8, effective_target: 22.5 })),
    );
    const tile = tileOf(el, 'Living room');
    const readout = tile.querySelector('hw-temperature-readout');
    expect(readout).not.toBeNull();
    expect(readout?.querySelector('.current')?.textContent?.trim()).toBe('20.8°');
    expect(readout?.querySelector('.target')?.textContent?.trim()).toBe('22.5°');
    expect(tile.querySelector('p.target')).toBeNull();
  });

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
      'off (global off)',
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
      { reason: 'boost', override: override({ label_key: 'boost', source: 'boost' }) },
      'manual',
    ],
    [
      'stale (disabled)',
      { enabled: false, reason: 'disabled' },
      'stale',
    ],
    [
      'alert (unavailable)',
      { reason: 'unavailable' },
      'alert',
    ],
  ] as const)('gives the %s state its one tone', async (_name, patch, tone) => {
    const { el } = await setup(rooms(makeRoomState('a', 'Room', patch)));
    expect(toneOf(el, 'Room')).toBe(tone);
  });

  it('a heating room on manual shows the heat tone and keeps its manual glyph', async () => {
    const { el } = await setup(
      rooms(makeRoomState('a', 'Room', { heating: true, reason: 'override', override: override() })),
    );
    expect(toneOf(el, 'Room')).toBe('heat');
    expect(glyphLabels(tileOf(el, 'Room'))).toContain('Manual');
  });
});

describe('FR-515 / IR-06 / IR-23 pending state on tiles and the mode control (issue 6)', () => {
  it('pulses the tile of a room whose command is in flight and settles when it is confirmed', async () => {
    const { el, flush } = await setup(
      rooms(makeRoomState('a', 'Room'), makeRoomState('b', 'Other', { sort_order: 1 })),
    );
    const commands = TestBed.inject(RoomCommandService);
    let release!: () => void;
    const sent = commands.submit('a', {
      pendingTone: 'manual',
      send: () =>
        new Promise(resolve => (release = () => resolve(success({ room_state: makeRoomState('a', 'Room') })))),
    });
    await flush();

    const pending = tileOf(el, 'Room');
    expect(pending.querySelector('hw-tile')?.classList.contains('hw-pending')).toBe(true);
    expect(pending.querySelector('hw-tile')?.getAttribute('data-pending-tone')).toBe('manual');
    expect(pending.querySelector('.tile')?.getAttribute('aria-busy')).toBe('true');
    expect(tileOf(el, 'Other').querySelector('hw-tile')?.classList.contains('hw-pending')).toBe(false);

    release();
    await sent;
    await flush();
    expect(tileOf(el, 'Room').querySelector('hw-tile')?.classList.contains('hw-pending')).toBe(false);
  });

  it('rolls the tile back to idle when the command fails', async () => {
    const { el, flush } = await setup(rooms(makeRoomState('a', 'Room')));
    const commands = TestBed.inject(RoomCommandService);
    await commands.submit('a', {
      pendingTone: 'off',
      send: () => Promise.resolve(failure<RoomStateResult>('unknown_error')),
    });
    await flush();
    expect(tileOf(el, 'Room').querySelector('hw-tile')?.classList.contains('hw-pending')).toBe(false);
  });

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

  it('Resume all pulses its row while the command is in flight', async () => {
    const { api, el, flush } = await setup(
      rooms(makeRoomState('a', 'Room', { reason: 'override', override: override() })),
    );
    let release!: () => void;
    api.resumeAllAsync.mockImplementationOnce(
      () => new Promise(resolve => (release = () => resolve(success({ resumed: [
        'a',
      ] })))),
    );
    resumeAllRow(el)?.click();
    await flush();
    const row = el.querySelector('hw-list-row') as HTMLElement;
    expect(row.classList.contains('hw-pending')).toBe(true);
    release();
    await flush();
    expect(row.classList.contains('hw-pending')).toBe(false);
  });
});

describe('FR-302 / FR-311 / FR-510 Away segment, caption and presence tiles (05 § S-01)', () => {
  const caption = (el: HTMLElement) => el.querySelector('.caption')?.textContent?.trim() ?? null;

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

  it.each([
    [
      'everyone_away',
      "Everyone's away",
    ],
    [
      'someone_arriving',
      'Someone is on the way home · following schedule',
    ],
    [
      'set_manually',
      'Set manually',
    ],
  ])('FR-311: reason_text_key %s is shown as a one-line caption under the control (not a banner)', async (key, text) => {
    const { el } = await setup({
      global: makeGlobalState({ mode: 'away', mode_source: 'presence', reason_text_key: key }),
      ...rooms(makeRoomState('a', 'Room')),
    });

    expect(caption(el)).toBe(text);
    expect(el.querySelector('hw-banner')).toBeNull();
  });

  it('shows no caption without a reason, and the arriving house presence when there is no key', async () => {
    const first = await setup(rooms(makeRoomState('a', 'Room')));
    expect(caption(first.el)).toBeNull();
    TestBed.resetTestingModule();

    const second = await setup({
      global: makeGlobalState({ house_presence: 'arriving', reason_text_key: null }),
      ...rooms(makeRoomState('a', 'Room')),
    });
    expect(caption(second.el)).toBe('Someone is on the way home');
  });

  it('FR-303: a room tile in Away shows an "Away" chip and the away target once, in the readout', async () => {
    const { el } = await setup(
      rooms(makeRoomState('a', 'Study', { reason: 'away', effective_target: 16, scheduled_target: 21 })),
    );

    const tile = tileOf(el, 'Study');
    expect(tile.querySelector('.head .presence')?.textContent?.trim()).toBe('Away');
    expect(tile.querySelector('.note')).toBeNull();
    expect(tile.querySelector('.presence')?.textContent).not.toContain('16°');
    expect(tile.querySelector('a')?.getAttribute('aria-label')).toContain('Away');
  });

  it('FR-313: an arriving room tile shows an "Arriving" chip', async () => {
    const { el } = await setup(rooms(makeRoomState('a', 'Study', { reason: 'arriving' })));

    expect(tileOf(el, 'Study').querySelector('.head .presence')?.textContent?.trim()).toBe('Arriving');
  });

  it('shows no presence note on an ordinary or disabled tile', async () => {
    const { el } = await setup(
      rooms(
        makeRoomState('a', 'Normal'),
        makeRoomState('b', 'Off room', { sort_order: 1, enabled: false, reason: 'disabled' }),
      ),
    );

    expect(el.querySelector('.presence')).toBeNull();
  });
});
