/**
 * CORE FIXTURES. Later packages must not edit this file: extend it.
 *
 *   // e2e/fixtures/<group>.ts
 *   import { test as base } from './index';
 *   export const test = base.extend<{ homePage: HomePage }>({ homePage: async ({ adminPage }, use) => ... });
 *   export { expect } from './index';
 *
 * What the core provides
 *   env          (worker)  HaEnv: instance, credentials(role), login(role), container control, waitReady
 *   ha           admin REST + WS session of this test (plus ha.as(role) for other users)
 *   container    stop / start / restart the HA container; waitReady()
 *   runtime      the runtime COPY of the integration: read/write/remove files below www/ (SW update tests)
 *   signInAs     (role) => Page : a new context with fresh tokens seeded (the fast auth path)
 *   adminPage / userPage / readonlyPage   Page already signed in as that role (lazy; only created on use)
 *   loginPage    HA's own login page (page object) on the default signed-out `page`
 *   page         Playwright's default signed-out page (no tokens): use it for the sign-in journey
 *
 * Auth fast path: HA /auth/login_flow + /auth/token with client_id `<origin>/heatwise/`, tokens written
 * to localStorage `heatwise.tokens` via storageState (frontend/src/app/core/auth/token-storage.ts).
 * Every call logs in anew, so a test that signs out (revokes its refresh token) cannot affect another.
 */
import { test as base, expect, type Page } from '@playwright/test';
import { applyTextScale, newAppContext } from './context';
import type { HaApi, SignInAs, TestOptions } from './options';
import { ContainerControl } from '../lib/docker';
import { HaEnv, type HaSession } from '../lib/ha-env';
import type { Role } from '../lib/instance';
import { RuntimeFiles } from '../lib/runtime-files';
import { HaLoginPage } from '../pages/login.page';

export interface CoreFixtures {
  ha: HaApi;
  container: HaContainer;
  runtime: RuntimeFiles;
  signInAs: SignInAs;
  adminPage: Page;
  userPage: Page;
  readonlyPage: Page;
  loginPage: HaLoginPage;
}

export interface CoreWorkerFixtures {
  env: HaEnv;
}

/** Container control that also knows how to wait for Heatwise to be loaded again. */
export class HaContainer {
  constructor(
    private readonly _env: HaEnv,
    private readonly _control: ContainerControl,
  ) {}

  /** Restart and wait until HA is RUNNING with Heatwise loaded. */
  restart(): Promise<void> {
    return this._env.restart();
  }

  stop(): Promise<void> {
    return this._control.stop();
  }

  /** Start and (by default) wait until HA is RUNNING with Heatwise loaded. */
  start(waitForReady = true): Promise<void> {
    return this._env.start(waitForReady);
  }

  waitReady(): Promise<void> {
    return this._env.waitReady();
  }

  isRunning(): Promise<boolean> {
    return this._control.isRunning();
  }
}

export const test = base.extend<CoreFixtures & TestOptions, CoreWorkerFixtures>({
  textScale: [1, { option: true }],

  env: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      await use(new HaEnv());
    },
    { scope: 'worker' },
  ],

  // The default context gets the text-scale init script too (signed-out pages).
  context: async ({ context, textScale }, use) => {
    await applyTextScale(context, textScale);
    await use(context);
  },

  ha: async ({ env }, use) => {
    const opened: HaSession[] = [];
    const admin = await env.session('admin');
    opened.push(admin);
    const api: HaApi = {
      rest: admin.rest,
      ws: admin.ws,
      origin: env.inst.origin,
      as: async (role: Role) => {
        const s = await env.session(role);
        opened.push(s);
        return s;
      },
    };
    await use(api);
    for (const s of opened) s.close();
  },

  container: async ({ env }, use) => {
    await use(new HaContainer(env, env.container));
  },

  runtime: async ({ env }, use) => {
    await use(new RuntimeFiles(env.inst));
  },

  signInAs: async ({ browser, env, viewport, isMobile, hasTouch, deviceScaleFactor, colorScheme, locale, timezoneId, userAgent, serviceWorkers, reducedMotion, baseURL, textScale }, use) => {
    const contexts: Awaited<ReturnType<typeof newAppContext>>[] = [];
    const signIn: SignInAs = async (role) => {
      const auth = await env.login(role);
      const context = await newAppContext(
        browser,
        { viewport, isMobile, hasTouch, deviceScaleFactor, colorScheme, locale, timezoneId, userAgent, serviceWorkers, reducedMotion, baseURL },
        env.inst.origin,
        auth,
        textScale,
      );
      contexts.push(context);
      return context.newPage();
    };
    await use(signIn);
    for (const c of contexts) await c.close();
  },

  adminPage: async ({ signInAs }, use) => {
    await use(await signInAs('admin'));
  },
  userPage: async ({ signInAs }, use) => {
    await use(await signInAs('user'));
  },
  readonlyPage: async ({ signInAs }, use) => {
    await use(await signInAs('readonly'));
  },

  loginPage: async ({ page, env }, use) => {
    await use(new HaLoginPage(page, env));
  },
});

export { expect };
