import { DOCUMENT } from '@angular/common';
import { InjectionToken, Injectable, inject } from '@angular/core';
import { Subject } from 'rxjs';
import {
  Auth,
  ERR_CANNOT_CONNECT,
  ERR_INVALID_AUTH,
  ERR_INVALID_AUTH_CALLBACK,
} from 'home-assistant-js-websocket';
import { readItem, removeItem, sessionStore, writeItem } from '../platform/safe-storage';
import { GET_AUTH } from '../platform/ha-websocket';
import { ExternalAuth, ExternalAuthBridge, detectExternalAuthBridge } from './external-auth';
import { appBaseUrl, hasOAuthCallback, stripOAuthParams } from './oauth-url';
import { TokenStorage, isCrossTabSignOut } from './token-storage';
import { SignedOutReason } from '../ui-state/ui-state.service';

// AUTH-01 / FR-505: login is a top-level navigation. A page that is framed (another site, or a frame on the HA origin)
// must never start it: the library would navigate the frame. Cross-origin access to `top` throws, which also means framed.
export const IS_FRAMED = new InjectionToken<boolean>('hw.is-framed', {
  providedIn: 'root',
  factory: () => {
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  },
});

// Per-tab flag: after an auth error or an explicit sign-out the app shows the signed-out screen instead of
// redirecting to login again (05 SignedOut: avoids redirect loops when the identity provider is down).
export const NO_AUTO_LOGIN_KEY = 'heatwise.noAutoLogin';

export type AuthInitResult =
  { kind: 'ready'; auth: Auth } | { kind: 'signed-out'; reason: SignedOutReason } | { kind: 'unreachable' };

// 05 § Authentication in the UI, AUTH-01..07, 07.
@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly _document = inject(DOCUMENT);
  private readonly _getAuth = inject(GET_AUTH);
  private readonly _framed = inject(IS_FRAMED);
  private readonly _tokens = new TokenStorage();
  private readonly _bridge: ExternalAuthBridge | null = detectExternalAuthBridge();

  private _auth: Auth | null = null;
  private _init: Promise<AuthInitResult> | null = null;

  // AUTH-06: emits when another tab signed out (the token key was removed).
  public readonly signedOutInAnotherTab$ = new Subject<void>();

  constructor() {
    this._document.defaultView?.addEventListener('storage', event => {
      if (isCrossTabSignOut(event) && this._bridge === null) {
        this._auth = null;
        this.signedOutInAnotherTab$.next();
      }
    });
  }

  // WA-1: the host is the Android wrapper when the bridge is present.
  public get usesExternalAuth(): boolean {
    return this._bridge !== null;
  }

  public get auth(): Auth | null {
    return this._auth;
  }

  // Memoised: the app initializer runs it before the router starts (so NAV-04 cleans the URL first) and the
  // connection service reads the same result. `force` starts over after an Unreachable Retry.
  public initAsync(force = false): Promise<AuthInitResult> {
    if (this._init === null || force) {
      this._init = this._bridge === null ? this.initStandaloneAsync() : this.initExternalAsync(this._bridge);
    }
    return this._init;
  }

  // AUTH-01: login is always a top-level navigation done by the library (never in an iframe).
  public async signInAsync(): Promise<void> {
    removeItem(sessionStore(), NO_AUTO_LOGIN_KEY);
    if (this._bridge !== null) {
      await this._bridge.startLoginAsync();
      return;
    }
    if (this._framed) {
      // A new top-level window carries the login; the framed page never navigates.
      this._document.defaultView?.open(appBaseUrl(this._document.defaultView.location.origin), '_blank', 'noopener');
      return;
    }
    this.startLogin();
  }

  // AUTH-05: revoke the refresh token, clear the saved tokens. The caller wipes the snapshot cache.
  public async signOutAsync(): Promise<void> {
    writeItem(sessionStore(), NO_AUTO_LOGIN_KEY, '1');
    const auth = this._auth;
    this._auth = null;
    try {
      await auth?.revoke();
    } catch {
      // The tokens are cleared locally below even if HA cannot be reached for the revoke.
    }
    this._tokens.save(null);
  }

  // ST-01: only called for ERR_INVALID_AUTH / signed_in:false. The refresh token is no longer usable.
  public handleInvalidAuth(): void {
    writeItem(sessionStore(), NO_AUTO_LOGIN_KEY, '1');
    this._auth = null;
    if (this._bridge === null) {
      this._tokens.save(null);
    }
  }

  private async initStandaloneAsync(): Promise<AuthInitResult> {
    const view = this._document.defaultView;
    const href = view?.location.href ?? '';
    const isCallback = hasOAuthCallback(href);

    if (!isCallback && this._tokens.load() === null) {
      if (this._framed)
        return { kind: 'signed-out', reason: 'auth-error' };

      if (readItem(sessionStore(), NO_AUTO_LOGIN_KEY) !== null) {
        return { kind: 'signed-out', reason: 'auth-error' };
      }
      // First launch: redirect to login automatically. The promise never resolves, so it is not awaited.
      this.startLogin();
      return { kind: 'signed-out', reason: 'first-launch' };
    }

    try {
      this._auth = await this.getStandaloneAuthAsync();
    } catch (error) {
      if (error === ERR_INVALID_AUTH || error === ERR_INVALID_AUTH_CALLBACK) {
        // NAV-04: the code is single-use and was refused; leaving it in the URL would replay it on reload.
        if (isCallback)
          this.removeCallbackParams(view);
        this.handleInvalidAuth();
        return { kind: 'signed-out', reason: 'auth-error' };
      }
      if (error === ERR_CANNOT_CONNECT) {
        return { kind: 'unreachable' };
      }
      // A failed code exchange over the network is not an auth verdict (ST-01).
      return { kind: 'unreachable' };
    }

    // NAV-04: remove auth_callback, code and state once the code is exchanged.
    if (isCallback)
      this.removeCallbackParams(view);
    return { kind: 'ready', auth: this._auth };
  }

  private removeCallbackParams(view: Window | null): void {
    if (view === null)
      return;

    const cleaned = stripOAuthParams(view.location.href);
    if (cleaned !== null)
      view.history.replaceState(view.history.state, '', cleaned);
  }

  private async initExternalAsync(bridge: ExternalAuthBridge): Promise<AuthInitResult> {
    const hassUrl = this._document.defaultView?.location.origin ?? '';
    try {
      const reply = await bridge.getExternalAuthAsync(false);
      if (!reply.signed_in || reply.access_token === undefined || reply.expires_in === undefined) {
        return { kind: 'signed-out', reason: 'auth-error' };
      }
      this._auth = new ExternalAuth(
        hassUrl,
        { signed_in: true, access_token: reply.access_token, expires_in: reply.expires_in },
        bridge,
      );
      return { kind: 'ready', auth: this._auth };
    } catch {
      return { kind: 'unreachable' };
    }
  }

  private startLogin(): void {
    void this.getStandaloneAuthAsync().catch(() => undefined);
  }

  private getStandaloneAuthAsync(): Promise<Auth> {
    const origin = this._document.defaultView?.location.origin ?? '';
    const base = appBaseUrl(origin);
    return this._getAuth({
      hassUrl: origin,
      clientId: base,
      redirectUrl: base,
      // CVE-2023-41896: reject callbacks that do not match this hassUrl / clientId.
      limitHassInstance: true,
      saveTokens: data => this._tokens.save(data),
      loadTokens: () => Promise.resolve(this._tokens.load()),
    });
  }
}
