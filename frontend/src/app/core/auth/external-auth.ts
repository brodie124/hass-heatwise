import { Auth } from 'home-assistant-js-websocket';

// Seam for the P2 Android WebView host (05 § Android WebView, WA-1/WA-2; 06 JS bridge). Interface and
// detection only: the native side does not exist yet. Reply shapes follow 06 § JS bridge messages
// (marked "Design proposal" there).
export interface ExternalAuthReply {
  signed_in: boolean;
  access_token?: string;
  expires_in?: number;
}

export interface ExternalAuthBridge {
  // `get_external_auth`: request an access token; `forceRefresh` after a rejected token.
  getExternalAuthAsync(forceRefresh: boolean): Promise<ExternalAuthReply>;
  // `revoke_external_auth`: sign-out; native code revokes and deletes its refresh token.
  revokeExternalAuthAsync(): Promise<void>;
  // Ask native code to start the browser login (never navigate to /auth/authorize in the WebView).
  startLoginAsync(): Promise<void>;
}

// Name of the bridge object injected by `addWebMessageListener` (06). The name is a design proposal until
// 06 fixes it. Detection is by feature, never by user agent (05 § Android WebView).
export const EXTERNAL_AUTH_BRIDGE_GLOBAL = 'heatwiseBridge';

function isBridge(value: unknown): value is ExternalAuthBridge {
  if (typeof value !== 'object' || value === null)
    return false;

  const v = value as Record<string, unknown>;
  return (
    typeof v['getExternalAuthAsync'] === 'function'
    && typeof v['revokeExternalAuthAsync'] === 'function'
    && typeof v['startLoginAsync'] === 'function'
  );
}

export function detectExternalAuthBridge(host: object = globalThis): ExternalAuthBridge | null {
  const candidate = (host as Record<string, unknown>)[EXTERNAL_AUTH_BRIDGE_GLOBAL];
  return isBridge(candidate) ? candidate : null;
}

// WA-1: tokens come only from the bridge and live in JavaScript memory only (never storage). Plugs into
// createConnection like a normal Auth (the library calls refreshAccessToken when the token is expired).
export class ExternalAuth extends Auth {
  constructor(
    hassUrl: string,
    reply: Required<ExternalAuthReply>,
    private readonly _bridge: ExternalAuthBridge,
  ) {
    super({
      hassUrl,
      clientId: null,
      expires: Date.now() + reply.expires_in * 1000,
      refresh_token: '',
      access_token: reply.access_token,
      expires_in: reply.expires_in,
    });
  }

  public override async refreshAccessToken(): Promise<void> {
    const reply = await this._bridge.getExternalAuthAsync(true);
    if (!reply.signed_in || reply.access_token === undefined || reply.expires_in === undefined) {
      // 05 WA-2: a signed_in:false reply is the only way to SignedOut in the WebView.
      throw new ExternalSignedOutError();
    }
    this.data.access_token = reply.access_token;
    this.data.expires_in = reply.expires_in;
    this.data.expires = Date.now() + reply.expires_in * 1000;
  }

  public override async revoke(): Promise<void> {
    await this._bridge.revokeExternalAuthAsync();
  }
}

export class ExternalSignedOutError extends Error {
  constructor() {
    super('signed_in: false');
  }
}
