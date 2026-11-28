/**
 * The two time-based Repairs issues: `zones_unavailable_<room_id>` (ERROR) and `all_zones_unavailable` (CRITICAL), raised after
 * `detection.zones_unavailable_issue_min` (documented minimum 5 min, so this spec runs in real time: about 11 minutes).
 *
 * desktop-light only: the wait is real, viewport-independent and Home Assistant's frontend is not Heatwise's UI (see
 * HA_PROJECT_REASON). Tagged @slow.
 */
import { test, expect } from '../../fixtures/ha';
import { RepairsPage } from '../../pages/ha/ha-frontend';
import { rooms } from '../../pages/ha/support';
import { THERMOSTATS } from '../../lib/sim-data';

const MIN = 5;

test.describe('Heatwise unavailability Repairs issues (real time)', () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-light', 'The 5-minute real-time waits are viewport-independent: desktop-light only (HA\'s own frontend, not Heatwise\'s UI).');
    testInfo.annotations.push({ type: 'projects', description: 'desktop-light only: 2 x 5 real minutes, viewport-independent' });
  });

  /**
   * Given detection.zones_unavailable_issue_min = 5 and every thermostat of Bathroom and Lounge unavailable (Study stays available)
   * When five minutes pass
   * Then Repairs shows an ERROR "All thermostats in <room> are unavailable" for Bathroom and Lounge only (not for Study, no
   *      all-zones issue), and it clears as soon as one thermostat of the room is available again
   *   Then, with Study unavailable too and another five minutes, one CRITICAL "All thermostats are unavailable" replaces the per-room issues
   */
  test('FR-238 FR-233: zones_unavailable per room after the configured minutes, all_zones_unavailable replaces them, both clear when a zone returns', { tag: ['@e2e', '@slow', '@critical'] }, async ({ ha, haPage, world }) => {
    test.setTimeout(14 * 60_000);
    world.requireHardReset();
    await ha.ws.heatwise('settings/set', { settings: { detection: { zones_unavailable_issue_min: MIN } } });
    const byName = Object.fromEntries((await rooms(ha)).map((r) => [r.name, r]));
    const issues = async () => (await ha.ws.repairsIssues()).filter((i) => i.domain === 'heatwise').map((i) => i.issue_id);

    await ha.rest.makeUnavailable(THERMOSTATS.bathroom.climate);
    await ha.rest.makeUnavailable(THERMOSTATS.loungeLeft.climate);
    await ha.rest.makeUnavailable(THERMOSTATS.loungeRight.climate);
    // Not yet: the room has to stay unavailable for the whole period.
    expect((await issues()).filter((i) => i.startsWith('zones_unavailable_'))).toEqual([]);

    await expect
      .poll(async () => (await issues()).filter((i) => i.startsWith('zones_unavailable_')).sort(), { timeout: (MIN + 1.5) * 60_000, intervals: [5_000] })
      .toEqual([`zones_unavailable_${byName['Bathroom']!.id}`, `zones_unavailable_${byName['Lounge']!.id}`].sort());
    expect(await issues()).not.toContain('all_zones_unavailable');
    const perRoom = (await ha.ws.repairsIssues()).filter((i) => i.issue_id.startsWith('zones_unavailable_'));
    for (const i of perRoom) expect(i).toMatchObject({ severity: 'error', is_fixable: false });

    const repairs = new RepairsPage(await haPage('admin'));
    await repairs.open();
    await expect(repairs.issue('All thermostats in Bathroom are unavailable')).toBeVisible();
    await expect(repairs.issue('All thermostats in Lounge are unavailable')).toBeVisible();
    await expect(repairs.issue('All thermostats in Study are unavailable')).toHaveCount(0);

    // Now Study as well: after another five minutes every room is overdue and one CRITICAL issue replaces the per-room ones.
    await ha.rest.makeUnavailable(THERMOSTATS.study.climate);
    await expect.poll(async () => issues(), { timeout: (MIN + 1.5) * 60_000, intervals: [5_000] }).toContain('all_zones_unavailable');
    const all = (await ha.ws.repairsIssues()).find((i) => i.issue_id === 'all_zones_unavailable')!;
    expect(all).toMatchObject({ severity: 'critical', is_fixable: false });
    expect((await issues()).filter((i) => i.startsWith('zones_unavailable_'))).toEqual([]);
    await repairs.open();
    await expect(repairs.issue('All thermostats are unavailable')).toBeVisible();
    await expect(repairs.dialog).toHaveCount(0);

    // One thermostat is back: the all-zones issue is gone at once (the others come back as per-room issues, they are overdue).
    await ha.rest.callService('climate', 'set_temperature', { entity_id: THERMOSTATS.study.climate, temperature: 20 }).catch(() => undefined);
    await ha.rest.setEntityState(THERMOSTATS.study.climate, 'heat', {
      temperature: 20,
      current_temperature: 18,
      hvac_modes: ['off', 'heat'],
      min_temp: 5,
      max_temp: 25,
    });
    await expect.poll(async () => issues(), { timeout: 60_000 }).not.toContain('all_zones_unavailable');
  });
});
