import { Injectable, computed, signal } from '@angular/core';

// 05 § UI states. "Connecting" is folded into Loading (the cached snapshot is shown dimmed in both).
export type UiStateName =
  | 'booting'
  | 'loading'
  | 'connected'
  | 'stale'
  | 'reconnecting'
  | 'unreachable'
  | 'not-set-up'
  | 'starting'
  | 'signed-out'
  | 'version-mismatch';

// First launch redirects to login by itself; after an auth error the user must press Sign in (05 SignedOut).
export type SignedOutReason = 'first-launch' | 'auth-error' | 'signed-out' | 'other-tab';

// 05 VersionMismatch sub-cases (11 § UI/integration skew before restart).
export type VersionMismatchKind = 'updating' | 'restart-pending' | 'reload-to-update';

export const STALE_AFTER_MS = 90_000;
export const RECONNECT_SILENT_MS = 3_000;
export const UNREACHABLE_AFTER_MS = 15_000;
export const HIDDEN_STALE_AFTER_MS = 60_000;

// The 05 state machine. Methods are the events of the diagram; the timers implement ST-02 "silent 3 s",
// "Unreachable after 15 s" and "Stale after 90 s". All transitions are explicit so tests can replay them.
@Injectable({ providedIn: 'root' })
export class UiStateService {
  private readonly _state = signal<UiStateName>('booting');
  private readonly _signedOutReason = signal<SignedOutReason>('first-launch');
  private readonly _versionMismatch = signal<VersionMismatchKind>('updating');
  private readonly _reconnectBannerDue = signal(false);
  private readonly _lastUpdatedAt = signal<number | null>(null);
  private readonly _visible = signal(true);

  private _staleTimer: ReturnType<typeof setTimeout> | null = null;
  private _bannerTimer: ReturnType<typeof setTimeout> | null = null;
  private _unreachableTimer: ReturnType<typeof setTimeout> | null = null;

  public readonly state = this._state.asReadonly();
  public readonly signedOutReason = this._signedOutReason.asReadonly();
  public readonly versionMismatch = this._versionMismatch.asReadonly();
  // True once the "Reconnecting…" banner may be shown (after the silent 3 s).
  public readonly reconnectBannerDue = this._reconnectBannerDue.asReadonly();
  // ST-03: time of the data that is shown ("Last updated …").
  public readonly lastUpdatedAt = this._lastUpdatedAt.asReadonly();

  // IR-08 / FR-526: controls (dial, Resume, Boost, mode, schedule save, admin actions) work only here.
  public readonly controlsLive = computed(() => this._state() === 'connected');
  // Values are dimmed in every state where data is shown but not live (05 UI states).
  public readonly isDimmed = computed(() => {
    const state = this._state();
    return state !== 'connected' && state !== 'booting';
  });

  public tokensFound(): void {
    if (this._state() === 'booting') {
      this._state.set('loading');
    }
  }

  public noTokens(reason: SignedOutReason): void {
    this.enterSignedOut(reason);
  }

  // ST-01: the only cause of SignedOut (with a signed_in:false reply in the WebView, WA-2).
  public authInvalid(reason: SignedOutReason = 'auth-error'): void {
    this.enterSignedOut(reason);
  }

  public loginCompleted(): void {
    if (this._state() === 'signed-out') {
      this.clearTimers();
      this._state.set('loading');
    }
  }

  public connectFailed(): void {
    if (this._state() === 'signed-out') {
      return;
    }
    this.clearTimers();
    this._state.set('unreachable');
  }

  // Socket authenticated, waiting for the first snapshot (or after a reconnect).
  public socketReady(): void {
    const state = this._state();
    if (state === 'signed-out' || state === 'not-set-up' || state === 'starting' || state === 'version-mismatch') {
      return;
    }
    this.clearTimers();
    this._reconnectBannerDue.set(false);
    this._state.set('loading');
  }

  public snapshotReceived(at: number = Date.now()): void {
    const state = this._state();
    if (state === 'signed-out' || state === 'version-mismatch' || state === 'not-set-up' || state === 'starting') {
      return;
    }
    this._lastUpdatedAt.set(at);
    this._state.set('connected');
    this.armStaleTimer();
  }

  // Any pushed message or ping reply proves the socket is alive.
  public messageReceived(at: number = Date.now()): void {
    const state = this._state();
    if (state !== 'connected' && state !== 'stale') {
      return;
    }
    this._lastUpdatedAt.set(at);
    if (state === 'stale') {
      this._state.set('connected');
    }
    this.armStaleTimer();
  }

  public socketDisconnected(): void {
    const state = this._state();
    if (state !== 'connected' && state !== 'stale' && state !== 'loading' && state !== 'starting') {
      return;
    }
    this.clearTimers();
    this._state.set('reconnecting');
    this._reconnectBannerDue.set(false);
    this._bannerTimer = setTimeout(() => this._reconnectBannerDue.set(true), RECONNECT_SILENT_MS);
    this._unreachableTimer = setTimeout(() => {
      if (this._state() === 'reconnecting') {
        this._state.set('unreachable');
      }
    }, UNREACHABLE_AFTER_MS);
  }

  public notSetUp(): void {
    if (this._state() === 'signed-out') {
      return;
    }
    this.clearTimers();
    this._state.set('not-set-up');
  }

  // Home Assistant (re)started and Heatwise is expected back shortly: a calm loading screen, no banner.
  public starting(): void {
    if (this._state() === 'signed-out') {
      return;
    }
    this.clearTimers();
    this._state.set('starting');
  }

  public integrationLoaded(): void {
    const state = this._state();
    if (state === 'not-set-up' || state === 'starting') {
      this._state.set('loading');
    }
  }

  public versionMismatchDetected(kind: VersionMismatchKind): void {
    if (this._state() === 'signed-out') {
      return;
    }
    this.clearTimers();
    this._versionMismatch.set(kind);
    this._state.set('version-mismatch');
  }

  public versionResolved(): void {
    if (this._state() === 'version-mismatch') {
      this._state.set('loading');
    }
  }

  // ST-04 / 05 Stale: back after > 60 s hidden, values are suspect until a fresh snapshot arrives.
  public visibilityChanged(visible: boolean, hiddenForMs = 0): void {
    this._visible.set(visible);
    if (!visible) {
      this.clearStaleTimer();
      return;
    }
    if (this._state() !== 'connected' && this._state() !== 'stale') {
      return;
    }
    if (hiddenForMs > HIDDEN_STALE_AFTER_MS) {
      this.clearStaleTimer();
      this._state.set('stale');
    } else {
      this.armStaleTimer();
    }
  }

  private enterSignedOut(reason: SignedOutReason): void {
    this.clearTimers();
    this._signedOutReason.set(reason);
    this._state.set('signed-out');
  }

  private armStaleTimer(): void {
    this.clearStaleTimer();
    if (!this._visible()) {
      return;
    }
    this._staleTimer = setTimeout(() => {
      if (this._state() === 'connected') {
        this._state.set('stale');
      }
    }, STALE_AFTER_MS);
  }

  private clearStaleTimer(): void {
    if (this._staleTimer !== null) {
      clearTimeout(this._staleTimer);
      this._staleTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearStaleTimer();
    if (this._bannerTimer !== null) {
      clearTimeout(this._bannerTimer);
      this._bannerTimer = null;
    }
    if (this._unreachableTimer !== null) {
      clearTimeout(this._unreachableTimer);
      this._unreachableTimer = null;
    }
  }
}
