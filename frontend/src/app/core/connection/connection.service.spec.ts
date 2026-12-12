import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { Auth, ERR_CANNOT_CONNECT, ERR_INVALID_AUTH } from 'home-assistant-js-websocket';
import { AuthInitResult, AuthService } from '../auth/auth.service';
import { SnapshotCacheService } from '../cache/snapshot-cache.service';
import { ServiceWorkerService } from '../pwa/service-worker.service';
import { CREATE_CONNECTION } from '../platform/ha-websocket';
import { HeatwiseStore } from '../state/heatwise-store';
import { makeSnapshot } from '../testing/fixtures';
import { UiStateService } from '../ui-state/ui-state.service';
import { UI_BUILD_VERSION } from '../version';
import { PING_INTERVAL_MS, ConnectionService } from './connection.service';
import { SEEN_LOADED_KEY, SEEN_LOADED_MAX_AGE_MS, STARTING_GRACE_MS, STARTING_RETRY_MS } from './starting-detection';
import { VersionEndpointService, VersionFetchResult } from './version-endpoint.service';

// Committed sources hold the 0.0.0-dev placeholder; pin a release-like UI version for the version guard.
const UI_VERSION = '1.0.0';

type Listener = (connection: unknown, data?: unknown) => void;

class FakeConnection {
  public connected = true;
  public readonly listeners = new Map<string, Listener[]>();
  public eventCallback: ((raw: unknown) => void) | null = null;
  public subscribeError: unknown = null;

  public readonly subscribeMessage = vi.fn(
    (callback: (raw: unknown) => void, _message: unknown, _options: unknown): Promise<() => Promise<void>> => {
      if (this.subscribeError !== null) {
        // HA rejects with plain error-result objects, not Error instances.
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        return Promise.reject(this.subscribeError);
      }
      this.eventCallback = callback;
      return Promise.resolve(() => Promise.resolve());
    },
  );
  public haConfig: unknown = { state: 'RUNNING', components: [] };
  // Answer of `config_entries/get`; an Error rejects (non-admin: forbidden).
  public entries: unknown = new Error('unauthorized');
  public readonly sendMessagePromise = vi.fn((message: { type: string }): Promise<unknown> => {
    if (message.type === 'get_config') {
      return Promise.resolve(this.haConfig);
    }
    if (message.type === 'config_entries/get') {

      return this.entries instanceof Error ? Promise.reject(this.entries) : Promise.resolve(this.entries);
    }
    return Promise.resolve(makeSnapshot());
  });
  public readonly ping = vi.fn().mockResolvedValue(undefined);
  public readonly reconnect = vi.fn();
  public readonly close = vi.fn();

  public addEventListener(type: string, callback: Listener): void {
    this.listeners.set(type, [
      ...(this.listeners.get(type) ?? []),
      callback,
    ]);
  }

  public emit(type: string, data?: unknown): void {
    this.listeners.get(type)?.forEach(callback => callback(this, data));
  }
}

function okVersion(version: string): VersionFetchResult {
  return { kind: 'ok', info: { integration_version: version, api_version: 1, min_client_api_version: 1 } };
}

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

interface Harness {
  service: ConnectionService;
  connection: FakeConnection;
  ui: UiStateService;
  store: HeatwiseStore;
  auth: { handleInvalidAuth: ReturnType<typeof vi.fn>; signOutAsync: ReturnType<typeof vi.fn> };
  versions: { fetchAsync: ReturnType<typeof vi.fn> };
  sw: { forceUpdateAsync: ReturnType<typeof vi.fn> };
  cache: { clearAsync: ReturnType<typeof vi.fn>; save: ReturnType<typeof vi.fn> };
  createConnection: ReturnType<typeof vi.fn>;
}

