/**
 * Browser-side view of the service worker and Cache Storage of a page (docs/05 § Service worker).
 * Component object: wraps a Page and owns no route. Every method runs `page.evaluate`, so it needs a
 * page on the app origin.
 */
import { expect, type Page } from '@playwright/test';

export interface RegistrationInfo {
  scope: string;
  scriptURL: string;
  active: string | null;
  waiting: string | null;
  installing: string | null;
}

export const HEATWISE_SCOPE_PATH = '/heatwise/';

export class ServiceWorkerProbe {
  constructor(readonly page: Page) {}

  /** All registrations visible from the page's origin. */
  async registrations(): Promise<RegistrationInfo[]> {
    return this.page.evaluate(async () => {
      const list = await navigator.serviceWorker.getRegistrations();
      return list.map((r) => ({
        scope: r.scope,
        scriptURL: (r.active ?? r.waiting ?? r.installing)?.scriptURL ?? '',
        active: r.active?.state ?? null,
        waiting: r.waiting?.state ?? null,
        installing: r.installing?.state ?? null,
      }));
    });
  }

  /** The registration whose scope is the app's (`<origin>/heatwise/`), or undefined. */
  async appRegistration(): Promise<RegistrationInfo | undefined> {
    const origin = new URL(this.page.url()).origin;
    return (await this.registrations()).find((r) => r.scope === `${origin}${HEATWISE_SCOPE_PATH}`);
  }

  /** Waits until the app's worker is activated (it controls the NEXT load, SW-07). */
  async waitForActive(): Promise<void> {
    await expect.poll(async () => (await this.appRegistration())?.active, { timeout: 20_000 }).toBe('activated');
  }

  /** Waits for the worker, then reloads until this page is controlled by it (skipWaiting without clients.claim). */
  async reloadUntilControlled(): Promise<void> {
    await this.waitForActive();
    await this.page.reload();
    await expect.poll(() => this.controllerScript(), { timeout: 15_000 }).toMatch(/\/heatwise\/sw\.js$/);
  }

  /** URL of the script controlling this page, or null when it is not controlled. */
  async controllerScript(): Promise<string | null> {
    return this.page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? null);
  }

  /** Cache Storage names visible to the page. */
  async cacheNames(): Promise<string[]> {
    return this.page.evaluate(() => caches.keys());
  }

  /** Name of the (single) heatwise-ui-* cache. */
  async heatwiseCacheName(): Promise<string> {
    const names = (await this.cacheNames()).filter((n) => n.startsWith('heatwise-ui-'));
    expect(names, 'exactly one heatwise-ui-* cache').toHaveLength(1);
    return names[0]!;
  }

  /** Request URLs (path + search) stored in a cache. */
  async cacheEntries(name: string): Promise<string[]> {
    return this.page.evaluate(async (n) => {
      const cache = await caches.open(n);
      return (await cache.keys()).map((r) => {
        const u = new URL(r.url);
        return u.pathname + u.search;
      });
    }, name);
  }
}
