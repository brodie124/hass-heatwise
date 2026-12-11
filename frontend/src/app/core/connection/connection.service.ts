import { DOCUMENT } from '@angular/common';
import { Injectable, inject, signal } from '@angular/core';
import { Auth, Connection, ERR_INVALID_AUTH } from 'home-assistant-js-websocket';
import { CREATE_CONNECTION } from '../platform/ha-websocket';
import { ApiError, isNotSetUp, mapRejection } from '../api/api-error';
import { Snapshot } from '../api/models/state';
import { AuthService } from '../auth/auth.service';
import { ExternalSignedOutError } from '../auth/external-auth';
import { SnapshotCacheService } from '../cache/snapshot-cache.service';
import { UnsavedChangesService } from '../navigation/unsaved-changes.service';
import { ServiceWorkerService } from '../pwa/service-worker.service';
import { HeatwiseStore } from '../state/heatwise-store';
import { parseSubscriptionEvent } from '../state/subscription-events';
import { localStore } from '../platform/safe-storage';
import { UiStateService } from '../ui-state/ui-state.service';
import { UI_BUILD_VERSION } from '../version';
import { STARTING_RETRY_MS, isHeatwiseStartingAsync, markSeenLoaded } from './starting-detection';
import { VersionEndpointService } from './version-endpoint.service';
import { decideVersionAction } from './version-guard';

export const PING_INTERVAL_MS = 30_000;
export const PING_TIMEOUT_MS = 10_000;
export const RETRY_INTERVAL_MS = 10_000;
export const NOT_SET_UP_RETRY_MS = 10_000;

// Owns the home-assistant-js-websocket connection for the whole app: connect, version guard, subscription,
// ping, visibility re-check and reconnect handling (05 § Data flow / § UI states, 04 § UI version guard, 11).
// DF-01: only `heatwise/subscribe` is used, never `subscribe_entities`.
@Injectable({ providedIn: 'root' })
export class ConnectionService {
  private readonly _document = inject(DOCUMENT);
  private readonly _createConnection = inject(CREATE_CONNECTION);
  private readonly _auth = inject(AuthService);
  private readonly _ui = inject(UiStateService);
  private readonly _store = inject(HeatwiseStore);
  private readonly _versions = inject(VersionEndpointService);
  private readonly _sw = inject(ServiceWorkerService);
  private readonly _cache = inject(SnapshotCacheService);
  private readonly _unsaved = inject(UnsavedChangesService);
  private readonly _uiVersion = inject(UI_BUILD_VERSION);

  private readonly _connection = signal<Connection | null>(null);
  private _unsubscribe: (() => Promise<void>) | null = null;
  private _pingTimer: ReturnType<typeof setInterval> | null = null;
  private _retryTimer: ReturnType<typeof setTimeout> | null = null;
  private _hiddenSince: number | null = null;
  private _started = false;
  // When Heatwise was first seen unavailable in the current episode (grace period of the Starting memory signal).
  private _unavailableSince: number | null = null;
  private readonly _updateAttempted = new Set<string>();

  public readonly connection = this._connection.asReadonly();

  public async startAsync(): Promise<void> {
    if (this._started) {
      return;
    }
    this._started = true;
    this.watchVisibility();
    this._auth.signedOutInAnotherTab$.subscribe(() => this.onSignedOutInAnotherTab());
    await this.connectFromAuthAsync(false);
  }

  // The Retry button of the Unreachable banner (05).
  public async retryAsync(): Promise<void> {
    this.clearRetryTimer();
    const connection = this._connection();
    if (connection !== null) {
      connection.reconnect(true);
      return;
    }
    await this.connectFromAuthAsync(true);
  }

  // AUTH-05: the confirmation (IR-11) is the caller's job.
  public async signOutAsync(): Promise<void> {
    this.teardown();
    await this._auth.signOutAsync();
    await this._cache.clearAsync();
    this._store.reset();
    this._ui.authInvalid('signed-out');
  }

