import { ApplicationRef } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter, withComponentInputBinding } from '@angular/router';
import { Auth, AuthData, ERR_CANNOT_CONNECT, getAuthOptions } from 'home-assistant-js-websocket';
import { AppComponent } from './app.component';
import { routes } from './app.routes';
import { WEEKDAYS } from './core/api/models/common';
import { Schedule, ScheduleDays } from './core/api/models/config';
import { RoomState, Snapshot } from './core/api/models/state';
import { TOKEN_STORAGE_KEY } from './core/auth/token-storage';
import { ConnectionService } from './core/connection/connection.service';
import { CREATE_CONNECTION, GET_AUTH } from './core/platform/ha-websocket';
import { makeGlobalState, makeRoomState, makeSnapshot } from './core/testing/fixtures';
import { UiStateService } from './core/ui-state/ui-state.service';
import { UI_BUILD_VERSION } from './core/version';
import { DIAL_DEBOUNCE_MS } from './features/room/temperature-dial/temperature-dial.component';
import { SCHEDULE_LOCALE } from './features/schedule/model/schedule-format.service';
import { OverlayHistoryService } from './shared/ui/overlay/overlay-history.service';

// Committed sources hold the 0.0.0-dev placeholder; pin a release-like UI version for the version guard.
const UI_VERSION = '1.0.0';

// App-level smoke test (p17): the real `App` with the real router and the real services, against a fake
// `home-assistant-js-websocket` connection that answers with 04-shaped responses and events. Nothing here is a
// hardware or Home Assistant check; it walks the screens the way a household member and an admin would.

type Listener = (connection: unknown, data?: unknown) => void;
type Handler = (message: Record<string, unknown>) => unknown;

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

// Stands in for the library's Connection: records every message, answers with the registered handlers and lets the
// test push subscription events and socket events.
class FakeHomeAssistant {
  public connected = true;
  public readonly sent: Record<string, unknown>[] = [];
  public readonly subscribed: Record<string, unknown>[] = [];
  public readonly handlers = new Map<string, Handler>();
  public pingResult: () => Promise<void> = () => Promise.resolve();
  private readonly _listeners = new Map<string, Listener[]>();
  private _callback: ((raw: unknown) => void) | null = null;

  public readonly subscribeMessage = vi.fn(
    (callback: (raw: unknown) => void, message: Record<string, unknown>): Promise<() => Promise<void>> => {
      this.subscribed.push(message);
      this._callback = callback;
      return Promise.resolve(() => Promise.resolve());
    },
  );

  public readonly sendMessagePromise = vi.fn((message: Record<string, unknown>): Promise<unknown> => {
    this.sent.push(message);
    const handler = this.handlers.get(String(message['type']));
    if (handler === undefined) {
      // HA rejects with plain error-result objects, not Error instances.
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      return Promise.reject({ code: 'unknown_command', message: 'Unknown command.' });
    }
    try {
      return Promise.resolve(handler(message));
    } catch (rejection) {
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      return Promise.reject(rejection);
    }
  });

  public readonly ping = vi.fn(() => this.pingResult());
  public readonly reconnect = vi.fn();
  public readonly close = vi.fn();

  public addEventListener(type: string, callback: Listener): void {
    this._listeners.set(type, [
      ...(this._listeners.get(type) ?? []),
      callback,
    ]);
  }

  public emit(type: string, data?: unknown): void {
    this._listeners.get(type)?.forEach(callback => callback(this, data));
  }

  // 04 § Subscription events: `{ type, data }`.
  public push(type: string, data: unknown): void {
    this._callback?.({ type, data });
  }

  public sentOfType(type: string): Record<string, unknown>[] {
    return this.sent.filter(message => message['type'] === type);
  }
}

const TOKENS: AuthData = {
  hassUrl: location.origin,
  clientId: `${location.origin}/heatwise/`,
  expires: Date.now() + 100_000_000,
  refresh_token: 'refresh',
  access_token: 'access',
  expires_in: 1800,
};

const LIVING = 'a1b2c3d4-0000-4000-8000-000000000001';
const BEDROOM = 'a1b2c3d4-0000-4000-8000-000000000002';

function makeDays(): ScheduleDays {
  const days = {} as ScheduleDays;
  for (const day of WEEKDAYS) {
    days[day] = [
      { start: '00:00', target: 17 },
      { start: '06:30', target: 21 },
      { start: '08:00', target: 'off' },
      { start: '17:00', target: 21 },
    ];
  }
  return days;
}

