/**
 * Fixtures of the Home Assistant group (package p7): what Home Assistant's OWN frontend shows and does for Heatwise.
 *
 *   haPage(role)   a Page signed in to Home Assistant's frontend (client id `<origin>/`, tokens in `hassTokens`):
 *                  the fast auth path of the core fixtures, but for HA's UI instead of the Heatwise app.
 *   world          the real server state, put back after a test that changed it. Restore ladder: tests that only
 *                  touched states / thermostat targets restore through the HA API (`world.restoreTargets()`); tests that
 *                  remove the config entry, edit the registry, change settings or restart HA ask for a hard reset
 *                  (`world.requireHardReset()`: snapshot restore + start, the same as `npm run env:reset`).
 *
 * HA's frontend is not Heatwise's UI: these journeys run in `desktop-light` and `m360-light` only (the viewport changes
 * HA's layout, the colour scheme does not change anything Heatwise owns).
 */
import type { Page } from '@playwright/test';
import { test as base } from './index';
import { newAppContext } from './context';
import { loginWithPassword, TOKEN_STORAGE_KEY, type AuthData } from '../lib/ha-auth';
import type { HaEnv } from '../lib/ha-env';
import type { Role } from '../lib/instance';
import { THERMOSTATS } from '../lib/sim-data';
import { resetInstance } from '../scripts/env-reset';

export { expect } from './index';

/** localStorage key of HA's own frontend (home-assistant-js-websocket `saveTokens`). */
const HA_TOKEN_KEY = 'hassTokens';

/** Projects the HA group runs in, and the reason (shown in annotations and in coverage/ha.md). */
export const HA_PROJECTS = ['desktop-light', 'm360-light'];
export const HA_PROJECT_REASON =
  "Home Assistant's own frontend is not Heatwise's UI: nothing Heatwise renders is under test, so the dark scheme and the other phone widths add no coverage. desktop-light (HA's sidebar layout) and m360-light (HA's narrow layout) are enough.";

/** `env:reset` from inside a test (HARNESS-BUG-1 is fixed in lib/runtime.ts: it also works in the runner). */
export async function hardReset(_env: HaEnv): Promise<void> {
  await resetInstance();
}

export interface HaWorld {
  /** Call in a test that changes anything a plain API restore cannot undo; the world is restored after the test. */
  requireHardReset(): void;
}

/** `app: true` also stores the Heatwise app's own tokens (same origin, own key), so a tab opened from the panel is signed in. */
export type HaPageFactory = (role: Role, options?: { app?: boolean }) => Promise<Page>;

export const test = base.extend<{ haPage: HaPageFactory; world: HaWorld }>({
  /**
   * A new context (the project's device settings) with HA's own frontend tokens for `role` in localStorage.
   * Every call logs in anew (its own refresh token).
   */
  haPage: async ({ browser, env, viewport, isMobile, hasTouch, deviceScaleFactor, colorScheme, locale, timezoneId, userAgent, serviceWorkers, reducedMotion, baseURL, textScale }, use) => {
    const contexts: Awaited<ReturnType<typeof newAppContext>>[] = [];
    const open: HaPageFactory = async (role, options) => {
      const origin = env.inst.origin;
      const auth: AuthData = await loginWithPassword(origin, `${origin}/`, env.credentials(role));
      const context = await newAppContext(
        browser,
        { viewport, isMobile, hasTouch, deviceScaleFactor, colorScheme, locale, timezoneId, userAgent, serviceWorkers, reducedMotion, baseURL },
        origin,
        null,
        textScale,
      );
      // HA's frontend refuses to start when its own token store is empty and shows the login page instead.
      await context.addInitScript(
        ([key, value]) => {
          if (!window.localStorage.getItem(key as string)) window.localStorage.setItem(key as string, value as string);
        },
        [HA_TOKEN_KEY, JSON.stringify(auth)],
      );
      if (options?.app) {
        const appAuth = await env.login(role);
        await context.addInitScript(
          ([key, value]) => {
            if (!window.localStorage.getItem(key as string)) window.localStorage.setItem(key as string, value as string);
          },
          [TOKEN_STORAGE_KEY, JSON.stringify(appAuth)],
        );
      }
      contexts.push(context);
      return context.newPage();
    };
    await use(open);
    for (const c of contexts) await c.close();
  },

  world: async ({ env, ha }, use) => {
    let hard = false;
    await use({
      requireHardReset: () => {
        hard = true;
      },
    });
    if (hard) {
      await hardReset(env);
      return;
    }
    // Light restore: the API-driven tests may have moved a thermostat; put the seed targets back.
    for (const t of [THERMOSTATS.loungeLeft, THERMOSTATS.loungeRight, THERMOSTATS.study, THERMOSTATS.bathroom]) {
      await ha.rest.setClimateTarget(t.climate, 20).catch(() => undefined);
    }
  },
});