function setup(
  options: {
    version?: VersionFetchResult;
    init?: AuthInitResult;
    createConnection?: ReturnType<typeof vi.fn>;
  } = {},
): Harness {
  const connection = new FakeConnection();
  const auth = {
    initAsync: vi.fn().mockResolvedValue(options.init ?? { kind: 'ready', auth: {} as Auth }),
    handleInvalidAuth: vi.fn(),
    signOutAsync: vi.fn().mockResolvedValue(undefined),
    signInAsync: vi.fn().mockResolvedValue(undefined),
    signedOutInAnotherTab$: new Subject<void>(),
  };
  const versions = { fetchAsync: vi.fn().mockResolvedValue(options.version ?? okVersion(UI_VERSION)) };
  const sw = {
    forceUpdateAsync: vi.fn().mockResolvedValue('no-update'),
    checkForUpdateAsync: vi.fn().mockResolvedValue(undefined),
    visibilityChanged: vi.fn(),
    reload: vi.fn(),
  };
  const cache = {
    lastUserId: vi.fn().mockReturnValue(null),
    loadAsync: vi.fn().mockResolvedValue({ status: 'empty' }),
    save: vi.fn(),
    flushAsync: vi.fn().mockResolvedValue(undefined),
    clearAsync: vi.fn().mockResolvedValue(undefined),
  };
  const createConnection = options.createConnection ?? vi.fn().mockResolvedValue(connection);
  TestBed.configureTestingModule({
    providers: [
      { provide: AuthService, useValue: auth },
      { provide: VersionEndpointService, useValue: versions },
      { provide: ServiceWorkerService, useValue: sw },
      { provide: SnapshotCacheService, useValue: cache },
      { provide: CREATE_CONNECTION, useValue: createConnection },
      { provide: UI_BUILD_VERSION, useValue: UI_VERSION },
    ],
  });
  return {
    service: TestBed.inject(ConnectionService),
    connection,
    ui: TestBed.inject(UiStateService),
    store: TestBed.inject(HeatwiseStore),
    auth,
    versions,
    sw,
    cache,
    createConnection,
  };
}