  public async signInAsync(): Promise<void> {
    await this._auth.signInAsync();
  }

  private async connectFromAuthAsync(forceInit: boolean): Promise<void> {
    const result = await this._auth.initAsync(forceInit);
    if (result.kind === 'signed-out') {
      this._ui.noTokens(result.reason);
      return;
    }
    if (this._ui.state() === 'booting') {
      this._ui.tokensFound();
    }
    void this.showCachedSnapshotAsync();
    if (result.kind === 'unreachable') {
      this._ui.connectFailed();
      this.scheduleRetry();
      return;
    }
    await this.connectAsync(result.auth);
  }

  // Booting/Loading show the last-known snapshot dimmed (05 offline cache); isolated by hassUrl and user.
  private async showCachedSnapshotAsync(): Promise<void> {
    const userId = this._cache.lastUserId();
    if (userId === null || this._store.source() === 'live') {
      return;
    }
    const evaluation = await this._cache.loadAsync({
      hassUrl: this._document.defaultView?.location.origin ?? '',
      userId,
    });
    if (evaluation.status === 'ok') {
      this._store.applyCached(evaluation.record.data, evaluation.record.receivedAt);
    } else if (evaluation.status === 'expired') {
      this._store.markNoRecentData(true);
    }
  }

  private async connectAsync(auth: Auth): Promise<void> {
    let connection: Connection;
    try {
      connection = await this._createConnection({ auth });
    } catch (error) {
      this.onConnectError(error);
      return;
    }
    this._connection.set(connection);
    connection.addEventListener('disconnected', () => this.onDisconnected());
    connection.addEventListener('ready', () => void this.onReconnectedAsync());
    connection.addEventListener('reconnect-error', (_connection, errorCode) => this.onReconnectError(errorCode));
    this._ui.socketReady();
    await this.handshakeAsync();
  }

  // 11 rule 5 + 04 UI version guard: version endpoint first, then heatwise/subscribe with ui_version.
  private async handshakeAsync(): Promise<void> {
    const version = await this._versions.fetchAsync();
    if (version.kind === 'not-found') {
      await this.enterUnavailableAsync();
      return;
    }
    // An unreachable endpoint is not decisive: the server-side guard still rejects a mismatching subscribe.
    if (version.kind === 'ok') {
      const proceed = await this.applyVersionDecisionAsync(version.info.integration_version);
      if (!proceed) {
        return;
      }
    }
    if (version.kind === 'ok') {
      markSeenLoaded(localStore(), Date.now());
    }
    this._unavailableSince = null;
    this._ui.versionResolved();
    this._ui.integrationLoaded();
    await this.subscribeAsync();
  }

  // Returns true when the versions match (continue to subscribe).
  private async applyVersionDecisionAsync(integrationVersion: string): Promise<boolean> {
    const decision = decideVersionAction({
      uiVersion: this._uiVersion,
      integrationVersion,
      updateAttempted: this._updateAttempted.has(integrationVersion),
      hasUnsavedChanges: this._unsaved.hasUnsavedChanges(),
    });
    if (decision.kind === 'continue') {
      return true;
    }
    if (decision.kind === 'banner') {
      this._ui.versionMismatchDetected(decision.banner);
      return false;
    }
    // SW-10: "Updating Heatwise…", ask the worker, reload once; otherwise fall back to the banner.
    this._updateAttempted.add(integrationVersion);
    this._ui.versionMismatchDetected('updating');
    await this._sw.forceUpdateAsync(integrationVersion);
    return this.applyVersionDecisionAsync(integrationVersion);
  }

