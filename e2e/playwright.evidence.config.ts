/**
 * Evidence run (npm run evidence): captures screenshots of the current UI into e2e/evidence/<set>/.
 * Not visual regression: nothing is compared. Same instance as the main config, container only.
 */
import { defineConfig } from '@playwright/test';
import base from './playwright.config';
import type { TestOptions } from './fixtures/options';
import { buildProjects } from './projects';

export default defineConfig<TestOptions>({
  ...base,
  testDir: './evidence',
  outputDir: './test-results/evidence',
  reporter: [['list']],
  retries: 0,
  projects: buildProjects({ viewports: ['m360', 'm390', 'm412', 'desktop'], withText200: true }),
});
