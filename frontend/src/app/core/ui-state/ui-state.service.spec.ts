import { TestBed } from '@angular/core/testing';
import { RECONNECT_SILENT_MS, STALE_AFTER_MS, UNREACHABLE_AFTER_MS, UiStateService } from './ui-state.service';

describe('FR-524 / FR-526 / FR-527 UI state machine', () => {
  let ui: UiStateService;

  beforeEach(() => {
    vi.useFakeTimers();
    ui = TestBed.inject(UiStateService);
  });

  afterEach(() => vi.useRealTimers());

  function connect(): void {
    ui.tokensFound();
    ui.socketReady();
    ui.snapshotReceived();
  }

  it('starts in Booting and moves to Loading when tokens are found', () => {
    expect(ui.state()).toBe('booting');
    ui.tokensFound();
    expect(ui.state()).toBe('loading');
  });

  it('goes Booting -> SignedOut without tokens, keeping the reason', () => {
    ui.noTokens('first-launch');
    expect(ui.state()).toBe('signed-out');
    expect(ui.signedOutReason()).toBe('first-launch');
  });

  it('goes Loading -> Connected on the first snapshot and enables controls (IR-08)', () => {
    ui.tokensFound();
    expect(ui.controlsLive()).toBe(false);
    ui.socketReady();
    ui.snapshotReceived();
    expect(ui.state()).toBe('connected');
    expect(ui.controlsLive()).toBe(true);
  });

  it('FR-527: enters Stale after 90 s without a message and leaves it on a ping reply', () => {
    connect();
    vi.advanceTimersByTime(STALE_AFTER_MS - 1);
    expect(ui.state()).toBe('connected');
    vi.advanceTimersByTime(1);
    expect(ui.state()).toBe('stale');
    expect(ui.controlsLive()).toBe(false);

    ui.messageReceived();
    expect(ui.state()).toBe('connected');
  });

  it('keeps Connected while messages keep arriving', () => {
    connect();
    vi.advanceTimersByTime(STALE_AFTER_MS - 1000);
    ui.messageReceived();
    vi.advanceTimersByTime(STALE_AFTER_MS - 1000);
    expect(ui.state()).toBe('connected');
  });

  it('ST-04 / 05 Stale: returning after more than 60 s hidden is Stale until a fresh snapshot', () => {
    connect();
    ui.visibilityChanged(false);
    vi.advanceTimersByTime(STALE_AFTER_MS * 2);
    expect(ui.state()).toBe('connected');

    ui.visibilityChanged(true, 61_000);
    expect(ui.state()).toBe('stale');
    ui.snapshotReceived();
    expect(ui.state()).toBe('connected');
  });

  it('ST-04: a short absence keeps Connected', () => {
    connect();
    ui.visibilityChanged(false);
    ui.visibilityChanged(true, 5_000);
    expect(ui.state()).toBe('connected');
  });

  it('Reconnecting is silent for 3 s, then shows the banner, then Unreachable after 15 s', () => {
    connect();
    ui.socketDisconnected();
    expect(ui.state()).toBe('reconnecting');
    expect(ui.reconnectBannerDue()).toBe(false);

    vi.advanceTimersByTime(RECONNECT_SILENT_MS);
    expect(ui.reconnectBannerDue()).toBe(true);
    expect(ui.state()).toBe('reconnecting');

    vi.advanceTimersByTime(UNREACHABLE_AFTER_MS - RECONNECT_SILENT_MS);
    expect(ui.state()).toBe('unreachable');
    expect(ui.controlsLive()).toBe(false);
  });

  it('Reconnecting -> Loading -> Connected when the socket comes back before 15 s', () => {
    connect();
    ui.socketDisconnected();
    vi.advanceTimersByTime(5_000);
    ui.socketReady();
    expect(ui.state()).toBe('loading');
    vi.advanceTimersByTime(UNREACHABLE_AFTER_MS);
    expect(ui.state()).toBe('loading');
    ui.snapshotReceived();
    expect(ui.state()).toBe('connected');
  });

  it('Unreachable -> Loading when reconnected', () => {
    connect();
    ui.socketDisconnected();
    vi.advanceTimersByTime(UNREACHABLE_AFTER_MS);
    expect(ui.state()).toBe('unreachable');
    ui.socketReady();
    expect(ui.state()).toBe('loading');
  });

  it('FR-506 / ST-01: a failed connect is Unreachable, only an auth error is SignedOut', () => {
    ui.tokensFound();
    ui.connectFailed();
    expect(ui.state()).toBe('unreachable');

    ui.authInvalid();
    expect(ui.state()).toBe('signed-out');
    expect(ui.signedOutReason()).toBe('auth-error');
  });

  it('enters NotSetUp and returns to Loading once the integration is loaded', () => {
    ui.tokensFound();
    ui.notSetUp();
    expect(ui.state()).toBe('not-set-up');
    ui.integrationLoaded();
    expect(ui.state()).toBe('loading');
  });

  it('enters Starting and returns to Loading once the integration is loaded; NotSetUp can follow', () => {
    ui.tokensFound();
    ui.starting();
    expect(ui.state()).toBe('starting');
    ui.snapshotReceived();
    expect(ui.state()).toBe('starting');
    ui.notSetUp();
    expect(ui.state()).toBe('not-set-up');
    ui.starting();
    ui.integrationLoaded();
    expect(ui.state()).toBe('loading');
  });

  it('FR-814: VersionMismatch is read-only and ends when versions match', () => {
    connect();
    ui.versionMismatchDetected('restart-pending');
    expect(ui.state()).toBe('version-mismatch');
    expect(ui.versionMismatch()).toBe('restart-pending');
    expect(ui.controlsLive()).toBe(false);
    ui.snapshotReceived();
    expect(ui.state()).toBe('version-mismatch');

    ui.versionResolved();
    expect(ui.state()).toBe('loading');
  });

  it('a socket drop while SignedOut does not leave SignedOut', () => {
    ui.noTokens('auth-error');
    ui.socketDisconnected();
    ui.connectFailed();
    expect(ui.state()).toBe('signed-out');
  });

  it('dims data in every state except Booting and Connected (ST-03)', () => {
    connect();
    expect(ui.isDimmed()).toBe(false);
    ui.socketDisconnected();
    expect(ui.isDimmed()).toBe(true);
  });
});
