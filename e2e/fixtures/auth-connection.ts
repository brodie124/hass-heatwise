/**
 * Fixtures of the auth / connection group (e2e/tests/auth-connection). Extends the PWA fixtures (which extend the
 * core), so a spec of this group also has `guard` and `sw`.
 */
import type { Page } from '@playwright/test';
import { test as base } from './pwa';
import { ConnectionView } from '../pages/auth-connection/connection.page';
import { AppStorage } from '../pages/auth-connection/app-storage';
import { ErrorPages } from '../pages/auth-connection/error-pages.page';
import { GeneralSettingsPage } from '../pages/auth-connection/general-settings.page';
import { SignedOutPage } from '../pages/auth-connection/signed-out.page';

/** Page objects for one page (the default signed-out `page`, or any signed-in one). */
export interface AuthPages {
  storage: AppStorage;
  settings: GeneralSettingsPage;
  signedOut: SignedOutPage;
  errors: ErrorPages;
  connection: ConnectionView;
}

export function authPages(page: Page): AuthPages {
  return {
    storage: new AppStorage(page),
    settings: new GeneralSettingsPage(page),
    signedOut: new SignedOutPage(page),
    errors: new ErrorPages(page),
    connection: new ConnectionView(page),
  };
}

export const test = base.extend<{
  pages: (page: Page) => AuthPages;
  refreshTokenWorks: (token: string) => Promise<boolean>;
}>({
  // eslint-disable-next-line no-empty-pattern
  pages: async ({}, use) => {
    await use(authPages);
  },
  /** Whether Home Assistant still accepts a refresh token (a revoked one answers 400). Never logs the token. */
  refreshTokenWorks: async ({ env }, use) => {
    await use(async (token: string) => {
      const res = await fetch(`${env.inst.origin}/auth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: token, client_id: env.inst.clientId }),
      });
      return res.ok;
    });
  },
});

export { expect } from './pwa';
