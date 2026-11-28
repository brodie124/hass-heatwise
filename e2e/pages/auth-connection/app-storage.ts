/** Reads what the app keeps in the browser (never prints secrets; exposes only shapes and booleans). */
import { type Page } from '@playwright/test';

export const TOKEN_KEY = 'heatwise.tokens';

export interface TokenShape {
  present: boolean;
  hasRefreshToken: boolean;
  hassUrl: string | null;
  clientId: string | null;
}

export class AppStorage {
  constructor(readonly page: Page) {}

  /** Shape of `heatwise.tokens` without exposing any token value. */
  async tokenShape(): Promise<TokenShape> {
    return this.page.evaluate((key) => {
      const raw = window.localStorage.getItem(key);
      if (raw === null) return { present: false, hasRefreshToken: false, hassUrl: null, clientId: null };
      const data = JSON.parse(raw) as { refresh_token?: string; hassUrl?: string; clientId?: string };
      return {
        present: true,
        hasRefreshToken: typeof data.refresh_token === 'string' && data.refresh_token.length > 0,
        hassUrl: data.hassUrl ?? null,
        clientId: data.clientId ?? null,
      };
    }, TOKEN_KEY);
  }

  /** The refresh token (needed to prove it was revoked at Home Assistant). Handle with care: never log it. */
  async refreshToken(): Promise<string | null> {
    return this.page.evaluate((key) => {
      const raw = window.localStorage.getItem(key);
      return raw === null ? null : ((JSON.parse(raw) as { refresh_token?: string }).refresh_token ?? null);
    }, TOKEN_KEY);
  }

  /** Id of the refresh token behind the stored access token (the JWT `iss` claim). Not a secret by itself. */
  async refreshTokenId(): Promise<string> {
    const id = await this.page.evaluate((key) => {
      const raw = window.localStorage.getItem(key);
      const access = raw === null ? null : (JSON.parse(raw) as { access_token?: string }).access_token;
      if (!access) return null;
      const payload = JSON.parse(atob(access.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as { iss?: string };
      return payload.iss ?? null;
    }, TOKEN_KEY);
    if (id === null) throw new Error('no access token stored');
    return id;
  }

  /** Whether the other keys the app owns exist. */
  async hasLocal(key: string): Promise<boolean> {
    return this.page.evaluate((k) => window.localStorage.getItem(k) !== null, key);
  }

  /** Keys currently in localStorage (names only). */
  async localKeys(): Promise<string[]> {
    return this.page.evaluate(() => Object.keys(window.localStorage));
  }

  /** Number of records in the `heatwise` IndexedDB `snapshot` store (null when the database does not exist). */
  async snapshotRecordCount(): Promise<number | null> {
    return this.page.evaluate(async () => {
      // Never create the database from the probe: an empty DB at version 1 would stop the app from creating its store.
      if (!(await indexedDB.databases()).some((d) => d.name === 'heatwise')) return null;
      return new Promise<number | null>((resolve) => {
          const request = indexedDB.open('heatwise');
          request.onerror = () => resolve(null);
          request.onsuccess = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains('snapshot')) {
              db.close();
              resolve(null);
              return;
            }
            const count = db.transaction('snapshot', 'readonly').objectStore('snapshot').count();
            count.onsuccess = () => {
              db.close();
              resolve(count.result);
            };
            count.onerror = () => {
              db.close();
              resolve(null);
            };
          };
        });
    });
  }
}
