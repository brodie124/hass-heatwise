/**
 * Home Assistant OAuth helpers (verified against HA 2026.11 core: components/auth/login_flow.py,
 * components/auth/__init__.py, components/onboarding/views.py).
 *
 *  POST /auth/login_flow            {client_id, handler: ["homeassistant", null], redirect_uri} -> {flow_id}
 *  POST /auth/login_flow/<flow_id>  {username, password, client_id} -> {type: "create_entry", result: <code>}
 *  POST /auth/token                 form: grant_type=authorization_code, code, client_id
 *                                   -> {access_token, refresh_token, expires_in, token_type}
 */
import type { Credentials } from './instance';

/** The shape of `home-assistant-js-websocket`'s AuthData that the app stores (token-storage.ts). */
export interface AuthData {
  hassUrl: string;
  clientId: string | null;
  expires: number;
  refresh_token: string;
  access_token: string;
  expires_in: number;
  token_type?: string;
}

/** localStorage key the app reads (frontend/src/app/core/auth/token-storage.ts). */
export const TOKEN_STORAGE_KEY = 'heatwise.tokens';

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  token_type: string;
}

async function postJson(url: string, body: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // keep {}
  }
  if (!res.ok) {
    throw new Error(`POST ${new URL(url).pathname} failed with HTTP ${res.status}`);
  }
  return json;
}

export async function exchangeCode(origin: string, clientId: string, code: string): Promise<TokenResponse> {
  const res = await fetch(`${origin}/auth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: clientId }),
  });
  if (!res.ok) throw new Error(`POST /auth/token failed with HTTP ${res.status}`);
  return (await res.json()) as TokenResponse;
}

/** Signs in through HA's login flow (no browser) and returns the app's AuthData. */
export async function loginWithPassword(origin: string, clientId: string, creds: Credentials): Promise<AuthData> {
  const flow = await postJson(`${origin}/auth/login_flow`, {
    client_id: clientId,
    handler: ['homeassistant', null],
    redirect_uri: clientId,
  });
  const flowId = flow['flow_id'];
  if (typeof flowId !== 'string') throw new Error('login_flow did not return a flow_id');
  const step = await postJson(`${origin}/auth/login_flow/${flowId}`, {
    username: creds.username,
    password: creds.password,
    client_id: clientId,
  });
  if (step['type'] !== 'create_entry' || typeof step['result'] !== 'string') {
    throw new Error(`login for "${creds.username}" was rejected (flow result type: ${String(step['type'])})`);
  }
  const tokens = await exchangeCode(origin, clientId, step['result']);
  if (!tokens.refresh_token) throw new Error('/auth/token returned no refresh_token');
  return {
    hassUrl: origin,
    clientId,
    expires: Date.now() + tokens.expires_in * 1000,
    refresh_token: tokens.refresh_token,
    access_token: tokens.access_token,
    expires_in: tokens.expires_in,
    token_type: tokens.token_type,
  };
}

/** Revokes a refresh token (what the app's sign-out does). Errors are ignored. */
export async function revokeRefreshToken(origin: string, refreshToken: string): Promise<void> {
  try {
    await fetch(`${origin}/auth/revoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: refreshToken, action: 'revoke' }),
    });
  } catch {
    // best effort
  }
}

/** Playwright `storageState` that makes the app start signed in as the holder of `auth`. */
export function storageStateFor(origin: string, auth: AuthData) {
  return {
    cookies: [],
    origins: [{ origin, localStorage: [{ name: TOKEN_STORAGE_KEY, value: JSON.stringify(auth) }] }],
  };
}
