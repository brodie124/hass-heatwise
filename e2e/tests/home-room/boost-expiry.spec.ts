import { expect, test } from '../../fixtures/home-room';

const MINUTE = 60_000;

/**
 * @feature S-02 Room detail: a boost that runs out (issue 2)
 * Its own file, which sorts first: the end of a boost is an AUTOMATIC write, and Heatwise defers automatic writes
 * of a zone once it has made `writes.max_per_zone_per_hour` writes in the last hour (zone `write_state: deferred`).
 * A suite that hammers one zone with user commands uses that budget up, so this journey must run first on a freshly
 * started Home Assistant (`npm run env:reset` before the run: the budget is in memory only).
 */
test.describe('S-02 Room detail: boost expiry', { tag: '@e2e' }, () => {
  /**
   * @scenario The boost runs out
   * @given the household boost duration is the minimum of 5 minutes
   * @then when the boost ends the room returns to its schedule, the thermostat follows and the Boost control is back
   */
  test(
    'Boost is available again when the boost ends on its own (issue 2, FR-215, 09 Boost: ends_at reached)',
    { tag: '@slow', annotation: { type: 'limited', description: 'real 5-minute wait (minimum boost duration) and viewport-independent: desktop-light only' } },
    async ({ world, openRoom, ha }, testInfo) => {
      test.skip(testInfo.project.name !== 'desktop-light', 'real 5 minute wait; viewport-independent');
      test.setTimeout(8 * MINUTE);
      await ha.ws.heatwise('settings/set', { general: { boost_duration_min: 5 } });
      try {
        await world.setTemperature('Study', 26);
        const room = await openRoom('Study');
        await room.boost();
        await expect(room.stopBoostButton).toHaveText(/Stop boost\s*[45] min left/);

        await expect(room.stopBoostButton).toBeHidden({ timeout: 6 * MINUTE });
        await expect(room.boostButton).toBeEnabled();
        await expect(room.boostButton).toHaveText(/Boost for 5 min/);
        await world.expectOverride('Study', null);
        await expect(room.resumeButton).toBeHidden();
        await world.expectZonesHeat('Study', (await world.room('Study')).scheduled_target as number);
      } finally {
        await ha.ws.heatwise('settings/set', { general: { boost_duration_min: 30 } });
      }
    },
  );

});