function makeSchedule(revision: number, days: ScheduleDays = makeDays()): Schedule {
  return {
    id: 's1',
    room_id: LIVING,
    kind: 'room',
    days,
    revision,
    updated_at: '2026-11-22T10:00:00Z',
    updated_by_user_id: null,
    deleted_at: null,
  };
}

function manualRoom(target: number, durationMin = 60): RoomState {
  return makeRoomState(BEDROOM, 'Bedroom', {
    sort_order: 1,
    effective_target: target,
    reason: 'override',
    override: {
      source: 'app',
      sub_source: null,
      label_key: 'manual',
      target,
      end_type: 'fixed_duration',
      ends_at: new Date(Date.now() + durationMin * 60_000).toISOString(),
    },
  });
}

function realisticSnapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return makeSnapshot({
    unit: '°C',
    time_zone: 'Europe/London',
    integration_version: UI_VERSION,
    global: makeGlobalState({ mode: 'home' }),
    rooms: [
      makeRoomState(LIVING, 'Living room', { heating: true, current_temperature: 20.8, effective_target: 21 }),
      manualRoom(23),
    ],
    ...overrides,
  });
}

interface Harness {
  fixture: ComponentFixture<AppComponent>;
  root: HTMLElement;
  ha: FakeHomeAssistant;
  router: Router;
  ui: UiStateService;
  auth: { revoke: ReturnType<typeof vi.fn> };
  connect: (snapshot?: Snapshot) => Promise<void>;
  settle: () => Promise<void>;
  until: (condition: () => boolean, what: string) => Promise<void>;
}

interface BootOptions {
  integrationVersion?: string;
  connectError?: unknown;
}

function boot(options: BootOptions = {}): Harness {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem(TOKEN_STORAGE_KEY, JSON.stringify(TOKENS));

  const ha = new FakeHomeAssistant();
  const auth = { revoke: vi.fn().mockResolvedValue(undefined), data: TOKENS };
  const connectionGate = deferred<FakeHomeAssistant>();
  const getAuth = vi.fn((_options?: getAuthOptions) => Promise.resolve(auth as unknown as Auth));
  const createConnection = vi.fn((): Promise<FakeHomeAssistant> => {
    if (options.connectError !== undefined) {
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      return Promise.reject(options.connectError);
    }
    return connectionGate.promise;
  });

  // The one plain HTTP call of the UI: GET /api/heatwise/version (04 § API version endpoint).
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve({
        status: 200,
        ok: true,
        json: () =>
          Promise.resolve({
            integration_version: options.integrationVersion ?? UI_VERSION,
            api_version: 1,
            min_client_api_version: 1,
          }),
      }),
    ),
  );

  TestBed.configureTestingModule({
    providers: [
      provideRouter(routes, withComponentInputBinding()),
      { provide: GET_AUTH, useValue: getAuth },
      { provide: CREATE_CONNECTION, useValue: createConnection },
      { provide: SCHEDULE_LOCALE, useValue: 'en-GB' },
      { provide: UI_BUILD_VERSION, useValue: UI_VERSION },
    ],
  });

  const fixture = TestBed.createComponent(AppComponent);
  const root = fixture.nativeElement as HTMLElement;
  const router = TestBed.inject(Router);
  const ui = TestBed.inject(UiStateService);

  const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
  const render = (): void => {
    fixture.detectChanges();
    // Overlays (dialogs, sheets) are not children of the app fixture.
    TestBed.inject(ApplicationRef).tick();
  };
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 3; i++) {
      render();
      await fixture.whenStable();
      await sleep(5);
    }
    render();
  };
  const until = async (condition: () => boolean, what: string): Promise<void> => {
    for (let i = 0; i < 300; i++) {
      if (condition())
        return;

      await sleep(10);
      render();
    }
    throw new Error(`Timed out waiting for: ${what}`);
  };

  // Mirrors what the app initializer does: start the connection without awaiting it.
  const connect = async (snapshot?: Snapshot): Promise<void> => {
    void TestBed.inject(ConnectionService).startAsync();
    await router.navigateByUrl('/');
    if (options.connectError !== undefined)
      return;

    await until(() => createConnection.mock.calls.length > 0, 'the connection to be created');
    connectionGate.resolve(ha);
    if (options.integrationVersion !== undefined && options.integrationVersion !== UI_VERSION)
      return;

    await until(() => ha.subscribed.length > 0, 'heatwise/subscribe');
    if (snapshot !== undefined) {
      ha.push('snapshot', snapshot);
      await settle();
    }
  };

  return { fixture, root, ha, router, ui, auth, connect, settle, until };
}

