import { expect, test } from '../../fixtures/auth-connection';
import { HomePage } from '../../pages/smoke/home.page';

/**
 * @feature Authentication errors
 * Only an invalid-auth verdict signs the user out (ST-01); the signed-out screen never redirects by itself again
 * (05 SignedOut); a callback URL that cannot be exchanged is cleaned and ends on that screen, not in a loop; a
 * framed app never starts the login (AUTH-01, FR-505).
 */
test.describe('Authentication errors', { tag: '@e2e' }, () => {
  /**
   * @scenario The refresh token is revoked at Home Assistant while the app is open (ERR_INVALID_AUTH)
   * @given a connected admin
   * @when an administrator deletes that session's refresh token in Home Assistant
   * @then the open app shows "You were signed out" with Sign in, without redirecting to the login by itself
   * @and the stored tokens are removed, and a reload ends on the same screen (no redirect loop with an identity provider that may be down)
   */
  test(
    'A revoked session signs the open app out without an automatic redirect to the login (ST-01, FR-506, AUTH-05, 05 SignedOut)',
    { tag: '@critical' },
    async ({ adminPage, pages, ha }) => {
      const { storage, signedOut } = pages(adminPage);
      await new HomePage(adminPage).goto();
      await new HomePage(adminPage).shell.waitUntilConnected();
      const refresh = await storage.refreshToken();
      expect(refresh).not.toBeNull();

      // The access token's `iss` is the id of the refresh token it came from (Home Assistant's JWT format).
      const refreshTokenId = await storage.refreshTokenId();
      const tokens = await ha.ws.send<{ id: string; client_id: string | null }[]>('auth/refresh_tokens');
      expect(tokens.map((t) => t.id), 'the app session is listed in Home Assistant').toContain(refreshTokenId);
      await ha.ws.send('auth/delete_refresh_token', { refresh_token_id: refreshTokenId });

      await expect(signedOut.heading).toBeVisible({ timeout: 60_000 });
      await expect(signedOut.signInButton).toBeVisible();
      expect(new URL(adminPage.url()).pathname.startsWith('/heatwise/'), 'no redirect to the login').toBe(true);
      expect((await storage.tokenShape()).present, 'dead tokens are removed').toBe(false);

      await adminPage.reload();
      await expect(signedOut.heading).toBeVisible();
      expect(new URL(adminPage.url()).pathname.startsWith('/heatwise/')).toBe(true);
    },
  );

  /**
   * @scenario A callback URL whose code cannot be exchanged
   * @given a signed-out browser
   * @when /heatwise/?auth_callback=1&code=…&state=… with a code and state the app never issued is opened
   * @then the parameters are removed from the URL, the app ends on the signed-out screen and stays there (no replay, no loop)
   */
  test(
    'A callback with a code the app never requested is cleaned from the URL and ends signed out (NAV-04, AUTH-01, FR-504)',
    { tag: '@edge' },
    async ({ page, pages, env }) => {
      // The library's state parameter is base64(JSON{hassUrl, clientId}); this one matches the instance but no issued code.
      const state = Buffer.from(JSON.stringify({ hassUrl: env.inst.origin, clientId: env.inst.clientId })).toString('base64');
      await page.goto(`/heatwise/?auth_callback=1&code=not-a-real-code&state=${encodeURIComponent(state)}`);
      const { signedOut } = pages(page);
      await expect(signedOut.heading).toBeVisible({ timeout: 30_000 });
      await expect.poll(() => new URL(page.url()).search).toBe('');
      expect(new URL(page.url()).pathname).toBe('/heatwise/');
      await expect(signedOut.signInButton).toBeVisible();
    },
  );

  /**
   * @scenario The app is framed by a page on its own origin
   * @given a same-origin page that embeds /heatwise/ in an iframe (other origins are refused by the server: X-Frame-Options)
   * @when the app starts in the frame without tokens
   * @then it shows the signed-out screen inside the frame and never navigates the frame to the login (login is top-level only)
   */
  test(
    'A framed app never starts the login navigation, and the server refuses cross-origin framing (AUTH-01, FR-505, NFR-513)',
    { tag: '@edge' },
    async ({ page, env }) => {
      const embedder = `${env.inst.origin}/e2e-embedder`;
      await page.route(embedder, (route) =>
        route.fulfill({ contentType: 'text/html', body: '<iframe id="app" src="/heatwise/" style="width:360px;height:700px"></iframe>' }),
      );
      await page.goto(embedder);
      const frame = page.frameLocator('#app');
      await expect(frame.getByRole('heading', { name: 'You were signed out' })).toBeVisible({ timeout: 30_000 });
      await expect(frame.getByRole('button', { name: 'Sign in' })).toBeVisible();
      const appFrame = page.frames().find((f) => f.url().startsWith(`${env.inst.origin}/heatwise/`));
      expect(appFrame, 'the frame is still on the app, not on /auth/authorize').toBeDefined();

      const res = await page.request.get('/heatwise/');
      expect(res.headers()['x-frame-options'], 'other origins cannot frame the app').toBe('SAMEORIGIN');
    },
  );
});
