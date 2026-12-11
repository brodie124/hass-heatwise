import { expect, test } from '../../fixtures/visual';
import { SCREENS } from '../../pages/a11y/screens';

/**
 * @feature Visual baselines of every MVP screen (NFR-505, IR-25, S-01..S-08)
 * One picture per route in all nine projects (viewport x colour scheme, plus the 200 % text pass). The state is fixed by the
 * `look` fixture (flat schedule, fixed temperatures, fixed browser clock): see fixtures/visual.ts. Pictures are only compared
 * in the Playwright container (npm run test:visual).
 */
test.describe('Screens', { tag: ['@e2e', '@visual', '@critical'] }, () => {
  const IDS: Record<string, string> = {
    Home: 'S-01, FR-510',
    'Room detail': 'S-02, FR-512, IR-21',
    Schedule: 'S-03, FR-518',
    'Schedule period selected': 'S-03, FR-518, IR-20',
    Settings: 'S-05, FR-521',
    'Settings (non-admin)': 'S-05, FR-521, FR-529',
    General: 'S-05a, FR-532, FR-533',
    'Household defaults': 'S-05c, FR-521',
    Presence: 'S-05d, FR-330, FR-333',
    'Tado manual-control timer': 'S-05e, FR-521',
    'Room settings': 'S-05b, FR-521',
    'Manage rooms': 'S-06, FR-522',
    'New room': 'S-06, FR-522, FR-523',
    'Edit room': 'S-06, FR-522',
    'Split room': 'S-06, FR-542',
    Backup: 'S-09, FR-536',
  };
  for (const screen of SCREENS) {
    /**
     * @scenario The screen looks as the baseline
     * @given the neutral simulated home (flat schedule, fixed temperatures) and a fixed browser clock
     * @when the screen is opened by URL as the screen's role
     * @then it matches its baseline picture
     */
    test(`${screen.name} (${IDS[screen.name] ?? 'NFR-505'})`, async ({ shotPage, ids, look }) => {
      // The schedule screens show the standard five-block week (deterministic: the browser clock is fixed); the others the flat week.
      if (screen.name.startsWith('Schedule')) await look.standardWeek(ids.Study);
      const page = await shotPage(screen.role);
      await screen.open(page, ids);
      const slug = screen.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/-$/, '');
      await look.snap(page, slug, {
        full: !['Home', 'Room detail'].includes(screen.name),
        // Presence lists the persons' live state (Home / Unknown depends on what ran before, and the text width moves the box): the person rows are masked whole, the rest is static.
        mask: [
          ...(screen.name === 'Room detail' ? [page.locator('.status')] : []),
          ...(screen.name === 'Presence' ? [page.locator('.person')] : []),
        ],
      });
    });
  }
});