describe('FR-814 / FR-815 / FR-527 connection service', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setVisibility('visible');
    localStorage.removeItem(SEEN_LOADED_KEY);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('FR-815: checks the version endpoint, then subscribes with ui_version and only heatwise/subscribe (DF-01)', async () => {
    const h = setup();

    await h.service.startAsync();

    expect(h.versions.fetchAsync).toHaveBeenCalledTimes(1);
    expect(h.connection.subscribeMessage).toHaveBeenCalledTimes(1);
    const call = h.connection.subscribeMessage.mock.calls[0];
    expect(call[1]).toEqual({ type: 'heatwise/subscribe', ui_version: UI_VERSION });
    expect(JSON.stringify(call[1])).not.toContain('subscribe_entities');
  });

  it('becomes Connected on the first snapshot event and fills the store', async () => {
    const h = setup();
    await h.service.startAsync();
    expect(h.ui.state()).toBe('loading');

    h.connection.eventCallback?.({ type: 'snapshot', data: makeSnapshot() });

    expect(h.ui.state()).toBe('connected');
    expect(h.store.rooms().length).toBe(1);
    expect(h.cache.save).toHaveBeenCalled();
  });

  it('FR-814: a newer integration triggers a service-worker update, then "Reload to update" and no subscription', async () => {
    const h = setup({ version: okVersion('9.9.9') });

    await h.service.startAsync();

    expect(h.sw.forceUpdateAsync).toHaveBeenCalledWith('9.9.9');
    expect(h.ui.state()).toBe('version-mismatch');
    expect(h.ui.versionMismatch()).toBe('reload-to-update');
    expect(h.connection.subscribeMessage).not.toHaveBeenCalled();
  });

  it('FR-814: a UI newer than the integration ends in "Restart Home Assistant", read-only, not looping', async () => {
    const h = setup({ version: okVersion('0.0.1') });

    await h.service.startAsync();

    expect(h.ui.state()).toBe('version-mismatch');
    expect(h.ui.versionMismatch()).toBe('restart-pending');
    expect(h.ui.controlsLive()).toBe(false);
    expect(h.sw.forceUpdateAsync).toHaveBeenCalledTimes(1);
  });

  it('FR-815: handles ui_version_mismatch from heatwise/subscribe like a version difference', async () => {
    const h = setup();
    h.connection.subscribeError = {
      code: 'ui_version_mismatch',
      message: 'mismatch',
      data: { integration_version: '0.0.1', ui_version: UI_VERSION },
    };

    await h.service.startAsync();

    expect(h.ui.state()).toBe('version-mismatch');
    expect(h.ui.versionMismatch()).toBe('restart-pending');
  });

  it('NotSetUp when the version endpoint answers 404 and when subscribe says the integration is not loaded', async () => {
    const missing = setup({ version: { kind: 'not-found' } });
    await missing.service.startAsync();
    expect(missing.ui.state()).toBe('not-set-up');
    expect(missing.connection.subscribeMessage).not.toHaveBeenCalled();
  });

  it('NotSetUp on not_loaded from heatwise/subscribe, retried every 10 s', async () => {
    const h = setup();
    h.connection.subscribeError = { code: 'not_loaded', message: 'not loaded' };
    h.connection.entries = []; // The admin's config entry list says: no heatwise entry.
    await h.service.startAsync();
    expect(h.ui.state()).toBe('not-set-up');

    h.connection.subscribeError = null;
    await vi.advanceTimersByTimeAsync(10_000);
    h.connection.eventCallback?.({ type: 'snapshot', data: makeSnapshot() });

    expect(h.ui.state()).toBe('connected');
  });

  describe('Starting vs NotSetUp', () => {
    it('HA core state STARTING -> Starting, retried fast, then the app once Heatwise answers; the flag is written', async () => {
      const h = setup({ version: { kind: 'not-found' } });
      h.connection.haConfig = { state: 'STARTING', components: [] };
      await h.service.startAsync();
      expect(h.ui.state()).toBe('starting');
      expect(localStorage.getItem(SEEN_LOADED_KEY)).toBeNull();

      h.versions.fetchAsync.mockResolvedValue(okVersion(UI_VERSION));
      await vi.advanceTimersByTimeAsync(STARTING_RETRY_MS);
      h.connection.eventCallback?.({ type: 'snapshot', data: makeSnapshot() });

      expect(h.ui.state()).toBe('connected');
      expect(localStorage.getItem(SEEN_LOADED_KEY)).not.toBeNull();
    });

    it.each([
      'setup_in_progress',
      'setup_retry',
      'not_loaded',
    ])('running HA and an entry in state %s -> Starting', async state => {
      const h = setup({ version: { kind: 'not-found' } });
      h.connection.entries = [
        { domain: 'heatwise', state, disabled_by: null },
      ];
      await h.service.startAsync();
      expect(h.ui.state()).toBe('starting');
    });

    it('running HA and no entry -> NotSetUp, even if this browser saw Heatwise before', async () => {
      localStorage.setItem(SEEN_LOADED_KEY, String(Date.now()));
      const h = setup({ version: { kind: 'not-found' } });
      h.connection.entries = [];
      await h.service.startAsync();
      expect(h.ui.state()).toBe('not-set-up');
    });

    it('a disabled entry -> NotSetUp', async () => {
      const h = setup({ version: { kind: 'not-found' } });
      h.connection.entries = [
        { domain: 'heatwise', state: 'not_loaded', disabled_by: 'user' },
      ];
      await h.service.startAsync();
      expect(h.ui.state()).toBe('not-set-up');
    });

    it('a disabled entry is NotSetUp even though Home Assistant still lists the heatwise component', async () => {
      const h = setup({ version: { kind: 'not-found' } });
      h.connection.haConfig = { state: 'RUNNING', components: [
        'heatwise',
      ] };
      h.connection.entries = [
        { domain: 'heatwise', state: 'not_loaded', disabled_by: 'user' },
      ];
      await h.service.startAsync();
      expect(h.ui.state()).toBe('not-set-up');
    });

    it('a loaded entry whose component is listed but does not answer is Starting within the grace period', async () => {
      const h = setup({ version: { kind: 'not-found' } });
      h.connection.haConfig = { state: 'RUNNING', components: [
        'heatwise',
      ] };
      h.connection.entries = [
        { domain: 'heatwise', state: 'loaded', disabled_by: null },
      ];
      await h.service.startAsync();
      expect(h.ui.state()).toBe('starting');
    });

    it('non-admin who saw Heatwise before -> Starting within the grace period, NotSetUp after it', async () => {
      localStorage.setItem(SEEN_LOADED_KEY, String(Date.now()));
      const h = setup({ version: { kind: 'not-found' } });
      await h.service.startAsync();
      expect(h.ui.state()).toBe('starting');

      await vi.advanceTimersByTimeAsync(STARTING_GRACE_MS + STARTING_RETRY_MS);
      expect(h.ui.state()).toBe('not-set-up');
    });

    it('a loaded component that does not answer is Starting only within the grace period', async () => {
      const h = setup({ version: { kind: 'not-found' } });
      h.connection.haConfig = { state: 'RUNNING', components: [
        'heatwise',
      ] };
      await h.service.startAsync();
      expect(h.ui.state()).toBe('starting');
      await vi.advanceTimersByTimeAsync(STARTING_GRACE_MS + STARTING_RETRY_MS);
      expect(h.ui.state()).toBe('not-set-up');
    });

    it('a long setup_retry entry is Starting only within the grace period', async () => {
      const h = setup({ version: { kind: 'not-found' } });
      h.connection.entries = [
        { domain: 'heatwise', state: 'setup_retry', disabled_by: null },
      ];
      await h.service.startAsync();
      expect(h.ui.state()).toBe('starting');
      await vi.advanceTimersByTimeAsync(STARTING_GRACE_MS + STARTING_RETRY_MS);
      expect(h.ui.state()).toBe('not-set-up');
    });

    it('HA core not RUNNING stays Starting beyond the grace period', async () => {
      const h = setup({ version: { kind: 'not-found' } });
      h.connection.haConfig = { state: 'STARTING', components: [] };
      await h.service.startAsync();
      await vi.advanceTimersByTimeAsync(STARTING_GRACE_MS * 3);
      expect(h.ui.state()).toBe('starting');
    });

    it('a seen-before flag older than 7 days does not count', async () => {
      localStorage.setItem(SEEN_LOADED_KEY, String(Date.now() - SEEN_LOADED_MAX_AGE_MS - 1000));
      const h = setup({ version: { kind: 'not-found' } });
      await h.service.startAsync();
      expect(h.ui.state()).toBe('not-set-up');
    });

    it('every successful handshake refreshes the seen-before timestamp', async () => {
      localStorage.setItem(SEEN_LOADED_KEY, String(Date.now() - 1000));
      const before = Number(localStorage.getItem(SEEN_LOADED_KEY));
      const h = setup();
      await vi.advanceTimersByTimeAsync(5000);
      await h.service.startAsync();
      expect(Number(localStorage.getItem(SEEN_LOADED_KEY))).toBeGreaterThan(before);
    });

    it('never seen, HA running, no information -> NotSetUp', async () => {
      const h = setup({ version: { kind: 'not-found' } });
      await h.service.startAsync();
      expect(h.ui.state()).toBe('not-set-up');
    });

    it('not_loaded from heatwise/subscribe is decided the same way', async () => {
      const h = setup();
      h.connection.subscribeError = { code: 'not_loaded', message: 'not loaded' };
      h.connection.haConfig = { state: 'STARTING' };
      await h.service.startAsync();
      expect(h.ui.state()).toBe('starting');
    });
  });

  it('FR-506 / ST-01: ERR_INVALID_AUTH on connect signs out and drops the tokens', async () => {
    const h = setup({ createConnection: vi.fn().mockRejectedValue(ERR_INVALID_AUTH) });

    await h.service.startAsync();

    expect(h.ui.state()).toBe('signed-out');
    expect(h.auth.handleInvalidAuth).toHaveBeenCalled();
  });

  it('FR-506 / ST-01: ERR_CANNOT_CONNECT is Unreachable and never touches the tokens', async () => {
    const h = setup({ createConnection: vi.fn().mockRejectedValue(ERR_CANNOT_CONNECT) });

    await h.service.startAsync();

    expect(h.ui.state()).toBe('unreachable');
    expect(h.auth.handleInvalidAuth).not.toHaveBeenCalled();
  });

  it('FR-506: a generic refresh error (network, 5xx) is Unreachable, not SignedOut', async () => {
    const h = setup({ createConnection: vi.fn().mockRejectedValue(new Error('refresh failed')) });

    await h.service.startAsync();

    expect(h.ui.state()).toBe('unreachable');
    expect(h.auth.handleInvalidAuth).not.toHaveBeenCalled();
  });

  it('retries an unreachable connect automatically', async () => {
    const connection = new FakeConnection();
    const createConnection = vi.fn().mockRejectedValueOnce(ERR_CANNOT_CONNECT).mockResolvedValue(connection);
    const h = setup({ createConnection });
    await h.service.startAsync();
    expect(h.ui.state()).toBe('unreachable');

    await vi.advanceTimersByTimeAsync(10_000);

    expect(createConnection).toHaveBeenCalledTimes(2);
    expect(connection.subscribeMessage).toHaveBeenCalled();
  });

  it('goes to SignedOut on a reconnect-error with ERR_INVALID_AUTH only', async () => {
    const h = setup();
    await h.service.startAsync();
    h.connection.eventCallback?.({ type: 'snapshot', data: makeSnapshot() });

    h.connection.emit('reconnect-error', ERR_CANNOT_CONNECT);
    expect(h.ui.state()).toBe('connected');

    h.connection.emit('reconnect-error', ERR_INVALID_AUTH);
    expect(h.ui.state()).toBe('signed-out');
  });

  it('reconnect: Reconnecting, then version check and a fresh subscription before Connected again', async () => {
    const h = setup();
    await h.service.startAsync();
    h.connection.eventCallback?.({ type: 'snapshot', data: makeSnapshot() });

    h.connection.emit('disconnected');
    expect(h.ui.state()).toBe('reconnecting');

    h.connection.emit('ready');
    await vi.advanceTimersByTimeAsync(0);

    expect(h.versions.fetchAsync).toHaveBeenCalledTimes(2);
    expect(h.connection.subscribeMessage).toHaveBeenCalledTimes(2);
    expect(h.connection.subscribeMessage.mock.calls[1][2]).toEqual({ resubscribe: false });
    h.connection.eventCallback?.({ type: 'snapshot', data: makeSnapshot() });
    expect(h.ui.state()).toBe('connected');
  });

  it('FR-527: pings every 30 s while visible and not while hidden', async () => {
    const h = setup();
    await h.service.startAsync();
    h.connection.eventCallback?.({ type: 'snapshot', data: makeSnapshot() });

    await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS);
    expect(h.connection.ping).toHaveBeenCalledTimes(1);

    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS * 3);
    expect(h.connection.ping).toHaveBeenCalledTimes(1);
  });

  it('ST-04: becoming visible pings at once; a closed socket is handed back to the library', async () => {
    const h = setup();
    await h.service.startAsync();
    h.connection.eventCallback?.({ type: 'snapshot', data: makeSnapshot() });

    setVisibility('hidden');
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(h.connection.ping).toHaveBeenCalledTimes(1);

    h.connection.connected = false;
    setVisibility('hidden');
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(h.connection.reconnect).toHaveBeenCalledTimes(1);
  });

  it('ST-04: a failed ping forces a reconnect', async () => {
    const h = setup();
    await h.service.startAsync();
    h.connection.eventCallback?.({ type: 'snapshot', data: makeSnapshot() });
    h.connection.ping.mockRejectedValueOnce(new Error('dead'));

    await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS);

    expect(h.connection.reconnect).toHaveBeenCalledWith(true);
  });

  it('FR-508 / AUTH-05: sign-out closes the socket, revokes, wipes the cache and the store', async () => {
    const h = setup();
    await h.service.startAsync();
    h.connection.eventCallback?.({ type: 'snapshot', data: makeSnapshot() });

    await h.service.signOutAsync();

    expect(h.connection.close).toHaveBeenCalled();
    expect(h.auth.signOutAsync).toHaveBeenCalled();
    expect(h.cache.clearAsync).toHaveBeenCalled();
    expect(h.store.source()).toBe('none');
    expect(h.ui.state()).toBe('signed-out');
  });

  it('first launch without tokens goes to SignedOut and never connects', async () => {
    const h = setup({ init: { kind: 'signed-out', reason: 'first-launch' } });

    await h.service.startAsync();

    expect(h.ui.state()).toBe('signed-out');
    expect(h.ui.signedOutReason()).toBe('first-launch');
    expect(h.createConnection).not.toHaveBeenCalled();
  });
});
