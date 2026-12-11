import { expect, test } from '../../fixtures/auth-connection';
import { THERMOSTATS } from '../../lib/sim-data';
import { HomePage } from '../../pages/smoke/home.page';

/**
 * Tests that stop, freeze or reconfigure the whole Home Assistant of the instance are slow (a restart is about
 * 70 s) and do not depend on the viewport, so they run in desktop-light and m360-light only. The layout of
 * every banner is checked in all projects by shell-layout.spec.ts.
 */
const LIMITED_PROJECTS = ['desktop-light', 'm360-light'];

test.describe('Connection states', { tag: '@e2e' }, () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(
      !LIMITED_PROJECTS.includes(testInfo.project.name),
      'Stops/freezes the shared Home Assistant (slow, viewport independent): desktop-light and m360-light only',
    );
  });

  /**
   * @scenario Home Assistant goes away mid-session and comes back
   * @given an admin connected on the Study room
   * @when Home Assistant is stopped
   * @then after the silent 3 s the app shows "Reconnecting…", then "Home Assistant unreachable" with "Last updated" and Retry
   * @and the values stay on screen dimmed and read-only, and the user is NOT signed out (tokens kept, ST-01)
   * @when Home Assistant starts again
   * @then the app reconnects without a reload, the banner is gone, the dial works and a new target reaches Home Assistant
   */
  test(
    'HA stopped mid-session: Reconnecting, Unreachable (read-only, cached values) and recovery without sign-out (ST-01, ST-02, ST-03, FR-506, FR-524, FR-526, IR-08)',
    { tag: '@critical' },
    async ({ adminPage, pages, container, env }) => {
      test.setTimeout(240_000);
      const { connection, storage } = pages(adminPage);
      const room = await new HomePage(adminPage).goto().then((home) => home.openRoom('Study'));
      await expect(room.dial).not.toHaveAttribute('aria-disabled', 'true');
      const shown = await room.dial.getAttribute('aria-valuetext');
      const tokensBefore = await storage.tokenShape();

      const stopping = container.stop();

      await test.step('Then "Reconnecting…" appears after the silent period and controls are disabled (IR-08)', async () => {
        await expect(connection.shell.reconnectingBanner).toBeVisible({ timeout: 20_000 });
        await expect(room.dial).toHaveAttribute('aria-disabled', 'true');
        await connection.expectDimmed(true);
      });

      await test.step('And after 15 s of silence "Home Assistant unreachable" with the last-updated time and Retry (ST-03, FR-524)', async () => {
        await expect(connection.shell.unreachableBanner).toBeVisible({ timeout: 30_000 });
        await expect(connection.lastUpdated(connection.shell.unreachableBanner)).toBeVisible();
        await expect(connection.retryButton).toBeVisible();
        await expect(connection.shell.reconnectingBanner, 'only the highest banner shows (ST-02)').toHaveCount(0);
        await expect(room.dial, 'last-known value stays visible').toHaveAttribute('aria-valuetext', shown ?? '');
        await expect(room.dial).toHaveAttribute('aria-disabled', 'true');
      });
      await stopping;

      await test.step('And Retry while Home Assistant is still down keeps the read-only state, never a sign-out (ST-01, FR-506)', async () => {
        await connection.retryButton.click();
        await expect(connection.shell.unreachableBanner).toBeVisible();
        expect(await storage.tokenShape(), 'tokens untouched').toEqual(tokensBefore);
        await expect(connection.shell.signedOutBanner).toHaveCount(0);
      });

      await test.step('When Home Assistant is started, the app recovers by itself', async () => {
        await container.start();
        await expect(connection.shell.unreachableBanner).toBeHidden({ timeout: 90_000 });
        await expect(connection.shell.reconnectingBanner).toBeHidden();
        await connection.shell.waitUntilConnected();
        await expect(room.dial).not.toHaveAttribute('aria-disabled', 'true');
        await connection.expectDimmed(false);
        expect(new URL(adminPage.url()).pathname, 'no reload to the home or login').toMatch(/^\/heatwise\/room\//);
      });

      await test.step('And control works again and reaches Home Assistant (IR-08 lifted)', async () => {
        const session = await env.session('admin');
        try {
          const before = Number(/^(\d+(?:\.\d+)?) degrees/.exec((await room.dial.getAttribute('aria-valuetext')) ?? '')?.[1]);
          const delta = before + 0.5 <= 25 ? 0.5 : -0.5;
          if (delta > 0) await room.raiseTargetByKeyboard();
          else await room.lowerTargetByKeyboard();
          await expect
            .poll(async () => (await session.rest.requireState(THERMOSTATS.study.climate)).attributes.temperature)
            .toBe(before + delta);
        } finally {
          session.close();
        }
      });
    },
  );

  /**
   * @scenario The page comes back from the background after a minute while Home Assistant is silent
   * @given an admin connected on the Study room
   * @when the tab is in the background for more than 60 s and Home Assistant stops answering (frozen)
   * @then on return the app shows "Updating…" (Stale) with controls disabled and "Last updated" (ST-03, ST-04)
   * @when Home Assistant answers again
   * @then the app is Connected again and the dial works
   */
  test(
    'Returning from the background while HA is silent shows Stale, then recovers (ST-04, FR-527, FR-526, IR-08, ST-03)',
    { tag: '@edge' },
    async ({ adminPage, pages, freezer }) => {
      test.setTimeout(180_000);
      const { connection } = pages(adminPage);
      await connection.installLifecycleControl();
      const room = await new HomePage(adminPage).goto().then((home) => home.openRoom('Study'));
      await expect(room.dial).not.toHaveAttribute('aria-disabled', 'true');

      await freezer.pause();
      await connection.backgroundFor(61_000);

      await test.step('Then Updating… is shown, controls are disabled and the time of the data is visible (ST-03)', async () => {
        await expect(connection.shell.staleBanner).toBeVisible();
        await expect(connection.lastUpdated(connection.shell.staleBanner)).toBeVisible();
        await expect(room.dial).toHaveAttribute('aria-disabled', 'true');
        await connection.expectDimmed(true);
      });

      await test.step('When Home Assistant answers again, a fresh snapshot ends Stale (ST-04)', async () => {
        await freezer.unpause();
        await expect(connection.shell.staleBanner).toBeHidden({ timeout: 60_000 });
        await expect(connection.shell.unreachableBanner).toBeHidden({ timeout: 60_000 });
        await connection.shell.waitUntilConnected();
        await expect(room.dial).not.toHaveAttribute('aria-disabled', 'true');
      });
    },
  );

  /**
   * @scenario Coming back from the background with a live connection re-checks it at once
   * @given an admin connected on the Study room
   * @when the page is hidden for more than 60 s and shown again while Home Assistant is healthy
   * @then the app ends up Connected without a banner (the ping and a fresh snapshot settle Stale)
   */
  test(
    'Returning from the background with a healthy connection re-checks and settles on Connected (ST-04, FR-527)',
    { tag: '@edge' },
    async ({ adminPage, pages }) => {
      const { connection } = pages(adminPage);
      await connection.installLifecycleControl();
      const room = await new HomePage(adminPage).goto().then((home) => home.openRoom('Study'));
      await connection.backgroundFor(61_000);
      await connection.shell.waitUntilConnected();
      await expect(connection.shell.staleBanner).toBeHidden();
      await expect(room.dial).not.toHaveAttribute('aria-disabled', 'true');
    },
  );

  /**
   * @scenario The Heatwise integration is not loaded in Home Assistant
   * @given the Heatwise config entry is disabled in Home Assistant
   * @when an admin opens the app
   * @then the NotSetUp state shows the setup explanation (no "starting" banner and no loading screen: the entry is disabled, not starting)
   * @when the entry is enabled again
   * @then the app recovers by itself (retry every 10 s) to the room list
   */
  test(
    'Integration not loaded: NotSetUp, then recovery when it is enabled again (05 NotSetUp, FR-528, IR-08)',
    { tag: '@edge' },
    async ({ adminPage, pages, ha, env }) => {
      test.setTimeout(180_000);
      const { connection } = pages(adminPage);
      const entries = await ha.ws.send<{ entry_id: string; domain: string }[]>('config_entries/get', { domain: 'heatwise' });
      expect(entries).toHaveLength(1);
      const entryId = entries[0]!.entry_id;

      await ha.ws.send('config_entries/disable', { entry_id: entryId, disabled_by: 'user' });
      try {
        await adminPage.goto('/heatwise/');
        await expect(connection.notSetUpTitle).toBeVisible({ timeout: 30_000 });
        await expect(connection.startingTitle).toBeHidden();
        await expect(connection.shell.banner('Heatwise is starting…')).toBeHidden();
      } finally {
        await ha.ws.send('config_entries/disable', { entry_id: entryId, disabled_by: null });
      }

      await test.step('When the integration is enabled again the app picks it up by itself', async () => {
        await expect(connection.notSetUpTitle).toBeHidden({ timeout: 60_000 });
        await new HomePage(adminPage).waitUntilReady();
        await expect(new HomePage(adminPage).roomTiles).toHaveCount(3);
        await env.waitReady();
      });
    },
  );
});

