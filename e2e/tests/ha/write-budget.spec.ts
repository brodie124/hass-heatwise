/**
 * The hourly per-zone write budget (docs/09 § Queue, pacing and budgets; NFR-202) against the simulated Lounge: a USER's target
 * must never be dropped by the budget. SERVER-BUG-1 (found by the home-room journeys): a user command to a zone that was still inside its
 * post-reconnect settle window was only marked dirty and later written as an AUTOMATIC write, which the budget can defer.
 *
 * Open policy question (not tested, see coverage/ha.md SERVER-OBS-1): which AUTOMATIC writes (transitions, reconnect writes of
 * zones nobody touched) the budget may defer; docs/09 lists "lease, preheat, re-assert" in the budget bullet but "transition" and
 * "reconnect" as ordinary triggers elsewhere.
 */
import { test, expect, HA_PROJECTS, HA_PROJECT_REASON } from '../../fixtures/ha';
import { expectZonesAt, roomClimate, roomEntities, zonesOf, zoneTarget } from '../../pages/ha/entities';
import { THERMOSTATS } from '../../lib/sim-data';

test.describe('Per-zone write budget in the Lounge', () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(!HA_PROJECTS.includes(testInfo.project.name), HA_PROJECT_REASON);
    testInfo.annotations.push({ type: 'projects', description: HA_PROJECT_REASON });
  });

  /**
   * Given a budget of 6 writes per zone per hour that the Lounge zones have used up with user writes, and one Lounge thermostat that
   *       drops out and comes back
   * When the user sets a new Lounge target inside the returning thermostat's settle window
   * Then the other thermostat takes it at once and the returning one takes it as soon as it has settled: the budget does not defer a
   *      user's target (SERVER-BUG-1)
   */
  test('NFR-202 FR-239 FR-233: a user target for a zone inside its settle window is still written after the reconnect although the hourly budget is used up', { tag: ['@e2e', '@critical'] }, async ({ ha, world }) => {
    test.setTimeout(240_000);
    world.requireHardReset();
    await ha.ws.heatwise('settings/set', { settings: { writes: { max_per_zone_per_hour: 6 } } });
    const e = await roomEntities(ha, 'Lounge');
    const zones = zonesOf(e.room);
    const left = THERMOSTATS.loungeLeft.climate;

    // Use the budget up: seven user writes, each one a different target, each written to both zones.
    for (const target of [21, 21.5, 22, 22.5, 23, 23.5, 24]) {
      await ha.rest.callService('climate', 'set_temperature', { entity_id: e.climate, temperature: target });
      await expectZonesAt(ha, zones, target);
    }

    // One thermostat drops out and comes back; the user changes the Lounge target while it is still settling (detection.settle_s = 10).
    const restore = await ha.rest.makeUnavailable(left);
    await new Promise((r) => setTimeout(r, 1500));
    await restore();
    await ha.rest.callService('climate', 'set_temperature', { entity_id: e.climate, temperature: 18 });

    await expectZonesAt(ha, [THERMOSTATS.loungeRight.climate], 18);
    await expect
      .poll(async () => (await zoneTarget(ha, left)).target, { message: 'the returning thermostat takes the user target after its settle window', timeout: 60_000 })
      .toBe(18);
    expect(await roomClimate(ha, e.climate)).toMatchObject({ state: 'heat', target: 18, overrideSource: 'entity' });
    const zones2 = (await ha.ws.heatwise<{ room_state?: unknown }>('state/get')) as unknown as { rooms?: { id: string; zones: { entity_id: string; write_state: string }[] }[] };
    const lounge = zones2.rooms?.find((r) => r.id === e.room.id);
    if (lounge) for (const z of lounge.zones) expect(z.write_state, z.entity_id).not.toBe('deferred');
  });
});
