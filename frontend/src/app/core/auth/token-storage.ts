import { AuthData } from 'home-assistant-js-websocket';
import { StorageLike, localStore, readItem, removeItem, writeItem } from '../platform/safe-storage';

// FR-504 / 05 § Standalone / P6: the UI's own token key. HA's frontend uses `hassTokens` on the same origin;
// this module must never read, write or remove that key.
export const TOKEN_STORAGE_KEY = 'heatwise.tokens';

export function isAuthData(value: unknown): value is AuthData {
  if (typeof value !== 'object' || value === null)
    return false;

  const v = value as Record<string, unknown>;
  return (
    typeof v['hassUrl'] === 'string'
    && typeof v['refresh_token'] === 'string'
    && typeof v['access_token'] === 'string'
    && typeof v['expires'] === 'number'
    && typeof v['expires_in'] === 'number'
    && (v['clientId'] === null || typeof v['clientId'] === 'string')
  );
}

export class TokenStorage {
  constructor(private readonly _store: StorageLike | null = localStore()) {}

  public load(): AuthData | null {
    const raw = readItem(this._store, TOKEN_STORAGE_KEY);
    if (raw === null)
      return null;

    try {
      const parsed: unknown = JSON.parse(raw);
      return isAuthData(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  // `null` removes the tokens (sign-out / invalid auth).
  public save(data: AuthData | null): void {
    if (data === null) {
      removeItem(this._store, TOKEN_STORAGE_KEY);
      return;
    }
    writeItem(this._store, TOKEN_STORAGE_KEY, JSON.stringify(data));
  }
}

// AUTH-06: true when a `storage` event reports that the token key was removed in another tab.
export function isCrossTabSignOut(event: Pick<StorageEvent, 'key' | 'newValue'>): boolean {
  return event.key === TOKEN_STORAGE_KEY && event.newValue === null;
}
