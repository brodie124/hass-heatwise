/** Custom Playwright options (set per project in projects.ts) and the fixture type contracts. */
import type { Page } from '@playwright/test';
import type { HaSession } from '../lib/ha-env';
import type { Role } from '../lib/instance';

/** Project-level options. */
export interface TestOptions {
  /** Root text scale; 2 = the 200 % text size of IR-25. Applied before the app starts. */
  textScale: number;
}

/** What `ha` gives tests: the admin REST + WS session of this test, plus conveniences. */
export interface HaApi {
  readonly rest: HaSession['rest'];
  readonly ws: HaSession['ws'];
  /** Origin of the instance, e.g. http://localhost:8124 */
  readonly origin: string;
  /** Opens another session (own login, own refresh token) as the given role; closed automatically. */
  as(role: Role): Promise<HaSession>;
}

export type SignInAs = (role: Role) => Promise<Page>;
