import { defineConfig } from '@playwright/test';
import type { TestOptions } from './fixtures/options';
import { buildProjects } from './projects';
import { resolveInstance } from './lib/instance';

/** Set by the runner container (and CI). Authoritative runs, and all snapshot updates, only happen here. */
const inDocker = process.env['PW_IN_DOCKER'] === '1';

/** Native comparison/update is an explicit opt-in (npm run test:visual:native / test:visual:update:native, see e2e/README.md). */
const nativeSnapshots = process.env['HW_E2E_NATIVE_SNAPSHOTS'] === '1';
const updatingSnapshots = process.argv.some((a) => a === '-u' || a.startsWith('--update-snapshots'));
if (updatingSnapshots && !inDocker && !nativeSnapshots) {
  throw new Error('Snapshots are updated inside the Playwright container: npm run test:visual:update (native: npm run test:visual:update:native)');
}

const inst = resolveInstance();

export default defineConfig<TestOptions>({
  testDir: './tests',
  outputDir: `./test-results/${inst.project}`,
  // `{platform}` keeps container (linux) and native (win32/darwin) snapshots apart: they never collide.
  snapshotPathTemplate: '{snapshotDir}/__screenshots__/{platform}/{projectName}/{testFilePath}/{arg}{ext}',

  // One Home Assistant per instance and every journey mutates it: tests run serially. Parallelism comes
  // from running several instances (HW_E2E_NAME / HW_E2E_PORT), one per worktree/package.
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 1 : 0,
  timeout: 60_000,
  reporter: [['list'], ['html', { open: 'never', outputFolder: `playwright-report/${inst.project}` }]],

  // Screenshot assertions only count in the container; a native run never fails on rendering differences
  // (set HW_E2E_NATIVE_SNAPSHOTS=1 to compare against win32/darwin baselines of your own).
  ignoreSnapshots: !inDocker && !nativeSnapshots,
  expect: {
    timeout: 10_000,
    toHaveScreenshot: { animations: 'disabled', caret: 'hide', scale: 'css' },
  },

  use: {
    baseURL: inst.origin,
    locale: 'en-GB',
    timezoneId: 'Europe/London',
    serviceWorkers: 'allow',
    trace: process.env['CI'] ? 'on-first-retry' : 'retain-on-failure',
    screenshot: 'only-on-failure',
    actionTimeout: 10_000,
    navigationTimeout: 30_000,
  },

  projects: buildProjects(),
});