  private async subscribeAsync(): Promise<void> {
    const connection = this._connection();
    if (connection === null) {
      return;
    }
    await this.dropSubscriptionAsync();
    try {
      // resubscribe:false — after a reconnect the version check runs first, then this method subscribes again.
      this._unsubscribe = await connection.subscribeMessage<unknown>(
        raw => this.onEvent(raw),
        { type: 'heatwise/subscribe', ui_version: this._uiVersion },
        { resubscribe: false },
      );
    } catch (rejection) {
      await this.onSubscribeErrorAsync(mapRejection(rejection));
    }
  }

  private async onSubscribeErrorAsync(error: ApiError): Promise<void> {
    if (error.code === 'ui_version_mismatch') {
      const integrationVersion = error.data?.['integration_version'];
      if (typeof integrationVersion === 'string') {
        // The endpoint said "equal" but the server disagrees: treat as mismatch, no further guessing.
        await this.applyVersionDecisionAsync(integrationVersion);
      } else {
        this._ui.versionMismatchDetected('reload-to-update');
      }
      return;
    }
    if (isNotSetUp(error)) {
      await this.enterUnavailableAsync();
      return;
    }
    if (error.code === 'connection_lost') {
      return; // The 'disconnected' event drives Reconnecting.
    }
    this._ui.connectFailed();
    this.scheduleRetry();
  }

  private onEvent(raw: unknown): void {
    const event = parseSubscriptionEvent(raw);
    if (event === null) {
      return;
    }
    this._store.applyEvent(event);
    if (event.type === 'snapshot') {
      this.onSnapshot(event.data);
    } else {
      this._ui.messageReceived();
    }
    if (event.type === 'snapshot' || event.type === 'room_state' || event.type === 'global_state') {
      this.saveCache();
    }
  }

  private onSnapshot(snapshot: Snapshot): void {
    const previousUser = this._cache.lastUserId();
    if (previousUser !== null && previousUser !== snapshot.user.id) {
      // A user change deletes the previous user's cache (05 offline cache: Deletion).
      void this._cache.clearAsync();
    }
    this._store.markNoRecentData(false);
    this._ui.snapshotReceived();
    this.startPing();
    void this._sw.checkForUpdateAsync();
  }

  private saveCache(): void {
    const payload = this._store.cachePayload();
    const userId = this._store.user()?.id;
    if (payload === null || userId === undefined) {
      return;
    }
    this._cache.save({ hassUrl: this._document.defaultView?.location.origin ?? '', userId }, payload);
  }

  private onDisconnected(): void {
    this.stopPing();
    this.clearRetryTimer();
    this._ui.socketDisconnected();
  }

  private async onReconnectedAsync(): Promise<void> {
    this._ui.socketReady();
    this._unsubscribe = null; // The server dropped the old subscription with the socket.
    await this.handshakeAsync();
  }

  // ST-01: ERR_INVALID_AUTH is the only reconnect error that signs the user out.
  private onReconnectError(errorCode: unknown): void {
    if (errorCode === ERR_INVALID_AUTH) {
      this.onInvalidAuth();
    }
  }

  private onConnectError(error: unknown): void {
    if (error === ERR_INVALID_AUTH || error instanceof ExternalSignedOutError) {
      this.onInvalidAuth();
      return;
    }
    // ERR_CANNOT_CONNECT, timeouts, 5xx during refresh: never clears tokens (ST-01).
    this._ui.connectFailed();
    this.scheduleRetry();
  }

  private onInvalidAuth(): void {
    this.teardown();
    this._auth.handleInvalidAuth();
    this._ui.authInvalid('auth-error');
  }

  private onSignedOutInAnotherTab(): void {
    this.teardown();
    this._store.reset();
    this._ui.authInvalid('other-tab');
  }