const buttonByText = (scope: ParentNode, label: string): HTMLElement | undefined =>
  Array.from(scope.querySelectorAll<HTMLElement>('button')).find(
    button => (button.textContent ?? '').trim() === label,
  );

const bodyButton = (label: string): HTMLElement | undefined => buttonByText(document.body, label);
const textOf = (root: ParentNode): string => (root.textContent ?? '').replace(/\s+/g, ' ');

function installHandlers(ha: FakeHomeAssistant): void {
  ha.handlers.set('heatwise/rooms/get', message => {
    const roomId = String(message['room_id']);
    return {
      room: {
        id: roomId,
        name: roomId === LIVING ? 'Living room' : 'Bedroom',
        enabled: true,
        sort_order: 0,
        area_id: null,
        zones: [],
        zone_write_mode: 'all',
        primary_zone: null,
        sensors: { temperature: null, humidity: null, window_contacts: [] },
        schedule_id: 's1',
        fallback_schedule_id: null,
        override_policy: { type: 'until_next_block' },
        away_temp: null,
        presence_enabled: false,
        window_enabled: false,
        preheat_enabled: false,
        preheat_level: 'balance',
        revision: 1,
        created_at: '2026-11-01T10:00:00Z',
        updated_at: '2026-11-01T10:00:00Z',
        deleted_at: null,
      },
      schedule: makeSchedule(7),
      entities: makeRoomState(roomId, 'x').entities,
      unit: '°C',
    };
  });
  ha.handlers.set('heatwise/settings/get', () => ({
    settings: {
      general: {
        temp_min: 5,
        temp_max: 25,
        frost_protection_temp: 10,
        off_strategy: 'hvac_off',
        default_override_policy: { type: 'until_next_block' },
        boost_temp: 25,
        boost_duration_min: 30,
        archive_retention_days: 30,
        new_device_repairs_issue: true,
        statistics_sensors: true,
        default_schedule: makeDays(),
        away_temp_default: 16,
      },
      detection: {},
      lease: {
        mode: 'renew_same',
        timer_min: 120,
        interval_min: 90,
        jitter_min: 5,
        nudge_delta_c: 0.5,
        nudge_hold_s: 20,
        aligned_write_delay_s: 30,
        failure_issue_after: 3,
      },
      writes: {},
    },
    unit: '°C',
  }));
  ha.handlers.set('heatwise/suggestions/list', () => ({ pending: [], ignored_count: 0 }));
  ha.handlers.set('heatwise/schedules/get', () => ({ schedule: makeSchedule(7), unit: '°C' }));
}

