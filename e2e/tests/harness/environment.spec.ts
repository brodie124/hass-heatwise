import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '../../lib/instance';
import { LOUNGE_WINDOW_SENSOR, NO_AREA_CLIMATES, THERMOSTATS, TADO_ROOM } from '../../lib/sim-data';
import { RoutePage } from '../../pages/evidence/screens';
import { expect, test } from '../../fixtures';
import { resetInstance } from '../../scripts/env-reset';

/**
 * @feature Test environment (harness self-tests)
 * Proves that the harness gives later packages what they rely on: roles, the seeded simulated home,
 * HA control helpers, container control and an editable runtime copy of the UI. Runs in one project
 * (desktop-light) because it does not depend on the viewport.
 */
test.describe('Test environment', { tag: '@e2e' }, () => {
  /**
   * @scenario Non-admin and read-only users are refused configuration
   * @given an admin, a non-admin and a read-only Home Assistant user exist
   * @when each of them calls a Heatwise command
   * @then the non-admin can read and control but not create rooms, and the read-only user cannot control
   * @and the non-admin sees the "Administrators only" page when opening room management
   */
  test('Roles: non-admin and read-only users are refused configuration (FR-102, IR-13)', { tag: '@critical' }, async ({ ha, userPage }) => {
    const user = await ha.as('user');
    const readonly = await ha.as('readonly');
    const admin = await ha.ws.heatwise<{ user: { is_admin: boolean; can_control: boolean } }>('info');

    await test.step('Each role is identified correctly', async () => {
      expect(admin.user).toMatchObject({ is_admin: true, can_control: true });
      expect((await user.ws.heatwise<typeof admin>('info')).user).toMatchObject({ is_admin: false, can_control: true });
      expect((await readonly.ws.heatwise<typeof admin>('info')).user).toMatchObject({ is_admin: false, can_control: false });
    });

    await test.step('A non-admin cannot create a room', async () => {
      await expect(user.ws.heatwise('rooms/create', { name: 'Not allowed', zones: [THERMOSTATS.garage.climate] })).rejects.toMatchObject({
        code: 'unauthorized',
      });
    });

    await test.step('The non-admin UI shows the administrators-only page', async () => {
      const page = await new RoutePage(userPage, 'settings/rooms', 'Administrators only').goto();
      await expect(page.ready).toBeVisible();
    });
  });

  /**
   * @scenario The seeded simulated home is what the journeys assume
   * @given a freshly bootstrapped or reset instance
   * @when an admin reads the Heatwise state
   * @then three rooms exist, Lounge has two zones and Bathroom a tado_homekit zone
   * @and the thermostats without an area are offered as new thermostats and Repairs lists Heatwise issues
   */
  test('Seed: rooms, zone profile, suggestions and Repairs (FR-007, FR-107, FR-124, FR-104)', { tag: '@critical' }, async ({ ha }) => {
    const { rooms } = await ha.ws.heatwise<{ rooms: { name: string; zones: { entity_id: string; profile: string }[] }[] }>('rooms/list');
    expect(rooms.map((r) => r.name).sort()).toEqual(['Bathroom', 'Lounge', 'Study']);
    expect(rooms.find((r) => r.name === 'Lounge')?.zones).toHaveLength(2);
    expect(rooms.find((r) => r.name === TADO_ROOM)?.zones.map((z) => z.profile)).toEqual(['tado_homekit']);

    const { pending } = await ha.ws.heatwise<{ pending: unknown[] }>('suggestions/list');
    for (const climate of NO_AREA_CLIMATES) expect(JSON.stringify(pending)).toContain(climate);

    const issues = await ha.ws.repairsIssues();
    expect(issues.some((i) => i.domain === 'heatwise')).toBe(true);
  });

  /**
   * @scenario REST helpers drive the simulated home
   * @given a thermostat with its simulated room temperature and a window contact
   * @when a test moves the temperature slider, marks a thermostat unavailable and opens the window
   * @then Home Assistant shows the new values and the helpers can undo each change
   */
  test('HA helpers: move temperature, make unavailable, open window (FR-108, FR-118)', { tag: '@critical' }, async ({ ha }) => {
    const t = THERMOSTATS.loungeLeft;
    const before = (await ha.rest.requireState(t.temp)).state;
    try {
      await ha.rest.setInputNumber(t.temp, 21.3);
      await expect.poll(async () => (await ha.rest.requireState(t.sensor)).state).toBe('21.3');
    } finally {
      await ha.rest.setInputNumber(t.temp, Number(before));
    }

    const restore = await ha.rest.makeUnavailable(THERMOSTATS.garage.climate);
    try {
      expect((await ha.rest.requireState(THERMOSTATS.garage.climate)).state).toBe('unavailable');
    } finally {
      await restore();
    }
    expect((await ha.rest.requireState(THERMOSTATS.garage.climate)).state).toBe('heat');

    await ha.rest.setInputBoolean('input_boolean.lounge_window_open', true);
    try {
      await expect.poll(async () => (await ha.rest.requireState(LOUNGE_WINDOW_SENSOR)).state).toBe('on');
    } finally {
      await ha.rest.setInputBoolean('input_boolean.lounge_window_open', false);
    }
  });

  /**
   * @scenario A manual override survives stopping and restarting Home Assistant
   * @given the Study room has an until-resumed override
   * @when the test stops the container, starts it and restarts it
   * @then Heatwise is loaded again and the override is still there
   */
  test('Container control: stop, start and restart keep a manual override (FR-213)', { tag: ['@critical', '@slow'] }, async ({ ha, container }) => {
    test.slow(); // two container restarts; each waits for HA to be RUNNING with Heatwise loaded
    const { rooms } = await ha.ws.heatwise<{ rooms: { id: string; name: string }[] }>('rooms/list');
    const study = rooms.find((r) => r.name === 'Study')!;
    await ha.ws.heatwise('rooms/override/set', { room_id: study.id, target: 22, end: { type: 'until_resumed' } });

    // The override is only durable once the zone holds the target: wait for the write to land (a state, not a sleep).
    await expect
      .poll(async () => (await ha.rest.requireState(THERMOSTATS.study.climate)).attributes.temperature, { message: 'Study thermostat reached 22' })
      .toBe(22);

    await container.stop();
    expect(await container.isRunning()).toBe(false);
    await container.start();
    await container.restart();

    const admin = await ha.as('admin');
    try {
      const snapshot = await admin.ws.heatwise<{ rooms: { room_id: string; name: string; override: { target: number } | null }[] }>('state/get');
      expect(snapshot.rooms.find((r) => r.name === 'Study')?.override).toMatchObject({ target: 22 });
    } finally {
      await admin.ws.heatwise('rooms/override/resume', { room_id: study.id });
    }
  });

  /**
   * @scenario env:reset works from inside the Playwright runner (HARNESS-BUG-1)
   * @given a changed state (an override on the Study) and a runner container without the Docker CLI
   * @when the test calls resetInstance(), the code behind "npm run env:reset"
   * @then Home Assistant is back up on the pristine snapshot: the override is gone and the three seeded rooms are there
   */
  test('env:reset restores the snapshot from the runner without the Docker CLI (HARNESS-BUG-1, FR-107)', { tag: ['@critical', '@slow'] }, async ({ ha, env }) => {
    test.slow(); // one HA restart plus the settle wait
    const { rooms } = await ha.ws.heatwise<{ rooms: { id: string; name: string }[] }>('rooms/list');
    const study = rooms.find((r) => r.name === 'Study')!;
    await ha.ws.heatwise('rooms/override/set', { room_id: study.id, target: 23, end: { type: 'until_resumed' } });

    await resetInstance(() => undefined);

    const admin = await env.session('admin');
    try {
      const snapshot = await admin.ws.heatwise<{ rooms: { room_id: string; name: string; override: unknown }[] }>('state/get');
      expect(snapshot.rooms.map((r) => r.name).sort()).toEqual(['Bathroom', 'Lounge', 'Study']);
      expect(snapshot.rooms.find((r) => r.name === 'Study')?.override).toBeNull();
    } finally {
      admin.close();
    }
  });

  /**
   * @scenario The runtime copy of the UI can be edited without touching the repository
   * @given Home Assistant serves www/ from the runtime copy
   * @when a test rewrites sw.js there
   * @then the changed worker is served at /heatwise/sw.js and the repository's own copy is unchanged
   */
  test('Runtime www/ copy: edits are served, the repo is untouched (SW-01, SW-05)', { tag: '@critical' }, async ({ runtime, ha }) => {
    const original = runtime.read('sw.js');
    const repoSw = readFileSync(join(REPO_ROOT, 'custom_components', 'heatwise', 'www', 'sw.js'), 'utf8');
    try {
      runtime.bumpServiceWorker('e2e-edit');
      const served = await (await fetch(`${ha.origin}/heatwise/sw.js`)).text();
      expect(served).toContain('e2e-edit');
      expect(served).not.toBe(original);
      expect(readFileSync(join(REPO_ROOT, 'custom_components', 'heatwise', 'www', 'sw.js'), 'utf8')).toBe(repoSw);
    } finally {
      runtime.write('sw.js', original);
    }
    expect(await (await fetch(`${ha.origin}/heatwise/sw.js`)).text()).toBe(original);
  });
});