  // Heatwise does not answer: Starting (calm loading screen, fast retry) when there is good reason to believe it is on
  // its way, otherwise the not-set-up screen (slow retry).
  private async enterUnavailableAsync(): Promise<void> {
    const connection = this._connection();
    const now = Date.now();
    this._unavailableSince ??= now;
    const starting =
      connection !== null
        && (await isHeatwiseStartingAsync({
          connection,
          storage: localStore(),
          unavailableForMs: now - this._unavailableSince,
          now,
        }));
    if (this._connection() !== connection) {
      return; // Torn down or replaced while asking Home Assistant.
    }
    if (starting) {
      this._ui.starting();
    } else {
      this._ui.notSetUp();
    }
    this.clearRetryTimer();
    this._retryTimer = setTimeout(
      () => void this.handshakeAsync(),
      starting ? STARTING_RETRY_MS : NOT_SET_UP_RETRY_MS,
    );
  }

  private scheduleRetry(): void {
    this.clearRetryTimer();
    this._retryTimer = setTimeout(() => void this.retryAsync(), RETRY_INTERVAL_MS);
  }

  private clearRetryTimer(): void {
    if (this._retryTimer !== null) {
      clearTimeout(this._retryTimer);
      this._retryTimer = null;
    }
  }

  // The library has no keepalive (05 UI states): ping every 30 s while visible.
  private startPing(): void {
    this.stopPing();
    if (this._document.visibilityState === 'hidden') {
      return;
    }
    this._pingTimer = setInterval(() => void this.pingAsync(), PING_INTERVAL_MS);
  }

  private stopPing(): void {
    if (this._pingTimer !== null) {
      clearInterval(this._pingTimer);
      this._pingTimer = null;
    }
  }

  private async pingAsync(): Promise<boolean> {
    const connection = this._connection();
    if (connection === null) {
      return false;
    }
    try {
      await Promise.race([
        connection.ping(),
        new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('ping timeout')), PING_TIMEOUT_MS)),
      ]);
      this._ui.messageReceived();
      return true;
    } catch {
      // A silent socket never closes by itself; force a reconnect so Stale cannot last forever.
      connection.reconnect(true);
      return false;
    }
  }

  private watchVisibility(): void {
    this._document.addEventListener('visibilitychange', () => {
      const visible = this._document.visibilityState === 'visible';
      if (!visible) {
        this._hiddenSince = Date.now();
        this.stopPing();
        void this._cache.flushAsync();
        this._ui.visibilityChanged(false);
        this._sw.visibilityChanged(false);
        return;
      }
      const hiddenFor = this._hiddenSince === null ? 0 : Date.now() - this._hiddenSince;
      this._hiddenSince = null;
      this._ui.visibilityChanged(true, hiddenFor);
      this._sw.visibilityChanged(true);
      void this.recheckAfterResumeAsync();
    });
  }

  // ST-04: on becoming visible, ping at once; a closed socket is handed back to the library to reconnect.
  private async recheckAfterResumeAsync(): Promise<void> {
    const connection = this._connection();
    if (connection === null) {
      return;
    }
    if (!connection.connected) {
      connection.reconnect();
      return;
    }
    if (this._ui.state() === 'connected' || this._ui.state() === 'stale') {
      const alive = await this.pingAsync();
      if (alive && this._ui.state() === 'stale') {
        await this.refreshSnapshotAsync(connection);
      }
      this.startPing();
    }
  }

  private async refreshSnapshotAsync(connection: Connection): Promise<void> {
    try {
      const snapshot = await connection.sendMessagePromise<Snapshot>({ type: 'heatwise/state/get' });
      this._store.applySnapshot(snapshot);
      this._ui.snapshotReceived();
      this.saveCache();
    } catch {
      // The next ping or the library's reconnect settles the state.
    }
  }

  private async dropSubscriptionAsync(): Promise<void> {
    const unsubscribe = this._unsubscribe;
    this._unsubscribe = null;
    try {
      await unsubscribe?.();
    } catch {
      // The socket may already be gone.
    }
  }

  private teardown(): void {
    this.stopPing();
    this.clearRetryTimer();
    this._unsubscribe = null;
    this._connection()?.close();
    this._connection.set(null);
  }
}
