/** Browser-context helpers shared by the core fixtures (and usable by extension fixtures). */
import type { Browser, BrowserContext, BrowserContextOptions } from '@playwright/test';
import { storageStateFor, type AuthData } from '../lib/ha-auth';

/**
 * Makes the document's root text `scale` times larger (IR-25: the app sizes text in rem, so a root
 * font-size of N*100 % is equivalent to the browser's text-size setting). Runs before the app starts.
 */
export async function applyTextScale(context: BrowserContext, scale: number): Promise<void> {
  if (scale === 1) return;
  await context.addInitScript((percent: number) => {
    const apply = (): boolean => {
      if (!document.documentElement) return false;
      const style = document.createElement('style');
      style.setAttribute('data-e2e', 'text-scale');
      style.textContent = `:root { font-size: ${percent}% !important; }`;
      document.documentElement.appendChild(style);
      return true;
    };
    if (!apply()) {
      const observer = new MutationObserver(() => {
        if (apply()) observer.disconnect();
      });
      observer.observe(document, { childList: true });
    }
  }, scale * 100);
}

/** The project's device/colour/locale settings, as the options of a hand-made context. */
export type ProjectContextOptions = Pick<
  BrowserContextOptions,
  'viewport' | 'isMobile' | 'hasTouch' | 'deviceScaleFactor' | 'colorScheme' | 'locale' | 'timezoneId' | 'userAgent' | 'serviceWorkers' | 'reducedMotion'
>;

/** A context with the project's settings and, when `auth` is given, the app's tokens already stored. */
export async function newAppContext(
  browser: Browser,
  options: ProjectContextOptions & { baseURL?: string },
  origin: string,
  auth: AuthData | null,
  textScale: number,
): Promise<BrowserContext> {
  const context = await browser.newContext({
    ...options,
    ...(auth ? { storageState: storageStateFor(origin, auth) } : {}),
  });
  await applyTextScale(context, textScale);
  return context;
}
