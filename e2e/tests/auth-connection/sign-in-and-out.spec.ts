import { expect, test } from '../../fixtures/auth-connection';
import { HomePage } from '../../pages/smoke/home.page';

/**
 * @feature Authentication: first sign-in, sign-out and cross-tab sign-out
 * Heatwise signs in through Home Assistant's own OAuth login (client `<origin>/heatwise/`), keeps its tokens
 * under its own key, cleans the OAuth parameters from the URL, and revokes them on sign-out.
 */
test.describe('Sign-in and sign-out', { tag: '@e2e' }, () => {
  /**
   * @scenario First sign-in through Heatwise's own OAuth client
   * @given the app is opened signed out
   * @when it redirects to Home Assistant's login and the admin signs in
   * @then the app is back on /heatwise/ without auth_callback, code or state, and without an extra history entry
   * @and the tokens are stored under heatwise.tokens for the client `<origin>/heatwise/`, not under hassTokens
   * @and Home Assistant holds a refresh token for exactly that client
   */
  test(
    'First sign-in through the app OAuth client and OAuth parameters stripped from the URL (AUTH-01, FR-504, FR-505, NAV-04, FR-534, NAV-11)',
    { tag: '@critical' },
    async ({ page, loginPage, pages, env, ha }) => {
      const { storage } = pages(page);

      await test.step('Given the app is opened signed out, it sends the browser to the HA authorize page (AUTH-01)', async () => {
        await loginPage.openApp();
        const url = new URL(page.url());
        expect(url.pathname).toBe('/auth/authorize');
        expect(url.searchParams.get('client_id')).toBe(env.inst.clientId);
        expect(url.searchParams.get('redirect_uri'), 'the library adds auth_callback=1').toBe(`${env.inst.clientId}?auth_callback=1`);
        expect(url.searchParams.get('code_challenge_method'), 'PKCE S256 is used when HA offers it').toBe('S256');
      });

      await test.step('When the admin signs in, the app is back on /heatwise/ with a clean URL (NAV-04)', async () => {
        await loginPage.signInAs('admin');
        const home = new HomePage(page);
        await home.waitUntilReady();
        const url = new URL(page.url());
        expect(url.pathname).toBe('/heatwise/');
        for (const name of ['auth_callback', 'code', 'state']) {
          expect(url.searchParams.has(name), `${name} removed from the URL`).toBe(false);
        }
        // replaceState: no history entry of its own for the callback URL (Navigation API lists them all).
        const entries = await page.evaluate(() =>
          (window as unknown as { navigation: { entries(): { url: string | null }[] } }).navigation
            .entries()
            .map((e) => e.url ?? ''),
        );
        expect(entries.filter((u) => /auth_callback|[?&]code=|[?&]state=/.test(u))).toEqual([]);
        await home.shell.waitUntilConnected();
      });

      await test.step('Then the tokens live under heatwise.tokens for the app client, never under hassTokens (FR-504)', async () => {
        const shape = await storage.tokenShape();
        expect(shape).toEqual({
          present: true,
          hasRefreshToken: true,
          hassUrl: env.inst.origin,
          clientId: env.inst.clientId,
        });
        expect(await storage.hasLocal('hassTokens'), 'HA frontend key untouched').toBe(false);
      });

      await test.step('And Home Assistant accepts that refresh token (it was really issued)', async () => {
        const refresh = await storage.refreshToken();
        expect(refresh).not.toBeNull();
        const tokens = await ha.ws.send<{ client_id: string | null }[]>('auth/refresh_tokens');
        expect(tokens.some((t) => t.client_id === env.inst.clientId)).toBe(true);
      });
    },
  );

  /**
   * @scenario Reloading after sign-in does not replay the OAuth code
   * @given the admin signed in through the login page
   * @when the page is reloaded
   * @then the app stays signed in (the code is single use and is not in the URL any more)
   */
  test(
    'Reload after sign-in stays signed in and does not replay the code (NAV-04, AUTH-01)',
    { tag: '@edge' },
    async ({ page, loginPage }) => {
      await loginPage.openApp();
      await loginPage.signInAs('admin');
      const home = new HomePage(page);
      await home.waitUntilReady();
      await page.reload();
      await home.waitUntilReady();
      await home.shell.waitUntilConnected();
      expect(new URL(page.url()).search).toBe('');
    },
  );

  /**
   * @scenario Sign-out revokes the tokens and does not log in again by itself
   * @given a signed-in admin with a cached snapshot
   * @when they cancel the sign-out dialog, then confirm it
   * @then the dialog states that the Authentik session stays (IR-11)
   * @and Home Assistant no longer accepts the refresh token and heatwise.tokens and the snapshot cache are gone
   * @and the app shows "You were signed out" with Sign in, and a reload does not redirect to the HA login
   */
  test(
    'Sign-out after confirmation revokes the tokens, wipes the cache and does not log in again (AUTH-05, FR-508, IR-11, ST-01)',
    { tag: '@critical' },
    async ({ adminPage, pages, refreshTokenWorks }) => {
      const { settings, storage, signedOut } = pages(adminPage);
      await settings.goto();
      await settings.shell.waitUntilConnected();
      const refresh = await storage.refreshToken();
      expect(refresh).not.toBeNull();
      expect(await refreshTokenWorks(refresh!), 'token valid before sign-out').toBe(true);
      await expect.poll(() => storage.snapshotRecordCount(), { message: 'snapshot cached while connected' }).toBe(1);

      await test.step('When they press Sign out, the dialog explains the identity-provider session stays (IR-11)', async () => {
        await settings.signOutButton.click();
        await expect(settings.signOutDialog).toContainText('does not end your Authentik session');
        await settings.signOutCancel.click();
        await expect(settings.signOutDialog).toBeHidden();
        expect((await storage.tokenShape()).present, 'cancel keeps the session').toBe(true);
      });

      await test.step('And confirm it, the SignedOut screen shows (AUTH-05)', async () => {
        await settings.signOut();
        await expect(signedOut.heading).toBeVisible();
        await expect(signedOut.signInButton).toBeVisible();
        await expect(signedOut.stableConnectionHint).toBeVisible();
        await expect(signedOut.breakGlassHint).toBeVisible();
      });

      await test.step('Then the tokens are revoked in Home Assistant and removed from the browser (AUTH-05)', async () => {
        expect((await storage.tokenShape()).present).toBe(false);
        await expect.poll(() => refreshTokenWorks(refresh!), { message: 'refresh token revoked at HA' }).toBe(false);
        expect(await storage.snapshotRecordCount(), 'snapshot cache wiped').toBe(0);
      });

      await test.step('And a reload does not redirect to the login by itself (no auto re-login)', async () => {
        await adminPage.reload();
        await expect(signedOut.heading).toBeVisible();
        expect(new URL(adminPage.url()).pathname.startsWith('/heatwise/')).toBe(true);
      });
    },
  );

  /**
   * @scenario The Sign in button starts a top-level login and returns signed in
   * @given the signed-out screen after a sign-out
   * @when the user presses Sign in and logs in again
   * @then the app is connected with a new refresh token
   */
  test(
    'Sign in again from the signed-out screen (AUTH-01, AUTH-05, FR-505)',
    { tag: '@edge' },
    async ({ adminPage, pages, env }) => {
      const { settings, signedOut, storage } = pages(adminPage);
      await settings.goto();
      await settings.signOut();
      await expect(signedOut.heading).toBeVisible();

      await signedOut.signInButton.click();
      await expect(adminPage.getByRole('textbox', { name: 'Username' })).toBeVisible();
      expect(new URL(adminPage.url()).pathname).toBe('/auth/authorize');
      const { username, password } = env.credentials('admin');
      await adminPage.getByRole('textbox', { name: 'Username' }).fill(username);
      await adminPage.getByRole('textbox', { name: 'Password' }).fill(password);
      await adminPage.getByRole('button', { name: 'Log in' }).click();
      await new HomePage(adminPage).waitUntilReady();
      expect((await storage.tokenShape()).hasRefreshToken).toBe(true);
    },
  );

  /**
   * @scenario A sign-out in one tab signs the other tab out without revoking twice
   * @given two tabs of one browser context, both connected
   * @when the user signs out in the first tab
   * @then the second tab shows "You signed out in another tab." and does not redirect to the login
   * @and the shared tokens are gone and the refresh token is revoked once
   */
  test(
    'Sign-out in one tab signs the other tab out (AUTH-06, AUTH-05, FR-508)',
    { tag: '@critical' },
    async ({ adminPage, pages, refreshTokenWorks }) => {
      const first = adminPage;
      const second = await first.context().newPage();
      const a = pages(first);
      const b = pages(second);

      await a.settings.goto();
      await b.settings.goto();
      await b.settings.shell.waitUntilConnected();
      const refresh = await a.storage.refreshToken();
      expect(refresh).not.toBeNull();

      await a.settings.signOut();
      await expect(a.signedOut.heading).toBeVisible();

      await test.step('Then the other tab reacts through the storage event (AUTH-06)', async () => {
        await expect(b.signedOut.heading).toBeVisible();
        await expect(b.signedOut.otherTabMessage).toBeVisible();
        await expect(b.signedOut.signInButton).toBeVisible();
        expect(new URL(second.url()).pathname.startsWith('/heatwise/'), 'no redirect to the login').toBe(true);
      });

      expect((await b.storage.tokenShape()).present).toBe(false);
      await expect.poll(() => refreshTokenWorks(refresh!)).toBe(false);
    },
  );
});
