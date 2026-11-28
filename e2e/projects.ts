/**
 * Playwright projects shared by every config (playwright.config.ts, playwright.evidence.config.ts).
 *
 * Viewports (docs/05 IR-25 and common phone widths): desktop 1280x800; phones 360x800, 390x844, 412x915
 * (isMobile + hasTouch, Android-like), each in light and dark colour scheme; plus `text200` (IR-25).
 *
 * IR-25 "200 % text size": the app sizes all text in rem (frontend/src/styles/_tokens.less), so the
 * equivalent of the browser's 200 % text-size setting is a root font-size of 200 %. The `textScale`
 * fixture option injects `:root { font-size: 200% !important }` before the app starts (see
 * fixtures/context.ts). `text200` uses the narrowest phone (360x800, light) where wrapping hurts most.
 * Page zoom is deliberately not used: it changes the CSS viewport width and tests a different thing.
 */
import { devices, type PlaywrightTestConfig } from '@playwright/test';
import type { TestOptions } from './fixtures/options';

type Project = NonNullable<PlaywrightTestConfig<TestOptions>['projects']>[number];

const base = devices['Desktop Chrome'];
const phone = (width: number, height: number) => ({
  ...devices['Pixel 7'],
  viewport: { width, height },
  deviceScaleFactor: 1,
  isMobile: true,
  hasTouch: true,
});

export const VIEWPORTS = {
  desktop: { ...base, viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 },
  m360: phone(360, 800),
  m390: phone(390, 844),
  m412: phone(412, 915),
} as const;

export type ViewportKey = keyof typeof VIEWPORTS;
export type SchemeKey = 'light' | 'dark';

export function buildProjects(opts: { viewports?: ViewportKey[]; withText200?: boolean } = {}): Project[] {
  const keys = opts.viewports ?? (Object.keys(VIEWPORTS) as ViewportKey[]);
  const projects: Project[] = [];
  for (const key of keys) {
    for (const scheme of ['light', 'dark'] as const) {
      const name = `${key}-${scheme}`;
      projects.push({
        name,
        use: { ...VIEWPORTS[key], colorScheme: scheme, textScale: 1 },
        // Harness self-tests (restart, stop/start, www edits) are slow and viewport-independent: one project.
        ...(name === 'desktop-light' ? {} : { testIgnore: '**/harness/**' }),
      });
    }
  }
  if (opts.withText200 ?? true) {
    projects.push({
      name: 'text200',
      use: { ...VIEWPORTS.m360, colorScheme: 'light', textScale: 2 },
      testIgnore: '**/harness/**',
    });
  }
  return projects;
}
