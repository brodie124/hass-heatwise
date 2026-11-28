/** Fixtures of the smoke group (extension pattern: a group's fixtures extend the core, never edit it). */
import { test as base } from './index';
import { HomePage } from '../pages/smoke/home.page';

export const test = base.extend<{ adminHome: HomePage }>({
  /** Home screen of an already signed-in admin (fast auth path). */
  adminHome: async ({ adminPage }, use) => {
    await use(new HomePage(adminPage));
  },
  /** Home screen on the default signed-out page, for the UI sign-in journey. */
});

export { expect } from './index';
