/**
 * The Heatwise sidebar panel in Home Assistant's own frontend (FR-509, OQ-005; docs/04 § Sidebar panel, docs/05 § Sidebar
 * panel (link-only)). Link-only: a sidebar entry "Heatwise" at /heatwise-panel with one explanation and one "Open Heatwise"
 * link that opens /heatwise/ in a new tab without a reference back to the HA tab. `require_admin` is false, so every HA role
 * sees the entry; what the roles may do is decided by the app after it opens (IR-13, IR-14, NAV-03).
 */
import { test, expect, HA_PROJECTS, HA_PROJECT_REASON } from '../../fixtures/ha';
import { PanelPage } from '../../pages/ha/ha-frontend';
import type { Role } from '../../lib/instance';

test.describe('Heatwise sidebar panel in Home Assistant', () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(!HA_PROJECTS.includes(testInfo.project.name), HA_PROJECT_REASON);
    testInfo.annotations.push({ type: 'projects', description: HA_PROJECT_REASON });
  });

  for (const role of ['admin', 'user', 'readonly'] as const satisfies readonly Role[]) {
    /**
     * Given Home Assistant with Heatwise and a signed-in {role}
     * When {role} looks at the sidebar and opens the Heatwise entry
     * Then the entry exists (require_admin is false), points at /heatwise-panel and shows one explanation and one
     *      "Open Heatwise" link to /heatwise/ that opens a new tab with rel=noopener
     */
    test(`FR-509 OQ-005: the sidebar entry opens the link-only panel for ${role}`, { tag: ['@e2e', '@critical'] }, async ({ haPage }) => {
      const p = await haPage(role);
      const panel = new PanelPage(p);
      await p.goto('/');
      await expect(panel.sidebarEntry).toBeAttached({ timeout: 45_000 });
      await panel.revealSidebar();
      await expect(panel.sidebarEntry).toBeVisible();
      await expect(panel.sidebarEntry).toHaveAttribute('href', '/heatwise-panel');
      await panel.sidebarEntry.click();
      await expect(p).toHaveURL(/\/heatwise-panel$/);

      await expect(panel.heading).toBeVisible();
      await expect(panel.explanation).toBeVisible();
      await expect(panel.openLink).toHaveCount(1);
      await expect(panel.openLink).toHaveAttribute('href', '/heatwise/');
      await expect(panel.openLink).toHaveAttribute('target', '_blank');
      await expect(panel.openLink).toHaveAttribute('rel', /noopener/);
    });
  }

  /**
   * Given the panel and an app session of the same user in the browser (same origin, own token key)
   * When the admin presses "Open Heatwise"
   * Then a NEW tab opens at /heatwise/ with no reference back to the HA tab (opener is null), already connected, and the
   *      panel tab stays where it was
   */
  test('FR-509: "Open Heatwise" opens /heatwise/ in a new tab without an opener', { tag: ['@e2e', '@critical'] }, async ({ haPage }) => {
    const p = await haPage('admin', { app: true });
    const panel = new PanelPage(p);
    await panel.open();
    await expect(panel.openLink).toBeVisible();
    const popupPromise = p.context().waitForEvent('page');
    await panel.openLink.click();
    const popup = await popupPromise;
    await popup.waitForLoadState('domcontentloaded');
    expect(new URL(popup.url()).pathname).toBe('/heatwise/');
    expect(await popup.evaluate(() => window.opener)).toBeNull();
    await expect(popup.getByRole('main')).toBeVisible();
    await expect(p).toHaveURL(/\/heatwise-panel$/);
  });

  /**
   * Given a non-admin (and a read-only) HA user who opened the app from the panel
   * When they go to an admin route
   * Then the app says that only Home Assistant administrators can open it (NAV-03); the panel itself needed no role
   */
  for (const role of ['user', 'readonly'] as const) {
    test(`IR-13 IR-14 NAV-03: ${role} opens the app from the panel and meets the administrators-only page on an admin route`, { tag: ['@e2e', '@edge'] }, async ({ haPage }) => {
      const p = await haPage(role, { app: true });
      const panel = new PanelPage(p);
      await panel.open();
      const popupPromise = p.context().waitForEvent('page');
      await panel.openLink.click();
      const popup = await popupPromise;
      await popup.waitForLoadState('domcontentloaded');
      await expect(popup.getByRole('main')).toBeVisible();
      await popup.goto('/heatwise/settings/rooms');
      await expect(popup.getByText('Only Home Assistant administrators can open this page')).toBeVisible();
    });
  }

  /**
   * Given the panel registration
   * When the module and the app shell are requested without credentials
   * Then /heatwise/panel.js is served as JavaScript with no-cache and a version query, and the panel needs no HA token
   */
  test('FR-509 OQ-005: panel.js is served unauthenticated as JavaScript with no-cache, and /heatwise/ is not hijacked by the panel path', { tag: ['@e2e', '@edge'] }, async ({ env, request }) => {
    const res = await request.get(`${env.inst.origin}/heatwise/panel.js?v=1.0.0`);
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toMatch(/javascript/);
    expect(res.headers()['cache-control']).toContain('no-cache');
    const body = await res.text();
    expect(body).not.toMatch(/hass\.connection|localStorage|serviceWorker/);
    const shell = await request.get(`${env.inst.origin}/heatwise/`);
    expect(shell.status()).toBe(200);
    expect(shell.headers()['content-type']).toMatch(/text\/html/);
  });
});
