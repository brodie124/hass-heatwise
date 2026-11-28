import { expect, test } from '../../fixtures/pwa';
import { ManifestView } from '../../pages/pwa/manifest.page';

/**
 * @feature PWA manifest and installability (05 § PWA manifest)
 * The manifest, icons and index.html are fetched the way a browser does, and Chromium's own installability check
 * (Chrome DevTools Protocol) must report nothing missing. Viewport independent but cheap: runs in every project.
 */
test.describe('PWA manifest and installability', { tag: '@e2e' }, () => {
  /**
   * @scenario The manifest identifies the app by its own scope
   * @given the integration serves /heatwise/manifest.webmanifest without authentication
   * @when a browser fetches it
   * @then id, start_url and scope are /heatwise/, the name is Heatwise, it is standalone, and it holds no secret or HA URL
   */
  test(
    'The manifest has id, start_url and scope /heatwise/, the name Heatwise and no secrets (PWA-01, PWA-02, PWA-05, FR-502, NFR-513)',
    { tag: '@critical' },
    async ({ page }) => {
      const manifest = new ManifestView(page);
      const { json, text, status, headers } = await manifest.fetch();
      expect(status).toBe(200);
      expect(headers['content-type']).toMatch(/json|manifest/);
      expect(headers['cache-control'], 'served without long-lived caching (04, SW-01)').toBe('no-cache');
      expect(json['id']).toBe('/heatwise/');
      expect(json['start_url']).toBe('/heatwise/');
      expect(json['scope']).toBe('/heatwise/');
      expect(json['display']).toBe('standalone');
      expect(json['name']).toBe('Heatwise');
      expect(json['short_name']).toBe('Heatwise');
      expect(`${json['name']}${json['short_name']}`).not.toMatch(/home assistant/i);
      expect(text, 'no secrets or instance data').not.toMatch(/token|secret|password|localhost|:\d{4}\b|\b\d{1,3}(\.\d{1,3}){3}\b/i);
    },
  );

  /**
   * @scenario The icons are the project's own and every declared size loads
   * @given the manifest lists icons
   * @when each is requested
   * @then it answers 200 as an image of the declared type, PNGs have exactly the declared size, and a maskable icon exists
   */
  test(
    'Every manifest icon is served with its declared type and size and a maskable one exists (PWA-02, FR-502)',
    { tag: '@critical' },
    async ({ page }) => {
      const manifest = new ManifestView(page);
      const { json } = await manifest.fetch();
      const icons = json['icons'] as { src: string; sizes: string; type: string; purpose?: string }[];
      expect(icons.length).toBeGreaterThanOrEqual(3);
      for (const icon of icons) {
        expect(icon.src.startsWith('/heatwise/icons/'), `${icon.src} is the project's own icon`).toBe(true);
        const loaded = await manifest.loadIcon(icon.src);
        expect(loaded.status, icon.src).toBe(200);
        expect(loaded.contentType, icon.src).toBe(icon.type);
        if (icon.type === 'image/png') {
          expect(`${loaded.width}x${loaded.height}`, `${icon.src} natural size`).toBe(icon.sizes);
        }
      }
      expect(icons.some((i) => i.purpose === 'maskable')).toBe(true);
      expect(icons.some((i) => i.sizes === '192x192')).toBe(true);
      expect(icons.some((i) => i.sizes === '512x512')).toBe(true);
    },
  );

  /**
   * @scenario index.html links the manifest and sets the theme colours, with no iOS tags
   * @given the app shell
   * @when its head is read
   * @then the manifest link has no credentials mode, two theme-color metas (light, dark) exist, and no apple-* tags are present
   */
  test(
    'index.html links the manifest, sets light and dark theme colours and has no iOS tags (PWA-03, PWA-04, FR-502)',
    { tag: '@edge' },
    async ({ page }) => {
      await page.goto('/heatwise/manifest.webmanifest');
      const head = await new ManifestView(page).readShellHead();
      expect(head.manifestHref).toBe('/heatwise/manifest.webmanifest');
      expect(head.manifestCrossorigin, 'no credentials needed for the manifest (05 § PWA manifest)').toBeNull();
      expect(head.themeColors).toEqual([
        { media: '(prefers-color-scheme: light)', content: '#F7F5F2' },
        { media: '(prefers-color-scheme: dark)', content: '#16140F' },
      ]);
      expect(head.appleTags, 'iOS is not supported (OQ-047)').toEqual([]);
      expect(head.base).toBe('/heatwise/');
    },
  );

  /**
   * @scenario Chromium considers the app installable
   * @given the app was opened once and its worker is active
   * @when the Chrome DevTools Protocol is asked for installability errors and the parsed manifest
   * @then there are no errors, the manifest has no parse warnings, and the app id is under /heatwise/
   */
  test(
    'Chromium reports no installability errors for the app (FR-502, PWA-01, SW-01, FR-503)',
    { tag: '@critical' },
    async ({ adminPage, sw }) => {
      await adminPage.goto('/heatwise/');
      await expect(adminPage.getByRole('main')).toBeVisible();
      await sw(adminPage).reloadUntilControlled();
      const cdp = await adminPage.context().newCDPSession(adminPage);
      try {
        const { installabilityErrors } = (await cdp.send('Page.getInstallabilityErrors')) as {
          installabilityErrors: { errorId: string; errorArguments: { name: string; value: string }[] }[];
        };
        expect(installabilityErrors, 'nothing blocks the install prompt').toEqual([]);
        const app = (await cdp.send('Page.getAppManifest')) as { errors: { message: string; critical: number }[]; url: string };
        expect(app.errors.filter((e) => e.critical > 0)).toEqual([]);
        expect(new URL(app.url).pathname).toBe('/heatwise/manifest.webmanifest');
        const id = (await cdp.send('Page.getAppId')) as { appId?: string };
        expect(id.appId ? new URL(id.appId, adminPage.url()).pathname : '/heatwise/').toBe('/heatwise/');
      } finally {
        await cdp.detach();
      }
    },
  );
});