describe('smoke: the real App against a fake home-assistant-js-websocket connection', () => {
  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    await TestBed.inject(OverlayHistoryService).whenSettled();
  });

  it('FR-524 / FR-526 / FR-510: boots through Booting and Loading to Connected and shows the Home tiles', async () => {
    const h = boot();
    h.fixture.detectChanges();
    // Booting: the splash, no banner slot, nothing else.
    expect(h.root.querySelector('hw-splash')).not.toBeNull();
    expect(h.root.querySelector('hw-banner-slot')).toBeNull();

    await h.connect();
    await h.settle();
    // Loading: socket authenticated, no snapshot yet: skeleton tiles, a named progress bar, values dimmed, no controls.
    expect(h.ui.state()).toBe('loading');
    expect(h.root.querySelector('hw-splash')).toBeNull();
    expect(h.root.querySelector('hw-progress-bar [role="progressbar"]')).not.toBeNull();
    expect(h.root.querySelector('main.dimmed')).not.toBeNull();
    expect(h.root.querySelectorAll('hw-skeleton').length).toBeGreaterThan(0);
    expect(h.root.querySelectorAll('hw-room-tile')).toHaveLength(0);

    // The handshake: version endpoint first, then only heatwise/subscribe with this build's version (DF-01, FR-815).
    expect(fetch).toHaveBeenCalledWith('/api/heatwise/version', expect.anything());
    expect(h.ha.subscribed).toEqual([
      { type: 'heatwise/subscribe', ui_version: UI_VERSION },
    ]);
    expect(h.ha.sent.map(message => message['type'])).not.toContain('subscribe_entities');

    // Connected: the first snapshot.
    h.ha.push('snapshot', realisticSnapshot());
    await h.settle();
    expect(h.ui.state()).toBe('connected');
    expect(h.root.querySelector('hw-progress-bar')).toBeNull();
    expect(h.root.querySelector('main.dimmed')).toBeNull();
    expect(h.root.querySelectorAll('hw-banner')).toHaveLength(0);

    const tiles = Array.from(h.root.querySelectorAll('hw-room-tile'));
    expect(tiles).toHaveLength(2);
    expect(textOf(tiles[0])).toContain('Living room');
    expect(textOf(tiles[0])).toContain('20.8');
    expect(textOf(tiles[1])).toContain('Bedroom');
    // A manual room has its own Resume schedule row ("Resume all" appears from two manual rooms on, IR-09); the mode
    // control offers Home, Away and Off.
    expect(textOf(h.root)).toContain('Resume schedule');
    const modes = Array.from(h.root.querySelectorAll('[role="radio"]')).map(radio => radio.textContent?.trim());
    expect(modes).toEqual([
      'Home',
      'Away',
      'Off',
    ]);

    // A push event changes a tile without a refetch (room_state), a suggestions event badges Settings for admins.
    h.ha.push('room_state', makeRoomState(LIVING, 'Living room', { current_temperature: 21.4 }));
    h.ha.push('suggestions', { pending_count: 1 });
    await h.settle();
    expect(textOf(h.root.querySelector('hw-room-tile') as HTMLElement)).toContain('21.4');
    expect(h.root.querySelector('[data-testid="settings-alert-dot"]')).not.toBeNull();
  });

  it('FR-512 / FR-541 / IR-26 / FR-513 / NFR-506: room detail, set an override with a duration, then resume', async () => {
    const h = boot();
    installHandlers(h.ha);
    await h.connect(realisticSnapshot());

    // Home tile -> room detail (a real router link).
    (h.root.querySelector('hw-room-tile a.tile') as HTMLElement).click();
    await h.until(() => h.root.querySelector('[role="slider"]') !== null, 'the dial');
    await h.settle();
    expect(h.router.url).toBe(`/room/${LIVING}`);
    expect(h.root.querySelector('h1')?.textContent).toContain('Living room');
    expect(textOf(h.root)).not.toContain('Resume schedule');

    // One keyboard step on the dial is debounced for 1.0 s (IR-03) and then sent once, with the chosen end.
    h.ha.handlers.set('heatwise/rooms/override/set', message => ({
      room_state: makeRoomState(LIVING, 'Living room', {
        effective_target: message['target'] as number,
        reason: 'override',
        override: {
          source: 'app',
          sub_source: null,
          label_key: 'manual',
          target: message['target'] as number,
          end_type: 'fixed_duration',
          ends_at: new Date(Date.now() + 3_600_000).toISOString(),
        },
      }),
    }));
    const dial = h.root.querySelector('[role="slider"]') as HTMLElement;
    dial.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    await h.settle();
    expect(h.ha.sentOfType('heatwise/rooms/override/set')).toHaveLength(0);
    await new Promise(resolve => setTimeout(resolve, DIAL_DEBOUNCE_MS + 200));
    await h.until(() => h.ha.sentOfType('heatwise/rooms/override/set').length === 1, 'the override command');
    // The first change uses the room policy (no `end`).
    expect(h.ha.sentOfType('heatwise/rooms/override/set')[0]).toEqual({
      type: 'heatwise/rooms/override/set',
      room_id: LIVING,
      target: 21.5,
    });

    // The server's room_state replaces the optimistic value; the UI shows Manual and a one-tap Resume (NFR-506).
    await h.until(() => textOf(h.root).includes('Resume schedule'), 'the Resume schedule button');
    expect(textOf(h.root.querySelector('.status') as HTMLElement)).toContain('Manual');

    // "Keep this until" now offers the end; sliding to one hour and applying in the action sheet re-sends the target with it (NAV-08).
    (h.root.querySelector('hw-duration-picker button') as HTMLElement).click();
    await h.until(() => document.querySelector('hw-keep-until-sheet') !== null, 'the keep-until sheet');
    await h.settle();
    const slider = document.querySelector('hw-keep-until-sheet input[type="range"]') as HTMLInputElement;
    // Home is 5 min; eleven stops of 5 min later is one hour.
    for (const key of [
      'Home',
      ...Array<string>(11).fill('ArrowRight'),
    ])
      slider.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

    await h.settle();
    Array.from(document.querySelectorAll<HTMLElement>('hw-keep-until-sheet button'))
      .find(button => (button.textContent ?? '').trim() === 'Apply')
      ?.click();
    await h.until(() => h.ha.sentOfType('heatwise/rooms/override/set').length === 2, 'the second override command');
    expect(h.ha.sentOfType('heatwise/rooms/override/set')[1]).toEqual({
      type: 'heatwise/rooms/override/set',
      room_id: LIVING,
      target: 21.5,
      end: { type: 'fixed_duration', duration_min: 60 },
    });

    h.ha.handlers.set('heatwise/rooms/override/resume', () => ({
      room_state: makeRoomState(LIVING, 'Living room'),
    }));
    buttonByText(h.root, 'Resume schedule')?.click();
    await h.until(() => h.ha.sentOfType('heatwise/rooms/override/resume').length === 1, 'the resume command');
    expect(h.ha.sentOfType('heatwise/rooms/override/resume')[0]).toEqual({
      type: 'heatwise/rooms/override/resume',
      room_id: LIVING,
    });
    await h.until(() => !textOf(h.root).includes('Resume schedule'), 'Resume to disappear');
  }, 20_000);

  it('FR-518 / FR-520 / FR-206: the schedule editor saves, hits a revision conflict, and overwrites', async () => {
    const h = boot();
    installHandlers(h.ha);
    await h.connect(realisticSnapshot());

    await h.router.navigateByUrl(`/room/${LIVING}`);
    await h.until(() => h.root.querySelector('nav.links a') !== null, 'the room detail links');
    (h.root.querySelector('nav.links a') as HTMLElement).click();
    await h.until(() => h.root.querySelector('hw-day-bar') !== null, 'the schedule screen');
    expect(h.root.querySelector('hw-nav-bar .back')?.textContent).toContain('Living room');

    // Select the first period on the 24-hour bar and move its start edge with the keyboard, then save.
    (h.root.querySelector('hw-day-bar .segment') as HTMLElement).click();
    await h.until(() => h.root.querySelector('hw-day-bar [role="slider"]') !== null, 'the bar handles');
    const handle = h.root.querySelector('hw-day-bar [role="slider"]') as HTMLElement;
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    await h.settle();

    const changedElsewhere = makeDays();
    changedElsewhere.mon = [
      { start: '00:00', target: 18 },
      { start: '07:00', target: 21 },
    ];
    let attempts = 0;
    h.ha.handlers.set('heatwise/schedules/set', message => {
      attempts += 1;
      if (attempts === 1) {
        // 04: revision_conflict carries the current schedule in `data.current`.
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw {
          code: 'revision_conflict',
          message: 'The schedule was changed.',
          data: { current: makeSchedule(9, changedElsewhere) },
        };
      }
      return { schedule: makeSchedule(10, message['days'] as ScheduleDays), unit: '°C' };
    });

    buttonByText(h.root.querySelector('hw-nav-bar') as HTMLElement, 'Save')?.click();
    await h.until(() => document.querySelector('hw-schedule-conflict-dialog') !== null, 'the conflict dialog');
    await h.settle();
    expect(textOf(document.body)).toContain('This schedule was changed elsewhere');
    const first = h.ha.sentOfType('heatwise/schedules/set')[0];
    expect(first['expected_revision']).toBe(7);
    expect(first['room_id']).toBe(LIVING);

    // Overwrite: the same draft goes out again against the revision the server reported.
    bodyButton('Overwrite')?.click();
    await h.until(() => h.ha.sentOfType('heatwise/schedules/set').length === 2, 'the second save');
    expect(h.ha.sentOfType('heatwise/schedules/set')[1]['expected_revision']).toBe(9);
    await h.until(() => textOf(document.body).includes('Schedule saved'), 'the saved confirmation');
  });

  it('FR-521 / FR-533 / FR-508 / IR-11: Settings for an admin, About, and sign-out after a confirmation', async () => {
    const h = boot();
    installHandlers(h.ha);
    await h.connect(realisticSnapshot());

    const settingsButton = h.root.querySelector<HTMLElement>('hw-large-title a.settings');
    settingsButton?.click();
    await h.until(() => h.router.url === '/settings', 'the Settings route');
    await h.settle();
    const screen = textOf(h.root);
    for (const row of [
      'Manage rooms',
      'Tado manual-control timer',
      'Backup',
    ])
      expect(screen).toContain(row);

    // The admin-only pages open (the guard waits for the role) and load through settings/get.
    await h.router.navigateByUrl('/settings/defaults');
    await h.until(() => h.ha.sentOfType('heatwise/settings/get').length > 0, 'settings/get');
    expect(h.router.url).toBe('/settings/defaults');

    // S-05a: About shows the versions; Sign out asks first and names the consequence.
    await h.router.navigateByUrl('/settings/general');
    await h.until(() => buttonByText(h.root, 'Sign out') !== undefined, 'the Sign out button');
    expect(textOf(h.root)).toContain(UI_VERSION);
    buttonByText(h.root, 'Sign out')?.click();
    await h.until(() => document.querySelector('hw-confirm-dialog') !== null, 'the confirmation');
    await h.settle();
    expect(textOf(document.body)).toContain('does not end your Authentik session');
    expect(h.auth.revoke).not.toHaveBeenCalled();

    const confirm = Array.from(document.querySelectorAll<HTMLElement>('hw-confirm-dialog button')).find(
      button => (button.textContent ?? '').trim() === 'Sign out',
    );
    confirm?.click();
    await h.until(() => h.root.querySelector('hw-signed-out') !== null, 'the signed-out screen');
    // AUTH-05: the refresh token is revoked, the saved tokens are gone, the connection is closed, no data is shown.
    expect(h.auth.revoke).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull();
    expect(h.root.querySelector('hw-room-tile')).toBeNull();
    expect(h.ha.close).toHaveBeenCalled();
  });

  it('FR-521 / FR-529 / IR-13 / NAV-03 / DF-03: a non-admin sees no admin settings and cannot open admin routes', async () => {
    const h = boot();
    installHandlers(h.ha);
    await h.connect(
      realisticSnapshot({ user: { id: 'user-2', is_admin: false, can_control: true }, pending_suggestions: 0 }),
    );

    await h.router.navigateByUrl('/settings');
    await h.until(() => textOf(h.root).includes('More settings are available'), 'the non-admin note');
    const screen = textOf(h.root);
    for (const row of [
      'Manage rooms',
      'Tado manual-control timer',
      'Backup',
      'Defaults',
    ])
      expect(screen).not.toContain(row);

    // Admin routes show the explanation with a link to Home (NAV-03), and nothing is sent.
    await h.router.navigateByUrl('/settings/rooms');
    await h.until(() => h.router.url === '/no-access', 'the no-access page');
    await h.settle();
    expect(textOf(h.root)).toContain('Only Home Assistant administrators can open this page');
    expect((h.root.querySelector('hw-link-button a') as HTMLAnchorElement).getAttribute('href')).toBe('/');
    expect(h.ha.sent.map(message => message['type'])).not.toContain('heatwise/rooms/list');

    // The schedule is read-only for them: no Save and no draggable boundaries (FR-208).
    await h.router.navigateByUrl(`/room/${LIVING}/schedule?day=mon`);
    await h.until(() => h.root.querySelector('hw-day-bar') !== null, 'the day editor');
    expect(h.root.querySelector('hw-day-bar [role="slider"]')).toBeNull();
    expect(buttonByText(h.root, 'Save')).toBeUndefined();
    expect(h.ha.sentOfType('heatwise/schedules/set')).toHaveLength(0);
  });

  it('FR-529: HA read-only users see every control disabled with "View only"', async () => {
    const h = boot();
    installHandlers(h.ha);
    await h.connect(realisticSnapshot({ user: { id: 'user-3', is_admin: false, can_control: false } }));

    await h.router.navigateByUrl(`/room/${LIVING}`);
    await h.until(() => h.root.querySelector('[role="slider"]') !== null, 'the dial');
    expect(textOf(h.root)).toContain('View only');
    expect((h.root.querySelector('[role="slider"]') as HTMLElement).getAttribute('aria-disabled')).toBe('true');
  });

  it('FR-814 / FR-815: a newer integration ends in "Reload to update" and a newer UI in "Restart Home Assistant"', async () => {
    const older = boot({ integrationVersion: '9.9.9' });
    installHandlers(older.ha);
    await older.connect();
    await older.until(() => textOf(older.root).includes('Reload to update'), 'the Reload to update banner');
    expect(older.ui.state()).toBe('version-mismatch');
    // No subscription and no command goes out while the versions differ (11 rule 5).
    expect(older.ha.subscribed).toHaveLength(0);
    expect(older.root.querySelectorAll('hw-banner')).toHaveLength(1);
    TestBed.resetTestingModule();

    const newer = boot({ integrationVersion: '0.0.1' });
    installHandlers(newer.ha);
    await newer.connect();
    await newer.until(
      () => textOf(newer.root).includes('Restart Home Assistant to finish updating Heatwise'),
      'the restart banner',
    );
    expect(newer.ui.state()).toBe('version-mismatch');
    expect(newer.ha.subscribed).toHaveLength(0);
  });

  it('FR-524 / ST-02 / IR-21: unreachable shows last-known values read-only behind one assertive banner, then recovers', async () => {
    const h = boot();
    installHandlers(h.ha);
    await h.connect(realisticSnapshot());
    vi.useFakeTimers({ toFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'Date',
    ] });

    // Reconnecting: silent for 3 s (no flicker), then a slim polite banner and dimmed values; controls are off.
    h.ha.emit('disconnected');
    await vi.advanceTimersByTimeAsync(1000);
    h.fixture.detectChanges();
    expect(h.ui.state()).toBe('reconnecting');
    expect(h.root.querySelectorAll('hw-banner')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2500);
    h.fixture.detectChanges();
    expect(textOf(h.root)).toContain('Reconnecting…');
    expect(h.root.querySelector('main.dimmed')).not.toBeNull();

    // Unreachable after 15 s: one persistent assertive banner with Retry and the last-updated time; the tiles remain.
    await vi.advanceTimersByTimeAsync(12_000);
    h.fixture.detectChanges();
    expect(h.ui.state()).toBe('unreachable');
    expect(h.root.querySelectorAll('hw-banner')).toHaveLength(1);
    expect(h.root.querySelector('hw-banner [role="alert"]')).not.toBeNull();
    expect(textOf(h.root)).toContain('Home Assistant unreachable');
    expect(textOf(h.root)).toContain('Last updated');
    expect(buttonByText(h.root, 'Retry')).toBeDefined();
    expect(h.root.querySelectorAll('hw-room-tile')).toHaveLength(2);
    expect(h.ui.controlsLive()).toBe(false);

    // The library reconnects: the version check and a fresh subscription run first, then Connected again.
    h.ha.emit('ready');
    await vi.advanceTimersByTimeAsync(10);
    h.ha.push('snapshot', realisticSnapshot());
    await vi.advanceTimersByTimeAsync(10);
    h.fixture.detectChanges();
    expect(h.ui.state()).toBe('connected');
    expect(h.root.querySelectorAll('hw-banner')).toHaveLength(0);
    expect(h.ha.subscribed).toHaveLength(2);
  });

  it('FR-527 / ST-02: no message or ping reply for 90 s is Stale, with an "Updating…" banner and disabled controls', async () => {
    const h = boot();
    installHandlers(h.ha);
    await h.connect(realisticSnapshot());
    vi.useFakeTimers({ toFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'Date',
    ] });
    // A socket that stays open but never answers.
    h.ha.pingResult = () => new Promise<void>(() => undefined);
    // A new snapshot arms the 30 s ping and the 90 s stale timer on the fake clock.
    h.ha.push('snapshot', realisticSnapshot());

    await vi.advanceTimersByTimeAsync(95_000);
    h.fixture.detectChanges();
    expect(h.ui.state()).toBe('stale');
    expect(textOf(h.root)).toContain('Updating…');
    expect(h.ui.controlsLive()).toBe(false);
    expect(h.ha.ping).toHaveBeenCalled();

    // A message brings it back.
    h.ha.push('room_state', makeRoomState(LIVING, 'Living room', { current_temperature: 21.1 }));
    h.fixture.detectChanges();
    expect(h.ui.state()).toBe('connected');
  });

  it('ST-01 / FR-506: a failed connection is Unreachable with Retry and never signs the user out', async () => {
    const h = boot({ connectError: ERR_CANNOT_CONNECT });
    await h.connect();
    await h.until(() => h.ui.state() === 'unreachable', 'the Unreachable state');
    await h.settle();
    expect(textOf(h.root)).toContain('Home Assistant unreachable');
    expect(h.root.querySelector('hw-signed-out')).toBeNull();
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).not.toBeNull();
  });
});
